import { ingestDemoFixtures, ingestExtendedFixtures, runLiveCollect } from './collect.mjs';
import { runDedupStage } from './dedup.mjs';
import { runScreenStage } from './screen.mjs';
import { runEntitiesStage } from './entities.mjs';
import { runClusterStage } from './cluster.mjs';
import { runUnderstandAndVerifyStage } from './understand.mjs';
import { runImpactAndRankStage } from './impact.mjs';

/**
 * Execute the full 8-stage idempotent pipeline with progress callback for SSE streaming.
 */
export async function runFullPipeline({
  store,
  snapshotsDir,
  providers,
  mode = 'demo', // 'demo' | 'extended' | 'live' | 'process_only'
  useLlm = true,
  onProgress = () => {}
}) {
  const startedAt = Date.now();
  const report = {};

  if (mode === 'demo') {
    onProgress({ stage: 'collect', message: '正在导入跨市场多源演示样本并生成不可变原文快照…' });
    report.collect = ingestDemoFixtures({ store, snapshotsDir });
  } else if (mode === 'extended') {
    onProgress({ stage: 'collect', message: '正在导入跨市场新赛道深度扩展样本并生成不可变原文快照…' });
    report.collect = ingestExtendedFixtures({ store, snapshotsDir });
  } else if (mode === 'live') {
    onProgress({ stage: 'collect', message: '正在向公开财经信源执行限速增量采集…' });
    report.collect = await runLiveCollect({ store, snapshotsDir });
  }

  onProgress({ stage: 'dedup', message: '正在执行 URL 规范化与 64 位 SimHash 近似去重…' });
  report.dedup = runDedupStage(store);

  onProgress({ stage: 'screen', message: '正在执行金融相关性初筛与噪音过滤…' });
  report.screen = await runScreenStage({ store, snapshotsDir, providers, useLlm });

  onProgress({ stage: 'entities', message: '正在运行 Aho-Corasick 自动机召回跨市场证券与机构实体…' });
  report.entities = runEntitiesStage({ store, snapshotsDir });

  onProgress({ stage: 'cluster', message: '正在执行 72h 窗口增量聚簇（应用主体不相交硬约束）…' });
  report.cluster = await runClusterStage({ store, snapshotsDir, providers });

  onProgress({ stage: 'understand', message: '正在提炼事件结论并通过逐字证据闸门校验…' });
  report.understand = await runUnderstandAndVerifyStage({ store, snapshotsDir, providers, useLlm });

  onProgress({ stage: 'impact', message: '正在推导多空影响链并计算 AIHOT 实时热度…' });
  report.impact = runImpactAndRankStage({ store });

  report.durationMs = Date.now() - startedAt;
  onProgress({ stage: 'done', message: `全流水线执行完成 (${report.durationMs}ms)`, report });
  return report;
}

/**
 * Losslessly re-run screening, entity recognition, clustering, understanding, and impact ranking
 * across all previously downloaded canonical documents without deleting any documents or snapshots.
 */
export async function reclusterAllDocuments({
  store,
  snapshotsDir,
  providers,
  useLlm = false,
  onProgress = () => {}
}) {
  const startedAt = Date.now();
  const { db } = store;

  onProgress({ stage: 'recluster_reset', message: '正在无损重置历史文档状态并清理派生聚簇与结论表…' });

  let resetDocs = 0;
  db.exec('BEGIN;');
  try {
    // Clear derived analysis tables in FK-safe order; preserve documents, snapshots, entities, sources, watchlists, drafts
    db.exec('DELETE FROM evidence;');
    db.exec('DELETE FROM impacts;');
    db.exec('DELETE FROM claims;');
    db.exec('DELETE FROM event_documents;');
    db.exec('DELETE FROM events;');
    db.exec('DELETE FROM mentions;');
    db.exec('DELETE FROM review_queue;');

    const info = db.prepare(`
      UPDATE documents
      SET stage = 'deduped', screen_score = NULL, screen_label = NULL, embedding = NULL
      WHERE is_canonical = 1 AND stage != 'archived'
    `).run();
    resetDocs = Number(info?.changes || 0);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const report = { resetDocs };

  onProgress({ stage: 'screen', message: `正在按新规则重筛 ${resetDocs} 篇历史原文档…` });
  report.screen = await runScreenStage({ store, snapshotsDir, providers, useLlm });

  onProgress({ stage: 'entities', message: '正在应用 150+ 跨市场词典与保荐券商防误聚规则重抽实体…' });
  report.entities = runEntitiesStage({ store, snapshotsDir });

  onProgress({ stage: 'cluster', message: '正在执行主体不相交硬约束增量聚簇…' });
  report.cluster = await runClusterStage({ store, snapshotsDir, providers });

  onProgress({ stage: 'understand', message: '正在重新提炼事件结论并通过逐字证据闸门校验…' });
  report.understand = await runUnderstandAndVerifyStage({ store, snapshotsDir, providers, useLlm });

  onProgress({ stage: 'impact', message: '正在重新推导产业链 1 跳影响并计算 AIHOT 热度…' });
  report.impact = runImpactAndRankStage({ store });

  report.durationMs = Date.now() - startedAt;
  onProgress({ stage: 'done', message: `历史文档无损重聚完成 (${report.durationMs}ms)`, report });
  return report;
}
