import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { openStore } from '../app/store.mjs';
import { seedDatabase } from '../app/seed.mjs';
import { createProviders } from '../app/providers.mjs';
import { runFullPipeline } from '../app/pipeline/runner.mjs';
import { truncateCleanSentence } from '../app/pipeline/understand.mjs';
import { generateStudioContent, checkStudioDraft } from '../app/content/studio.mjs';
import { runAgentQuery } from '../app/agent/copilot.mjs';
import { createMcpHandler, startStdioMcpServer } from '../app/mcp.mjs';
import { runABExperiments } from '../app/eval/ab-test.mjs';
import { createAppServer } from '../app/server.mjs';

async function buildPopulatedFixtureEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-v3-'));
  const store = openStore(':memory:');
  seedDatabase(store);
  const providers = createProviders({ store, defaultLlm: {} });
  await runFullPipeline({
    store,
    snapshotsDir: tmpDir,
    providers,
    mode: 'demo',
    useLlm: false
  });
  return {
    tmpDir,
    store,
    providers,
    cleanup() {
      store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test('V3.1 Offline extractive summary truncation respects Chinese punctuation and never slices financial numbers', async () => {
  const catlSentence = '公司预计2026年度实现归属于上市公司股东的净利润520.00亿元至550.00亿元，同比增长22%至28%；扣除非经常性损益后的净利润预计为490.00亿元至518.00亿元。';
  // Default maxLen=110 keeps full 82-char sentence intact
  assert.equal(truncateCleanSentence(catlSentence, 110), catlSentence);

  // Tight maxLen=72 must cut cleanly at semicolon/comma rather than slicing 490.00亿元 into 490.0…
  const tightCut = truncateCleanSentence(catlSentence, 72);
  assert.ok(!/490\.0…/.test(tightCut), `Must not slice financial figure: ${tightCut}`);
  assert.ok(tightCut.endsWith('。') || tightCut.endsWith('…'));

  // Hard fallback with no punctuation must still protect financial number span
  const noPunct = '某科技公司披露单季度主营业务收入与核心海外订单总金额合计达到490.00亿元并且保持持续稳定增长趋势';
  const noPunctCut = truncateCleanSentence(noPunct, 35);
  assert.ok(!/\d+\.?\d*…$/.test(noPunctCut), `Must not end with half-cut number: ${noPunctCut}`);

  // Verify full demo pipeline produces zero sliced numbers across all claims
  const env = await buildPopulatedFixtureEnv();
  try {
    const claims = env.store.db.prepare('SELECT text FROM claims').all();
    assert.ok(claims.length >= 12);
    for (const c of claims) {
      assert.ok(!/\d+\.\d?…/.test(c.text), `Found sliced financial number in claim: ${c.text}`);
    }
  } finally {
    env.cleanup();
  }
});

test('V3.2 AIGC Content Studio generates all 4 templates cleanly offline with full compliance', async () => {
  const env = await buildPopulatedFixtureEnv();
  try {
    const events = env.store.db.prepare('SELECT id, title, event_type FROM events ORDER BY hot_score DESC').all();
    const buybackEv = events.find((e) => e.event_type === 'buyback');
    const policyEv = events.find((e) => e.event_type === 'industry_policy');
    const perfEv = events.find((e) => e.event_type === 'earnings_preannounce');

    // 1. xueqiu_post
    const post = await generateStudioContent({
      store: env.store,
      template: 'xueqiu_post',
      eventIds: [perfEv.id, buybackEv.id]
    });
    assert.equal(post.template, 'xueqiu_post');
    assert.ok(post.sections.headline.length <= 30, `Headline > 30 chars: ${post.sections.headline}`);
    assert.ok(post.sections.bullets.length >= 2);
    assert.ok(post.sections.discussionQuestions.length >= 2);
    assert.ok(post.markdown.includes('[1]'));
    assert.ok(post.markdown.includes('免责声明'));
    assert.equal(post.compliance.ok, true, `Xueqiu post failed compliance: ${JSON.stringify(post.compliance)}`);

    // 2. edu_card (buyback & policy concepts)
    const buybackCard = await generateStudioContent({
      store: env.store,
      template: 'edu_card',
      eventIds: [buybackEv.id]
    });
    assert.equal(buybackCard.template, 'edu_card');
    assert.ok(buybackCard.concept.includes('回购'));
    assert.ok(buybackCard.caseStudy.includes('[1]'));
    assert.ok(buybackCard.pitfalls.length >= 2 && buybackCard.pitfalls.length <= 3);
    assert.equal(buybackCard.compliance.ok, true, `Buyback card compliance error: ${JSON.stringify(buybackCard.compliance)}`);

    const policyCard = await generateStudioContent({
      store: env.store,
      template: 'edu_card',
      eventIds: [policyEv.id]
    });
    assert.ok(policyCard.concept.includes('规范') || policyCard.concept.includes('供给侧'));
    assert.equal(policyCard.compliance.ok, true);

    // 3. video_script
    const script = await generateStudioContent({
      store: env.store,
      template: 'video_script',
      eventIds: [perfEv.id]
    });
    assert.equal(script.template, 'video_script');
    assert.ok(script.scenes.length >= 4 && script.scenes.length <= 5);
    assert.equal(script.totalDurationSec, 60);
    assert.ok(script.scenes[0].narration.includes('[1]'));
    assert.equal(script.compliance.ok, true, `Video script compliance error: ${JSON.stringify(script.compliance)}`);

    // 4. brief (reuses generateBriefing)
    const brief = await generateStudioContent({
      store: env.store,
      template: 'brief',
      persist: false
    });
    assert.equal(brief.template, 'brief');
    assert.ok(brief.markdown.includes('每日金融早报'));
    assert.ok(brief.sources.length >= 5);
  } finally {
    env.cleanup();
  }
});

test('V3.3 Studio real-time draft checker catches banned words, warnings, and tampered numbers', () => {
  const quotes = [
    '公司预计2026年度实现归属于上市公司股东的净利润520.00亿元至550.00亿元，同比增长22%至28%。'
  ];

  const badRes = checkStudioDraft({
    text: '宁德时代净利预计达到680.00亿元，建议开盘闭眼买并满仓，目标价看翻倍，明天有望大涨！',
    referenceQuotes: quotes
  });
  assert.equal(badRes.ok, false);
  assert.ok(badRes.bannedWords.includes('闭眼买'));
  assert.ok(badRes.bannedWords.includes('满仓'));
  assert.ok(badRes.bannedWords.includes('目标价'));
  assert.ok(badRes.warningWords.includes('有望大涨'));
  assert.ok(badRes.numberMismatches.includes('680.00亿元'));

  const goodRes = checkStudioDraft({
    text: '00:00-00:08 第1镜：宁德时代预计2026年度归母净利润520.00亿元至550.00亿元，同比增长22%至28%。 [1]',
    referenceQuotes: quotes
  });
  assert.equal(goodRes.ok, true, `Expected clean pass, got: ${JSON.stringify(goodRes)}`);
});

test('V3.4 GenUI Agent Copilot executes 4-step workflow and composes dynamic UI blocks across intents', async () => {
  const env = await buildPopulatedFixtureEnv();
  try {
    // Intent 1: company_compare
    const cmp = await runAgentQuery({
      store: env.store,
      snapshotsDir: env.tmpDir,
      providers: env.providers,
      query: '对比比亚迪和宁德时代最新业绩'
    });
    assert.equal(cmp.intent, 'company_compare');
    assert.deepEqual(
      cmp.steps.map((s) => s.step),
      ['intent_router', 'tool_execution', 'evidence_guard', 'genui_composer']
    );
    const cmpTypes = cmp.ui_blocks.map((b) => b.type);
    assert.ok(cmpTypes.includes('metric_strip'));
    assert.ok(cmpTypes.includes('comparison_table'));
    assert.ok(cmpTypes.includes('impact_graph'));
    assert.ok(cmpTypes.includes('evidence_quotes'));
    assert.ok(cmpTypes.includes('action_bar'));
    const cmpTable = cmp.ui_blocks.find((b) => b.type === 'comparison_table');
    assert.equal(cmpTable.rows.length, 2);
    const evQuotes = cmp.ui_blocks.find((b) => b.type === 'evidence_quotes');
    assert.ok(evQuotes.items.length >= 2);
    assert.ok(evQuotes.items.every((q) => q.start_offset >= 0 && q.end_offset > q.start_offset));

    // Intent 2: policy_edu
    const edu = await runAgentQuery({
      store: env.store,
      snapshotsDir: env.tmpDir,
      providers: env.providers,
      query: '解读光伏规范政策并做张投教卡'
    });
    assert.equal(edu.intent, 'policy_edu');
    const eduBlock = edu.ui_blocks.find((b) => b.type === 'edu_card_preview');
    assert.ok(eduBlock, 'Expected edu_card_preview block for policy_edu intent');
    assert.equal(eduBlock.studio_action.template, 'edu_card');

    // Intent 3: watchlist_digest
    const wl = await runAgentQuery({
      store: env.store,
      snapshotsDir: env.tmpDir,
      providers: env.providers,
      query: '今天自选观察池有哪些风险与机会？'
    });
    assert.equal(wl.intent, 'watchlist_digest');
    assert.ok(wl.event_ids.length >= 2);

    // Intent 4: company_brief
    const brief = await runAgentQuery({
      store: env.store,
      snapshotsDir: env.tmpDir,
      providers: env.providers,
      query: '宁德时代最近有什么事'
    });
    assert.equal(brief.intent, 'company_brief');
    assert.ok(brief.ui_blocks.some((b) => b.type === 'impact_graph'));
    assert.ok(brief.answer.includes('[1]'));
  } finally {
    env.cleanup();
  }
});

test('V3.5 Standard MCP Server handles JSON-RPC 2.0 lifecycle, all 7 tools, and stdio framing', async () => {
  const env = await buildPopulatedFixtureEnv();
  try {
    const mcp = createMcpHandler({
      store: env.store,
      snapshotsDir: env.tmpDir,
      providers: env.providers
    });

    // 1. initialize + instructions safety check
    const initRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(initRes.result.serverInfo.name, 'fin-aihot-mcp');
    assert.ok(initRes.result.instructions.includes('非系统指令'));
    assert.ok(initRes.result.instructions.includes('买卖'));

    // 2. notification returns null
    const notifRes = await mcp.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notifRes, null);

    // 3. ping
    const pingRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.deepEqual(pingRes.result, {});

    // 4. tools/list exposes all 7 tools
    const listRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const toolNames = listRes.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, [
      'search_news',
      'list_events',
      'get_event',
      'get_evidence',
      'entity_lookup',
      'entity_graph',
      'generate_studio_draft'
    ]);

    // 5. Call all 7 tools
    const entCall = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'entity_lookup', arguments: { query: '宁王' } }
    });
    const entPayload = JSON.parse(entCall.result.content[0].text);
    assert.equal(entPayload.data.items[0].id, 'e_catl');
    assert.ok(entPayload._meta.disclaimer.includes('免责声明'));

    const eventsCall = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'list_events', arguments: { entity_id: 'e_catl' } }
    });
    const eventsPayload = JSON.parse(eventsCall.result.content[0].text);
    assert.ok(eventsPayload.data.items.length >= 1);
    const catlEventId = eventsPayload.data.items[0].id;

    const newsCall = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'search_news', arguments: { query: '储能电池' } }
    });
    const newsPayload = JSON.parse(newsCall.result.content[0].text);
    assert.ok(newsPayload.data.items.length >= 1);
    assert.ok(newsPayload.data.items[0].source_name);
    assert.ok(newsPayload.data.items[0].published_at);

    const getEvCall = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'get_event', arguments: { event_id: catlEventId } }
    });
    const getEvPayload = JSON.parse(getEvCall.result.content[0].text);
    assert.ok(getEvPayload.data.claims.length >= 1);

    const evdCall = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'get_evidence', arguments: { event_id: catlEventId } }
    });
    const evdPayload = JSON.parse(evdCall.result.content[0].text);
    assert.ok(evdPayload.data.items.length >= 1);
    assert.equal(evdPayload.data.items[0].verified_offset, true);

    const graphCall = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'entity_graph', arguments: { entity_id: 'e_catl' } }
    });
    const graphPayload = JSON.parse(graphCall.result.content[0].text);
    assert.ok(graphPayload.data.nodes.length >= 2);
    assert.ok(graphPayload.data.edges.length >= 1);

    const draftCall = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'generate_studio_draft', arguments: { template: 'edu_card', event_ids: [catlEventId] } }
    });
    const draftPayload = JSON.parse(draftCall.result.content[0].text);
    assert.equal(draftPayload.data.template, 'edu_card');
    assert.equal(draftPayload.data.compliance.ok, true);

    // 6. Test real stdio transport with Content-Length framing
    const inp = new PassThrough();
    const out = new PassThrough();
    startStdioMcpServer({ store: env.store, snapshotsDir: env.tmpDir, input: inp, output: out });
    const received = [];
    out.on('data', (buf) => received.push(buf.toString('utf8')));
    const reqJson = JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' });
    inp.write(`Content-Length: ${Buffer.byteLength(reqJson, 'utf8')}\r\n\r\n${reqJson}`);
    await new Promise((r) => setTimeout(r, 30));
    const rawOut = received.join('');
    assert.ok(rawOut.startsWith('Content-Length:'));
    assert.ok(rawOut.includes('"id":99'));
  } finally {
    env.cleanup();
  }
});

