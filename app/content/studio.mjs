import { nowIso } from '../store.mjs';
import {
  checkSentenceCompliance,
  truncateComplianceQuote,
  COMPLIANCE_DISCLAIMER,
  COMPLIANCE_AI_BADGE
} from './compliance.mjs';
import { generateBriefing } from './briefing.mjs';
import { extractFinancialNumbers, verifyClaimNumbers } from '../pipeline/evidence.mjs';

const DIRECTION_CN = {
  positive: '偏正面（利好）',
  negative: '偏负面（利空）',
  neutral: '中性观察',
  uncertain: '影响分化/待观察'
};

const DIRECTION_SHORT = {
  positive: '▲ 利好',
  negative: '▼ 利空',
  neutral: '● 中性',
  uncertain: '? 待观察'
};

const HORIZON_CN = {
  intraday: '盘中',
  short: '短期',
  mid: '中期'
};

function formatBjDate(iso) {
  const d = new Date(iso || Date.now());
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const day = String(bj.getUTCDate()).padStart(2, '0');
  const hh = String(bj.getUTCHours()).padStart(2, '0');
  const mm = String(bj.getUTCMinutes()).padStart(2, '0');
  return { date: `${y}-${m}-${day}`, short: `${m}-${day} ${hh}:${mm}`, time: `${hh}:${mm}` };
}

function tierLabel(tier) {
  if (tier === 1) return '官方披露 (Tier 1)';
  if (tier === 2) return '权威媒体 (Tier 2)';
  if (tier === 3) return '财经快讯 (Tier 3)';
  return '社区信息 (Tier 4)';
}

/**
 * Load verified events, claims, verbatim evidence, and impact chains for studio generation.
 */
function loadStudioContext(store, { eventIds = null, cutoffAt = nowIso(), limit = 5 } = {}) {
  const { db } = store;
  let events;
  if (Array.isArray(eventIds) && eventIds.length > 0) {
    const placeholders = eventIds.map(() => '?').join(',');
    events = db.prepare(`
      SELECT * FROM events
      WHERE id IN (${placeholders}) AND status IN ('active', 'needs_review')
      ORDER BY hot_score DESC, last_update_at DESC
    `).all(...eventIds);
  } else {
    events = db.prepare(`
      SELECT * FROM events
      WHERE status IN ('active', 'needs_review') AND first_seen_at <= ?
      ORDER BY hot_score DESC, last_update_at DESC
      LIMIT ?
    `).all(cutoffAt, limit);
  }

  const getClaims = db.prepare(`
    SELECT id, kind, text, status
    FROM claims
    WHERE event_id = ? AND status IN ('verified', 'partial')
    ORDER BY id ASC
  `);
  const getEvidences = db.prepare(`
    SELECT ev.id, ev.doc_id, ev.quote, ev.start_offset, ev.end_offset, ev.match_type,
           d.published_at, d.url, d.tier, s.name AS source_name
    FROM evidence ev
    JOIN documents d ON d.id = ev.doc_id
    JOIN sources s ON s.id = d.source_id
    WHERE ev.claim_id = ? AND d.published_at <= ?
    ORDER BY d.tier ASC, d.published_at ASC
  `);
  const getImpacts = db.prepare(`
    SELECT i.entity_id, i.direction, i.horizon, i.channel, i.hop, i.confidence,
           e.name, e.code, e.market, e.kind, e.industry
    FROM impacts i
    JOIN entities e ON e.id = i.entity_id
    WHERE i.event_id = ?
    ORDER BY i.hop ASC, CASE i.confidence WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END
    LIMIT 6
  `);

  const sourcesMap = new Map();
  const sources = [];
  const referenceQuotes = [];

  function registerSource(evRow) {
    const key = `${evRow.doc_id}:${evRow.start_offset}`;
    if (sourcesMap.has(key)) return sourcesMap.get(key).n;
    const n = sources.length + 1;
    const item = {
      n,
      evidence_id: evRow.id,
      doc_id: evRow.doc_id,
      source_name: evRow.source_name,
      tier: evRow.tier,
      published_at: evRow.published_at,
      published_bj: formatBjDate(evRow.published_at).short,
      url: evRow.url,
      quote: truncateComplianceQuote(evRow.quote, 50),
      start_offset: evRow.start_offset,
      end_offset: evRow.end_offset,
      match_type: evRow.match_type
    };
    sourcesMap.set(key, item);
    sources.push(item);
    referenceQuotes.push(evRow.quote);
    return n;
  }

  const enriched = events
    .map((ev) => {
      const claims = getClaims.all(ev.id).map((c) => {
        const evs = getEvidences.all(c.id, cutoffAt);
        const citeNums = evs.map((e) => registerSource(e));
        return { ...c, evidences: evs, citeNums };
      }).filter((c) => c.evidences.length > 0);
      const impacts = getImpacts.all(ev.id);
      const directImpacts = impacts.filter((i) => i.channel === 'direct');
      const primaryDirection = directImpacts[0]?.direction || impacts[0]?.direction || 'neutral';
      return { ...ev, claims, impacts, directImpacts, primaryDirection };
    })
    .filter((ev) => ev.claims.length > 0);

  return { events: enriched, sources, referenceQuotes };
}

