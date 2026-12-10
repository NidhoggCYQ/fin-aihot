import { nowIso } from '../store.mjs';

export const QUOTES_DISCLAIMER = '低频快照仅供参考，非实时逐笔行情';
export const QUOTES_CACHE_TTL_MS = 5 * 60 * 1000;

export const DEFAULT_INDICES = [
  { code: '000001.SH', name: '上证指数', market: 'CN', kind: 'index', currency: 'CNY', gtimg: 'sh000001', secid: '1.000001' },
  { code: '399001.SZ', name: '深证成指', market: 'CN', kind: 'index', currency: 'CNY', gtimg: 'sz399001', secid: '0.399001' },
  { code: '399006.SZ', name: '创业板指', market: 'CN', kind: 'index', currency: 'CNY', gtimg: 'sz399006', secid: '0.399006' },
  { code: 'HSI.HK', name: '恒生指数', market: 'HK', kind: 'index', currency: 'HKD', gtimg: 'hkHSI', secid: '100.HSI' },
  { code: 'IXIC.US', name: '纳斯达克', market: 'US', kind: 'index', currency: 'USD', gtimg: 'usIXIC', secid: '100.NDX' },
  { code: 'SPX.US', name: '标普500', market: 'US', kind: 'index', currency: 'USD', gtimg: 'usINX', secid: '100.SPX' }
];

const INDEX_BY_CODE = new Map(DEFAULT_INDICES.map((idx) => [idx.code, idx]));

// Per-store in-memory cache so isolated test stores never leak into each other
const MEMORY_CACHE = new WeakMap();

function getStoreMemoryCache(store) {
  if (!store) return new Map();
  let cache = MEMORY_CACHE.get(store);
  if (!cache) {
    cache = new Map();
    MEMORY_CACHE.set(store, cache);
  }
  return cache;
}

/**
 * Normalize ticker symbol into canonical form (e.g., 300750.SZ, 00700.HK, NVDA.US).
 */
export function normalizeQuoteCode(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return null;
  if (INDEX_BY_CODE.has(s)) return s;
  if (/^\d{6}\.(SH|SZ|BJ)$/.test(s)) return s;
  if (/^\d{5}\.HK$/.test(s)) return s;
  if (/^[A-Z0-9.-]+\.US$/.test(s)) return s;
  // Bare 6-digit A-share code
  if (/^\d{6}$/.test(s)) {
    if (/^(60|68|90)/.test(s)) return `${s}.SH`;
    if (/^(43|83|87|92)/.test(s)) return `${s}.BJ`;
    return `${s}.SZ`;
  }
  // Bare 5-digit HK code
  if (/^\d{5}$/.test(s)) return `${s}.HK`;
  // Bare US ticker
  if (/^[A-Z]{1,6}(?:\.[A-Z])?$/.test(s)) return `${s}.US`;
  return null;
}

function describeCode(code, store) {
  const idx = INDEX_BY_CODE.get(code);
  if (idx) return { ...idx };

  let name = code;
  if (store?.db) {
    const row = store.db.prepare('SELECT name FROM entities WHERE UPPER(code) = ? LIMIT 1').get(code);
    if (row?.name) name = row.name;
  }

  if (code.endsWith('.SH')) {
    const sym = code.slice(0, 6);
    return { code, name, market: 'CN', kind: 'company', currency: 'CNY', gtimg: `sh${sym}`, secid: `1.${sym}` };
  }
  if (code.endsWith('.SZ')) {
    const sym = code.slice(0, 6);
    return { code, name, market: 'CN', kind: 'company', currency: 'CNY', gtimg: `sz${sym}`, secid: `0.${sym}` };
  }
  if (code.endsWith('.BJ')) {
    const sym = code.slice(0, 6);
    return { code, name, market: 'CN', kind: 'company', currency: 'CNY', gtimg: `bj${sym}`, secid: `0.${sym}` };
  }
  if (code.endsWith('.HK')) {
    const sym = code.slice(0, -3);
    return { code, name, market: 'HK', kind: 'company', currency: 'HKD', gtimg: `hk${sym}`, secid: `116.${sym}` };
  }
  if (code.endsWith('.US')) {
    const sym = code.slice(0, -3);
    return { code, name, market: 'US', kind: 'company', currency: 'USD', gtimg: `us${sym}`, secid: `105.${sym}` };
  }
  return { code, name, market: 'GLOBAL', kind: 'company', currency: 'USD', gtimg: null, secid: null };
}

function toFiniteNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

function decodeBodyText(buf) {
  try {
    return new TextDecoder('gb18030').decode(buf);
  } catch {
    return Buffer.from(buf).toString('utf8');
  }
}

/**
 * Parse Tencent Finance qt.gtimg.cn response text into structured quote map.
 */
