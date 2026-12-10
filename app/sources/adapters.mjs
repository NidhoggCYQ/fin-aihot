/**
 * Multi-market public financial source adapters.
 * Strictly adheres to polite User-Agent, request timeout, and zero anti-bot bypass.
 */

const USER_AGENT = 'FinAIHOT/2.1 (+https://github.com/fin-aihot; Personal Financial Research Reader)';

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function toUtcIso(rawTime) {
  if (!rawTime) return { iso: new Date().toISOString(), quality: 'fetched' };
  const str = String(rawTime).trim();
  // Handle YYYY-MM-DD HH:mm:ss as Beijing Time (+08:00)
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(str)) {
    const normalized = str.replace(' ', 'T') + (str.length === 16 ? ':00' : '') + '+08:00';
    const d = new Date(normalized);
    if (!Number.isNaN(d.getTime())) return { iso: d.toISOString(), quality: 'declared' };
  }
  if (/^\d{10,13}$/.test(str)) {
    const ms = str.length === 10 ? Number(str) * 1000 : Number(str);
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return { iso: d.toISOString(), quality: 'declared' };
  }
  const d = new Date(str);
  if (!Number.isNaN(d.getTime())) return { iso: d.toISOString(), quality: 'declared' };
  return { iso: new Date().toISOString(), quality: 'fetched' };
}

/**
 * 1. 新浪财经 7×24 全球实时财经快讯
 */
async function fetchSinaGlobalFlash({ limit = 25, fetchImpl = globalThis.fetch } = {}) {
  const url = `https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=${limit}&zhibo_id=152&tag_id=0&type=0`;
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`Sina HTTP ${res.status}`);
  const data = await res.json();
  const list = data?.result?.data?.feed?.list || [];

  return list
    .map((item) => {
      const rich = stripHtml(item.rich_text || item.text || '');
      if (!rich || rich.length < 12) return null;
      // Extract bracketed headline 【...】 if present
      const m = rich.match(/^【([^】]{4,60})】(.*)$/);
      const title = m ? m[1].trim() : rich.slice(0, 48).trim();
      const { iso, quality } = toUtcIso(item.create_time);
      return {
        source_id: 'sina_global_flash',
        external_id: String(item.id || ''),
        url: item.docurl || `https://finance.sina.com.cn/7x24/?id=${item.id}`,
        title,
        body: rich,
        published_at: iso,
        time_quality: quality,
        market: /美联储|纳斯达克|标普|道指|英伟达|特斯拉|苹果|微软|美股|华尔街/.test(rich)
          ? 'US'
          : (/港股|恒生|腾讯|阿里|小米/.test(rich) ? 'HK' : 'CN'),
        tier: 3,
        content_level: 'excerpt'
      };
    })
    .filter(Boolean);
}

/**
 * 2. 东方财富 7×24 全球市场快讯
 */
async function fetchEastmoneyFlash({ limit = 25, fetchImpl = globalThis.fetch } = {}) {
  const url = `https://np-weblist.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=${limit}&req_trace=${Date.now()}`;
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`Eastmoney HTTP ${res.status}`);
  const data = await res.json();
  const list = data?.data?.fastNewsList || [];

  return list
    .map((item) => {
      const title = stripHtml(item.title || '');
      const summary = stripHtml(item.summary || item.digest || '');
      const body = summary && summary.length >= title.length ? summary : `${title}。${summary}`.trim();
      if (!body || body.length < 12) return null;
      const { iso, quality } = toUtcIso(item.showTime);
      return {
        source_id: 'eastmoney_flash',
        external_id: String(item.code || ''),
        url: item.url || `https://finance.eastmoney.com/a/${item.code}.html`,
        title: title || body.slice(0, 48),
        body,
        published_at: iso,
        time_quality: quality,
        market: /美联储|美股|纳指|标普|英伟达|特斯拉|苹果|微软/.test(body)
          ? 'US'
          : (/港股|恒指|腾讯|阿里|小米/.test(body) ? 'HK' : 'CN'),
        tier: 3,
        content_level: 'excerpt'
      };
    })
    .filter(Boolean);
}