function makeShortHeadline(events) {
  if (events.length === 0) return '金融 AI HOT 市场动态观察';
  if (events.length === 1) {
    const raw = events[0].title
      .replace(/^【[^】]{1,14}】/, '')
      .replace(/\([0-9A-Za-z.]+\)|（[0-9A-Za-z.]+）/g, '')
      .replace(/\s+/g, '')
      .trim();
    if (raw.length <= 30) return raw;
    const colonIdx = raw.indexOf('：');
    if (colonIdx > 0 && colonIdx <= 12) {
      return raw.slice(0, 29) + '…';
    }
    return raw.slice(0, 29) + '…';
  }
  const leadNames = events
    .slice(0, 3)
    .map((e) => e.directImpacts[0]?.name || e.title.slice(0, 6))
    .filter((v, i, arr) => v && arr.indexOf(v) === i);
  const joined = leadNames.join('、');
  const candidate = `${joined}等${events.length}条核心财经动态梳理`;
  return candidate.length <= 30 ? candidate : `${joined.slice(0, 14)}等${events.length}条财经动态`;
}

function extractHighlightMetric(ev) {
  const texts = [ev.title, ...ev.claims.map((c) => c.text)];
  const full = texts.join(' ');
  const rangeMatch = full.match(/\d+(?:\.\d+)?\s*(?:亿元|万元|亿美元|亿港元|%|元\/股)?\s*(?:至|[-–—~])\s*\d+(?:\.\d+)?\s*(?:亿元|万元|亿美元|亿港元|%|个百分点|个基点|万辆|万片|元\/股)/);
  if (rangeMatch) return rangeMatch[0].replace(/\s+/g, '');
  const singleMatch = full.match(/\d+(?:\.\d+)?\s*(?:亿元|万元|亿美元|亿港元|%|个百分点|个基点|万辆|万片|元\/股)/);
  if (singleMatch) return singleMatch[0].replace(/\s+/g, '');
  return `${ev.doc_count}篇多源交叉报道`;
}

/**
 * Build restraint-focused Xueqiu community discussion questions based on event types.
 */
function buildDiscussionQuestions(events) {
  const questions = [];
  const types = new Set(events.map((e) => e.event_type));
  const primaryName = events[0]?.directImpacts[0]?.name || '相关龙头公司';

  if (types.has('earnings_preannounce') || types.has('periodic_report')) {
    questions.push(`从业绩预告区间与毛利率驱动因素来看，${primaryName}后续季度的盈利增速与产品结构升级能否保持韧性？`);
  }
  if (types.has('buyback')) {
    questions.push(`对比注销式回购规模与公司自由现金流水平，这类股东回报机制在中长期对每股收益（EPS）的实际增厚效应如何评估？`);
  }
  if (types.has('industry_policy')) {
    questions.push(`当前政策文件仍处于征求意见稿或推进阶段，若门槛正式落地，行业供需格局与头部企业份额变化需要跟踪哪些核心指标？`);
  }
  if (types.has('macro_policy') || types.has('macro_data')) {
    questions.push(`利率路径与流动性投放节奏的变化，将通过哪些渠道影响跨市场无风险利率及成长/价值风格定价？`);
  }
  if (types.has('product')) {
    questions.push(`新品获批或产能利用率回升之后，商业化放量节奏与下游客户补库周期的持续时间应如何验证？`);
  }
  if (types.has('regulatory_action') || types.has('inquiry')) {
    questions.push(`监管从严执法背景下，研究公司财报时应重点核查哪些信披合规指标与关联交易风险信号？`);
  }

  if (questions.length < 2) {
    questions.push(`结合上述经过逐字核验的公开事实，你认为市场当前预期差主要集中在哪个环节？`);
  }
  if (questions.length < 3 && events.length >= 2) {
    const secondName = events[1]?.directImpacts[0]?.name;
    if (secondName && secondName !== primaryName) {
      questions.push(`横向对比 ${primaryName} 与 ${secondName} 的最新催化逻辑，产业链上下游联动会带来哪些二阶观察点？`);
    }
  }
  return questions.slice(0, 3);
}

/**
 * Financial education concept knowledge base matched deterministically from event content.
 */
