import { newId, nowIso } from '../store.mjs';
import { cosineSimilarity } from '../providers.mjs';
import { readSnapshot } from './collect.mjs';

function matchEventType(text) {
  if (/立案|行政处罚|监管执法|违法违规|警示函|纪律处分/.test(text)) return 'regulatory_action';
  if (/问询函|关注函|监管函/.test(text)) return 'inquiry';
  if (/业绩预告|业绩快报|预增|预减|扭亏|首亏/.test(text)) return 'earnings_preannounce';
  if (/回购.*股份|股份回购|回购金额|回购方案|拟.*回购/.test(text)) return 'buyback';
  if (/并购|重组|收购股权|要约收购/.test(text)) return 'm_and_a';
  if (/美联储|FOMC|央行|逆回购|降息|加息|LPR|MLF|货币政策|财政政策|降准/.test(text)) return 'macro_policy';
  if (/规范条件|征求意见稿|部委|工信部|发改委|国务院.*意见|产业政策/.test(text)) return 'industry_policy';
  if (/PMI|CPI|PPI|GDP|社融|进出口数据|非农/.test(text)) return 'macro_data';
  if (/增持|减持/.test(text)) return 'holding_change';
  if (/定增|配股|可转债|募资|发行股份/.test(text)) return 'equity_financing';
  if (/分红|派息|利润分配/.test(text)) return 'dividend';
  if (/诉讼|仲裁/.test(text)) return 'litigation';
  if (/中标|重大合同|框架协议/.test(text)) return 'major_contract';
  if (/停产|安全事故|召回/.test(text)) return 'incident';
  if (/获批上市|创新药|量产|交付量|产能利用率|新架构|产品发布/.test(text)) return 'product';
  if (/年报|半年报|季报|定期报告|总营收.*亿美元|财季/.test(text)) return 'periodic_report';
  if (/涨价|跌价|价格变动|报价上调|现货价格/.test(text)) return 'price_move';
  return null;
}

/**
 * Rule-based financial event type classifier (18 canonical types from data/event-types.json).
 * Checks headline first (high signal), then falls back to full text.
 */
export function inferEventType(title, body = '') {
  return matchEventType(title || '') || matchEventType(`${title || ''} ${body || ''}`) || 'other_corporate';
}

export function float32ToBlob(vec) {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

export function blobToFloat32(buf) {
  if (!buf) return null;
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}

function jaccard(setA, setB) {
  if (setA.size === 0 && setB.size === 0) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function hasIntersection(setA, setB) {
  for (const x of setA) if (setB.has(x)) return true;
  return false;
}

function averageVectors(vecA, countA, vecB) {
  const out = new Float32Array(vecA.length);
  const total = countA + 1;
  let norm = 0;
  for (let i = 0; i < vecA.length; i++) {
    out[i] = (vecA[i] * countA + vecB[i]) / total;
    norm += out[i] * out[i];
  }
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < out.length; i++) out[i] /= norm;
  }
  return out;
}

/**
 * Run Stage ⑤: 72-hour incremental single-pass event clustering with hard entity constraints.
 */
