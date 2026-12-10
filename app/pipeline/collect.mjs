import fs from 'node:fs';
import path from 'node:path';
import { newId, nowIso } from '../store.mjs';
import { normalizeUrl, normalizeText, sha1Hex, computeSimHash } from './dedup.mjs';
import { SOURCE_ADAPTERS } from '../sources/adapters.mjs';
import { ROOT_DIR } from '../config.mjs';

/**
 * Write immutable normalized text snapshot under snapshots/YYYY-MM-DD/{sha1}.txt.
 */
export function writeSnapshot(snapshotsDir, text, publishedAtIso) {
  const dateFolder = (publishedAtIso || nowIso()).slice(0, 10);
  const sha1 = sha1Hex(text);
  const relPath = path.join(dateFolder, `${sha1}.txt`);
  const fullPath = path.join(snapshotsDir, relPath);
  if (!fs.existsSync(fullPath)) {
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, text, 'utf8');
  }
  return { relPath, sha1, textLen: text.length };
}

export function readSnapshot(snapshotsDir, relPath) {
  if (!relPath) return '';
  const fullPath = path.join(snapshotsDir, relPath);
  if (!fs.existsSync(fullPath)) return '';
  return fs.readFileSync(fullPath, 'utf8');
}

/**
 * Ingest normalized raw items into documents + documents_fts + immutable snapshots.
 * Idempotent by url_norm and (source_id, external_id).
 */
export function ingestRawItems({ store, snapshotsDir, items }) {
  const { db } = store;
  const fetchedAt = nowIso();
  const findByUrl = db.prepare('SELECT id FROM documents WHERE url_norm = ?');
  const findByExt = db.prepare('SELECT id FROM documents WHERE source_id = ? AND external_id = ?');

  const insertDoc = db.prepare(`
    INSERT INTO documents (
      id, source_id, external_id, url, url_norm, title, summary_raw,
      published_at, fetched_at, time_quality, market, tier, content_level,
      text_path, text_sha1, text_len, simhash, stage, stage_ver
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'collected', 1)
  `);

  const insertFts = db.prepare(`
    INSERT INTO documents_fts (doc_id, title, body) VALUES (?, ?, ?)
  `);

  let inserted = 0;
  let skipped = 0;
  const newDocIds = [];

  db.exec('BEGIN;');
  try {
    for (const raw of items) {
      const urlNorm = normalizeUrl(raw.url);
      if (!urlNorm || !raw.title) {
        skipped++;
        continue;
      }
      if (findByUrl.get(urlNorm)) {
        skipped++;
        continue;
      }
      if (raw.external_id && findByExt.get(raw.source_id, raw.external_id)) {
        skipped++;
        continue;
      }

      const cleanTitle = normalizeText(raw.title);
      const cleanBody = normalizeText(raw.body || raw.title);
      const publishedAt = raw.published_at || fetchedAt;
      const snap = writeSnapshot(snapshotsDir, cleanBody, publishedAt);
      const simhash = computeSimHash(cleanBody);
      const docId = newId('d');

      insertDoc.run(
        docId,
        raw.source_id,
        raw.external_id || null,
        raw.url,
        urlNorm,
        cleanTitle,
        cleanBody.slice(0, 220),
        publishedAt,
        fetchedAt,
        raw.time_quality || 'declared',
        raw.market || 'CN',
        Number(raw.tier || 3),
        raw.content_level || 'excerpt',
        snap.relPath,
        snap.sha1,
        snap.textLen,
        simhash
      );
      insertFts.run(docId, cleanTitle, cleanBody);
      newDocIds.push(docId);
      inserted++;
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return { fetched: items.length, inserted, skipped, newDocIds };
}

/**
 * Load fixture JSON file from data/ into the database (idempotent, zero-network).
 */
function ingestFixtureFile({ store, snapshotsDir, filename }) {
  const fixturePath = path.join(ROOT_DIR, 'data', filename);
  const rawFixtures = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const now = Date.now();
  const items = rawFixtures.map((f) => ({
    ...f,
    published_at: new Date(now - Number(f.hours_ago || 1) * 3600 * 1000).toISOString(),
    time_quality: 'declared'
  }));

  const runId = newId('run');
  const startedAt = nowIso();
  const res = ingestRawItems({ store, snapshotsDir, items });

  store.db.prepare(`
    INSERT INTO fetch_runs (id, source_id, started_at, finished_at, status, fetched_count, new_count)
    VALUES (?, 'cninfo_announce', ?, ?, 'ok', ?, ?)
  `).run(runId, startedAt, nowIso(), res.fetched, res.inserted);

  store.db.prepare(`
    UPDATE sources SET last_run_at = ?, last_status = 'ok' WHERE enabled = 1
  `).run(nowIso());

  return res;
}

/**
 * Load rich multi-market demonstration fixtures into the database (supports zero-network showcase).
 */
export function ingestDemoFixtures({ store, snapshotsDir }) {
  return ingestFixtureFile({ store, snapshotsDir, filename: 'demo-fixtures.json' });
}

/**
 * Load extended cross-market deep-sector fixtures into the database (idempotent incremental expansion).
 */
export function ingestExtendedFixtures({ store, snapshotsDir }) {
  return ingestFixtureFile({ store, snapshotsDir, filename: 'extended-fixtures.json' });
}

/**
 * Run live collection across enabled sources that have registered adapters.
 */
export async function runLiveCollect({ store, snapshotsDir, sourceIds = null, fetchImpl = globalThis.fetch } = {}) {
  const { db } = store;
  const rows = db.prepare('SELECT id, name FROM sources WHERE enabled = 1 ORDER BY tier ASC').all();
  const targets = rows.filter((r) => SOURCE_ADAPTERS[r.id] && (!sourceIds || sourceIds.includes(r.id)));

  const results = [];
  let totalFetched = 0;
  let totalInserted = 0;

  for (const src of targets) {
    const runId = newId('run');
    const startedAt = nowIso();
    db.prepare(`
      INSERT INTO fetch_runs (id, source_id, started_at, status)
      VALUES (?, ?, ?, 'running')
    `).run(runId, src.id, startedAt);

    try {
      const items = await SOURCE_ADAPTERS[src.id]({ fetchImpl });
      const res = ingestRawItems({ store, snapshotsDir, items });
      totalFetched += res.fetched;
      totalInserted += res.inserted;

      db.prepare(`
        UPDATE fetch_runs SET finished_at = ?, status = 'ok', fetched_count = ?, new_count = ?
        WHERE id = ?
      `).run(nowIso(), res.fetched, res.inserted, runId);
      db.prepare(`UPDATE sources SET last_run_at = ?, last_status = 'ok' WHERE id = ?`).run(nowIso(), src.id);
      results.push({ sourceId: src.id, status: 'ok', ...res });
    } catch (err) {
      const msg = String(err?.message || err).slice(0, 300);
      db.prepare(`
        UPDATE fetch_runs SET finished_at = ?, status = 'error', error_message = ?
        WHERE id = ?
      `).run(nowIso(), msg, runId);
      db.prepare(`UPDATE sources SET last_run_at = ?, last_status = 'error' WHERE id = ?`).run(nowIso(), src.id);
      results.push({ sourceId: src.id, status: 'error', error: msg });
    }
  }

  return { totalFetched, totalInserted, results };
}