/**
 * 3. 巨潮资讯网 · 沪深北上市公司最新公告（Tier 1 官方披露）
 */
async function fetchCninfoAnnouncements({ limit = 20, fetchImpl = globalThis.fetch } = {}) {
  const today = new Date();
  const start = new Date(today.getTime() - 3 * 24 * 3600 * 1000);
  const fmt = (d) => d.toISOString().slice(0, 10);
  const form = new URLSearchParams({
    pageNum: '1',
    pageSize: String(limit),
    column: 'szse',
    tabName: 'fulltext',
    seDate: `${fmt(start)}~${fmt(today)}`,
    isHLtitle: 'true'
  });

  const res = await fetchImpl('http://www.cninfo.com.cn/new/hisAnnouncement/query', {
    method: 'POST',
    headers: {
      'User-Agent': USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json'
    },
    body: form.toString(),
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`CNINFO HTTP ${res.status}`);
  const data = await res.json();
  const list = data?.announcements || [];

  return list
    .map((item) => {
      const secName = stripHtml(item.secName || '');
      const secCode = String(item.secCode || '').trim();
      const rawTitle = stripHtml(item.announcementTitle || '');
      if (!rawTitle) return null;
      const title = secName ? `${secName}(${secCode})：${rawTitle}` : rawTitle;
      const pdfUrl = item.adjunctUrl
        ? `http://static.cninfo.com.cn/${item.adjunctUrl.replace(/^\/+/, '')}`
        : `http://www.cninfo.com.cn/new/disclosure/detail?announcementId=${item.announcementId}`;
      const { iso, quality } = toUtcIso(item.announcementTime);
      const body = `${secName}（证券代码：${secCode}）于巨潮资讯网正式披露公告：《${rawTitle}》。公告发布平台为证监会指定信息披露平台巨潮资讯网。`;
      return {
        source_id: 'cninfo_announce',
        external_id: String(item.announcementId || ''),
        url: pdfUrl,
        title,
        body,
        published_at: iso,
        time_quality: quality,
        market: 'CN',
        tier: 1,
        content_level: 'full'
      };
    })
    .filter(Boolean);
}

/**
 * 4. 中国政府网 · 最新政策文件（Tier 1 官方披露）
 */
async function fetchGovPolicies({ limit = 15, fetchImpl = globalThis.fetch } = {}) {
  const url = 'https://www.gov.cn/zhengce/zuixin/index.htm';
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`Gov.cn HTTP ${res.status}`);
  const html = await res.text();
  const items = [];
  const regex = /<a\s+href="([^"]+)"[^>]*>([^<]{8,120})<\/a>[\s\S]{0,160}?(\d{4}-\d{2}-\d{2})/gi;
  let match;
  while ((match = regex.exec(html)) !== null && items.length < limit) {
    const href = match[1].trim();
    const title = stripHtml(match[2]);
    const dateStr = match[3];
    if (!title || !href.includes('zhengce')) continue;
    const fullUrl = href.startsWith('http') ? href : new URL(href, url).toString();
    const { iso, quality } = toUtcIso(`${dateStr} 09:00:00`);
    items.push({
      source_id: 'gov_policy',
      external_id: fullUrl.slice(-40),
      url: fullUrl,
      title,
      body: `中国政府网政策文件库公开发布政策文件：《${title}》，发布日期 ${dateStr}。`,
      published_at: iso,
      time_quality: quality,
      market: 'CN',
      tier: 1,
      content_level: 'full'
    });
  }
  return items;
}

export const SOURCE_ADAPTERS = {
  sina_global_flash: fetchSinaGlobalFlash,
  eastmoney_flash: fetchEastmoneyFlash,
  cninfo_announce: fetchCninfoAnnouncements,
  gov_policy: fetchGovPolicies
};