export async function runClusterStage({
  store,
  snapshotsDir,
  providers,
  mergeThreshold = 0.58,
  reviewThreshold = 0.46,
  windowHours = 72,
  useHardEntityConstraint = true,
  entityWeight = 0.30
} = {}) {
  const { db } = store;
  const docs = db.prepare(`
    SELECT id, source_id, external_id, title, summary_raw, text_path, published_at, market, tier, dup_group
    FROM documents
    WHERE stage = 'entities_done' AND is_canonical = 1
    ORDER BY published_at ASC
  `).all();

  if (docs.length === 0) return { processed: 0, createdEvents: 0, mergedDocs: 0 };

  const getDocMentions = db.prepare(`
    SELECT m.entity_id, m.role, e.kind
    FROM mentions m
    JOIN entities e ON e.id = m.entity_id
    WHERE m.doc_id = ?
  `);

  const getEventDocs = db.prepare(`
    SELECT d.id, d.source_id, d.external_id, d.dup_group, d.tier
    FROM event_documents ed
    JOIN documents d ON d.id = ed.doc_id
    WHERE ed.event_id = ?
  `);

  const countGroupReprints = db.prepare(`
    SELECT COUNT(*) AS c FROM documents WHERE dup_group = ?
  `);
  const listGroupSources = db.prepare(`
    SELECT DISTINCT source_id FROM documents WHERE dup_group = ?
  `);

  // Load active events within 72h window
  const cutoffIso = new Date(Date.now() - windowHours * 3600 * 1000).toISOString();
  const activeEventRows = db.prepare(`
    SELECT id, title, event_type, market, occurred_at, first_seen_at, last_update_at,
           doc_count, source_count, top_tier, centroid, status
    FROM events
    WHERE status IN ('active', 'needs_review') AND last_update_at >= ?
  `).all(cutoffIso);

  const activeEvents = activeEventRows.map((ev) => {
    const members = getEventDocs.all(ev.id);
    const subjectIds = new Set();
    const companySubjectIds = new Set();
    const extIds = new Set();
    for (const mDoc of members) {
      if (mDoc.external_id) extIds.add(`${mDoc.source_id}:${mDoc.external_id}`);
      for (const mn of getDocMentions.all(mDoc.id)) {
        if (mn.role === 'subject' || mn.role === 'related') subjectIds.add(mn.entity_id);
        if (mn.kind === 'company' && mn.role === 'subject') companySubjectIds.add(mn.entity_id);
      }
    }
    return {
      ...ev,
      centroidVec: blobToFloat32(ev.centroid),
      memberCount: members.length || 1,
      subjectIds,
      companySubjectIds,
      extIds
    };
  });

  const insertEvent = db.prepare(`
    INSERT INTO events (
      id, title, event_type, market, occurred_at, first_seen_at, last_update_at,
      doc_count, source_count, top_tier, centroid, status, understand_ver
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0)
  `);
  const insertEventDoc = db.prepare(`
    INSERT OR IGNORE INTO event_documents (event_id, doc_id, score, added_by, added_at)
    VALUES (?, ?, ?, 'auto', ?)
  `);
  const updateEvent = db.prepare(`
    UPDATE events
    SET last_update_at = ?, doc_count = ?, source_count = ?, top_tier = ?,
        centroid = ?, status = ?, understand_ver = 0
    WHERE id = ?
  `);
  const updateDocEmbedding = db.prepare(`
    UPDATE documents SET embedding = ?, stage = 'clustered' WHERE id = ?
  `);
  const insertReview = db.prepare(`
    INSERT INTO review_queue (id, kind, target_id, reason, payload_json, status, created_at)
    VALUES (?, 'low_conf_cluster', ?, ?, ?, 'open', ?)
  `);

  let createdEvents = 0;
  let mergedDocs = 0;

  for (const doc of docs) {
    const body = readSnapshot(snapshotsDir, doc.text_path) || doc.summary_raw;
    const vec = await providers.embed(`${doc.title}\n${body.slice(0, 500)}`, { stage: 'cluster_embed' });
    const vecBlob = float32ToBlob(vec);
    const eventType = inferEventType(doc.title, body);

    const mentions = getDocMentions.all(doc.id);
    const docSubjects = new Set(mentions.filter((m) => m.role === 'subject' || m.role === 'related').map((m) => m.entity_id));
    const docCompanySubjects = new Set(mentions.filter((m) => m.kind === 'company' && m.role === 'subject').map((m) => m.entity_id));
    const extKey = doc.external_id ? `${doc.source_id}:${doc.external_id}` : null;

    let bestEvent = null;
    let bestScore = -1;

    for (const ev of activeEvents) {
      // Hard Rule 1: Same official external_id -> force merge
      if (extKey && ev.extIds.has(extKey)) {
        bestEvent = ev;
        bestScore = 1.0;
        break;
      }

      // Hard Rule 2: Disjoint company subjects -> FORBID MERGE (prevents BYD & CATL earnings mixing!)
      if (useHardEntityConstraint && docCompanySubjects.size > 0 && ev.companySubjectIds.size > 0) {
        if (!hasIntersection(docCompanySubjects, ev.companySubjectIds)) {
          continue;
        }
      }

      // Dimension guard in case embedding model changed mid-lifecycle
      const cos = ev.centroidVec && ev.centroidVec.length === vec.length
        ? Math.max(0, cosineSimilarity(vec, ev.centroidVec))
        : 0;
      const entityJac = jaccard(docSubjects, ev.subjectIds);
      const sameType = eventType === ev.event_type ? 1 : 0;
      const deltaHours = Math.abs(Date.parse(doc.published_at) - Date.parse(ev.last_update_at)) / 3600000;
      const timeDecay = Math.min(0.15, (deltaHours / 72) * 0.15);

      const cosWeight = 0.85 - entityWeight;
      const score = cosWeight * cos + entityWeight * entityJac + 0.15 * sameType - timeDecay;
      if (score > bestScore) {
        bestScore = score;
        bestEvent = ev;
      }
    }

    const now = nowIso();
    const reprintCount = doc.dup_group ? Number(countGroupReprints.get(doc.dup_group)?.c || 1) : 1;

    if (bestEvent && bestScore >= reviewThreshold) {
      insertEventDoc.run(bestEvent.id, doc.id, Number(bestScore.toFixed(4)), now);
      updateDocEmbedding.run(vecBlob, doc.id);

      // Recompute event aggregates including folded reprints
      const memberRows = getEventDocs.all(bestEvent.id);
      const totalDocs = memberRows.reduce(
        (acc, r) => acc + Number(r.dup_group ? countGroupReprints.get(r.dup_group)?.c || 1 : 1),
        0
      );
      const sourceSet = new Set();
      for (const r of memberRows) {
        sourceSet.add(r.source_id);
        if (r.dup_group) {
          for (const gs of listGroupSources.all(r.dup_group)) sourceSet.add(gs.source_id);
        }
      }
      const uniqueSources = sourceSet.size;
      const bestTier = Math.min(...memberRows.map((r) => r.tier));
      const newCentroid = bestEvent.centroidVec && bestEvent.centroidVec.length === vec.length
        ? averageVectors(bestEvent.centroidVec, bestEvent.memberCount, vec)
        : vec;
      const nextStatus = bestScore >= mergeThreshold ? 'active' : 'needs_review';
      const latestAt = doc.published_at > bestEvent.last_update_at ? doc.published_at : bestEvent.last_update_at;

      updateEvent.run(
        latestAt,
        totalDocs,
        uniqueSources,
        bestTier,
        float32ToBlob(newCentroid),
        nextStatus,
        bestEvent.id
      );

      if (nextStatus === 'needs_review') {
        insertReview.run(
          newId('rq'),
          bestEvent.id,
          `低置信度聚类归入 (score=${bestScore.toFixed(2)})`,
          JSON.stringify({ doc_id: doc.id, score: bestScore }),
          now
        );
      }

      // Sync in-memory active event cache
      bestEvent.centroidVec = newCentroid;
      bestEvent.memberCount = memberRows.length;
      bestEvent.last_update_at = latestAt;
      bestEvent.top_tier = bestTier;
      for (const s of docSubjects) bestEvent.subjectIds.add(s);
      for (const c of docCompanySubjects) bestEvent.companySubjectIds.add(c);
      if (extKey) bestEvent.extIds.add(extKey);

      mergedDocs++;
    } else {
      const eventId = newId('ev');
      insertEvent.run(
        eventId,
        doc.title,
        eventType,
        doc.market || 'CN',
        doc.published_at,
        doc.published_at,
        doc.published_at,
        reprintCount,
        1,
        doc.tier,
        vecBlob
      );
      insertEventDoc.run(eventId, doc.id, 1.0, now);
      updateDocEmbedding.run(vecBlob, doc.id);

      activeEvents.push({
        id: eventId,
        title: doc.title,
        event_type: eventType,
        market: doc.market || 'CN',
        occurred_at: doc.published_at,
        first_seen_at: doc.published_at,
        last_update_at: doc.published_at,
        doc_count: reprintCount,
        source_count: 1,
        top_tier: doc.tier,
        centroidVec: vec,
        memberCount: 1,
        subjectIds: new Set(docSubjects),
        companySubjectIds: new Set(docCompanySubjects),
        extIds: extKey ? new Set([extKey]) : new Set()
      });
      createdEvents++;
    }
  }

  return { processed: docs.length, createdEvents, mergedDocs };
}

