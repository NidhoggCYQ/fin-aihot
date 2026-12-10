import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from './config.mjs';
import { nowIso } from './store.mjs';

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8'));
}

function formatOffsetDate(offsetDays) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildDefaultCalendarItems() {
  return [
    {
      id: 'cal_cn_cpi_ppi',
      title: '中国月度 CPI / PPI 物价数据公布',
      offsetDays: 0,
      event_time: '09:30',
      market: 'CN',
      category: 'macro',
      importance: 3,
      summary: '国家统计局发布居民消费价格指数（CPI）与工业生产者出厂价格指数（PPI），检验内需修复与周期盈利弹性。',
      entity_id: 'org_nbs'
    },
    {
      id: 'cal_cn_lpr_quote',
      title: '中国人民银行 LPR（1年期/5年期）报价公布',
      offsetDays: 1,
      event_time: '09:15',
      market: 'CN',
      category: 'policy',
      importance: 3,
      summary: '全国银行间同业拆借中心公布最新贷款市场报价利率，直接影响银行息差、地产按揭与成长股估值定价。',
      entity_id: 'org_pboc'
    },
    {
      id: 'cal_cn_earnings_window',
      title: 'A 股核心龙头业绩预告密集披露窗口',
      offsetDays: 1,
      event_time: '18:00',
      market: 'CN',
      category: 'earnings',
      importance: 2,
      summary: '动力电池、新能源车、半导体与高股息权重板块集中进入业绩预告与快报披露期，关注业绩兑现度。',
      entity_id: 'e_catl'
    },
    {
      id: 'cal_us_fomc_rate',
      title: '美联储 FOMC 议息会议与利率决议公布',
      offsetDays: 2,
      event_time: '02:00',
      market: 'US',
      category: 'policy',
      importance: 3,
      summary: '美联储公布联邦基金利率目标区间、最新点阵图及鲍威尔新闻发布会讲话，牵动全球风险资产与美债收益率。',
      entity_id: 'org_fed'
    },
    {
      id: 'cal_cn_social_finance',
      title: '中国月度社融规模与 M2 货币供应量数据',
      offsetDays: 4,
      event_time: '16:00',
      market: 'CN',
      category: 'macro',
      importance: 3,
      summary: '中国人民银行发布社会融资规模增量、新增人民币贷款及 M1/M2 剪刀差，观察实体信贷与宽信用节奏。',
      entity_id: 'org_pboc'
    },
    {
      id: 'cal_hk_tech_earnings',
      title: '港股科技龙头季报与股份回购进展窗口',
      offsetDays: 4,
      event_time: '16:30',
      market: 'HK',
      category: 'earnings',
      importance: 2,
      summary: '腾讯控股、阿里巴巴、美团等恒生科技权重股集中披露季度云与 AI 商业化增速及回购注销进展。',
      entity_id: 'e_tencent'
    },
    {
      id: 'cal_us_nvda_ai_summit',
      title: '英伟达与全球 AI 算力产业链开发者生态大会',
      offsetDays: 6,
      event_time: '22:00',
      market: 'US',
      category: 'market',
      importance: 3,
      summary: '聚焦新一代 GPU 架构量产进展、液冷服务器与 1.6T 光模块配套指引，对中美算力产业链形成直接催化。',
      entity_id: 'e_nvda'
    },
    {
      id: 'cal_us_core_pce',
      title: '美国核心 PCE 物价指数与初请失业金数据',
      offsetDays: 9,
      event_time: '20:30',
      market: 'US',
      category: 'macro',
      importance: 3,
      summary: '美联储最关注的通胀锚定指标，验证核心通胀回落斜率与后续降息路径预期。',
      entity_id: 'org_fed'
    },
    {
      id: 'cal_cn_ndrc_briefing',
      title: '国家发改委与工信部月度产业政策例行吹风会',
      offsetDays: 12,
      event_time: '10:00',
      market: 'CN',
      category: 'policy',
      importance: 2,
      summary: '解读新质生产力、设备更新以旧换新及光伏/半导体等重点行业产能治理最新配套细则。',
      entity_id: 'org_ndrc'
    }
  ];
}

