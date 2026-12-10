import { readSnapshot } from './collect.mjs';

const FIN_POSITIVE_PATTERNS = [
  /公告|业绩|净利润|营收|财报|季报|年报|回购|分红|增持|减持|重组|并购|定增|可转债|IPO|上市/,
  /央行|美联储|FOMC|证监会|工信部|发改委|国务院|利率|降息|加息|逆回购|通胀|PMI|GDP|CPI|流动性/,
  /立案|问询函|处罚|诉讼|仲裁|中标|重大合同|获批|量产|交付|产能|利用率|毛利率|订单|出口/,
  /股票|证券代码|上市公司|亿元|亿美元|亿港元|基点|百分点|A股|港股|美股|纳斯达克|标普|半导体|芯片|光伏|储能|电池/
];

const NOISE_PATTERNS = [
  /旅游攻略|滑雪装备|打卡景点|穿搭建议|防寒保暖|酒店优惠券|美食探店|娱乐八卦|星座运势|相亲交友/
];

/**
 * Deterministic financial relevance scorer (0..1) + optional LLM fast-tier verification.
 */
export function heuristicScreenScore({ title, body, tier }) {
  const full = `${title || ''} ${body || ''}`;
  let score = tier === 1 ? 0.62 : 0.28;

  for (const pat of FIN_POSITIVE_PATTERNS) {
    if (pat.test(full)) score += 0.16;
  }
  if (/\d+(?:\.\d+)?\s*(?:亿元|万元|亿美元|亿港元|%|个基点|万辆)/.test(full)) {
    score += 0.12;
  }
  for (const noise of NOISE_PATTERNS) {
    if (noise.test(full)) score -= 0.55;
  }
  return Math.max(0, Math.min(1, Number(score.toFixed(3))));
}

/**
 * Run Stage ③: Financial relevance screening on canonical deduped documents.
 */
export async function runScreenStage({ store, snapshotsDir, providers = null, threshold = 0.4, useLlm = false } = {}) {
  const { db } = store;
  const docs = db.prepare(`
    SELECT id, title, summary_raw, text_path, tier, is_canonical
    FROM documents
    WHERE stage = 'deduped'
    ORDER BY published_at ASC
  `).all();

  if (docs.length === 0) return { processed: 0, relevant: 0, filtered: 0, reprintsSkipped: 0 };

  const updateDoc = db.prepare(`
    UPDATE documents
    SET screen_score = ?, screen_label = ?, stage = ?
    WHERE id = ?
  `);

  let relevant = 0;
  let filtered = 0;
  let reprintsSkipped = 0;

  for (const doc of docs) {
    // Folded reprints skip LLM/screening cost and remain archived for doc_count statistics
    if (!doc.is_canonical) {
      updateDoc.run(1.0, 'reprint', 'reprint', doc.id);
      reprintsSkipped++;
      continue;
    }

    const body = readSnapshot(snapshotsDir, doc.text_path) || doc.summary_raw;
    let score = heuristicScreenScore({ title: doc.title, body, tier: doc.tier });

    // Optional LLM screening when explicitly enabled and API key configured (only for ambiguous Tier 2-4 docs)
    if (useLlm && providers?.isConfigured() && doc.tier > 1 && score >= 0.25 && score <= 0.72) {
      try {
        const res = await providers.chat({
          stage: 'screen',
          tier: 'fast',
          jsonMode: true,
          messages: [
            {
              role: 'system',
              content: '你是财经信息初筛器。判断文本是否属于有价值的金融/商业/政策/宏观事件（排除生活软文、旅游广告）。输出 JSON: {"score": 0到1小数, "is_financial": true/false}'
            },
            { role: 'user', content: `标题：${doc.title}\n正文：${body.slice(0, 600)}` }
          ]
        });
        if (typeof res?.score === 'number' && !Number.isNaN(res.score)) {
          score = Math.max(0, Math.min(1, res.score));
        }
      } catch {
        // Fallback to heuristic score cleanly
      }
    }

    if (score >= threshold) {
      updateDoc.run(score, 'relevant', 'screened', doc.id);
      relevant++;
    } else {
      updateDoc.run(score, 'filtered', 'filtered', doc.id);
      filtered++;
    }
  }

  return { processed: docs.length, relevant, filtered, reprintsSkipped };
}
