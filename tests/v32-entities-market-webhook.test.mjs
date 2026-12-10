import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../app/store.mjs';
import { seedDatabase } from '../app/seed.mjs';
import { createProviders } from '../app/providers.mjs';
import { ingestRawItems, readSnapshot } from '../app/pipeline/collect.mjs';
import { runDedupStage } from '../app/pipeline/dedup.mjs';
import { runScreenStage } from '../app/pipeline/screen.mjs';
import { runEntitiesStage } from '../app/pipeline/entities.mjs';
import { runClusterStage } from '../app/pipeline/cluster.mjs';
import { runFullPipeline, reclusterAllDocuments } from '../app/pipeline/runner.mjs';
import { syncAShareMaster } from '../app/market/sync-a-shares.mjs';
import { fetchMarketQuotes, DEFAULT_INDICES, QUOTES_DISCLAIMER } from '../app/market/quotes.mjs';
import { buildWebhookPayload, pushBriefingToWebhook, maskWebhookUrl } from '../app/content/webhook.mjs';
import { createAppServer } from '../app/server.mjs';

const LEGACY_27_IDS = [
  'e_catl', 'e_byd', 'e_moutai', 'e_smic', 'e_cambricon', 'e_luxshare', 'e_longi', 'e_hengrui', 'e_citic',
  'e_tencent', 'e_alibaba', 'e_xiaomi', 'e_nvda', 'e_tsla', 'e_aapl', 'e_msft',
  'sec_ai_chip', 'sec_semi', 'sec_ev', 'sec_battery', 'sec_pv', 'sec_biotech',
  'org_pboc', 'org_csrc', 'org_ndrc', 'org_miit', 'org_fed'
];

test('V3.2.1 Seed dictionary contains 150+ cross-market entities, preserves all 27 legacy IDs, and syncAShareMaster is idempotent', async () => {
  const store = openStore(':memory:');
  try {
    const seeded = seedDatabase(store);
    assert.ok(seeded.entitiesCount >= 150, `Expected >= 150 seeded entities, got ${seeded.entitiesCount}`);

    const allEntities = store.db.prepare('SELECT id, kind, market, name, code FROM entities').all();
    const idSet = new Set(allEntities.map((e) => e.id));
    for (const legacyId of LEGACY_27_IDS) {
      assert.ok(idSet.has(legacyId), `Missing legacy entity ID: ${legacyId}`);
    }

    const cnCompanies = allEntities.filter((e) => e.kind === 'company' && e.market === 'CN');
    const hkCompanies = allEntities.filter((e) => e.kind === 'company' && e.market === 'HK');
    const usCompanies = allEntities.filter((e) => e.kind === 'company' && e.market === 'US');
    const sectors = allEntities.filter((e) => e.kind === 'sector');
    const policyOrgs = allEntities.filter((e) => e.kind === 'policy_org');
    const indices = allEntities.filter((e) => e.kind === 'index');

    assert.ok(cnCompanies.length >= 70, `Expected >= 70 CN companies, got ${cnCompanies.length}`);
    assert.ok(hkCompanies.length >= 20, `Expected >= 20 HK companies, got ${hkCompanies.length}`);
    assert.ok(usCompanies.length >= 20, `Expected >= 20 US companies, got ${usCompanies.length}`);
    assert.ok(sectors.length >= 20, `Expected >= 20 sectors, got ${sectors.length}`);
    assert.ok(policyOrgs.length >= 11, `Expected >= 11 policy_orgs, got ${policyOrgs.length}`);
    assert.equal(indices.length, 6);

    const relCount = store.db.prepare('SELECT COUNT(*) AS c FROM entity_relations WHERE confirmed = 1').get().c;
    assert.ok(relCount >= 35, `Expected >= 35 supply-chain relations, got ${relCount}`);

    // Mock CNINFO sync: includes existing seed (300750 CATL) + 2 brand-new A-shares
    const mockCninfoFetch = async (url) => {
      if (url.includes('szse_stock.json')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              stockList: [
                { code: '300750', zwjc: '宁德时代', category: 'A股' },
                { code: '301236', zwjc: '软通动力', category: 'A股' }
              ]
            };
          }
        };
      }
      if (url.includes('sse_stock.json')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              stockList: [
                { code: '688432', zwjc: '有研硅', category: 'A股' },
                { code: '600519', zwjc: '贵州茅台', category: 'A股' }
              ]
            };
          }
        };
      }
      return { ok: false, status: 404, async json() { return {}; } };
    };

    const firstSync = await syncAShareMaster({ store, fetchImpl: mockCninfoFetch });
    assert.equal(firstSync.ok, true);
    assert.equal(firstSync.added, 2);
    assert.equal(firstSync.skipped, 2);
    assert.equal(firstSync.source, 'cninfo_szse_sse');

    // Seed entity IDs MUST NOT be duplicated or overwritten
    assert.equal(store.db.prepare('SELECT id FROM entities WHERE id = ?').get('e_cn_300750'), undefined);
    assert.equal(store.db.prepare('SELECT id FROM entities WHERE code = ?').get('300750.SZ').id, 'e_catl');
    assert.equal(store.db.prepare('SELECT name, code FROM entities WHERE id = ?').get('e_cn_688432').code, '688432.SH');

    // Idempotent second sync adds 0
    const secondSync = await syncAShareMaster({ store, fetchImpl: mockCninfoFetch });
    assert.equal(secondSync.ok, true);
    assert.equal(secondSync.added, 0);
    assert.equal(secondSync.skipped, 4);

    // Offline failure degrades gracefully with readable error instead of throwing
    const offlineSync = await syncAShareMaster({
      store,
      fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
    });
    assert.equal(offlineSync.ok, false);
    assert.equal(offlineSync.added, 0);
    assert.ok(offlineSync.error.includes('失败'));
  } finally {
    store.close();
  }
});

