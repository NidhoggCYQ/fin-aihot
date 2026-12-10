import { newId, nowIso } from '../store.mjs';
import {
  checkSentenceCompliance,
  truncateComplianceQuote,
  COMPLIANCE_DISCLAIMER,
  COMPLIANCE_AI_BADGE
} from './compliance.mjs';

const DIRECTION_CN = {
  positive: '▲ 利好',
  negative: '▼ 利空',
  neutral: '● 中性',
  uncertain: '? 不确定'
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

/**
 * Generate a citation-grounded Daily Financial Briefing (盘前/每日金融早报).
 * Every factual sentence links to verified claim IDs and passes compliance scanning.
 */
export function generateBriefing({
  store,
  kind = 'brief',
  cutoffAt = nowIso(),
  eventIds = null,
  persist = true
} = {}) {
  const { db } = store;
  const { date: editionDate, short: cutoffShort } = formatBjDate(cutoffAt);

  let events;
  if (Array.isArray(eventIds) && eventIds.length > 0) {
    const placeholders = eventIds.map(() => '?').join(',');
    events = db.prepare(`
      SELECT * FROM events
      WHERE id IN (${placeholders}) AND status IN ('active', 'needs_review')
      ORDER BY hot_score DESC
    `).all(...eventIds);
  } else {
    events = db.prepare(`
      SELECT * FROM events
      WHERE status IN ('active', 'needs_review') AND first_seen_at <= ?
      ORDER BY hot_score DESC, last_update_at DESC
      LIMIT 15
    `).all(cutoffAt);
  }

  const getClaims = db.prepare(`
    SELECT c.id, c.kind, c.text, c.status
    FROM claims c
    WHERE c.event_id = ? AND c.status IN ('verified', 'partial')
    ORDER BY c.id ASC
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
    SELECT i.direction, i.horizon, i.channel, i.confidence, e.name, e.code, e.market
    FROM impacts i
    JOIN entities e ON e.id = i.entity_id
    WHERE i.event_id = ? AND i.channel = 'direct'
    ORDER BY i.hop ASC, e.kind ASC
    LIMIT 3
  `);

  // Collect global citation registry (footnote number -> evidence details)
  const sourcesMap = new Map(); // doc_id:start -> { n, ... }
  const sourcesList = [];

  function registerCitation(evRow) {
    const key = `${evRow.doc_id}:${evRow.start_offset}`;
    if (sourcesMap.has(key)) return sourcesMap.get(key).n;
    const n = sourcesList.length + 1;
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
      match_type: evRow.match_type
    };
    sourcesMap.set(key, item);
    sourcesList.push(item);
    return n;
  }

  const enriched = events
    .map((ev) => {
      const claims = getClaims.all(ev.id).map((c) => {
        const evs = getEvidences.all(c.id, cutoffAt);
        const citeNums = evs.map((e) => registerCitation(e));
        return { ...c, evidences: evs, citeNums };
      }).filter((c) => c.evidences.length > 0);

      const impacts = getImpacts.all(ev.id);
      return { ...ev, claims, impacts };
    })
    .filter((ev) => ev.claims.length > 0);

  const blocks = [];
  const sentences = [];
  let seq = 0;

  function addSentence(blockId, text, claimIds, citeNums) {
    const comp = checkSentenceCompliance(text);
    const hasClaims = claimIds.length > 0;
    const checkStatus = !comp.ok
      ? 'banned_word'
      : (!hasClaims ? 'unsupported' : 'ok');
    const detail = !comp.ok
      ? `命中禁用词: ${comp.banned.join('、')}`
      : (comp.warnings.length ? `提示词: ${comp.warnings.join('、')}` : '');

    seq += 1;
    const sObj = {
      seq,
      block_id: blockId,
      text,
      claim_ids: claimIds,
      cite_nums: citeNums,
      check_status: checkStatus,
      check_detail: detail
    };
    sentences.push(sObj);
    return sObj;
  }

  // Section 1: 今日头版三件事
  const top3 = enriched.slice(0, 3);
  if (top3.length > 0) {
    const items = top3.map((ev) => {
      const lead = ev.claims[0];
      const primaryImp = ev.impacts[0];
      const tag = primaryImp
        ? `${DIRECTION_CN[primaryImp.direction] || '● 中性'}·${HORIZON_CN[primaryImp.horizon] || '短期'}`
        : '● 观察';
      const sent = addSentence(
        'top3',
        `${ev.title}：${lead.text}`,
        [lead.id],
        lead.citeNums
      );
      return {
        event_id: ev.id,
        title: ev.title,
        market: ev.market,
        top_tier: ev.top_tier,
        tag,
        sentence: sent
      };
    });
    blocks.push({ id: 'top3', type: 'highlights', heading: '一、今日头版焦点', items });
  }

  // Section 2: 宏观货币与产业政策
  const macroEvents = enriched.filter((e) =>
    ['macro_policy', 'industry_policy', 'macro_data'].includes(e.event_type)
  );
  if (macroEvents.length > 0) {
    const items = macroEvents.map((ev) => {
      const isDraft = /征求意见稿/.test(ev.title + ' ' + ev.summary);
      const claimSents = ev.claims.slice(0, 2).map((c) =>
        addSentence(`macro_${ev.id}`, c.text, [c.id], c.citeNums)
      );
      return {
        event_id: ev.id,
        title: ev.title,
        is_draft: isDraft,
        market: ev.market,
        top_tier: ev.top_tier,
        sentences: claimSents,
        impacts: ev.impacts
      };
    });
    blocks.push({ id: 'macro', type: 'section', heading: '二、宏观货币与产业政策', items });
  }

  // Section 3: 跨市场核心公司动态（A股 / 港股 / 美股）
  const corpEvents = enriched.filter((e) =>
    !['macro_policy', 'industry_policy', 'macro_data', 'regulatory_action', 'inquiry'].includes(e.event_type)
  );
  if (corpEvents.length > 0) {
    const items = corpEvents.map((ev) => {
      const claimSents = ev.claims.slice(0, 2).map((c) =>
        addSentence(`corp_${ev.id}`, c.text, [c.id], c.citeNums)
      );
      return {
        event_id: ev.id,
        title: ev.title,
        market: ev.market,
        top_tier: ev.top_tier,
        doc_count: ev.doc_count,
        sentences: claimSents,
        impacts: ev.impacts
      };
    });
    blocks.push({ id: 'corp', type: 'section', heading: '三、跨市场核心公司动态', items });
  }

  // Section 4: 监管动态与风险提示
  const riskEvents = enriched.filter((e) =>
    ['regulatory_action', 'inquiry', 'litigation', 'incident'].includes(e.event_type)
  );
  if (riskEvents.length > 0) {
    const items = riskEvents.map((ev) => {
      const claimSents = ev.claims.slice(0, 2).map((c) =>
        addSentence(`risk_${ev.id}`, c.text, [c.id], c.citeNums)
      );
      return {
        event_id: ev.id,
        title: ev.title,
        market: ev.market,
        top_tier: ev.top_tier,
        sentences: claimSents,
        impacts: ev.impacts
      };
    });
    blocks.push({ id: 'risk', type: 'section', heading: '四、监管动态与风险提示', items });
  }

  // Build Markdown output
  const mdLines = [];
  const title = `金融 AI HOT · 每日金融早报 (${editionDate})`;
  mdLines.push(`# ${title}`);
  mdLines.push(`> 数据截止：${cutoffShort}（北京时间） · 收录事件：${enriched.length} 个 · 逐字证据引用：${sourcesList.length} 条 · ${COMPLIANCE_AI_BADGE}`);
  mdLines.push('');

  for (const blk of blocks) {
    mdLines.push(`## ${blk.heading}`);
    mdLines.push('');
    if (blk.type === 'highlights') {
      for (const it of blk.items) {
        const cites = it.sentence.cite_nums.map((n) => `[${n}]`).join('');
        mdLines.push(`- **[${it.market}] ${it.title}**（${it.tag}）：${it.sentence.text.replace(`${it.title}：`, '')} ${cites}`);
      }
      mdLines.push('');
    } else {
      for (const it of blk.items) {
        const draftTag = it.is_draft ? ' `[征求意见稿]`' : '';
        mdLines.push(`### [${it.market}] ${it.title}${draftTag}`);
        for (const s of it.sentences) {
          const cites = s.cite_nums.map((n) => `[${n}]`).join('');
          mdLines.push(`- ${s.text} ${cites}`);
        }
        if (it.impacts && it.impacts.length > 0) {
          const impSummary = it.impacts
            .map((im) => `${im.name}${im.code ? `(${im.code})` : ''} ${DIRECTION_CN[im.direction] || ''}·${HORIZON_CN[im.horizon] || ''}`)
            .join(' | ');
          mdLines.push(`  - *影响传导*：${impSummary}`);
        }
        mdLines.push('');
      }
    }
  }

  mdLines.push('## 引用来源与原文摘录');
  mdLines.push('');
  for (const src of sourcesList) {
    mdLines.push(`${src.n}. **${src.source_name}**（${src.published_bj}）：“${src.quote}” — [原文链接](${src.url})`);
  }
  mdLines.push('');
  mdLines.push('---');
  mdLines.push(`*${COMPLIANCE_DISCLAIMER}*`);

  const markdown = mdLines.join('\n');
  const okCount = sentences.filter((s) => s.check_status === 'ok').length;
  const bannedCount = sentences.filter((s) => s.check_status === 'banned_word').length;
  const status = sentences.length > 0 && bannedCount === 0 && okCount === sentences.length ? 'verified' : 'draft';

  const stats = {
    eventCount: enriched.length,
    sentenceCount: sentences.length,
    verifiedSentences: okCount,
    bannedWordCount: bannedCount,
    citationCount: sourcesList.length,
    cutoffShort,
    compliancePassed: bannedCount === 0
  };

  const docJson = {
    title,
    editionDate,
    cutoffAt,
    cutoffShort,
    aiBadge: COMPLIANCE_AI_BADGE,
    disclaimer: COMPLIANCE_DISCLAIMER,
    blocks,
    sources: sourcesList
  };

  const draftId = newId('dr');
  const now = nowIso();
  if (persist) {
    const insertDraft = db.prepare(`
      INSERT INTO drafts (id, kind, title, edition_date, cutoff_at, status, doc_json, markdown, stats_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSent = db.prepare(`
      INSERT INTO draft_sentences (draft_id, seq, block_id, text, claim_ids_json, check_status, check_detail, reviewed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    db.exec('BEGIN;');
    try {
      insertDraft.run(
        draftId,
        kind,
        title,
        editionDate,
        cutoffAt,
        status,
        JSON.stringify(docJson),
        markdown,
        JSON.stringify(stats),
        now,
        now
      );
      for (const s of sentences) {
        insertSent.run(
          draftId,
          s.seq,
          s.block_id,
          s.text,
          JSON.stringify(s.claim_ids),
          s.check_status,
          s.check_detail,
          s.check_status === 'ok' ? 1 : 0
        );
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  return {
    id: draftId,
    kind,
    title,
    edition_date: editionDate,
    cutoff_at: cutoffAt,
    status,
    stats,
    doc: docJson,
    markdown
  };
}