const EDU_CONCEPT_RULES = [
  {
    match: (ev, txt) => ev.event_type === 'buyback' || /回购.*注销|股份回购|注销/.test(txt),
    concept: '股份回购并注销',
    englishName: 'Share Buyback & Cancellation',
    category: '公司治理 · 股东回报',
    tagline: '真金白银减少总股本，直接增厚每股收益（EPS）',
    definition: '股份回购是指上市公司动用自有资金从二级市场买回本公司股票。若回购股份进一步“全部注销并减少注册资本”，流通总股本将永久缩减，在净利润不变的前提下每股收益（EPS）与净资产收益率（ROE）会同步抬升，常被视为成熟市场中与现金分红并重的高质量股东回报方式。',
    pitfalls: [
      '混淆“回购注销”与“回购用于股权激励”：后者股本并未减少，对每股收益的实质增厚远弱于注销式回购。',
      '只看公告上限金额、忽略实际执行进度与回购价格上限：需持续跟踪后续月度回购进展公告。',
      '忽视现金流与负债约束：稳健回购应建立在充沛自由现金流之上，而非高息举债回购。'
    ]
  },
  {
    match: (ev, txt) => ev.event_type === 'earnings_preannounce' || /业绩预告|预增|扣除非经常性损益/.test(txt),
    concept: '业绩预告与扣非净利润',
    englishName: 'Earnings Pre-announcement & Non-GAAP Profit',
    category: '财报研读 · 盈利质量',
    tagline: '先看归母净利区间，更要拆解扣非增速与毛利驱动',
    definition: '业绩预告是上市公司在正式定期报告披露前，对报告期净利润区间及同比变动幅度作出的预先披露。其中“扣除非经常性损益后的净利润（扣非净利）”剔除了政府补助、资产处置等一次性收益，更能真实反映公司主营业务的持续造血能力。',
    pitfalls: [
      '只看归母净利润同比暴增，未核对是否由一次性资产处置或低基数效应拉动。',
      '忽略业绩预告区间上下限宽度：若区间过宽，正式财报落点仍存在预期差波动。',
      '脱离行业景气度孤立看利润：需同步结合产能利用率、订单结构与毛利率变化交叉验证。'
    ]
  },
  {
    match: (ev, txt) => ev.event_type === 'industry_policy' || /光伏|规范条件|征求意见稿|资本金比例/.test(txt),
    concept: '产业规范政策与供给侧出清',
    englishName: 'Industry Standards & Supply-side Clearing',
    category: '产业政策 · 周期拐点',
    tagline: '提高资本金与能耗门槛，从源头遏制低水平重复扩产',
    definition: '产业规范条件是行业主管部门通过设定最低资本金比例、单位产品电耗与技术转换效率等准入指标，引导行业从“拼规模扩产”转向“拼技术降本”的政策工具。提高新建项目门槛有助于减缓无效产能投放，加速供需再平衡。',
    pitfalls: [
      '把“征求意见稿”直接等同于“正式落地文件”：政策从征求意见到正式实施及产能出清往往存在时间滞后。',
      '误以为行业政策利好所有企业：更高能耗与技术标准反而会抬高尾部落后产能的淘汰压力。',
      '忽略存量产能去化节奏：供给侧拐点仍需跟踪硅料/组件价格、库存周期与开工率等高频数据。'
    ]
  },
  {
    match: (ev, txt) => /美联储|FOMC|联邦基金利率|点阵图/.test(txt),
    concept: 'FOMC 利率决议与点阵图',
    englishName: 'FOMC Rate Decision & Dot Plot',
    category: '全球宏观 · 利率锚',
    tagline: '决议决定当下资金成本，点阵图重塑市场降息预期',
    definition: '联邦公开市场委员会（FOMC）是美联储制定货币政策的核心机构，通过调整联邦基金利率目标区间影响全球美元流动性与无风险利率。每季度随决议公布的“点阵图（Dot Plot）”汇总了各位委员对未来利率路径的预测中值，是全球资产定价的重要风向标。',
    pitfalls: [
      '只关注当次是否加息/降息，忽视政策声明措辞与点阵图中值变化带来的预期修正。',
      '把点阵图预测当作刚性承诺：美联储路径高度依赖后续核心通胀（PCE）与就业数据演变。',
      '单一线性推导股市涨跌：需区分“通胀回落触发的预防式降息”与“经济衰退倒逼的被动降息”。'
    ]
  },
  {
    match: (ev, txt) => /央行|人民银行|逆回购|净投放|流动性/.test(txt),
    concept: '央行逆回购与净投放',
    englishName: 'PBOC Reverse Repo & Net Injection',
    category: '货币政策 · 流动性',
    tagline: '逆回购投放短期资金，净投放量 = 操作量 − 到期量',
    definition: '央行逆回购是指中国人民银行向一级交易商购买有价证券并约定在未来特定日期卖回的操作，本质是向银行体系注入短期流动性（如 7 天期）。衡量当日实际资金松紧不能只看操作总额，而应看扣除到期量后的“净投放 / 净回笼”规模及中标利率变化。',
    pitfalls: [
      '把“逆回购”误解为回笼资金：对央行而言，逆回购是向市场注入短期流动性，正回购才是回笼资金。',
      '忽略当日到期量：若逆回购操作量小于当日到期规模，实际结果反而属于流动性净回笼。',
      '将月末/季末常规流动性呵护过度解读为全面宽松转向：需观察政策利率是否同步调降。'
    ]
  },
  {
    match: (ev, txt) => /ADC|创新药|药监局|批准上市|临床/.test(txt),
    concept: 'ADC 创新药与获批上市里程碑',
    englishName: 'ADC Innovative Drug & NDA Approval',
    category: '医药研发 · 商业化节点',
    tagline: '“生物导弹”跨越审评门槛，研发投入迈入商业化兑现期',
    definition: 'ADC（抗体偶联药物）将靶向单抗与高活性细胞毒药物通过连接子偶联，兼具精准靶向与强效杀伤优势，常被称为抗肿瘤领域的“生物导弹”。获得国家药监局（NMPA）或 FDA 批准上市，标志着管线跨越关键注册审评风险，正式进入商业化放量阶段。',
    pitfalls: [
      '误以为获批上市等于立刻贡献大额利润：创新药还需经历医院准入、医保谈判及商业化爬坡周期。',
      '忽视适应症人群规模与同类竞品格局：不同靶点（如 HER2）的渗透率与竞争烈度差异显著。',
      '忽略前期研发资本化与费用化差异，高估短期报表利润弹性。'
    ]
  },
  {
    match: (ev, txt) => /产能利用率|晶圆|制程|半导体|芯片/.test(txt) && !/英伟达|数据中心|Blackwell/.test(txt),
    concept: '晶圆产能利用率与半导体周期',
    englishName: 'Wafer Fab Utilization & Semi Cycle',
    category: '硬科技 · 制造景气度',
    tagline: '高固定折旧行业里，利用率回升是毛利率修复的先行信号',
    definition: '晶圆代工属于重资产、高折旧的资本密集型行业。产能利用率（实际产出晶圆片数 / 满载产能）越接近满产高位，单位晶圆分摊的固定折旧越低，毛利率弹性越高，也是观察下游消费电子、汽车芯片补库周期的核心高频指标。',
    pitfalls: [
      '只看产能利用率提升，忽视平均售价（ASP）与产品制程结构变化对综合毛利率的综合影响。',
      '忽视资本开支（CapEx）扩产周期带来的新增折旧压力：新产线爬坡初期往往短暂拖累利润率。',
      '将成熟制程（28nm 及以上）与先进制程的供需周期混为一谈。'
    ]
  },
  {
    match: (ev, txt) => /数据中心|AI算力|Blackwell|毛利率|8-K/.test(txt),
    concept: 'AI 算力数据中心与资本开支周期',
    englishName: 'AI Data Center Revenue & CapEx Cycle',
    category: '全球科技 · 算力基建',
    tagline: '云厂商 CapEx 与新架构量产交付，共同决定算力景气高度',
    definition: 'AI 算力龙头的数据中心业务营收直接映射全球云服务商（CSP）与企业级客户在大模型训练及推理上的资本开支强度。伴随新一代 GPU 架构进入量产交付周期，需同时跟踪营收增速、毛利率水平及客户资本开支指引的连续性。',
    pitfalls: [
      '只看单季营收同比高增，忽略环比增速边际变化与下一财季业绩指引（Guidance）。',
      '忽视新旧架构切换期间的产能爬坡成本对短期毛利率的扰动。',
      '未结合下游云厂商 AI 应用商业化变现进度，孤立外推算力资本开支永续高增。'
    ]
  },
  {
    match: (ev, txt) => ev.event_type === 'regulatory_action' || /立案|虚假记载|监管执法|信息披露/.test(txt),
    concept: '证监会立案调查与信披合规红线',
    englishName: 'CSRC Investigation & Disclosure Compliance',
    category: '风险防范 · 监管合规',
    tagline: '“零容忍”监管信号明确，财务造假与重大遗漏触发高压追责',
    definition: '当上市公司因涉嫌信息披露违法违规（如定期报告虚假记载、未及时披露重大关联交易）收到证监会《立案告知书》时，标志着行政调查程序正式启动。若最终查实触及重大违法强制退市或行政处罚标准，可能对公司治理、融资能力及股票交易带来显著不确定性。',
    pitfalls: [
      '轻信市场传闻博弈“利空出尽”：立案调查往往历时数月甚至更久，最终处罚落地前不确定性极高。',
      '忽略审计意见（非标意见）、频繁更换会计师事务所及异常关联交易等前期排雷信号。',
      '忽视监管处罚引发的后续投资者民事赔偿诉讼及退市风险警示（ST/*ST）连锁反应。'
    ]
  },
  {
    match: (ev, txt) => /交付量|锁单|电动汽车|产能爬坡/.test(txt),
    concept: '新能源车单月交付量与产能爬坡',
    englishName: 'EV Monthly Deliveries & Capacity Ramp',
    category: '消费制造 · 景气跟踪',
    tagline: '交付突破验证需求兑现，工厂爬坡决定规模效应拐点',
    definition: '单月交付量是新能源整车企业最直接的高频经营指标，反映终端需求与制造交付体系的协同能力。随着二期工厂等新产能顺利爬坡，单车固定成本摊薄，汽车业务毛利率与规模效应通常会进入加速改善窗口。',
    pitfalls: [
      '只看单月交付创新高，忽略月度季节性波动与在手锁单的持续转化能力。',
      '忽视销量背后的单车均价（ASP）与促销让利幅度：以价换量可能导致增收不增利。',
      '将交付量等同于汽车业务已全面盈利：需同步跟踪研发费用投入与单车毛利率走势。'
    ]
  }
];

