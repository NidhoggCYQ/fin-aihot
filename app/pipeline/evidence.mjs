/**
 * Stage ⑦: Evidence Gate (关键防幻觉闸门)
 * Pure functions verifying verbatim/fuzzy offset location, financial numeric consistency,
 * time-cutoff discipline, and source-tier sufficiency.
 */

const PUNCT_MAP = new Map([
  ['，', ','], ['。', '.'], ['；', ';'], ['：', ':'], ['！', '!'], ['？', '?'],
  ['（', '('], ['）', ')'], ['【', '['], ['】', ']'], ['《', '<'], ['》', '>'],
  ['“', '"'], ['”', '"'], ['‘', "'"], ['’', "'"], ['—', '-'], ['–', '-'], ['－', '-'], ['～', '~']
]);

/**
 * Normalize text while preserving exact character index mapping back to the original snapshot.
 */
export function buildNormalizedIndex(text) {
  const src = String(text || '');
  const chars = [];
  const origIndices = [];

  for (let i = 0; i < src.length; i++) {
    let ch = src[i];
    if (/\s/.test(ch)) continue;
    const code = ch.charCodeAt(0);
    if (code >= 0xFF01 && code <= 0xFF5E) {
      ch = String.fromCharCode(code - 0xFEE0);
    }
    if (PUNCT_MAP.has(ch)) ch = PUNCT_MAP.get(ch);
    ch = ch.toLowerCase();
    chars.push(ch);
    origIndices.push(i);
  }
  return { norm: chars.join(''), origIndices };
}

function boundedEditDistance(a, b, maxDist) {
  const n = a.length;
  const m = b.length;
  if (Math.abs(n - m) > maxDist) return maxDist + 1;
  let prev = new Int32Array(m + 1);
  let curr = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[m];
}

/**
 * Locate quote verbatim (exact) or with <= 5% edit distance (fuzzy, length >= 15) inside snapshotText.
 * Returns exact [start, end) character offsets in the original snapshotText.
 */
export function locateQuote(snapshotText, quote) {
  if (!snapshotText || !quote) {
    return { match: 'failed', start: -1, end: -1, matchedSlice: '' };
  }
  const textIdx = buildNormalizedIndex(snapshotText);
  const quoteIdx = buildNormalizedIndex(quote);
  const needle = quoteIdx.norm;
  if (needle.length < 6) {
    return { match: 'failed', start: -1, end: -1, matchedSlice: '' };
  }

  // 1. Exact normalized match
  const pos = textIdx.norm.indexOf(needle);
  if (pos !== -1) {
    const start = textIdx.origIndices[pos];
    const end = textIdx.origIndices[pos + needle.length - 1] + 1;
    return {
      match: 'exact',
      start,
      end,
      matchedSlice: snapshotText.slice(start, end)
    };
  }

  // 2. Bounded fuzzy match (edit distance <= 5%, length >= 15)
  if (needle.length >= 15) {
    const maxDist = Math.max(1, Math.floor(needle.length * 0.05));
    const anchorLen = Math.min(6, Math.floor(needle.length / 3));
    const anchors = [
      { sub: needle.slice(0, anchorLen), offset: 0 },
      { sub: needle.slice(Math.floor(needle.length / 2), Math.floor(needle.length / 2) + anchorLen), offset: Math.floor(needle.length / 2) },
      { sub: needle.slice(-anchorLen), offset: needle.length - anchorLen }
    ];

    const candidateStarts = new Set();
    for (const a of anchors) {
      let from = 0;
      while ((from = textIdx.norm.indexOf(a.sub, from)) !== -1) {
        const estStart = Math.max(0, from - a.offset);
        for (let shift = -maxDist; shift <= maxDist; shift++) {
          const s = estStart + shift;
          if (s >= 0 && s < textIdx.norm.length) candidateStarts.add(s);
        }
        from += 1;
      }
    }

    let best = null;
    for (const candStart of candidateStarts) {
      for (let lenDelta = -maxDist; lenDelta <= maxDist; lenDelta++) {
        const candLen = needle.length + lenDelta;
        if (candLen <= 0 || candStart + candLen > textIdx.norm.length) continue;
        const windowStr = textIdx.norm.slice(candStart, candStart + candLen);
        const dist = boundedEditDistance(needle, windowStr, maxDist);
        if (dist <= maxDist && (!best || dist < best.dist)) {
          best = { dist, candStart, candEnd: candStart + candLen };
        }
      }
    }

    if (best) {
      const start = textIdx.origIndices[best.candStart];
      const end = textIdx.origIndices[best.candEnd - 1] + 1;
      return {
        match: 'fuzzy',
        start,
        end,
        matchedSlice: snapshotText.slice(start, end)
      };
    }
  }

  return { match: 'failed', start: -1, end: -1, matchedSlice: '' };
}