function parseTencentQuotes(rawText, descriptors) {
  const byGtimg = new Map();
  for (const d of descriptors) {
    if (d.gtimg) byGtimg.set(d.gtimg.toLowerCase(), d);
  }

  const out = new Map();
  const lineRe = /v_([a-zA-Z0-9._-]+)="([^"]*)";/g;
  let m;
  while ((m = lineRe.exec(rawText)) !== null) {
    const key = m[1].toLowerCase();
    const payload = m[2];
    const desc = byGtimg.get(key);
    if (!desc || !payload) continue;

    const f = payload.split('~');
    if (f.length < 35) continue;

    const price = toFiniteNumber(f[3]);
    const prevClose = toFiniteNumber(f[4]);
    const open = toFiniteNumber(f[5]);
    const change = toFiniteNumber(f[31]) ?? (price !== null && prevClose !== null ? Number((price - prevClose).toFixed(4)) : null);
    const changePct = toFiniteNumber(f[32]) ?? (change !== null && prevClose ? Number(((change / prevClose) * 100).toFixed(2)) : null);
    const high = toFiniteNumber(f[33]);
    const low = toFiniteNumber(f[34]);
    const remoteName = f[1]?.trim();

    if (price === null || price === 0) continue;

    out.set(desc.code, {
      code: desc.code,
      name: INDEX_BY_CODE.has(desc.code) ? desc.name : (desc.name !== desc.code ? desc.name : (remoteName || desc.name)),
      market: desc.market,
      kind: desc.kind,
      currency: desc.currency,
      price: Number(price.toFixed(2)),
      prevClose: prevClose !== null ? Number(prevClose.toFixed(2)) : null,
      open: open !== null ? Number(open.toFixed(2)) : null,
      high: high !== null ? Number(high.toFixed(2)) : null,
      low: low !== null ? Number(low.toFixed(2)) : null,
      change: change !== null ? Number(change.toFixed(2)) : null,
      changePct: changePct !== null ? Number(changePct.toFixed(2)) : null,
      status: 'live',
      source: 'tencent_gtimg',
      updatedAt: nowIso()
    });
  }
  return out;
}

