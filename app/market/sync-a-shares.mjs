import { nowIso } from '../store.mjs';

const CNINFO_ENDPOINTS = [
  { name: 'cninfo_szse', url: 'http://www.cninfo.com.cn/new/data/szse_stock.json', required: true },
  { name: 'cninfo_sse', url: 'http://www.cninfo.com.cn/new/data/sse_stock.json', required: true },
  { name: 'cninfo_bjse', url: 'http://www.cninfo.com.cn/new/data/bjse_stock.json', required: false }
];

const EASTMONEY_A_SHARE_URL =
  'https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=6000&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048&fields=f12,f14';

/**
 * Check whether a 6-digit code belongs to mainland China A-shares (SH/SZ/BJ).
 */
export function isAShareCode(code6) {
  return /^(00\d{4}|30\d{4}|60\d{4}|68\d{4}|43\d{4}|83\d{4}|87\d{4}|92\d{4})$/.test(String(code6 || '').trim());
}

/**
 * Infer standardized exchange suffix (.SH / .SZ / .BJ) from a 6-digit A-share code.
 */
export function inferAShareCode(code6) {
  const c = String(code6 || '').trim();
  if (/^(60|68|90)/.test(c)) return `${c}.SH`;
  if (/^(43|83|87|92)/.test(c)) return `${c}.BJ`;
  return `${c}.SZ`;
}

async function fetchJsonWithTimeout(fetchImpl, url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FinAIHOT/3.2)',
        Accept: 'application/json, text/plain, */*'
      },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromCninfo(fetchImpl, timeoutMs) {
  const collected = [];
  const errors = [];
  let hitEndpoints = 0;

  for (const ep of CNINFO_ENDPOINTS) {
    try {
      const data = await fetchJsonWithTimeout(fetchImpl, ep.url, timeoutMs);
      const list = Array.isArray(data?.stockList) ? data.stockList : [];
      if (list.length > 0) hitEndpoints++;
      for (const item of list) {
        const code6 = String(item?.code || '').trim();
        const name = String(item?.zwjc || item?.name || '').replace(/\s+/g, '').trim();
        if (!isAShareCode(code6) || !name || name.length < 2) continue;
        // Skip B-shares or non-A-share categories if explicitly tagged
        if (item?.category && !/A股|主板|创业板|科创板|北交所/i.test(String(item.category))) {
          continue;
        }
        collected.push({ code6, name });
      }
    } catch (err) {
      if (ep.required) errors.push(`${ep.name}: ${err?.message || err}`);
    }
  }

  if (collected.length === 0) {
    throw new Error(`巨潮主数据拉取失败 (${errors.join('; ') || '空列表'})`);
  }
  return { rows: collected, source: hitEndpoints >= 2 ? 'cninfo_szse_sse' : 'cninfo' };
}

async function fetchFromEastmoney(fetchImpl, timeoutMs) {
  const data = await fetchJsonWithTimeout(fetchImpl, EASTMONEY_A_SHARE_URL, timeoutMs);
  const diff = Array.isArray(data?.data?.diff) ? data.data.diff : [];
  const rows = [];
  for (const item of diff) {
    const code6 = String(item?.f12 || '').trim();
    const name = String(item?.f14 || '').replace(/\s+/g, '').trim();
    if (!isAShareCode(code6) || !name || name.length < 2) continue;
    rows.push({ code6, name });
  }
  if (rows.length === 0) {
    throw new Error('东方财富公开列表返回空数据');
  }
  return { rows, source: 'eastmoney_clist' };
}

/**
 * Sync full mainland China A-share stock master list into SQLite entities + entity_aliases.
 * Idempotent: checks existing 6-digit codes first so seed IDs (e.g., e_catl, e_byd) are NEVER overwritten.
 */
export async function syncAShareMaster({
  store,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000
} = {}) {
  if (!store?.db) throw new Error('store is required');
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      synced: 0,
      added: 0,
      skipped: 0,
      source: null,
      error: '当前运行环境不支持 fetch，无法在线同步全量 A 股词典'
    };
  }

  let fetched;
  const errors = [];
  try {
    fetched = await fetchFromCninfo(fetchImpl, timeoutMs);
  } catch (err) {
    errors.push(String(err?.message || err));
    try {
      fetched = await fetchFromEastmoney(fetchImpl, timeoutMs);
    } catch (err2) {
      errors.push(String(err2?.message || err2));
      return {
        ok: false,
        synced: 0,
        added: 0,
        skipped: 0,
        source: null,
        error: `在线同步全量 A 股失败（请检查网络连通性）：${errors.join(' | ')}`
      };
    }
  }

  // Deduplicate fetched rows by 6-digit code
  const uniqueByCode6 = new Map();
  for (const r of fetched.rows) {
    if (!uniqueByCode6.has(r.code6)) {
      uniqueByCode6.set(r.code6, r.name);
    }
  }

  const { db } = store;
  const ts = nowIso();

  // Build lookup of existing entities by 6-digit code & full code to protect seed entity IDs
  const existingCode6ToId = new Map();
  const existingRows = db.prepare(`SELECT id, code FROM entities WHERE code IS NOT NULL`).all();
  for (const row of existingRows) {
    const raw = String(row.code || '').trim().toUpperCase();
    const m = raw.match(/^(\d{6})(?:\.(?:SH|SZ|BJ))?$/);
    if (m) existingCode6ToId.set(m[1], row.id);
  }
  const existingAliasCodes = db.prepare(`
    SELECT entity_id, alias FROM entity_aliases WHERE length(alias) = 6
  `).all();
  for (const row of existingAliasCodes) {
    if (/^\d{6}$/.test(row.alias) && !existingCode6ToId.has(row.alias)) {
      existingCode6ToId.set(row.alias, row.entity_id);
    }
  }

  const insertEntity = db.prepare(`
    INSERT OR IGNORE INTO entities (id, kind, market, name, code, industry, status, created_at)
    VALUES (?, 'company', 'CN', ?, ?, 'A股上市公司', 'active', ?)
  `);
  const insertAlias = db.prepare(`
    INSERT OR IGNORE INTO entity_aliases (entity_id, alias, kind)
    VALUES (?, ?, ?)
  `);

  let added = 0;
  let skipped = 0;

  db.exec('BEGIN;');
  try {
    for (const [code6, name] of uniqueByCode6.entries()) {
      const fullCode = inferAShareCode(code6);
      const existingId = existingCode6ToId.get(code6);
      if (existingId) {
        // Preserve original seed/existing entity ID; only ensure current short name alias exists
        insertAlias.run(existingId, name, 'alias');
        skipped++;
        continue;
      }

      const entityId = `e_cn_${code6}`;
      const info = insertEntity.run(entityId, name, fullCode, ts);
      insertAlias.run(entityId, name, 'short');
      insertAlias.run(entityId, fullCode, 'code');
      insertAlias.run(entityId, code6, 'alias');
      existingCode6ToId.set(code6, entityId);

      if (Number(info?.changes || 0) > 0) added++;
      else skipped++;
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const synced = added + skipped;
  store.setSetting('a_share_sync_meta', {
    lastSyncedAt: ts,
    source: fetched.source,
    synced,
    added,
    skipped
  });

  return {
    ok: true,
    synced,
    added,
    skipped,
    source: fetched.source,
    syncedAt: ts
  };
}
