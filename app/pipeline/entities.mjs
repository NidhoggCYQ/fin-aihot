import { nowIso } from '../store.mjs';
import { readSnapshot } from './collect.mjs';
import { inferAShareCode, isAShareCode } from '../market/sync-a-shares.mjs';

const TITLE_ISSUER_RE = /^[\s【\[]*([^\s:：()（）【】\[\]]{2,14})\s*[（(](\d{6})(?:\.(?:SH|SZ|BJ))?[)）]\s*[：:]/;
const BODY_ISSUER_RE = /([^\s，,。；;：:()（）【】\[\]]{2,24})[（(]\s*(?:证券代码|股票代码|A股代码)[：:]\s*(\d{6})(?:\.(?:SH|SZ|BJ))?\s*[)）]/;

const INTERMEDIARY_CONTEXT_RE =
  /关于.{0,80}(?:核查意见|持续督导|独立财务顾问|保荐工作|上市保荐|保荐意见|法律意见书|审计报告|跟踪评级|专项核查|鉴证报告|验资报告|评估报告|尽职调查)|保荐机构|独立财务顾问|主承销商|受托管理人/;

const BROKER_NAME_RE = /(?:证券|中金公司|国泰海通|国泰君安|申万宏源|东方财富|华泰联合)$/;
const FOREIGN_CSRC_PREFIX_RE = /(?:美国|美|香港|港)\s*$/;
const POLICY_ORG_ENFORCEMENT_RE = /立案|行政处罚|处罚决定|警示函|责令改正|行政监管措施|纪律处分|公开谴责|通报批评|强制退市/;
const POLICY_ORG_FILING_RE = /提交.{0,16}(?:8-K|10-K|10-Q|20-F|6-K|文件|报告|申请|材料)|披露文件|核准|同意注册|注册批复|备案|审批/;

function filterForeignCsrcFalseHits(hits, text) {
  const src = String(text || '');
  return hits.filter((h) => {
    if (h.entity_id !== 'org_csrc') return true;
    if (h.matchedText !== '证监会') return true;
    const before = src.slice(Math.max(0, h.start - 4), h.start);
    const after = src.slice(h.end, Math.min(src.length, h.end + 8));
    if (FOREIGN_CSRC_PREFIX_RE.test(before) || /^\s*(?:SEC|SFC)\b/i.test(after)) {
      return false;
    }
    return true;
  });
}

function isIncidentalPolicyOrgMention({ body, hit }) {
  const src = String(body || '');
  const winStart = Math.max(0, (hit.start ?? 0) - 24);
  const winEnd = Math.min(src.length, (hit.end ?? 0) + 36);
  const windowText = src.slice(winStart, winEnd);
  if (POLICY_ORG_ENFORCEMENT_RE.test(windowText)) return false;
  if (POLICY_ORG_FILING_RE.test(windowText)) return true;
  return true;
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanIssuerShortName(raw) {
  const s = String(raw || '').trim();
  const stripped = s
    .replace(/(?:股份)?(?:有限)?(?:责任)?公司$/, '')
    .replace(/集团$/, '');
  return stripped.length >= 2 ? stripped : s;
}

/**
 * Detect official announcement issuer (name + 6-digit A-share code) from title prefix or opening body text.
 * Examples:
 * - "有研硅(688432):中信证券股份有限公司关于..."
 * - "宁德时代新能源科技股份有限公司（证券代码：300750）..."
 */
export function detectAnnouncementIssuer({ title = '', body = '' } = {}) {
  const titleStr = String(title || '');
  const tm = titleStr.match(TITLE_ISSUER_RE);
  if (tm) {
    const rawName = tm[1].trim();
    const code6 = tm[2];
    if (isAShareCode(code6) && !/^\d+$/.test(rawName) && !/^(?:关于|公告|提示)/.test(rawName)) {
      const colonIdx = titleStr.indexOf(':', tm[0].length - 1) >= 0
        ? titleStr.indexOf(':', tm[0].length - 1)
        : titleStr.indexOf('：', tm[0].length - 1);
      return {
        name: rawName,
        rawName,
        code6,
        fullCode: inferAShareCode(code6),
        matchedText: rawName,
        startOffset: 0,
        endOffset: rawName.length,
        inTitle: true,
        titleColonIdx: colonIdx >= 0 ? colonIdx : tm[0].length - 1
      };
    }
  }

  const headBody = String(body || '').slice(0, 260);
  const bm = headBody.match(BODY_ISSUER_RE);
  if (bm) {
    const rawName = bm[1].trim();
    const code6 = bm[2];
    if (isAShareCode(code6) && !/^\d+$/.test(rawName) && !/^(?:关于|公告|提示)/.test(rawName)) {
      const startOffset = headBody.indexOf(rawName);
      return {
        name: cleanIssuerShortName(rawName),
        rawName,
        code6,
        fullCode: inferAShareCode(code6),
        matchedText: rawName,
        startOffset: Math.max(0, startOffset),
        endOffset: Math.max(0, startOffset) + rawName.length,
        inTitle: false,
        titleColonIdx: -1
      };
    }
  }

  return null;
}

/**
 * Determine whether a matched company mention acts as a broker/sponsor/advisor intermediary
 * rather than the issuer subject (preventing cross-company false merges under CITIC/CICC/HTSC).
 */
function isIntermediaryRole({
  entityId,
  entityName,
  entityKind,
  industry,
  matchedText,
  titleHitsForEntity,
  title,
  body,
  issuerEntity
}) {
  if (entityKind !== 'company') return false;
  if (issuerEntity && issuerEntity.entity_id === entityId) return false;

  const titleStr = String(title || '');
  const headText = `${titleStr}\n${String(body || '').slice(0, 180)}`;
  const hasIntermediaryContext = INTERMEDIARY_CONTEXT_RE.test(headText);
  const isBrokerLike = /券商|投行|证券/.test(String(industry || '')) || BROKER_NAME_RE.test(String(entityName || ''));

  const patterns = [...new Set([entityName, matchedText].filter((x) => x && x.length >= 2))];
  let inIntermediaryPhrase = false;
  for (const p of patterns) {
    const ep = escapeRegex(p);
    const actingAsSponsorRe = new RegExp(
      `${ep}(?:股份)?(?:有限)?(?:责任)?公司.{0,12}(?:关于|作为|出具|系本次|担任)|${ep}.{0,6}关于`
    );
    const taggedAsAdvisorRe = new RegExp(
      `(?:联合)?(?:保荐(?:人|机构)|独立财务顾问|主承销商|受托管理人)[^。；\\n]{0,24}${ep}`
    );
    if (actingAsSponsorRe.test(headText) || taggedAsAdvisorRe.test(headText)) {
      inIntermediaryPhrase = true;
      break;
    }
  }

  // Case 1: Broker/advisor phrase under intermediary review/supervision context
  if (hasIntermediaryContext && (inIntermediaryPhrase || (isBrokerLike && Boolean(issuerEntity)))) {
    return true;
  }

  // Case 2: Clear issuer prefix exists (e.g. "有研硅(688432):中信证券股份有限公司关于...")
  if (issuerEntity && isBrokerLike) {
    if (inIntermediaryPhrase) return true;
    if (
      issuerEntity.inTitle &&
      issuerEntity.titleColonIdx >= 0 &&
      titleHitsForEntity.length > 0 &&
      titleHitsForEntity.every((h) => h.start > issuerEntity.titleColonIdx)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * High-performance Aho-Corasick multi-pattern string matching automaton.
 * Scans text in O(N + Z) time regardless of entity dictionary size.
 */
export class AhoCorasick {
  constructor() {
    this.nodes = [{ next: new Map(), fail: 0, outputs: [] }];
  }

  insert(pattern, meta) {
    if (!pattern || pattern.length < 2) return;
    const key = pattern.toLowerCase();
    let curr = 0;
    for (let i = 0; i < key.length; i++) {
      const ch = key[i];
      if (!this.nodes[curr].next.has(ch)) {
        this.nodes[curr].next.set(ch, this.nodes.length);
        this.nodes.push({ next: new Map(), fail: 0, outputs: [] });
      }
      curr = this.nodes[curr].next.get(ch);
    }
    this.nodes[curr].outputs.push({ pattern, length: key.length, meta });
  }

  build() {
    const queue = [];
    for (const [, nextState] of this.nodes[0].next) {
      this.nodes[nextState].fail = 0;
      queue.push(nextState);
    }
    while (queue.length > 0) {
      const state = queue.shift();
      for (const [ch, nextState] of this.nodes[state].next) {
        let f = this.nodes[state].fail;
        while (f !== 0 && !this.nodes[f].next.has(ch)) {
          f = this.nodes[f].fail;
        }
        const failTarget = this.nodes[f].next.get(ch) ?? 0;
        this.nodes[nextState].fail = failTarget;
        if (this.nodes[failTarget].outputs.length > 0) {
          this.nodes[nextState].outputs = this.nodes[nextState].outputs.concat(
            this.nodes[failTarget].outputs
          );
        }
        queue.push(nextState);
      }
    }
  }

  search(text) {
    if (!text) return [];
    const lower = text.toLowerCase();
    const hits = [];
    let state = 0;

    for (let i = 0; i < lower.length; i++) {
      const ch = lower[i];
      while (state !== 0 && !this.nodes[state].next.has(ch)) {
        state = this.nodes[state].fail;
      }
      state = this.nodes[state].next.get(ch) ?? 0;

      const outs = this.nodes[state].outputs;
      if (outs.length > 0) {
        for (const out of outs) {
          const start = i - out.length + 1;
          const end = i + 1;
          const rawSlice = text.slice(start, end);
          // Enforce ASCII word boundaries for pure Latin/numeric tickers (e.g., NVDA, BYD, 600519)
          if (/^[a-z0-9.]+$/i.test(out.pattern)) {
            const before = start > 0 ? text[start - 1] : '';
            const after = end < text.length ? text[end] : '';
            if (/[a-z0-9]/i.test(before) || /[a-z0-9]/i.test(after)) continue;
          }
          hits.push({
            start,
            end,
            matchedText: rawSlice,
            ...out.meta
          });
        }
      }
    }

    // Resolve overlapping spans: prefer longer match first, then earlier offset
    hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    const filtered = [];
    let lastEnd = -1;
    for (const h of hits) {
      if (h.start >= lastEnd) {
        filtered.push(h);
        lastEnd = h.end;
      }
    }
    return filtered;
  }
}

/**
 * Build Aho-Corasick automaton from SQLite entities + entity_aliases tables.
 */
export function buildEntityAutomaton(store) {
  const rows = store.db.prepare(`
    SELECT a.alias, e.id AS entity_id, e.name, e.kind, e.market, e.code, e.industry
    FROM entity_aliases a
    JOIN entities e ON e.id = a.entity_id
    WHERE e.status = 'active'
  `).all();

  const ac = new AhoCorasick();
  for (const r of rows) {
    ac.insert(r.alias, {
      entity_id: r.entity_id,
      entity_name: r.name,
      entity_kind: r.kind,
      market: r.market,
      code: r.code,
      industry: r.industry
    });
  }
  ac.build();
  return ac;
}

/**
 * Extract entities & assign roles (subject / related / mentioned) for a document.
 * Supports dynamic header-rule issuer priority and sponsor/broker intermediary demotion.
 */
export function extractDocMentions(ac, { title, body, issuerEntity = null }) {
  const titleHits = filterForeignCsrcFalseHits(ac.search(title || ''), title || '');
  const bodyHits = filterForeignCsrcFalseHits(ac.search(body || ''), body || '');

  const titleHitsByEntity = new Map();
  for (const h of titleHits) {
    if (!titleHitsByEntity.has(h.entity_id)) titleHitsByEntity.set(h.entity_id, []);
    titleHitsByEntity.get(h.entity_id).push(h);
  }

  const titleEntityIds = new Set(titleHits.map((h) => h.entity_id));
  const counts = new Map();
  const firstOffset = new Map();
  const bestHitByEntity = new Map();

  for (const h of bodyHits) {
    counts.set(h.entity_id, (counts.get(h.entity_id) || 0) + 1);
    if (!firstOffset.has(h.entity_id)) {
      firstOffset.set(h.entity_id, h.start);
      bestHitByEntity.set(h.entity_id, h);
    }
  }
  for (const h of titleHits) {
    counts.set(h.entity_id, (counts.get(h.entity_id) || 0) + 2);
    if (!bestHitByEntity.has(h.entity_id)) {
      bestHitByEntity.set(h.entity_id, { ...h, start: 0, end: h.matchedText.length });
    }
  }

  // Pre-evaluate intermediary broker demotions so they never count as the primary company subject
  const demotedIds = new Set();
  for (const [entityId, hit] of bestHitByEntity.entries()) {
    const demote = isIntermediaryRole({
      entityId,
      entityName: hit.entity_name,
      entityKind: hit.entity_kind,
      industry: hit.industry,
      matchedText: hit.matchedText,
      titleHitsForEntity: titleHitsByEntity.get(entityId) || [],
      title,
      body,
      issuerEntity
    });
    if (demote) demotedIds.add(entityId);
  }

  const hasCompanySubject =
    Boolean(issuerEntity) ||
    [...bestHitByEntity.values()].some(
      (h) =>
        h.entity_kind === 'company' &&
        !demotedIds.has(h.entity_id) &&
        (titleEntityIds.has(h.entity_id) || (firstOffset.get(h.entity_id) ?? 9999) <= 45)
    );

  const hasTitleCompanySubject =
    Boolean(issuerEntity?.inTitle) ||
    [...bestHitByEntity.values()].some(
      (h) =>
        h.entity_kind === 'company' &&
        !demotedIds.has(h.entity_id) &&
        titleEntityIds.has(h.entity_id)
    );

  const results = [];
  const addedEntityIds = new Set();

  // Prioritize official announcement issuer detected via header/code rule
  if (issuerEntity) {
    const existingHit = bestHitByEntity.get(issuerEntity.entity_id);
    results.push({
      entity_id: issuerEntity.entity_id,
      entity_name: issuerEntity.entity_name,
      entity_kind: 'company',
      matched_text: issuerEntity.matched_text || existingHit?.matchedText || issuerEntity.entity_name,
      start_offset: issuerEntity.start_offset ?? existingHit?.start ?? 0,
      end_offset: issuerEntity.end_offset ?? existingHit?.end ?? issuerEntity.entity_name.length,
      role: 'subject',
      confidence: 1.0,
      method: 'header_rule'
    });
    addedEntityIds.add(issuerEntity.entity_id);
  }

  for (const [entityId, hit] of bestHitByEntity.entries()) {
    if (addedEntityIds.has(entityId)) continue;

    const inTitle = titleEntityIds.has(entityId);
    const earlyInBody = (firstOffset.get(entityId) ?? 9999) <= 45;
    const freq = counts.get(entityId) || 1;

    let role = 'mentioned';
    if (demotedIds.has(entityId)) {
      role = 'mentioned';
    } else if (hit.entity_kind === 'company') {
      if (inTitle || earlyInBody) role = 'subject';
      else if (freq >= 2) role = 'related';
    } else if (hit.entity_kind === 'policy_org') {
      if (inTitle) {
        role = 'subject';
      } else if (hasTitleCompanySubject && isIncidentalPolicyOrgMention({ body, hit })) {
        role = 'mentioned';
      } else if (earlyInBody) {
        role = 'subject';
      } else if (freq >= 2) {
        role = 'related';
      }
    } else if (hit.entity_kind === 'sector' || hit.entity_kind === 'macro') {
      // Sectors are subject/related for policy or sector-wide news; incidental mentions in single-company announcements stay 'mentioned'
      if (inTitle && !hasCompanySubject) role = 'subject';
      else if (!hasCompanySubject && freq >= 1) role = 'related';
    }

    results.push({
      entity_id: entityId,
      entity_name: hit.entity_name,
      entity_kind: hit.entity_kind,
      matched_text: hit.matchedText,
      start_offset: hit.start,
      end_offset: hit.end,
      role,
      confidence: demotedIds.has(entityId) ? 0.72 : (inTitle ? 0.98 : 0.88),
      method: 'dict'
    });
  }

  return results;
}

/**
 * Run Stage ④: Hybrid Entity Recognition across screened documents.
 * Dynamically discovers unlisted announcement issuers and demotes intermediary sponsors/brokers.
 */
export function runEntitiesStage({ store, snapshotsDir }) {
  const { db } = store;
  const docs = db.prepare(`
    SELECT id, title, summary_raw, text_path
    FROM documents
    WHERE stage = 'screened'
    ORDER BY published_at ASC
  `).all();

  if (docs.length === 0) return { processed: 0, mentionsInserted: 0, dynamicEntitiesAdded: 0 };

  // Build 6-digit code lookup across existing active entities so seed IDs are reused cleanly
  const code6ToEntity = new Map();
  const existingRows = db.prepare(`
    SELECT id, name, code, kind, market, industry
    FROM entities
    WHERE status = 'active' AND code IS NOT NULL
  `).all();
  for (const row of existingRows) {
    const m = String(row.code || '').trim().toUpperCase().match(/^(\d{6})(?:\.(?:SH|SZ|BJ))?$/);
    if (m) code6ToEntity.set(m[1], row);
  }
  const aliasCodeRows = db.prepare(`
    SELECT a.alias, e.id, e.name, e.code, e.kind, e.market, e.industry
    FROM entity_aliases a
    JOIN entities e ON e.id = a.entity_id
    WHERE e.status = 'active' AND length(a.alias) = 6
  `).all();
  for (const row of aliasCodeRows) {
    if (/^\d{6}$/.test(row.alias) && !code6ToEntity.has(row.alias)) {
      code6ToEntity.set(row.alias, row);
    }
  }

  let ac = buildEntityAutomaton(store);
  let acDirty = false;

  const insertDynamicEntity = db.prepare(`
    INSERT OR IGNORE INTO entities (id, kind, market, name, code, industry, status, created_at)
    VALUES (?, 'company', 'CN', ?, ?, 'A股上市公司', 'active', ?)
  `);
  const insertDynamicAlias = db.prepare(`
    INSERT OR IGNORE INTO entity_aliases (entity_id, alias, kind)
    VALUES (?, ?, ?)
  `);
  const clearOld = db.prepare('DELETE FROM mentions WHERE doc_id = ?');
  const insertMention = db.prepare(`
    INSERT OR IGNORE INTO mentions (
      doc_id, entity_id, matched_text, start_offset, end_offset, role, confidence, method
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const markStage = db.prepare(`UPDATE documents SET stage = 'entities_done' WHERE id = ?`);

  let mentionsInserted = 0;
  let dynamicEntitiesAdded = 0;

  db.exec('BEGIN;');
  try {
    for (const doc of docs) {
      if (acDirty) {
        ac = buildEntityAutomaton(store);
        acDirty = false;
      }

      const body = readSnapshot(snapshotsDir, doc.text_path) || doc.summary_raw;
      const detected = detectAnnouncementIssuer({ title: doc.title, body });
      let issuerEntity = null;

      if (detected) {
        let entityRow = code6ToEntity.get(detected.code6);
        if (!entityRow) {
          const ts = nowIso();
          const newEntityId = `e_cn_${detected.code6}`;
          const info = insertDynamicEntity.run(newEntityId, detected.name, detected.fullCode, ts);
          insertDynamicAlias.run(newEntityId, detected.name, 'short');
          if (detected.rawName && detected.rawName !== detected.name) {
            insertDynamicAlias.run(newEntityId, detected.rawName, 'full');
          }
          insertDynamicAlias.run(newEntityId, detected.fullCode, 'code');
          insertDynamicAlias.run(newEntityId, detected.code6, 'alias');

          entityRow = {
            id: newEntityId,
            name: detected.name,
            code: detected.fullCode,
            kind: 'company',
            market: 'CN',
            industry: 'A股上市公司'
          };
          code6ToEntity.set(detected.code6, entityRow);
          if (Number(info?.changes || 0) > 0) {
            dynamicEntitiesAdded++;
          }
          acDirty = true;
        }

        issuerEntity = {
          entity_id: entityRow.id,
          entity_name: entityRow.name,
          matched_text: detected.matchedText,
          start_offset: detected.startOffset,
          end_offset: detected.endOffset,
          inTitle: detected.inTitle,
          titleColonIdx: detected.titleColonIdx
        };
      }

      const mentions = extractDocMentions(ac, { title: doc.title, body, issuerEntity });
      clearOld.run(doc.id);
      for (const m of mentions) {
        insertMention.run(
          doc.id,
          m.entity_id,
          m.matched_text,
          m.start_offset,
          m.end_offset,
          m.role,
          m.confidence,
          m.method
        );
        mentionsInserted++;
      }
      markStage.run(doc.id);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return { processed: docs.length, mentionsInserted, dynamicEntitiesAdded };
}