function matchEduConcept(ev) {
  const txt = `${ev.title} ${ev.summary || ''} ${ev.claims.map((c) => c.text).join(' ')}`;
  for (const rule of EDU_CONCEPT_RULES) {
    if (rule.match(ev, txt)) {
      return rule;
    }
  }
  return {
    concept: '公告信息核验与事件驱动研读',
    englishName: 'Disclosure Verification & Event Study',
    category: '投研方法 · 信息甄别',
    tagline: '先核对官方信源与原文数字，再区分短期情绪与基本面影响',
    definition: '事件驱动研究强调第一时间溯源至交易所公告、部委官网或权威披露原文（Tier 1），通过交叉核对财务数字、时间窗口与产业链传导路径，避免被二级转发或标题党信息误导。',
    pitfalls: [
      '仅凭社交平台二手快讯或截断标题做判断，忽略公告正文中的前提条件与风险提示。',
      '混淆短期市场情绪波动与中长期基本面兑现节奏。',
      '缺乏横向同业对比，孤立看待单一事件对公司估值的影响。'
    ]
  };
}

/**
 * Real-time compliance & numeric consistency scanner for Studio draft editor.
 * Checks banned investment-advice terms, speculative warnings, and financial figures against referenceQuotes.
 */
export function checkStudioDraft({ text = '', referenceQuotes = [] } = {}) {
  const raw = String(text || '');
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[-=]{3,}$/.test(l));

  const sentences = [];
  const bannedSet = new Set();
  const warningSet = new Set();
  const mismatchList = [];
  const hasRefs = Array.isArray(referenceQuotes) && referenceQuotes.length > 0;

  let idx = 0;
  for (const line of lines) {
    // Skip markdown link-only source citation rows and disclaimer line for numeric verification
    const isDisclaimer = line.includes('免责声明') || line.includes('不构成任何证券投资建议') || line.includes('AI 辅助聚类与抽取');
    const isSourceRow = /^\d+\.\s+\*\*/.test(line) || /^>\s*数据截止/.test(line);
    const isHeading = /^#{1,4}\s/.test(line);

    // Split paragraph into individual sentences for granular feedback
    const parts = (isHeading || isSourceRow || isDisclaimer)
      ? [line]
      : line.split(/(?<=[。！？!?])\s*/).map((p) => p.trim()).filter(Boolean);

    for (const part of parts) {
      idx += 1;
      const comp = checkSentenceCompliance(part);
      for (const b of comp.banned) bannedSet.add(b);
      for (const w of comp.warnings) warningSet.add(w);

      let numMismatches = [];
      if (hasRefs && !isDisclaimer && !isSourceRow) {
        // Strip non-financial metadata numbers (timestamps, citations [1], dates, stock codes, scene counters)
        const cleanedForNum = part
          .replace(/\[\d+\]/g, '')
          .replace(/\d{2}:\d{2}\s*[-–—~]\s*\d{2}:\d{2}/g, '')
          .replace(/\d{4}\s*[-/.年]\s*\d{1,2}(?:\s*[-/.月]\s*\d{1,2}日?)?/g, '')
          .replace(/20\d{2}\s*年度?/g, '')
          .replace(/\b\d{5,6}(?:\.(?:SH|SZ|HK))?\b/gi, '')
          .replace(/第\s*\d+\s*[镜条步节部分]/g, '')
          .replace(/\bTier\s*[1-4]\b/gi, '')
          .replace(/\d+\s*(?:秒|分钟|小时|天|篇|条|个|镜|跳|大)/g, '');

        // Only verify quantitative figures carrying financial/metric units to avoid false positives on list numbering
        const finNums = extractFinancialNumbers(cleanedForNum).filter((n) => n.unit && n.unit.length > 0);
        if (finNums.length > 0) {
          const checkText = finNums.map((n) => n.raw).join(' ');
          const numCheck = verifyClaimNumbers(checkText, referenceQuotes);
          if (!numCheck.ok) {
            numMismatches = numCheck.mismatches;
            for (const mm of numMismatches) mismatchList.push(mm);
          }
        }
      }

      const ok = comp.ok && numMismatches.length === 0;
      sentences.push({
        index: idx,
        text: part,
        ok,
        banned: comp.banned,
        warnings: comp.warnings,
        numberMismatches: numMismatches
      });
    }
  }

  const passedSentences = sentences.filter((s) => s.ok).length;
  const bannedCount = sentences.filter((s) => s.banned.length > 0).length;
  const warningCount = sentences.filter((s) => s.warnings.length > 0).length;
  const numberMismatchCount = sentences.filter((s) => s.numberMismatches.length > 0).length;

  return {
    ok: bannedSet.size === 0 && mismatchList.length === 0,
    summary: {
      totalSentences: sentences.length,
      passedSentences,
      bannedCount,
      warningCount,
      numberMismatchCount
    },
    bannedWords: [...bannedSet],
    warningWords: [...warningSet],
    numberMismatches: [...new Set(mismatchList)],
    sentences
  };
}

