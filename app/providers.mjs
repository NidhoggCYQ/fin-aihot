import { newId, nowIso } from './store.mjs';

/**
 * Known preset profiles for popular OpenAI-compatible LLM providers.
 * Users can pick any preset or enter any custom OpenAI-compatible endpoint.
 */
export const PROVIDER_PRESETS = [
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    modelFast: 'deepseek-chat',
    modelMain: 'deepseek-chat',
    modelEmbed: ''
  },
  {
    id: 'dashscope',
    name: '阿里百炼 (通义千问 Qwen)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelFast: 'qwen-flash',
    modelMain: 'qwen-plus',
    modelEmbed: 'text-embedding-v4'
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    modelFast: 'Qwen/Qwen2.5-7B-Instruct',
    modelMain: 'deepseek-ai/DeepSeek-V3',
    modelEmbed: 'BAAI/bge-m3'
  },
  {
    id: 'openai',
    name: 'OpenAI / 通用中转',
    baseUrl: 'https://api.openai.com/v1',
    modelFast: 'gpt-4o-mini',
    modelMain: 'gpt-4o',
    modelEmbed: 'text-embedding-3-small'
  },
  {
    id: 'ollama',
    name: 'Ollama 本地模型',
    baseUrl: 'http://127.0.0.1:11434/v1',
    modelFast: 'qwen2.5:7b',
    modelMain: 'qwen2.5:14b',
    modelEmbed: 'nomic-embed-text'
  }
];

/**
 * Extract JSON object/array from LLM markdown response resiliently.
 */
export function extractJson(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('Empty model response');
  }
  const trimmed = rawText.trim();
  // Strip ```json ... ``` fences if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    // Try locating outermost { ... } or [ ... ]
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    const firstBracket = candidate.indexOf('[');
    const lastBracket = candidate.lastIndexOf(']');
    if (firstBracket !== -1 && lastBracket > firstBracket) {
      return JSON.parse(candidate.slice(firstBracket, lastBracket + 1));
    }
    throw new Error(`Failed to parse JSON from model output: ${trimmed.slice(0, 160)}`);
  }
}

/**
 * Deterministic 256-dim character bi/tri-gram feature hashing embedding.
 * Ensures clustering works out of the box even with providers like DeepSeek
 * that do not expose an /embeddings endpoint, or when running offline.
 */
export function localHashEmbed(text, dims = 256) {
  const vec = new Float32Array(dims);
  const clean = String(text || '')
    .toLowerCase()
    .replace(/\s+/g, '');
  if (!clean) return vec;

  for (let n = 2; n <= 3; n++) {
    for (let i = 0; i <= clean.length - n; i++) {
      const gram = clean.slice(i, i + n);
      let h = 2166136261;
      for (let j = 0; j < gram.length; j++) {
        h ^= gram.charCodeAt(j);
        h = Math.imul(h, 16777619);
      }
      const idx = (h >>> 0) % dims;
      const sign = (h & 1) === 0 ? 1 : -1;
      vec[idx] += sign * (n === 3 ? 1.25 : 1.0);
    }
  }

  let norm = 0;
  for (let i = 0; i < dims; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < dims; i++) vec[i] /= norm;
  }
  return vec;
}

export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

export function createProviders({ store, defaultLlm, fetchImpl = globalThis.fetch }) {
  function getActiveConfig() {
    const saved = store.getSetting('llm', {});
    return {
      baseUrl: (saved.baseUrl || defaultLlm.baseUrl || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
      apiKey: saved.apiKey || defaultLlm.apiKey || '',
      modelFast: saved.modelFast || defaultLlm.modelFast || 'deepseek-chat',
      modelMain: saved.modelMain || defaultLlm.modelMain || 'deepseek-chat',
      modelEmbed: saved.modelEmbed ?? defaultLlm.modelEmbed ?? ''
    };
  }

  function recordCall({ stage, provider, model, promptTokens = 0, completionTokens = 0, latencyMs = 0, status, errorMessage = null }) {
    store.db.prepare(`
      INSERT INTO model_calls (id, stage, provider, model, prompt_tokens, completion_tokens, latency_ms, status, error_message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      newId('mc'),
      stage,
      provider,
      model,
      promptTokens,
      completionTokens,
      latencyMs,
      status,
      errorMessage,
      nowIso()
    );
  }

  async function chat({ stage = 'general', tier = 'main', messages, jsonMode = false, temperature = 0.1 }) {
    const cfg = getActiveConfig();
    if (!cfg.apiKey && !cfg.baseUrl.includes('11434')) {
      throw Object.assign(new Error('LLM_API_KEY_NOT_CONFIGURED'), { code: 'NO_API_KEY' });
    }
    const model = tier === 'fast' ? cfg.modelFast : cfg.modelMain;
    const url = `${cfg.baseUrl}/chat/completions`;
    const body = {
      model,
      messages,
      temperature
    };
    if (jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    const started = Date.now();
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
        const res = await fetchImpl(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(45000)
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
        }
        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content ?? '';
        const latencyMs = Date.now() - started;
        recordCall({
          stage,
          provider: cfg.baseUrl,
          model,
          promptTokens: data?.usage?.prompt_tokens ?? 0,
          completionTokens: data?.usage?.completion_tokens ?? 0,
          latencyMs,
          status: 'ok'
        });
        return jsonMode ? extractJson(content) : content;
      } catch (err) {
        lastErr = err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    }
    recordCall({
      stage,
      provider: cfg.baseUrl,
      model,
      latencyMs: Date.now() - started,
      status: 'error',
      errorMessage: String(lastErr?.message || lastErr)
    });
    throw lastErr;
  }

  async function embed(text, { stage = 'embed' } = {}) {
    const cfg = getActiveConfig();
    if (!cfg.modelEmbed || (!cfg.apiKey && !cfg.baseUrl.includes('11434'))) {
      return localHashEmbed(text);
    }
    const started = Date.now();
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
      const res = await fetchImpl(`${cfg.baseUrl}/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: cfg.modelEmbed, input: text }),
        signal: AbortSignal.timeout(20000)
      });
      if (!res.ok) throw new Error(`Embed HTTP ${res.status}`);
      const data = await res.json();
      const arr = data?.data?.[0]?.embedding;
      if (!Array.isArray(arr)) throw new Error('Invalid embedding payload');
      recordCall({
        stage,
        provider: cfg.baseUrl,
        model: cfg.modelEmbed,
        promptTokens: data?.usage?.prompt_tokens ?? 0,
        latencyMs: Date.now() - started,
        status: 'ok'
      });
      return Float32Array.from(arr);
    } catch {
      return localHashEmbed(text);
    }
  }

  function isConfigured() {
    const cfg = getActiveConfig();
    return Boolean(cfg.apiKey || cfg.baseUrl.includes('11434'));
  }

  return {
    presets: PROVIDER_PRESETS,
    getActiveConfig,
    isConfigured,
    chat,
    embed
  };
}