test('V3.2.2 Dynamic issuer discovery & sponsor broker demotion prevent cross-company false merges (0 over-merges)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-v32-sponsor-'));
  const store = openStore(':memory:');

  try {
    seedDatabase(store);
    const providers = createProviders({ store, defaultLlm: {} });
    const baseTime = Date.now() - 3600 * 1000;

    const docs = [
      {
        source_id: 'cninfo_announce',
        external_id: 'cninfo_yyg_sponsor_01',
        url: 'http://www.cninfo.com.cn/new/disclosure/detail?announcementId=yyg_sponsor_01',
        title: '有研硅(688432):中信证券股份有限公司关于本次交易信息发布前公司股票价格波动情况的核查意见',
        body: '有研半导体硅材料股份公司（证券代码：688432）公告，中信证券股份有限公司作为独立财务顾问，就本次交易信息发布前20个交易日公司股票价格波动情况出具核查意见。经核查，剔除大盘因素和同行业板块因素影响后，公司股价累计涨跌幅未达到20%标准。',
        published_at: new Date(baseTime - 30 * 60000).toISOString(),
        market: 'CN',
        tier: 1,
        content_level: 'full'
      },
      {
        source_id: 'cninfo_announce',
        external_id: 'cninfo_hhw_sponsor_02',
        url: 'http://www.cninfo.com.cn/new/disclosure/detail?announcementId=hhw_sponsor_02',
        title: '华虹微(688999):中信证券股份有限公司关于本次交易信息发布前公司股票价格波动情况的核查意见',
        body: '华虹微电子股份有限公司（证券代码：688999）公告，中信证券股份有限公司作为独立财务顾问，就本次交易信息发布前20个交易日公司股票价格波动情况出具核查意见。经核查，公司股票价格波动未构成异常波动。',
        published_at: new Date(baseTime - 20 * 60000).toISOString(),
        market: 'CN',
        tier: 1,
        content_level: 'full'
      },
      {
        source_id: 'cninfo_announce',
        external_id: 'cninfo_jcw_sponsor_03',
        url: 'http://www.cninfo.com.cn/new/disclosure/detail?announcementId=jcw_sponsor_03',
        title: '晶晨微(688099):中信证券股份有限公司关于本次交易信息发布前公司股票价格波动情况的核查意见',
        body: '晶晨微半导体股份有限公司（证券代码：688099）公告，中信证券股份有限公司作为本次交易的独立财务顾问，就本次交易信息发布前20个交易日公司股票价格波动情况出具核查意见。经核查，未出现异常交易波动。',
        published_at: new Date(baseTime - 10 * 60000).toISOString(),
        market: 'CN',
        tier: 1,
        content_level: 'full'
      },
      {
        // CITIC Securities' OWN earnings announcement MUST keep e_citic as subject!
        source_id: 'cninfo_announce',
        external_id: 'cninfo_citic_self_04',
        url: 'http://www.cninfo.com.cn/new/disclosure/detail?announcementId=citic_self_04',
        title: '中信证券(600030):2026年度业绩快报，归母净利润同比预增18%',
        body: '中信证券股份有限公司（证券代码：600030）发布2026年度业绩快报，报告期内实现归母净利润260.00亿元，同比增长18%。',
        published_at: new Date(baseTime - 5 * 60000).toISOString(),
        market: 'CN',
        tier: 1,
        content_level: 'full'
      },
      {
        // Follow-up flash referencing newly discovered 有研硅 WITHOUT header prefix in same runEntitiesStage batch
        source_id: 'sina_global_flash',
        external_id: 'sina_yyg_followup_05',
        url: 'https://finance.sina.com.cn/7x24/yyg_followup_05.html',
        title: '有研硅披露本次交易前股价波动核查意见，中信证券出具核查结论',
        body: '有研硅晚间披露公告称，独立财务顾问中信证券就本次交易信息发布前20个交易日股票价格波动情况出具核查意见，未达20%异动标准。',
        published_at: new Date(baseTime - 2 * 60000).toISOString(),
        market: 'CN',
        tier: 3,
        content_level: 'excerpt'
      }
    ];

    ingestRawItems({ store, snapshotsDir: tmpDir, items: docs });
    runDedupStage(store);
    await runScreenStage({ store, snapshotsDir: tmpDir, providers, useLlm: false });
    const entRes = runEntitiesStage({ store, snapshotsDir: tmpDir });

    // All 3 unlisted companies dynamically discovered and persisted
    assert.equal(entRes.dynamicEntitiesAdded, 3);
    assert.equal(store.db.prepare('SELECT name, code FROM entities WHERE id = ?').get('e_cn_688432').name, '有研硅');
    assert.equal(store.db.prepare('SELECT name, code FROM entities WHERE id = ?').get('e_cn_688999').name, '华虹微');
    assert.equal(store.db.prepare('SELECT name, code FROM entities WHERE id = ?').get('e_cn_688099').name, '晶晨微');

    const getMentionsByExt = (extId) =>
      store.db.prepare(`
        SELECT m.entity_id, m.role, m.confidence, m.method
        FROM mentions m
        JOIN documents d ON d.id = m.doc_id
        WHERE d.external_id = ?
      `).all(extId);

    for (const [extId, expectedEntityId] of [
      ['cninfo_yyg_sponsor_01', 'e_cn_688432'],
      ['cninfo_hhw_sponsor_02', 'e_cn_688999'],
      ['cninfo_jcw_sponsor_03', 'e_cn_688099']
    ]) {
      const ms = getMentionsByExt(extId);
      const issuerM = ms.find((m) => m.entity_id === expectedEntityId);
      const citicM = ms.find((m) => m.entity_id === 'e_citic');
      assert.ok(issuerM, `Expected issuer mention ${expectedEntityId} on ${extId}`);
      assert.equal(issuerM.role, 'subject');
      assert.equal(issuerM.confidence, 1.0);
      assert.equal(issuerM.method, 'header_rule');
      assert.ok(citicM, `Expected CITIC mention on ${extId}`);
      assert.equal(citicM.role, 'mentioned', `CITIC sponsor MUST be demoted to mentioned on ${extId}, got ${citicM.role}`);
    }

    // CITIC's own announcement stays subject
    const selfMentions = getMentionsByExt('cninfo_citic_self_04');
    assert.equal(selfMentions.find((m) => m.entity_id === 'e_citic')?.role, 'subject');

    // Follow-up flash in same batch reused dynamically discovered 有研硅!
    const followMentions = getMentionsByExt('sina_yyg_followup_05');
    assert.equal(followMentions.find((m) => m.entity_id === 'e_cn_688432')?.role, 'subject');

    // Run clustering and verify 3 sponsor announcements NEVER merge into each other!
    await runClusterStage({ store, snapshotsDir: tmpDir, providers });

    const getEventIdByExt = (extId) =>
      store.db.prepare(`
        SELECT ed.event_id FROM event_documents ed
        JOIN documents d ON d.id = ed.doc_id
        WHERE d.external_id = ?
      `).get(extId)?.event_id;

    const evYyg = getEventIdByExt('cninfo_yyg_sponsor_01');
    const evHhw = getEventIdByExt('cninfo_hhw_sponsor_02');
    const evJcw = getEventIdByExt('cninfo_jcw_sponsor_03');
    const evCitic = getEventIdByExt('cninfo_citic_self_04');

    const distinctSponsorEvents = new Set([evYyg, evHhw, evJcw]);
    assert.equal(distinctSponsorEvents.size, 3, '3 different companies with identical CITIC sponsor headline MUST form 3 separate events (0 over-merges)');
    assert.ok(!distinctSponsorEvents.has(evCitic), 'CITIC own announcement must remain separate from sponsored clients');
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V3.2.3 reclusterAllDocuments losslessly repairs polluted historical events while preserving all documents and snapshots', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-v32-recluster-'));
  const store = openStore(':memory:');

  try {
    seedDatabase(store);
    const providers = createProviders({ store, defaultLlm: {} });
    await runFullPipeline({
      store,
      snapshotsDir: tmpDir,
      providers,
      mode: 'demo',
      useLlm: false
    });

    const docsBefore = store.db.prepare('SELECT id, text_path, is_canonical FROM documents ORDER BY id ASC').all();
    const snapCountBefore = docsBefore.filter((d) => readSnapshot(tmpDir, d.text_path).length > 0).length;
    assert.equal(docsBefore.length, 20);
    assert.equal(snapCountBefore, 20);

    // Deliberately simulate a bad legacy state by collapsing all events into a single bogus event
    const firstEv = store.db.prepare('SELECT id FROM events LIMIT 1').get().id;
    store.db.exec('DELETE FROM event_documents;');
    store.db.prepare('DELETE FROM events WHERE id != ?').run(firstEv);
    for (const d of docsBefore.filter((x) => x.is_canonical === 1)) {
      store.db.prepare(`
        INSERT OR IGNORE INTO event_documents (event_id, doc_id, score, added_by, added_at)
        VALUES (?, ?, 0.9, 'auto', ?)
      `).run(firstEv, d.id, new Date().toISOString());
    }
    assert.equal(store.db.prepare('SELECT COUNT(*) AS c FROM events').get().c, 1);

    // Recluster losslessly
    const report = await reclusterAllDocuments({
      store,
      snapshotsDir: tmpDir,
      providers,
      useLlm: false
    });

    assert.equal(report.resetDocs, 19); // 20 total - 1 folded reprint
    const docsAfter = store.db.prepare('SELECT id, text_path FROM documents ORDER BY id ASC').all();
    assert.equal(docsAfter.length, 20, 'No documents may be deleted during recluster');
    for (const d of docsAfter) {
      assert.ok(readSnapshot(tmpDir, d.text_path).length > 0, `Snapshot lost for ${d.id}`);
    }

    const activeEvents = store.db.prepare(`SELECT COUNT(*) AS c FROM events WHERE status IN ('active', 'needs_review')`).get().c;
    assert.equal(activeEvents, 12, 'Reclustering must restore all 12 distinct demo events');

    // Verify every recreated evidence offset still matches snapshot verbatim
    const evRows = store.db.prepare(`
      SELECT ev.quote, ev.start_offset, ev.end_offset, d.text_path
      FROM evidence ev JOIN documents d ON d.id = ev.doc_id
    `).all();
    assert.ok(evRows.length >= 20);
    for (const r of evRows) {
      const snap = readSnapshot(tmpDir, r.text_path);
      assert.equal(snap.slice(r.start_offset, r.end_offset), r.quote);
    }
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V3.2.4 Market quotes service supports live parse, 5-min caching, and graceful offline degradation', async () => {
  const store = openStore(':memory:');
  try {
    seedDatabase(store);

    // 1. Offline mode (no cache, fetch throws) -> structured offline placeholders, never throws
    const offlineRes = await fetchMarketQuotes({
      store,
      codes: ['300750.SZ', '00700.HK', 'NVDA.US'],
      fetchImpl: async () => { throw new Error('ENETUNREACH'); }
    });
    assert.equal(offlineRes.mode, 'offline');
    assert.equal(offlineRes.disclaimer, QUOTES_DISCLAIMER);
    assert.ok(offlineRes.fetchedAt);
    assert.equal(offlineRes.indices.length, DEFAULT_INDICES.length);
    assert.equal(offlineRes.stocks.length, 3);
    assert.equal(offlineRes.stocks[0].code, '300750.SZ');
    assert.equal(offlineRes.stocks[0].name, '宁德时代');
    assert.equal(offlineRes.stocks[0].status, 'offline');
    assert.equal(offlineRes.stocks[0].price, null);

    // 2. Live mock Tencent qt.gtimg.cn response -> parses accurately and caches in memory + SQLite
    let fetchCalls = 0;
    const buildTencentLine = (sym, name, price, prevClose, open, change, pct, high, low) => {
      const arr = new Array(40).fill('0');
      arr[1] = name;
      arr[3] = String(price);
      arr[4] = String(prevClose);
      arr[5] = String(open);
      arr[31] = String(change);
      arr[32] = String(pct);
      arr[33] = String(high);
      arr[34] = String(low);
      return `v_${sym}="${arr.join('~')}";`;
    };
    const mockQuoteFetch = async () => {
      fetchCalls++;
      const payload = [
        buildTencentLine('sh000001', '上证指数', 3380.45, 3350.0, 3355.0, 30.45, 0.91, 3390.0, 3348.0),
        buildTencentLine('sz399001', '深证成指', 10720.12, 10600.0, 10610.0, 120.12, 1.13, 10750.0, 10590.0),
        buildTencentLine('sz399006', '创业板指', 2240.88, 2200.0, 2205.0, 40.88, 1.86, 2255.0, 2198.0),
        buildTencentLine('hkHSI', '恒生指数', 20850.5, 20600.0, 20680.0, 250.5, 1.22, 20920.0, 20580.0),
        buildTencentLine('usIXIC', '纳斯达克', 19650.2, 19500.0, 19520.0, 150.2, 0.77, 19700.0, 19480.0),
        buildTencentLine('usINX', '标普500', 6090.1, 6060.0, 6065.0, 30.1, 0.5, 6100.0, 6055.0),
        buildTencentLine('sz300750', '宁德时代', 268.5, 260.0, 262.0, 8.5, 3.27, 270.0, 261.0)
      ].join('\n');
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return Buffer.from(payload, 'utf8');
        }
      };
    };

    const liveRes = await fetchMarketQuotes({
      store,
      codes: ['300750.SZ'],
      force: true,
      fetchImpl: mockQuoteFetch
    });
    assert.equal(liveRes.mode, 'live');
    assert.equal(fetchCalls, 1);
    assert.equal(liveRes.indices.find((i) => i.code === '000001.SH').price, 3380.45);
    assert.equal(liveRes.stocks[0].price, 268.5);
    assert.equal(liveRes.stocks[0].changePct, 3.27);

    // 3. Subsequent request within 5 min hits cache (zero network calls)
    const cachedRes = await fetchMarketQuotes({
      store,
      codes: ['300750.SZ'],
      fetchImpl: mockQuoteFetch
    });
    assert.equal(cachedRes.mode, 'cache');
    assert.equal(fetchCalls, 1);
    assert.equal(cachedRes.stocks[0].price, 268.5);
  } finally {
    store.close();
  }
});

