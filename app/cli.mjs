import { resolveConfig } from './config.mjs';
import { openStore } from './store.mjs';
import { seedDatabase } from './seed.mjs';
import { createProviders } from './providers.mjs';
import { runFullPipeline } from './pipeline/runner.mjs';
import { generateBriefing } from './content/briefing.mjs';
import { runBenchmarkEvaluation } from './eval/evaluator.mjs';
import { runABExperiments } from './eval/ab-test.mjs';

const cmd = process.argv[2] || 'seed';
const cfg = resolveConfig();
const store = openStore(cfg.dbPath);

try {
  seedDatabase(store);
  const providers = createProviders({ store, defaultLlm: cfg.llm });

  if (cmd === 'seed') {
    const counts = {
      sources: store.db.prepare('SELECT COUNT(*) AS c FROM sources').get().c,
      entities: store.db.prepare('SELECT COUNT(*) AS c FROM entities').get().c,
      watchLists: store.db.prepare('SELECT COUNT(*) AS c FROM watch_lists').get().c
    };
    console.log('[金融 AI HOT] Seed 完成:', counts);
  } else if (cmd === 'demo') {
    const report = await runFullPipeline({
      store,
      snapshotsDir: cfg.snapshotsDir,
      providers,
      mode: 'demo',
      useLlm: false,
      onProgress: (p) => console.log(`  [${p.stage}] ${p.message}`)
    });
    const brief = generateBriefing({ store });
    const evalRes = await runBenchmarkEvaluation({ persistToStore: store });
    const abRes = await runABExperiments({ persistToStore: store });
    console.log('[金融 AI HOT] 演示数据、早报与评估初始化完成:', {
      eventsCreated: report.cluster.createdEvents,
      mergedDocs: report.cluster.mergedDocs,
      verifiedClaims: report.understand.verifiedClaims,
      briefingSentences: brief.stats.sentenceCount,
      evalMetrics: evalRes.metrics,
      abClusterB3F1Delta: abRes.experiments.clustering.delta.b3F1Delta,
      abGateLeakReduction: abRes.experiments.evidenceGate.delta.hallucinationLeakRateReduction
    });
  } else if (cmd === 'collect') {
    const report = await runFullPipeline({
      store,
      snapshotsDir: cfg.snapshotsDir,
      providers,
      mode: 'live',
      useLlm: providers.isConfigured(),
      onProgress: (p) => console.log(`  [${p.stage}] ${p.message}`)
    });
    console.log('[金融 AI HOT] 实时采集与处理完成:', report);
  } else if (cmd === 'eval') {
    const evalRes = await runBenchmarkEvaluation({ persistToStore: store });
    console.log('[金融 AI HOT] 基准量化评估报告:');
    console.log(JSON.stringify(evalRes, null, 2));
  } else if (cmd === 'ab') {
    const abRes = await runABExperiments({ persistToStore: store });
    console.log('[金融 AI HOT] 策略 A/B 对照实验报告:');
    console.log(JSON.stringify(abRes, null, 2));
  } else {
    console.error(`Unknown CLI command: ${cmd}. Supported: seed | demo | collect | eval | ab`);
    process.exitCode = 1;
  }
} finally {
  store.close();
}
