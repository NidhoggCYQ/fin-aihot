import { COMPLIANCE_DISCLAIMER } from './compliance.mjs';

/**
 * Mask the secret token at the tail of a Feishu / WeCom webhook URL for safe display.
 */
export function maskWebhookUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const keyParam = parsed.searchParams.get('key');
    if (keyParam) {
      const masked = keyParam.length <= 8
        ? '****'
        : `${keyParam.slice(0, 4)}****${keyParam.slice(-4)}`;
      parsed.searchParams.set('key', masked);
      return parsed.toString();
    }
    const segs = parsed.pathname.split('/');
    const last = segs[segs.length - 1] || '';
    if (last.length > 0) {
      segs[segs.length - 1] = last.length <= 8
        ? '****'
        : `${last.slice(0, 4)}****${last.slice(-4)}`;
      parsed.pathname = segs.join('/');
      return parsed.toString();
    }
    return `${parsed.origin}/****`;
  } catch {
    if (raw.length <= 12) return '****';
    return `${raw.slice(0, 12)}****${raw.slice(-4)}`;
  }
}

function extractCompactBody(markdown, maxChars = 2400) {
  const lines = String(markdown || '').split(/\r?\n/);
  const cleaned = [];
  for (const line of lines) {
    // Strip top-level duplicate H1 title and trailing disclaimer divider (re-added cleanly in footer)
    if (cleaned.length === 0 && line.startsWith('# ')) continue;
    if (line.includes(COMPLIANCE_DISCLAIMER)) continue;
    cleaned.push(line);
  }
  let body = cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (body.length > maxChars) {
    body = `${body.slice(0, maxChars - 24).trimEnd()}\n\n…（内容已精简，详见完整早报）`;
  }
  return body;
}

/**
 * Build provider-specific webhook payload for Feishu (interactive card) or WeCom (markdown).
 */
export function buildWebhookPayload({
  provider = 'feishu',
  title = '金融 AI HOT · 每日金融早报',
  markdown = '',
  stats = {},
  url = ''
} = {}) {
  const normProvider = provider === 'wecom' ? 'wecom' : 'feishu';
  const sentenceCount = Number(stats?.sentenceCount ?? 0);
  const verifiedSentences = Number(stats?.verifiedSentences ?? sentenceCount);
  const citationCount = Number(stats?.citationCount ?? 0);
  const eventCount = Number(stats?.eventCount ?? 0);
  const compliancePassed = stats?.compliancePassed !== false && Number(stats?.bannedWordCount ?? 0) === 0;
  const cutoffShort = stats?.cutoffShort || '';

  if (normProvider === 'wecom') {
    const body = extractCompactBody(markdown, 2200);
    const statusBadge = compliancePassed
      ? `<font color="info">已核验 ${verifiedSentences}/${sentenceCount} 句 · 证据引用 ${citationCount} 条 · 合规通过</font>`
      : `<font color="warning">核验 ${verifiedSentences}/${sentenceCount} 句 · 待人工复核</font>`;
    const parts = [
      `## ${title}`,
      `> ${statusBadge}${eventCount ? ` · 收录事件 ${eventCount} 个` : ''}${cutoffShort ? ` · 截止 ${cutoffShort}` : ''}`,
      '',
      body
    ];
    if (url) {
      parts.push('', `[查看完整证据早报](${url})`);
    }
    parts.push('', `> ${COMPLIANCE_DISCLAIMER}`);

    return {
      msgtype: 'markdown',
      markdown: {
        content: parts.join('\n')
      }
    };
  }

  // Default: Feishu custom bot interactive card
  const body = extractCompactBody(markdown, 2600);
  const statusLine = compliancePassed
    ? `**✅ 逐字证据核验通过** · 已核验 **${verifiedSentences}/${sentenceCount}** 句 · 证据引用 **${citationCount}** 条 · 收录事件 **${eventCount}** 个${cutoffShort ? ` · 截止 ${cutoffShort}` : ''}`
    : `**⚠️ 待人工复核** · 已核验 ${verifiedSentences}/${sentenceCount} 句 · 证据引用 ${citationCount} 条`;

  const elements = [
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: statusLine
      }
    },
    { tag: 'hr' },
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: body || '（暂无已核验事件摘要）'
      }
    }
  ];

  if (url) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '打开金融 AI HOT 查看原文证据' },
          type: 'primary',
          url
        }
      ]
    });
  }

  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: COMPLIANCE_DISCLAIMER
      }
    ]
  });

  return {
    msg_type: 'interactive',
    card: {
      config: {
        wide_screen_mode: true,
        enable_forward: true
      },
      header: {
        template: compliancePassed ? 'green' : 'orange',
        title: {
          tag: 'plain_text',
          content: title
        }
      },
      elements
    }
  };
}

/**
 * Push a generated briefing draft to Feishu or WeCom custom bot webhook.
 * Supports dryRun=true to preview the exact payload offline without sending HTTP traffic.
 */
export async function pushBriefingToWebhook({
  store = null,
  draft,
  provider = null,
  webhookUrl = null,
  dryRun = false,
  url = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000
} = {}) {
  if (!draft) throw new Error('draft is required');

  const savedCfg = store?.getSetting ? store.getSetting('webhook', {}) : {};
  const resolvedProvider = (provider || savedCfg?.provider || 'feishu') === 'wecom' ? 'wecom' : 'feishu';
  const resolvedUrl = String(webhookUrl ?? savedCfg?.url ?? '').trim();

  const stats = draft.stats || (draft.stats_json ? JSON.parse(draft.stats_json) : {});
  const payload = buildWebhookPayload({
    provider: resolvedProvider,
    title: draft.title || '金融 AI HOT · 每日金融早报',
    markdown: draft.markdown || '',
    stats,
    url
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      provider: resolvedProvider,
      webhookUrlMasked: maskWebhookUrl(resolvedUrl),
      hasUrl: Boolean(resolvedUrl),
      payload
    };
  }

  if (!resolvedUrl || !/^https?:\/\//i.test(resolvedUrl)) {
    return {
      ok: false,
      dryRun: false,
      provider: resolvedProvider,
      error: '未配置有效的 Webhook URL（需以 http:// 或 https:// 开头），请先在设置页保存或随请求传入 webhookUrl',
      payload
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      dryRun: false,
      provider: resolvedProvider,
      error: '当前运行环境不支持 fetch，无法发送 Webhook',
      payload
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(resolvedUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const rawText = await res.text();
    let remoteBody = rawText;
    try {
      remoteBody = rawText ? JSON.parse(rawText) : {};
    } catch {
      // keep raw string
    }

    const remoteOk =
      res.ok &&
      (typeof remoteBody !== 'object' ||
        remoteBody === null ||
        (resolvedProvider === 'feishu'
          ? (remoteBody.StatusCode === 0 || remoteBody.code === 0 || (remoteBody.StatusCode === undefined && remoteBody.code === undefined))
          : (remoteBody.errcode === 0 || remoteBody.errcode === undefined)));

    return {
      ok: remoteOk,
      dryRun: false,
      provider: resolvedProvider,
      status: res.status,
      webhookUrlMasked: maskWebhookUrl(resolvedUrl),
      response: remoteBody,
      payload,
      ...(remoteOk ? {} : { error: `Webhook 返回异常 (HTTP ${res.status})` })
    };
  } catch (err) {
    return {
      ok: false,
      dryRun: false,
      provider: resolvedProvider,
      webhookUrlMasked: maskWebhookUrl(resolvedUrl),
      error: `Webhook 推送请求失败：${err?.message || err}`,
      payload
    };
  } finally {
    clearTimeout(timer);
  }
}
