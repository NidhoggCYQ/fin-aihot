import crypto from 'node:crypto';

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'spm', 'from', 'isappinstalled', 'ref', 'share_id', 't', 'timestamp', '_'
]);

/**
 * Normalize URLs by removing tracking query params, fragments, and trailing slashes.
 */
export function normalizeUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl.trim());
    u.hash = '';
    const kept = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (!TRACKING_PARAMS.has(k.toLowerCase())) {
        kept.push([k, v]);
      }
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]));
    u.search = '';
    for (const [k, v] of kept) u.searchParams.append(k, v);
    let out = u.toString();
    if (out.endsWith('/') && u.pathname !== '/') out = out.slice(0, -1);
    return out;
  } catch {
    return String(rawUrl).trim();
  }
}

/**
 * Normalize article text into immutable canonical form while preserving paragraph breaks.
 */
export function normalizeText(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/\r\n?/g, '\n')
    // Full-width ASCII alphanumerics & common punctuation -> half-width where safe
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

export function sha1Hex(text) {
  return crypto.createHash('sha1').update(String(text || ''), 'utf8').digest('hex');
}

/**
 * 64-bit FNV-1a hash using BigInt for zero-dependency SimHash feature hashing.
 */
function fnv1a64(str) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < str.length; i++) {
    hash ^= BigInt(str.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash;
}

/**
 * Compute 64-bit SimHash fingerprint (returned as 16-char hex string).
 * Uses overlapping Chinese/alphanumeric character bi-grams & tri-grams.
 */
export function computeSimHash(text) {
  const stripped = String(text || '')
    .replace(/^【[^】]{1,16}】\s*/, '')
    .replace(/^(?:快讯|电报|证券时报网讯|上证报中国证券网讯|中证网讯|财联社\d+月\d+日电|格隆汇\d+月\d+日丨)[，,：:\s]*/, '');
  const clean = stripped
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
  if (!clean) return '0000000000000000';

  const weights = new Float64Array(64);
  const addFeature = (token, w) => {
    const h = fnv1a64(token);
    for (let bit = 0; bit < 64; bit++) {
      if ((h >> BigInt(bit)) & 1n) weights[bit] += w;
      else weights[bit] -= w;
    }
  };

  if (clean.length < 2) {
    addFeature(clean, 1);
  } else {
    for (let i = 0; i <= clean.length - 2; i++) {
      addFeature(clean.slice(i, i + 2), 1.0);
    }
    for (let i = 0; i <= clean.length - 3; i++) {
      addFeature(clean.slice(i, i + 3), 1.5);
    }
  }

  let fingerprint = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if (weights[bit] > 0) {
      fingerprint |= 1n << BigInt(bit);
    }
  }
  return fingerprint.toString(16).padStart(16, '0');
}

/**
 * Hamming distance between two 16-char hex 64-bit SimHash strings.
 */
export function hammingDistance(hexA, hexB) {
  if (!hexA || !hexB) return 64;
  let xor = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist++;
  }
  return dist;
}

/**
 * Lightweight normalized Levenshtein ratio for short flash headlines.
 */
export function titleEditRatio(a, b) {
  const s1 = String(a || '').replace(/\s+/g, '');
  const s2 = String(b || '').replace(/\s+/g, '');
  if (!s1 && !s2) return 0;
  const maxLen = Math.max(s1.length, s2.length);
  if (maxLen === 0) return 0;
  if (Math.abs(s1.length - s2.length) / maxLen > 0.4) return 1;

  const prev = new Int32Array(s2.length + 1);
  const curr = new Int32Array(s2.length + 1);
  for (let j = 0; j <= s2.length; j++) prev[j] = j;
  for (let i = 1; i <= s1.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= s2.length; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev.set(curr);
  }
  return prev[s2.length] / maxLen;
}

function extractTitleStockCode(title) {
  const m = String(title || '').match(/^[\s【\[]*[^\s:：()（）【】\[\]]{2,14}\s*[（(](\d{6})(?:\.(?:SH|SZ|BJ))?[)）]\s*[：:]/);
  return m ? m[1] : null;
}

/**
 * Run near-duplicate detection & reprint folding across un-deduped documents.
 * Keeps earliest / highest-authority (lowest tier number) doc as canonical in each dup_group.
 */
export function runDedupStage(store, { maxHamming = 4, windowHours = 72 } = {}) {
  const { db } = store;
  const pending = db.prepare(`
    SELECT id, source_id, title, text_sha1, simhash, tier, published_at
    FROM documents
    WHERE stage = 'collected'
    ORDER BY published_at ASC, tier ASC
  `).all();

  if (pending.length === 0) return { processed: 0, reprintsCollapsed: 0 };

  // Existing canonical docs within lookback window
  const cutoffIso = new Date(Date.now() - windowHours * 3600 * 1000).toISOString();
  const existingCanonicals = db.prepare(`
    SELECT id, source_id, title, text_sha1, simhash, tier, published_at, dup_group
    FROM documents
    WHERE is_canonical = 1 AND stage != 'collected' AND published_at >= ?
    ORDER BY published_at DESC
    LIMIT 1500
  `).all(cutoffIso);

  const pool = [...existingCanonicals];
  const updateDoc = db.prepare(`
    UPDATE documents
    SET dup_group = ?, is_canonical = ?, stage = 'deduped'
    WHERE id = ?
  `);
  const demoteDoc = db.prepare(`UPDATE documents SET is_canonical = 0 WHERE id = ?`);

  let reprintsCollapsed = 0;

  db.exec('BEGIN;');
  try {
    for (const doc of pending) {
      let matched = null;

      const docTickerCode = extractTitleStockCode(doc.title);

      for (const cand of pool) {
        // Guard: Official announcements with distinct 6-digit issuer codes (e.g. template sponsor filings)
        // must NEVER be collapsed into each other as reprints.
        const candTickerCode = extractTitleStockCode(cand.title);
        if (docTickerCode && candTickerCode && docTickerCode !== candTickerCode) {
          continue;
        }

        // 1. Exact SHA-1 match
        if (doc.text_sha1 && cand.text_sha1 && doc.text_sha1 === cand.text_sha1) {
          matched = cand;
          break;
        }
        // 2. 64-bit SimHash Hamming distance match
        if (doc.simhash && cand.simhash && hammingDistance(doc.simhash, cand.simhash) <= maxHamming) {
          matched = cand;
          break;
        }
        // 3. Same-source near-identical flash headline within 30 minutes
        if (doc.source_id === cand.source_id) {
          const dt = Math.abs(Date.parse(doc.published_at) - Date.parse(cand.published_at));
          if (dt <= 30 * 60 * 1000 && titleEditRatio(doc.title, cand.title) <= 0.2) {
            matched = cand;
            break;
          }
        }
      }

      if (matched) {
        const groupId = matched.dup_group || matched.id;
        // Prefer higher-authority tier (smaller tier number) as canonical representative
        if (doc.tier < matched.tier) {
          demoteDoc.run(matched.id);
          matched.is_canonical = 0;
          updateDoc.run(groupId, 1, doc.id);
          pool.push({ ...doc, dup_group: groupId, is_canonical: 1 });
        } else {
          updateDoc.run(groupId, 0, doc.id);
        }
        reprintsCollapsed++;
      } else {
        const groupId = doc.id;
        updateDoc.run(groupId, 1, doc.id);
        pool.push({ ...doc, dup_group: groupId, is_canonical: 1 });
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return { processed: pending.length, reprintsCollapsed };
}
