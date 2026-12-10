import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';

const EVENT_TYPES = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'data', 'event-types.json'), 'utf8')
);
const EVENT_TYPE_MAP = new Map(EVENT_TYPES.map((t) => [t.code, t]));

/**
 * Determine directional polarity from verified claim text + event type prior.
 */
function inferDirection(eventType, text) {
  const t = String(text || '');
  const meta = EVENT_TYPE_MAP.get(eventType) || { prior_direction: 'uncertain', default_horizon: 'short', weight: 0.6 };

  let direction = meta.prior_direction;
  if (/立案|调查|虚假记载|处罚|违法违规|首亏|预减|同比下降|暴跌|停产|事故|减持/.test(t)) {
    direction = 'negative';
  } else if (/预增|同比增长|同比大增|净利.*增|回购.*注销|获批上市|首次突破|超预期|放量|产能利用率.*提升|净投放|利好/.test(t)) {
    direction = 'positive';
  } else if (/征求意见稿|维持.*不变|按兵不动|中性/.test(t)) {
    direction = /利好|供给侧出清/.test(t) ? 'positive' : 'neutral';
  }

  const priorConflict =
    meta.prior_direction !== 'uncertain' &&
    meta.prior_direction !== 'neutral' &&
    direction !== 'uncertain' &&
    direction !== meta.prior_direction
      ? 1
      : 0;

  return {
    direction,
    horizon: meta.default_horizon || 'short',
    weight: meta.weight || 0.6,
    priorConflict
  };
}

/**
 * Run Stage ⑧: Impact chain propagation (direct entities + 1-hop confirmed graph) & AIHOT hot_score ranking.
 */
export function runImpactAndRankStage({ store }) {
  const { db } = store;
  const events = db.prepare(`
    SELECT id, title, summary, event_type, occurred_at, last_update_at, doc_count, source_count, top_tier
    FROM events
    WHERE status IN ('active', 'needs_review')
  `).all();

  if (events.length === 0) return { processedEvents: 0, impactsWritten: 0 };

  const getMentions = db.prepare(`
    SELECT m.entity_id, m.role, e.kind, e.name, e.industry
    FROM event_documents ed
    JOIN mentions m ON m.doc_id = ed.doc_id
    JOIN entities e ON e.id = m.entity_id
    WHERE ed.event_id = ?
  `);

  const getRelations = db.prepare(`
    SELECT dst_id AS target_id, rel_type, note
    FROM entity_relations
    WHERE src_id = ? AND confirmed = 1
    UNION
    SELECT src_id AS target_id, rel_type, note
    FROM entity_relations
    WHERE dst_id = ? AND confirmed = 1 AND rel_type = 'competitor'
  `);

  const getVerifiedClaim = db.prepare(`
    SELECT id, text FROM claims
    WHERE event_id = ? AND status IN ('verified', 'partial')
    ORDER BY id ASC
    LIMIT 1
  `);

  const getWatchEntities = new Set(
    db.prepare('SELECT DISTINCT entity_id FROM watch_items').all().map((r) => r.entity_id)
  );

  const clearImpacts = db.prepare('DELETE FROM impacts WHERE event_id = ?');
  const insertImpact = db.prepare(`
    INSERT OR REPLACE INTO impacts (
      event_id, entity_id, direction, horizon, channel, hop, confidence, rationale_claim_id, prior_conflict
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateRank = db.prepare(`
    UPDATE events SET importance = ?, hot_score = ? WHERE id = ?
  `);

  let impactsWritten = 0;
  const nowMs = Date.now();

  db.exec('BEGIN;');
  try {
    for (const ev of events) {
      const topClaim = getVerifiedClaim.get(ev.id);
      const basisText = `${ev.title} ${ev.summary || ''} ${topClaim?.text || ''}`;
      const polarity = inferDirection(ev.event_type, basisText);

      const mentionRows = getMentions.all(ev.id);
      // Deduplicate by entity_id keeping strongest role
      const roleOrder = { subject: 0, related: 1, mentioned: 2 };
      const directMap = new Map();
      for (const m of mentionRows) {
        if (m.role === 'mentioned') continue;
        const prev = directMap.get(m.entity_id);
        if (!prev || roleOrder[m.role] < roleOrder[prev.role]) {
          directMap.set(m.entity_id, m);
        }
      }

      clearImpacts.run(ev.id);
      const writtenEntities = new Set();
      let hitsWatchlist = false;

      // 1. Direct impacts (hop = 0)
      for (const [entityId, m] of directMap.entries()) {
        if (writtenEntities.size >= 8) break;
        const conf = m.role === 'subject' && ev.top_tier === 1 ? 'high' : (m.role === 'subject' ? 'mid' : 'low');
        insertImpact.run(
          ev.id,
          entityId,
          polarity.direction,
          polarity.horizon,
          'direct',
          0,
          conf,
          topClaim?.id || null,
          polarity.priorConflict
        );
        writtenEntities.add(entityId);
        impactsWritten++;
        if (getWatchEntities.has(entityId)) hitsWatchlist = true;
      }

      // 2. Indirect 1-hop graph impacts (upstream / downstream / belongs_to / competitor)
      for (const [entityId] of directMap.entries()) {
        if (writtenEntities.size >= 12) break;
        const rels = getRelations.all(entityId, entityId);
        for (const r of rels) {
          if (writtenEntities.has(r.target_id) || writtenEntities.size >= 12) continue;
          const indDir = r.rel_type === 'competitor' ? 'uncertain' : polarity.direction;
          insertImpact.run(
            ev.id,
            r.target_id,
            indDir,
            polarity.horizon === 'intraday' ? 'short' : polarity.horizon,
            'indirect',
            1,
            'low',
            topClaim?.id || null,
            0
          );
          writtenEntities.add(r.target_id);
          impactsWritten++;
          if (getWatchEntities.has(r.target_id)) hitsWatchlist = true;
        }
      }

      // 3. Compute importance (0..1) and AIHOT-style hot_score (0..100)
      const tierScore = ev.top_tier === 1 ? 1.0 : (ev.top_tier === 2 ? 0.78 : 0.58);
      const coverageScore = Math.min(1.0, Math.log2(1 + Math.max(1, ev.doc_count)) / 3.2);
      const sourceBonus = Math.min(0.15, (Math.max(1, ev.source_count) - 1) * 0.06);
      const ageHours = Math.max(0, (nowMs - Date.parse(ev.last_update_at || ev.occurred_at)) / 3600000);
      const freshness = Math.exp(-ageHours / 36);
      const watchBoost = hitsWatchlist ? 0.06 : 0;

      const importance = Math.min(
        1,
        Number((0.30 * tierScore + 0.22 * coverageScore + 0.25 * polarity.weight + 0.13 * freshness + sourceBonus + watchBoost).toFixed(3))
      );
      const hotScore = Number((importance * 96 + (topClaim ? 4 : 0)).toFixed(1));
      updateRank.run(importance, Math.min(100, hotScore), ev.id);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return { processedEvents: events.length, impactsWritten };
}
