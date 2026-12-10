import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, newId, nowIso } from '../app/store.mjs';
import { seedDatabase } from '../app/seed.mjs';
import { buildEntityAutomaton, extractDocMentions } from '../app/pipeline/entities.mjs';
import { createAppServer } from '../app/server.mjs';

function makeTmpDir(prefix = 'finhot-v33-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('V3.3.1 Migration 002 creates event_notes & calendar_items and seedDatabase populates calendar idempotently', () => {
  const store = openStore(':memory:');
  try {
    const ver = store.db.prepare('PRAGMA user_version').get().user_version;
    assert.equal(ver, 2, 'Schema user_version should be migrated to 2');

    const tables = new Set(
      store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
    );
    assert.ok(tables.has('event_notes'), 'event_notes table should exist');
    assert.ok(tables.has('calendar_items'), 'calendar_items table should exist');

    const firstSeed = seedDatabase(store);
    assert.ok(firstSeed.calendarCount >= 8 && firstSeed.calendarCount <= 10, `Expected 8-10 seeded calendar items, got ${firstSeed.calendarCount}`);

    // Verify org_sec entity and aliases exist
    const secEntity = store.db.prepare('SELECT * FROM entities WHERE id = ?').get('org_sec');
    assert.ok(secEntity, 'org_sec should be seeded');
    assert.equal(secEntity.kind, 'policy_org');
    assert.equal(secEntity.market, 'US');
    assert.equal(secEntity.name, '美国证监会');

    // Second seed should be strictly idempotent
    const secondSeed = seedDatabase(store);
    assert.equal(secondSeed.calendarCount, firstSeed.calendarCount);

    const builtins = store.db.prepare('SELECT * FROM calendar_items WHERE is_custom = 0').all();
    assert.equal(builtins.length, firstSeed.calendarCount);
    assert.ok(builtins.some((c) => c.title.includes('FOMC')), 'Should include FOMC meeting');
    assert.ok(builtins.some((c) => c.title.includes('LPR')), 'Should include LPR quote');
    assert.ok(builtins.some((c) => c.title.includes('CPI')), 'Should include CPI/PPI release');
  } finally {
    store.close();
  }
});

test('V3.3.2 US SEC (美国证监会 SEC) resolves to org_sec without mislabeling org_csrc and demotes filing-platform mentions', async () => {
  const store = openStore(':memory:');
  try {
    seedDatabase(store);
    const ac = buildEntityAutomaton(store);

    // Regression case 1: NVIDIA 8-K announcement mentioning 美国证监会 SEC
    const nvdaMentions = extractDocMentions(ac, {
      title: '英伟达(NVDA)披露最新季报：数据中心营收同比增长68%达382亿美元',
      body: '英伟达（NVIDIA，股票代码 NVDA.US）向美国证监会 SEC 提交 8-K 重大事项与季报披露文件。本财季实现总营收425.00亿美元，其中数据中心AI算力芯片业务营收达到382.00亿美元。'
    });
    const nvdaIds = new Set(nvdaMentions.map((m) => m.entity_id));
    assert.ok(nvdaIds.has('e_nvda'), 'Should detect NVIDIA');
    assert.ok(nvdaIds.has('org_sec'), 'Should detect org_sec for 美国证监会 SEC');
    assert.equal(nvdaIds.has('org_csrc'), false, 'MUST NOT mislabel 美国证监会 as org_csrc');

    const nvdaHit = nvdaMentions.find((m) => m.entity_id === 'e_nvda');
    const secHit = nvdaMentions.find((m) => m.entity_id === 'org_sec');
    assert.equal(nvdaHit.role, 'subject');
    assert.equal(secHit.role, 'mentioned', 'Incidental filing-platform mention in single-company announcement should be role=mentioned');

    // Regression case 2: Spaced/short variant "美证监会" / "美国 证监会" also never triggers org_csrc
    const spacedMentions = extractDocMentions(ac, {
      title: '特斯拉披露季度交付数据',
      body: '特斯拉向美国 证监会提交最新10-Q季度报告，并同步在美证监会披露系统公示。'
    });
    assert.equal(spacedMentions.some((m) => m.entity_id === 'org_csrc'), false, 'Foreign SEC variants must never trigger org_csrc');

    // Regression case 3: CSRC enforcement in title stays subject
    const csrcMentions = extractDocMentions(ac, {
      title: '中国证监会就某信息技术公司涉嫌信息披露违法违规下发立案告知书',
      body: '中国证监会公布监管执法通报，依法对涉事上市公司正式立案调查。'
    });
    const csrcHit = csrcMentions.find((m) => m.entity_id === 'org_csrc');
    assert.ok(csrcHit, 'Should detect org_csrc for genuine CSRC enforcement');
    assert.equal(csrcHit.role, 'subject');
  } finally {
    store.close();
  }
});