/**
 * Generate Xueqiu community long-form analytical post (offline-ready + optional LLM polish).
 */
async function buildXueqiuPost({ events, sources, referenceQuotes, cutoffAt, providers }) {
  const headline = makeShortHeadline(events);
  const topEv = events[0];
  const { short: cutoffShort } = formatBjDate(cutoffAt);
  const leadTier = tierLabel(topEv.top_tier);
  const leadDir = DIRECTION_CN[topEv.primaryDirection] || '中性观察';
  const markets = [...new Set(events.map((e) => e.market))].join('/');

  const lead = events.length === 1
    ? `一句话定性：据${leadTier}交叉披露，${topEv.directImpacts[0]?.name || '相关主体'}发布重要动态，综合影响评估为「${leadDir}」，以下事实均已通过逐字原文偏移校验。`
    : `一句话定性：截至 ${cutoffShort}（北京时间），跨 ${markets} 市场共梳理 ${events.length} 条高热金融事件，最高信源等级为${leadTier}，所有数据均附原始出处核验。`;

  const bullets = [];
  for (const ev of events) {
    for (const c of ev.claims.slice(0, events.length === 1 ? 3 : 2)) {
      if (bullets.length >= 5) break;
      const impStr = ev.directImpacts
        .slice(0, 2)
        .map((im) => `${im.name}${im.code ? `(${im.code})` : ''} ${DIRECTION_SHORT[im.direction] || ''}`)
        .join(' · ');
      bullets.push({
        event_id: ev.id,
        title: ev.title,
        text: c.text,
        cite_nums: c.citeNums,
        market: ev.market,
        top_tier: ev.top_tier,
        direction: ev.primaryDirection,
        impact_summary: impStr
      });
    }
    if (bullets.length >= 5) break;
  }

  // Ensure 3-5 bullets when possible by including impact/context summary from verified claims
  if (bullets.length < 3 && events[0]?.impacts?.length > 0) {
    const imp = events[0].impacts;
    const directText = imp
      .slice(0, 3)
      .map((i) => `${i.name}${i.code ? `(${i.code})` : ''}（${i.channel === 'direct' ? '直接影响' : '1跳传导'}·${DIRECTION_SHORT[i.direction] || '中性'}·${HORIZON_CN[i.horizon] || '短期'}）`)
      .join('；');
    bullets.push({
      event_id: events[0].id,
      title: '产业链影响映射',
      text: `关联标的与传导路径：${directText}。`,
      cite_nums: events[0].claims[0]?.citeNums || [1],
      market: events[0].market,
      top_tier: events[0].top_tier,
      direction: events[0].primaryDirection,
      impact_summary: ''
    });
  }

  const discussionQuestions = buildDiscussionQuestions(events);
  const allImpacts = [];
  const seenImp = new Set();
  for (const ev of events) {
    for (const im of ev.impacts) {
      if (seenImp.has(im.entity_id)) continue;
      seenImp.add(im.entity_id);
      allImpacts.push(im);
    }
  }

  const md = [];
  md.push(`# ${headline}`);
  md.push('');
  md.push(`> ${lead}`);
  md.push(`> 数据截止：${cutoffShort}（北京时间） · ${COMPLIANCE_AI_BADGE}`);
  md.push('');
  md.push('## 核心要点拆解');
  md.push('');
  bullets.forEach((b, i) => {
    const cites = b.cite_nums.map((n) => `[${n}]`).join('');
    const prefix = events.length > 1 ? `**${b.title.slice(0, 22)}**：` : '';
    md.push(`${i + 1}. ${prefix}${b.text} ${cites}`);
  });
  md.push('');
  if (allImpacts.length > 0) {
    md.push('## 关联标的与传导观察');
    md.push('');
    for (const im of allImpacts.slice(0, 5)) {
      const ch = im.channel === 'direct' ? '直接相关' : '产业链 1 跳传导';
      md.push(`- **${im.name}**${im.code ? `（${im.code}）` : ''}：${DIRECTION_SHORT[im.direction] || '● 中性'} · ${HORIZON_CN[im.horizon] || '短期'}（${ch}）`);
    }
    md.push('');
  }
  md.push('## 我关注的核心问题');
  md.push('');
  discussionQuestions.forEach((q, i) => {
    md.push(`${i + 1}. ${q}`);
  });
  md.push('');
  md.push('## 引用来源');
  md.push('');
  for (const src of sources) {
    md.push(`${src.n}. **${src.source_name}**（${src.published_bj}）：“${src.quote}” — [原文链接](${src.url})`);
  }
  md.push('');
  md.push('---');
  md.push(`*${COMPLIANCE_DISCLAIMER}*`);

  let markdown = md.join('\n');
  let mode = 'offline-deterministic';

  // Optional LLM polish while strictly preserving compliance & numeric accuracy
  if (providers?.isConfigured?.()) {
    try {
      const polished = await providers.chat({
        stage: 'studio_xueqiu_post',
        tier: 'main',
        messages: [
          {
            role: 'system',
            content: '你是雪球社区资深投研编辑。请对给定草稿做轻量润色以提升可读性，严禁修改任何财务数字、严禁删掉[1]角标与引用来源、严禁添加买卖建议或目标价预测词，必须保留免责声明。'
          },
          { role: 'user', content: markdown }
        ]
      });
      if (typeof polished === 'string' && polished.includes('免责声明')) {
        const check = checkStudioDraft({ text: polished, referenceQuotes });
        if (check.ok) {
          markdown = polished.trim();
          mode = 'llm-enhanced';
        }
      }
    } catch {
      // Fallback silently to deterministic draft
    }
  }

  const compliance = checkStudioDraft({ text: markdown, referenceQuotes });
  return {
    template: 'xueqiu_post',
    title: headline,
    mode,
    generated_at: nowIso(),
    cutoff_at: cutoffAt,
    event_ids: events.map((e) => e.id),
    sections: {
      headline,
      lead,
      bullets,
      discussionQuestions,
      impacts: allImpacts.slice(0, 6)
    },
    sources,
    referenceQuotes,
    aiBadge: COMPLIANCE_AI_BADGE,
    disclaimer: COMPLIANCE_DISCLAIMER,
    markdown,
    compliance
  };
}

