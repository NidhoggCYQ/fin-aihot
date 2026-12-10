import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../app/store.mjs';
import { seedDatabase } from '../app/seed.mjs';
import { createProviders } from '../app/providers.mjs';
import { ingestExtendedFixtures, readSnapshot } from '../app/pipeline/collect.mjs';
import { runFullPipeline } from '../app/pipeline/runner.mjs';
import { checkSentenceCompliance, COMPLIANCE_DISCLAIMER } from '../app/content/compliance.mjs';
import { verifyClaimNumbers } from '../app/pipeline/evidence.mjs';
import { createAppServer } from '../app/server.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-v4-'));
}

test('V4.1 ingestExtendedFixtures is idempotent, passes Evidence Gate 100%, has 0 truncated financial numbers & 0 banned words', async () => {
  const tmpDir = makeTmpDir();
  const snapshotsDir = path.join(tmpDir, 'snapshots');
  const store = openStore(':memory:');

  try {
    const seeded = seedDatabase(store);
    assert.ok(seeded.entitiesCount >= 305, `Expected >= 305 seeded entities, got ${seeded.entitiesCount}`);
    const relCount = store.db.prepare('SELECT COUNT(*) AS c FROM entity_relations WHERE confirmed = 1').get().c;
    assert.ok(relCount >= 100, `Expected >= 100 confirmed relations, got ${relCount}`);
    const providers = createProviders({ store, defaultLlm: {} });

    // 1. First ingestion (28 extended cross-market fixtures)
    const first = ingestExtendedFixtures({ store, snapshotsDir });
    assert.equal(first.fetched, 28, `Expected 28 extended fixtures, got ${first.fetched}`);
    assert.equal(first.inserted, first.fetched, 'All extended fixtures should be inserted on first run');
    assert.equal(first.skipped, 0);

    // 2. Idempotent second ingestion
    const second = ingestExtendedFixtures({ store, snapshotsDir });
    assert.equal(second.inserted, 0, 'Second extended fixture ingestion must be idempotent');
    assert.equal(second.skipped, first.fetched);

    // 3. Process full pipeline on ingested extended documents
    const report = await runFullPipeline({
      store,
      snapshotsDir,
      providers,
      mode: 'process_only',
      useLlm: false
    });

    assert.equal(report.screen.filtered, 0, 'All extended financial fixtures should pass relevance screening');
    assert.ok(report.cluster.createdEvents >= 24, `Expected >= 24 distinct sector events, got ${report.cluster.createdEvents}`);
    assert.ok(report.understand.verifiedClaims >= 24, 'Should produce verified claims for extended events');
    assert.equal(report.understand.rejectedClaims, 0, 'Evidence Gate must pass 100% with 0 rejected claims');

    // 4. Verify every claim quote matches immutable snapshot offset verbatim, numbers match, no truncation mid-number, no banned words
    const claims = store.db.prepare(`
      SELECT id, event_id, text, status FROM claims
    `).all();
    assert.ok(claims.length >= 10);

    const getEvs = store.db.prepare(`
      SELECT ev.quote, ev.start_offset, ev.end_offset, d.text_path
      FROM evidence ev
      JOIN documents d ON d.id = ev.doc_id
      WHERE ev.claim_id = ?
    `);

    for (const c of claims) {
      assert.ok(c.status === 'verified' || c.status === 'partial', `Claim ${c.id} must be verified, got ${c.status}`);
      // Must not truncate mid-number (e.g., "26.5…" or "380…")
      assert.equal(/\d+(?:\.\d+)?…$/.test(c.text), false, `Financial number truncated in claim: ${c.text}`);
      const comp = checkSentenceCompliance(c.text);
      assert.equal(comp.ok, true, `Claim contains banned words: ${comp.banned.join(',')} | ${c.text}`);

      const evs = getEvs.all(c.id);
      assert.ok(evs.length >= 1, `Claim ${c.id} must have at least 1 evidence`);
      for (const e of evs) {
        const snap = readSnapshot(snapshotsDir, e.text_path);
        assert.equal(
          snap.slice(e.start_offset, e.end_offset),
          e.quote,
          `Verbatim offset mismatch for claim ${c.id}`
        );
      }
      const numCheck = verifyClaimNumbers(c.text, evs.map((e) => e.quote));
      assert.equal(numCheck.ok, true, `Number verification failed for claim ${c.id}: ${numCheck.mismatches.join(',')}`);
    }

    // 5. Verify key cross-market entities were recognized and linked in impacts
    const impactedIds = new Set(
      store.db.prepare('SELECT DISTINCT entity_id FROM impacts').all().map((r) => r.entity_id)
    );
    const expectedCoreEntities = [
      'e_innolight', 'e_cypc', 'e_zijin', 'e_inovance',
      'e_meituan', 'e_alibaba', 'e_tsm', 'e_msft',
      'e_aapl', 'e_luxshare', 'e_pingan',
      'e_pltr', 'e_arm', 'e_mu', 'e_nvo', 'e_gs',
      'e_googl', 'e_amzn', 'e_pdd', 'e_jd', 'e_liauto',
      'e_popmart', 'e_naura', 'e_sungrow', 'e_wuxiapptec',
      'e_fii', 'e_cssc'
    ];
    for (const eid of expectedCoreEntities) {
      assert.ok(impactedIds.has(eid), `Expected entity ${eid} to be impacted by extended fixtures`);
    }
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V4.2 POST /api/pipeline/run (mode=extended) & GET /api/radar/overview complete schema + Sankey conservation', async () => {
  const tmpDir = makeTmpDir();
  const app = createAppServer({ dataDir: tmpDir });

  try {
    // 1. Health version bumped to 4.1.0 & 300+ entities
    const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.json().version, '4.1.0');
    assert.ok(healthRes.json().counts.entities >= 305, `Expected >= 305 entities in health, got ${healthRes.json().counts.entities}`);

    // 2. Run both demo and extended pipelines via HTTP API
    const demoRun = await app.inject({
      method: 'POST',
      url: '/api/pipeline/run',
      body: { mode: 'demo', useLlm: false }
    });
    assert.equal(demoRun.status, 200);

    const extRun = await app.inject({
      method: 'POST',
      url: '/api/pipeline/run',
      body: { mode: 'extended', useLlm: false }
    });
    assert.equal(extRun.status, 200);
    assert.equal(extRun.json().mode, 'extended');
    assert.equal(extRun.json().report.collect.inserted, 28);

    // 3. Query GET /api/radar/overview
    const radarRes = await app.inject({ method: 'GET', url: '/api/radar/overview' });
    assert.equal(radarRes.status, 200);
    const radar = radarRes.json();

    assert.ok(radar.totalActiveEvents >= 30, `Expected >= 30 combined events, got ${radar.totalActiveEvents}`);

    // 3a. Sankey strict conservation checks
    const { sankey } = radar;
    assert.equal(sankey.tiers.length, 3);
    assert.equal(sankey.markets.length, 3);
    assert.equal(sankey.sentiments.length, 3);

    const tierSum = sankey.tiers.reduce((s, x) => s + x.count, 0);
    const marketSum = sankey.markets.reduce((s, x) => s + x.count, 0);
    const sentimentSum = sankey.sentiments.reduce((s, x) => s + x.count, 0);
    const t2mSum = sankey.tierToMarket.reduce((s, x) => s + x.value, 0);
    const m2sSum = sankey.marketToSentiment.reduce((s, x) => s + x.value, 0);

    assert.equal(tierSum, radar.totalActiveEvents, 'Sankey tier sum must equal total active events');
    assert.equal(marketSum, tierSum, 'Sankey market sum must equal tier sum');
    assert.equal(sentimentSum, marketSum, 'Sankey sentiment sum must equal market sum');
    assert.equal(t2mSum, tierSum, 'tierToMarket flow sum must conserve total events');
    assert.equal(m2sSum, marketSum, 'marketToSentiment flow sum must conserve total events');

    for (const e of [...sankey.tierToMarket, ...sankey.marketToSentiment]) {
      assert.ok(e.value > 0, 'Sankey links must filter out value <= 0');
    }

    // Per-node conservation: every market's inflow == node count == outflow
    for (const m of sankey.markets) {
      const inflow = sankey.tierToMarket.filter((l) => l.to === m.id).reduce((s, l) => s + l.value, 0);
      const outflow = sankey.marketToSentiment.filter((l) => l.from === m.id).reduce((s, l) => s + l.value, 0);
      assert.equal(inflow, m.count, `Market ${m.id} inflow must equal count`);
      assert.equal(outflow, m.count, `Market ${m.id} outflow must equal count`);
      assert.ok(m.count > 0, `Cross-market combined dataset should have events in ${m.id}`);
    }

    // 3b. Heatmap checks (up to 16 sectors + mini sparkline)
    const { heatmap } = radar;
    assert.ok(Array.isArray(heatmap) && heatmap.length >= 12 && heatmap.length <= 16, `Expected 12-16 heatmap sectors, got ${heatmap?.length}`);
    for (let i = 0; i < heatmap.length; i++) {
      const h = heatmap[i];
      assert.ok(h.sector && h.eventCount > 0 && h.totalHot > 0 && h.avgHot > 0);
      assert.ok(h.netScore >= -1 && h.netScore <= 1, `netScore out of [-1, 1]: ${h.netScore}`);
      assert.ok(['positive', 'negative', 'neutral'].includes(h.dominantDirection));
      assert.ok(h.topEventId && h.topEventTitle);
      assert.ok(Array.isArray(h.sparkline) && h.sparkline.length >= 6 && h.sparkline.length <= 8, `Expected 6-8 sparkline points for ${h.sector}`);
      for (const pt of h.sparkline) {
        assert.equal(typeof pt, 'number');
        assert.ok(pt >= 10 && pt <= 95, `Sparkline point ${pt} out of [10, 95]`);
      }
      assert.ok(Array.isArray(h.entities) && h.entities.length >= 1);
      if (i > 0) {
        assert.ok(heatmap[i - 1].totalHot >= h.totalHot, 'Heatmap must be sorted by totalHot DESC');
      }
    }

    // 3c. Constellation checks (up to 32 active nodes with entity_id)
    const { constellation } = radar;
    assert.ok(
      constellation.nodes.length >= 24 && constellation.nodes.length <= 32,
      `Expected 24-32 constellation nodes, got ${constellation.nodes.length}`
    );
    const nodeIds = new Set(constellation.nodes.map((n) => n.id));
    for (const n of constellation.nodes) {
      assert.ok(n.id && n.entity_id === n.id && n.name && n.kind && n.market);
      assert.equal(typeof n.eventCount, 'number');
      assert.equal(typeof n.hotScore, 'number');
      assert.equal(typeof n.inWatchlist, 'boolean');
      assert.equal(typeof n.topEventTitle, 'string');
      assert.ok(['positive', 'negative', 'neutral'].includes(n.direction));
    }
    assert.ok(constellation.edges.length >= 6, 'Constellation should contain supply-chain & co-event edges');
    for (const edge of constellation.edges) {
      assert.ok(nodeIds.has(edge.source), `Edge source ${edge.source} must exist in nodes`);
      assert.ok(nodeIds.has(edge.target), `Edge target ${edge.target} must exist in nodes`);
      assert.ok(['upstream', 'downstream', 'competitor', 'belongs_to', 'co_event'].includes(edge.rel_type));
      assert.ok(edge.label && edge.strength > 0);
    }

    // 3d. PulseWave checks
    const { pulseWave } = radar;
    assert.ok(
      pulseWave.points.length >= 12 && pulseWave.points.length <= 16,
      `Expected 12-16 pulseWave points, got ${pulseWave.points.length}`
    );
    for (const p of pulseWave.points) {
      assert.ok(p.label && p.eventId && p.title);
      assert.ok(p.hotScore > 0);
      assert.ok(p.sentimentValue >= -1 && p.sentimentValue <= 1);
      assert.ok(['CN', 'HK', 'US'].includes(p.market));
    }
    assert.ok(pulseWave.sentimentIndex >= 0 && pulseWave.sentimentIndex <= 100);
    assert.equal(pulseWave.bullishPct + pulseWave.bearishPct + pulseWave.neutralPct, 100);

    // 3d-2. CandlestickSeries checks (16-24 bars, valid OHLC, MA5, volume, shockEvents)
    const { candlestickSeries } = radar;
    assert.ok(
      Array.isArray(candlestickSeries) && candlestickSeries.length >= 16 && candlestickSeries.length <= 24,
      `Expected 16-24 candlestickSeries bars, got ${candlestickSeries?.length}`
    );
    let shockCount = 0;
    for (let i = 0; i < candlestickSeries.length; i++) {
      const bar = candlestickSeries[i];
      assert.equal(bar.index, i);
      assert.ok(bar.label);
      assert.ok(bar.low <= Math.min(bar.open, bar.close), `Bar ${i}: low ${bar.low} must be <= min(open, close)`);
      assert.ok(bar.high >= Math.max(bar.open, bar.close), `Bar ${i}: high ${bar.high} must be >= max(open, close)`);
      assert.ok(bar.ma5 >= 5 && bar.ma5 <= 98, `Bar ${i}: ma5 out of range: ${bar.ma5}`);
      assert.ok(bar.volume >= 1, `Bar ${i}: volume must be >= 1`);
      assert.equal(typeof bar.bullishCount, 'number');
      assert.equal(typeof bar.bearishCount, 'number');
      assert.equal(typeof bar.neutralCount, 'number');
      if (bar.shockEvent) {
        shockCount++;
        assert.ok(bar.shockEvent.id && bar.shockEvent.title);
        assert.ok(['positive', 'negative', 'neutral'].includes(bar.shockEvent.direction));
        assert.ok(bar.shockEvent.hotScore > 0);
        assert.ok(['CN', 'HK', 'US'].includes(bar.shockEvent.market));
      }
    }
    assert.ok(shockCount >= 3, `Expected >= 3 shock events on candlestickSeries, got ${shockCount}`);

    // 3d-3. WireBroadcast checks (20 latest high-heat breaking ticker items)
    const { wireBroadcast } = radar;
    assert.ok(Array.isArray(wireBroadcast) && wireBroadcast.length === 20, `Expected 20 wireBroadcast items, got ${wireBroadcast?.length}`);
    for (const w of wireBroadcast) {
      assert.ok(w.id && w.title && w.eventTypeLabel && w.timeStr && w.entityName);
      assert.ok(['CN', 'HK', 'US'].includes(w.market));
      assert.ok(w.topTier >= 1 && w.topTier <= 4);
      assert.ok(['positive', 'negative', 'neutral'].includes(w.direction));
      assert.ok(w.hotScore > 0);
    }

    // 3e. PortfolioExposure checks
    const { portfolioExposure } = radar;
    assert.ok(portfolioExposure.byMarket.length >= 3, 'Watchlist should span CN/HK/US');
    assert.ok(portfolioExposure.byIndustry.length >= 3);
    assert.ok(portfolioExposure.signals.length >= 1 && portfolioExposure.signals.length <= 6);
    for (const sig of portfolioExposure.signals) {
      assert.ok(sig.eventId && sig.title && sig.entityName);
      assert.ok(['positive', 'negative', 'neutral', 'uncertain'].includes(sig.direction));
      assert.ok(sig.hotScore > 0 && sig.topTier >= 1);
    }
    assert.equal(portfolioExposure.disclaimer, COMPLIANCE_DISCLAIMER);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V4.3 PUBLIC_READONLY=1 allows GET /api/radar/overview (200) and blocks POST /api/pipeline/run extended (403)', async () => {
  const tmpDir = makeTmpDir();
  const app = createAppServer({ dataDir: tmpDir, publicReadonly: '1' });

  try {
    const radarRes = await app.inject({ method: 'GET', url: '/api/radar/overview' });
    assert.equal(radarRes.status, 200, 'GET /api/radar/overview must remain public in PUBLIC_READONLY mode');
    const body = radarRes.json();
    assert.ok(
      body.sankey &&
      body.heatmap &&
      body.constellation &&
      body.pulseWave &&
      Array.isArray(body.candlestickSeries) &&
      Array.isArray(body.wireBroadcast) &&
      body.portfolioExposure
    );

    const runRes = await app.inject({
      method: 'POST',
      url: '/api/pipeline/run',
      body: { mode: 'extended', useLlm: false }
    });
    assert.equal(runRes.status, 403);
    assert.equal(runRes.json().error.code, 'PUBLIC_READONLY');
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
