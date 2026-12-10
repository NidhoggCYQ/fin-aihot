import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';
import { openStore, nowIso } from '../store.mjs';
import { seedDatabase } from '../seed.mjs';
import { createProviders } from '../providers.mjs';
import { runFullPipeline } from '../pipeline/runner.mjs';
import { generateBriefing } from '../content/briefing.mjs';

/**
 * Compute B³ (B-cubed) Precision, Recall, and F1 for event clustering.
 */
export function computeBCubed(items) {
  // items: [{ id, goldCluster, predCluster }]
  if (items.length === 0) return { precision: 0, recall: 0, f1: 0, overMerges: [], underMerges: [] };

  const byGold = new Map();
  const byPred = new Map();
  for (const it of items) {
    if (!byGold.has(it.goldCluster)) byGold.set(it.goldCluster, new Set());
    byGold.get(it.goldCluster).add(it.id);
    if (!byPred.has(it.predCluster)) byPred.set(it.predCluster, new Set());
    byPred.get(it.predCluster).add(it.id);
  }

  let sumP = 0;
  let sumR = 0;
  for (const it of items) {
    const gSet = byGold.get(it.goldCluster);
    const pSet = byPred.get(it.predCluster);
    let inter = 0;
    for (const id of pSet) if (gSet.has(id)) inter++;
    sumP += inter / pSet.size;
    sumR += inter / gSet.size;
  }

  const precision = sumP / items.length;
  const recall = sumR / items.length;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  // Diagnostic error lists
  const overMerges = [];
  for (const [predId, docIds] of byPred.entries()) {
    const goldKeys = new Set(items.filter((x) => docIds.has(x.id)).map((x) => x.goldCluster));
    if (goldKeys.size > 1) {
      overMerges.push({ predCluster: predId, mixedGoldEvents: [...goldKeys] });
    }
  }
  const underMerges = [];
  for (const [goldKey, docIds] of byGold.entries()) {
    const predClusters = new Set(items.filter((x) => docIds.has(x.id)).map((x) => x.predCluster));
    if (predClusters.size > 1) {
      underMerges.push({ goldEvent: goldKey, splitInto: [...predClusters] });
    }
  }

  return {
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    overMerges,
    underMerges
  };
}

/**
 * Run isolated benchmark evaluation in memory without polluting production DB.
 */
export async function runBenchmarkEvaluation({ persistToStore = null } = {}) {
  const gold = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'gold-eval.json'), 'utf8'));
  const goldByExt = new Map(gold.map((g) => [g.external_id, g]));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finhot-eval-'));
  const evalStore = openStore(':memory:');

  try {
    seedDatabase(evalStore);
    const providers = createProviders({ store: evalStore, defaultLlm: {} });
    const started = Date.now();
    await runFullPipeline({
      store: evalStore,
      snapshotsDir: tmpDir,
      providers,
      mode: 'demo',
      useLlm: false
    });
    const brief = generateBriefing({ store: evalStore });
    const durationMs = Date.now() - started;

    // 1. Entity Extraction Micro P/R/F1 (subject/related roles)
    const docs = evalStore.db.prepare('SELECT id, external_id, stage, is_canonical, text_path FROM documents').all();
    const getMentions = evalStore.db.prepare(`
      SELECT entity_id FROM mentions WHERE doc_id = ? AND role IN ('subject', 'related')
    `);

    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const d of docs) {
      const g = goldByExt.get(d.external_id);
      if (!g || g.is_noise || g.is_reprint) continue;
      const goldSet = new Set(g.entities);
      const predSet = new Set(getMentions.all(d.id).map((m) => m.entity_id));
      for (const e of goldSet) {
        if (predSet.has(e)) tp++;
        else fn++;
      }
      for (const e of predSet) {
        if (!goldSet.has(e)) fp++;
      }
    }
    const entityPrecision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const entityRecall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const entityF1 = entityPrecision + entityRecall > 0
      ? (2 * entityPrecision * entityRecall) / (entityPrecision + entityRecall)
      : 0;

    // 2. Event Clustering B³-F1 (canonical non-noise docs)
    const docToEvent = new Map(
      evalStore.db.prepare('SELECT doc_id, event_id FROM event_documents').all().map((r) => [r.doc_id, r.event_id])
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

    // 3. Reprint Collapse & Noise Filter Accuracy
    const goldReprints = gold.filter((g) => g.is_reprint);
    const collapsedReprints = docs.filter((d) => goldByExt.get(d.external_id)?.is_reprint && d.is_canonical === 0).length;
    const goldNoise = gold.filter((g) => g.is_noise);
    const filteredNoise = docs.filter((d) => goldByExt.get(d.external_id)?.is_noise && d.stage === 'filtered').length;

    // 4. Evidence Verbatim Location Rate (MUST be 100%)
    const evRows = evalStore.db.prepare(`
      SELECT ev.quote, ev.start_offset, ev.end_offset, d.text_path
      FROM evidence ev
      JOIN documents d ON d.id = ev.doc_id
    `).all();
    let locatedOk = 0;
    for (const r of evRows) {
      const snap = fs.readFileSync(path.join(tmpDir, r.text_path), 'utf8');
      if (r.start_offset >= 0 && snap.slice(r.start_offset, r.end_offset) === r.quote) {
        locatedOk++;
      }
    }
    const citationAccuracy = evRows.length > 0 ? locatedOk / evRows.length : 1;

    // 5. Briefing Factuality & Compliance Pass Rate
    const briefingComplianceRate = brief.stats.sentenceCount > 0
      ? brief.stats.verifiedSentences / brief.stats.sentenceCount
      : 1;

    const result = {
      evaluatedAt: nowIso(),
      durationMs,
      sampleSize: gold.length,
      metrics: {
        entityF1: Number(entityF1.toFixed(4)),
        entityPrecision: Number(entityPrecision.toFixed(4)),
        entityRecall: Number(entityRecall.toFixed(4)),
        clusterBCubedF1: b3.f1,
        clusterPrecision: b3.precision,
        clusterRecall: b3.recall,
        reprintCollapseRate: goldReprints.length > 0 ? Number((collapsedReprints / goldReprints.length).toFixed(4)) : 1,
        noiseFilterRate: goldNoise.length > 0 ? Number((filteredNoise / goldNoise.length).toFixed(4)) : 1,
        citationAccuracy: Number(citationAccuracy.toFixed(4)),
        evidenceCount: evRows.length,
        briefingComplianceRate: Number(briefingComplianceRate.toFixed(4))
      },
      targets: {
        entityF1: 0.85,
        clusterBCubedF1: 0.85,
        citationAccuracy: 1.0,
        briefingComplianceRate: 0.95
      },
      diagnostics: {
        overMerges: b3.overMerges,
        underMerges: b3.underMerges
      }
    };

    if (persistToStore) {
      persistToStore.setSetting('eval_latest', result);
    }
    return result;
  } finally {
    evalStore.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