/**
 * Generate structured Financial Education Infographic Card (ready for HTML5 Canvas 1080x1350 PNG rendering).
 */
function buildEduCard({ events, sources, referenceQuotes, cutoffAt }) {
  const ev = events[0];
  const rule = matchEduConcept(ev);
  const leadClaim = ev.claims[0];
  const citeTag = (leadClaim.citeNums || [1]).map((n) => `[${n}]`).join('');
  const keyMetric = extractHighlightMetric(ev);
  const src0 = sources[0];
  const subjectName = ev.directImpacts[0]?.name || ev.title.slice(0, 10);

  const caseStudy = `【本次事件案例 · ${subjectName}】${leadClaim.text} ${citeTag}`;
  const card = {
    concept: rule.concept,
    englishName: rule.englishName,
    category: rule.category,
    tagline: rule.tagline,
    definition: rule.definition,
    keyMetric,
    caseStudy,
    pitfalls: rule.pitfalls,
    eventTitle: ev.title,
    market: ev.market,
    topTier: ev.top_tier,
    sourceName: src0?.source_name || '公开披露',
    publishedBj: src0?.published_bj || formatBjDate(cutoffAt).short
  };

  const md = [
    `# 金融投教卡 · ${rule.concept}`,
    `> ${rule.englishName} · ${rule.category}`,
    '',
    `**一句话看懂**：${rule.tagline}`,
    '',
    `## 概念拆解`,
    rule.definition,
    '',
    `## 本次事件案例（核心指标：${keyMetric}）`,
    caseStudy,
    '',
    `## 新手常见误区`,
    ...rule.pitfalls.map((p, i) => `${i + 1}. ${p}`),
    '',
    `## 证据出处`,
    ...sources.slice(0, 4).map((s) => `${s.n}. **${s.source_name}**（${s.published_bj}）：“${s.quote}” — [原文链接](${s.url})`),
    '',
    '---',
    `*${COMPLIANCE_DISCLAIMER}*`
  ].join('\n');

  const compliance = checkStudioDraft({ text: md, referenceQuotes });

  return {
    template: 'edu_card',
    title: `金融投教卡：${rule.concept}`,
    mode: 'offline-deterministic',
    generated_at: nowIso(),
    cutoff_at: cutoffAt,
    event_ids: events.map((e) => e.id),
    concept: rule.concept,
    englishName: rule.englishName,
    category: rule.category,
    tagline: rule.tagline,
    definition: rule.definition,
    keyMetric,
    caseStudy,
    pitfalls: rule.pitfalls,
    card,
    sources,
    referenceQuotes,
    aiBadge: COMPLIANCE_AI_BADGE,
    disclaimer: COMPLIANCE_DISCLAIMER,
    markdown: md,
    compliance
  };
}

