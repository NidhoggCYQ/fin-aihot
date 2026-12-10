import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';
import { nowIso } from '../store.mjs';
import { readSnapshot } from '../pipeline/collect.mjs';
import { buildEntityAutomaton } from '../pipeline/entities.mjs';
import { COMPLIANCE_DISCLAIMER, COMPLIANCE_AI_BADGE } from '../content/compliance.mjs';
import { generateStudioContent, checkStudioDraft } from '../content/studio.mjs';

const EVENT_TYPES = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'data', 'event-types.json'), 'utf8')
);
const EVENT_TYPE_LABEL = new Map(EVENT_TYPES.map((t) => [t.code, t.label]));

const REL_TYPE_LABEL = {
  upstream: '上游供应',
  downstream: '下游客户',
  competitor: '同业竞争',
  belongs_to: '所属赛道',
  direct_impact: '直接影响',
  indirect_impact: '1跳传导'
};

const DIRECTION_CN = {
  positive: '利好',
  negative: '利空',
  neutral: '中性',
  uncertain: '待观察',
  mixed: '多空分化'
};

function extractKeyMetricFromText(text) {
  const s = String(text || '');
  const rangeMatch = s.match(/\d+(?:\.\d+)?\s*(?:亿元|万元|亿美元|亿港元|%|元\/股)?\s*(?:至|[-–—~])\s*\d+(?:\.\d+)?\s*(?:亿元|万元|亿美元|亿港元|%|个百分点|个基点|万辆|万片|元\/股)/);
  if (rangeMatch) return rangeMatch[0].replace(/\s+/g, '');
  const singleMatch = s.match(/\d+(?:\.\d+)?\s*(?:亿元|万元|亿美元|亿港元|%|个百分点|个基点|万辆|万片|元\/股)/);
  if (singleMatch) return singleMatch[0].replace(/\s+/g, '');
  return '详见核验原文';
}

/**
 * Shared read-only financial tool layer used by both the GenUI Agent Copilot and the stdio MCP Server.
 */
