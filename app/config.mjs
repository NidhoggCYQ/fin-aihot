import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Load simple KEY=VALUE pairs from .env if present (zero external dependency).
 */
export function loadDotEnv(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function resolveConfig(overrides = {}) {
  loadDotEnv();
  const dataDir = path.resolve(
    ROOT_DIR,
    overrides.dataDir || process.env.FINHOT_DATA_DIR || '.local'
  );
  return {
    rootDir: ROOT_DIR,
    dataDir,
    dbPath: overrides.dbPath || path.join(dataDir, 'finhot.db'),
    snapshotsDir: path.join(dataDir, 'snapshots'),
    exportsDir: path.join(dataDir, 'exports'),
    host: overrides.host || process.env.FINHOT_HOST || '127.0.0.1',
    port: Number(overrides.port ?? process.env.FINHOT_PORT ?? 3210),
    publicReadonly: (overrides.publicReadonly ?? process.env.FINHOT_PUBLIC_READONLY) === '1',
    adminToken: overrides.adminToken ?? process.env.FINHOT_ADMIN_TOKEN ?? '',
    llm: {
      baseUrl: overrides.llmBaseUrl ?? process.env.LLM_BASE_URL ?? 'https://api.deepseek.com/v1',
      apiKey: overrides.llmApiKey ?? process.env.LLM_API_KEY ?? '',
      modelFast: overrides.llmModelFast ?? process.env.LLM_MODEL_FAST ?? 'deepseek-chat',
      modelMain: overrides.llmModelMain ?? process.env.LLM_MODEL_MAIN ?? 'deepseek-chat',
      modelEmbed: overrides.llmModelEmbed ?? process.env.LLM_MODEL_EMBED ?? ''
    }
  };
}
