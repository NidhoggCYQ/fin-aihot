import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowIso } from '../store.mjs';
import { COMPLIANCE_DISCLAIMER } from '../content/compliance.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EVENT_TYPES = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', '..', 'data', 'event-types.json'), 'utf8')
);
const EVENT_TYPE_LABEL = new Map(EVENT_TYPES.map((t) => [t.code, t.label]));

const REL_LABELS = {
  upstream: '上游供应',
  downstream: '下游客户',
  competitor: '同业竞争',
  belongs_to: '所属赛道',
  co_event: '同事件共现'
};

const GENERIC_INDUSTRIES = new Set(['', 'A股上市公司', '宽基指数', '未分类']);

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function round1(val) {
  return Number(Number(val).toFixed(1));
}

function buildSectorSparkline(bucketEvents, avgHot, netScore) {
  const sorted = [...bucketEvents].sort((a, b) =>
    String(a.last_update_at || a.occurred_at).localeCompare(String(b.last_update_at || b.occurred_at)) ||
    a.id.localeCompare(b.id)
  );
  const rawPts = sorted.map((ev) =>
    round1(clamp(34 + ev.hot_score * 0.42 + ev.sentimentValue * 16, 12, 92))
  );

  const TARGET_LEN = 7;
  if (rawPts.length >= TARGET_LEN) {
    const out = [];
    for (let i = 0; i < TARGET_LEN; i++) {
      const idx = Math.round((i * (rawPts.length - 1)) / (TARGET_LEN - 1));
      out.push(round1(clamp(rawPts[idx], 10, 95)));
    }
    return out;
  }

  const endVal = rawPts.length > 0
    ? rawPts[rawPts.length - 1]
    : round1(clamp(42 + avgHot * 0.36 + netScore * 12, 14, 90));
  const slope = netScore !== 0 ? netScore * 16 : ((avgHot - 55) / 45) * 10;
  const startVal = clamp(endVal - slope, 14, 88);

  const out = [];
  for (let i = 0; i < TARGET_LEN; i++) {
    const t = i / (TARGET_LEN - 1);
    const linear = startVal + (endVal - startVal) * t;
    // Blend with actual event points when multiple events exist in this sector
    let blended = linear;
    if (rawPts.length >= 2) {
      const fIdx = t * (rawPts.length - 1);
      const lo = Math.floor(fIdx);
      const hi = Math.min(rawPts.length - 1, Math.ceil(fIdx));
      const frac = fIdx - lo;
      const interp = rawPts[lo] * (1 - frac) + rawPts[hi] * frac;
      blended = linear * 0.35 + interp * 0.65;
    } else {
      // Deterministic smooth micro-wave seeded by avgHot and position
      const wave = Math.sin((i + 1) * 1.15 + avgHot * 0.08) * (3.2 + Math.abs(netScore) * 2.5);
      blended = linear + (i === TARGET_LEN - 1 ? 0 : wave);
    }
    out.push(round1(clamp(blended, 10, 95)));
  }
  return out;
}

function normalizeMarket(rawMarket, impacts = []) {
  const m = String(rawMarket || '').toUpperCase();
  if (m === 'CN' || m === 'HK' || m === 'US') return m;
  for (const im of impacts) {
    const em = String(im.market || '').toUpperCase();
    if (em === 'CN' || em === 'HK' || em === 'US') return em;
  }
  return 'CN';
}

function tierBucket(topTier) {
  const t = Number(topTier || 3);
  if (t <= 1) return 'tier1';
  if (t === 2) return 'tier2';
  return 'tier3';
}

function resolveEventSentiment(impacts) {
  const direct = impacts.filter((i) => i.channel === 'direct');
  const pool = direct.length > 0 ? direct : impacts;
  let pos = 0;
  let neg = 0;
  for (const im of pool) {
    if (im.direction === 'positive') pos++;
    else if (im.direction === 'negative') neg++;
  }
  if (pos > 0 && neg === 0) return 'positive';
  if (neg > 0 && pos === 0) return 'negative';
  return 'neutral';
}

