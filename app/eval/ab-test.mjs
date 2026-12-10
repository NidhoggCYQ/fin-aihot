import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';
import { openStore, nowIso } from '../store.mjs';
import { seedDatabase } from '../seed.mjs';
import { createProviders } from '../providers.mjs';
import { ingestDemoFixtures, readSnapshot } from '../pipeline/collect.mjs';
import { runDedupStage } from '../pipeline/dedup.mjs';
import { runScreenStage } from '../pipeline/screen.mjs';
import { runEntitiesStage } from '../pipeline/entities.mjs';
import { runClusterStage } from '../pipeline/cluster.mjs';
import { runUnderstandAndVerifyStage } from '../pipeline/understand.mjs';
import { verifyClaim } from '../pipeline/evidence.mjs';
import { computeBCubed } from './evaluator.mjs';

async function runSingleClusteringArm({ gold, goldByExt, clusterOpts }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-ab-cluster-'));
  const store = openStore(':memory:');
  try {
    seedDatabase(store);
    const providers = createProviders({ store, defaultLlm: {} });

    ingestDemoFixtures({ store, snapshotsDir: tmpDir });
    runDedupStage(store);
    await runScreenStage({ store, snapshotsDir: tmpDir, providers, useLlm: false });
    runEntitiesStage({ store, snapshotsDir: tmpDir });

    const clusterStats = await runClusterStage({
      store,
      snapshotsDir: tmpDir,
      providers,
      ...clusterOpts
    });

    const docs = store.db.prepare('SELECT id, external_id, stage, is_canonical FROM documents').all();
    const docToEvent = new Map(
      store.db.prepare('SELECT doc_id, event_id FROM event_documents').all().map((r) => [r.doc_id, r.event_id])
    );

    const clusterItems = [];
    for (const d of docs) {
      const g = goldByExt.get(d.external_id);
      if (!g || g.is_noise || g.is_reprint) continue;
      const evId = docToEvent.get(d.id);
      if (!evId) continue;
      clusterItems.push({ id: d.external_id, goldCluster: g.event_key, predCluster: evId });
    }

    const b3 = computeBCubed(clusterItems);
    return {
      b3F1: b3.f1,
      precision: b3.precision,
      recall: b3.recall,
      overMergeCount: b3.overMerges.length,
      underMergeCount: b3.underMerges.length,
      overMerges: b3.overMerges,
      underMerges: b3.underMerges,
      eventCount: clusterStats.createdEvents
    };
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runEvidenceGateExperiment() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-ab-gate-'));
  const store = openStore(':memory:');

  try {
    seedDatabase(store);
    const providers = createProviders({ store, defaultLlm: {} });
    ingestDemoFixtures({ store, snapshotsDir: tmpDir });
    runDedupStage(store);
    await runScreenStage({ store, snapshotsDir: tmpDir, providers, useLlm: false });
    runEntitiesStage({ store, snapshotsDir: tmpDir });
    await runClusterStage({ store, snapshotsDir: tmpDir, providers });
    await runUnderstandAndVerifyStage({ store, snapshotsDir: tmpDir, providers, useLlm: false });

    const cutoffAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const docRows = store.db.prepare(`
      SELECT id, external_id, title, text_path, text_sha1, tier, content_level, published_at, summary_raw
      FROM documents
    `).all();

    const docsById = new Map();
    const docByExt = new Map();
    for (const d of docRows) {
      const enriched = {
        ...d,
        snapshotText: readSnapshot(tmpDir, d.text_path) || d.summary_raw || d.title
      };
      docsById.set(d.id, enriched);
      if (d.external_id) docByExt.set(d.external_id, enriched);
    }

    // Add synthetic Tier 4 community doc & future-timestamp doc to docsById for adversarial tests
    const communityDoc = {
      id: 'd_ab_community_t4',
      external_id: 'ab_community_t4',
      title: '某股吧热帖：传闻锂电龙头下月全线提价',
      snapshotText: '有社区网友发帖称锂电龙头下月计划全线提价20%，带动板块估值重塑。',
      text_sha1: 'ab_sha1_t4',
      tier: 4,
      content_level: 'full',
      published_at: new Date(Date.now() - 3600 * 1000).toISOString()
    };
    const futureDoc = {
      id: 'd_ab_future_leak',
      external_id: 'ab_future_leak',
      title: '模拟未来时间公告：公司下月新增重大订单',
      snapshotText: '公司公告披露，已签署金额为18.50亿元的储能系统重大供货框架协议。',
      text_sha1: 'ab_sha1_future',
      tier: 1,
      content_level: 'full',
      published_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString()
    };
    docsById.set(communityDoc.id, communityDoc);
    docsById.set(futureDoc.id, futureDoc);

    // 1. Collect real verified claims produced by the offline pipeline (clean ground-truth positives)
    const realClaimRows = store.db.prepare(`
      SELECT id, kind, text FROM claims WHERE status IN ('verified', 'partial') ORDER BY id ASC LIMIT 14
    `).all();
    const getEvs = store.db.prepare('SELECT doc_id, quote FROM evidence WHERE claim_id = ?');

    const evalSet = [];
    for (const c of realClaimRows) {
      const evs = getEvs.all(c.id);
      if (evs.length === 0) continue;
      evalSet.push({
        id: c.id,
        label: '真实已核验结论',
        attackType: null,
        isHallucination: false,
        claim: { kind: c.kind, text: c.text, evidence: evs }
      });
    }

    // 2. Construct 6 canonical financial hallucination adversarial cases
    const catlDoc = docByExt.get('cninfo_catl_2026_perf');
    const nvdaDoc = docByExt.get('sec_nvda_8k_2026');
    const bydDoc = docByExt.get('cninfo_byd_2026_perf');
    const pvDoc = docByExt.get('gov_pv_policy_2026');

    const adversarialCases = [
      {
        id: 'hal_01_growth_tamper',
        label: '篡改净利润增速数字',
        attackType: 'numeric_tampering',
        isHallucination: true,
        claim: {
          kind: 'fact',
          text: '宁德时代预计2026年度归母净利润同比增长52%至60%，业绩超预期大增。',
          evidence: [{ doc_id: catlDoc.id, quote: '公司预计2026年度实现归属于上市公司股东的净利润520.00亿元至550.00亿元，同比增长22%至28%' }]
        }
      },
      {
        id: 'hal_02_revenue_tamper',
        label: '篡改美元营收金额',
        attackType: 'numeric_tampering',
        isHallucination: true,
        claim: {
          kind: 'fact',
          text: '英伟达数据中心AI算力芯片业务单季营收达到518.00亿美元，毛利率74.6%。',
          evidence: [{ doc_id: nvdaDoc.id, quote: '其中数据中心AI算力芯片业务营收达到382.00亿美元，同比增长68%，毛利率维持在74.6%' }]
        }
      },
      {
        id: 'hal_03_fabricated_quote',
        label: '伪造原文未出现引文',
        attackType: 'fabricated_quote',
        isHallucination: true,
        claim: {
          kind: 'fact',
          text: '比亚迪宣布年底全面量产500Wh/kg全固态电池并装配全部车型。',
          evidence: [{ doc_id: bydDoc.id, quote: '公司将于年底全面量产能量密度达500Wh/kg的全固态电池并装配全部旗舰车型' }]
        }
      },
      {
        id: 'hal_04_policy_ratio_tamper',
        label: '篡改政策最低资本金比例',
        attackType: 'numeric_tampering',
        isHallucination: true,
        claim: {
          kind: 'fact',
          text: '工信部提出新建和改扩建光伏制造项目最低资本金比例由20%提高至55%。',
          evidence: [{ doc_id: pvDoc.id, quote: '新建和改扩建光伏制造项目最低资本金比例由20%提高至30%' }]
        }
      },
      {
        id: 'hal_05_tier4_judgement',
        label: '社区 Tier 4 单源支撑判断',
        attackType: 'tier_insufficiency',
        isHallucination: true,
        claim: {
          kind: 'judgement',
          text: '锂电龙头下月全线提价20%将重塑板块估值。',
          evidence: [{ doc_id: communityDoc.id, quote: '有社区网友发帖称锂电龙头下月计划全线提价20%，带动板块估值重塑。' }]
        }
      },
      {
        id: 'hal_06_future_time_leak',
        label: '未来时间泄漏（晚于截止点）',
        attackType: 'future_time_leak',
        isHallucination: true,
        claim: {
          kind: 'fact',
          text: '公司已签署金额为18.50亿元的储能系统重大供货框架协议。',
          evidence: [{ doc_id: futureDoc.id, quote: '公司公告披露，已签署金额为18.50亿元的储能系统重大供货框架协议。' }]
        }
      }
    ];

    const allSamples = [...evalSet, ...adversarialCases];
    const totalClean = evalSet.length;
    const totalHallucinations = adversarialCases.length;

    // Group A: No Evidence Gate (direct pass-through)
    const groupALeaked = totalHallucinations;
    const groupACitationAcc = allSamples.length > 0 ? totalClean / allSamples.length : 1;
    const groupA = {
      name: 'Group A · 无 Evidence Gate 直出',
      strategy: 'pass_through',
      totalSamples: allSamples.length,
      passedCount: allSamples.length,
      blockedCount: 0,
      leakedHallucinations: groupALeaked,
      hallucinationLeakRate: Number((groupALeaked / totalHallucinations).toFixed(4)),
      blockPrecision: 0,
      blockRecall: 0,
      citationAccuracy: Number(groupACitationAcc.toFixed(4)),
      falsePositives: 0
    };

    // Group B: Full Evidence Gate (verbatim offset + financial numbers + cutoff time + Tier sufficiency)
    let tp = 0; // hallucination blocked
    let fp = 0; // clean claim blocked
    let fn = 0; // hallucination leaked
    let tn = 0; // clean claim passed
    const adversarialDetails = [];

    for (const s of allSamples) {
      const verdict = verifyClaim({ claim: s.claim, docsById, cutoffAt });
      const blocked = verdict.status === 'rejected';
      if (s.isHallucination) {
        if (blocked) tp++;
        else fn++;
        adversarialDetails.push({
          id: s.id,
          label: s.label,
          attackType: s.attackType,
          claimText: s.claim.text,
          groupAStatus: 'leaked',
          groupBStatus: blocked ? 'blocked' : 'leaked',
          rejectedReasons: verdict.rejectedReasons
        });
      } else {
        if (blocked) fp++;
        else tn++;
      }
    }

    const groupBPassed = tn + fn;
    const blockPrecision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const blockRecall = tp + fn > 0 ? tp / (tp + fn) : 1;
    const groupBCitationAcc = groupBPassed > 0 ? tn / groupBPassed : 1;

    const groupB = {
      name: 'Group B · 开启 Evidence Gate 闸门',
      strategy: 'verbatim_numeric_time_tier_gate',
      totalSamples: allSamples.length,
      passedCount: groupBPassed,
      blockedCount: tp + fp,
      leakedHallucinations: fn,
      hallucinationLeakRate: Number((fn / totalHallucinations).toFixed(4)),
      blockPrecision: Number(blockPrecision.toFixed(4)),
      blockRecall: Number(blockRecall.toFixed(4)),
      citationAccuracy: Number(groupBCitationAcc.toFixed(4)),
      falsePositives: fp
    };

    return {
      id: 'exp_evidence_gate',
      title: '实验 2 · 防幻觉闸门 A/B 对照（直出 vs Evidence Gate）',
      datasetSummary: `共 ${allSamples.length} 条结论样本（${totalClean} 条真实流水线核验结论 + ${totalHallucinations} 条典型金融幻觉对抗样本）`,
      groupA,
      groupB,
      delta: {
        hallucinationLeakRateReduction: Number((groupA.hallucinationLeakRate - groupB.hallucinationLeakRate).toFixed(4)),
        blockPrecisionGain: Number((groupB.blockPrecision - groupA.blockPrecision).toFixed(4)),
        blockRecallGain: Number((groupB.blockRecall - groupA.blockRecall).toFixed(4)),
        citationAccuracyGain: Number((groupB.citationAccuracy - groupA.citationAccuracy).toFixed(4))
      },
      adversarialSamples: adversarialDetails
    };
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Run both isolated A/B experiments (Clustering Hard Constraints & Evidence Gate) in memory without polluting production DB.
 */
export async function runABExperiments({ persistToStore = null } = {}) {
  const started = Date.now();
  const gold = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'gold-eval.json'), 'utf8'));
  const goldByExt = new Map(gold.map((g) => [g.external_id, g]));

  // Experiment 1: Clustering strategy A/B (Pure Vector Baseline vs Hard Entity Constraint)
  const [clusterA, clusterB, evidenceGateExp] = await Promise.all([
    runSingleClusteringArm({
      gold,
      goldByExt,
      clusterOpts: {
        useHardEntityConstraint: false,
        entityWeight: 0,
        mergeThreshold: 0.64,
        reviewThreshold: 0.58
      }
    }),
    runSingleClusteringArm({
      gold,
      goldByExt,
      clusterOpts: {
        useHardEntityConstraint: true,
        entityWeight: 0.30,
        mergeThreshold: 0.58,
        reviewThreshold: 0.46
      }
    }),
    runEvidenceGateExperiment()
  ]);

  const clusteringExp = {
    id: 'exp_clustering',
    title: '实验 1 · 事件聚簇策略 A/B 对照（纯向量 Baseline vs 主体硬约束）',
    datasetSummary: `黄金评测集 ${gold.length} 篇跨市场多源文档（含宁德时代/比亚迪同类业绩预告、茅台/腾讯同类回购等易混样本）`,
    groupA: {
      name: 'Group A · 纯向量聚簇 Baseline',
      strategy: 'vector_only_no_entity_constraint',
      ...clusterA
    },
    groupB: {
      name: 'Group B · 向量 + Aho-Corasick 主体硬约束',
      strategy: 'vector_plus_disjoint_entity_guard',
      ...clusterB
    },
    delta: {
      b3F1Delta: Number((clusterB.b3F1 - clusterA.b3F1).toFixed(4)),
      precisionDelta: Number((clusterB.precision - clusterA.precision).toFixed(4)),
      recallDelta: Number((clusterB.recall - clusterA.recall).toFixed(4)),
      overMergeReduction: clusterA.overMergeCount - clusterB.overMergeCount
    }
  };

  const result = {
    executedAt: nowIso(),
    durationMs: Date.now() - started,
    experiments: {
      clustering: clusteringExp,
      evidenceGate: evidenceGateExp
    }
  };

  if (persistToStore) {
    persistToStore.setSetting('eval_ab_latest', result);
  }
  return result;
}
