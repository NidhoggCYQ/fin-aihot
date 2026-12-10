import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../app/store.mjs';
import { seedDatabase } from '../app/seed.mjs';
import { extractJson, localHashEmbed, cosineSimilarity } from '../app/providers.mjs';
import { createAppServer } from '../app/server.mjs';

test('M0.1 SQLite schema migration, seed idempotency, and FTS5 trigram Chinese search', () => {
  const store = openStore(':memory:');
  try {
    assert.ok(store.appliedMigrations.includes('001_init.sql'));

    const firstSeed = seedDatabase(store);
    const secondSeed = seedDatabase(store);
    assert.equal(firstSeed.sourcesCount, secondSeed.sourcesCount);
    assert.ok(firstSeed.entitiesCount >= 20);

    // Verify FTS5 Chinese trigram substring match (>= 3 Chinese chars)
    store.db.prepare(`
      INSERT INTO documents_fts (doc_id, title, body)
      VALUES (?, ?, ?)
    `).run('d_test01', '宁德时代发布2026年度业绩预增公告', '预计归属于上市公司股东的净利润同比增长45%至60%');

    const hits = store.db.prepare(`
      SELECT doc_id FROM documents_fts WHERE documents_fts MATCH ?
    `).all('业绩预增');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].doc_id, 'd_test01');
  } finally {
    store.close();
  }
});

test('M0.2 Universal LLM JSON extractor and local hash embedding similarity', () => {
  const parsed = extractJson('```json\n{"title": "美联储维持利率不变", "claims": []}\n```');
  assert.equal(parsed.title, '美联储维持利率不变');

  const v1 = localHashEmbed('比亚迪发布2026年度业绩预增公告，净利润大幅增长');
  const v2 = localHashEmbed('比亚迪披露2026年业绩预增快报，归母净利润增长显著');
  const v3 = localHashEmbed('美联储宣布维持联邦基金利率目标区间不变');

  const simSameEvent = cosineSimilarity(v1, v2);
  const simDiffEvent = cosineSimilarity(v1, v3);
  assert.ok(simSameEvent > 0.45, `Expected high similarity, got ${simSameEvent}`);
  assert.ok(simSameEvent > simDiffEvent + 0.25);
});

test('M0.3 HTTP API health, cross-market entities, and public read-only guard', async () => {
  const app = createAppServer({
    dbPath: ':memory:',
    publicReadonly: '1',
    adminToken: 'secret-demo-token'
  });

  try {
    const healthRes = await app.inject({ url: '/api/health' });
    assert.equal(healthRes.status, 200);
    const health = healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.publicReadonly, true);
    assert.ok(health.counts.entities >= 20);

    const nvdaRes = await app.inject({ url: '/api/entities?q=NVDA' });
    const nvdaData = nvdaRes.json();
    assert.equal(nvdaData.items.length, 1);
    assert.equal(nvdaData.items[0].name, '英伟达');

    // Write without admin token must be blocked in public read-only demo mode
    const blockedRes = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      body: { ui: { colorScheme: 'intl_green_up' } }
    });
    assert.equal(blockedRes.status, 403);

    // Write with valid admin token succeeds
    const allowedRes = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { 'X-Admin-Token': 'secret-demo-token' },
      body: { ui: { colorScheme: 'intl_green_up' } }
    });
    assert.equal(allowedRes.status, 200);

    // Static index.html serves cleanly
    const htmlRes = await app.inject({ url: '/' });
    assert.equal(htmlRes.status, 200);
    assert.ok(htmlRes.text().includes('金融 AI HOT'));
  } finally {
    app.store.close();
  }
});