async function fetchFromTencent(fetchImpl, descriptors, timeoutMs) {
  const symbols = descriptors.map((d) => d.gtimg).filter(Boolean);
  if (symbols.length === 0) return new Map();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://qt.gtimg.cn/q=${encodeURIComponent(symbols.join(','))}`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FinAIHOT/3.2)' },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`Tencent quote HTTP ${res.status}`);
    const ab = await res.arrayBuffer();
    const text = decodeBodyText(ab);
    return parseTencentQuotes(text, descriptors);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromEastmoney(fetchImpl, descriptors, timeoutMs) {
  const secids = descriptors.map((d) => d.secid).filter(Boolean);
  if (secids.length === 0) return new Map();

  const bySecid = new Map();
  for (const d of descriptors) {
    if (d.secid) bySecid.set(d.secid, d);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f4,f12,f13,f14,f15,f16,f17,f18&secids=${encodeURIComponent(secids.join(','))}`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FinAIHOT/3.2)' },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`Eastmoney quote HTTP ${res.status}`);
    const data = await res.json();
    const diff = Array.isArray(data?.data?.diff) ? data.data.diff : [];
    const out = new Map();
    for (const item of diff) {
      const secid = `${item.f13}.${item.f12}`;
      const desc = bySecid.get(secid);
      if (!desc) continue;
      const price = toFiniteNumber(item.f2);
      if (price === null || price === 0) continue;
      out.set(desc.code, {
        code: desc.code,
        name: INDEX_BY_CODE.has(desc.code) ? desc.name : (desc.name !== desc.code ? desc.name : (item.f14 || desc.name)),
        market: desc.market,
        kind: desc.kind,
        currency: desc.currency,
        price: Number(price.toFixed(2)),
        prevClose: toFiniteNumber(item.f18),
        open: toFiniteNumber(item.f17),
        high: toFiniteNumber(item.f15),
        low: toFiniteNumber(item.f16),
        change: toFiniteNumber(item.f4),
        changePct: toFiniteNumber(item.f3),
        status: 'live',
        source: 'eastmoney_push2',
        updatedAt: nowIso()
      });
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

function buildOfflinePlaceholder(desc) {
  return {
    code: desc.code,
    name: desc.name,
    market: desc.market,
    kind: desc.kind,
    currency: desc.currency,
    price: null,
    prevClose: null,
    open: null,
    high: null,
    low: null,
    change: null,
    changePct: null,
    status: 'offline',
    source: 'offline_fallback',
    updatedAt: null
  };
}

function loadCachedMap(store) {
  const mem = getStoreMemoryCache(store);
  if (mem.size === 0 && store?.getSetting) {
    const persisted = store.getSetting('market_quotes_cache', null);
    if (persisted && typeof persisted === 'object' && persisted.items) {
      for (const [k, v] of Object.entries(persisted.items)) {
        if (v && typeof v === 'object') mem.set(k, v);
      }
    }
  }
  return mem;
}

function saveCachedMap(store, mem) {
  if (!store?.setSetting) return;
  const items = {};
  for (const [k, v] of mem.entries()) {
    items[k] = v;
  }
  store.setSetting('market_quotes_cache', { updatedAt: nowIso(), items });
}

/**
 * Fetch low-frequency cross-market index & stock quote snapshots with 5-minute SQLite+memory cache
 * and graceful offline degradation.
 */
export async function fetchMarketQuotes({
  store = null,
  codes = [],
  force = false,
  includeIndices = true,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000
} = {}) {
  const indexCodes = includeIndices ? DEFAULT_INDICES.map((i) => i.code) : [];
  const stockCodes = [];
  const seen = new Set(indexCodes);

  for (const raw of Array.isArray(codes) ? codes : []) {
    const norm = normalizeQuoteCode(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    stockCodes.push(norm);
  }

  const allCodes = [...indexCodes, ...stockCodes];
  const descriptors = allCodes.map((c) => describeCode(c, store));
  const cache = loadCachedMap(store);
  const now = Date.now();

  const missingOrStale = [];
  for (const desc of descriptors) {
    const cached = cache.get(desc.code);
    const ts = cached?.cachedAt ? Date.parse(cached.cachedAt) : 0;
    const isFresh = Boolean(cached && cached.price !== null && (now - ts) < QUOTES_CACHE_TTL_MS);
    if (force || !isFresh) {
      missingOrStale.push(desc);
    }
  }

  let liveFetchedCount = 0;
  let fetchError = null;

  if (missingOrStale.length > 0 && typeof fetchImpl === 'function') {
    let fetchedMap = new Map();
    try {
      fetchedMap = await fetchFromTencent(fetchImpl, missingOrStale, timeoutMs);
    } catch (err) {
      fetchError = String(err?.message || err);
    }

    const stillMissing = missingOrStale.filter((d) => !fetchedMap.has(d.code));
    if (stillMissing.length > 0) {
      try {
        const emMap = await fetchFromEastmoney(fetchImpl, stillMissing, timeoutMs);
        for (const [k, v] of emMap.entries()) fetchedMap.set(k, v);
      } catch (err2) {
        fetchError = fetchError ? `${fetchError}; ${err2?.message || err2}` : String(err2?.message || err2);
      }
    }

    if (fetchedMap.size > 0) {
      const cachedAt = nowIso();
      for (const [code, quote] of fetchedMap.entries()) {
        cache.set(code, { ...quote, cachedAt });
        liveFetchedCount++;
      }
      saveCachedMap(store, cache);
    }
  }

  let hasLive = false;
  let hasStale = false;
  let hasOffline = false;

  const resolvedMap = new Map();
  for (const desc of descriptors) {
    const cached = cache.get(desc.code);
    if (cached && cached.price !== null) {
      const ageMs = cached.cachedAt ? (now - Date.parse(cached.cachedAt)) : Infinity;
      const isFresh = ageMs < QUOTES_CACHE_TTL_MS;
      if (isFresh) hasLive = true;
      else hasStale = true;
      resolvedMap.set(desc.code, {
        ...cached,
        name: desc.name !== desc.code ? desc.name : cached.name,
        status: isFresh ? (liveFetchedCount > 0 ? 'live' : 'cache') : 'stale_cache'
      });
    } else {
      hasOffline = true;
      resolvedMap.set(desc.code, buildOfflinePlaceholder(desc));
    }
  }

  let mode = 'offline';
  if (missingOrStale.length === 0 && hasLive) {
    mode = 'cache';
  } else if (liveFetchedCount > 0 && !hasOffline) {
    mode = 'live';
  } else if (liveFetchedCount > 0) {
    mode = 'partial_live';
  } else if (hasLive || hasStale) {
    mode = 'stale_cache';
  } else {
    mode = 'offline';
  }

  const indices = indexCodes.map((c) => resolvedMap.get(c));
  const stocks = stockCodes.map((c) => resolvedMap.get(c));
  const items = [...indices, ...stocks];

  const response = {
    mode,
    disclaimer: QUOTES_DISCLAIMER,
    fetchedAt: nowIso(),
    indices,
    stocks,
    items
  };

  if (mode === 'offline' || mode === 'stale_cache') {
    response.notice = mode === 'stale_cache'
      ? '外部行情暂不可达，当前展示最近缓存快照'
      : '当前处于离线模式或外部行情接口不可达，暂显示结构化参考占位';
    if (fetchError) response.errorDetail = fetchError;
  }

  return response;
}