test('V3.2.5 Webhook payload builder & push support Feishu interactive cards, WeCom markdown, masking, and dryRun', async () => {
  const sampleDraft = {
    id: 'dr_test01',
    title: '金融 AI HOT · 每日金融早报 (2026-12-05)',
    markdown: '# 金融 AI HOT · 每日金融早报\n## 一、今日头版焦点\n- 宁德时代净利预计520亿至550亿元 [1]',
    stats: {
      eventCount: 12,
      sentenceCount: 18,
      verifiedSentences: 18,
      bannedWordCount: 0,
      citationCount: 24,
      cutoffShort: '12-05 08:30',
      compliancePassed: true
    }
  };

  // Masking hides secret token
  const maskedFeishu = maskWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/12345678-abcd-efgh-9999');
  assert.ok(maskedFeishu.includes('1234****9999'));
  assert.ok(!maskedFeishu.includes('abcd-efgh'));
  const maskedWecom = maskWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdef1234567890xyz');
  assert.ok(maskedWecom.includes('abcd****0xyz'));

  // Feishu interactive card payload
  const feishuPayload = buildWebhookPayload({
    provider: 'feishu',
    title: sampleDraft.title,
    markdown: sampleDraft.markdown,
    stats: sampleDraft.stats,
    url: 'https://demo.example.com'
  });
  assert.equal(feishuPayload.msg_type, 'interactive');
  assert.equal(feishuPayload.card.header.template, 'green');
  assert.ok(JSON.stringify(feishuPayload).includes('18/18'));
  assert.ok(JSON.stringify(feishuPayload).includes('免责声明'));

  // WeCom markdown payload
  const wecomPayload = buildWebhookPayload({
    provider: 'wecom',
    title: sampleDraft.title,
    markdown: sampleDraft.markdown,
    stats: sampleDraft.stats
  });
  assert.equal(wecomPayload.msgtype, 'markdown');
  assert.ok(wecomPayload.markdown.content.includes('18/18'));
  assert.ok(wecomPayload.markdown.content.includes('免责声明'));

  // Dry-run returns payload without invoking fetch
  let sentCount = 0;
  const dryRes = await pushBriefingToWebhook({
    draft: sampleDraft,
    provider: 'feishu',
    webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-token-123456',
    dryRun: true,
    fetchImpl: async () => { sentCount++; return { ok: true, status: 200, async text() { return '{}'; } }; }
  });
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.dryRun, true);
  assert.equal(sentCount, 0);
  assert.equal(dryRes.payload.msg_type, 'interactive');

  // Mock real send
  let capturedBody = null;
  const liveRes = await pushBriefingToWebhook({
    draft: sampleDraft,
    provider: 'wecom',
    webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret-key-987654',
    dryRun: false,
    fetchImpl: async (url, init) => {
      sentCount++;
      capturedBody = JSON.parse(init.body);
      return { ok: true, status: 200, async text() { return JSON.stringify({ errcode: 0, errmsg: 'ok' }); } };
    }
  });
  assert.equal(liveRes.ok, true);
  assert.equal(liveRes.dryRun, false);
  assert.equal(sentCount, 1);
  assert.equal(capturedBody.msgtype, 'markdown');
});

