import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../app/store.mjs';
import { seedDatabase } from '../app/seed.mjs';
import { normalizeUrl, computeSimHash, hammingDistance, runDedupStage } from '../app/pipeline/dedup.mjs';
import { ingestDemoFixtures, readSnapshot } from '../app/pipeline/collect.mjs';

test('M1.1 URL normalization removes tracking parameters cleanly', () => {
  const a = normalizeUrl('https://finance.sina.com.cn/7x24/doc1.html?utm_source=weibo&id=42&spm=abc#top');
  const b = normalizeUrl('https://finance.sina.com.cn/7x24/doc1.html?id=42');
  assert.equal(a, b);
});

test('M1.2 64-bit SimHash collapses near-duplicate reprints while separating distinct financial events', () => {
  const orig = '宁德时代晚间公告称，预计2026年度实现归属于上市公司股东的净利润520.00亿元至550.00亿元，同比增长22%至28%，主要受益于海外储能订单放量。';
  const reprint = '【快讯】宁德时代晚间公告称，预计2026年度实现归属于上市公司股东的净利润520.00亿元至550.00亿元，同比增长22%至28%，主要受益于海外储能订单放量。';
  const other = '美联储货币政策委员会宣布维持联邦基金利率目标区间在3.75%至4.00%不变，点阵图暗示明年仍有降息空间。';

  const h1 = computeSimHash(orig);
  const h2 = computeSimHash(reprint);
  const h3 = computeSimHash(other);

  assert.equal(h1.length, 16);
  assert.ok(hammingDistance(h1, h2) <= 4, `Reprint distance too large: ${hammingDistance(h1, h2)}`);
  assert.ok(hammingDistance(h1, h3) > 12, `Distinct news distance too small: ${hammingDistance(h1, h3)}`);
});

test('M1.3 Snapshot ingestion, FTS5 indexing, and SimHash dedup fold reprints cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-m1-'));
  const store = openStore(':memory:');
  try {
    seedDatabase(store);
    const ingestRes = ingestDemoFixtures({ store, snapshotsDir: tmpDir });
    assert.ok(ingestRes.inserted >= 18);

    // Second ingestion must be 100% idempotent
    const secondRes = ingestDemoFixtures({ store, snapshotsDir: tmpDir });
    assert.equal(secondRes.inserted, 0);

    // Run dedup: Sina & Eastmoney identical CATL reprint must fold into one dup_group
    const dedupRes = runDedupStage(store);
    assert.equal(dedupRes.processed, ingestRes.inserted);
    assert.ok(dedupRes.reprintsCollapsed >= 1, 'Expected at least 1 near-duplicate reprint folded');

    // Verify immutable snapshot file readable & FTS5 trigram search works
    const catlDoc = store.db.prepare(`
      SELECT id, text_path FROM documents WHERE external_id = 'cninfo_catl_2026_perf'
    `).get();
    assert.ok(catlDoc);
    const snapText = readSnapshot(tmpDir, catlDoc.text_path);
    assert.ok(snapText.includes('520.00亿元至550.00亿元'));

    const ftsHits = store.db.prepare(`
      SELECT doc_id FROM documents_fts WHERE documents_fts MATCH '回购股份'
    `).all();
    assert.ok(ftsHits.length >= 2);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