/**
 * Manual event merge override (recorded permanently in cluster_overrides).
 */
export function mergeEventsManual(store, fromEventId, toEventId) {
  if (fromEventId === toEventId) throw new Error('Cannot merge an event into itself');
  const { db } = store;
  const fromEv = db.prepare('SELECT id FROM events WHERE id = ?').get(fromEventId);
  const toEv = db.prepare('SELECT id FROM events WHERE id = ?').get(toEventId);
  if (!fromEv || !toEv) throw new Error('Event not found');

  const now = nowIso();
  db.exec('BEGIN;');
  try {
    const memberDocs = db.prepare('SELECT doc_id FROM event_documents WHERE event_id = ?').all(fromEventId);
    const linkStmt = db.prepare(`
      INSERT OR IGNORE INTO event_documents (event_id, doc_id, score, added_by, added_at)
      VALUES (?, ?, 1.0, 'manual', ?)
    `);
    for (const m of memberDocs) {
      linkStmt.run(toEventId, m.doc_id, now);
    }
    db.prepare(`
      UPDATE events SET status = 'merged', merged_into = ? WHERE id = ?
    `).run(toEventId, fromEventId);

    const agg = db.prepare(`
      SELECT COUNT(*) AS docs, COUNT(DISTINCT d.source_id) AS sources, MIN(d.tier) AS top_tier
      FROM event_documents ed
      JOIN documents d ON d.id = ed.doc_id
      WHERE ed.event_id = ?
    `).get(toEventId);

    db.prepare(`
      UPDATE events SET doc_count = ?, source_count = ?, top_tier = ?, understand_ver = 0
      WHERE id = ?
    `).run(agg.docs, agg.sources, agg.top_tier || 3, toEventId);

    db.prepare(`
      INSERT INTO cluster_overrides (id, action, from_event_id, to_event_id, created_at)
      VALUES (?, 'merge', ?, ?, ?)
    `).run(newId('ov'), fromEventId, toEventId, now);

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
  return { ok: true, mergedFrom: fromEventId, into: toEventId };
}
