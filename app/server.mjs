import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig, ROOT_DIR } from './config.mjs';
import { openStore, newId, nowIso } from './store.mjs';
import { createProviders } from './providers.mjs';
import { seedDatabase } from './seed.mjs';
import { readSnapshot } from './pipeline/collect.mjs';
import { runFullPipeline, reclusterAllDocuments } from './pipeline/runner.mjs';
import { mergeEventsManual } from './pipeline/cluster.mjs';
import { runImpactAndRankStage } from './pipeline/impact.mjs';
import { buildRadarOverview } from './pipeline/radar.mjs';
import { generateBriefing } from './content/briefing.mjs';
import { generateStudioContent, checkStudioDraft } from './content/studio.mjs';
import { pushBriefingToWebhook, maskWebhookUrl } from './content/webhook.mjs';
import { syncAShareMaster, inferAShareCode } from './market/sync-a-shares.mjs';
import { fetchMarketQuotes } from './market/quotes.mjs';
import { runAgentQuery } from './agent/copilot.mjs';
import { runBenchmarkEvaluation } from './eval/evaluator.mjs';
import { runABExperiments } from './eval/ab-test.mjs';
import { MCP_TOOL_DEFINITIONS, MCP_INSTRUCTIONS } from './mcp.mjs';
import { createScheduler } from './scheduler.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..', 'web');
const EVENT_TYPES = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', 'data', 'event-types.json'), 'utf8')
);
const EVENT_TYPE_LABEL = new Map(EVENT_TYPES.map((t) => [t.code, t.label]));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png'
};

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 2 * 1024 * 1024) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

const ALLOWED_NOTE_VERDICTS = new Set(['', 'bullish', 'bearish', 'watch', 'verified_hit', 'verified_miss']);
const ALLOWED_CALENDAR_CATEGORIES = new Set(['macro', 'policy', 'earnings', 'market', 'custom']);
const DATE_YYYY_MM_DD_RE = /^\d{4}-\d{2}-\d{2}$/;

function formatLocalDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function computeDaysLeft(eventDateStr) {
  const m = String(eventDateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}

/**
 * Enrich an event list with primary claims, evidence snippets, direct impacts, and watchlist hit flag.
 */
function enrichEvents(store, eventRows) {
  if (eventRows.length === 0) return [];
  const { db } = store;

  const watchIds = new Set(
    db.prepare('SELECT DISTINCT entity_id FROM watch_items').all().map((r) => r.entity_id)
  );
  const getClaims = db.prepare(`
    SELECT id, kind, text, status
    FROM claims
    WHERE event_id = ? AND status IN ('verified', 'partial')
    ORDER BY id ASC
    LIMIT 3
  `);
  const getEvidences = db.prepare(`
    SELECT ev.id, ev.doc_id, ev.quote, ev.start_offset, ev.end_offset, ev.match_type,
           d.published_at, d.url, d.tier, s.name AS source_name
    FROM evidence ev
    JOIN documents d ON d.id = ev.doc_id
    JOIN sources s ON s.id = d.source_id
    WHERE ev.claim_id = ?
    ORDER BY d.tier ASC
    LIMIT 3
  `);
  const getImpacts = db.prepare(`
    SELECT i.entity_id, i.direction, i.horizon, i.channel, i.hop, i.confidence, i.prior_conflict,
           e.name, e.code, e.market, e.kind, e.industry
    FROM impacts i
    JOIN entities e ON e.id = i.entity_id
    WHERE i.event_id = ?
    ORDER BY i.hop ASC, CASE i.confidence WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END
    LIMIT 6
  `);
  const getNote = db.prepare(`
    SELECT starred, verdict, note, updated_at
    FROM event_notes
    WHERE event_id = ?
  `);

  return eventRows.map((ev) => {
    const claims = getClaims.all(ev.id).map((c) => ({
      ...c,
      evidence: getEvidences.all(c.id)
    }));
    const impacts = getImpacts.all(ev.id);
    const noteRow = getNote.get(ev.id);
    const directImpacts = impacts.filter((i) => i.channel === 'direct');
    const watchMatches = impacts
      .filter((i) => watchIds.has(i.entity_id))
      .map((i) => ({ entity_id: i.entity_id, name: i.name, code: i.code, channel: i.channel }));

    // Determine primary direction (or 'mixed' if conflicting direct impacts)
    const dirSet = new Set(directImpacts.map((i) => i.direction).filter((d) => d === 'positive' || d === 'negative'));
    let primaryDirection = directImpacts[0]?.direction || impacts[0]?.direction || 'neutral';
    if (dirSet.size > 1) primaryDirection = 'mixed';

    return {
      ...ev,
      event_type_label: EVENT_TYPE_LABEL.get(ev.event_type) || '综合动态',
      primary_direction: primaryDirection,
      primary_horizon: directImpacts[0]?.horizon || impacts[0]?.horizon || 'short',
      is_draft_policy: /征求意见稿/.test(`${ev.title} ${ev.summary}`),
      starred: Boolean(noteRow?.starred),
      user_note: noteRow?.note || '',
      user_verdict: noteRow?.verdict || '',
      note_updated_at: noteRow?.updated_at || null,
      claims,
      impacts,
      watch_matches: watchMatches,
      hits_watchlist: watchMatches.length > 0
    };
  });
}

export function createAppServer(overrides = {}) {
  const config = resolveConfig(overrides);
  const customFetch = overrides.fetchImpl || globalThis.fetch;
  const store = openStore(config.dbPath);
  seedDatabase(store);
  const providers = createProviders({ store, defaultLlm: config.llm });

  // SSE clients registry
  const sseClients = new Set();
  function broadcastSse(eventName, payload) {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(data);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const scheduler = createScheduler({
    store,
    snapshotsDir: config.snapshotsDir,
    providers,
    onEvent: (p) => broadcastSse('pipeline', p)
  });

  // Stateless/read-only interactive endpoints allowed for public showcase visitors even in PUBLIC_READONLY mode
  const PUBLIC_READONLY_POST_ALLOWLIST = new Set([
    '/api/agent/query',
    '/api/studio/check',
    '/api/studio/generate',
    '/api/eval/ab-run'
  ]);

  function hasWriteAccess(req) {
    if (!config.publicReadonly) return true;
    if (!config.adminToken) return false;
    const auth = req.headers['x-admin-token'] || req.headers.authorization?.replace(/^Bearer\s+/i, '');
    return auth === config.adminToken;
  }

  /**
   * Apply personalized re-ranking and transparent recommendation reasons based on
   * implicit interest entities (prefer_entities), watchlist entities, and 1-hop industry graph relations.
   */
  function applyPersonalRanking(events, preferEntitiesRaw, shouldSort) {
    const preferIds = new Set(
      String(preferEntitiesRaw || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
    const watchRows = store.db.prepare('SELECT DISTINCT entity_id FROM watch_items').all();
    const watchIds = new Set(watchRows.map((r) => r.entity_id));

    const seedIds = new Set([...preferIds, ...watchIds]);
    const entityNameMap = new Map(
      store.db.prepare('SELECT id, name FROM entities').all().map((r) => [r.id, r.name])
    );

    // Build 1-hop relation lookup from seed entities
    const REL_LABEL = {
      upstream: '产业链上游',
      downstream: '产业链下游',
      competitor: '同业竞争',
      belongs_to: '所属赛道'
    };
    const hopByTarget = new Map();
    if (seedIds.size > 0) {
      const relRows = store.db.prepare(`
        SELECT src_id, dst_id, rel_type FROM entity_relations WHERE confirmed = 1
      `).all();
      for (const r of relRows) {
        if (seedIds.has(r.src_id) && !seedIds.has(r.dst_id)) {
          if (!hopByTarget.has(r.dst_id)) {
            hopByTarget.set(r.dst_id, {
              fromId: r.src_id,
              fromName: entityNameMap.get(r.src_id) || r.src_id,
              relLabel: REL_LABEL[r.rel_type] || '产业链',
              isImplicit: preferIds.has(r.src_id)
            });
          }
        } else if (seedIds.has(r.dst_id) && !seedIds.has(r.src_id)) {
          if (!hopByTarget.has(r.src_id)) {
            hopByTarget.set(r.src_id, {
              fromId: r.dst_id,
              fromName: entityNameMap.get(r.dst_id) || r.dst_id,
              relLabel: REL_LABEL[r.rel_type] || '产业链',
              isImplicit: preferIds.has(r.dst_id)
            });
          }
        }
      }
    }

    const scored = events.map((ev) => {
      let implicitBoost = 0;
      let watchBoost = 0;
      const reasons = [];
      const seenReason = new Set();
      const addReason = (txt) => {
        if (!seenReason.has(txt)) {
          seenReason.add(txt);
          reasons.push(txt);
        }
      };

      for (const im of ev.impacts || []) {
        if (preferIds.has(im.entity_id)) {
          if (im.channel === 'direct') {
            implicitBoost = Math.max(implicitBoost, 48);
            addReason(`因你近期关注 ${im.name} · 直接事件催化`);
          } else {
            implicitBoost = Math.max(implicitBoost, 26);
            addReason(`因你关注 ${im.name} · 产业链 1 跳传导`);
          }
        } else if (hopByTarget.has(im.entity_id)) {
          const hop = hopByTarget.get(im.entity_id);
          if (hop.isImplicit) {
            implicitBoost = Math.max(implicitBoost, 28);
            addReason(`因你关注 ${hop.fromName} · ${hop.relLabel}传导至 ${im.name}`);
          } else {
            watchBoost = Math.max(watchBoost, 10);
            addReason(`观察池 ${hop.fromName} · ${hop.relLabel}传导至 ${im.name}`);
          }
        } else if (watchIds.has(im.entity_id)) {
          if (im.channel === 'direct') {
            watchBoost = Math.max(watchBoost, 14);
            addReason(`观察池标的 ${im.name} 直接命中`);
          } else {
            watchBoost = Math.max(watchBoost, 8);
            addReason(`观察池 ${im.name} 产业链 1 跳联动`);
          }
        }
      }

      const boost = implicitBoost + watchBoost;
      return {
        ...ev,
        personal_score: Number((Number(ev.hot_score || 0) + boost).toFixed(1)),
        personal_reasons: reasons.slice(0, 3)
      };
    });

    if (shouldSort) {
      scored.sort((a, b) =>
        b.personal_score - a.personal_score ||
        b.hot_score - a.hot_score ||
        String(b.last_update_at).localeCompare(String(a.last_update_at))
      );
    }
    return scored;
  }

  async function dispatch(req, res) {
    try {
      const url = new URL(req.url || '/', `http://${req.headers?.host || '127.0.0.1'}`);
      const { pathname, searchParams } = url;

      if (pathname.startsWith('/api/')) {
        // SSE real-time progress stream
        if (req.method === 'GET' && pathname === '/api/stream') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive'
          });
          res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
          sseClients.add(res);
          req.on?.('close', () => sseClients.delete(res));
          return;
        }

        const isBriefPushRoute = req.method === 'POST' && /^\/api\/briefings\/[^/]+\/push$/.test(pathname);
        if (req.method !== 'GET' && !PUBLIC_READONLY_POST_ALLOWLIST.has(pathname) && !isBriefPushRoute && !hasWriteAccess(req)) {
          return sendError(res, 403, 'PUBLIC_READONLY', '当前处于公开演示只读模式，修改配置或触发采集需要管理员密钥');
        }

        if (req.method === 'GET' && pathname === '/api/health') {
          const counts = {
            sources: store.db.prepare('SELECT COUNT(*) AS c FROM sources WHERE enabled = 1').get().c,
            entities: store.db.prepare('SELECT COUNT(*) AS c FROM entities WHERE status = \'active\'').get().c,
            documents: store.db.prepare('SELECT COUNT(*) AS c FROM documents').get().c,
            reprintsFolded: store.db.prepare('SELECT COUNT(*) AS c FROM documents WHERE is_canonical = 0').get().c,
            events: store.db.prepare('SELECT COUNT(*) AS c FROM events WHERE status IN (\'active\', \'needs_review\')').get().c,
            verifiedClaims: store.db.prepare('SELECT COUNT(*) AS c FROM claims WHERE status IN (\'verified\', \'partial\')').get().c,
            rejectedClaims: store.db.prepare('SELECT COUNT(*) AS c FROM claims WHERE status = \'rejected\'').get().c,
            briefings: store.db.prepare('SELECT COUNT(*) AS c FROM drafts WHERE kind = \'brief\'').get().c,
            starredEvents: store.db.prepare('SELECT COUNT(*) AS c FROM event_notes WHERE starred = 1').get().c,
            calendarItems: store.db.prepare('SELECT COUNT(*) AS c FROM calendar_items').get().c
          };
          return sendJson(res, 200, {
            ok: true,
            name: '金融 AI HOT',
            version: '4.1.0',
            node: process.version,
            publicReadonly: config.publicReadonly,
            llmConfigured: providers.isConfigured(),
            scheduler: scheduler.status(),
            counts,
            eventTypes: EVENT_TYPES
          });
        }

        // Panoramic Radar live visualization aggregation (public read-only)
        if (req.method === 'GET' && pathname === '/api/radar/overview') {
          return sendJson(res, 200, buildRadarOverview({ store }));
        }

        // Low-frequency cross-market index & stock quote snapshots (read-only)
        if (req.method === 'GET' && pathname === '/api/market/quotes') {
          const codesRaw = (searchParams.get('codes') || '').trim();
          const codes = codesRaw
            ? codesRaw.split(',').map((s) => s.trim()).filter(Boolean)
            : [];
          const force = searchParams.get('force') === '1' || searchParams.get('force') === 'true';
          const includeIndices = searchParams.get('include_indices') !== '0';
          const quotes = await fetchMarketQuotes({
            store,
            codes,
            force: force && hasWriteAccess(req),
            includeIndices,
            fetchImpl: customFetch
          });
          return sendJson(res, 200, quotes);
        }

        if (req.method === 'GET' && pathname === '/api/today') {
          const events = store.db.prepare(`
            SELECT * FROM events
            WHERE status IN ('active', 'needs_review')
            ORDER BY hot_score DESC, last_update_at DESC
            LIMIT 30
          `).all();
          const enriched = enrichEvents(store, events);
          const watchEvents = enriched.filter((e) => e.hits_watchlist);
          const macroEvents = enriched.filter((e) =>
            ['macro_policy', 'industry_policy', 'macro_data'].includes(e.event_type)
          );
          const latestBrief = store.db.prepare(`
            SELECT id, title, edition_date, cutoff_at, status, stats_json, created_at
            FROM drafts
            WHERE kind = 'brief'
            ORDER BY created_at DESC
            LIMIT 1
          `).get();
          const latestRun = store.db.prepare(`
            SELECT finished_at, status FROM fetch_runs ORDER BY started_at DESC LIMIT 1
          `).get();
          const totalDocs = store.db.prepare('SELECT COUNT(*) AS c FROM documents').get().c;
          const foldedDocs = store.db.prepare('SELECT COUNT(*) AS c FROM documents WHERE is_canonical = 0').get().c;
          const verifiedClaims = store.db.prepare('SELECT COUNT(*) AS c FROM claims WHERE status IN (\'verified\', \'partial\')').get().c;
          const rejectedClaims = store.db.prepare('SELECT COUNT(*) AS c FROM claims WHERE status = \'rejected\'').get().c;

          return sendJson(res, 200, {
            kpi: {
              totalDocs,
              foldedDocs,
              eventCount: enriched.length,
              watchHitCount: watchEvents.length,
              tier1Count: enriched.filter((e) => e.top_tier === 1).length,
              verifiedClaims,
              rejectedClaims,
              lastCollectAt: latestRun?.finished_at || null
            },
            hotEvents: enriched,
            watchEvents: watchEvents.slice(0, 8),
            macroEvents: macroEvents.slice(0, 6),
            latestBrief: latestBrief
              ? { ...latestBrief, stats: JSON.parse(latestBrief.stats_json || '{}') }
              : null
          });
        }

        if (req.method === 'GET' && pathname === '/api/events') {
          const market = (searchParams.get('market') || '').trim();
          const type = (searchParams.get('type') || '').trim();
          const direction = (searchParams.get('direction') || '').trim();
          const tier = Number(searchParams.get('tier') || 0);
          const watchOnly = searchParams.get('watch_only') === '1';
          const starredOnly = searchParams.get('starred') === '1' || searchParams.get('starred') === 'true';
          const watchListId = (searchParams.get('watch_list') || '').trim();
          const entityId = (searchParams.get('entity') || '').trim();
          const preferEntities = (searchParams.get('prefer_entities') || '').trim();
          const q = (searchParams.get('q') || '').trim();
          const sortParam = (searchParams.get('sort') || 'hot').trim();
          const sort = sortParam === 'time' ? 'last_update_at DESC' : 'hot_score DESC, last_update_at DESC';

          const where = [`status IN ('active', 'needs_review')`];
          const params = [];

          if (market) {
            where.push('market = ?');
            params.push(market);
          }
          if (type) {
            where.push('event_type = ?');
            params.push(type);
          }
          if (tier > 0) {
            where.push('top_tier <= ?');
            params.push(tier);
          }
          if (starredOnly) {
            where.push('id IN (SELECT event_id FROM event_notes WHERE starred = 1)');
          }
          if (entityId) {
            where.push('id IN (SELECT event_id FROM impacts WHERE entity_id = ?)');
            params.push(entityId);
          }
          if (watchListId) {
            where.push('id IN (SELECT i.event_id FROM impacts i JOIN watch_items wi ON wi.entity_id = i.entity_id WHERE wi.list_id = ?)');
            params.push(watchListId);
          }
          if (q) {
            // Use FTS5 trigram for >= 3 chars, gracefully falling back to LIKE for short queries (e.g., "AI", "茅台")
            if (q.length >= 3 && !/['"*:()]/.test(q)) {
              where.push(`(
                title LIKE ? OR summary LIKE ? OR
                id IN (
                  SELECT ed.event_id FROM event_documents ed
                  JOIN documents_fts fts ON fts.doc_id = ed.doc_id
                  WHERE documents_fts MATCH ?
                )
              )`);
              params.push(`%${q}%`, `%${q}%`, `"${q}"`);
            } else {
              where.push(`(
                title LIKE ? OR summary LIKE ? OR
                id IN (
                  SELECT i.event_id FROM impacts i
                  JOIN entities e ON e.id = i.entity_id
                  LEFT JOIN entity_aliases a ON a.entity_id = e.id
                  WHERE e.name LIKE ? OR e.code LIKE ? OR a.alias LIKE ?
                )
              )`);
              const like = `%${q}%`;
              params.push(like, like, like, like, like);
            }
          }

          const rows = store.db.prepare(`
            SELECT * FROM events
            WHERE ${where.join(' AND ')}
            ORDER BY ${sort}
            LIMIT 80
          `).all(...params);

          let enriched = enrichEvents(store, rows);
          if (watchOnly) enriched = enriched.filter((e) => e.hits_watchlist);
          if (direction) {
            enriched = enriched.filter((e) => e.primary_direction === direction);
          }
          if (sortParam === 'personal' || preferEntities) {
            enriched = applyPersonalRanking(enriched, preferEntities, sortParam === 'personal');
          }
          return sendJson(res, 200, { items: enriched });
        }

        // GET /api/events/:id
        const evDetailMatch = pathname.match(/^\/api\/events\/([^/]+)$/);
        if (req.method === 'GET' && evDetailMatch) {
          const eventId = decodeURIComponent(evDetailMatch[1]);
          const ev = store.db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
          if (!ev) return sendError(res, 404, 'EVENT_NOT_FOUND', '事件不存在');

          const allClaims = store.db.prepare(`
            SELECT id, kind, text, status, numbers_json, prompt_ver, model, created_at
            FROM claims WHERE event_id = ? ORDER BY id ASC
          `).all(eventId);

          const getEvs = store.db.prepare(`
            SELECT ev.id, ev.doc_id, ev.quote, ev.start_offset, ev.end_offset, ev.match_type,
                   d.title AS doc_title, d.published_at, d.url, d.tier, d.text_path, s.name AS source_name
            FROM evidence ev
            JOIN documents d ON d.id = ev.doc_id
            JOIN sources s ON s.id = d.source_id
            WHERE ev.claim_id = ?
            ORDER BY d.tier ASC
          `);

          const verifiedClaims = [];
          const rejectedClaims = [];
          for (const c of allClaims) {
            const formatted = {
              ...c,
              numbers: JSON.parse(c.numbers_json || '[]'),
              evidence: getEvs.all(c.id).map((e) => {
                const fullSnap = readSnapshot(config.snapshotsDir, e.text_path);
                const ctxStart = Math.max(0, e.start_offset - 70);
                const ctxEnd = Math.min(fullSnap.length, e.end_offset + 70);
                return {
                  id: e.id,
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
                  context_before: fullSnap.slice(ctxStart, Math.max(0, e.start_offset)),
                  context_after: fullSnap.slice(Math.max(0, e.end_offset), ctxEnd)
                };
              })
            };
            if (c.status === 'rejected') rejectedClaims.push(formatted);
            else verifiedClaims.push(formatted);
          }

          const impacts = store.db.prepare(`
            SELECT i.*, e.name, e.code, e.market, e.kind, e.industry, c.text AS rationale_text
            FROM impacts i
            JOIN entities e ON e.id = i.entity_id
            LEFT JOIN claims c ON c.id = i.rationale_claim_id
            WHERE i.event_id = ?
            ORDER BY i.hop ASC, CASE i.confidence WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END
          `).all(eventId);

          const timeline = store.db.prepare(`
            SELECT d.id AS doc_id, d.title, d.published_at, d.fetched_at, d.url, d.tier, d.dup_group,
                   s.name AS source_name, ed.score, ed.added_by
            FROM event_documents ed
            JOIN documents d ON d.id = ed.doc_id
            JOIN sources s ON s.id = d.source_id
            WHERE ed.event_id = ?
            ORDER BY d.published_at ASC
          `).all(eventId).map((row) => {
            const reprints = row.dup_group
              ? store.db.prepare('SELECT COUNT(*) AS c FROM documents WHERE dup_group = ? AND is_canonical = 0').get(row.dup_group).c
              : 0;
            return { ...row, reprint_count: reprints };
          });

          const noteRow = store.db.prepare(`
            SELECT starred, verdict, note, updated_at FROM event_notes WHERE event_id = ?
          `).get(eventId);

          return sendJson(res, 200, {
            ...ev,
            event_type_label: EVENT_TYPE_LABEL.get(ev.event_type) || '综合动态',
            starred: Boolean(noteRow?.starred),
            user_note: noteRow?.note || '',
            user_verdict: noteRow?.verdict || '',
            note_updated_at: noteRow?.updated_at || null,
            claims: verifiedClaims,
            rejected_claims: rejectedClaims,
            impacts,
            timeline
          });
        }

        // PUT /api/events/:id/note (bookmark & research review notes)
        const evNoteMatch = pathname.match(/^\/api\/events\/([^/]+)\/note$/);
        if (req.method === 'PUT' && evNoteMatch) {
          const eventId = decodeURIComponent(evNoteMatch[1]);
          const ev = store.db.prepare('SELECT id FROM events WHERE id = ?').get(eventId);
          if (!ev) return sendError(res, 404, 'EVENT_NOT_FOUND', '事件不存在');

          const body = await readJsonBody(req);
          const existing = store.db.prepare(
            'SELECT starred, verdict, note FROM event_notes WHERE event_id = ?'
          ).get(eventId);

          const nextStarred = body.starred !== undefined
            ? (body.starred ? 1 : 0)
            : Number(existing?.starred || 0);
          const nextVerdict = body.verdict !== undefined
            ? String(body.verdict || '').trim()
            : String(existing?.verdict || '');
          const nextNote = body.note !== undefined
            ? String(body.note ?? '').slice(0, 4000)
            : String(existing?.note || '');

          if (!ALLOWED_NOTE_VERDICTS.has(nextVerdict)) {
            return sendError(
              res,
              400,
              'BAD_REQUEST',
              'verdict 必须为 "", bullish, bearish, watch, verified_hit 或 verified_miss'
            );
          }

          const ts = nowIso();
          store.db.prepare(`
            INSERT INTO event_notes (event_id, starred, verdict, note, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(event_id) DO UPDATE SET
              starred = excluded.starred,
              verdict = excluded.verdict,
              note = excluded.note,
              updated_at = excluded.updated_at
          `).run(eventId, nextStarred, nextVerdict, nextNote, ts);

          return sendJson(res, 200, {
            ok: true,
            event_id: eventId,
            starred: Boolean(nextStarred),
            user_note: nextNote,
            user_verdict: nextVerdict,
            updated_at: ts
          });
        }

        // POST /api/events/:id/merge
        const mergeMatch = pathname.match(/^\/api\/events\/([^/]+)\/merge$/);
        if (req.method === 'POST' && mergeMatch) {
          const fromId = decodeURIComponent(mergeMatch[1]);
          const body = await readJsonBody(req);
          const result = mergeEventsManual(store, fromId, body.into);
          return sendJson(res, 200, result);
        }

        // GET /api/documents/:id
        const docMatch = pathname.match(/^\/api\/documents\/([^/]+)$/);
        if (req.method === 'GET' && docMatch) {
          const docId = decodeURIComponent(docMatch[1]);
          const doc = store.db.prepare(`
            SELECT d.*, s.name AS source_name
            FROM documents d
            JOIN sources s ON s.id = d.source_id
            WHERE d.id = ?
          `).get(docId);
          if (!doc) return sendError(res, 404, 'DOC_NOT_FOUND', '文档快照不存在');
          const snapshotText = readSnapshot(config.snapshotsDir, doc.text_path) || doc.summary_raw;
          const highlightId = searchParams.get('highlight');
          let highlight = null;
          if (highlightId) {
            highlight = store.db.prepare('SELECT id, start_offset, end_offset, match_type, quote FROM evidence WHERE id = ?').get(highlightId);
          }
          return sendJson(res, 200, {
            id: doc.id,
            title: doc.title,
            source_name: doc.source_name,
            tier: doc.tier,
            url: doc.url,
            published_at: doc.published_at,
            fetched_at: doc.fetched_at,
            text_sha1: doc.text_sha1,
            snapshot_text: snapshotText,
            highlight
          });
        }

        // Briefings / Drafts
        if (req.method === 'GET' && pathname === '/api/briefings') {
          const rows = store.db.prepare(`
            SELECT id, kind, title, edition_date, cutoff_at, status, stats_json, created_at
            FROM drafts
            ORDER BY created_at DESC
            LIMIT 20
          `).all().map((r) => ({ ...r, stats: JSON.parse(r.stats_json || '{}') }));
          return sendJson(res, 200, { items: rows });
        }

        if (req.method === 'POST' && pathname === '/api/briefings/generate') {
          const body = await readJsonBody(req);
          const result = generateBriefing({
            store,
            kind: body.kind || 'brief',
            cutoffAt: body.cutoff_at || nowIso(),
            eventIds: body.event_ids || null
          });
          return sendJson(res, 200, result);
        }

        // POST /api/briefings/:id/push (Feishu / WeCom webhook push; dryRun allowed in readonly)
        const briefPushMatch = pathname.match(/^\/api\/briefings\/([^/]+)\/push$/);
        if (req.method === 'POST' && briefPushMatch) {
          const id = decodeURIComponent(briefPushMatch[1]);
          const body = await readJsonBody(req);
          const dryRun = Boolean(body.dryRun);
          if (!dryRun && !hasWriteAccess(req)) {
            return sendError(res, 403, 'PUBLIC_READONLY', '当前处于公开演示只读模式，真实推送 Webhook 需要管理员密钥（可使用 dryRun: true 预览载荷）');
          }
          const draft = store.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id);
          if (!draft) return sendError(res, 404, 'BRIEF_NOT_FOUND', '早报不存在');
          const pushResult = await pushBriefingToWebhook({
            store,
            draft,
            provider: body.provider || null,
            webhookUrl: body.webhookUrl || null,
            dryRun,
            url: body.url || '',
            fetchImpl: customFetch
          });
          return sendJson(res, 200, pushResult);
        }

        const briefMatch = pathname.match(/^\/api\/briefings\/([^/]+)$/);
        if (req.method === 'GET' && briefMatch) {
          const id = decodeURIComponent(briefMatch[1]);
          const row = store.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id);
          if (!row) return sendError(res, 404, 'BRIEF_NOT_FOUND', '早报不存在');
          const sentences = store.db.prepare('SELECT * FROM draft_sentences WHERE draft_id = ? ORDER BY seq ASC').all(id);
          return sendJson(res, 200, {
            id: row.id,
            kind: row.kind,
            title: row.title,
            edition_date: row.edition_date,
            cutoff_at: row.cutoff_at,
            status: row.status,
            stats: JSON.parse(row.stats_json || '{}'),
            doc: JSON.parse(row.doc_json || '{}'),
            markdown: row.markdown,
            sentences
          });
        }

        // Sources & fetch runs
        if (req.method === 'GET' && pathname === '/api/sources') {
          const items = store.db.prepare('SELECT * FROM sources ORDER BY tier ASC, id ASC').all();
          const runs = store.db.prepare(`
            SELECT r.*, s.name AS source_name
            FROM fetch_runs r
            JOIN sources s ON s.id = r.source_id
            ORDER BY r.started_at DESC
            LIMIT 20
          `).all();
          return sendJson(res, 200, { items, runs });
        }

        // Pipeline execution (demo fixtures or live web scraping)
        if (req.method === 'POST' && pathname === '/api/pipeline/run') {
          const body = await readJsonBody(req);
          const mode = body.mode || 'demo';
          const report = await runFullPipeline({
            store,
            snapshotsDir: config.snapshotsDir,
            providers,
            mode,
            useLlm: body.useLlm ?? providers.isConfigured(),
            onProgress: (p) => broadcastSse('pipeline', p)
          });
          if (body.generateBriefing !== false) {
            const evCount = store.db.prepare('SELECT COUNT(*) AS c FROM events WHERE status IN (\'active\', \'needs_review\')').get().c;
            if (evCount > 0) {
              report.briefing = generateBriefing({ store }).stats;
            }
          }
          return sendJson(res, 200, { ok: true, mode, report });
        }

        // Losslessly re-run screening/entities/clustering/understanding across all historical documents
        if (req.method === 'POST' && pathname === '/api/pipeline/recluster') {
          const body = await readJsonBody(req);
          const report = await reclusterAllDocuments({
            store,
            snapshotsDir: config.snapshotsDir,
            providers,
            useLlm: Boolean(body.useLlm && providers.isConfigured()),
            onProgress: (p) => broadcastSse('pipeline', p)
          });
          if (body.generateBriefing !== false) {
            const evCount = store.db.prepare('SELECT COUNT(*) AS c FROM events WHERE status IN (\'active\', \'needs_review\')').get().c;
            if (evCount > 0) {
              report.briefing = generateBriefing({ store }).stats;
            }
          }
          return sendJson(res, 200, { ok: true, report });
        }

        // Entities: online full A-share master sync
        if (req.method === 'POST' && pathname === '/api/entities/sync-a-shares') {
          const result = await syncAShareMaster({ store, fetchImpl: customFetch });
          return sendJson(res, 200, result);
        }

        // GET /api/entities/:id/profile (company research dossier: entity + aliases + 1-hop graph + events + quote)
        const entityProfileMatch = pathname.match(/^\/api\/entities\/([^/]+)\/profile$/);
        if (req.method === 'GET' && entityProfileMatch) {
          const entityId = decodeURIComponent(entityProfileMatch[1]);
          const entity = store.db.prepare('SELECT * FROM entities WHERE id = ?').get(entityId);
          if (!entity) return sendError(res, 404, 'ENTITY_NOT_FOUND', '实体不存在');

          const aliases = store.db.prepare(`
            SELECT alias, kind FROM entity_aliases WHERE entity_id = ? ORDER BY kind ASC, alias ASC
          `).all(entityId);

          const watchLists = store.db.prepare(`
            SELECT wl.id, wl.name
            FROM watch_items wi
            JOIN watch_lists wl ON wl.id = wi.list_id
            WHERE wi.entity_id = ?
            ORDER BY wl.sort_order ASC
          `).all(entityId);

          const REL_LABELS = {
            upstream: '上游供应',
            downstream: '下游客户',
            competitor: '同业竞争',
            belongs_to: '所属赛道'
          };
          const relRows = store.db.prepare(`
            SELECT r.src_id, r.dst_id, r.rel_type, r.note,
                   s.name AS src_name, s.code AS src_code, s.kind AS src_kind, s.market AS src_market, s.industry AS src_industry,
                   d.name AS dst_name, d.code AS dst_code, d.kind AS dst_kind, d.market AS dst_market, d.industry AS dst_industry
            FROM entity_relations r
            JOIN entities s ON s.id = r.src_id
            JOIN entities d ON d.id = r.dst_id
            WHERE (r.src_id = ? OR r.dst_id = ?) AND r.confirmed = 1
          `).all(entityId, entityId);

          const nodesMap = new Map();
          nodesMap.set(entity.id, {
            id: entity.id,
            label: entity.name,
            code: entity.code,
            kind: entity.kind,
            market: entity.market,
            industry: entity.industry,
            role: 'center',
            direction: 'neutral'
          });

          const edges = [];
          for (const r of relRows) {
            const other = r.src_id === entityId
              ? { id: r.dst_id, label: r.dst_name, code: r.dst_code, kind: r.dst_kind, market: r.dst_market, industry: r.dst_industry }
              : { id: r.src_id, label: r.src_name, code: r.src_code, kind: r.src_kind, market: r.src_market, industry: r.src_industry };
            if (!nodesMap.has(other.id)) {
              nodesMap.set(other.id, { ...other, role: 'related', direction: 'neutral' });
            }
            edges.push({
              source: r.src_id,
              target: r.dst_id,
              rel_type: r.rel_type,
              label: REL_LABELS[r.rel_type] || r.rel_type,
              note: r.note
            });
          }

          const eventRows = store.db.prepare(`
            SELECT e.*
            FROM events e
            WHERE e.status IN ('active', 'needs_review')
              AND (
                e.id IN (SELECT event_id FROM impacts WHERE entity_id = ?)
                OR e.id IN (
                  SELECT ed.event_id FROM event_documents ed
                  JOIN mentions m ON m.doc_id = ed.doc_id
                  WHERE m.entity_id = ? AND m.role IN ('subject', 'related')
                )
              )
            ORDER BY
              COALESCE((SELECT MIN(i.hop) FROM impacts i WHERE i.event_id = e.id AND i.entity_id = ?), 2) ASC,
              e.hot_score DESC,
              e.last_update_at DESC
            LIMIT 20
          `).all(entityId, entityId, entityId);
          const events = enrichEvents(store, eventRows);

          if (events[0]) {
            nodesMap.get(entity.id).direction = events[0].primary_direction;
            for (const im of events[0].impacts || []) {
              if (nodesMap.has(im.entity_id)) {
                nodesMap.get(im.entity_id).direction = im.direction;
              }
            }
          }

          let quote = null;
          let quoteMeta = null;
          if (entity.code && searchParams.get('with_quote') !== '0') {
            const qRes = await fetchMarketQuotes({
              store,
              codes: [entity.code],
              includeIndices: false,
              fetchImpl: customFetch,
              timeoutMs: 2500
            });
            quote = qRes.items[0] || null;
            quoteMeta = {
              mode: qRes.mode,
              disclaimer: qRes.disclaimer,
              fetchedAt: qRes.fetchedAt,
              ...(qRes.notice ? { notice: qRes.notice } : {})
            };
          }

          return sendJson(res, 200, {
            entity,
            aliases,
            inWatchlist: watchLists.length > 0,
            watchLists,
            graph: {
              center: {
                id: entity.id,
                name: entity.name,
                code: entity.code,
                kind: entity.kind,
                market: entity.market,
                industry: entity.industry
              },
              nodes: [...nodesMap.values()],
              edges
            },
            events,
            quote,
            quoteMeta
          });
        }

        // POST /api/entities/:id/relations (add custom confirmed supply-chain / competitor / sector relation)
        const entityRelMatch = pathname.match(/^\/api\/entities\/([^/]+)\/relations$/);
        if (req.method === 'POST' && entityRelMatch) {
          const srcId = decodeURIComponent(entityRelMatch[1]);
          const body = await readJsonBody(req);
          const dstId = String(body.target_id || body.dst_id || '').trim();
          const relType = String(body.rel_type || '').trim();
          const note = String(body.note || '').trim();

          const ALLOWED_RELS = new Set(['upstream', 'downstream', 'competitor', 'belongs_to']);
          if (!dstId) return sendError(res, 400, 'BAD_REQUEST', '缺少目标实体 target_id / dst_id');
          if (srcId === dstId) return sendError(res, 400, 'BAD_REQUEST', '源实体与目标实体不能相同');
          if (!ALLOWED_RELS.has(relType)) {
            return sendError(res, 400, 'BAD_REQUEST', 'rel_type 必须为 upstream / downstream / competitor / belongs_to');
          }

          const srcRow = store.db.prepare('SELECT id FROM entities WHERE id = ?').get(srcId);
          const dstRow = store.db.prepare('SELECT id FROM entities WHERE id = ?').get(dstId);
          if (!srcRow || !dstRow) {
            return sendError(res, 404, 'ENTITY_NOT_FOUND', '源实体或目标实体不存在');
          }

          store.db.prepare(`
            INSERT INTO entity_relations (src_id, dst_id, rel_type, note, confirmed)
            VALUES (?, ?, ?, ?, 1)
            ON CONFLICT(src_id, dst_id, rel_type) DO UPDATE SET note = excluded.note, confirmed = 1
          `).run(srcId, dstId, relType, note);

          runImpactAndRankStage({ store });
          return sendJson(res, 200, {
            ok: true,
            relation: { src_id: srcId, dst_id: dstId, rel_type: relType, note, confirmed: 1 }
          });
        }

        // POST /api/entities (create custom company / sector / policy_org / index + aliases)
        if (req.method === 'POST' && pathname === '/api/entities') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const kind = String(body.kind || 'company').trim();
          const market = String(body.market || 'CN').trim().toUpperCase();
          const industry = String(body.industry || '').trim() || null;
          let code = body.code ? String(body.code).trim().toUpperCase() : null;
          if (code && /^\d{6}$/.test(code) && market === 'CN') {
            code = inferAShareCode(code);
          }

          const ALLOWED_KINDS = new Set(['company', 'sector', 'policy_org', 'macro', 'index']);
          if (!name || name.length < 2) {
            return sendError(res, 400, 'BAD_REQUEST', '实体名称至少 2 个字符');
          }
          if (!ALLOWED_KINDS.has(kind)) {
            return sendError(res, 400, 'BAD_REQUEST', '无效的实体类型 kind');
          }

          if (code) {
            const dup = store.db.prepare('SELECT id, name, code FROM entities WHERE UPPER(code) = ? LIMIT 1').get(code);
            if (dup) {
              return sendError(res, 409, 'ENTITY_EXISTS', `代码 ${code} 已存在（${dup.name} / ${dup.id}）`);
            }
          }

          const id = body.id && /^[a-z0-9_]+$/i.test(String(body.id))
            ? String(body.id)
            : (code && /^\d{6}\.(SH|SZ|BJ)$/.test(code) ? `e_cn_${code.slice(0, 6)}` : newId('e_custom'));
          const ts = nowIso();

          const rawAliases = Array.isArray(body.aliases)
            ? body.aliases
            : String(body.aliases || '').split(/[,，、\s]+/);
          const cleanedAliases = [...new Set(rawAliases.map((s) => String(s || '').trim()).filter((s) => s.length >= 2))];

          store.db.exec('BEGIN;');
          try {
            store.db.prepare(`
              INSERT INTO entities (id, kind, market, name, code, industry, status, created_at)
              VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
            `).run(id, kind, market, name, code, industry, ts);

            const insAlias = store.db.prepare(`
              INSERT OR IGNORE INTO entity_aliases (entity_id, alias, kind) VALUES (?, ?, ?)
            `);
            insAlias.run(id, name, 'short');
            if (code) {
              insAlias.run(id, code, 'code');
              const bareCode = code.replace(/\.(SH|SZ|BJ|HK|US)$/i, '');
              if (bareCode.length >= 2 && bareCode !== code) {
                insAlias.run(id, bareCode, 'alias');
              }
            }
            for (const al of cleanedAliases) {
              insAlias.run(id, al, 'alias');
            }
            store.db.exec('COMMIT;');
          } catch (err) {
            store.db.exec('ROLLBACK;');
            throw err;
          }

          const entity = store.db.prepare('SELECT * FROM entities WHERE id = ?').get(id);
          const aliases = store.db.prepare('SELECT alias, kind FROM entity_aliases WHERE entity_id = ?').all(id);
          return sendJson(res, 200, { ok: true, entity, aliases });
        }

        // Entities list & search
        if (req.method === 'GET' && pathname === '/api/entities') {
          const q = (searchParams.get('q') || '').trim();
          const market = (searchParams.get('market') || '').trim();
          const kind = (searchParams.get('kind') || '').trim();
          const limit = Math.min(500, Math.max(1, Number(searchParams.get('limit') || (q ? 50 : 250))));
          let rows;
          if (q) {
            const like = `%${q}%`;
            rows = store.db.prepare(`
              SELECT DISTINCT e.*
              FROM entities e
              LEFT JOIN entity_aliases a ON a.entity_id = e.id
              WHERE e.status = 'active'
                AND (? = '' OR e.market = ?)
                AND (? = '' OR e.kind = ?)
                AND (e.name LIKE ? OR e.code LIKE ? OR a.alias LIKE ?)
              ORDER BY e.kind ASC, e.name ASC
              LIMIT ?
            `).all(market, market, kind, kind, like, like, like, limit);
          } else {
            rows = store.db.prepare(`
              SELECT * FROM entities
              WHERE status = 'active'
                AND (? = '' OR market = ?)
                AND (? = '' OR kind = ?)
              ORDER BY kind ASC, market ASC, name ASC
              LIMIT ?
            `).all(market, market, kind, kind, limit);
          }
          return sendJson(res, 200, { items: rows });
        }

        // Watchlists CRUD
        if (req.method === 'GET' && pathname === '/api/watch-lists') {
          const lists = store.db.prepare('SELECT * FROM watch_lists ORDER BY sort_order ASC').all();
          const itemStmt = store.db.prepare(`
            SELECT wi.weight, wi.note, e.id, e.name, e.code, e.market, e.kind, e.industry,
                   (SELECT COUNT(DISTINCT i.event_id) FROM impacts i
                    JOIN events ev ON ev.id = i.event_id
                    WHERE i.entity_id = e.id AND ev.status IN ('active', 'needs_review')) AS event_count
            FROM watch_items wi
            JOIN entities e ON e.id = wi.entity_id
            WHERE wi.list_id = ?
            ORDER BY event_count DESC, e.market ASC, e.name ASC
          `);
          return sendJson(res, 200, {
            items: lists.map((wl) => ({
              ...wl,
              entities: itemStmt.all(wl.id)
            }))
          });
        }

        if (req.method === 'POST' && pathname === '/api/watch-lists') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) return sendError(res, 400, 'BAD_REQUEST', '分组名称不能为空');
          const id = newId('wl');
          store.db.prepare('INSERT INTO watch_lists (id, name, sort_order, created_at) VALUES (?, ?, 99, ?)').run(id, name, nowIso());
          return sendJson(res, 200, { ok: true, id, name });
        }

        const wlItemMatch = pathname.match(/^\/api\/watch-lists\/([^/]+)\/items$/);
        if (wlItemMatch && (req.method === 'POST' || req.method === 'DELETE')) {
          const listId = decodeURIComponent(wlItemMatch[1]);
          const body = await readJsonBody(req);
          if (!body.entity_id) return sendError(res, 400, 'BAD_REQUEST', '缺少 entity_id');
          if (req.method === 'POST') {
            store.db.prepare(`
              INSERT OR IGNORE INTO watch_items (list_id, entity_id, weight, created_at)
              VALUES (?, ?, 1.0, ?)
            `).run(listId, body.entity_id, nowIso());
          } else {
            store.db.prepare('DELETE FROM watch_items WHERE list_id = ? AND entity_id = ?').run(listId, body.entity_id);
          }
          runImpactAndRankStage({ store });
          return sendJson(res, 200, { ok: true });
        }

        // Evaluation benchmark & Strategy A/B Tests
        if (req.method === 'GET' && pathname === '/api/eval/latest') {
          const latest = store.getSetting('eval_latest', null);
          return sendJson(res, 200, { latest });
        }

        if (req.method === 'POST' && pathname === '/api/eval/run') {
          const result = await runBenchmarkEvaluation({ persistToStore: store });
          return sendJson(res, 200, { ok: true, result });
        }

        if (req.method === 'GET' && pathname === '/api/eval/ab-latest') {
          const latest = store.getSetting('eval_ab_latest', null);
          return sendJson(res, 200, { latest });
        }

        if (req.method === 'POST' && pathname === '/api/eval/ab-run') {
          const canPersist = hasWriteAccess(req);
          const result = await runABExperiments({ persistToStore: canPersist ? store : null });
          return sendJson(res, 200, { ok: true, persisted: canPersist, result });
        }

        // AIGC Content Studio (P1)
        if (req.method === 'POST' && pathname === '/api/studio/generate') {
          const body = await readJsonBody(req);
          const template = body.template || 'xueqiu_post';
          const canPersist = hasWriteAccess(req) && Boolean(body.persist);
          const result = await generateStudioContent({
            store,
            template,
            eventIds: Array.isArray(body.event_ids) ? body.event_ids : null,
            cutoffAt: body.cutoff_at || nowIso(),
            providers,
            persist: canPersist
          });
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/studio/check') {
          const body = await readJsonBody(req);
          const refs = body.reference_quotes || body.referenceQuotes || [];
          const result = checkStudioDraft({
            text: String(body.text || ''),
            referenceQuotes: Array.isArray(refs) ? refs : []
          });
          return sendJson(res, 200, result);
        }

        // Generative UI + Agent Workflow Financial Copilot (P2)
        if (req.method === 'POST' && pathname === '/api/agent/query') {
          const body = await readJsonBody(req);
          const q = String(body.query || '').trim();
          if (!q) return sendError(res, 400, 'BAD_REQUEST', '请输入投研问题 (query)');
          const result = await runAgentQuery({
            store,
            snapshotsDir: config.snapshotsDir,
            providers,
            query: q
          });
          return sendJson(res, 200, result);
        }

        // Standard stdio MCP Server integration config (P3)
        if (req.method === 'GET' && pathname === '/api/mcp/config') {
          const mcpEntry = path.join(ROOT_DIR, 'app', 'mcp.mjs');
          const mcpServers = {
            'fin-aihot': {
              command: 'node',
              args: ['--no-warnings', mcpEntry],
              env: {
                FINHOT_DATA_DIR: config.dataDir
              }
            }
          };
          return sendJson(res, 200, {
            serverName: 'fin-aihot-mcp',
            version: '3.0.0',
            protocolVersion: '2024-11-05',
            transport: 'stdio',
            commandLine: `node --no-warnings "${mcpEntry}"`,
            mcpServers,
            configJson: JSON.stringify({ mcpServers }, null, 2),
            instructions: MCP_INSTRUCTIONS,
            tools: MCP_TOOL_DEFINITIONS
          });
        }

        // Financial Calendar (GET / POST / DELETE)
        if (req.method === 'GET' && pathname === '/api/calendar') {
          const market = (searchParams.get('market') || '').trim().toUpperCase();
          const category = (searchParams.get('category') || '').trim();
          const upcomingOnly = searchParams.get('upcoming') === '1' || searchParams.get('upcoming') === 'true';

          const where = ['1 = 1'];
          const params = [];
          if (market) {
            where.push('c.market = ?');
            params.push(market);
          }
          if (category) {
            where.push('c.category = ?');
            params.push(category);
          }
          if (upcomingOnly) {
            where.push('c.event_date >= ?');
            params.push(formatLocalDate());
          }

          const rows = store.db.prepare(`
            SELECT c.*, e.name AS entity_name, e.code AS entity_code
            FROM calendar_items c
            LEFT JOIN entities e ON e.id = c.entity_id
            WHERE ${where.join(' AND ')}
            ORDER BY c.event_date ASC, c.importance DESC, c.event_time ASC
            LIMIT 100
          `).all(...params);

          const items = rows.map((r) => ({
            ...r,
            is_custom: Boolean(r.is_custom),
            days_left: computeDaysLeft(r.event_date)
          }));
          return sendJson(res, 200, { items });
        }

        if (req.method === 'POST' && pathname === '/api/calendar') {
          const body = await readJsonBody(req);
          const title = String(body.title || '').trim();
          const eventDate = String(body.event_date || '').trim();
          const eventTime = String(body.event_time || '').trim().slice(0, 16);
          const market = String(body.market || 'CN').trim().toUpperCase();
          const category = String(body.category || 'custom').trim();
          const importance = Math.min(3, Math.max(1, Math.round(Number(body.importance ?? 2) || 2)));
          const summary = String(body.summary || '').trim().slice(0, 1000);
          const entityId = body.entity_id ? String(body.entity_id).trim() : null;

          if (!title) return sendError(res, 400, 'BAD_REQUEST', '日程标题 title 不能为空');
          if (!DATE_YYYY_MM_DD_RE.test(eventDate)) {
            return sendError(res, 400, 'BAD_REQUEST', 'event_date 必须为 YYYY-MM-DD 格式');
          }
          if (!ALLOWED_CALENDAR_CATEGORIES.has(category)) {
            return sendError(res, 400, 'BAD_REQUEST', 'category 必须为 macro / policy / earnings / market / custom');
          }

          const id = newId('cal');
          const ts = nowIso();
          store.db.prepare(`
            INSERT INTO calendar_items (
              id, title, event_date, event_time, market, category, importance, summary, entity_id, is_custom, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          `).run(id, title, eventDate, eventTime, market, category, importance, summary, entityId, ts);

          const created = store.db.prepare(`
            SELECT c.*, e.name AS entity_name, e.code AS entity_code
            FROM calendar_items c
            LEFT JOIN entities e ON e.id = c.entity_id
            WHERE c.id = ?
          `).get(id);

          return sendJson(res, 200, {
            ok: true,
            item: {
              ...created,
              is_custom: Boolean(created.is_custom),
              days_left: computeDaysLeft(created.event_date)
            }
          });
        }

        const calDeleteMatch = pathname.match(/^\/api\/calendar\/([^/]+)$/);
        if (req.method === 'DELETE' && calDeleteMatch) {
          const calId = decodeURIComponent(calDeleteMatch[1]);
          const existing = store.db.prepare('SELECT id FROM calendar_items WHERE id = ?').get(calId);
          if (!existing) return sendError(res, 404, 'CALENDAR_NOT_FOUND', '日程条目不存在');
          store.db.prepare('DELETE FROM calendar_items WHERE id = ?').run(calId);
          return sendJson(res, 200, { ok: true, id: calId });
        }

        // Apple Spotlight unified command palette search (read-only)
        if (req.method === 'GET' && pathname === '/api/search/command') {
          const q = (searchParams.get('q') || '').trim();
          const todayStr = formatLocalDate();

          let eventRows = [];
          let entityRows = [];
          let calendarRows = [];

          if (!q) {
            eventRows = store.db.prepare(`
              SELECT e.id, e.title, e.event_type, e.market, e.hot_score, e.top_tier, e.last_update_at,
                     COALESCE(n.starred, 0) AS starred, COALESCE(n.verdict, '') AS user_verdict
              FROM events e
              LEFT JOIN event_notes n ON n.event_id = e.id
              WHERE e.status IN ('active', 'needs_review')
              ORDER BY e.hot_score DESC, e.last_update_at DESC
              LIMIT 5
            `).all();

            entityRows = store.db.prepare(`
              SELECT DISTINCT e.id, e.name, e.code, e.market, e.kind, e.industry,
                     1 AS in_watchlist
              FROM watch_items wi
              JOIN entities e ON e.id = wi.entity_id
              WHERE e.status = 'active'
              ORDER BY wi.weight DESC, e.market ASC, e.name ASC
              LIMIT 6
            `).all();
            if (entityRows.length < 6) {
              const seen = new Set(entityRows.map((x) => x.id));
              const extra = store.db.prepare(`
                SELECT id, name, code, market, kind, industry, 0 AS in_watchlist
                FROM entities
                WHERE status = 'active'
                ORDER BY kind ASC, name ASC
                LIMIT 12
              `).all();
              for (const row of extra) {
                if (!seen.has(row.id) && entityRows.length < 6) {
                  seen.add(row.id);
                  entityRows.push(row);
                }
              }
            }

            calendarRows = store.db.prepare(`
              SELECT c.*, e.name AS entity_name, e.code AS entity_code
              FROM calendar_items c
              LEFT JOIN entities e ON e.id = c.entity_id
              WHERE c.event_date >= ?
              ORDER BY c.importance DESC, c.event_date ASC, c.event_time ASC
              LIMIT 3
            `).all(todayStr);
            if (calendarRows.length === 0) {
              calendarRows = store.db.prepare(`
                SELECT c.*, e.name AS entity_name, e.code AS entity_code
                FROM calendar_items c
                LEFT JOIN entities e ON e.id = c.entity_id
                ORDER BY c.event_date ASC, c.importance DESC
                LIMIT 3
              `).all();
            }
          } else {
            const like = `%${q}%`;
            const prefix = `${q}%`;

            if (q.length >= 3 && !/['"*:()]/.test(q)) {
              eventRows = store.db.prepare(`
                SELECT e.id, e.title, e.event_type, e.market, e.hot_score, e.top_tier, e.last_update_at,
                       COALESCE(n.starred, 0) AS starred, COALESCE(n.verdict, '') AS user_verdict
                FROM events e
                LEFT JOIN event_notes n ON n.event_id = e.id
                WHERE e.status IN ('active', 'needs_review')
                  AND (
                    e.title LIKE ? OR e.summary LIKE ? OR
                    e.id IN (
                      SELECT ed.event_id FROM event_documents ed
                      JOIN documents_fts fts ON fts.doc_id = ed.doc_id
                      WHERE documents_fts MATCH ?
                    ) OR
                    e.id IN (
                      SELECT i.event_id FROM impacts i
                      JOIN entities en ON en.id = i.entity_id
                      LEFT JOIN entity_aliases a ON a.entity_id = en.id
                      WHERE en.name LIKE ? OR en.code LIKE ? OR a.alias LIKE ?
                    )
                  )
                ORDER BY e.hot_score DESC, e.last_update_at DESC
                LIMIT 6
              `).all(like, like, `"${q}"`, like, like, like);
            } else {
              eventRows = store.db.prepare(`
                SELECT e.id, e.title, e.event_type, e.market, e.hot_score, e.top_tier, e.last_update_at,
                       COALESCE(n.starred, 0) AS starred, COALESCE(n.verdict, '') AS user_verdict
                FROM events e
                LEFT JOIN event_notes n ON n.event_id = e.id
                WHERE e.status IN ('active', 'needs_review')
                  AND (
                    e.title LIKE ? OR e.summary LIKE ? OR
                    e.id IN (
                      SELECT i.event_id FROM impacts i
                      JOIN entities en ON en.id = i.entity_id
                      LEFT JOIN entity_aliases a ON a.entity_id = en.id
                      WHERE en.name LIKE ? OR en.code LIKE ? OR a.alias LIKE ?
                    )
                  )
                ORDER BY e.hot_score DESC, e.last_update_at DESC
                LIMIT 6
              `).all(like, like, like, like, like);
            }

            entityRows = store.db.prepare(`
              SELECT DISTINCT e.id, e.name, e.code, e.market, e.kind, e.industry,
                     EXISTS(SELECT 1 FROM watch_items wi WHERE wi.entity_id = e.id) AS in_watchlist,
                     CASE
                       WHEN LOWER(e.name) = LOWER(?) OR LOWER(COALESCE(e.code, '')) = LOWER(?) THEN 0
                       WHEN e.name LIKE ? OR e.code LIKE ? THEN 1
                       ELSE 2
                     END AS match_rank
              FROM entities e
              LEFT JOIN entity_aliases a ON a.entity_id = e.id
              WHERE e.status = 'active'
                AND (e.name LIKE ? OR e.code LIKE ? OR e.industry LIKE ? OR a.alias LIKE ?)
              ORDER BY match_rank ASC, in_watchlist DESC, e.kind ASC, e.name ASC
              LIMIT 8
            `).all(q, q, prefix, prefix, like, like, like, like);

            calendarRows = store.db.prepare(`
              SELECT c.*, e.name AS entity_name, e.code AS entity_code
              FROM calendar_items c
              LEFT JOIN entities e ON e.id = c.entity_id
              WHERE c.title LIKE ? OR c.summary LIKE ? OR c.category LIKE ? OR c.market LIKE ?
                 OR e.name LIKE ? OR e.code LIKE ?
              ORDER BY c.event_date ASC, c.importance DESC
              LIMIT 4
            `).all(like, like, like, like, like, like);
          }

          const getDirectDir = store.db.prepare(`
            SELECT direction FROM impacts
            WHERE event_id = ? AND channel = 'direct'
            ORDER BY hop ASC LIMIT 3
          `);
          const events = eventRows.map((ev) => {
            const dirs = new Set(
              getDirectDir.all(ev.id).map((r) => r.direction).filter((d) => d === 'positive' || d === 'negative')
            );
            let primaryDirection = 'neutral';
            if (dirs.size > 1) primaryDirection = 'mixed';
            else if (dirs.size === 1) primaryDirection = [...dirs][0];
            return {
              ...ev,
              starred: Boolean(ev.starred),
              event_type_label: EVENT_TYPE_LABEL.get(ev.event_type) || '综合动态',
              primary_direction: primaryDirection
            };
          });

          const entities = entityRows.map(({ match_rank, ...e }) => ({
            ...e,
            in_watchlist: Boolean(e.in_watchlist)
          }));

          const calendar = calendarRows.map((c) => ({
            ...c,
            is_custom: Boolean(c.is_custom),
            days_left: computeDaysLeft(c.event_date)
          }));

          return sendJson(res, 200, { query: q, events, entities, calendar });
        }

        // Review queue (list & resolve/ignore)
        if (req.method === 'GET' && pathname === '/api/review-queue') {
          const items = store.db.prepare(`
            SELECT * FROM review_queue ORDER BY created_at DESC LIMIT 30
          `).all();
          return sendJson(res, 200, { items });
        }

        const reviewResolveMatch = pathname.match(/^\/api\/review-queue\/([^/]+)\/resolve$/);
        if (req.method === 'POST' && reviewResolveMatch) {
          const itemId = decodeURIComponent(reviewResolveMatch[1]);
          const body = await readJsonBody(req);
          const nextStatus = String(body.status || 'resolved').trim();
          if (nextStatus !== 'resolved' && nextStatus !== 'ignored') {
            return sendError(res, 400, 'BAD_REQUEST', 'status 必须为 resolved 或 ignored');
          }
          const existing = store.db.prepare('SELECT id FROM review_queue WHERE id = ?').get(itemId);
          if (!existing) return sendError(res, 404, 'REVIEW_ITEM_NOT_FOUND', '审核队列条目不存在');

          const ts = nowIso();
          store.db.prepare(`
            UPDATE review_queue SET status = ?, resolved_at = ? WHERE id = ?
          `).run(nextStatus, ts, itemId);
          const updated = store.db.prepare('SELECT * FROM review_queue WHERE id = ?').get(itemId);
          return sendJson(res, 200, { ok: true, item: updated });
        }

        // Model calls observability (read-only)
        if (req.method === 'GET' && pathname === '/api/model-calls') {
          const items = store.db.prepare(`
            SELECT * FROM model_calls ORDER BY created_at DESC LIMIT 30
          `).all();
          const agg = store.db.prepare(`
            SELECT
              COUNT(*) AS total_calls,
              COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS ok_calls,
              COALESCE(SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END), 0) AS error_calls,
              COALESCE(AVG(latency_ms), 0) AS avg_latency_ms,
              COALESCE(SUM(prompt_tokens), 0) AS total_prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS total_completion_tokens,
              COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens
            FROM model_calls
          `).get();
          const totalCalls = Number(agg?.total_calls || 0);
          const okCalls = Number(agg?.ok_calls || 0);
          const errorCalls = Number(agg?.error_calls || 0);
          return sendJson(res, 200, {
            items,
            summary: {
              totalCalls,
              okCalls,
              errorCalls,
              successRate: totalCalls > 0 ? Number((okCalls / totalCalls).toFixed(4)) : 1,
              avgLatencyMs: Math.round(Number(agg?.avg_latency_ms || 0)),
              totalPromptTokens: Number(agg?.total_prompt_tokens || 0),
              totalCompletionTokens: Number(agg?.total_completion_tokens || 0),
              totalTokens: Number(agg?.total_tokens || 0)
            }
          });
        }

        // Settings
        if (req.method === 'GET' && pathname === '/api/settings') {
          const activeLlm = providers.getActiveConfig();
          const uiPref = store.getSetting('ui', { colorScheme: 'cn_red_up', theme: 'dark' });
          const webhookCfg = store.getSetting('webhook', { provider: 'feishu', url: '', enabled: false });
          const modelStats = store.db.prepare(`
            SELECT COUNT(*) AS calls, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens
            FROM model_calls
          `).get();
          return sendJson(res, 200, {
            presets: providers.presets,
            llm: {
              baseUrl: activeLlm.baseUrl,
              apiKeyMasked: maskKey(activeLlm.apiKey),
              hasApiKey: Boolean(activeLlm.apiKey),
              modelFast: activeLlm.modelFast,
              modelMain: activeLlm.modelMain,
              modelEmbed: activeLlm.modelEmbed
            },
            webhook: {
              provider: webhookCfg.provider === 'wecom' ? 'wecom' : 'feishu',
              enabled: Boolean(webhookCfg.enabled),
              hasUrl: Boolean(webhookCfg.url),
              urlMasked: maskWebhookUrl(webhookCfg.url)
            },
            ui: uiPref,
            scheduler: scheduler.status(),
            modelStats,
            publicReadonly: config.publicReadonly
          });
        }

        if (req.method === 'PUT' && pathname === '/api/settings') {
          const body = await readJsonBody(req);
          if (body.llm && typeof body.llm === 'object') {
            const current = store.getSetting('llm', {});
            const next = {
              baseUrl: body.llm.baseUrl ?? current.baseUrl ?? config.llm.baseUrl,
              apiKey: body.llm.apiKey !== undefined && body.llm.apiKey !== ''
                ? body.llm.apiKey
                : (current.apiKey ?? config.llm.apiKey),
              modelFast: body.llm.modelFast ?? current.modelFast ?? config.llm.modelFast,
              modelMain: body.llm.modelMain ?? current.modelMain ?? config.llm.modelMain,
              modelEmbed: body.llm.modelEmbed ?? current.modelEmbed ?? config.llm.modelEmbed
            };
            store.setSetting('llm', next);
          }
          if (body.webhook && typeof body.webhook === 'object') {
            const currentWh = store.getSetting('webhook', { provider: 'feishu', url: '', enabled: false });
            const nextUrl = body.webhook.clearUrl
              ? ''
              : (body.webhook.url !== undefined && String(body.webhook.url).trim() !== ''
                ? String(body.webhook.url).trim()
                : (currentWh.url || ''));
            store.setSetting('webhook', {
              provider: body.webhook.provider === 'wecom' ? 'wecom' : (body.webhook.provider === 'feishu' ? 'feishu' : (currentWh.provider || 'feishu')),
              url: nextUrl,
              enabled: body.webhook.enabled !== undefined ? Boolean(body.webhook.enabled) : Boolean(currentWh.enabled)
            });
          }
          if (body.ui && typeof body.ui === 'object') {
            const currentUi = store.getSetting('ui', { colorScheme: 'cn_red_up', theme: 'dark' });
            store.setSetting('ui', { ...currentUi, ...body.ui });
          }
          if (body.scheduler && typeof body.scheduler === 'object') {
            store.setSetting('scheduler', {
              enabled: Boolean(body.scheduler.enabled),
              intervalMinutes: Math.max(5, Number(body.scheduler.intervalMinutes || 30))
            });
            scheduler.stop();
            if (body.scheduler.enabled) scheduler.start();
          }
          return sendJson(res, 200, { ok: true });
        }

        return sendError(res, 404, 'NOT_FOUND', `Unknown API route: ${pathname}`);
      }

      // Static Web UI serving
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, relPath);
      if (!fullPath.startsWith(WEB_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        const indexFile = path.join(WEB_DIR, 'index.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(indexFile));
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(fs.readFileSync(fullPath));
    } catch (err) {
      sendError(res, 500, 'INTERNAL_ERROR', String(err?.message || err));
    }
  }

  const server = http.createServer(dispatch);

  async function inject({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
    const normalizedHeaders = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );
    const bodyBuf = body == null
      ? Buffer.alloc(0)
      : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');

    const req = {
      method,
      url,
      headers: normalizedHeaders,
      async *[Symbol.asyncIterator]() {
        if (bodyBuf.length > 0) yield bodyBuf;
      }
    };

    let statusCode = 200;
    let resHeaders = {};
    const chunks = [];
    const res = {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        resHeaders = hdrs;
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
    };

    await dispatch(req, res);
    const raw = Buffer.concat(chunks).toString('utf8');
    return {
      status: statusCode,
      headers: resHeaders,
      text: () => raw,
      json: () => JSON.parse(raw)
    };
  }

  return {
    config,
    store,
    providers,
    scheduler,
    server,
    inject,
    listen() {
      scheduler.start();
      return new Promise((resolve) => {
        server.listen(config.port, config.host, () => {
          resolve(server.address());
        });
      });
    },
    close() {
      scheduler.stop();
      return new Promise((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
      });
    }
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = createAppServer();
  // Auto-populate demo showcase dataset on first empty boot when FINHOT_AUTO_DEMO=1
  const evCount = app.store.db.prepare('SELECT COUNT(*) AS c FROM events').get().c;
  if (evCount === 0 && process.env.FINHOT_AUTO_DEMO === '1') {
    await runFullPipeline({
      store: app.store,
      snapshotsDir: app.config.snapshotsDir,
      providers: app.providers,
      mode: 'demo',
      useLlm: app.providers.isConfigured()
    });
    generateBriefing({ store: app.store });
    await runBenchmarkEvaluation({ persistToStore: app.store });
    await runABExperiments({ persistToStore: app.store });
  }
  const addr = await app.listen();
  console.log(`[金融 AI HOT] Web 服务已启动: http://${addr.address}:${addr.port}`);
}
