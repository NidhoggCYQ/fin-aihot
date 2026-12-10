import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../app/server.mjs';
import { checkSentenceCompliance } from '../app/content/compliance.mjs';
import { runBenchmarkEvaluation } from '../app/eval/evaluator.mjs';

test('M4.1 Compliance engine blocks investment directives and sensational hype words', () => {
  const bad = checkSentenceCompliance('宁德时代业绩超预期，建议明天开盘闭眼买并加仓抄底，目标价看翻倍！');
  assert.equal(bad.ok, false);
  assert.ok(bad.banned.includes('闭眼买'));
  assert.ok(bad.banned.includes('加仓'));
  assert.ok(bad.banned.includes('目标价'));

  const good = checkSentenceCompliance('公司预计2026年度归母净利润520.00亿元至550.00亿元，同比增长22%至28%。');
  assert.equal(good.ok, true);
  assert.equal(good.banned.length, 0);
});

test('M4.2 Benchmark evaluator hits high F1, high B3-F1, and 100% verbatim citation accuracy', async () => {
  const result = await runBenchmarkEvaluation();
  assert.ok(result.metrics.entityF1 >= 0.85, `Entity F1 too low: ${result.metrics.entityF1}`);
  assert.ok(result.metrics.clusterBCubedF1 >= 0.85, `Cluster B3-F1 too low: ${result.metrics.clusterBCubedF1}`);
  assert.equal(result.metrics.citationAccuracy, 1.0, 'Evidence citation accuracy MUST be 100%');
  assert.equal(result.metrics.reprintCollapseRate, 1.0, 'SimHash reprint must collapse 100%');
  assert.equal(result.metrics.noiseFilterRate, 1.0, 'Lifestyle noise must be filtered 100%');
  assert.equal(result.metrics.briefingComplianceRate, 1.0, 'Briefing compliance must be 100%');
  assert.equal(result.diagnostics.overMerges.length, 0, 'Must have zero over-merges');
});

test('M4.3 End-to-end API workflow: pipeline -> today -> event detail -> snapshot -> briefing -> watchlist', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-m4-api-'));
  const app = createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'test.db')
  });

  try {
    // 1. Run demo pipeline via HTTP POST
    const runRes = await app.inject({
      method: 'POST',
      url: '/api/pipeline/run',
      body: { mode: 'demo', useLlm: false }
    });
    assert.equal(runRes.status, 200);
    const runJson = runRes.json();
    assert.equal(runJson.ok, true);

    // 2. Check /api/today
    const todayRes = await app.inject({ url: '/api/today' });
    assert.equal(todayRes.status, 200);
    const today = todayRes.json();
    assert.ok(today.hotEvents.length >= 10);
    assert.ok(today.latestBrief, 'Auto-generated morning briefing must exist');

    // 3. Check FTS5 Chinese search via /api/events?q=储能电池
    const searchRes = await app.inject({ url: `/api/events?q=${encodeURIComponent('储能电池')}` });
    assert.equal(searchRes.status, 200);
    const searchData = searchRes.json();
    assert.ok(searchData.items.length >= 1);

    // 4. Inspect full event detail + document snapshot highlight
    const targetEv = searchData.items[0];
    const detailRes = await app.inject({ url: `/api/events/${targetEv.id}` });
    assert.equal(detailRes.status, 200);
    const detail = detailRes.json();
    assert.ok(detail.claims.length >= 1);
    const firstEvd = detail.claims[0].evidence[0];
    assert.ok(firstEvd && firstEvd.start_offset >= 0);

    const docRes = await app.inject({ url: `/api/documents/${firstEvd.doc_id}?highlight=${firstEvd.id}` });
    assert.equal(docRes.status, 200);
    const docJson = docRes.json();
    assert.equal(
      docJson.snapshot_text.slice(docJson.highlight.start_offset, docJson.highlight.end_offset),
      docJson.highlight.quote
    );

    // 5. Inspect briefing full detail & markdown
    const briefRes = await app.inject({ url: `/api/briefings/${today.latestBrief.id}` });
    assert.equal(briefRes.status, 200);
    const brief = briefRes.json();
    assert.ok(brief.markdown.includes('免责声明'));
    assert.ok(brief.doc.sources.length >= 5);

    // 6. Run evaluation API
    const evalRes = await app.inject({ method: 'POST', url: '/api/eval/run', body: {} });
    assert.equal(evalRes.status, 200);
    assert.equal(evalRes.json().result.metrics.citationAccuracy, 1.0);
  } finally {
    app.store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