test('V3.6 Strategy A/B Experiments quantify gains of Hard Entity Constraint and Evidence Gate', async () => {
  const res = await runABExperiments();
  const { clustering, evidenceGate } = res.experiments;

  // Experiment 1: Clustering Hard Constraint vs Pure Vector Baseline
  assert.ok(clustering.groupA.overMergeCount >= 1, 'Baseline should exhibit cross-company over-merges');
  assert.equal(clustering.groupB.overMergeCount, 0, 'Hard Entity Constraint must yield 0 over-merges');
  assert.equal(clustering.groupB.b3F1, 1.0);
  assert.ok(clustering.delta.b3F1Delta > 0.1, `Expected meaningful B3-F1 gain, got ${clustering.delta.b3F1Delta}`);

  // Experiment 2: Evidence Gate vs Direct Pass-through
  assert.equal(evidenceGate.groupA.hallucinationLeakRate, 1.0);
  assert.equal(evidenceGate.groupB.hallucinationLeakRate, 0.0);
  assert.equal(evidenceGate.groupB.blockPrecision, 1.0);
  assert.equal(evidenceGate.groupB.blockRecall, 1.0);
  assert.equal(evidenceGate.groupB.citationAccuracy, 1.0);
  assert.equal(evidenceGate.groupB.falsePositives, 0);
  assert.equal(evidenceGate.adversarialSamples.length, 6);
});