/**
 * Idempotently populate sources, multi-market entities, aliases, relations, and default watchlists.
 */
export function seedDatabase(store) {
  const { db } = store;
  const ts = nowIso();

  const sources = readJson('data/sources.json');
  const seedEntities = readJson('data/seed-entities.json');

  db.exec('BEGIN;');
  try {
    const upsertSource = db.prepare(`
      INSERT INTO sources (id, name, market, tier, kind, access_level, url, rate_ms, compliance_note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        market = excluded.market,
        tier = excluded.tier,
        kind = excluded.kind,
        access_level = excluded.access_level,
        url = excluded.url,
        rate_ms = excluded.rate_ms,
        compliance_note = excluded.compliance_note
    `);

    for (const s of sources) {
      upsertSource.run(
        s.id,
        s.name,
        s.market || 'CN',
        s.tier,
        s.kind,
        s.access_level || 'A',
        s.url,
        s.rate_ms || 3000,
        s.compliance_note || '',
        ts
      );
    }

    const upsertEntity = db.prepare(`
      INSERT INTO entities (id, kind, market, name, code, industry, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        code = excluded.code,
        industry = excluded.industry,
        market = excluded.market
    `);

    const upsertAlias = db.prepare(`
      INSERT INTO entity_aliases (entity_id, alias, kind)
      VALUES (?, ?, ?)
      ON CONFLICT(entity_id, alias) DO NOTHING
    `);

    for (const e of seedEntities.entities) {
      upsertEntity.run(e.id, e.kind, e.market || 'CN', e.name, e.code || null, e.industry || null, ts);
      upsertAlias.run(e.id, e.name, 'short');
      if (e.code) upsertAlias.run(e.id, e.code, 'code');
      for (const alias of e.aliases || []) {
        upsertAlias.run(e.id, alias, 'alias');
      }
    }

    const upsertRel = db.prepare(`
      INSERT INTO entity_relations (src_id, dst_id, rel_type, note, confirmed)
      VALUES (?, ?, ?, ?, 1)
      ON CONFLICT(src_id, dst_id, rel_type) DO UPDATE SET note = excluded.note
    `);
    for (const r of seedEntities.relations || []) {
      upsertRel.run(r.src_id, r.dst_id, r.rel_type, r.note || '');
    }

    const upsertWl = db.prepare(`
      INSERT INTO watch_lists (id, name, sort_order, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order
    `);
    const upsertWlItem = db.prepare(`
      INSERT INTO watch_items (list_id, entity_id, weight, created_at)
      VALUES (?, ?, 1.0, ?)
      ON CONFLICT(list_id, entity_id) DO NOTHING
    `);

    (seedEntities.watchLists || []).forEach((wl, idx) => {
      upsertWl.run(wl.id, wl.name, idx, ts);
      for (const entityId of wl.items || []) {
        upsertWlItem.run(wl.id, entityId, ts);
      }
    });

    // Idempotently seed built-in cross-market financial calendar items only when calendar_items is empty
    const calCountRow = db.prepare('SELECT COUNT(*) AS c FROM calendar_items').get();
    if (Number(calCountRow?.c || 0) === 0) {
      const insertCal = db.prepare(`
        INSERT OR IGNORE INTO calendar_items (
          id, title, event_date, event_time, market, category, importance, summary, entity_id, is_custom, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      `);
      for (const item of buildDefaultCalendarItems()) {
        insertCal.run(
          item.id,
          item.title,
          formatOffsetDate(item.offsetDays),
          item.event_time,
          item.market,
          item.category,
          item.importance,
          item.summary,
          item.entity_id || null,
          ts
        );
      }
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return {
    sourcesCount: db.prepare('SELECT COUNT(*) AS c FROM sources').get().c,
    entitiesCount: db.prepare('SELECT COUNT(*) AS c FROM entities').get().c,
    aliasesCount: db.prepare('SELECT COUNT(*) AS c FROM entity_aliases').get().c,
    watchListsCount: db.prepare('SELECT COUNT(*) AS c FROM watch_lists').get().c,
    calendarCount: db.prepare('SELECT COUNT(*) AS c FROM calendar_items').get().c
  };
}