/**
 * Generate 60-second Financial Short Video Storyboard Script (4-5 timed scenes with citations).
 */
function buildVideoScript({ events, sources, referenceQuotes, cutoffAt }) {
  const ev = events[0];
  const subjectName = ev.directImpacts[0]?.name || '重点行业';
  const keyMetric = extractHighlightMetric(ev);
  const claim1 = ev.claims[0];
  const claim2 = ev.claims[1] || events[1]?.claims[0] || null;
  const cite1 = (claim1.citeNums || [1]).map((n) => `[${n}]`).join('');
  const cite2 = claim2 ? (claim2.citeNums || [1]).map((n) => `[${n}]`).join('') : cite1;

  const impactNames = ev.impacts
    .slice(0, 3)
    .map((im) => `${im.name}（${im.channel === 'direct' ? '直接相关' : '产业链联动'}）`)
    .join('、');

  const question = buildDiscussionQuestions(events)[0];

  const scenes = [
    {
      sceneNo: 1,
      timeRange: '00:00-00:08',
      durationSec: 8,
      segment: '开场钩子',
      visualCue: `主视觉弹出大字标题卡「${makeShortHeadline([ev])}」，右下角贴上 ${ev.market} 市场与 ${tierLabel(ev.top_tier)} 徽章，核心数字「${keyMetric}」高亮定格。`,
      narration: `一分钟看懂今天刷屏的财经焦点：${subjectName}最新公开披露释放重磅信号，关键数据直指 ${keyMetric}，背后到底讲了什么？ ${cite1}`,
      citeNums: claim1.citeNums || [1]
    },
    {
      sceneNo: 2,
      timeRange: '00:08-00:24',
      durationSec: 16,
      segment: '核心事实拆解',
      visualCue: `分屏展示官方公告/权威原文快照，黄色荧光笔逐字划出核心数据句，左侧弹出关键财务指标卡片。`,
      narration: `先看经过逐字原文核验的第一手事实：${claim1.text} ${cite1}`,
      citeNums: claim1.citeNums || [1]
    },
    {
      sceneNo: 3,
      timeRange: '00:24-00:40',
      durationSec: 16,
      segment: '深层驱动与交叉印证',
      visualCue: `切换至驱动因子拆解动效（业务结构/政策条款对照表），底部滚动多源信源时间线。`,
      narration: claim2
        ? `往深一层看，${claim2.text} 这也从另一个维度印证了本次动态的核心逻辑。 ${cite2}`
        : `从信源结构看，该事件已获 ${ev.source_count} 个独立信源、共 ${ev.doc_count} 篇报道交叉印证，目前定性为${DIRECTION_CN[ev.primaryDirection] || '中性观察'}。 ${cite1}`,
      citeNums: claim2 ? (claim2.citeNums || [1]) : (claim1.citeNums || [1])
    },
    {
      sceneNo: 4,
      timeRange: '00:40-00:52',
      durationSec: 12,
      segment: '产业链传导与观察点',
      visualCue: `画面渲染产业链 1 跳传导关系图，高亮${impactNames || subjectName}，旁边列出 2 项后续跟踪指标。`,
      narration: impactNames
        ? `在产业链映射上，建议重点跟踪 ${impactNames} 的后续公告与高频景气数据变化。`
        : `后续可继续关注正式公告细节、行业供需数据以及跨市场同行动态的交叉验证。`,
      citeNums: claim1.citeNums || [1]
    },
    {
      sceneNo: 5,
      timeRange: '00:52-01:00',
      durationSec: 8,
      segment: '互动收尾与合规提示',
      visualCue: `字幕卡弹出讨论问题，屏幕底部常驻引用来源清单与免责声明提示条。`,
      narration: `最后留个思考题：${question} 以上内容基于公开信息整理，不构成任何投资建议，欢迎在评论区理性交流。`,
      citeNums: []
    }
  ];

  const totalDurationSec = scenes.reduce((acc, s) => acc + s.durationSec, 0);
  const title = `60秒财经短视频脚本 · ${makeShortHeadline(events)}`;

  const md = [
    `# ${title}`,
    `> 总时长：${totalDurationSec} 秒（共 ${scenes.length} 镜） · ${COMPLIANCE_AI_BADGE}`,
    '',
    '| 镜号 | 时间轴 | 环节 | 画面与视觉提示 | 口播文案 |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...scenes.map((s) => `| 第${s.sceneNo}镜 | ${s.timeRange} | ${s.segment} | ${s.visualCue} | ${s.narration} |`),
    '',
    '## 引用来源',
    ...sources.map((s) => `${s.n}. **${s.source_name}**（${s.published_bj}）：“${s.quote}” — [原文链接](${s.url})`),
    '',
    '---',
    `*${COMPLIANCE_DISCLAIMER}*`
  ].join('\n');

  const compliance = checkStudioDraft({ text: md, referenceQuotes });

  return {
    template: 'video_script',
    title,
    mode: 'offline-deterministic',
    generated_at: nowIso(),
    cutoff_at: cutoffAt,
    event_ids: events.map((e) => e.id),
    totalDurationSec,
    scenes,
    sources,
    referenceQuotes,
    aiBadge: COMPLIANCE_AI_BADGE,
    disclaimer: COMPLIANCE_DISCLAIMER,
    markdown: md,
    compliance
  };
}