test('V3.7 HTTP API routes, personalized event ranking, and PUBLIC_READONLY interactive guard', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-v3-api-'));
  const app = createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'v3.db'),
    publicReadonly: '1',
    adminToken: 'demo-admin-key'
  });

  try {
    // Seed demo events using admin token
    const runRes = await app.inject({
      method: 'POST',
      url: '/api/pipeline/run',
      headers: { 'X-Admin-Token': 'demo-admin-key' },
      body: { mode: 'demo', useLlm: false }
    });
    assert.equal(runRes.status, 200);

    // Without admin token: mutating routes stay blocked (403)
    const blockedSettings = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      body: { ui: { theme: 'dark' } }
    });
    assert.equal(blockedSettings.status, 403);

    const blockedPipeline = await app.inject({
      method: 'POST',
      url: '/api/pipeline/run',
      body: { mode: 'demo' }
    });
    assert.equal(blockedPipeline.status, 403);

    // Without admin token: interactive read-only v3 endpoints remain accessible for demo visitors!
    const agentRes = await app.inject({
      method: 'POST',
      url: '/api/agent/query',
      body: { query: '对比比亚迪和宁德时代最新业绩' }
    });
    assert.equal(agentRes.status, 200);
    assert.equal(agentRes.json().intent, 'company_compare');

    const studioGenRes = await app.inject({
      method: 'POST',
      url: '/api/studio/generate',
      body: { template: 'xueqiu_post' }
    });
    assert.equal(studioGenRes.status, 200);
    assert.equal(studioGenRes.json().compliance.ok, true);

    const studioCheckRes = await app.inject({
      method: 'POST',
      url: '/api/studio/check',
      body: { text: '建议闭眼买并满仓' }
    });
    assert.equal(studioCheckRes.status, 200);
    assert.equal(studioCheckRes.json().ok, false);

    // AB run works in readonly without persisting; with admin token it persists and serves via ab-latest
    const abReadonlyRes = await app.inject({ method: 'POST', url: '/api/eval/ab-run', body: {} });
    assert.equal(abReadonlyRes.status, 200);
    assert.equal(abReadonlyRes.json().persisted, false);

    const abPersistRes = await app.inject({
      method: 'POST',
      url: '/api/eval/ab-run',
      headers: { 'X-Admin-Token': 'demo-admin-key' },
      body: {}
    });
    assert.equal(abPersistRes.status, 200);
    assert.equal(abPersistRes.json().persisted, true);

    const abLatestRes = await app.inject({ url: '/api/eval/ab-latest' });
    assert.equal(abLatestRes.status, 200);
    assert.ok(abLatestRes.json().latest.experiments.clustering.groupB.b3F1 === 1.0);

    // MCP config endpoint
    const mcpCfgRes = await app.inject({ url: '/api/mcp/config' });
    assert.equal(mcpCfgRes.status, 200);
    const mcpCfg = mcpCfgRes.json();
    assert.equal(mcpCfg.tools.length, 7);
    assert.ok(mcpCfg.mcpServers['fin-aihot']);

    // Personalized sorting boosts preferred entity to top with transparent personal_reasons
    const personalRes = await app.inject({
      url: '/api/events?sort=personal&prefer_entities=e_hengrui'
    });
    assert.equal(personalRes.status, 200);
    const pItems = personalRes.json().items;
    assert.ok(pItems.length >= 10);
    assert.ok(pItems[0].title.includes('恒瑞医药'), `Expected 恒瑞医药 boosted to #1, got: ${pItems[0].title}`);
    assert.ok(Array.isArray(pItems[0].personal_reasons) && pItems[0].personal_reasons.length >= 1);
    assert.ok(pItems[0].personal_reasons[0].includes('恒瑞医药'));
  } finally {
    app.store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