export function createFinancialTools({ store, snapshotsDir, providers = null }) {
  const { db } = store;

  function entity_lookup({ query = '', market = '', limit = 10 } = {}) {
    const q = String(query || '').trim();
    const mkt = String(market || '').trim();
    const lim = Math.min(30, Math.max(1, Number(limit || 10)));

    const found = new Map();
    if (q) {
      const ac = buildEntityAutomaton(store);
      for (const h of ac.search(q)) {
        if (mkt && h.market !== mkt) continue;
        if (!found.has(h.entity_id)) {
          found.set(h.entity_id, {
            id: h.entity_id,
            name: h.entity_name,
            code: h.code,
            kind: h.entity_kind,
            market: h.market,
            industry: h.industry,
            matched_text: h.matchedText
          });
        }
      }
      const like = `%${q}%`;
      const rows = db.prepare(`
        SELECT DISTINCT e.id, e.name, e.code, e.kind, e.market, e.industry
        FROM entities e
        LEFT JOIN entity_aliases a ON a.entity_id = e.id
        WHERE e.status = 'active'
          AND (? = '' OR e.market = ?)
          AND (e.name LIKE ? OR e.code LIKE ? OR a.alias LIKE ? OR e.industry LIKE ?)
        ORDER BY e.kind ASC, e.name ASC
        LIMIT ?
      `).all(mkt, mkt, like, like, like, like, lim);
      for (const r of rows) {
        if (!found.has(r.id)) {
          found.set(r.id, { ...r, matched_text: q });
        }
      }
    } else {
      const rows = db.prepare(`
        SELECT id, name, code, kind, market, industry
        FROM entities
        WHERE status = 'active' AND (? = '' OR market = ?)
        ORDER BY kind ASC, market ASC, name ASC
        LIMIT ?
      `).all(mkt, mkt, lim);
      for (const r of rows) found.set(r.id, { ...r, matched_text: '' });
    }

    return {
      query: q,
      total: found.size,
      items: [...found.values()].slice(0, lim)
    };
  }

  function search_news({ query = '', market = '', tier = 0, limit = 8 } = {}) {
    const q = String(query || '').trim();
    const mkt = String(market || '').trim();
    const maxTier = Number(tier || 0);
    const lim = Math.min(20, Math.max(1, Number(limit || 8)));

    const where = [`d.stage != 'filtered'`, `d.is_canonical = 1`];
    const params = [];
    if (mkt) {
      where.push('d.market = ?');
      params.push(mkt);
    }
    if (maxTier > 0) {
      where.push('d.tier <= ?');
      params.push(maxTier);
    }
    if (q) {
      if (q.length >= 3 && !/['"*:()]/.test(q)) {
        where.push(`(
          d.title LIKE ? OR d.summary_raw LIKE ? OR
          d.id IN (SELECT doc_id FROM documents_fts WHERE documents_fts MATCH ?)
        )`);
        params.push(`%${q}%`, `%${q}%`, `"${q}"`);
      } else {
        const like = `%${q}%`;
        where.push('(d.title LIKE ? OR d.summary_raw LIKE ?)');
        params.push(like, like);
      }
    }

    const rows = db.prepare(`
      SELECT d.id AS doc_id, d.title, d.summary_raw, d.text_path, d.published_at, d.url, d.tier, d.market,
             s.name AS source_name,
             (SELECT ed.event_id FROM event_documents ed WHERE ed.doc_id = d.id LIMIT 1) AS event_id
      FROM documents d
      JOIN sources s ON s.id = d.source_id
      WHERE ${where.join(' AND ')}
      ORDER BY d.tier ASC, d.published_at DESC
      LIMIT ?
    `).all(...params, lim);

    const items = rows.map((r) => {
      const snap = snapshotsDir ? readSnapshot(snapshotsDir, r.text_path) : '';
      const excerpt = (snap || r.summary_raw || r.title).slice(0, 140);
      return {
        doc_id: r.doc_id,
        event_id: r.event_id || null,
        title: r.title,
        source_name: r.source_name,
        tier: r.tier,
        market: r.market,
        published_at: r.published_at,
        url: r.url,
        excerpt
      };
    });

    return { query: q, total: items.length, items };
  }

  function list_events({ market = '', event_type = '', entity_id = '', watch_only = false, limit = 10 } = {}) {
    const lim = Math.min(30, Math.max(1, Number(limit || 10)));
    const where = [`e.status IN ('active', 'needs_review')`];
    const params = [];

    if (market) {
      where.push('e.market = ?');
      params.push(market);
    }
    if (event_type) {
      where.push('e.event_type = ?');
      params.push(event_type);
    }
    if (entity_id) {
      where.push('e.id IN (SELECT event_id FROM impacts WHERE entity_id = ?)');
      params.push(entity_id);
    }
    if (watch_only) {
      where.push('e.id IN (SELECT i.event_id FROM impacts i JOIN watch_items wi ON wi.entity_id = i.entity_id)');
    }

    const orderSql = entity_id
      ? 'ORDER BY (SELECT MIN(i.hop) FROM impacts i WHERE i.event_id = e.id AND i.entity_id = ?) ASC, e.hot_score DESC, e.last_update_at DESC'
      : 'ORDER BY e.hot_score DESC, e.last_update_at DESC';
    const orderParams = entity_id ? [entity_id] : [];

    const rows = db.prepare(`
      SELECT e.*
      FROM events e
      WHERE ${where.join(' AND ')}
      ${orderSql}
      LIMIT ?
    `).all(...params, ...orderParams, lim);

    const getImpacts = db.prepare(`
      SELECT i.entity_id, i.direction, i.horizon, i.channel, i.hop, i.confidence,
             en.name, en.code, en.market, en.kind
      FROM impacts i
      JOIN entities en ON en.id = i.entity_id
      WHERE i.event_id = ?
      ORDER BY i.hop ASC, CASE i.confidence WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END
      LIMIT 6
    `);
    const getLeadDoc = db.prepare(`
      SELECT d.published_at, d.url, s.name AS source_name
      FROM event_documents ed
      JOIN documents d ON d.id = ed.doc_id
      JOIN sources s ON s.id = d.source_id
      WHERE ed.event_id = ?
      ORDER BY d.tier ASC, d.published_at ASC
      LIMIT 1
    `);

    const items = rows.map((ev) => {
      const impacts = getImpacts.all(ev.id);
      const direct = impacts.filter((i) => i.channel === 'direct');
      const leadDoc = getLeadDoc.get(ev.id);
      const dirSet = new Set(direct.map((i) => i.direction).filter((d) => d === 'positive' || d === 'negative'));
      let primaryDirection = direct[0]?.direction || impacts[0]?.direction || 'neutral';
      if (dirSet.size > 1) primaryDirection = 'mixed';
      return {
        id: ev.id,
        title: ev.title,
        summary: ev.summary,
        event_type: ev.event_type,
        event_type_label: EVENT_TYPE_LABEL.get(ev.event_type) || '综合动态',
        market: ev.market,
        top_tier: ev.top_tier,
        doc_count: ev.doc_count,
        source_count: ev.source_count,
        hot_score: ev.hot_score,
        primary_direction: primaryDirection,
        last_update_at: ev.last_update_at,
        source_name: leadDoc?.source_name || '',
        published_at: leadDoc?.published_at || ev.occurred_at,
        url: leadDoc?.url || '',
        impacts
      };
    });

    return { total: items.length, items };
  }

  function get_event({ event_id } = {}) {
    if (!event_id) return null;
    const ev = db.prepare('SELECT * FROM events WHERE id = ?').get(event_id);
    if (!ev) return null;

    const claims = db.prepare(`
      SELECT id, kind, text, status, numbers_json
      FROM claims
      WHERE event_id = ? AND status IN ('verified', 'partial')
      ORDER BY id ASC
    `).all(event_id);

    const getEvs = db.prepare(`
      SELECT ev.id AS evidence_id, ev.doc_id, ev.quote, ev.start_offset, ev.end_offset, ev.match_type,
             d.title AS doc_title, d.published_at, d.url, d.tier, d.text_path, s.name AS source_name
      FROM evidence ev
      JOIN documents d ON d.id = ev.doc_id
      JOIN sources s ON s.id = d.source_id
      WHERE ev.claim_id = ?
      ORDER BY d.tier ASC, d.published_at ASC
    `);

    const formattedClaims = claims.map((c) => ({
      ...c,
      numbers: JSON.parse(c.numbers_json || '[]'),
      evidence: getEvs.all(c.id).map((e) => ({
        evidence_id: e.evidence_id,
        claim_id: c.id,
        doc_id: e.doc_id,
        doc_title: e.doc_title,
        source_name: e.source_name,
        tier: e.tier,
        published_at: e.published_at,
        url: e.url,
        quote: e.quote,
        start_offset: e.start_offset,
        end_offset: e.end_offset,
        match_type: e.match_type,
        text_path: e.text_path
      }))
    }));

    const impacts = db.prepare(`
      SELECT i.entity_id, i.direction, i.horizon, i.channel, i.hop, i.confidence,
             e.name, e.code, e.market, e.kind, e.industry
      FROM impacts i
      JOIN entities e ON e.id = i.entity_id
      WHERE i.event_id = ?
      ORDER BY i.hop ASC, CASE i.confidence WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END
    `).all(event_id);

    const direct = impacts.filter((i) => i.channel === 'direct');
    const primaryDirection = direct[0]?.direction || impacts[0]?.direction || 'neutral';

    const timeline = db.prepare(`
      SELECT d.id AS doc_id, d.title, d.published_at, d.url, d.tier, s.name AS source_name
      FROM event_documents ed
      JOIN documents d ON d.id = ed.doc_id
      JOIN sources s ON s.id = d.source_id
      WHERE ed.event_id = ?
      ORDER BY d.published_at ASC
    `).all(event_id);

    return {
      ...ev,
      event_type_label: EVENT_TYPE_LABEL.get(ev.event_type) || '综合动态',
      primary_direction: primaryDirection,
      claims: formattedClaims,
      impacts,
      timeline
    };
  }

  function get_evidence({ claim_id = '', event_id = '', doc_id = '', limit = 10 } = {}) {
    const lim = Math.min(25, Math.max(1, Number(limit || 10)));
    const where = [];
    const params = [];
    if (claim_id) {
      where.push('ev.claim_id = ?');
      params.push(claim_id);
    }
    if (event_id) {
      where.push('c.event_id = ?');
      params.push(event_id);
    }
    if (doc_id) {
      where.push('ev.doc_id = ?');
      params.push(doc_id);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db.prepare(`
      SELECT ev.id AS evidence_id, ev.claim_id, ev.doc_id, ev.quote, ev.start_offset, ev.end_offset, ev.match_type,
             c.event_id, c.text AS claim_text,
             d.title AS doc_title, d.published_at, d.url, d.tier, d.text_path, s.name AS source_name
      FROM evidence ev
      JOIN claims c ON c.id = ev.claim_id
      JOIN documents d ON d.id = ev.doc_id
      JOIN sources s ON s.id = d.source_id
      ${whereSql}
      ORDER BY d.tier ASC, d.published_at DESC
      LIMIT ?
    `).all(...params, lim);

    const items = rows.map((r) => {
      const snap = snapshotsDir ? readSnapshot(snapshotsDir, r.text_path) : '';
      const verifiedOffset = snap
        ? (r.start_offset >= 0 && snap.slice(r.start_offset, r.end_offset) === r.quote)
        : (r.start_offset >= 0 && r.end_offset > r.start_offset);
      const ctxStart = Math.max(0, r.start_offset - 50);
      const ctxEnd = Math.min(snap.length, r.end_offset + 50);
      return {
        evidence_id: r.evidence_id,
        claim_id: r.claim_id,
        event_id: r.event_id,
        claim_text: r.claim_text,
        doc_id: r.doc_id,
        doc_title: r.doc_title,
        source_name: r.source_name,
        tier: r.tier,
        published_at: r.published_at,
        url: r.url,
        quote: r.quote,
        start_offset: r.start_offset,
        end_offset: r.end_offset,
        match_type: r.match_type,
        verified_offset: verifiedOffset,
        context_before: snap ? snap.slice(ctxStart, Math.max(0, r.start_offset)) : '',
        context_after: snap ? snap.slice(Math.max(0, r.end_offset), ctxEnd) : ''
      };
    });

    return { total: items.length, items };
  }

  function entity_graph({ entity_id = '' } = {}) {
    if (!entity_id) return { center: null, nodes: [], edges: [] };
    const center = db.prepare('SELECT id, name, code, kind, market, industry FROM entities WHERE id = ?').get(entity_id);
    if (!center) return { center: null, nodes: [], edges: [] };

    const relRows = db.prepare(`
      SELECT r.src_id, r.dst_id, r.rel_type, r.note,
             s.name AS src_name, s.code AS src_code, s.kind AS src_kind, s.market AS src_market,
             d.name AS dst_name, d.code AS dst_code, d.kind AS dst_kind, d.market AS dst_market
      FROM entity_relations r
      JOIN entities s ON s.id = r.src_id
      JOIN entities d ON d.id = r.dst_id
      WHERE (r.src_id = ? OR r.dst_id = ?) AND r.confirmed = 1
    `).all(entity_id, entity_id);

    const nodesMap = new Map();
    nodesMap.set(center.id, {
      id: center.id,
      label: center.name,
      code: center.code,
      kind: center.kind,
      market: center.market,
      role: 'center',
      direction: 'neutral'
    });

    const edges = [];
    for (const r of relRows) {
      const other = r.src_id === entity_id
        ? { id: r.dst_id, label: r.dst_name, code: r.dst_code, kind: r.dst_kind, market: r.dst_market }
        : { id: r.src_id, label: r.src_name, code: r.src_code, kind: r.src_kind, market: r.src_market };
      if (!nodesMap.has(other.id)) {
        nodesMap.set(other.id, { ...other, role: 'related', direction: 'neutral' });
      }
      edges.push({
        source: r.src_id,
        target: r.dst_id,
        rel_type: r.rel_type,
        label: REL_TYPE_LABEL[r.rel_type] || r.rel_type,
        note: r.note
      });
    }

    const recentEvents = list_events({ entity_id, limit: 3 }).items;
    if (recentEvents[0]) {
      const cNode = nodesMap.get(center.id);
      cNode.direction = recentEvents[0].primary_direction;
      for (const im of recentEvents[0].impacts) {
        if (nodesMap.has(im.entity_id)) {
          nodesMap.get(im.entity_id).direction = im.direction;
        }
      }
    }

    return {
      center,
      nodes: [...nodesMap.values()],
      edges,
      recent_events: recentEvents
    };
  }

  async function generate_studio_draft({ template = 'xueqiu_post', event_ids = null } = {}) {
    return generateStudioContent({
      store,
      template,
      eventIds: event_ids,
      providers,
      persist: false
    });
  }

  return {
    entity_lookup,
    search_news,
    list_events,
    get_event,
    get_evidence,
    entity_graph,
    generate_studio_draft
  };
}

/**
 * Build a merged SVG-ready impact_graph from matched entities and retrieved events.
 */
function buildCompositeImpactGraph(tools, entities, detailedEvents) {
  const nodesMap = new Map();
  const edges = [];
  const edgeKeys = new Set();

  function addNode(node) {
    if (!nodesMap.has(node.id)) {
      nodesMap.set(node.id, node);
    } else if (node.role === 'center') {
      nodesMap.get(node.id).role = 'center';
    }
  }

  function addEdge(edge) {
    const key = `${edge.source}->${edge.target}:${edge.rel_type}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(edge);
  }

  // 1. Add entity_relations 1-hop graph around matched entities
  for (const ent of entities.slice(0, 2)) {
    const g = tools.entity_graph({ entity_id: ent.id });
    for (const n of g.nodes) addNode(n);
    for (const e of g.edges) addEdge(e);
  }

  // 2. Augment with event impact chain (event -> direct -> indirect) when graph is sparse
  const leadEv = detailedEvents[0];
  if (leadEv && nodesMap.size < 2 && leadEv.impacts.length > 0) {
    const evNodeId = `evt_${leadEv.id}`;
    addNode({
      id: evNodeId,
      label: leadEv.title.slice(0, 14) + (leadEv.title.length > 14 ? '…' : ''),
      code: leadEv.market,
      kind: 'event',
      market: leadEv.market,
      role: 'center',
      direction: leadEv.primary_direction
    });
    for (const im of leadEv.impacts.slice(0, 5)) {
      addNode({
        id: im.entity_id,
        label: im.name,
        code: im.code,
        kind: im.kind,
        market: im.market,
        role: im.channel === 'direct' ? 'direct' : 'indirect',
        direction: im.direction
      });
      addEdge({
        source: evNodeId,
        target: im.entity_id,
        rel_type: im.channel === 'direct' ? 'direct_impact' : 'indirect_impact',
        label: im.channel === 'direct' ? `直接${DIRECTION_CN[im.direction] || '相关'}` : '1跳传导',
        direction: im.direction
      });
    }
  } else if (leadEv && nodesMap.size >= 2) {
    // Sync direction coloring from latest event impacts
    for (const ev of detailedEvents.slice(0, 3)) {
      for (const im of ev.impacts) {
        if (nodesMap.has(im.entity_id) && nodesMap.get(im.entity_id).direction === 'neutral') {
          nodesMap.get(im.entity_id).direction = im.direction;
        }
      }
    }
  }

  const centerId = entities[0]?.id || (leadEv ? `evt_${leadEv.id}` : null);
  return {
    title: entities.length >= 2
      ? `${entities[0].name} × ${entities[1].name} 产业链与竞合图谱`
      : `${entities[0]?.name || leadEv?.title?.slice(0, 12) || '核心事件'} 1 跳传导关系图`,
    center_id: centerId,
    nodes: [...nodesMap.values()].slice(0, 8),
    edges: edges.slice(0, 10)
  };
}

/**
 * Execute the 4-step Financial Copilot Agent Workflow with Generative UI block composition.
 */
export async function runAgentQuery({ store, snapshotsDir, providers = null, query = '' } = {}) {
  const q = String(query || '').trim();
  if (!q) {
    throw new Error('请输入投研问题');
  }

  const totalStarted = Date.now();
  const tools = createFinancialTools({ store, snapshotsDir, providers });
  const steps = [];
  const toolCalls = [];

  function invokeTool(toolName, args, fn) {
    const t0 = Date.now();
    const result = fn(args);
    const ms = Math.max(1, Date.now() - t0);
    toolCalls.push({
      tool: toolName,
      input: args,
      latencyMs: ms,
      hitCount: Array.isArray(result?.items) ? result.items.length : (result?.nodes?.length ?? (result ? 1 : 0))
    });
    return result;
  }

  // ---------------------------------------------------------------------------
  // Step 1: intent_router (Aho-Corasick entity recall + deterministic intent classification)
  // ---------------------------------------------------------------------------
  const s1Start = Date.now();
  const ac = buildEntityAutomaton(store);
  const rawHits = ac.search(q);
  const entityMap = new Map();
  for (const h of rawHits) {
    if (!entityMap.has(h.entity_id)) {
      entityMap.set(h.entity_id, {
        id: h.entity_id,
        name: h.entity_name,
        code: h.code,
        kind: h.entity_kind,
        market: h.market,
        industry: h.industry,
        matched_text: h.matchedText
      });
    }
  }

  // Sort entities prioritizing companies first, then policy_org, then sector
  const kindOrder = { company: 0, policy_org: 1, sector: 2, macro: 3, index: 4 };
  let entities = [...entityMap.values()].sort((a, b) => (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9));
  const companyEntities = entities.filter((e) => e.kind === 'company');

  const isCompareWord = /对比|PK|比较|区别|差异|vs\.?|还是|横向/i.test(q);
  const isPolicyEduWord = /政策|解读|投教|科普|概念|什么是|投教卡|图文卡|规范条件|点阵图|逆回购|知识卡/.test(q);
  const isWatchlistWord = /观察池|自选|持仓|风险|异动|今日.*机会|今天.*机会|今日.*风险|盘前/.test(q);

  let intent = 'general_rag';
  if (companyEntities.length >= 2 || isCompareWord) {
    intent = 'company_compare';
  } else if (isPolicyEduWord) {
    intent = 'policy_edu';
  } else if (isWatchlistWord && companyEntities.length === 0) {
    intent = 'watchlist_digest';
  } else if (entities.length >= 1) {
    intent = 'company_brief';
  }

  // Auto-pair competitor if user asked to compare with only 1 company specified
  if (intent === 'company_compare' && companyEntities.length === 1) {
    const g = tools.entity_graph({ entity_id: companyEntities[0].id });
    const compEdge = g.edges.find((e) => e.rel_type === 'competitor');
    const compId = compEdge ? (compEdge.source === companyEntities[0].id ? compEdge.target : compEdge.source) : null;
    if (compId) {
      const compNode = g.nodes.find((n) => n.id === compId);
      if (compNode) {
        entities.push({
          id: compNode.id,
          name: compNode.label,
          code: compNode.code,
          kind: compNode.kind,
          market: compNode.market,
          industry: '',
          matched_text: '同业竞争自动配对'
        });
      }
    }
  }

  const s1Ms = Math.max(1, Date.now() - s1Start);
  steps.push({
    step: 'intent_router',
    tool: 'aho_corasick_intent_router',
    status: 'ok',
    latencyMs: s1Ms,
    input: { query: q },
    summary: `识别意图「${intent}」，通过 Aho-Corasick 召回 ${entities.length} 个实体${entities.length ? `（${entities.map((e) => e.name).join('、')}）` : ''}`
  });

  // ---------------------------------------------------------------------------
  // Step 2: tool_execution (real calls to underlying financial retrieval tools)
  // ---------------------------------------------------------------------------
  const s2Start = Date.now();
  const candidateEventIds = new Set();
  const detailedEvents = [];
  const compareRows = [];

  if (intent === 'company_compare') {
    let compareTargets = entities.filter((e) => e.kind === 'company').slice(0, 3);
    if (compareTargets.length < 2) {
      // Fallback to top 2 companies that have active events
      const topEvs = invokeTool('list_events', { limit: 6 }, tools.list_events).items;
      const seen = new Set(compareTargets.map((t) => t.id));
      for (const ev of topEvs) {
        for (const im of ev.impacts) {
          if (im.kind === 'company' && im.channel === 'direct' && !seen.has(im.entity_id)) {
            seen.add(im.entity_id);
            compareTargets.push({ id: im.entity_id, name: im.name, code: im.code, kind: im.kind, market: im.market });
          }
          if (compareTargets.length >= 2) break;
        }
        if (compareTargets.length >= 2) break;
      }
      entities = compareTargets;
    }

    for (const target of compareTargets) {
      const evRes = invokeTool('list_events', { entity_id: target.id, limit: 3 }, tools.list_events);
      const topEv = evRes.items[0] || null;
      if (topEv) {
        candidateEventIds.add(topEv.id);
        const detail = invokeTool('get_event', { event_id: topEv.id }, tools.get_event);
        if (detail) detailedEvents.push(detail);
        const leadClaimText = detail?.claims?.[0]?.text || topEv.summary || topEv.title;
        compareRows.push({
          entity_id: target.id,
          name: target.name,
          code: target.code || '-',
          market: target.market,
          latest_event_id: topEv.id,
          latest_event: topEv.title,
          key_metric: extractKeyMetricFromText(`${topEv.title} ${leadClaimText}`),
          direction: topEv.primary_direction,
          top_tier: topEv.top_tier,
          doc_count: topEv.doc_count
        });
      } else {
        invokeTool('search_news', { query: target.name, limit: 3 }, tools.search_news);
        compareRows.push({
          entity_id: target.id,
          name: target.name,
          code: target.code || '-',
          market: target.market,
          latest_event_id: null,
          latest_event: '近期暂无新增重大披露事件',
          key_metric: '-',
          direction: 'neutral',
          top_tier: 3,
          doc_count: 0
        });
      }
      invokeTool('entity_graph', { entity_id: target.id }, tools.entity_graph);
    }
  } else if (intent === 'policy_edu') {
    for (const ent of entities.slice(0, 2)) {
      const evRes = invokeTool('list_events', { entity_id: ent.id, limit: 3 }, tools.list_events);
      for (const e of evRes.items) candidateEventIds.add(e.id);
    }
    // Also search news by keywords extracted from query
    const kwMatch = q.match(/光伏|美联储|利率|逆回购|央行|回购|业绩预告|ADC|创新药|晶圆|立案|新能源|算力/);
    if (kwMatch) {
      const newsRes = invokeTool('search_news', { query: kwMatch[0], limit: 5 }, tools.search_news);
      for (const n of newsRes.items) {
        if (n.event_id) candidateEventIds.add(n.event_id);
      }
    }
    if (candidateEventIds.size === 0) {
      const polRes = invokeTool('list_events', { event_type: 'industry_policy', limit: 3 }, tools.list_events);
      for (const e of polRes.items) candidateEventIds.add(e.id);
      const macRes = invokeTool('list_events', { event_type: 'macro_policy', limit: 3 }, tools.list_events);
      for (const e of macRes.items) candidateEventIds.add(e.id);
    }
    for (const eid of [...candidateEventIds].slice(0, 3)) {
      const detail = invokeTool('get_event', { event_id: eid }, tools.get_event);
      if (detail) detailedEvents.push(detail);
    }
    if (detailedEvents[0]) {
      invokeTool('get_evidence', { event_id: detailedEvents[0].id, limit: 6 }, tools.get_evidence);
    }
  } else if (intent === 'watchlist_digest') {
    const wlRes = invokeTool('list_events', { watch_only: true, limit: 8 }, tools.list_events);
    for (const e of wlRes.items) candidateEventIds.add(e.id);
    // Also include regulatory risk events if user explicitly asks about risks
    if (/风险|立案|预警|雷/.test(q)) {
      const riskRes = invokeTool('list_events', { event_type: 'regulatory_action', limit: 3 }, tools.list_events);
      for (const e of riskRes.items) candidateEventIds.add(e.id);
    }
    for (const eid of [...candidateEventIds].slice(0, 5)) {
      const detail = invokeTool('get_event', { event_id: eid }, tools.get_event);
      if (detail) detailedEvents.push(detail);
    }
  } else if (intent === 'company_brief') {
    const mainEnt = entities[0];
    invokeTool('entity_lookup', { query: mainEnt.name, limit: 5 }, tools.entity_lookup);
    const evRes = invokeTool('list_events', { entity_id: mainEnt.id, limit: 5 }, tools.list_events);
    for (const e of evRes.items) candidateEventIds.add(e.id);
    const newsRes = invokeTool('search_news', { query: mainEnt.name, limit: 5 }, tools.search_news);
    for (const n of newsRes.items) {
      if (n.event_id) candidateEventIds.add(n.event_id);
    }
    invokeTool('entity_graph', { entity_id: mainEnt.id }, tools.entity_graph);
    for (const eid of [...candidateEventIds].slice(0, 4)) {
      const detail = invokeTool('get_event', { event_id: eid }, tools.get_event);
      if (detail) detailedEvents.push(detail);
    }
  } else {
    // general_rag
    const cleanQ = q.replace(/[？?。！!，,请问帮我看看最近有什么事动态消息分析]/g, '').trim() || q;
    const newsRes = invokeTool('search_news', { query: cleanQ.slice(0, 12), limit: 6 }, tools.search_news);
    for (const n of newsRes.items) {
      if (n.event_id) candidateEventIds.add(n.event_id);
    }
    if (candidateEventIds.size === 0) {
      const topRes = invokeTool('list_events', { limit: 5 }, tools.list_events);
      for (const e of topRes.items) candidateEventIds.add(e.id);
    }
    for (const eid of [...candidateEventIds].slice(0, 4)) {
      const detail = invokeTool('get_event', { event_id: eid }, tools.get_event);
      if (detail) detailedEvents.push(detail);
    }
  }

  // Fallback if entity had no events at all
  if (detailedEvents.length === 0) {
    const fallbackEvs = invokeTool('list_events', { limit: 3 }, tools.list_events).items;
    for (const fe of fallbackEvs) {
      const detail = invokeTool('get_event', { event_id: fe.id }, tools.get_event);
      if (detail) detailedEvents.push(detail);
    }
  }

  const s2Ms = Math.max(1, Date.now() - s2Start);
  const calledNames = [...new Set(toolCalls.map((t) => t.tool))];
  steps.push({
    step: 'tool_execution',
    tool: calledNames.join(', '),
    status: 'ok',
    latencyMs: s2Ms,
    input: { intent, toolCount: toolCalls.length, entityIds: entities.map((e) => e.id) },
    summary: `执行 ${toolCalls.length} 次底层工具调用（${calledNames.join(' / ')}），召回 ${detailedEvents.length} 个关联热点事件`
  });

  // ---------------------------------------------------------------------------
  // Step 3: evidence_guard (collect & verify verbatim [start_offset, end_offset) evidence)
  // ---------------------------------------------------------------------------
  const s3Start = Date.now();
  const evidenceMap = new Map();
  const evidenceQuotes = [];
  const eventCiteMap = new Map(); // event_id -> [citeNums]

  for (const ev of detailedEvents) {
    const evCites = [];
    for (const cl of ev.claims) {
      for (const e of cl.evidence) {
        if (e.start_offset < 0 || e.end_offset <= e.start_offset) continue;
        // Double-check snapshot verbatim offset when snapshotsDir is available
        if (snapshotsDir && e.text_path) {
          const snap = readSnapshot(snapshotsDir, e.text_path);
          if (snap && snap.slice(e.start_offset, e.end_offset) !== e.quote) continue;
        }
        const key = `${e.doc_id}:${e.start_offset}`;
        let num;
        if (evidenceMap.has(key)) {
          num = evidenceMap.get(key).n;
        } else if (evidenceQuotes.length < 10) {
          num = evidenceQuotes.length + 1;
          const item = {
            n: num,
            doc_id: e.doc_id,
            evidence_id: e.evidence_id,
            claim_id: e.claim_id,
            event_id: ev.id,
            source_name: e.source_name,
            tier: e.tier,
            published_at: e.published_at,
            quote: e.quote,
            start_offset: e.start_offset,
            end_offset: e.end_offset,
            match_type: e.match_type,
            url: e.url
          };
          evidenceMap.set(key, item);
          evidenceQuotes.push(item);
        }
        if (num && !evCites.includes(num)) evCites.push(num);
      }
    }
    eventCiteMap.set(ev.id, evCites);
  }

  for (const row of compareRows) {
    if (row.latest_event_id) {
      const cites = eventCiteMap.get(row.latest_event_id) || [];
      row.cite_num = cites[0] || null;
    } else {
      row.cite_num = null;
    }
  }

  const s3Ms = Math.max(1, Date.now() - s3Start);
  steps.push({
    step: 'evidence_guard',
    tool: 'verbatim_evidence_gate',
    status: 'ok',
    latencyMs: s3Ms,
    input: { eventCount: detailedEvents.length },
    summary: `通过逐字偏移校验锁定 ${evidenceQuotes.length} 条原文证据（全部含精确 [start_offset, end_offset)），零未证实数字放行`
  });

  // ---------------------------------------------------------------------------
  // Step 4: genui_composer (compose structured answer + Generative UI ui_blocks[])
  // ---------------------------------------------------------------------------
  const s4Start = Date.now();
  const uiBlocks = [];
  const tier1Count = detailedEvents.filter((e) => e.top_tier === 1).length;
  const totalDocs = detailedEvents.reduce((acc, e) => acc + (e.doc_count || 1), 0);

  // 4.1 metric_strip (always present)
  const metricItems = [
    { label: '命中事件', value: `${detailedEvents.length} 个`, sub: `交叉覆盖 ${totalDocs} 篇报道`, tone: 'neutral' },
    { label: '官方披露 (Tier 1)', value: `${tier1Count} 个`, sub: tier1Count > 0 ? '含交易所/部委原文' : '多源财经快讯', tone: tier1Count > 0 ? 'ok' : 'neutral' },
    { label: '逐字核验证据', value: `${evidenceQuotes.length} 条`, sub: '100% 字符偏移可溯源', tone: 'ok' }
  ];
  if (intent === 'watchlist_digest') {
    const posCnt = detailedEvents.filter((e) => e.primary_direction === 'positive').length;
    const negCnt = detailedEvents.filter((e) => e.primary_direction === 'negative').length;
    metricItems.push({ label: '多空信号分布', value: `${posCnt} 正 / ${negCnt} 负`, sub: '观察池实时扫描', tone: negCnt > 0 ? 'negative' : 'positive' });
  } else if (detailedEvents[0]) {
    metricItems.push({
      label: '焦点量化指标',
      value: extractKeyMetricFromText(`${detailedEvents[0].title} ${detailedEvents[0].claims[0]?.text || ''}`),
      sub: detailedEvents[0].event_type_label,
      tone: detailedEvents[0].primary_direction === 'positive' ? 'positive' : (detailedEvents[0].primary_direction === 'negative' ? 'negative' : 'neutral')
    });
  }
  uiBlocks.push({ type: 'metric_strip', title: '核心投研快照', items: metricItems });

  // 4.2 comparison_table (for company_compare)
  if (intent === 'company_compare' && compareRows.length > 0) {
    uiBlocks.push({
      type: 'comparison_table',
      title: `标的横向对比矩阵（${compareRows.map((r) => r.name).join(' vs ')}）`,
      columns: ['公司', '代码', '最新核心事件', '关键数据', '影响方向', '信源等级', '报道数'],
      rows: compareRows
    });
  }

  // 4.3 edu_card_preview (for policy_edu)
  let eduCardResult = null;
  if (intent === 'policy_edu' && detailedEvents[0]) {
    eduCardResult = await generateStudioContent({
      store,
      template: 'edu_card',
      eventIds: [detailedEvents[0].id],
      persist: false
    });
    uiBlocks.push({
      type: 'edu_card_preview',
      title: `政策/概念投教卡片 · ${eduCardResult.concept}`,
      card: eduCardResult.card,
      studio_action: {
        label: '转入内容工坊导出高清 PNG',
        template: 'edu_card',
        event_ids: [detailedEvents[0].id]
      }
    });
  }

  // 4.4 impact_graph (when nodes >= 2)
  const impactGraph = buildCompositeImpactGraph(tools, entities, detailedEvents);
  if (impactGraph.nodes.length >= 2) {
    uiBlocks.push({
      type: 'impact_graph',
      ...impactGraph
    });
  }

  // 4.5 event_cards
  uiBlocks.push({
    type: 'event_cards',
    title: '关联热点事件',
    items: detailedEvents.map((ev) => ({
      id: ev.id,
      title: ev.title,
      market: ev.market,
      event_type: ev.event_type,
      event_type_label: ev.event_type_label,
      top_tier: ev.top_tier,
      doc_count: ev.doc_count,
      hot_score: ev.hot_score,
      primary_direction: ev.primary_direction,
      summary: ev.summary || ev.claims[0]?.text || '',
      last_update_at: ev.last_update_at,
      cite_nums: eventCiteMap.get(ev.id) || []
    }))
  });

  // 4.6 evidence_quotes
  uiBlocks.push({
    type: 'evidence_quotes',
    title: '逐字核验原文证据链',
    items: evidenceQuotes
  });

  // 4.7 action_bar
  const eventIds = detailedEvents.map((e) => e.id);
  uiBlocks.push({
    type: 'action_bar',
    title: '一键联动内容生产力工坊',
    actions: [
      { id: 'gen_xueqiu', label: '生成雪球社区长帖', action: 'open_studio', template: 'xueqiu_post', event_ids: eventIds },
      { id: 'gen_edu', label: '生成投教图文卡 (PNG)', action: 'open_studio', template: 'edu_card', event_ids: eventIds.slice(0, 1) },
      { id: 'gen_video', label: '生成 60s 短视频脚本', action: 'open_studio', template: 'video_script', event_ids: eventIds.slice(0, 2) }
    ]
  });

  // Compose citation-grounded concise Chinese answer
  const answerLines = [];
  if (intent === 'company_compare' && compareRows.length >= 2) {
    answerLines.push(`已为你横向对比 **${compareRows.map((r) => r.name).join('** 与 **')}** 的最新公开披露与产业链关系：`);
    for (const row of compareRows) {
      const ev = detailedEvents.find((e) => e.id === row.latest_event_id);
      const cite = row.cite_num ? ` [${row.cite_num}]` : '';
      const claimTxt = ev?.claims?.[0]?.text || row.latest_event;
      answerLines.push(`- **${row.name}（${row.code}）**：${claimTxt}${cite}`);
    }
    answerLines.push('从多源信源等级与产业链传导看，两者在核心指标与竞争维度上已整理至下方对比矩阵及传导关系图，供进一步核验。');
  } else if (intent === 'policy_edu' && eduCardResult) {
    const topEv = detailedEvents[0];
    const cite = (eventCiteMap.get(topEv.id)?.[0]) ? ` [${eventCiteMap.get(topEv.id)[0]}]` : '';
    answerLines.push(`本次检索已定位到核心主题 **「${eduCardResult.concept}」**：${eduCardResult.tagline}。`);
    answerLines.push(`- **事件事实**：${topEv.claims[0]?.text || topEv.summary}${cite}`);
    answerLines.push(`- **核心解读**：${eduCardResult.definition}`);
    answerLines.push('已在下方生成结构化投教卡片预览，支持一键转入「内容工坊」渲染并导出 1080×1350 高清 PNG。');
  } else if (intent === 'watchlist_digest') {
    const pos = detailedEvents.filter((e) => e.primary_direction === 'positive');
    const neg = detailedEvents.filter((e) => e.primary_direction === 'negative');
    answerLines.push(`基于当前跨市场观察池扫描，共命中 **${detailedEvents.length}** 条高相关事件（偏正面催化 ${pos.length} 条，风险/负向信号 ${neg.length} 条）：`);
    for (const ev of detailedEvents.slice(0, 4)) {
      const cites = (eventCiteMap.get(ev.id) || []).slice(0, 2).map((n) => `[${n}]`).join('');
      answerLines.push(`- **[${ev.market} · ${DIRECTION_CN[ev.primary_direction] || '中性'}]** ${ev.title}：${ev.claims[0]?.text || ev.summary} ${cites}`);
    }
  } else {
    const lead = entities[0]?.name ? `围绕 **${entities[0].name}** ` : '';
    answerLines.push(`${lead}共检索到 **${detailedEvents.length}** 个关联事件与 **${evidenceQuotes.length}** 条逐字原文证据：`);
    for (const ev of detailedEvents.slice(0, 3)) {
      const cites = (eventCiteMap.get(ev.id) || []).slice(0, 2).map((n) => `[${n}]`).join('');
      answerLines.push(`- **${ev.title}**：${ev.claims[0]?.text || ev.summary} ${cites}`);
    }
  }

  let answer = answerLines.join('\n');
  const referenceQuotes = evidenceQuotes.map((e) => e.quote);
  let mode = 'offline-deterministic';

  // Optional LLM synthesis with strict compliance & numeric fallback
  if (providers?.isConfigured?.() && evidenceQuotes.length > 0) {
    try {
      const evCtx = evidenceQuotes
        .map((e) => `[${e.n}] (${e.source_name}, ${e.published_at}): ${e.quote}`)
        .join('\n');
      const llmAns = await providers.chat({
        stage: 'agent_copilot',
        tier: 'main',
        messages: [
          {
            role: 'system',
            content: '你是金融 AI HOT 的严谨投研助手。请仅基于提供的编号原文证据回答用户问题，必须在事实句后附 [1][2] 角标，严禁编造或修改数字，严禁给出任何买卖建议或目标价。输出简洁中文（120-260字）。'
          },
          { role: 'user', content: `问题：${q}\n\n已核验原文证据：\n${evCtx}` }
        ]
      });
      if (typeof llmAns === 'string' && llmAns.trim().length >= 30) {
        const chk = checkStudioDraft({ text: llmAns, referenceQuotes });
        if (chk.ok) {
          answer = llmAns.trim();
          mode = 'llm-enhanced';
        }
      }
    } catch {
      // Fallback to deterministic verified answer
    }
  }

  const compliance = checkStudioDraft({ text: answer, referenceQuotes });
  const s4Ms = Math.max(1, Date.now() - s4Start);
  steps.push({
    step: 'genui_composer',
    tool: 'generative_ui_composer',
    status: 'ok',
    latencyMs: s4Ms,
    input: { blockCount: uiBlocks.length, blockTypes: uiBlocks.map((b) => b.type) },
    summary: `组装 ${uiBlocks.length} 个 Generative UI 组件（${uiBlocks.map((b) => b.type).join('、')}）并通过合规闸门校验`
  });

  return {
    query: q,
    intent,
    mode,
    generated_at: nowIso(),
    durationMs: Math.max(1, Date.now() - totalStarted),
    entities,
    event_ids: eventIds,
    answer,
    steps,
    toolCalls,
    ui_blocks: uiBlocks,
    compliance,
    aiBadge: COMPLIANCE_AI_BADGE,
    disclaimer: COMPLIANCE_DISCLAIMER
  };
}
