import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../app/store.mjs';
import { seedDatabase } from '../app/seed.mjs';
import { createProviders } from '../app/providers.mjs';
import { ingestDemoFixtures } from '../app/pipeline/collect.mjs';
import { runDedupStage } from '../app/pipeline/dedup.mjs';
import { runScreenStage } from '../app/pipeline/screen.mjs';
import { buildEntityAutomaton, extractDocMentions, runEntitiesStage } from '../app/pipeline/entities.mjs';
import { runClusterStage } from '../app/pipeline/cluster.mjs';

test('M2.1 Aho-Corasick automaton recalls multi-market entities with ASCII boundary safety', () => {
  const store = openStore(':memory:');
  try {
    seedDatabase(store);
    const ac = buildEntityAutomaton(store);

    const mentions = extractDocMentions(ac, {
      title: '英伟达(NVDA)与宁德时代推动全球AI算力与储能升级',
      body: '英伟达最新季报超预期，同时宁德时代（300750）海外储能电池放量。注意测试词汇 ALIBABA 不应误匹配短代码。'
    });

    const ids = new Set(mentions.map((m) => m.entity_id));
    assert.ok(ids.has('e_nvda'), 'Should recall NVIDIA');
    assert.ok(ids.has('e_catl'), 'Should recall CATL');
    const nvda = mentions.find((m) => m.entity_id === 'e_nvda');
    assert.equal(nvda.role, 'subject');
  } finally {
    store.close();
  }
});

test('M2.2 Screening filters lifestyle noise, and clustering obeys disjoint-company hard constraint', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-m2-'));
  const store = openStore(':memory:');
  try {
    seedDatabase(store);
    const providers = createProviders({ store, defaultLlm: {} });

    ingestDemoFixtures({ store, snapshotsDir: tmpDir });
    runDedupStage(store);
    const screenRes = await runScreenStage({ store, snapshotsDir: tmpDir, providers });
    assert.equal(screenRes.filtered, 1, 'Lifestyle ski promo noise must be filtered out');

    const entRes = runEntitiesStage({ store, snapshotsDir: tmpDir });
    assert.ok(entRes.mentionsInserted >= 25);

    const clusterRes = await runClusterStage({ store, snapshotsDir: tmpDir, providers });
    assert.ok(clusterRes.mergedDocs >= 5, `Expected multi-source merges >= 5, got ${clusterRes.mergedDocs}`);

    // CRITICAL HARD CONSTRAINT CHECK: CATL earnings and BYD earnings MUST be in DIFFERENT events!
    const catlEv = store.db.prepare(`
      SELECT ed.event_id FROM event_documents ed
      JOIN documents d ON d.id = ed.doc_id
      WHERE d.external_id = 'cninfo_catl_2026_perf'
    `).get();
    const bydEv = store.db.prepare(`
      SELECT ed.event_id FROM event_documents ed
      JOIN documents d ON d.id = ed.doc_id
      WHERE d.external_id = 'cninfo_byd_2026_perf'
    `).get();
    assert.ok(catlEv && bydEv);
    assert.notEqual(catlEv.event_id, bydEv.event_id, 'CATL and BYD earnings MUST NOT merge!');

    // CRITICAL MULTI-SOURCE MERGE CHECK: CNINFO CATL + Sina CATL must merge into same event, with doc_count >= 3 (including Eastmoney reprint!)
    const sinaCatlEv = store.db.prepare(`
      SELECT ed.event_id FROM event_documents ed
      JOIN documents d ON d.id = ed.doc_id
      WHERE d.external_id = 'sina_catl_flash_01'
    `).get();
    assert.equal(sinaCatlEv.event_id, catlEv.event_id, 'CNINFO & Sina CATL reports should cluster together');

    const catlEventRow = store.db.prepare('SELECT doc_count, top_tier FROM events WHERE id = ?').get(catlEv.event_id);
    assert.equal(catlEventRow.top_tier, 1);
    assert.ok(catlEventRow.doc_count >= 3, `Expected doc_count >= 3 (incl. reprint), got ${catlEventRow.doc_count}`);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
