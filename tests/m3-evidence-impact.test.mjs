import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../app/store.mjs';
import { seedDatabase } from '../app/seed.mjs';
import { createProviders } from '../app/providers.mjs';
import { locateQuote, verifyClaimNumbers, verifyClaim } from '../app/pipeline/evidence.mjs';
import { runFullPipeline } from '../app/pipeline/runner.mjs';

test('M3.1 Evidence Gate exact match, full-width normalization, and exact snapshot offset recovery', () => {
  const snapshot = '宁德时代公告：预计2026年度实现归属于上市公司股东的净利润 520.00亿元至550.00亿元，同比增长22%至28%。';
  // Quote with half-width punctuation & minor spacing differences
  const quote = '净利润520.00亿元至550.00亿元,同比增长22%至28%';
  const loc = locateQuote(snapshot, quote);
  assert.equal(loc.match, 'exact');
  assert.ok(loc.start > 0 && loc.end > loc.start);
  assert.equal(snapshot.slice(loc.start, loc.end), loc.matchedSlice);
  assert.ok(loc.matchedSlice.includes('520.00亿元'));
});

test('M3.2 Evidence Gate fuzzy match accepts <=5% typo and rejects fabricated quote', () => {
  const snapshot = '工业和信息化部提出新建和改扩建光伏制造项目最低资本金比例由20%提高至30%，遏制低水平重复扩产。';
  // 1 character edit out of 26 chars (~3.8% <= 5%)
  const minorTypo = '新建和改扩建光伏制造项目最低资本金比例由20%提升至30%';
  const fuzzyLoc = locateQuote(snapshot, minorTypo);
  assert.equal(fuzzyLoc.match, 'fuzzy');

  const hallucinated = '工业和信息化部宣布今年起对所有光伏企业发放500亿元现金补贴';
  const failLoc = locateQuote(snapshot, hallucinated);
  assert.equal(failLoc.match, 'failed');
});

test('M3.3 Financial numeric consistency catches tampered figures and allows 亿/万 unit conversion', () => {
  const quote = '公司预计净利润12.00亿元，同比增长60%至80%';

  // Equivalent unit conversion (12.0亿元 == 120000万元) passes
  const okCheck = verifyClaimNumbers('公司预计归母净利润120000万元，同比增长60%-80%', [quote]);
  assert.equal(okCheck.ok, true);

  // Tampered growth number (95% not in quote!) MUST be rejected
  const tampered = verifyClaimNumbers('公司预计归母净利润12亿元，同比增长95%', [quote]);
  assert.equal(tampered.ok, false);
  assert.ok(tampered.mismatches.includes('95%'));
});

test('M3.4 Source-tier and time-cutoff rules reject Tier 4 judgements and future leaks', () => {
  const docsById = new Map([
    ['d_comm', {
      tier: 4,
      content_level: 'excerpt',
      published_at: '2026-12-01T10:00:00Z',
      text_sha1: 'abc',
      snapshotText: '社区传闻某公司预计全年营收突破100亿元，增速远超行业平均水平。'
    }],
    ['d_future', {
      tier: 1,
      content_level: 'full',
      published_at: '2026-12-02T12:00:00Z',
      text_sha1: 'def',
      snapshotText: '正式公告确认全年营收达到100亿元。'
    }]
  ]);

  const commJudgement = verifyClaim({
    claim: {
      kind: 'judgement',
      text: '增速远超行业平均水平',
      evidence: [{ doc_id: 'd_comm', quote: '增速远超行业平均水平' }]
    },
    docsById
  });
  assert.equal(commJudgement.status, 'rejected');

  const futureLeak = verifyClaim({
    claim: {
      kind: 'fact',
      text: '正式公告确认全年营收达到100亿元',
      evidence: [{ doc_id: 'd_future', quote: '正式公告确认全年营收达到100亿元' }]
    },
    docsById,
    cutoffAt: '2026-12-02T07:30:00Z'
  });
  assert.equal(futureLeak.status, 'rejected');
});

test('M3.5 Full 8-stage pipeline produces verified claims with 100% verbatim offsets and impacts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-m3-'));
  const store = openStore(':memory:');
  try {
    seedDatabase(store);
    const providers = createProviders({ store, defaultLlm: {} });
    const report = await runFullPipeline({
      store,
      snapshotsDir: tmpDir,
      providers,
      mode: 'demo',
      useLlm: false
    });

    assert.ok(report.understand.verifiedClaims >= 12);
    assert.equal(report.understand.rejectedClaims, 0);
    assert.ok(report.impact.impactsWritten >= 10);

    // Every single evidence record in DB MUST have valid start_offset >= 0 and exact slice match
    const evRows = store.db.prepare(`
      SELECT ev.quote, ev.start_offset, ev.end_offset, ev.match_type, d.text_path
      FROM evidence ev
      JOIN documents d ON d.id = ev.doc_id
    `).all();
    assert.ok(evRows.length >= 12);
    for (const r of evRows) {
      assert.ok(r.start_offset >= 0 && r.end_offset > r.start_offset);
      const snap = fs.readFileSync(path.join(tmpDir, r.text_path), 'utf8');
      assert.equal(snap.slice(r.start_offset, r.end_offset), r.quote);
    }

    // Verify regulatory action event gets negative (bearish) impact
    const regEv = store.db.prepare(`SELECT id FROM events WHERE event_type = 'regulatory_action'`).get();
    assert.ok(regEv);
    const regImp = store.db.prepare(`SELECT direction FROM impacts WHERE event_id = ?`).get(regEv.id);
    assert.equal(regImp.direction, 'negative');
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