test('V3.3.3 Event notes CRUD, starred filter, calendar CRUD, review-queue resolve, model-calls & Spotlight command search', async () => {
  const tmpDir = makeTmpDir();
  const app = createAppServer({ dataDir: tmpDir });

  try {
    // 1. Health version check
    const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(healthRes.status, 200);
    const health = healthRes.json();
    assert.match(health.version, /^4\.\d+\.\d+$/);
    assert.ok(health.counts.calendarItems >= 8);

    // 2. Run demo pipeline so we have realistic cross-market events
    const runRes = await app.inject({
      method: 'POST',
      url: '/api/pipeline/run',
      body: { mode: 'demo', useLlm: false }
    });
    assert.equal(runRes.status, 200);

    // Verify NVIDIA event does not carry org_csrc impact
    const nvdaEvRes = await app.inject({ method: 'GET', url: '/api/events?entity=e_nvda' });
    assert.equal(nvdaEvRes.status, 200);
    const nvdaEvents = nvdaEvRes.json().items;
    assert.ok(nvdaEvents.length >= 1, 'Should have NVIDIA event');
    const nvdaEv = nvdaEvents[0];
    assert.equal(
      nvdaEv.impacts.some((i) => i.entity_id === 'org_csrc'),
      false,
      'NVIDIA event impacts must NOT include org_csrc'
    );
    assert.equal(nvdaEv.starred, false);
    assert.equal(nvdaEv.user_note, '');
    assert.equal(nvdaEv.user_verdict, '');

    // 3. PUT /api/events/:id/note (create + partial update + validation)
    const putNoteRes = await app.inject({
      method: 'PUT',
      url: `/api/events/${encodeURIComponent(nvdaEv.id)}/note`,
      body: {
        starred: true,
        verdict: 'bullish',
        note: 'Blackwell Ultra 放量验证云厂商 CapEx 景气度，持续跟踪光模块 1 跳传导。'
      }
    });
    assert.equal(putNoteRes.status, 200);
    const putNote = putNoteRes.json();
    assert.equal(putNote.ok, true);
    assert.equal(putNote.starred, true);
    assert.equal(putNote.user_verdict, 'bullish');
    assert.ok(putNote.user_note.includes('Blackwell Ultra'));

    // Partial update keeps existing note & starred intact
    const patchVerdictRes = await app.inject({
      method: 'PUT',
      url: `/api/events/${encodeURIComponent(nvdaEv.id)}/note`,
      body: { verdict: 'verified_hit' }
    });
    assert.equal(patchVerdictRes.status, 200);
    const patched = patchVerdictRes.json();
    assert.equal(patched.starred, true);
    assert.equal(patched.user_verdict, 'verified_hit');
    assert.ok(patched.user_note.includes('Blackwell Ultra'));

    // Invalid verdict returns 400
    const badVerdictRes = await app.inject({
      method: 'PUT',
      url: `/api/events/${encodeURIComponent(nvdaEv.id)}/note`,
      body: { verdict: 'invalid_label' }
    });
    assert.equal(badVerdictRes.status, 400);

    // GET /api/events/:id includes note fields
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/events/${encodeURIComponent(nvdaEv.id)}`
    });
    assert.equal(detailRes.status, 200);
    const detail = detailRes.json();
    assert.equal(detail.starred, true);
    assert.equal(detail.user_verdict, 'verified_hit');
    assert.ok(detail.user_note.includes('Blackwell Ultra'));

    // GET /api/events?starred=1 filters strictly to starred events
    const starredRes = await app.inject({ method: 'GET', url: '/api/events?starred=1' });
    assert.equal(starredRes.status, 200);
    const starredItems = starredRes.json().items;
    assert.equal(starredItems.length, 1);
    assert.equal(starredItems[0].id, nvdaEv.id);
    assert.equal(starredItems[0].starred, true);

    // 4. Financial Calendar GET / POST / DELETE
    const calListRes = await app.inject({ method: 'GET', url: '/api/calendar' });
    assert.equal(calListRes.status, 200);
    const calList = calListRes.json().items;
    assert.ok(calList.length >= 8);
    assert.equal(typeof calList[0].days_left, 'number');
    // Verify ascending date ordering
    for (let i = 1; i < calList.length; i++) {
      assert.ok(calList[i].event_date >= calList[i - 1].event_date);
    }

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 5);
    const futureStr = `${futureDate.getFullYear()}-${String(futureDate.getMonth() + 1).padStart(2, '0')}-${String(futureDate.getDate()).padStart(2, '0')}`;

    const createCalRes = await app.inject({
      method: 'POST',
      url: '/api/calendar',
      body: {
        title: '宁德时代固态电池技术交流日',
        event_date: futureStr,
        event_time: '14:00',
        market: 'CN',
        category: 'custom',
        importance: 3,
        summary: '跟踪能量密度与量产时间表。',
        entity_id: 'e_catl'
      }
    });
    assert.equal(createCalRes.status, 200);
    const createdCal = createCalRes.json().item;
    assert.equal(createdCal.is_custom, true);
    assert.equal(createdCal.days_left, 5);
    assert.equal(createdCal.entity_name, '宁德时代');

    const badCalRes = await app.inject({
      method: 'POST',
      url: '/api/calendar',
      body: { title: '非法日期测试', event_date: '2026/12/30' }
    });
    assert.equal(badCalRes.status, 400);

    const delCalRes = await app.inject({
      method: 'DELETE',
      url: `/api/calendar/${encodeURIComponent(createdCal.id)}`
    });
    assert.equal(delCalRes.status, 200);
    assert.equal(delCalRes.json().ok, true);

    const delAgainRes = await app.inject({
      method: 'DELETE',
      url: `/api/calendar/${encodeURIComponent(createdCal.id)}`
    });
    assert.equal(delAgainRes.status, 404);

    // 5. Review Queue resolve
    const rqId = newId('rq');
    app.store.db.prepare(`
      INSERT INTO review_queue (id, kind, target_id, reason, payload_json, status, created_at)
      VALUES (?, 'rejected_claim', 'cl_test_1', '测试数值不一致待复核', '{}', 'open', ?)
    `).run(rqId, nowIso());

    const badResolve = await app.inject({
      method: 'POST',
      url: `/api/review-queue/${encodeURIComponent(rqId)}/resolve`,
      body: { status: 'unknown' }
    });
    assert.equal(badResolve.status, 400);

    const resolveRes = await app.inject({
      method: 'POST',
      url: `/api/review-queue/${encodeURIComponent(rqId)}/resolve`,
      body: { status: 'resolved' }
    });
    assert.equal(resolveRes.status, 200);
    const resolvedItem = resolveRes.json().item;
    assert.equal(resolvedItem.status, 'resolved');
    assert.ok(resolvedItem.resolved_at, 'resolved_at should be set');

    // 6. Model calls observability
    const ts = nowIso();
    app.store.db.prepare(`
      INSERT INTO model_calls (id, stage, provider, model, prompt_tokens, completion_tokens, latency_ms, status, error_message, created_at)
      VALUES (?, 'understand', 'deepseek', 'deepseek-chat', 500, 180, 1200, 'ok', NULL, ?),
             (?, 'studio', 'deepseek', 'deepseek-chat', 700, 320, 1800, 'ok', NULL, ?),
             (?, 'agent', 'deepseek', 'deepseek-chat', 200, 0, 900, 'error', 'timeout', ?)
    `).run(newId('mc'), ts, newId('mc'), ts, newId('mc'), ts);

    const mcRes = await app.inject({ method: 'GET', url: '/api/model-calls' });
    assert.equal(mcRes.status, 200);
    const mcData = mcRes.json();
    assert.equal(mcData.items.length, 3);
    assert.equal(mcData.summary.totalCalls, 3);
    assert.equal(mcData.summary.okCalls, 2);
    assert.equal(mcData.summary.errorCalls, 1);
    assert.equal(mcData.summary.successRate, Number((2 / 3).toFixed(4)));
    assert.equal(mcData.summary.avgLatencyMs, 1300);
    assert.equal(mcData.summary.totalTokens, 1900);

    // 7. Apple Spotlight unified command search
    const emptySpotRes = await app.inject({ method: 'GET', url: '/api/search/command' });
    assert.equal(emptySpotRes.status, 200);
    const emptySpot = emptySpotRes.json();
    assert.equal(emptySpot.query, '');
    assert.equal(emptySpot.events.length, 5);
    assert.equal(emptySpot.entities.length, 6);
    assert.equal(emptySpot.calendar.length, 3);

    const qSpotRes = await app.inject({ method: 'GET', url: '/api/search/command?q=%E8%8B%B1%E4%BC%9F%E8%BE%BE' });
    assert.equal(qSpotRes.status, 200);
    const qSpot = qSpotRes.json();
    assert.equal(qSpot.query, '英伟达');
    assert.ok(qSpot.events.some((e) => e.id === nvdaEv.id), 'Spotlight should find NVIDIA event');
    assert.ok(qSpot.entities.some((e) => e.id === 'e_nvda'), 'Spotlight should find NVIDIA entity');
    assert.ok(qSpot.calendar.some((c) => c.title.includes('英伟达')), 'Spotlight should find NVIDIA calendar item');
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V3.3.4 PUBLIC_READONLY guards write endpoints while keeping read-only v3.3 endpoints open', async () => {
  const tmpDir = makeTmpDir('finhot-v33-ro-');
  const app = createAppServer({ dataDir: tmpDir, publicReadonly: '1' });

  try {
    // Write endpoints must return 403 PUBLIC_READONLY
    const putNoteRo = await app.inject({
      method: 'PUT',
      url: '/api/events/ev_dummy/note',
      body: { starred: true }
    });
    assert.equal(putNoteRo.status, 403);
    assert.equal(putNoteRo.json().error.code, 'PUBLIC_READONLY');

    const postCalRo = await app.inject({
      method: 'POST',
      url: '/api/calendar',
      body: { title: 'Test', event_date: '2026-12-20' }
    });
    assert.equal(postCalRo.status, 403);
    assert.equal(postCalRo.json().error.code, 'PUBLIC_READONLY');

    const delCalRo = await app.inject({
      method: 'DELETE',
      url: '/api/calendar/cal_cn_cpi_ppi'
    });
    assert.equal(delCalRo.status, 403);
    assert.equal(delCalRo.json().error.code, 'PUBLIC_READONLY');

    const resolveRo = await app.inject({
      method: 'POST',
      url: '/api/review-queue/rq_dummy/resolve',
      body: { status: 'resolved' }
    });
    assert.equal(resolveRo.status, 403);
    assert.equal(resolveRo.json().error.code, 'PUBLIC_READONLY');

    // Read-only endpoints stay open
    const getCalRo = await app.inject({ method: 'GET', url: '/api/calendar' });
    assert.equal(getCalRo.status, 200);
    assert.ok(getCalRo.json().items.length >= 8);

    const getMcRo = await app.inject({ method: 'GET', url: '/api/model-calls' });
    assert.equal(getMcRo.status, 200);
    assert.equal(getMcRo.json().summary.totalCalls, 0);

    const getSpotRo = await app.inject({ method: 'GET', url: '/api/search/command?q=FOMC' });
    assert.equal(getSpotRo.status, 200);
    assert.ok(getSpotRo.json().calendar.some((c) => c.title.includes('FOMC')));
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