/**
 * Extract financial numbers with normalized units (supports 亿元 <-> 万元 conversion, %, bps, etc.).
 */
export function extractFinancialNumbers(text) {
  const src = String(text || '')
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/(\d),(\d{3})/g, '$1$2');

  const regex = /(\d+(?:\.\d+)?)\s*(亿元|万元|亿美元|万美元|亿港元|万港元|亿|万|%|个百分点|百分点|个基点|基点|万辆|万片|元\/股|元)?/g;
  const rawMatches = [];
  let m;
  while ((m = regex.exec(src)) !== null) {
    const val = Number(m[1]);
    if (Number.isNaN(val)) continue;
    rawMatches.push({
      raw: m[0].trim(),
      value: val,
      unit: m[2] || '',
      index: m.index,
      end: m.index + m[0].length
    });
  }

  // Propagate unit backward across tight range connectors like "520-550亿元" or "22%至28%"
  for (let i = 0; i < rawMatches.length - 1; i++) {
    if (!rawMatches[i].unit && rawMatches[i + 1].unit) {
      const between = src.slice(rawMatches[i].end, rawMatches[i + 1].index).trim();
      if (/^(?:[-–—~至到]|and|to)$/i.test(between)) {
        rawMatches[i].unit = rawMatches[i + 1].unit;
      }
    }
  }

  return rawMatches.map((item) => {
    const unit = item.unit;
    let group = 'bare';
    let canonical = item.value;
    if (unit === '亿元' || unit === '亿') {
      group = 'cny';
      canonical = item.value * 1e8;
    } else if (unit === '万元' || unit === '万') {
      group = 'cny';
      canonical = item.value * 1e4;
    } else if (unit === '亿美元') {
      group = 'usd';
      canonical = item.value * 1e8;
    } else if (unit === '万美元') {
      group = 'usd';
      canonical = item.value * 1e4;
    } else if (unit === '亿港元') {
      group = 'hkd';
      canonical = item.value * 1e8;
    } else if (unit === '万港元') {
      group = 'hkd';
      canonical = item.value * 1e4;
    } else if (unit === '%' || unit === '百分点' || unit === '个百分点') {
      group = 'pct';
      canonical = item.value;
    } else if (unit === '基点' || unit === '个基点') {
      group = 'bps';
      canonical = item.value;
    } else if (unit) {
      group = unit;
      canonical = item.value;
    }
    return { ...item, group, canonical };
  });
}

function numbersMatch(claimNum, evNum) {
  const approxEq = (a, b) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-4);
  if (claimNum.group === evNum.group) {
    return approxEq(claimNum.canonical, evNum.canonical);
  }
  // Allow bare number in claim to match unit-bearing number with same display value (e.g. "520" vs "520亿元")
  if (claimNum.group === 'bare' || evNum.group === 'bare') {
    return approxEq(claimNum.value, evNum.value);
  }
  return false;
}

/**
 * Verify that every quantitative figure in a claim is supported by at least one linked evidence quote.
 */