/**
 * Unified AIGC Financial Content Studio entrypoint supporting 4 templates:
 * - xueqiu_post: 雪球社区风格长帖
 * - edu_card: 金融投教图文卡
 * - video_script: 60 秒财经短视频分镜脚本
 * - brief: 每日盘前金融早报（复用 generateBriefing）
 */
export async function generateStudioContent({
  store,
  template = 'xueqiu_post',
  eventIds = null,
  cutoffAt = nowIso(),
  providers = null,
  persist = false
} = {}) {
  const validTemplates = new Set(['xueqiu_post', 'edu_card', 'video_script', 'brief']);
  if (!validTemplates.has(template)) {
    throw new Error(`Unsupported studio template: ${template}. Supported: xueqiu_post | edu_card | video_script | brief`);
  }

  if (template === 'brief') {
    const brief = generateBriefing({ store, eventIds, cutoffAt, persist });
    const referenceQuotes = (brief.doc?.sources || []).map((s) => s.quote);
    const compliance = checkStudioDraft({ text: brief.markdown, referenceQuotes: [] });
    return {
      ...brief,
      template: 'brief',
      mode: 'offline-deterministic',
      generated_at: nowIso(),
      event_ids: Array.isArray(eventIds) ? eventIds : [],
      sources: brief.doc?.sources || [],
      referenceQuotes,
      disclaimer: COMPLIANCE_DISCLAIMER,
      aiBadge: COMPLIANCE_AI_BADGE,
      compliance
    };
  }

  const limit = template === 'edu_card' ? 1 : (template === 'video_script' ? 2 : 5);
  const ctx = loadStudioContext(store, { eventIds, cutoffAt, limit });
  if (ctx.events.length === 0) {
    throw new Error('当前没有可用于生成的已核验事件，请先运行采集/演示流水线');
  }

  if (template === 'xueqiu_post') {
    return buildXueqiuPost({ ...ctx, cutoffAt, providers });
  }
  if (template === 'edu_card') {
    return buildEduCard({ ...ctx, cutoffAt });
  }
  return buildVideoScript({ ...ctx, cutoffAt });
}