test('V3.2.6 HTTP API routes: quotes, entity profile, custom entity/relations, recluster, webhook settings/push & PUBLIC_READONLY guard', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-v32-api-'));
  let mockWebhookSent = 0;
  const mockFetch = async (url, init) => {
    if (String(url).includes('feishu.cn')) {
      mockWebhookSent++;
      return { ok: true, status: 200, async text() { return JSON.stringify({ StatusCode: 0, StatusMessage: 'success' }); } };
    }
    throw new Error('OFFLINE_SANDBOX');
  };

  const app = createAppServer({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'v32.db'),
    publicReadonly: '1',
    adminToken: 'v32-admin-secret',
    fetchImpl: mockFetch
  });

  try {
    // Seed demo events + briefing as admin
    const runRes = await app.inject({
      method: 'POST',
      url: '/api/pipeline/run',
      headers: { 'X-Admin-Token': 'v32-admin-secret' },
      body: { mode: 'demo', useLlm: false }
    });
    assert.equal(runRes.status, 200);

    // 1. GET /api/market/quotes is publicly readable and degrades gracefully offline
    const quotesRes = await app.inject({ url: '/api/market/quotes?codes=300750.SZ,NVDA.US' });
    assert.equal(quotesRes.status, 200);
    const quotesData = quotesRes.json();
    assert.equal(quotesData.mode, 'offline');
    assert.equal(quotesData.disclaimer, QUOTES_DISCLAIMER);
    assert.equal(quotesData.indices.length, 6);
    assert.equal(quotesData.stocks.length, 2);

    // 2. GET /api/entities/:id/profile returns full research dossier (entity + aliases + 1-hop graph + events + quote)
    const profileRes = await app.inject({ url: '/api/entities/e_catl/profile' });
    assert.equal(profileRes.status, 200);
    const profile = profileRes.json();
    assert.equal(profile.entity.id, 'e_catl');
    assert.ok(profile.aliases.length >= 4);
    assert.ok(profile.graph.nodes.length >= 4);
    assert.ok(profile.graph.edges.length >= 3);
    assert.ok(profile.events.length >= 1);
    assert.equal(profile.quote.code, '300750.SZ');
    assert.equal(profile.quoteMeta.disclaimer, QUOTES_DISCLAIMER);

    // 3. Mutating v3.2 routes are blocked in PUBLIC_READONLY without admin token
    for (const reqSpec of [
      { method: 'POST', url: '/api/entities', body: { name: '测试新公司', code: '688777.SH' } },
      { method: 'POST', url: '/api/entities/e_catl/relations', body: { target_id: 'e_smic', rel_type: 'upstream' } },
      { method: 'POST', url: '/api/entities/sync-a-shares', body: {} },
      { method: 'POST', url: '/api/pipeline/recluster', body: {} }
    ]) {
      const blocked = await app.inject(reqSpec);
      assert.equal(blocked.status, 403, `Expected 403 on ${reqSpec.url}`);
      assert.equal(blocked.json().error.code, 'PUBLIC_READONLY');
    }

    // 4. Create custom entity + custom relation with admin token
    const createEntRes = await app.inject({
      method: 'POST',
      url: '/api/entities',
      headers: { 'X-Admin-Token': 'v32-admin-secret' },
      body: {
        name: '智谱清言科技',
        kind: 'company',
        market: 'CN',
        code: '688777',
        industry: '云计算与大模型',
        aliases: ['智谱AI', 'GLM']
      }
    });
    assert.equal(createEntRes.status, 200);
    const createdEntity = createEntRes.json().entity;
    assert.equal(createdEntity.id, 'e_cn_688777');
    assert.equal(createdEntity.code, '688777.SH');

    const createRelRes = await app.inject({
      method: 'POST',
      url: `/api/entities/${createdEntity.id}/relations`,
      headers: { 'X-Admin-Token': 'v32-admin-secret' },
      body: {
        target_id: 'e_nvda',
        rel_type: 'downstream',
        note: '大模型训练算力采购合作'
      }
    });
    assert.equal(createRelRes.status, 200);
    assert.equal(createRelRes.json().relation.confirmed, 1);

    const customProfile = (await app.inject({ url: `/api/entities/${createdEntity.id}/profile?with_quote=0` })).json();
    assert.equal(customProfile.graph.edges.length, 1);
    assert.equal(customProfile.graph.edges[0].target, 'e_nvda');

    // 5. Recluster API as admin
    const reclusterRes = await app.inject({
      method: 'POST',
      url: '/api/pipeline/recluster',
      headers: { 'X-Admin-Token': 'v32-admin-secret' },
      body: { useLlm: false }
    });
    assert.equal(reclusterRes.status, 200);
    assert.equal(reclusterRes.json().ok, true);
    assert.equal(reclusterRes.json().report.resetDocs, 19);

    // 6. Webhook settings save + masked GET + briefing push (dryRun allowed in readonly; real push requires admin)
    const saveWhRes = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { 'X-Admin-Token': 'v32-admin-secret' },
      body: {
        webhook: {
          provider: 'feishu',
          url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc12345-secret-xyz98765',
          enabled: true
        }
      }
    });
    assert.equal(saveWhRes.status, 200);

    const settingsData = (await app.inject({ url: '/api/settings' })).json();
    assert.equal(settingsData.webhook.provider, 'feishu');
    assert.equal(settingsData.webhook.enabled, true);
    assert.equal(settingsData.webhook.hasUrl, true);
    assert.ok(settingsData.webhook.urlMasked.includes('abc1****8765'));
    assert.ok(!settingsData.webhook.urlMasked.includes('secret'));

    const briefs = (await app.inject({ url: '/api/briefings' })).json().items;
    assert.ok(briefs.length >= 1);
    const briefId = briefs[0].id;

    // dryRun allowed without admin token even in PUBLIC_READONLY
    const dryPushRes = await app.inject({
      method: 'POST',
      url: `/api/briefings/${briefId}/push`,
      body: { dryRun: true }
    });
    assert.equal(dryPushRes.status, 200);
    assert.equal(dryPushRes.json().dryRun, true);
    assert.equal(dryPushRes.json().payload.msg_type, 'interactive');

    // real push without admin token is blocked (403)
    const blockedPushRes = await app.inject({
      method: 'POST',
      url: `/api/briefings/${briefId}/push`,
      body: { dryRun: false }
    });
    assert.equal(blockedPushRes.status, 403);
    assert.equal(blockedPushRes.json().error.code, 'PUBLIC_READONLY');

    // real push with admin token succeeds via saved webhook URL
    const realPushRes = await app.inject({
      method: 'POST',
      url: `/api/briefings/${briefId}/push`,
      headers: { 'X-Admin-Token': 'v32-admin-secret' },
      body: { dryRun: false }
    });
    assert.equal(realPushRes.status, 200);
    assert.equal(realPushRes.json().ok, true);
    assert.equal(mockWebhookSent, 1);
  } finally {
    app.store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