export function verifyClaimNumbers(claimText, evidenceQuotes) {
  const claimNums = extractFinancialNumbers(claimText);
  if (claimNums.length === 0) {
    return { ok: true, checkedNumbers: [], mismatches: [] };
  }
  const evNums = evidenceQuotes.flatMap((q) => extractFinancialNumbers(q));
  const checkedNumbers = [];
  const mismatches = [];

  for (const cn of claimNums) {
    const found = evNums.some((en) => numbersMatch(cn, en));
    checkedNumbers.push({ raw: cn.raw, matched: found });
    if (!found) mismatches.push(cn.raw);
  }

  return {
    ok: mismatches.length === 0,
    checkedNumbers,
    mismatches
  };
}

/**
 * Full Evidence Gate verification for a single claim.
 */
export function verifyClaim({ claim, docsById, cutoffAt = null }) {
  const rejectedReasons = [];
  const validEvidence = [];
  const evidenceInput = Array.isArray(claim.evidence) ? claim.evidence : [];

  if (evidenceInput.length === 0) {
    return {
      status: 'rejected',
      validEvidence: [],
      rejectedReasons: ['缺少证据引用'],
      numberCheck: { ok: false, checkedNumbers: [], mismatches: [] }
    };
  }

  for (const ev of evidenceInput) {
    const docId = ev.doc_id || ev.doc;
    const doc = docsById.get(docId);
    if (!doc) {
      rejectedReasons.push(`文档不存在: ${docId}`);
      continue;
    }
    if (doc.content_level === 'meta') {
      rejectedReasons.push(`仅含元数据文档不可作为证据: ${docId}`);
      continue;
    }
    if (cutoffAt && doc.published_at > cutoffAt) {
      rejectedReasons.push(`证据发布时间晚于截止时间: ${docId}`);
      continue;
    }
    const loc = locateQuote(doc.snapshotText, ev.quote);
    if (loc.match === 'failed') {
      rejectedReasons.push(`原文逐字定位失败: "${String(ev.quote || '').slice(0, 30)}"`);
      continue;
    }
    validEvidence.push({
      doc_id: docId,
      tier: doc.tier,
      text_sha1: doc.text_sha1,
      quote: loc.matchedSlice,
      start_offset: loc.start,
      end_offset: loc.end,
      match_type: loc.match
    });
  }

  if (validEvidence.length === 0) {
    return {
      status: 'rejected',
      validEvidence: [],
      rejectedReasons,
      numberCheck: { ok: false, checkedNumbers: [], mismatches: [] }
    };
  }

  // Source-tier gate for judgement claims: require >= 2 evidence or >= 1 Tier 1 official disclosure
  if (claim.kind === 'judgement') {
    const hasTier1 = validEvidence.some((e) => e.tier === 1);
    const allCommunity = validEvidence.every((e) => e.tier >= 4);
    if (allCommunity || (!hasTier1 && validEvidence.length < 2)) {
      rejectedReasons.push('判断类结论需至少 2 条证据或 1 条官方披露(Tier 1)支撑');
      return {
        status: 'rejected',
        validEvidence: [],
        rejectedReasons,
        numberCheck: { ok: false, checkedNumbers: [], mismatches: [] }
      };
    }
  }

  // Numeric consistency check across verified quotes
  const numberCheck = verifyClaimNumbers(claim.text, validEvidence.map((e) => e.quote));
  if (!numberCheck.ok) {
    rejectedReasons.push(`关键数字在原文证据中未找到一致项: ${numberCheck.mismatches.join(', ')}`);
    return {
      status: 'rejected',
      validEvidence: [],
      rejectedReasons,
      numberCheck
    };
  }

  const hasFuzzy = validEvidence.some((e) => e.match_type === 'fuzzy');
  return {
    status: hasFuzzy ? 'partial' : 'verified',
    validEvidence,
    rejectedReasons,
    numberCheck
  };
}