function computeSentimentValue(sentiment, topTier, impacts) {
  const tierFactor = Number(topTier) === 1 ? 0.92 : (Number(topTier) === 2 ? 0.78 : 0.68);
  if (sentiment === 'positive') return Number(tierFactor.toFixed(2));
  if (sentiment === 'negative') return Number((-tierFactor).toFixed(2));
  const direct = impacts.filter((i) => i.channel === 'direct');
  const pool = direct.length > 0 ? direct : impacts;
  if (pool.length === 0) return 0;
  let score = 0;
  for (const im of pool) {
    if (im.direction === 'positive') score += 1;
    else if (im.direction === 'negative') score -= 1;
  }
  return Number(Math.max(-1, Math.min(1, (score / pool.length) * 0.5)).toFixed(2));
}

function formatPulseLabel(isoStr) {
  const d = new Date(isoStr || Date.now());
  if (Number.isNaN(d.getTime())) return '--:--';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function resolveSectorLabel(impactRow) {
  if (impactRow.kind === 'sector' && impactRow.name) {
    return String(impactRow.name).trim();
  }
  const ind = String(impactRow.industry || '').trim();
  if (ind) return ind;
  if (impactRow.kind === 'policy_org') return '宏观监管';
  return '';
}

/**
 * Build real-time panoramic radar visualization payload strictly from SQLite records.
 * Returns 7 structured visualization datasets:
 * sankey, heatmap, constellation, pulseWave, candlestickSeries, wireBroadcast, portfolioExposure.
 */
export function buildRadarOverview({ store }) {
  const { db } = store;

  const events = db.prepare(`
    SELECT id, title, summary, event_type, market, occurred_at, last_update_at,
           doc_count, source_count, top_tier, importance, hot_score, status
    FROM events
    WHERE status IN ('active', 'needs_review')
    ORDER BY hot_score DESC, last_update_at DESC
  `).all();

  const totalDocuments = Number(db.prepare('SELECT COUNT(*) AS c FROM documents').get()?.c || 0);
  const totalEntities = Number(db.prepare("SELECT COUNT(*) AS c FROM entities WHERE status = 'active'").get()?.c || 0);

  const allImpactRows = db.prepare(`
    SELECT i.event_id, i.entity_id, i.direction, i.horizon, i.channel, i.hop, i.confidence,
           e.name, e.code, e.kind, e.market, e.industry
    FROM impacts i
    JOIN entities e ON e.id = i.entity_id
    JOIN events ev ON ev.id = i.event_id
    WHERE ev.status IN ('active', 'needs_review') AND e.status = 'active'
    ORDER BY i.hop ASC, CASE i.confidence WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END
  `).all();

  const impactsByEvent = new Map();
  for (const row of allImpactRows) {
    if (!impactsByEvent.has(row.event_id)) impactsByEvent.set(row.event_id, []);
    impactsByEvent.get(row.event_id).push(row);
  }

  const watchRows = db.prepare(`
    SELECT DISTINCT e.id, e.name, e.code, e.kind, e.market, e.industry
    FROM watch_items wi
    JOIN entities e ON e.id = wi.entity_id
    WHERE e.status = 'active'
  `).all();
  const watchIds = new Set(watchRows.map((r) => r.id));

  // Pre-compute normalized event metadata
  const enrichedEvents = events.map((ev) => {
    const imps = impactsByEvent.get(ev.id) || [];
    const market = normalizeMarket(ev.market, imps);
    const tierId = tierBucket(ev.top_tier);
    const sentiment = resolveEventSentiment(imps);
    const sentimentValue = computeSentimentValue(sentiment, ev.top_tier, imps);
    return {
      ...ev,
      hot_score: Number(ev.hot_score || 0),
      normMarket: market,
      tierId,
      sentiment,
      sentimentValue,
      impacts: imps
    };
  });

  // =========================================================================
  // 1. SANKEY (Flow-conserving Tier -> Market -> Sentiment)
  // =========================================================================
  const tierCounts = { tier1: 0, tier2: 0, tier3: 0 };
  const marketCounts = { CN: 0, HK: 0, US: 0 };
  const sentimentCounts = { positive: 0, neutral: 0, negative: 0 };
  const t2mMap = new Map();
  const m2sMap = new Map();

  for (const ev of enrichedEvents) {
    tierCounts[ev.tierId]++;
    marketCounts[ev.normMarket]++;
    sentimentCounts[ev.sentiment]++;

    const t2mKey = `${ev.tierId}|${ev.normMarket}`;
    t2mMap.set(t2mKey, (t2mMap.get(t2mKey) || 0) + 1);

    const m2sKey = `${ev.normMarket}|${ev.sentiment}`;
    m2sMap.set(m2sKey, (m2sMap.get(m2sKey) || 0) + 1);
  }

  const tierOrder = ['tier1', 'tier2', 'tier3'];
  const marketOrder = ['CN', 'HK', 'US'];
  const sentimentOrder = ['positive', 'neutral', 'negative'];

  const tierToMarket = [];
  for (const t of tierOrder) {
    for (const m of marketOrder) {
      const value = t2mMap.get(`${t}|${m}`) || 0;
      if (value > 0) tierToMarket.push({ from: t, to: m, value });
    }
  }

  const marketToSentiment = [];
  for (const m of marketOrder) {
    for (const s of sentimentOrder) {
      const value = m2sMap.get(`${m}|${s}`) || 0;
      if (value > 0) marketToSentiment.push({ from: m, to: s, value });
    }
  }

  const sankey = {
    tiers: [
      { id: 'tier1', label: '官方披露 T1', count: tierCounts.tier1 },
      { id: 'tier2', label: '权威媒体 T2', count: tierCounts.tier2 },
      { id: 'tier3', label: '实时快讯 T3', count: tierCounts.tier3 }
    ],
    markets: [
      { id: 'CN', label: 'A股市场', count: marketCounts.CN },
      { id: 'HK', label: '港股市场', count: marketCounts.HK },
      { id: 'US', label: '美股市场', count: marketCounts.US }
    ],
    sentiments: [
      { id: 'positive', label: '▲ 偏多/利好', count: sentimentCounts.positive },
      { id: 'neutral', label: '● 中性/观望', count: sentimentCounts.neutral },
      { id: 'negative', label: '▼ 偏空/利空', count: sentimentCounts.negative }
    ],
    tierToMarket,
    marketToSentiment
  };

  // =========================================================================
  // 2. HEATMAP (Finviz-style top 16 sectors by totalHot DESC + mini sparkline)
  // =========================================================================
  const sectorBuckets = new Map();

  for (const ev of enrichedEvents) {
    const direct = ev.impacts.filter((i) => i.channel === 'direct');
    const pool = direct.length > 0 ? direct : ev.impacts;

    // Prefer specific sectors/industries over generic 'A股上市公司' when available
    const specificRows = pool.filter((im) => !GENERIC_INDUSTRIES.has(resolveSectorLabel(im)));
    const candidateRows = specificRows.length > 0 ? specificRows : pool;

    const eventSectors = new Map();
    for (const im of candidateRows) {
      const sectorName = resolveSectorLabel(im);
      if (!sectorName || sectorName === '宽基指数') continue;
      if (!eventSectors.has(sectorName)) {
        eventSectors.set(sectorName, []);
      }
      eventSectors.get(sectorName).push(im);
    }

    for (const [sector, imList] of eventSectors.entries()) {
      if (!sectorBuckets.has(sector)) {
        sectorBuckets.set(sector, {
          sector,
          eventIds: new Set(),
          events: [],
          totalHot: 0,
          bullish: 0,
          bearish: 0,
          neutral: 0,
          topEvent: null,
          entityScores: new Map()
        });
      }
      const bucket = sectorBuckets.get(sector);
      if (!bucket.eventIds.has(ev.id)) {
        bucket.eventIds.add(ev.id);
        bucket.events.push(ev);
        bucket.totalHot += ev.hot_score;
        if (ev.sentiment === 'positive') bucket.bullish++;
        else if (ev.sentiment === 'negative') bucket.bearish++;
        else bucket.neutral++;

        if (!bucket.topEvent || ev.hot_score > bucket.topEvent.hot_score) {
          bucket.topEvent = ev;
        }
      }

      for (const im of imList) {
        const prev = bucket.entityScores.get(im.entity_id);
        const weight = (im.kind === 'company' ? 2 : 1) + (im.channel === 'direct' ? 2 : 0.5);
        if (!prev) {
          bucket.entityScores.set(im.entity_id, {
            id: im.entity_id,
            name: im.name,
            code: im.code || null,
            score: weight + ev.hot_score * 0.01
          });
        } else {
          prev.score += weight + ev.hot_score * 0.01;
        }
      }
    }
  }

  const allHeatmapSectors = [...sectorBuckets.values()]
    .map((b) => {
      const eventCount = b.eventIds.size;
      const totalHot = Number(b.totalHot.toFixed(1));
      const avgHot = Number((totalHot / Math.max(1, eventCount)).toFixed(1));
      const netScore = Number(((b.bullish - b.bearish) / Math.max(1, eventCount)).toFixed(3));
      let dominantDirection = 'neutral';
      if (netScore > 0.1) dominantDirection = 'positive';
      else if (netScore < -0.1) dominantDirection = 'negative';

      const entities = [...b.entityScores.values()]
        .sort((x, y) => y.score - x.score || x.name.localeCompare(y.name, 'zh-CN'))
        .slice(0, 6)
        .map(({ id, name, code }) => ({ id, name, code }));

      const sparkline = buildSectorSparkline(b.events, avgHot, netScore);

      return {
        sector: b.sector,
        eventCount,
        totalHot,
        avgHot,
        bullish: b.bullish,
        bearish: b.bearish,
        neutral: b.neutral,
        netScore,
        dominantDirection,
        topEventId: b.topEvent?.id || null,
        topEventTitle: b.topEvent?.title || '',
        sparkline,
        entities
      };
    })
    .sort((a, b) => b.totalHot - a.totalHot || b.eventCount - a.eventCount);

  const specificHeatmapSectors = allHeatmapSectors.filter((h) => !GENERIC_INDUSTRIES.has(h.sector));
  const heatmap = (specificHeatmapSectors.length > 0 ? specificHeatmapSectors : allHeatmapSectors).slice(0, 16);

  // =========================================================================
  // 3. CONSTELLATION (Force-directed supply chain & entity nebula, up to 32 nodes)
  // =========================================================================
  const MAX_CONSTELLATION_NODES = 32;
  const entityStats = new Map();

  for (const ev of enrichedEvents) {
    for (const im of ev.impacts) {
      if (im.kind === 'index') continue;
      if (!entityStats.has(im.entity_id)) {
        entityStats.set(im.entity_id, {
          id: im.entity_id,
          name: im.name,
          code: im.code || null,
          kind: im.kind,
          market: im.market || 'CN',
          industry: im.industry || null,
          eventIds: new Set(),
          directEventIds: new Set(),
          maxHot: 0,
          sumHot: 0,
          pos: 0,
          neg: 0,
          topEvent: null
        });
      }
      const st = entityStats.get(im.entity_id);
      if (!st.eventIds.has(ev.id)) {
        st.eventIds.add(ev.id);
        st.sumHot += ev.hot_score;
        if (im.channel === 'direct') st.directEventIds.add(ev.id);
        if (ev.hot_score > st.maxHot) {
          st.maxHot = ev.hot_score;
          st.topEvent = ev;
        }
        if (im.direction === 'positive') st.pos++;
        else if (im.direction === 'negative') st.neg++;
      }
    }
  }

  // Load confirmed relations upfront so connected hubs rank higher in the nebula
  const allRelations = db.prepare(`
    SELECT r.src_id, r.dst_id, r.rel_type
    FROM entity_relations r
    JOIN entities s ON s.id = r.src_id
    JOIN entities d ON d.id = r.dst_id
    WHERE r.confirmed = 1 AND s.status = 'active' AND d.status = 'active'
  `).all();

  const relDegree = new Map();
  for (const r of allRelations) {
    relDegree.set(r.src_id, (relDegree.get(r.src_id) || 0) + 1);
    relDegree.set(r.dst_id, (relDegree.get(r.dst_id) || 0) + 1);
  }

  const rankedEntities = [...entityStats.values()].map((st) => {
    const eventCount = st.eventIds.size;
    const directCount = st.directEventIds.size;
    const hotScore = Number(Math.min(100, st.maxHot + Math.min(8, (eventCount - 1) * 2.5)).toFixed(1));
    let direction = 'neutral';
    if (st.pos > st.neg) direction = 'positive';
    else if (st.neg > st.pos) direction = 'negative';

    const inWatchlist = watchIds.has(st.id);
    const hasSpecificIndustry = !GENERIC_INDUSTRIES.has(String(st.industry || '').trim());
    const deg = relDegree.get(st.id) || 0;
    const rankScore =
      hotScore +
      directCount * 10 +
      eventCount * 4 +
      (inWatchlist ? 14 : 0) +
      Math.min(12, deg * 3.5) +
      (hasSpecificIndustry ? 8 : 0) +
      (st.market === 'HK' || st.market === 'US' ? 8 : 0);

    return {
      id: st.id,
      entity_id: st.id,
      name: st.name,
      code: st.code,
      kind: st.kind,
      market: st.market,
      industry: st.industry,
      eventCount,
      hotScore,
      direction,
      inWatchlist,
      topEventId: st.topEvent?.id || null,
      topEventTitle: st.topEvent?.title || '',
      _rankScore: rankScore
    };
  });

  rankedEntities.sort((a, b) => b._rankScore - a._rankScore || b.hotScore - a.hotScore);
  const selectedNodes = rankedEntities.slice(0, MAX_CONSTELLATION_NODES).map(({ _rankScore, ...n }) => n);
  const selectedNodeIds = new Set(selectedNodes.map((n) => n.id));

  // If fewer than 24 active entities exist, enrich with confirmed 1-hop relation neighbors of active nodes
  if (selectedNodes.length > 0 && selectedNodes.length < 24) {
    const entityByIdStmt = db.prepare(`
      SELECT id, name, code, kind, market, industry FROM entities WHERE id = ? AND status = 'active'
    `);
    for (const r of allRelations) {
      if (selectedNodes.length >= 24) break;
      const missingId = selectedNodeIds.has(r.src_id) && !selectedNodeIds.has(r.dst_id)
        ? r.dst_id
        : (selectedNodeIds.has(r.dst_id) && !selectedNodeIds.has(r.src_id) ? r.src_id : null);
      if (!missingId) continue;
      const row = entityByIdStmt.get(missingId);
      if (!row || row.kind === 'index') continue;
      selectedNodeIds.add(row.id);
      selectedNodes.push({
        id: row.id,
        entity_id: row.id,
        name: row.name,
        code: row.code || null,
        kind: row.kind,
        market: row.market || 'CN',
        industry: row.industry || null,
        eventCount: 0,
        hotScore: 42.0,
        direction: 'neutral',
        inWatchlist: watchIds.has(row.id),
        topEventId: null,
        topEventTitle: ''
      });
    }
  }

  const edges = [];
  const edgePairKeys = new Set();

  // 3a. Confirmed knowledge graph relations between selected nodes
  for (const r of allRelations) {
    if (!selectedNodeIds.has(r.src_id) || !selectedNodeIds.has(r.dst_id)) continue;
    const undirKey = r.src_id < r.dst_id ? `${r.src_id}|${r.dst_id}` : `${r.dst_id}|${r.src_id}`;
    const dirKey = `${r.src_id}|${r.dst_id}|${r.rel_type}`;
    if (edgePairKeys.has(dirKey)) continue;
    edgePairKeys.add(dirKey);
    edgePairKeys.add(undirKey);
    edges.push({
      source: r.src_id,
      target: r.dst_id,
      rel_type: r.rel_type,
      label: REL_LABELS[r.rel_type] || r.rel_type,
      strength: r.rel_type === 'belongs_to' ? 0.76 : 0.92
    });
  }

  // 3b. Strong co-event edges for entities appearing together in the same event
  const coEventCounts = new Map();
  for (const ev of enrichedEvents) {
    const activeIds = [];
    const seen = new Set();
    for (const im of ev.impacts) {
      if (selectedNodeIds.has(im.entity_id) && !seen.has(im.entity_id)) {
        seen.add(im.entity_id);
        activeIds.push(im.entity_id);
        if (activeIds.length >= 4) break;
      }
    }
    for (let i = 0; i < activeIds.length; i++) {
      for (let j = i + 1; j < activeIds.length; j++) {
        const a = activeIds[i] < activeIds[j] ? activeIds[i] : activeIds[j];
        const b = activeIds[i] < activeIds[j] ? activeIds[j] : activeIds[i];
        const key = `${a}|${b}`;
        if (edgePairKeys.has(key)) continue;
        coEventCounts.set(key, (coEventCounts.get(key) || 0) + 1);
      }
    }
  }

  const coEdges = [...coEventCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24);
  for (const [key, cnt] of coEdges) {
    const [source, target] = key.split('|');
    edges.push({
      source,
      target,
      rel_type: 'co_event',
      label: REL_LABELS.co_event,
      strength: Number(Math.min(0.85, 0.45 + cnt * 0.15).toFixed(2))
    });
  }

  const constellation = {
    nodes: selectedNodes,
    edges
  };

  // =========================================================================
  // 4. PULSE WAVE (Chronological 12-16 continuous event pulse points + sentiment KPI)
  // =========================================================================
  const recentForPulse = [...enrichedEvents]
    .sort((a, b) =>
      String(b.last_update_at || b.occurred_at).localeCompare(String(a.last_update_at || a.occurred_at)) ||
      b.hot_score - a.hot_score
    )
    .slice(0, 16)
    .sort((a, b) =>
      String(a.last_update_at || a.occurred_at).localeCompare(String(b.last_update_at || b.occurred_at)) ||
      a.id.localeCompare(b.id)
    );

  const pulsePoints = recentForPulse.map((ev) => ({
    label: formatPulseLabel(ev.last_update_at || ev.occurred_at),
    hotScore: ev.hot_score,
    sentimentValue: ev.sentimentValue,
    market: ev.normMarket,
    eventId: ev.id,
    title: ev.title
  }));

  const totalEvents = enrichedEvents.length;
  const bullishPct = totalEvents > 0 ? Math.round((sentimentCounts.positive / totalEvents) * 100) : 0;
  const bearishPct = totalEvents > 0 ? Math.round((sentimentCounts.negative / totalEvents) * 100) : 0;
  const neutralPct = totalEvents > 0 ? Math.max(0, 100 - bullishPct - bearishPct) : 0;
  const sentimentIndex = totalEvents > 0
    ? Math.max(0, Math.min(100, Math.round(50 + ((sentimentCounts.positive - sentimentCounts.negative) / totalEvents) * 50)))
    : 50;

  const pulseWave = {
    points: pulsePoints,
    sentimentIndex,
    bullishPct,
    bearishPct,
    neutralPct
  };

  // =========================================================================
  // 4b. CANDLESTICK SERIES (16-24 synthetic quant sentiment OHLC + MA5 + volume + shock events)
  // =========================================================================
  const chronoEvents = [...enrichedEvents].sort((a, b) =>
    String(a.last_update_at || a.occurred_at).localeCompare(String(b.last_update_at || b.occurred_at)) ||
    a.id.localeCompare(b.id)
  );
  const topShockIds = new Set(
    [...enrichedEvents]
      .sort((a, b) => b.hot_score - a.hot_score || a.top_tier - b.top_tier)
      .slice(0, 8)
      .map((ev) => ev.id)
  );

  const candlestickSeries = [];
  if (chronoEvents.length > 0) {
    const bucketCount = chronoEvents.length > 24
      ? 20
      : chronoEvents.length;
    const buckets = Array.from({ length: bucketCount }, () => []);
    for (let i = 0; i < chronoEvents.length; i++) {
      const bIdx = Math.min(bucketCount - 1, Math.floor((i * bucketCount) / chronoEvents.length));
      buckets[bIdx].push(chronoEvents[i]);
    }

    let prevClose = 50.0;
    let prevAvgHot = 60.0;
    const closeHistory = [];

    for (let i = 0; i < buckets.length; i++) {
      const bEvents = buckets[i];
      if (bEvents.length === 0) continue;

      let bullishCount = 0;
      let bearishCount = 0;
      let neutralCount = 0;
      let volume = 0;
      let sumHot = 0;
      let sumSent = 0;
      let maxHot = 0;
      let minHot = 100;
      let peakEv = bEvents[0];

      for (const ev of bEvents) {
        if (ev.sentiment === 'positive') bullishCount++;
        else if (ev.sentiment === 'negative') bearishCount++;
        else neutralCount++;
        volume += Math.max(1, Number(ev.doc_count || 1));
        sumHot += ev.hot_score;
        sumSent += ev.sentimentValue;
        if (ev.hot_score > maxHot) {
          maxHot = ev.hot_score;
          peakEv = ev;
        }
        if (ev.hot_score < minHot) minHot = ev.hot_score;
      }

      const avgHot = sumHot / bEvents.length;
      const avgSent = sumSent / bEvents.length;
      const netRatio = (bullishCount - bearishCount) / bEvents.length;

      const open = round1(prevClose);
      const anchor = 50 + avgSent * 24 + netRatio * 8 + ((avgHot - 58) / 42) * 10;
      const momentum = (avgHot - prevAvgHot) * 0.34 + avgSent * 6.5;
      let rawClose = prevClose * 0.46 + anchor * 0.54 + momentum * 0.38;
      if (Math.abs(rawClose - open) < 0.8) {
        rawClose = open + (avgSent >= 0 ? 1.4 : -1.4);
      }
      const close = round1(clamp(rawClose, 12, 92));

      const upperWick = round1(Math.max(1.2, (maxHot / 100) * 5.8 + bullishCount * 1.1));
      const lowerWick = round1(Math.max(1.2, ((100 - minHot) / 100) * 4.6 + bearishCount * 2.0 + neutralCount * 0.7));
      const high = round1(clamp(Math.max(open, close) + upperWick, Math.max(open, close), 98));
      const low = round1(clamp(Math.min(open, close) - lowerWick, 5, Math.min(open, close)));

      closeHistory.push(close);
      const winStart = Math.max(0, closeHistory.length - 5);
      const winSlice = closeHistory.slice(winStart);
      const ma5 = round1(winSlice.reduce((s, v) => s + v, 0) / winSlice.length);

      const isShock = topShockIds.has(peakEv.id) || peakEv.hot_score >= 76;
      const shockEvent = isShock
        ? {
            id: peakEv.id,
            title: peakEv.title,
            direction: peakEv.sentiment,
            hotScore: peakEv.hot_score,
            market: peakEv.normMarket
          }
        : null;

      const lastEv = bEvents[bEvents.length - 1];
      candlestickSeries.push({
        index: candlestickSeries.length,
        label: formatPulseLabel(lastEv.last_update_at || lastEv.occurred_at),
        open,
        high,
        low,
        close,
        ma5,
        volume,
        bullishCount,
        bearishCount,
        neutralCount,
        shockEvent
      });

      prevClose = close;
      prevAvgHot = avgHot;
    }
  }

  // =========================================================================
  // 4c. WIRE BROADCAST (Top 20 high-heat breaking ticker items for 7x24 tape)
  // =========================================================================
  const wireBroadcast = enrichedEvents.slice(0, 20).map((ev) => {
    const directCompany = ev.impacts.find((i) => i.channel === 'direct' && i.kind === 'company');
    const primaryImp = directCompany || ev.impacts.find((i) => i.channel === 'direct') || ev.impacts[0];
    return {
      id: ev.id,
      title: ev.title,
      market: ev.normMarket,
      topTier: Number(ev.top_tier || 3),
      direction: ev.sentiment,
      hotScore: ev.hot_score,
      eventTypeLabel: EVENT_TYPE_LABEL.get(ev.event_type) || '综合动态',
      timeStr: formatPulseLabel(ev.last_update_at || ev.occurred_at),
      entityName: primaryImp?.name || ev.normMarket
    };
  });

  // =========================================================================
  // 5. PORTFOLIO EXPOSURE (Watchlist market/industry breakdown + Top 6 signals)
  // =========================================================================
  const watchedTotal = watchRows.length;
  const byMarketMap = new Map();
  const byIndustryMap = new Map();

  for (const w of watchRows) {
    const mkt = String(w.market || 'CN').toUpperCase();
    byMarketMap.set(mkt, (byMarketMap.get(mkt) || 0) + 1);
    const ind = String(w.industry || '未分类').trim() || '未分类';
    byIndustryMap.set(ind, (byIndustryMap.get(ind) || 0) + 1);
  }

  const byMarket = [...byMarketMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([market, count]) => ({
      market,
      count,
      pct: watchedTotal > 0 ? Number(((count / watchedTotal) * 100).toFixed(1)) : 0
    }));

  const byIndustry = [...byIndustryMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .map(([industry, count]) => ({
      industry,
      count,
      pct: watchedTotal > 0 ? Number(((count / watchedTotal) * 100).toFixed(1)) : 0
    }));

  const confRank = { high: 0, mid: 1, low: 2 };
  const signalCandidates = [];
  for (const ev of enrichedEvents) {
    const directHits = ev.impacts.filter((i) => i.channel === 'direct' && watchIds.has(i.entity_id));
    const chosen = directHits[0];
    if (!chosen) continue;
    signalCandidates.push({
      eventId: ev.id,
      title: ev.title,
      entityName: chosen.name,
      entityCode: chosen.code || null,
      direction: chosen.direction,
      horizon: chosen.horizon,
      hotScore: ev.hot_score,
      topTier: ev.top_tier,
      _conf: confRank[chosen.confidence] ?? 2
    });
  }

  signalCandidates.sort((a, b) =>
    a._conf - b._conf ||
    b.hotScore - a.hotScore ||
    a.topTier - b.topTier
  );

  // If fewer than 6 direct watchlist hits exist, backfill with 1-hop indirect watchlist hits
  const seenSignalEvents = new Set(signalCandidates.map((s) => s.eventId));
  if (signalCandidates.length < 6) {
    for (const ev of enrichedEvents) {
      if (signalCandidates.length >= 6) break;
      if (seenSignalEvents.has(ev.id)) continue;
      const indirectHit = ev.impacts.find((i) => watchIds.has(i.entity_id));
      if (!indirectHit) continue;
      seenSignalEvents.add(ev.id);
      signalCandidates.push({
        eventId: ev.id,
        title: ev.title,
        entityName: indirectHit.name,
        entityCode: indirectHit.code || null,
        direction: indirectHit.direction,
        horizon: indirectHit.horizon,
        hotScore: ev.hot_score,
        topTier: ev.top_tier,
        _conf: 3
      });
    }
  }

  const signals = signalCandidates.slice(0, 6).map(({ _conf, ...s }) => s);

  const portfolioExposure = {
    watchedEntityCount: watchedTotal,
    byMarket,
    byIndustry,
    signals,
    disclaimer: COMPLIANCE_DISCLAIMER
  };

  return {
    generatedAt: nowIso(),
    totalActiveEvents: totalEvents,
    totalDocuments,
    totalEntities,
    totalRelations: allRelations.length,
    sankey,
    heatmap,
    constellation,
    pulseWave,
    candlestickSeries,
    wireBroadcast,
    portfolioExposure
  };
}
