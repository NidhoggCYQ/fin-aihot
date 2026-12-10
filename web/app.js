/* ============================================================================
   金融 AI HOT v4.1 — 全息量化终端 & 60fps 全景雷达旗舰版 (Vanilla ESM, Zero Build)
   双轨行情+7×24电报播报带 + 60fps量化K线冲击图 + 360°全息雷达星云 + 16赛道迷你折线热力矩阵
   ============================================================================ */

import {
  mountHeartbeatCanvas,
  mountQuantKlineCanvas,
  renderAnimatedSankeySvg,
  mountConstellationCanvas,
  renderSectorHeatmap
} from './visuals.js';

const activeVisualCleanups = [];
let activeConstellationHandle = null;

function cleanupActiveVisuals() {
  while (activeVisualCleanups.length > 0) {
    const fn = activeVisualCleanups.pop();
    try {
      if (typeof fn === 'function') fn();
    } catch {
      // ignore teardown errors
    }
  }
  activeConstellationHandle = null;
}

/* 全局节流 pointermove：驱动 Apple VisionOS / Linear 鼠标跟随径向微光边框 */
(() => {
  let pendingEvent = null;
  let rafScheduled = false;
  let lastGlowCard = null;
  const GLOW_SELECTOR = '.bento-panel, .bento-event-card, .radar-card, .rail-card';

  function updateGlow() {
    rafScheduled = false;
    const e = pendingEvent;
    pendingEvent = null;
    if (!e) return;
    const card = e.target?.closest ? e.target.closest(GLOW_SELECTOR) : null;
    if (!card) {
      lastGlowCard = null;
      return;
    }
    lastGlowCard = card;
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);
    card.style.setProperty('--mx', `${x}px`);
    card.style.setProperty('--my', `${y}px`);
  }

  document.addEventListener('pointermove', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    pendingEvent = e;
    if (!rafScheduled) {
      rafScheduled = true;
      requestAnimationFrame(updateGlow);
    }
  }, { passive: true });
})();

const PREFER_ENTITIES_KEY = 'finhot_prefer_entities';
const THEME_PREF_KEY = 'finhot_theme_pref';
const COCKPIT_COLLAPSED_KEY = 'finhot_cockpit_collapsed';
const GRID_COLS_KEY = 'finhot_grid_cols';
const MAX_PREFER_ENTITIES = 12;

const NOTE_VERDICTS = [
  { id: 'bullish', label: '看多' },
  { id: 'bearish', label: '看空' },
  { id: 'watch', label: '持续跟踪' },
  { id: 'verified_hit', label: '逻辑兑现' },
  { id: 'verified_miss', label: '判断偏差' }
];
const NOTE_VERDICT_LABEL = Object.fromEntries(NOTE_VERDICTS.map((v) => [v.id, v.label]));

const CAL_CATEGORY_CN = {
  macro: '宏观数据',
  policy: '政策会议',
  earnings: '重磅财报',
  market: '市场事件',
  custom: '自定义'
};

const REVIEW_KIND_CN = {
  rejected_claim: 'Evidence Gate 拦截',
  low_conf_cluster: '低置信聚簇',
  community_only: '社区单源待核实'
};

function loadBoolPref(key, fallback = false) {
  try {
    const v = localStorage.getItem(key);
    if (v === '1' || v === 'true') return true;
    if (v === '0' || v === 'false') return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function loadGridColsPref() {
  try {
    const v = localStorage.getItem(GRID_COLS_KEY);
    return v === '3' ? '3' : '2';
  } catch {
    return '2';
  }
}

const DEFAULT_INDEX_SPECS = [
  { code: '000001.SH', short: '上证' },
  { code: '399001.SZ', short: '深成' },
  { code: '399006.SZ', short: '创业' },
  { code: 'HSI.HK', short: '恒生' },
  { code: 'IXIC.US', short: '纳指' },
  { code: 'SPX.US', short: '标普' }
];
const INDEX_SHORT_MAP = Object.fromEntries(DEFAULT_INDEX_SPECS.map((x) => [x.code, x.short]));

const ENTITY_KIND_CN = {
  company: '上市公司',
  sector: '核心赛道',
  policy_org: '监管/机构',
  macro: '宏观指标',
  index: '市场指数'
};

const COPILOT_EXAMPLES = [
  '宁德时代最近有什么事？对产业链有什么影响？',
  '对比比亚迪和宁德时代最新业绩',
  '解读光伏规范政策并做张投教卡',
  '今天自选观察池有哪些核心异动？'
];

const INTENT_META = {
  company_compare: { label: '双标的对比', cls: 'dir-positive' },
  company_brief: { label: '公司研判', cls: 'dir-ok' },
  policy_edu: { label: '政策投教', cls: 'dir-uncertain' },
  watchlist_digest: { label: '观察池异动', cls: 'dir-mixed' },
  general_rag: { label: '全景检索', cls: 'dir-neutral' }
};

const DIR_META = {
  positive: { label: '▲ 利好', cls: 'dir-positive' },
  negative: { label: '▼ 利空', cls: 'dir-negative' },
  neutral: { label: '● 中性', cls: 'dir-neutral' },
  mixed: { label: '◆ 多空分化', cls: 'dir-mixed' },
  uncertain: { label: '? 不确定', cls: 'dir-uncertain' }
};

const HORIZON_CN = { intraday: '盘中', short: '短期', mid: '中期' };
const MARKET_CN = { CN: 'A股', HK: '港股', US: '美股', GLOBAL: '全球' };
const TIER_CN = { 1: '官方披露', 2: '权威媒体', 3: '实时快讯', 4: '社区·待核实' };

const STUDIO_TEMPLATES = [
  { id: 'brief', label: '每日早报' },
  { id: 'xueqiu_post', label: '雪球长帖' },
  { id: 'edu_card', label: '投教图文卡' },
  { id: 'video_script', label: '60s 短视频脚本' }
];

function loadPreferEntities() {
  try {
    const raw = localStorage.getItem(PREFER_ENTITIES_KEY);
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()).slice(0, MAX_PREFER_ENTITIES) : [];
  } catch {
    return [];
  }
}

function recordPreferEntities(entityIds) {
  if (!Array.isArray(entityIds) || entityIds.length === 0) return;
  const current = loadPreferEntities();
  const next = [];
  for (const id of [...entityIds, ...current]) {
    if (id && !next.includes(id)) next.push(id);
    if (next.length >= MAX_PREFER_ENTITIES) break;
  }
  state.preferEntities = next;
  try {
    localStorage.setItem(PREFER_ENTITIES_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

function extractPrimaryEntityIds(ev) {
  if (!ev || !Array.isArray(ev.impacts)) return [];
  const direct = ev.impacts.filter((i) => i.channel === 'direct' && i.entity_id).map((i) => i.entity_id);
  if (direct.length > 0) return direct.slice(0, 3);
  return ev.impacts.filter((i) => i.entity_id).map((i) => i.entity_id).slice(0, 2);
}

const state = {
  tab: 'hot', // hot | radar | copilot | studio | watchlist | console
  consoleSubTab: 'sources', // sources | eval | mcp | review | settings
  health: null,
  today: null,
  events: [],
  radar: null,
  radarLoading: false,
  radarError: '',
  radarWatchOnly: false,
  radarSearchQuery: '',
  preferEntities: loadPreferEntities(),
  cockpitCollapsed: loadBoolPref(COCKPIT_COLLAPSED_KEY, false),
  gridCols: loadGridColsPref(), // '2' | '3'
  filters: {
    market: '',
    direction: '',
    watchOnly: false,
    starredOnly: false,
    entityId: '',
    entityName: '',
    sort: 'hot', // hot | time | personal
    q: ''
  },
  peekEvidenceByEvent: {},
  expandedEventId: null,
  eventDetailCache: {},
  eventDetailLoading: {},

  // Calendar (v3.3)
  calendarUpcoming: [],
  calendarModal: {
    open: false,
    loading: false,
    items: [],
    market: '',
    upcomingOnly: false,
    showAddForm: false
  },

  // Apple Spotlight Command Palette (v3.3)
  spotlight: {
    open: false,
    query: '',
    loading: false,
    results: null,
    activeIndex: 0,
    flatItems: []
  },

  // Copilot (GenUI Agent)
  copilot: {
    query: '',
    loading: false,
    error: '',
    result: null
  },

  // Studio (4 Templates + Live Compliance + Canvas)
  studio: {
    template: 'xueqiu_post', // brief | xueqiu_post | edu_card | video_script
    eventsPool: [],
    selectedEventIds: [],
    generating: false,
    draft: null,
    editMode: false,
    editorText: '',
    compliance: null,
    checking: false,
    cardSkin: 'dark' // light | dark
  },

  // Briefings (inside Studio -> brief)
  briefings: [],
  activeBriefing: null,

  // Watchlist & Company Research Dossier (v3.2)
  watchLists: [],
  activeWatchListId: null,
  activeWatchEntity: null,
  watchEntityEvents: [],
  watchProfile: null,
  watchProfileLoading: false,
  watchProfileError: '',
  showCreateEntityModal: false,
  showAddRelationForm: false,
  relationDraft: {
    relType: 'upstream',
    targetId: '',
    targetLabel: '',
    note: ''
  },

  // Market Quotes Snapshot Cache (v3.2 non-blocking)
  marketQuotes: null,
  marketQuotesLoading: false,
  marketQuotesFetchedAtMs: 0,
  marketQuotesCodesKey: '',

  // Console
  sourcesData: { items: [], runs: [] },
  evalLatest: null,
  abLatest: null,
  abRunning: false,
  syncingAShares: false,
  reclustering: false,
  mcpConfig: null,
  reviewQueue: [],
  modelCallsData: { items: [], summary: null },
  consoleEventsPool: [],
  mergeSelection: { fromId: '', intoId: '' },
  settings: null,
  adminToken: sessionStorage.getItem('finhot_admin_token') || '',
  busyMessage: ''
};

/* ============================================================================
   Core Utilities
   ============================================================================ */
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTime(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  const nowBj = new Date(Date.now() + 8 * 3600 * 1000);
  const hh = String(bj.getUTCHours()).padStart(2, '0');
  const mm = String(bj.getUTCMinutes()).padStart(2, '0');
  const sameDay =
    bj.getUTCFullYear() === nowBj.getUTCFullYear() &&
    bj.getUTCMonth() === nowBj.getUTCMonth() &&
    bj.getUTCDate() === nowBj.getUTCDate();
  if (sameDay) return `${hh}:${mm}`;
  const mo = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const day = String(bj.getUTCDate()).padStart(2, '0');
  return `${mo}-${day} ${hh}:${mm}`;
}

function showToast(msg, ms = 2600) {
  const el = document.getElementById('toastBar');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove('show'), ms);
}

async function copyText(text, okMsg = '已复制到剪贴板 ✓') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(okMsg);
  }
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (state.adminToken) {
    headers['X-Admin-Token'] = state.adminToken;
  }
  const res = await fetch(path, {
    ...options,
    headers,
    body: options.body && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `请求失败 (HTTP ${res.status})`);
  }
  return data;
}

function applyThemeUi(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  state.studio.cardSkin = next;
  const iconEl = document.getElementById('themeToggleIcon');
  const labelEl = document.getElementById('themeToggleLabel');
  if (iconEl) iconEl.textContent = next === 'dark' ? '☀' : '☾';
  if (labelEl) labelEl.textContent = next === 'dark' ? '宣纸' : '暗夜';
}

function updateModelModeBadge(health) {
  const badge = document.getElementById('modelModeBadge');
  const textEl = document.getElementById('modelModeText');
  if (!badge || !textEl) return;
  if (health?.llmConfigured) {
    badge.classList.add('is-llm');
    textEl.textContent = 'LLM 增强';
  } else {
    badge.classList.remove('is-llm');
    textEl.textContent = '离线引擎';
  }
}

function safeTransitionName(id) {
  return `ev-card-${String(id || '').replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function withViewTransition(fn) {
  const reduceMotion = typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (typeof document.startViewTransition === 'function' && !reduceMotion) {
    try {
      document.startViewTransition(() => { fn(); });
      return;
    } catch {
      // fallback cleanly
    }
  }
  fn();
}

/* ============================================================================
   Bootstrap & Tab Data Loading
   ============================================================================ */
async function bootstrap() {
  try {
    const [health, settings] = await Promise.all([api('/api/health'), api('/api/settings')]);
    state.health = health;
    state.settings = settings;

    const localTheme = (() => {
      try { return localStorage.getItem(THEME_PREF_KEY); } catch { return null; }
    })();
    const resolvedTheme = localTheme === 'light' || localTheme === 'dark'
      ? localTheme
      : (settings?.ui?.theme || 'dark');
    applyThemeUi(resolvedTheme);

    if (settings?.ui?.colorScheme) {
      document.documentElement.dataset.colorScheme = settings.ui.colorScheme;
    }

    updateModelModeBadge(health);

    const lockBtn = document.getElementById('adminLockBtn');
    if (health.publicReadonly) {
      lockBtn.style.display = 'inline-flex';
      lockBtn.textContent = state.adminToken ? '🔓 管理员已解锁' : '🔒 只读演示';
    } else {
      lockBtn.style.display = 'none';
    }

    await refreshCurrentTab();
  } catch (err) {
    document.getElementById('appRoot').innerHTML = `<div class="empty-state">加载失败：${esc(err.message)}</div>`;
  }
}

async function loadStudioBriefings() {
  const listRes = await api('/api/briefings');
  state.briefings = listRes.items || [];
  if (state.briefings.length > 0) {
    const targetId = state.activeBriefing?.id && state.briefings.some((b) => b.id === state.activeBriefing.id)
      ? state.activeBriefing.id
      : state.briefings[0].id;
    state.activeBriefing = await api(`/api/briefings/${targetId}`);
  } else {
    state.activeBriefing = null;
  }
}

async function ensureStudioEventsPool() {
  const evRes = await api('/api/events?sort=hot');
  state.studio.eventsPool = evRes.items || [];
  if (state.studio.selectedEventIds.length === 0 && state.studio.eventsPool.length > 0) {
    const defaultCount = state.studio.template === 'edu_card' ? 1 : Math.min(2, state.studio.eventsPool.length);
    state.studio.selectedEventIds = state.studio.eventsPool.slice(0, defaultCount).map((e) => e.id);
  }
}

async function generateStudioDraftAction(explicitTemplate = null, explicitEventIds = null) {
  const tpl = explicitTemplate || state.studio.template;
  if (tpl === 'brief') {
    await loadStudioBriefings();
    render();
    return;
  }

  const ids = Array.isArray(explicitEventIds) && explicitEventIds.length > 0
    ? explicitEventIds.slice(0, 3)
    : state.studio.selectedEventIds.slice(0, 3);

  state.studio.template = tpl;
  if (ids.length > 0) state.studio.selectedEventIds = ids;
  state.studio.generating = true;
  render();

  try {
    const res = await api('/api/studio/generate', {
      method: 'POST',
      body: {
        template: tpl,
        event_ids: ids.length > 0 ? ids : null,
        persist: false
      }
    });
    state.studio.draft = res;
    state.studio.editorText = res.markdown || '';
    state.studio.compliance = res.compliance || null;
    state.studio.editMode = false;
  } catch (err) {
    showToast(err.message, 3400);
  } finally {
    state.studio.generating = false;
    render();
  }
}

async function openStudioWith({ template = 'xueqiu_post', eventIds = [] } = {}) {
  closeDrawer();
  state.tab = 'studio';
  state.studio.template = template;
  if (Array.isArray(eventIds) && eventIds.length > 0) {
    state.studio.selectedEventIds = eventIds.slice(0, 3);
  }
  await ensureStudioEventsPool();
  if (template === 'brief') {
    await loadStudioBriefings();
    render();
  } else {
    await generateStudioDraftAction(template, state.studio.selectedEventIds);
  }
}

/* ============================================================================
   Market Quotes Snapshot Helpers (v3.2 Non-Blocking)
   ============================================================================ */
function collectWatchlistCoreCodes() {
  const seen = new Set();
  const codes = [];
  const pushCode = (raw) => {
    const c = String(raw || '').trim().toUpperCase();
    if (!c || seen.has(c)) return;
    seen.add(c);
    codes.push(c);
  };

  // Prioritize active watchlist group, then hot watchlist matches, then remaining groups
  const activeGroup = state.watchLists.find((g) => g.id === state.activeWatchListId);
  if (activeGroup) {
    for (const e of activeGroup.entities || []) {
      if (e.code) pushCode(e.code);
    }
  }
  for (const ev of state.today?.hotEvents || []) {
    for (const wm of ev.watch_matches || []) {
      if (wm.code) pushCode(wm.code);
    }
  }
  for (const wl of state.watchLists || []) {
    for (const e of wl.entities || []) {
      if (e.code) pushCode(e.code);
      if (codes.length >= 16) break;
    }
    if (codes.length >= 16) break;
  }
  return codes.slice(0, 16);
}

function lookupQuoteByCode(code) {
  const raw = String(code || '').trim().toUpperCase();
  if (!raw || !state.marketQuotes) return null;
  const list = state.marketQuotes.items || [];
  const exact = list.find((q) => String(q.code || '').toUpperCase() === raw);
  if (exact) return exact;
  const bare = raw.replace(/\.(SH|SZ|BJ|HK|US)$/i, '');
  if (bare.length >= 2) {
    return list.find((q) => String(q.code || '').toUpperCase().replace(/\.(SH|SZ|BJ|HK|US)$/i, '') === bare) || null;
  }
  return null;
}

function formatQuotePrice(price) {
  if (price === null || price === undefined || Number.isNaN(Number(price))) return '--';
  const num = Number(price);
  if (Math.abs(num) >= 1000) {
    return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return num.toFixed(2);
}

function formatQuotePct(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) return '--';
  const num = Number(pct);
  return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
}

function quoteToneClass(q) {
  if (!q || q.price === null || q.price === undefined) return 'is-off';
  const pct = Number(q.changePct ?? 0);
  if (pct > 0) return 'is-up';
  if (pct < 0) return 'is-down';
  return 'is-flat';
}

async function fetchMarketQuotesAsync({ force = false, silent = true } = {}) {
  const codes = collectWatchlistCoreCodes();
  const codesKey = codes.join(',');
  const ageMs = Date.now() - state.marketQuotesFetchedAtMs;

  if (!force && state.marketQuotes && state.marketQuotesCodesKey === codesKey && ageMs < 60 * 1000) {
    return state.marketQuotes;
  }
  if (state.marketQuotesLoading && !force) return state.marketQuotes;

  state.marketQuotesLoading = true;
  if (!silent) render();

  try {
    const params = new URLSearchParams();
    params.set('include_indices', '1');
    if (codes.length > 0) params.set('codes', codesKey);
    if (force) params.set('force', '1');

    const res = await api(`/api/market/quotes?${params.toString()}`);
    state.marketQuotes = res;
    state.marketQuotesFetchedAtMs = Date.now();
    state.marketQuotesCodesKey = codesKey;

    if (!silent) {
      if (res.mode === 'offline') {
        showToast(res.notice || '外部行情暂不可达，当前为离线占位', 3000);
      } else {
        showToast(`行情快照已更新（${res.mode === 'cache' ? '缓存' : '最新'} · ${fmtTime(res.fetchedAt)}）`);
      }
    }
    return res;
  } catch (err) {
    if (!silent) showToast(`刷新行情失败：${err.message}`, 3000);
    return null;
  } finally {
    state.marketQuotesLoading = false;
    // Smoothly re-render only if user is on hot/watchlist and not typing in modal/form inputs;
    // on radar tab, patch only the marquee quotes DOM so 60fps Canvas simulations never reset!
    const activeTag = document.activeElement?.tagName;
    const isTypingInForm = (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') &&
      document.activeElement?.id !== 'feedSearchInput';
    if (state.tab === 'radar') {
      patchMarqueeQuotesDom();
    } else if ((state.tab === 'hot' || state.tab === 'watchlist') && !state.showCreateEntityModal && !isTypingInForm) {
      render();
    }
  }
}

async function loadWatchEntityProfile(entityId, { silentError = false } = {}) {
  if (!entityId) {
    state.watchProfile = null;
    state.watchEntityEvents = [];
    return null;
  }
  state.watchProfileLoading = true;
  state.watchProfileError = '';
  state.showAddRelationForm = false;
  state.relationDraft = { relType: 'upstream', targetId: '', targetLabel: '', note: '' };
  render();

  try {
    const profile = await api(`/api/entities/${encodeURIComponent(entityId)}/profile?with_quote=1`);
    state.watchProfile = profile;
    state.activeWatchEntity = profile.entity;
    state.watchEntityEvents = profile.events || [];
    recordPreferEntities([profile.entity.id]);
    return profile;
  } catch (err) {
    state.watchProfileError = err.message;
    if (!silentError) showToast(`加载研究档案失败：${err.message}`, 3000);
    return null;
  } finally {
    state.watchProfileLoading = false;
    if (state.tab === 'watchlist') render();
  }
}

async function refreshCurrentTab() {
  if (state.tab === 'hot') {
    const params = new URLSearchParams();
    if (state.filters.market) params.set('market', state.filters.market);
    if (state.filters.direction) params.set('direction', state.filters.direction);
    if (state.filters.watchOnly) params.set('watch_only', '1');
    if (state.filters.starredOnly) params.set('starred', '1');
    if (state.filters.entityId) params.set('entity', state.filters.entityId);
    if (state.filters.sort) params.set('sort', state.filters.sort);
    if (state.filters.sort === 'personal' && state.preferEntities.length > 0) {
      params.set('prefer_entities', state.preferEntities.join(','));
    }
    if (state.filters.q) params.set('q', state.filters.q);

    const requests = [
      api('/api/today'),
      api(`/api/events?${params.toString()}`),
      api('/api/calendar?upcoming=1').catch(() => ({ items: [] })),
      api('/api/radar/overview').catch(() => null)
    ];
    if (state.watchLists.length === 0) {
      requests.push(api('/api/watch-lists').catch(() => ({ items: [] })));
    }
    const [today, evRes, calRes, radarRes, wlRes] = await Promise.all(requests);
    state.today = today;
    state.events = evRes.items || [];
    state.calendarUpcoming = calRes?.items || [];
    if (radarRes) state.radar = radarRes;
    if (wlRes?.items) {
      state.watchLists = wlRes.items;
    }
    if (state.expandedEventId && !state.events.some((e) => e.id === state.expandedEventId)) {
      state.expandedEventId = null;
    }
  } else if (state.tab === 'radar') {
    state.radarLoading = true;
    state.radarError = '';
    const reqs = [api('/api/radar/overview')];
    if (state.watchLists.length === 0) {
      reqs.push(api('/api/watch-lists').catch(() => ({ items: [] })));
    }
    try {
      const [radarRes, wlRes] = await Promise.all(reqs);
      state.radar = radarRes;
      state.radarError = '';
      if (wlRes?.items) state.watchLists = wlRes.items;
    } catch (err) {
      state.radarError = err?.message || '全景雷达接口加载失败，请稍后重试';
      showToast(`加载全景雷达失败：${state.radarError}`, 3400);
    } finally {
      state.radarLoading = false;
    }
  } else if (state.tab === 'copilot') {
    // Copilot is on-demand interactive; no mandatory blocking fetch
  } else if (state.tab === 'studio') {
    await ensureStudioEventsPool();
    if (state.studio.template === 'brief') {
      await loadStudioBriefings();
    } else if (
      (!state.studio.draft || state.studio.draft.template !== state.studio.template) &&
      state.studio.eventsPool.length > 0
    ) {
      await generateStudioDraftAction(state.studio.template, state.studio.selectedEventIds);
      return;
    }
  } else if (state.tab === 'watchlist') {
    const wlRes = await api('/api/watch-lists');
    state.watchLists = wlRes.items || [];
    if (!state.activeWatchListId && state.watchLists.length > 0) {
      state.activeWatchListId = state.watchLists[0].id;
    }
    const activeGroup = state.watchLists.find((g) => g.id === state.activeWatchListId) || state.watchLists[0];
    if (activeGroup?.entities?.length > 0) {
      const targetEntityId = state.activeWatchEntity?.id || activeGroup.entities[0].id;
      const entInGroup = activeGroup.entities.find((e) => e.id === targetEntityId);
      if (entInGroup) {
        state.activeWatchEntity = entInGroup;
      } else if (!state.activeWatchEntity) {
        state.activeWatchEntity = activeGroup.entities[0];
      }
      render();
      // Non-blocking background quote sync + full research profile load
      fetchMarketQuotesAsync({ force: false, silent: true });
      await loadWatchEntityProfile(state.activeWatchEntity.id, { silentError: true });
      return;
    } else {
      state.activeWatchEntity = null;
      state.watchProfile = null;
      state.watchEntityEvents = [];
    }
  } else if (state.tab === 'console') {
    const [sourcesData, evalRes, abRes, mcpRes, settings, reviewRes, modelCallsRes, evPoolRes] = await Promise.all([
      api('/api/sources'),
      api('/api/eval/latest'),
      api('/api/eval/ab-latest'),
      api('/api/mcp/config'),
      api('/api/settings'),
      api('/api/review-queue').catch(() => ({ items: [] })),
      api('/api/model-calls').catch(() => ({ items: [], summary: null })),
      api('/api/events?sort=hot').catch(() => ({ items: [] }))
    ]);
    state.sourcesData = sourcesData;
    state.evalLatest = evalRes.latest;
    state.abLatest = abRes.latest;
    state.mcpConfig = mcpRes;
    state.settings = settings;
    state.reviewQueue = reviewRes.items || [];
    state.modelCallsData = modelCallsRes || { items: [], summary: null };
    state.consoleEventsPool = evPoolRes.items || [];
  }

  render();

  // Trigger non-blocking market quote snapshot refresh after initial render
  if (state.tab === 'hot' || state.tab === 'watchlist' || state.tab === 'radar') {
    fetchMarketQuotesAsync({ force: false, silent: true });
  }
}

/* ============================================================================
   View 1: 金融量化工作台 (v4.0 无缝行情跑马灯 + 精简 3 格动态 Hero 驾驶舱 + Bento 热点矩阵)
   ============================================================================ */
function dirToneColor(dir) {
  if (dir === 'positive') return 'var(--up)';
  if (dir === 'negative') return 'var(--down)';
  if (dir === 'uncertain') return 'var(--amber)';
  return 'var(--neutral)';
}

function collectHeroWatchEntities(poolEvents, limit = 8) {
  const byEntity = new Map();
  for (const ev of poolEvents || []) {
    for (const wm of ev.watch_matches || []) {
      const cur = byEntity.get(wm.entity_id) || {
        entity_id: wm.entity_id,
        name: wm.name,
        code: wm.code || '',
        count: 0,
        maxHot: 0,
        direction: ev.primary_direction || 'neutral'
      };
      cur.count += 1;
      if ((ev.hot_score || 0) >= cur.maxHot) {
        cur.maxHot = Math.round(ev.hot_score || 0);
        cur.direction = ev.primary_direction || cur.direction;
      }
      byEntity.set(wm.entity_id, cur);
    }
  }

  for (const wl of state.watchLists || []) {
    for (const e of wl.entities || []) {
      if (!byEntity.has(e.id)) {
        byEntity.set(e.id, {
          entity_id: e.id,
          name: e.name,
          code: e.code || '',
          count: e.event_count || 0,
          maxHot: e.event_count > 0 ? 60 : 18,
          direction: 'neutral'
        });
      }
      if (byEntity.size >= limit * 2) break;
    }
    if (byEntity.size >= limit * 2) break;
  }

  return [...byEntity.values()]
    .sort((a, b) => b.count - a.count || b.maxHot - a.maxHot)
    .slice(0, limit);
}

function renderHeroSentimentHeartbeatBento(poolEvents, radarPulseWave) {
  const list = Array.isArray(poolEvents) ? poolEvents : [];
  let pos = 0;
  let neg = 0;
  let neu = 0;
  for (const ev of list) {
    if (ev.primary_direction === 'positive') pos += 1;
    else if (ev.primary_direction === 'negative') neg += 1;
    else neu += 1;
  }
  const total = pos + neg + neu;
  const score = radarPulseWave?.sentimentIndex ?? (total > 0 ? Math.round(((pos + neu * 0.5) / total) * 100) : 50);
  const posPct = radarPulseWave?.bullishPct ?? (total > 0 ? Math.round((pos / total) * 100) : 0);
  const negPct = radarPulseWave?.bearishPct ?? (total > 0 ? Math.round((neg / total) * 100) : 0);
  const neuPct = radarPulseWave?.neutralPct ?? (total > 0 ? Math.max(0, 100 - posPct - negPct) : 0);

  const moodLabel = score >= 58 ? '▲ 偏多共振' : (score <= 42 ? '▼ 偏空承压' : '● 多空均衡');
  const moodCls = score >= 58 ? 'dir-positive' : (score <= 42 ? 'dir-negative' : 'dir-neutral');

  return `
    <section class="bento-panel">
      <div class="bento-panel-head">
        <h3 class="bento-panel-title">市场情绪能量仪</h3>
        <span class="bento-kicker">60FPS HEARTBEAT</span>
      </div>
      <div class="hero-sentiment-top">
        <div class="hero-score-row">
          <span class="hero-score-num">${score}</span>
          <span class="hero-mood-pill ${moodCls}">${moodLabel}</span>
        </div>
        <span class="mono" style="font-size:13px;color:var(--ink-muted);">${total} 条活跃事件</span>
      </div>
      <div class="heartbeat-stage" title="实时市场情绪心跳波形 · 随多空情绪与事件热度动态呼吸">
        <canvas id="heroHeartbeatCanvas" class="heartbeat-canvas"></canvas>
      </div>
      <div class="sentiment-stats">
        <div class="sent-cell">
          <span class="sent-cell-label">利好偏多</span>
          <span class="sent-cell-val" style="color:var(--up);">${posPct}%</span>
        </div>
        <div class="sent-cell">
          <span class="sent-cell-label">中性观望</span>
          <span class="sent-cell-val" style="color:var(--neutral);">${neuPct}%</span>
        </div>
        <div class="sent-cell">
          <span class="sent-cell-label">利空风险</span>
          <span class="sent-cell-val" style="color:var(--down);">${negPct}%</span>
        </div>
      </div>
    </section>
  `;
}

function renderHeroSankeyBento(sankey) {
  return `
    <section class="bento-panel">
      <div class="bento-panel-head">
        <h3 class="bento-panel-title">跨市场情报能量流向</h3>
        <button type="button" class="hero-panel-link" data-jump-radar="1">进入全景雷达 →</button>
      </div>
      ${renderAnimatedSankeySvg(sankey, { compact: true })}
    </section>
  `;
}

function renderHeroWatchBriefCalendarBento(latestBrief, poolEvents) {
  const watchCells = collectHeroWatchEntities(poolEvents, 4);
  const upcomingSorted = [...(state.calendarUpcoming || [])]
    .sort((a, b) => (b.importance || 0) - (a.importance || 0) || String(a.event_date).localeCompare(String(b.event_date)))
    .slice(0, 2);

  return `
    <section class="bento-panel">
      <div class="bento-panel-head">
        <h3 class="bento-panel-title">观察池脉冲 · 早报与日程</h3>
        <span class="bento-kicker">WATCH · BRIEF</span>
      </div>

      ${watchCells.length > 0 ? `
        <div class="hero-watch-row">
          ${watchCells.map((item) => {
            const quote = lookupQuoteByCode(item.code);
            const hasQuote = Boolean(quote && quote.price !== null && quote.price !== undefined);
            const qTone = hasQuote ? quoteToneClass(quote) : null;
            const isSelected = state.filters.entityId === item.entity_id;
            return `
              <div class="hero-watch-pill ${isSelected ? 'active-filter' : ''}"
                   data-filter-entity="${esc(item.entity_id)}" data-filter-entity-name="${esc(item.name)}"
                   title="点击按「${esc(item.name)}」筛选下方热点${hasQuote ? ` · ${formatQuotePrice(quote.price)} (${formatQuotePct(quote.changePct)})` : ''}">
                <span class="hero-watch-name">${esc(item.name)}</span>
                ${hasQuote
                  ? `<span class="wp-chg-pill ${qTone}">${formatQuotePct(quote.changePct)}</span>`
                  : `<span class="mono" style="font-size:13px;color:var(--ink-secondary);">${item.count}条</span>`}
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}

      <div class="brief-radar-head">
        <div style="min-width:0;">
          <div style="font-size:14.5px;font-weight:700;color:var(--ink-primary);">盘前金融早报</div>
          <div class="mono" style="font-size:13px;color:var(--ok);">
            ${latestBrief ? `${latestBrief.stats?.verifiedSentences ?? 0}/${latestBrief.stats?.sentenceCount ?? 0} 句核验 ✓` : '点击即刻生成'}
          </div>
        </div>
        <button class="btn btn-sm btn-primary" id="railOpenBriefBtn">
          ${latestBrief ? '打开早报' : '生成早报'}
        </button>
      </div>

      <div class="cockpit-cal-strip">
        <div class="cockpit-cal-head">
          <span>近期重磅财经日程</span>
          <button type="button" class="cockpit-cal-link" data-open-calendar="1">📅 全部日历 →</button>
        </div>
        ${upcomingSorted.length === 0
          ? '<div style="font-size:13.5px;color:var(--ink-muted);">暂无未来重磅日程</div>'
          : upcomingSorted.map((c) => {
            const cd = formatCountdownMeta(c.days_left);
            return `
              <div class="cockpit-cal-row" data-open-calendar="1" title="${esc(c.summary || c.title)}">
                <span class="radar-title">${esc(c.title)}</span>
                <span class="cal-countdown ${cd.cls}">${cd.text}</span>
              </div>
            `;
          }).join('')}
      </div>
    </section>
  `;
}

function formatCountdownMeta(daysLeft) {
  if (daysLeft === null || daysLeft === undefined || Number.isNaN(Number(daysLeft))) {
    return { text: '--', cls: 'is-past' };
  }
  const n = Number(daysLeft);
  if (n === 0) return { text: '今天', cls: 'is-today' };
  if (n === 1) return { text: '明天', cls: 'is-soon' };
  if (n > 1 && n <= 7) return { text: `${n}天后`, cls: 'is-soon' };
  if (n > 7) return { text: `${n}天后`, cls: 'is-future' };
  return { text: '已过期', cls: 'is-past' };
}

function renderEventReviewNoteBox(d, scopePrefix = 'inline') {
  const verdict = d.user_verdict || '';
  const noteText = d.user_note || '';
  const safeId = esc(d.id);
  return `
    <div class="review-note-box" data-review-note-box="${safeId}" data-stop-card="1">
      <div class="detail-pane-title" style="margin-bottom:9px;">
        <span>个人复盘笔记</span>
        <span class="mono" style="font-size:13px;color:var(--ink-muted);" data-note-updated>
          ${d.note_updated_at ? `已更新 ${fmtTime(d.note_updated_at)}` : '本地 SQLite 持久留痕'}
        </span>
      </div>
      <div class="verdict-pills" data-verdict-group="${safeId}">
        ${NOTE_VERDICTS.map((v) => `
          <button type="button"
                  class="verdict-pill ${verdict === v.id ? 'active' : ''}"
                  data-verdict="${v.id}">
            ${v.label}
          </button>
        `).join('')}
      </div>
      <textarea class="review-note-textarea"
                id="note-ta-${scopePrefix}-${safeId}"
                data-note-input="${safeId}"
                placeholder="记录你的核心逻辑、关键验证点或事后复盘总结…">${esc(noteText)}</textarea>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:9px;">
        <button type="button" class="btn btn-sm ${d.starred ? 'btn-primary' : ''}" data-toggle-star="${safeId}">
          ${d.starred ? '★ 已收藏' : '☆ 收藏事件'}
        </button>
        <button type="button" class="btn btn-sm btn-primary" data-save-note="${safeId}">
          保存复盘
        </button>
      </div>
    </div>
  `;
}

function renderBriefMacroRadarBento(latestBrief, macroEvents, poolEvents) {
  const radarItems = (macroEvents && macroEvents.length > 0
    ? macroEvents
    : (poolEvents || []).filter((e) => e.top_tier === 1)
  ).slice(0, 2);

  const upcomingSorted = [...(state.calendarUpcoming || [])]
    .sort((a, b) => (b.importance || 0) - (a.importance || 0) || String(a.event_date).localeCompare(String(b.event_date)))
    .slice(0, 2);

  return `
    <section class="bento-panel">
      <div class="bento-panel-head">
        <h3 class="bento-panel-title">早报 &amp; 宏观雷达</h3>
        <span class="bento-kicker">TIER 1 · CALENDAR</span>
      </div>
      <div class="brief-radar-head">
        <div style="min-width:0;">
          <div style="font-size:13.5px;font-weight:650;color:var(--ink-primary);">盘前金融早报</div>
          <div class="mono" style="font-size:12px;color:var(--ok);">
            ${latestBrief ? `${latestBrief.stats?.verifiedSentences ?? 0}/${latestBrief.stats?.sentenceCount ?? 0} 句核验 ✓` : '点击即刻生成'}
          </div>
        </div>
        <button class="btn btn-sm btn-primary" id="railOpenBriefBtn">
          ${latestBrief ? '打开早报' : '生成早报'}
        </button>
      </div>
      <div class="radar-list">
        ${radarItems.length === 0
          ? '<div style="font-size:13px;color:var(--ink-muted);padding:4px;">暂无 Tier 1 宏观政策速递</div>'
          : radarItems.map((ev) => `
            <div class="radar-item" data-expand-or-drawer="${esc(ev.id)}" title="${esc(ev.title)}">
              <span class="tier-badge tier-${ev.top_tier}" style="padding:1px 6px;font-size:13px;">T${ev.top_tier}</span>
              <span class="radar-title">${esc(ev.title)}</span>
              <span class="radar-meta">${fmtTime(ev.first_seen_at)}</span>
            </div>
          `).join('')}
      </div>
      <div class="cockpit-cal-strip">
        <div class="cockpit-cal-head">
          <span>近期重磅日程</span>
          <button type="button" class="cockpit-cal-link" data-open-calendar="1">查看全部日历 →</button>
        </div>
        ${upcomingSorted.length === 0
          ? '<div style="font-size:12.5px;color:var(--ink-muted);">暂无未来重磅日程</div>'
          : upcomingSorted.map((c) => {
            const cd = formatCountdownMeta(c.days_left);
            return `
              <div class="cockpit-cal-row" data-open-calendar="1" title="${esc(c.summary || c.title)}">
                <span class="radar-title" style="font-size:13px;">${esc(c.title)}</span>
                <span class="cal-countdown ${cd.cls}" style="padding:1px 7px;font-size:13px;">${cd.text}</span>
              </div>
            `;
          }).join('')}
      </div>
    </section>
  `;
}

function renderExpandedDetailHtml(ev) {
  const detail = state.eventDetailCache[ev.id];
  const isLoading = state.eventDetailLoading[ev.id];

  if (isLoading && !detail) {
    return `
      <div style="padding:28px 0;text-align:center;color:var(--ink-muted);font-size:14px;" class="mono">
        正在加载逐字原文证据链、产业链传导与多源时间线…
      </div>
    `;
  }

  const d = detail || ev;
  const allEvs = [];
  const claimsHtml = (d.claims || []).map((c) => {
    const idxs = (c.evidence || []).map((e) => {
      allEvs.push(e);
      return allEvs.length;
    });
    return `
      <div class="claim-row">
        <span class="status-dot ${esc(c.status || 'verified')}"></span>
        <div style="flex:1;min-width:0;">
          <div style="font-size:14.5px;color:var(--ink-primary);line-height:1.68;">
            ${esc(c.text)}
            ${idxs.map((n) => `<span class="cite-btn" style="cursor:default;">[${n}]</span>`).join('')}
          </div>
          ${c.numbers?.length ? `
            <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
              ${c.numbers.map((num) => `<span class="tag-subtle mono">${esc(num.raw)} ✓</span>`).join('')}
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }).join('');

  const impactsHtml = (d.impacts || []).length === 0
    ? '<div style="font-size:13.5px;color:var(--ink-muted);">暂无显式实体影响记录</div>'
    : `
      <div style="overflow-x:auto;">
        <table class="table">
          <thead><tr><th>标的 / 赛道</th><th>传导</th><th>方向</th><th>尺度</th></tr></thead>
          <tbody>
            ${d.impacts.slice(0, 8).map((im) => {
              const dm = DIR_META[im.direction] || DIR_META.neutral;
              return `
                <tr>
                  <td>
                    <strong>${esc(im.name)}</strong>
                    ${im.code ? `<span class="mono" style="font-size:12px;color:var(--ink-muted);margin-left:5px;">${esc(im.code)}</span>` : ''}
                  </td>
                  <td><span class="tag-subtle">${im.channel === 'direct' ? '直接' : '1跳产业链'}</span></td>
                  <td><span class="dir-pill ${dm.cls}">${dm.label}</span></td>
                  <td style="color:var(--ink-secondary);">${HORIZON_CN[im.horizon] || esc(im.horizon)}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;

  const evidenceHtml = allEvs.length === 0
    ? '<div style="font-size:13.5px;color:var(--ink-muted);">暂无关联原文证据</div>'
    : allEvs.map((e, i) => `
      <div class="evidence-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:7px;">
          <div>
            <span class="mono" style="color:var(--link-blue);font-weight:700;">[${i + 1}]</span>
            <span class="tier-badge tier-${e.tier || 3}" style="margin-left:5px;">${TIER_CN[e.tier] || '快讯'}</span>
            <strong style="margin-left:6px;font-size:13.5px;">${esc(e.source_name)}</strong>
          </div>
          <span class="mono" style="font-size:12px;color:var(--ink-muted);">${fmtTime(e.published_at)}</span>
        </div>
        <div style="font-size:14px;color:var(--ink-secondary);line-height:1.72;">
          ${e.context_before ? `…${esc(e.context_before)}` : ''}<span class="hl-quote ${e.match_type === 'fuzzy' ? 'fuzzy' : ''}">${esc(e.quote)}</span>${e.context_after ? `${esc(e.context_after)}…` : ''}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px;font-size:12.5px;">
          <span class="mono" style="color:var(--ok);">偏移 ${e.start_offset}–${e.end_offset} · ${e.match_type === 'exact' ? '逐字精确匹配 ✓' : '容错匹配 (≤5%)'}</span>
          <div style="display:flex;align-items:center;gap:10px;">
            <button class="btn btn-sm" data-inline-snapshot="${esc(e.doc_id)}" data-evd-id="${esc(e.id)}" data-slot="inline-snap-${esc(ev.id)}-${i}">展开完整快照</button>
            <a href="${esc(e.url)}" target="_blank" rel="noopener" style="color:var(--link-blue);text-decoration:none;">原网页 ↗</a>
          </div>
        </div>
        <div id="inline-snap-${esc(ev.id)}-${i}"></div>
      </div>
    `).join('');

  const timeline = d.timeline || [];
  const timelineHtml = timeline.length === 0
    ? '<div style="font-size:13.5px;color:var(--ink-muted);">暂无多源时间线记录</div>'
    : timeline.map((t) => `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid var(--border-hairline);font-size:13.5px;">
        <div style="min-width:0;">
          <div>
            <span class="mono" style="color:var(--ink-muted);margin-right:6px;font-size:12.5px;">${fmtTime(t.published_at)}</span>
            <span class="tier-badge tier-${t.tier}" style="padding:1px 6px;font-size:13px;margin-right:6px;">T${t.tier}</span>
            <strong>${esc(t.source_name)}</strong>
          </div>
          ${t.reprint_count > 0 ? `<div class="mono" style="font-size:12px;color:var(--ink-muted);margin-top:2px;">已折叠近似转载 ×${t.reprint_count}</div>` : ''}
        </div>
        <a href="${esc(t.url)}" target="_blank" rel="noopener" style="color:var(--link-blue);text-decoration:none;flex-shrink:0;font-size:13px;">原文 ↗</a>
      </div>
    `).join('');

  const primaryEntityName = (d.impacts || []).find((i) => i.channel === 'direct')?.name || d.title.slice(0, 14);
  const copilotPrompt = `${primaryEntityName}最新事件「${d.title.slice(0, 22)}」的核心数据是什么？对产业链上下游有什么影响？`;

  return `
    <div class="bento-detail-3col" data-stop-card="1">
      <!-- 左栏：已核验核心事实 + 多空影响传导表 -->
      <div class="detail-pane">
        <h4 class="detail-pane-title">
          <span>已核验核心事实 (Claims)</span>
          <span class="mono" style="font-size:12px;color:var(--ok);">Evidence Gate ✓</span>
        </h4>
        ${claimsHtml || '<div style="font-size:13.5px;color:var(--ink-muted);">暂无核验结论</div>'}

        <div class="detail-sub-divider">
          <h4 class="detail-pane-title">
            <span>多空影响传导链</span>
            <span class="mono" style="font-size:12px;color:var(--ink-muted);">直接 + 1跳</span>
          </h4>
          ${impactsHtml}
        </div>
      </div>

      <!-- 中栏：逐字证据链高亮区 -->
      <div class="detail-pane">
        <h4 class="detail-pane-title">
          <span>逐字证据链与原文定位</span>
          <span class="mono" style="font-size:12px;color:var(--ink-muted);">${allEvs.length} 条锁定</span>
        </h4>
        ${evidenceHtml}
      </div>

      <!-- 右栏：多源报道时间线 + 个人复盘笔记 + 快捷联动操作 -->
      <div class="detail-pane">
        <h4 class="detail-pane-title">
          <span>多源报道时间线</span>
          <span class="mono" style="font-size:12px;color:var(--ink-muted);">${d.doc_count}篇 / ${d.source_count}源</span>
        </h4>
        ${timelineHtml}

        ${renderEventReviewNoteBox(d, 'inline')}

        <div class="detail-action-stack">
          <button class="btn btn-primary" data-jump-studio="xueqiu_post" data-jump-events="${esc(ev.id)}">
            ✨ 去内容工坊做雪球帖 / 投教卡
          </button>
          <button class="btn" data-ask-copilot="${esc(copilotPrompt)}">
            🤖 在 AI 投研深度追问
          </button>
          <button class="btn" data-collapse-event="${esc(ev.id)}">
            收起详情 ▲
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderEventCard(ev, index) {
  const isExpanded = state.expandedEventId === ev.id;
  const dir = DIR_META[ev.primary_direction] || DIR_META.neutral;
  const leadClaim = ev.claims?.[0];
  const allEvs = (ev.claims || []).flatMap((c) => c.evidence || []);
  const citesHtml = allEvs.slice(0, 3).map((e, i) => `
    <button class="cite-btn ${e.match_type === 'fuzzy' ? 'fuzzy' : ''}"
            data-peek-event="${esc(ev.id)}" data-peek-idx="${i}"
            title="点击速览原文逐字证据（${esc(e.source_name)}）">[${i + 1}]</button>
  `).join('');

  const peek = !isExpanded ? state.peekEvidenceByEvent[ev.id] : null;
  const peekHtml = peek ? `
    <div class="inline-quote-peek" data-stop-card="1">
      <div class="mono" style="font-size:12px;color:var(--amber);display:flex;justify-content:space-between;gap:6px;margin-bottom:5px;">
        <span>${esc(peek.source_name)} · 偏移 ${peek.start_offset}–${peek.end_offset} (${peek.match_type === 'exact' ? '精确 ✓' : '容错'})</span>
        <button class="cite-btn" data-expand-event="${esc(ev.id)}" style="background:transparent;">展开全览 ▾</button>
      </div>
      <div>“<span class="hl-quote ${peek.match_type === 'fuzzy' ? 'fuzzy' : ''}">${esc(peek.quote)}</span>”</div>
    </div>
  ` : '';

  const reasonsHtml = Array.isArray(ev.personal_reasons) && ev.personal_reasons.length > 0
    ? `
      <div class="personal-reasons">
        ${ev.personal_reasons.slice(0, isExpanded ? 3 : 2).map((r) => `<span class="reason-pill">${esc(r)}</span>`).join('')}
      </div>
    `
    : '';

  const directImpacts = (ev.impacts || []).filter((i) => i.channel === 'direct').slice(0, isExpanded ? 4 : 2);
  const entitiesCleanText = directImpacts.length > 0
    ? `<span class="card-entities-text">${directImpacts.map((im) => `${esc(im.name)}${im.code ? ` <span class="mono">${esc(im.code)}</span>` : ''}`).join(' · ')}</span>`
    : '';

  const hasNote = Boolean((ev.user_note && ev.user_note.trim()) || ev.user_verdict);
  const noteHintText = ev.user_verdict && NOTE_VERDICT_LABEL[ev.user_verdict]
    ? `📝 ${NOTE_VERDICT_LABEL[ev.user_verdict]}`
    : '📝 已记笔记';

  const scoreVal = state.filters.sort === 'personal' && ev.personal_score != null
    ? Math.round(ev.personal_score)
    : Math.round(ev.hot_score || 0);

  return `
    <article class="bento-event-card ${isExpanded ? 'is-expanded' : ''}"
             id="bento-card-${esc(ev.id)}"
             style="view-transition-name: ${safeTransitionName(ev.id)};"
             ${isExpanded ? '' : `data-expand-event="${esc(ev.id)}"`}>
      <div class="bento-card-header" ${isExpanded ? `data-collapse-event="${esc(ev.id)}"` : ''}>
        <div class="card-meta">
          <div class="card-meta-left">
            <span class="rank-num">#${String(index + 1).padStart(2, '0')}</span>
            <span class="tier-badge tier-${ev.top_tier}">${TIER_CN[ev.top_tier] || '快讯'}</span>
            <span class="meta-clean-text">${MARKET_CN[ev.market] || esc(ev.market)} · ${esc(ev.event_type_label)}</span>
            ${ev.is_draft_policy ? '<span class="tag-draft">征求意见稿</span>' : ''}
          </div>
          <div class="card-meta-right mono" title="${state.filters.sort === 'personal' ? '个性化推荐分' : '量化事件热度分'}">
            热度 ${scoreVal} · ${fmtTime(ev.first_seen_at)} · ${ev.doc_count}篇
          </div>
        </div>

        <h3 class="card-title">${esc(ev.title)}</h3>
        <p class="card-summary">
          ${esc(leadClaim?.text || ev.summary || '')}
          ${citesHtml}
        </p>

        ${reasonsHtml}
        ${peekHtml}

        <div class="card-footer">
          <div class="card-impacts">
            <span class="dir-pill ${dir.cls}">${dir.label} · ${HORIZON_CN[ev.primary_horizon] || '短期'}</span>
            ${entitiesCleanText}
            ${ev.hits_watchlist ? '<span class="watch-dot-hint" title="命中自选观察池">✦ 观察池</span>' : ''}
            ${hasNote ? `<span class="note-hint-pill" title="展开查看个人复盘笔记">${esc(noteHintText)}</span>` : ''}
          </div>
          <div class="card-footer-right">
            <button type="button"
                    class="star-btn ${ev.starred ? 'is-starred' : ''}"
                    data-toggle-star="${esc(ev.id)}"
                    title="${ev.starred ? '取消收藏' : '加入收藏夹'}"
                    aria-label="${ev.starred ? '取消收藏' : '加入收藏夹'}">${ev.starred ? '★' : '☆'}</button>
            ${isExpanded
              ? `<button type="button" class="btn btn-sm" data-collapse-event="${esc(ev.id)}">收起详情 ▲</button>`
              : `<span class="card-action-link">展开详情 ▾</span>`}
          </div>
        </div>
      </div>

      ${isExpanded ? `
        <div class="bento-expand-body" id="bento-expand-${esc(ev.id)}" data-stop-card="1">
          ${renderExpandedDetailHtml(ev)}
        </div>
      ` : ''}
    </article>
  `;
}

function buildQuoteMarqueeGroupHtml(kpi = {}, hotPool = []) {
  const quotesRes = state.marketQuotes;
  const indicesMap = new Map((quotesRes?.indices || []).map((x) => [x.code, x]));
  const quoteHint = quotesRes
    ? `${quotesRes.disclaimer || '低频快照仅供参考，非实时逐笔行情'} · 快照时间 ${fmtTime(quotesRes.fetchedAt)}`
    : '低频快照仅供参考，非实时逐笔行情 · 正在同步大盘快照';

  const indexMarqueeItems = DEFAULT_INDEX_SPECS.map((spec) => {
    const q = indicesMap.get(spec.code);
    const hasPrice = q && q.price !== null && q.price !== undefined;
    const tone = hasPrice ? quoteToneClass(q) : 'is-off';
    return `
      <span class="mq-item mono" title="${esc(q?.name || spec.short)} (${esc(spec.code)}) · ${esc(quoteHint)}">
        <span class="mq-name">${esc(spec.short)}</span>
        ${hasPrice
          ? `<span class="mq-price">${formatQuotePrice(q.price)}</span><span class="mq-chg ${tone}">${formatQuotePct(q.changePct)}</span>`
          : `<span class="mq-chg is-off">-- 离线</span>`}
      </span>
    `;
  });

  const starStocks = collectHeroWatchEntities(hotPool, 8).filter((x) => x.code);
  const stockMarqueeItems = starStocks.map((st) => {
    const q = lookupQuoteByCode(st.code);
    const hasPrice = q && q.price !== null && q.price !== undefined;
    const tone = hasPrice ? quoteToneClass(q) : 'is-off';
    return `
      <span class="mq-item is-stock mono"
            data-filter-entity="${esc(st.entity_id)}" data-filter-entity-name="${esc(st.name)}"
            title="点击按「${esc(st.name)} (${esc(st.code)})」筛选工作台热点">
        <span class="mq-tag">✦</span>
        <span class="mq-name">${esc(st.name)}</span>
        ${hasPrice
          ? `<span class="mq-price">${formatQuotePrice(q.price)}</span><span class="mq-chg ${tone}">${formatQuotePct(q.changePct)}</span>`
          : `<span class="mq-chg is-off">${esc(st.code)}</span>`}
      </span>
    `;
  });

  const totalClaims = (kpi.verifiedClaims || 0) + (kpi.rejectedClaims || 0);
  const passRate = totalClaims > 0 ? `${Math.round((kpi.verifiedClaims / totalClaims) * 100)}%` : '100%';
  const activeEvCnt = kpi.eventCount ?? state.radar?.totalActiveEvents ?? state.events.length ?? 0;

  const kpiMarqueeItems = [
    `<span class="mq-item mono"><span class="mq-name">活跃事件</span><span class="mq-price">${activeEvCnt}</span></span>`,
    `<span class="mq-item mono"><span class="mq-name">Evidence 核验</span><span class="mq-chg" style="color:var(--ok);">${passRate} ✓</span></span>`
  ];

  return {
    quoteHint,
    html: [...indexMarqueeItems, ...stockMarqueeItems, ...kpiMarqueeItems].join('')
  };
}

function patchMarqueeQuotesDom() {
  const track = document.querySelector('#appRoot .marquee-track');
  if (!track) return;
  const kpi = state.today?.kpi || {};
  const hotPool = state.today?.hotEvents || state.events || [];
  const { html } = buildQuoteMarqueeGroupHtml(kpi, hotPool);
  const groups = track.querySelectorAll('.marquee-group');
  groups.forEach((g) => { g.innerHTML = html; });
  const refreshBtn = document.getElementById('refreshQuotesBtn');
  if (refreshBtn) {
    refreshBtn.disabled = Boolean(state.marketQuotesLoading);
    refreshBtn.textContent = state.marketQuotesLoading ? '↻ 同步中' : '↻ 行情';
  }
}

function renderDualTrackMarquee({ mode = 'hot', kpi = {}, hotPool = [] } = {}) {
  const { quoteHint, html: marqueeGroupHtml } = buildQuoteMarqueeGroupHtml(kpi, hotPool);

  // Build Track 2: 7x24 Breaking News Wire Broadcast (prefer state.radar.wireBroadcast, fallback to events)
  const rawWire = Array.isArray(state.radar?.wireBroadcast) && state.radar.wireBroadcast.length > 0
    ? state.radar.wireBroadcast
    : (hotPool.length > 0 ? hotPool : state.events || []).slice(0, 20).map((ev) => ({
      id: ev.id,
      title: ev.title,
      market: ev.market || 'CN',
      topTier: Number(ev.top_tier || 3),
      direction: ev.primary_direction || 'neutral',
      hotScore: Number(ev.hot_score || 0),
      eventTypeLabel: ev.event_type_label || '动态'
    }));

  const wireItemsHtml = rawWire.map((w) => {
    const tierTag = w.topTier <= 1 ? '官方披露' : (MARKET_CN[w.market] || w.market || '跨市场');
    const dirInfo = w.direction === 'positive'
      ? { text: '▲利好', cls: 'is-up' }
      : (w.direction === 'negative' ? { text: '▼利空', cls: 'is-down' } : { text: '●中性', cls: 'is-flat' });
    const hotNum = Math.round(Number(w.hotScore || 0));
    return `
      <button type="button" class="wire-item" data-wire-event="${esc(w.id)}"
              title="点击展开逐字证据链：${esc(w.title)}">
        <span class="wire-meta-tag ${w.topTier <= 1 ? 'is-t1' : ''}">[${esc(tierTag)}]</span>
        <span class="wire-title">${esc(w.title)}</span>
        <span class="wire-dir ${dirInfo.cls}">${dirInfo.text}</span>
        <span class="wire-hot">· 热度 ${hotNum}</span>
      </button>
    `;
  }).join('');

  return `
    <section class="dual-marquee-shell" aria-label="双轨实时行情与7×24突发热点电报播报带">
      <!-- 上轨：6 大盘指数 + 观察池明星股实时行情连续流 -->
      <div class="marquee-strip">
        <div class="marquee-viewport" title="鼠标悬停暂停行情滚动 · ${esc(quoteHint)}">
          <div class="marquee-track">
            <div class="marquee-group">${marqueeGroupHtml}</div>
            <div class="marquee-group marquee-group-clone" aria-hidden="true">${marqueeGroupHtml}</div>
          </div>
        </div>
        <div class="marquee-controls">
          ${state.busyMessage && mode === 'hot' ? `<span class="mono" style="font-size:13px;color:var(--link-blue);">${esc(state.busyMessage)}</span>` : ''}
          <button type="button" class="btn btn-sm" id="refreshQuotesBtn" title="${esc(quoteHint)}" ${state.marketQuotesLoading ? 'disabled' : ''}>
            ${state.marketQuotesLoading ? '↻ 同步中' : '↻ 行情'}
          </button>
          ${mode === 'hot' ? `
            <button type="button" class="btn btn-sm" data-run-pipeline="live" ${state.busyMessage ? 'disabled' : ''}>实时采集</button>
            <button type="button" class="btn btn-sm" id="toggleCockpitBtn" title="一键折叠或展开 3 格动态驾驶舱，专注阅读热点">
              ${state.cockpitCollapsed ? '展开驾驶舱 ▾' : '收起驾驶舱 ▴'}
            </button>
          ` : ''}
        </div>
      </div>

      <!-- 下轨：7×24 突发热点电报连续播报流（错速反向滚动，悬停暂停，点击弹逐字证据链） -->
      ${wireItemsHtml ? `
        <div class="wire-marquee-strip">
          <span class="wire-live-badge" title="7×24 突发金融电报连续播报 · 悬停暂停 · 点击直达逐字证据链">
            <span class="wire-live-dot"></span>
            <span>7×24 电报</span>
          </span>
          <div class="wire-marquee-viewport" title="鼠标悬停暂停电报滚动 · 点击任意电报直达逐字证据链">
            <div class="wire-marquee-track">
              <div class="marquee-group">${wireItemsHtml}</div>
              <div class="marquee-group marquee-group-clone" aria-hidden="true">${wireItemsHtml}</div>
            </div>
          </div>
        </div>
      ` : ''}
    </section>
  `;
}

function renderHotView() {
  const kpi = state.today?.kpi || {};
  const hotPool = state.today?.hotEvents || state.events || [];
  const latestBrief = state.today?.latestBrief;
  const radar = state.radar || null;

  const hasActiveFilter = Boolean(
    state.filters.q || state.filters.market || state.filters.direction ||
    state.filters.watchOnly || state.filters.starredOnly || state.filters.entityId
  );

  const mainFeedHtml = state.events.length === 0
    ? `
      <div class="empty-state">
        <div style="font-size:17px;font-weight:700;color:var(--ink-primary);margin-bottom:8px;">
          ${hasActiveFilter ? '当前筛选条件下暂无匹配事件' : '当前数据库暂无活跃金融热点'}
        </div>
        <div style="font-size:14.5px;margin-bottom:18px;">
          ${state.filters.starredOnly
            ? '你尚未收藏符合条件的事件，可先关闭「我的收藏」筛选或在卡片右下角点击 ☆ 收藏重点事件。'
            : '你可以点击下方按钮一键载入跨市场多源演示样本，或直接向公开财经信源发起实时抓取。'}
        </div>
        <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
          ${hasActiveFilter ? '<button class="btn btn-primary" id="resetFiltersBtn">清空筛选条件</button>' : ''}
          <button class="btn ${hasActiveFilter ? '' : 'btn-primary'}" data-run-pipeline="demo">一键载入多源演示样本并生成早报</button>
          <button class="btn" data-run-pipeline="live">执行实时公开信源采集</button>
        </div>
      </div>
    `
    : `<div class="bento-event-grid ${state.gridCols === '3' ? 'cols-3' : ''}">${state.events.map((ev, i) => renderEventCard(ev, i)).join('')}</div>`;

  return `
    <!-- 第 1 层 · 双轨全天候连续滚动播报带（实时行情流 + 7×24 突发热点电报反向流） -->
    ${renderDualTrackMarquee({ mode: 'hot', kpi, hotPool })}

    <!-- 第 2 层 · 精简 3 格宽敞动态 Hero 驾驶舱 (1fr · 1.35fr · 1.1fr) -->
    ${state.cockpitCollapsed ? '' : `
      <section class="bento-cockpit">
        ${renderHeroSentimentHeartbeatBento(hotPool, radar?.pulseWave)}
        ${renderHeroSankeyBento(radar?.sankey)}
        ${renderHeroWatchBriefCalendarBento(latestBrief, hotPool)}
      </section>
    `}

    <!-- 第 3 层 · 极简精工筛选胶囊条 -->
    <div class="filter-dock">
      <div class="filter-group">
        ${[
          { val: '', label: '全部市场' },
          { val: 'CN', label: 'A股' },
          { val: 'HK', label: '港股' },
          { val: 'US', label: '美股' }
        ].map((m) => `
          <button class="chip ${state.filters.market === m.val ? 'active' : ''}" data-filter-market="${m.val}">${m.label}</button>
        `).join('')}
        <span class="filter-sep"></span>
        ${[
          { val: '', label: '全部方向' },
          { val: 'positive', label: '▲ 利好' },
          { val: 'negative', label: '▼ 利空' }
        ].map((d) => `
          <button class="chip ${state.filters.direction === d.val ? 'active' : ''}" data-filter-dir="${d.val}">${d.label}</button>
        `).join('')}
        <button class="chip ${state.filters.watchOnly ? 'active' : ''}" id="watchOnlyBtn">✦ 观察池</button>
        <button class="chip ${state.filters.starredOnly ? 'active' : ''}" id="starredOnlyBtn">★ 我的收藏</button>
        ${state.filters.entityId ? `
          <button class="chip active" id="clearEntityFilterBtn" title="点击清除标的筛选">
            标的: ${esc(state.filters.entityName || state.filters.entityId)} ✕
          </button>
        ` : ''}
      </div>

      <div class="filter-group">
        <button class="chip ${state.filters.sort === 'hot' ? 'active' : ''}" data-sort="hot">按热度</button>
        <button class="chip ${state.filters.sort === 'time' ? 'active' : ''}" data-sort="time">按时间</button>
        <button class="chip ${state.filters.sort === 'personal' ? 'active' : ''}" data-sort="personal" title="基于你的浏览轨迹、观察池与产业链 1 跳图谱可解释重排">★ 为我推荐</button>
        <input class="search-input" id="feedSearchInput" value="${esc(state.filters.q)}" placeholder="筛选当前热点：标的 / 关键词…" />
        <div class="layout-segmented" role="group" aria-label="热点矩阵列数切换">
          <button type="button" class="layout-seg-btn ${state.gridCols === '2' ? 'active' : ''}" data-grid-cols="2">2列舒展</button>
          <button type="button" class="layout-seg-btn ${state.gridCols === '3' ? 'active' : ''}" data-grid-cols="3">3列紧凑</button>
        </div>
        ${state.expandedEventId ? '<button class="btn btn-sm" id="collapseAllBtn">收起 ▴</button>' : ''}
      </div>
    </div>

    <!-- 第 4 层 · 2 列舒展默认 / 3 列紧凑可切换 Bento 热点矩阵 -->
    ${mainFeedHtml}
  `;
}

/* ============================================================================
   View 1.5: 全景雷达 (v4.0 专属 60fps 交互可视化大屏)
   ============================================================================ */
function renderPortfolioExposurePanel(exposure) {
  const exp = exposure || { watchedEntityCount: 0, byMarket: [], byIndustry: [], signals: [] };
  const markets = (exp.byMarket || []).slice(0, 4);
  const industries = (exp.byIndustry || []).slice(0, 4);
  const signals = (exp.signals || []).slice(0, 5);

  return `
    <section class="radar-card">
      <div class="radar-card-head">
        <div>
          <h3 class="radar-card-title">自选组合暴露 &amp; 高置信信号</h3>
          <div class="radar-card-sub">覆盖 ${exp.watchedEntityCount || 0} 只观察池标的的市场与行业分布</div>
        </div>
        <button type="button" class="hero-panel-link" id="radarToWatchlistBtn">管理观察池 →</button>
      </div>

      <div class="exposure-split">
        <div class="exposure-box">
          <div class="exposure-box-title">
            <span>市场权重暴露</span>
            <span class="mono" style="font-size:12.5px;color:var(--ink-muted);">MARKET</span>
          </div>
          ${markets.length === 0
            ? '<div style="font-size:13.5px;color:var(--ink-muted);">暂无观察池标的</div>'
            : markets.map((m) => `
              <div class="exp-row">
                <div class="exp-row-label">
                  <span>${MARKET_CN[m.market] || esc(m.market)}</span>
                  <span class="mono">${m.count} 只 · ${m.pct}%</span>
                </div>
                <div class="exp-bar-track">
                  <div class="exp-bar-fill" style="width:${Math.min(100, Math.max(6, m.pct))}%;"></div>
                </div>
              </div>
            `).join('')}
        </div>

        <div class="exposure-box">
          <div class="exposure-box-title">
            <span>核心行业暴露</span>
            <span class="mono" style="font-size:12.5px;color:var(--ink-muted);">SECTOR</span>
          </div>
          ${industries.length === 0
            ? '<div style="font-size:13.5px;color:var(--ink-muted);">暂无行业分布</div>'
            : industries.map((ind) => `
              <div class="exp-row">
                <div class="exp-row-label">
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:62%;">${esc(ind.industry)}</span>
                  <span class="mono">${ind.pct}%</span>
                </div>
                <div class="exp-bar-track">
                  <div class="exp-bar-fill" style="width:${Math.min(100, Math.max(6, ind.pct))}%;"></div>
                </div>
              </div>
            `).join('')}
        </div>
      </div>

      <div class="exposure-box-title" style="margin-bottom:8px;">
        <span>观察池高置信异动信号</span>
        <span class="mono" style="font-size:12.5px;color:var(--ink-muted);">TOP ${signals.length}</span>
      </div>

      ${signals.length === 0
        ? '<div style="font-size:13.5px;color:var(--ink-muted);padding:8px 0;">当前暂无命中自选观察池的活跃信号</div>'
        : `
          <div class="signal-list">
            ${signals.map((sig) => {
              const dm = DIR_META[sig.direction] || DIR_META.neutral;
              return `
                <div class="signal-row" data-open-drawer="${esc(sig.eventId)}" title="点击查看事件逐字证据链详情">
                  <div class="signal-main">
                    <div class="signal-title">${esc(sig.title)}</div>
                    <div class="signal-meta mono">
                      ${esc(sig.entityName)}${sig.entityCode ? ` ${esc(sig.entityCode)}` : ''} · 热度 ${Math.round(sig.hotScore || 0)} · T${sig.topTier}
                    </div>
                  </div>
                  <span class="dir-pill ${dm.cls}">${dm.label}</span>
                </div>
              `;
            }).join('')}
          </div>
        `}
    </section>
  `;
}

function renderRadarView() {
  const radar = state.radar;
  if (state.radarLoading && !radar) {
    return `
      <div class="empty-state">
        <div style="font-size:16.5px;font-weight:700;color:var(--ink-primary);margin-bottom:8px;">
          正在加载 60fps 全景雷达终端…
        </div>
        <div class="mono" style="font-size:13.5px;color:var(--ink-muted);">
          量化情绪 K 线冲击图 · 360° 全息扫描产业链星云 · 流动桑基图 · 16 赛道迷你折线热力矩阵
        </div>
      </div>
    `;
  }
  if (!radar) {
    return `
      <div class="empty-state">
        <div style="font-size:17px;font-weight:700;color:var(--ink-primary);margin-bottom:8px;">
          全景雷达数据暂不可用
        </div>
        <div style="font-size:14px;color:var(--ink-secondary);margin-bottom:16px;">
          ${esc(state.radarError || '尚未获取到 /api/radar/overview 实时聚合数据，请点击下方按钮重试。')}
        </div>
        <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="refreshRadarBtn">↻ 重新加载全景雷达</button>
          <button type="button" class="btn" id="radarBackHotBtn">返回工作台</button>
        </div>
      </div>
    `;
  }

  const nodeCount = radar.constellation?.nodes?.length || 0;
  const edgeCount = radar.constellation?.edges?.length || 0;
  const totalEntities = radar.totalEntities ?? state.health?.counts?.entities ?? nodeCount;
  const totalRelations = radar.totalRelations ?? edgeCount;
  const heatCount = radar.heatmap?.length || 0;
  const watchedCount = radar.portfolioExposure?.watchedEntityCount || 0;
  const shockCount = (radar.candlestickSeries || []).filter((b) => b.shockEvent).length;

  return `
    <div class="radar-shell">
      <!-- 顶部复用精简双轨全天候连续播报带（实时行情 + 7×24 突发热点电报反向流） -->
      ${renderDualTrackMarquee({ mode: 'radar', kpi: state.today?.kpi || {}, hotPool: state.today?.hotEvents || state.events || [] })}

      ${state.radarError ? `
        <div class="radar-error-banner">
          <span>⚠ 最近一次刷新雷达失败：${esc(state.radarError)}（当前展示已缓存数据）</span>
          <button type="button" class="btn btn-sm btn-primary" id="retryRadarBannerBtn">立即重试</button>
        </div>
      ` : ''}

      <!-- 顶部全景雷达态势条 -->
      <section class="radar-status-bar">
        <div class="radar-status-left">
          <span class="radar-kpi-chip">活跃事件 <strong>${radar.totalActiveEvents ?? 0}</strong></span>
          <span class="radar-kpi-chip">跨市场实体 <strong>${totalEntities}</strong></span>
          <span class="radar-kpi-chip">产业链关系 <strong>${totalRelations}</strong></span>
          <span class="radar-kpi-chip">热点赛道 <strong>${heatCount}</strong></span>
          <span class="radar-kpi-chip">观察池 <strong>${watchedCount}</strong> 标的</span>
        </div>
        <div class="radar-toolbar-btns">
          ${state.busyMessage ? `<span class="mono" style="font-size:13px;color:var(--link-blue);">${esc(state.busyMessage)}</span>` : ''}
          <button type="button" class="btn btn-sm" id="radarSyncASharesBtn" ${state.syncingAShares ? 'disabled' : ''} title="从公开接口幂等同步全市场 5,000+ A 股实体词典">
            ${state.syncingAShares ? '同步中…' : '同步 5,000+ 全市场 A 股'}
          </button>
          <button type="button" class="btn btn-sm" data-run-pipeline="extended" ${state.busyMessage ? 'disabled' : ''}>
            载入新赛道样本 (+12)
          </button>
          <button type="button" class="btn btn-sm" id="refreshRadarBtn" ${state.radarLoading ? 'disabled' : ''}>
            ${state.radarLoading ? '刷新中…' : '↻ 刷新雷达'}
          </button>
          <button type="button" class="btn btn-sm btn-primary" id="radarBackHotBtn">返回工作台</button>
        </div>
      </section>

      <!-- 第 1 行（全宽主舞台）：60fps 量化市场情绪 K 线 & 重大事件冲击波叠加图 -->
      <section class="radar-card">
        <div class="radar-card-head">
          <div>
            <h2 class="radar-card-title">量化市场情绪 K 线 &amp; 重大事件冲击波叠加图</h2>
            <div class="radar-card-sub">
              20 周期量化多空 OHLC + MA5 均线 + 多空量能柱 · 共标注 ${shockCount} 个高热催化冲击点，移动十字准星读数，点击冲击点直达逐字证据链
            </div>
          </div>
          <div class="kline-card-legend">
            <span class="kl-legend-item"><span class="kl-bar-swatch" style="background:var(--up);"></span>阳线偏多</span>
            <span class="kl-legend-item"><span class="kl-bar-swatch" style="background:var(--down);"></span>阴线偏空</span>
            <span class="kl-legend-item"><span class="kl-line-swatch" style="background:var(--amber);"></span>MA5 均线</span>
            <span class="kl-legend-item"><span class="kl-diamond-swatch" style="background:var(--link-blue);"></span>事件冲击波（可点击）</span>
          </div>
        </div>
        <div class="kline-stage">
          <canvas id="radarQuantKlineCanvas" class="kline-canvas"></canvas>
        </div>
      </section>

      <!-- 第 2 行（双栏 1.42fr 1fr）：左 360° 全息扫描产业链星云 · 右 流动桑基 + 组合暴露 -->
      <div class="radar-top-grid">
        <section class="radar-card">
          <div class="radar-card-head">
            <div>
              <h2 class="radar-card-title">360° 全息雷达扫描产业链星云图</h2>
              <div class="radar-card-sub">
                ${nodeCount} 个高热核心节点 / ${edgeCount} 条传导关系 · 极坐标扫描光扇实时扫掠脉冲，支持滚轮缩放与公司检索定位
              </div>
            </div>
            <div class="radar-toolbar-btns">
              <input type="search"
                     class="constellation-search-input"
                     id="constellationSearchInput"
                     value="${esc(state.radarSearchQuery || '')}"
                     placeholder="定位公司：英伟达 / 宁德时代…"
                     autocomplete="off" />
              <div class="layout-segmented" role="group" aria-label="星云节点筛选">
                <button type="button" class="layout-seg-btn ${!state.radarWatchOnly ? 'active' : ''}" data-radar-watch-only="0">全部</button>
                <button type="button" class="layout-seg-btn ${state.radarWatchOnly ? 'active' : ''}" data-radar-watch-only="1">仅观察池</button>
              </div>
              <div class="zoom-btn-group" role="group" aria-label="星云缩放控制">
                <button type="button" class="zoom-btn" id="constellationZoomOutBtn" title="缩小星云 (滚轮向下)">－</button>
                <button type="button" class="zoom-btn" id="constellationZoomInBtn" title="放大星云 (滚轮向上)">＋</button>
              </div>
              <button type="button" class="btn btn-sm" id="resetConstellationBtn">重置布局</button>
            </div>
          </div>

          <div class="constellation-stage" id="constellationStage">
            <canvas id="radarConstellationCanvas" class="constellation-canvas"></canvas>
            <div class="constellation-tooltip" id="constellationTooltip" aria-hidden="true"></div>
            <div class="constellation-legend">
              <span class="cl-item"><span class="cl-dot" style="background:var(--up);"></span>偏多利好</span>
              <span class="cl-item"><span class="cl-dot" style="background:var(--link-blue);"></span>中性 / 赛道</span>
              <span class="cl-item"><span class="cl-dot" style="background:var(--down);"></span>偏空利空</span>
              <span class="cl-item"><span class="cl-ring"></span>观察池标的</span>
            </div>
            <div class="constellation-hint">滚轮缩放 · 拖拽联动 · 悬停聚焦 · 点击直达档案</div>
          </div>
        </section>

        <div class="radar-right-stack">
          <section class="radar-card">
            <div class="radar-card-head">
              <div>
                <h3 class="radar-card-title">多源情报流动桑基图</h3>
                <div class="radar-card-sub">信源等级 → 跨市场 → 多空方向 · 点击节点直达工作台筛选</div>
              </div>
              <span class="bento-kicker">ANIMATED SANKEY</span>
            </div>
            ${renderAnimatedSankeySvg(radar.sankey, { compact: false })}
          </section>

          ${renderPortfolioExposurePanel(radar.portfolioExposure)}
        </div>
      </div>

      <!-- 第 3 行（全宽）：16 大热门行业赛道多空热力矩阵（内嵌迷你趋势折线） -->
      <section class="radar-card">
        <div class="radar-card-head">
          <div>
            <h2 class="radar-card-title">16 大热门行业赛道多空热力矩阵</h2>
            <div class="radar-card-sub">按累计量化热度加权排布 · 内嵌 7 周期迷你情绪趋势折线 · 点击任意热力块查看代表最热事件，点击龙头股或「筛选 →」跳转工作台钻取</div>
          </div>
          <span class="bento-kicker">16-SECTOR HEATMAP · SPARKLINE</span>
        </div>
        ${renderSectorHeatmap(radar.heatmap)}
      </section>
    </div>
  `;
}

/* ============================================================================
   View 2: AI 投研 (Generative UI + Agent Workflow Copilot)
   ============================================================================ */
function formatAnswerHtml(answerText) {
  const lines = String(answerText || '').split(/\r?\n/).filter((l) => l.trim());
  const htmlParts = [];
  let inList = false;

  function decorateInline(raw) {
    let s = esc(raw);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\[(\d+)\]/g, '<button class="cite-btn" data-copilot-cite="$1">[$1]</button>');
    return s;
  }

  for (const line of lines) {
    if (line.trim().startsWith('- ')) {
      if (!inList) {
        htmlParts.push('<ul>');
        inList = true;
      }
      htmlParts.push(`<li>${decorateInline(line.trim().slice(2))}</li>`);
    } else {
      if (inList) {
        htmlParts.push('</ul>');
        inList = false;
      }
      htmlParts.push(`<p>${decorateInline(line)}</p>`);
    }
  }
  if (inList) htmlParts.push('</ul>');
  return htmlParts.join('');
}

function renderImpactGraphSvg(block, { context = 'copilot' } = {}) {
  const nodes = Array.isArray(block.nodes) ? block.nodes : [];
  const edges = Array.isArray(block.edges) ? block.edges : [];
  if (nodes.length < 2) return '';

  const W = 760;
  const H = 330;
  const cx = W / 2;
  const cy = H / 2;

  // Separate centers and satellites
  const centerNodes = nodes.filter((n) => n.role === 'center' || n.id === block.center_id);
  const centers = centerNodes.length > 0 ? centerNodes.slice(0, 2) : [nodes[0]];
  const centerIds = new Set(centers.map((c) => c.id));
  const satellites = nodes.filter((n) => !centerIds.has(n.id));

  const pos = new Map();
  if (centers.length === 1) {
    pos.set(centers[0].id, { x: cx, y: cy });
  } else {
    pos.set(centers[0].id, { x: cx - 125, y: cy });
    pos.set(centers[1].id, { x: cx + 125, y: cy });
  }

  const rx = centers.length > 1 ? 285 : 255;
  const ry = 118;
  satellites.forEach((n, idx) => {
    const angle = (-Math.PI / 2) + (2 * Math.PI * idx) / Math.max(1, satellites.length);
    pos.set(n.id, {
      x: Math.round(cx + rx * Math.cos(angle)),
      y: Math.round(cy + ry * Math.sin(angle))
    });
  });

  function dirColorVar(dir) {
    if (dir === 'positive') return 'var(--up)';
    if (dir === 'negative') return 'var(--down)';
    if (dir === 'uncertain') return 'var(--amber)';
    return 'var(--neutral)';
  }

  function dirSoftVar(dir) {
    if (dir === 'positive') return 'var(--up-soft)';
    if (dir === 'negative') return 'var(--down-soft)';
    if (dir === 'uncertain') return 'var(--amber-soft)';
    return 'var(--bg-surface)';
  }

  const edgesSvg = edges.map((e, i) => {
    const p1 = pos.get(e.source);
    const p2 = pos.get(e.target);
    if (!p1 || !p2) return '';
    const targetNode = nodes.find((n) => n.id === e.target);
    const toneDir = e.direction || targetNode?.direction || 'neutral';
    const stroke = dirColorVar(toneDir);
    const marker = toneDir === 'positive' ? 'url(#arrow-up)' : (toneDir === 'negative' ? 'url(#arrow-down)' : 'url(#arrow-neutral)');

    // Shorten line ends slightly so arrow rests cleanly outside node rect
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy) || 1;
    const startPad = 56;
    const endPad = 62;
    const x1 = p1.x + (dx / dist) * Math.min(startPad, dist * 0.35);
    const y1 = p1.y + (dy / dist) * Math.min(startPad, dist * 0.35);
    const x2 = p2.x - (dx / dist) * Math.min(endPad, dist * 0.38);
    const y2 = p2.y - (dy / dist) * Math.min(endPad, dist * 0.38);
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2 + (i % 2 === 0 ? -4 : 4);
    const labelText = String(e.label || e.rel_type || '').slice(0, 8);
    const pillW = Math.max(44, labelText.length * 11 + 14);

    return `
      <g>
        <line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"
              stroke="${stroke}" stroke-width="1.6" stroke-dasharray="${e.rel_type === 'competitor' ? '5 4' : ''}"
              marker-end="${marker}" opacity="0.88" />
        <rect x="${(mx - pillW / 2).toFixed(1)}" y="${(my - 10).toFixed(1)}" width="${pillW}" height="19" rx="9"
              fill="var(--bg-surface)" stroke="var(--border-hairline)" stroke-width="1" />
        <text x="${mx.toFixed(1)}" y="${(my + 3).toFixed(1)}" text-anchor="middle"
              fill="var(--ink-secondary)" font-size="12.5" font-family="var(--font-sans)">${esc(labelText)}</text>
      </g>
    `;
  }).join('');

  const nodesSvg = nodes.map((n) => {
    const p = pos.get(n.id);
    if (!p) return '';
    const isCenter = centerIds.has(n.id);
    const w = isCenter ? 132 : 122;
    const h = isCenter ? 54 : 46;
    const stroke = isCenter ? 'var(--ink-primary)' : dirColorVar(n.direction);
    const fill = isCenter ? 'var(--bg-surface)' : dirSoftVar(n.direction);
    const label = String(n.label || '').slice(0, 10);
    const sub = n.code ? `${n.code}${n.market ? ` · ${MARKET_CN[n.market] || n.market}` : ''}` : (MARKET_CN[n.market] || (n.kind === 'sector' ? '核心赛道' : '关联主体'));

    return `
      <g class="impact-svg-node" data-graph-node-id="${esc(n.id)}" data-graph-node-label="${esc(n.label)}" data-graph-node-kind="${esc(n.kind || '')}" data-graph-context="${esc(context)}">
        <title>${context === 'watchlist' ? `点击切换查看「${esc(n.label)}」公司研究档案` : `点击查看「${esc(n.label)}」关联情报`}</title>
        <rect x="${p.x - w / 2}" y="${p.y - h / 2}" width="${w}" height="${h}" rx="10"
              fill="${fill}" stroke="${stroke}" stroke-width="${isCenter ? 2 : 1.35}" />
        <text x="${p.x}" y="${p.y - (isCenter ? 3 : 2)}" text-anchor="middle"
              fill="var(--ink-primary)" font-size="${isCenter ? 13 : 12}" font-weight="700" font-family="var(--font-sans)">${esc(label)}</text>
        <text x="${p.x}" y="${p.y + (isCenter ? 14 : 13)}" text-anchor="middle"
              fill="var(--ink-muted)" font-size="12.5" font-family="var(--font-mono)">${esc(sub)}</text>
      </g>
    `;
  }).join('');

  return `
    <div class="impact-svg-wrap">
      <svg class="impact-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(block.title || '产业链影响传导图')}">
        <defs>
          <marker id="arrow-up" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--up)" />
          </marker>
          <marker id="arrow-down" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--down)" />
          </marker>
          <marker id="arrow-neutral" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--neutral)" />
          </marker>
        </defs>
        ${edgesSvg}
        ${nodesSvg}
      </svg>
    </div>
  `;
}

function renderGenUiBlock(block) {
  if (block.type === 'metric_strip') {
    return `
      <section class="genui-block">
        <div class="genui-block-head">
          <h3 class="genui-block-title"><span>${esc(block.title || '核心指标快照')}</span><span class="tag-subtle mono">metric_strip</span></h3>
        </div>
        <div class="genui-metric-strip">
          ${(block.items || []).map((it) => `
            <div class="genui-metric-cell">
              <div style="font-size:13px;color:var(--ink-muted);">${esc(it.label)}</div>
              <div class="genui-metric-val tone-${esc(it.tone || 'neutral')}">${esc(it.value)}</div>
              <div style="font-size:13px;color:var(--ink-secondary);">${esc(it.sub || '')}</div>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  if (block.type === 'comparison_table') {
    return `
      <section class="genui-block">
        <div class="genui-block-head">
          <h3 class="genui-block-title"><span>${esc(block.title || '标的横向对比矩阵')}</span><span class="tag-subtle mono">comparison_table</span></h3>
          <span style="font-size:13px;color:var(--ink-muted);">点击任意行打开逐字证据链抽屉</span>
        </div>
        <div style="overflow-x:auto;">
          <table class="table">
            <thead>
              <tr>
                ${(block.columns || ['公司', '代码', '最新核心事件', '关键数据', '影响方向', '信源等级', '报道数']).map((col) => `<th>${esc(col)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${(block.rows || []).map((r) => {
                const dir = DIR_META[r.direction] || DIR_META.neutral;
                return `
                  <tr ${r.latest_event_id ? `data-open-drawer="${esc(r.latest_event_id)}" style="cursor:pointer;"` : ''}>
                    <td><strong>${esc(r.name)}</strong></td>
                    <td class="mono" style="color:var(--ink-secondary);">${esc(r.code || '-')}</td>
                    <td style="max-width:280px;">${esc(r.latest_event)} ${r.cite_num ? `<button class="cite-btn" data-copilot-cite="${r.cite_num}">[${r.cite_num}]</button>` : ''}</td>
                    <td class="mono"><strong>${esc(r.key_metric)}</strong></td>
                    <td><span class="dir-pill ${dir.cls}">${dir.label}</span></td>
                    <td><span class="tier-badge tier-${r.top_tier || 3}">Tier ${r.top_tier || 3}</span></td>
                    <td class="mono">${r.doc_count ?? 0} 篇</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  if (block.type === 'impact_graph') {
    return `
      <section class="genui-block">
        <div class="genui-block-head">
          <h3 class="genui-block-title"><span>${esc(block.title || '产业链影响传导图')}</span><span class="tag-subtle mono">impact_graph</span></h3>
          <div class="impact-legend">
            <span><i class="legend-dot" style="background:var(--up);"></i>偏正面</span>
            <span><i class="legend-dot" style="background:var(--down);"></i>偏负面</span>
            <span><i class="legend-dot" style="background:var(--neutral);"></i>中性/同业</span>
            <span>点击节点查看关联详情</span>
          </div>
        </div>
        ${renderImpactGraphSvg(block)}
      </section>
    `;
  }

  if (block.type === 'edu_card_preview' && block.card) {
    const c = block.card;
    const act = block.studio_action || { label: '转入内容工坊导出高清 PNG', template: 'edu_card', event_ids: [] };
    return `
      <section class="genui-block">
        <div class="genui-block-head">
          <h3 class="genui-block-title"><span>${esc(block.title || '金融投教卡片预览')}</span><span class="tag-subtle mono">edu_card_preview</span></h3>
          <button class="btn btn-primary" data-jump-studio="${esc(act.template)}" data-jump-events="${esc((act.event_ids || []).join(','))}">
            ✨ ${esc(act.label || '转入内容工坊导出高清 PNG')}
          </button>
        </div>
        <div class="edu-preview-box">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
            <div>
              <span class="tag-subtle">${esc(c.category || '金融投教')}</span>
              <h4 style="margin:6px 0 2px;font-size:18px;">${esc(c.concept)}</h4>
              <div class="mono" style="font-size:13px;color:var(--ink-muted);">${esc(c.englishName || '')}</div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:13px;color:var(--ink-muted);">本次核心量化指标</div>
              <div class="mono" style="font-size:16px;font-weight:700;color:var(--up);">${esc(c.keyMetric || '')}</div>
            </div>
          </div>
          <div style="padding:9px 12px;background:var(--bg-surface);border-left:3px solid var(--accent);border-radius:0 6px 6px 0;margin-bottom:12px;font-size:13px;">
            <strong>一句话看懂：</strong>${esc(c.tagline)}
          </div>
          <div class="edu-preview-grid">
            <div>
              <div style="font-size:12px;font-weight:700;margin-bottom:5px;">通俗概念拆解</div>
              <div style="font-size:12.6px;color:var(--ink-secondary);line-height:1.65;margin-bottom:10px;">${esc(c.definition)}</div>
              <div style="font-size:12px;font-weight:700;margin-bottom:5px;">本次事件案例</div>
              <div style="font-size:12.5px;color:var(--ink-primary);padding:9px 11px;background:var(--bg-surface);border-radius:6px;border:1px solid var(--border-hairline);">${esc(c.caseStudy)}</div>
            </div>
            <div>
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">新手常见误区</div>
              <ol style="margin:0;padding-left:18px;color:var(--ink-secondary);font-size:12.4px;line-height:1.65;">
                ${(c.pitfalls || []).map((p) => `<li style="margin-bottom:6px;">${esc(p)}</li>`).join('')}
              </ol>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  if (block.type === 'event_cards') {
    return `
      <section class="genui-block">
        <div class="genui-block-head">
          <h3 class="genui-block-title"><span>${esc(block.title || '关联热点事件')}</span><span class="tag-subtle mono">event_cards</span></h3>
        </div>
        <div class="genui-event-grid">
          ${(block.items || []).map((ev) => {
            const dir = DIR_META[ev.primary_direction] || DIR_META.neutral;
            return `
              <div class="genui-event-mini" data-open-drawer="${esc(ev.id)}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
                  <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
                    <span class="tier-badge tier-${ev.top_tier}">${TIER_CN[ev.top_tier] || '快讯'}</span>
                    <span class="tag-subtle mono">${MARKET_CN[ev.market] || esc(ev.market)}</span>
                    <span class="dir-pill ${dir.cls}">${dir.label}</span>
                  </div>
                  <span class="mono" style="font-size:13px;color:var(--ink-muted);">${ev.doc_count}篇</span>
                </div>
                <div style="font-weight:650;font-size:13.5px;line-height:1.45;margin-bottom:5px;">${esc(ev.title)}</div>
                <div style="font-size:12.2px;color:var(--ink-secondary);line-height:1.55;">
                  ${esc((ev.summary || '').slice(0, 96))}${(ev.summary || '').length > 96 ? '…' : ''}
                  ${(ev.cite_nums || []).map((n) => `<span class="cite-btn">[${n}]</span>`).join('')}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    `;
  }

  if (block.type === 'evidence_quotes') {
    return `
      <section class="genui-block" id="copilotEvidenceBlock">
        <div class="genui-block-head">
          <h3 class="genui-block-title"><span>${esc(block.title || '逐字核验原文证据链')}</span><span class="tag-subtle mono">evidence_quotes</span></h3>
          <span class="mono" style="font-size:13px;color:var(--ok);">100% 原文字符偏移锁定 ✓</span>
        </div>
        ${(block.items || []).length === 0
          ? '<div style="font-size:12.5px;color:var(--ink-muted);">暂无关联原文证据</div>'
          : (block.items || []).map((q) => `
            <div class="evidence-box" id="copilot-evd-${q.n}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px;">
                <div>
                  <span class="mono" style="color:var(--link-blue);font-weight:700;">[${q.n}]</span>
                  <span class="tier-badge tier-${q.tier}" style="margin-left:5px;">${TIER_CN[q.tier] || '快讯'}</span>
                  <strong style="margin-left:6px;font-size:12.5px;">${esc(q.source_name)}</strong>
                </div>
                <span class="mono" style="font-size:13px;color:var(--ink-muted);">${fmtTime(q.published_at)} · 偏移 ${q.start_offset}–${q.end_offset}</span>
              </div>
              <div style="font-size:12.8px;color:var(--ink-secondary);line-height:1.68;">
                “<span class="hl-quote ${q.match_type === 'fuzzy' ? 'fuzzy' : ''}">${esc(q.quote)}</span>”
              </div>
              <div style="display:flex;justify-content:flex-end;gap:10px;align-items:center;margin-top:8px;font-size:13px;">
                <button class="btn" style="padding:3px 9px;font-size:13px;" data-open-doc="${esc(q.doc_id)}" data-open-evd="${esc(q.evidence_id)}">查看完整快照</button>
                <a href="${esc(q.url)}" target="_blank" rel="noopener" style="color:var(--link-blue);text-decoration:none;">原网页 ↗</a>
              </div>
            </div>
          `).join('')}
      </section>
    `;
  }

  if (block.type === 'action_bar') {
    return `
      <section class="genui-block">
        <div class="genui-action-bar">
          <div>
            <div style="font-size:13.5px;font-weight:700;">${esc(block.title || '一键联动内容生产力工坊')}</div>
            <div style="font-size:12px;color:var(--ink-muted);">直接携带本次检索到的已核验事件与逐字证据链进入工坊创作</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            ${(block.actions || []).map((a, idx) => `
              <button class="btn ${idx === 0 ? 'btn-primary' : ''}"
                      data-jump-studio="${esc(a.template)}"
                      data-jump-events="${esc((a.event_ids || []).join(','))}">
                ✨ ${esc(a.label)}
              </button>
            `).join('')}
          </div>
        </div>
      </section>
    `;
  }

  return '';
}

function renderCopilotView() {
  const { query, loading, error, result } = state.copilot;
  const intentInfo = result ? (INTENT_META[result.intent] || INTENT_META.general_rag) : null;

  return `
    <div class="copilot-wrap">
      <section class="copilot-composer">
        <div class="copilot-header-row">
          <div>
            <h2 class="copilot-title">AI 投研助手 · Generative UI & Agent Workflow</h2>
            <div style="font-size:12px;color:var(--ink-muted);margin-top:2px;">
              4 步可追踪金融 Agent（意图路由 → 底层工具检索 → Evidence Gate 逐字核验 → 动态组件装配），零 API Key 秒级体验
            </div>
          </div>
          <span class="tag-subtle mono">快捷键 ⌘J</span>
        </div>

        <form class="copilot-input-row" id="copilotForm">
          <input class="copilot-input" id="copilotInput" value="${esc(query)}"
                 placeholder="输入投研问题，例如：对比比亚迪和宁德时代最新业绩 / 解读光伏规范政策并做张投教卡…" />
          <button type="submit" class="btn btn-primary" style="padding:0 18px;" ${loading ? 'disabled' : ''}>
            ${loading ? '研判中…' : '发起投研 →'}
          </button>
        </form>

        <div class="prompt-pills">
          <span style="font-size:13px;color:var(--ink-muted);align-self:center;">一键体验：</span>
          ${COPILOT_EXAMPLES.map((ex) => `
            <button type="button" class="prompt-pill" data-copilot-prompt="${esc(ex)}">${esc(ex)}</button>
          `).join('')}
        </div>
      </section>

      ${error ? `<div class="empty-state" style="color:var(--up);border-color:var(--up);">${esc(error)}</div>` : ''}

      ${loading ? `
        <div class="empty-state">
          <div style="font-size:14.5px;font-weight:600;color:var(--ink-primary);margin-bottom:6px;">正在执行 4 步金融 Agent Workflow…</div>
          <div class="mono" style="font-size:12px;color:var(--ink-muted);">intent_router → tool_execution → evidence_guard → genui_composer</div>
        </div>
      ` : !result ? `
        <div class="empty-state">
          <div style="font-size:15px;font-weight:650;color:var(--ink-primary);margin-bottom:6px;">点击上方任意示例胶囊，体验真正的 Generative UI 金融投研</div>
          <div style="font-size:12.5px;color:var(--ink-secondary);max-width:580px;margin:0 auto;">
            区别于纯文本对话，系统会依据意图动态装配「双公司对比矩阵」「交互式 SVG 产业链传导图」「投教图文卡预览」「逐字高亮证据链」并一键联动内容工坊。
          </div>
        </div>
      ` : `
        <!-- 上层：可折叠 Agent Workflow 轨迹卡片 -->
        <details class="workflow-card" open>
          <summary>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:13px;">Agent Workflow 执行轨迹</strong>
              <span class="dir-pill ${intentInfo.cls}">${intentInfo.label}</span>
              <span class="tag-subtle mono">${esc(result.intent)}</span>
              <span class="tag-subtle mono">${result.mode === 'llm-enhanced' ? 'LLM 增强' : '零Key确定性引擎'}</span>
            </div>
            <div class="mono" style="font-size:13px;color:var(--ink-muted);">
              ${(result.steps || []).length} 步完成 · 总耗时 ${result.durationMs}ms · 点击折叠/展开
            </div>
          </summary>
          <div class="wf-steps">
            ${(result.steps || []).map((st, idx) => `
              <div class="wf-step-row">
                <span class="wf-step-idx">${idx + 1}</span>
                <div>
                  <div class="wf-step-tool">${esc(st.step)}</div>
                  <div class="mono" style="font-size:13px;color:var(--ink-muted);">${esc(st.tool)}</div>
                </div>
                <div>
                  <div class="wf-step-summary">${esc(st.summary)}</div>
                  ${st.input ? `<div class="wf-step-input">入参：${esc(JSON.stringify(st.input))}</div>` : ''}
                </div>
                <span class="wf-step-ms">${st.latencyMs} ms</span>
              </div>
            `).join('')}
          </div>
        </details>

        <!-- 中层：核心结论回答 -->
        <section class="copilot-answer-card">
          <div class="genui-block-head" style="margin-bottom:10px;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 class="genui-block-title">核验投研结论</h3>
              <span class="dir-pill ${result.compliance?.ok !== false ? 'dir-ok' : 'dir-negative'}">
                ${result.compliance?.ok !== false ? '✓ 合规与财务数字校验通过' : '⚠ 触发合规提示'}
              </span>
            </div>
            <span class="tag-subtle">${esc(result.aiBadge || 'AI 辅助整理')}</span>
          </div>
          <div class="copilot-answer-body">${formatAnswerHtml(result.answer)}</div>
          <div class="paper-disclaimer" style="margin-top:14px;">${esc(result.disclaimer || '')}</div>
        </section>

        <!-- 下层：Generative UI 动态组件装配区 -->
        <div class="genui-stack">
          ${(result.ui_blocks || []).map((blk) => renderGenUiBlock(blk)).join('')}
        </div>
      `}
    </div>
  `;
}

async function runCopilotQuery(q) {
  const query = String(q || '').trim();
  if (!query) {
    showToast('请输入投研问题');
    return;
  }
  state.copilot.query = query;
  state.copilot.loading = true;
  state.copilot.error = '';
  render();

  try {
    const res = await api('/api/agent/query', {
      method: 'POST',
      body: { query }
    });
    state.copilot.result = res;
    if (Array.isArray(res.entities) && res.entities.length > 0) {
      recordPreferEntities(res.entities.map((e) => e.id));
    }
  } catch (err) {
    state.copilot.error = err.message;
    showToast(err.message, 3200);
  } finally {
    state.copilot.loading = false;
    render();
  }
}

/* ============================================================================
   View 3: 内容工坊 (AIGC Content Studio — 4 Templates + Canvas PNG + Compliance)
   ============================================================================ */
function renderBriefingSubView() {
  const brief = state.activeBriefing;
  const doc = brief?.doc;

  return `
    <div class="briefing-wrap">
      <div class="pulse-strip" style="margin-bottom:20px;">
        <div style="display:flex;align-items:center;gap:10px;">
          <select class="select" id="briefSelect" style="width:auto;min-width:240px;">
            ${state.briefings.length === 0
              ? '<option value="">暂无已生成早报</option>'
              : state.briefings.map((b) => `
                <option value="${esc(b.id)}" ${brief?.id === b.id ? 'selected' : ''}>
                  ${esc(b.title)} (${fmtTime(b.created_at)})
                </option>
              `).join('')}
          </select>
        </div>
        <div class="pulse-actions">
          <button class="btn" id="genNewBriefBtn">生成最新一期</button>
          ${brief ? '<button class="btn" id="copyMdBtn">复制 Markdown</button>' : ''}
          ${brief ? '<button class="btn btn-primary" id="downloadMdBtn">导出 .md</button>' : ''}
          ${brief ? '<button class="btn" id="previewBriefPushBtn" title="离线/只读模式也可预览完整飞书卡片或企微 Markdown 推送载荷">预览推送卡片 (Dry-Run)</button>' : ''}
          ${brief ? '<button class="btn" id="pushBriefWebhookBtn">推送到飞书/企微</button>' : ''}
        </div>
      </div>

      ${!brief || !doc ? `
        <div class="empty-state">
          <div style="font-size:15px;font-weight:600;margin-bottom:8px;">尚未生成每日金融早报</div>
          <div style="font-size:12.5px;margin-bottom:14px;">先在「今日热榜」载入或采集事件后，即可一键生成句句附逐字引用的金融早报。</div>
          <button class="btn btn-primary" id="genNewBriefBtnEmpty">立即生成早报</button>
        </div>
      ` : `
        <article class="briefing-paper">
          <header class="paper-masthead">
            <div class="paper-kicker">FIN-AIHOT EDITION · ${esc(doc.editionDate)} · 截止 ${esc(doc.cutoffShort)} 北京时间</div>
            <h1 class="paper-title">${esc(doc.title)}</h1>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <span class="dir-pill dir-ok">✓ 逐字证据校验 ${brief.stats?.verifiedSentences ?? 0}/${brief.stats?.sentenceCount ?? 0} 句</span>
              <span class="tag-subtle">${esc(doc.aiBadge)}</span>
              <span class="tag-subtle mono">引用来源 ${doc.sources?.length ?? 0} 条</span>
            </div>
          </header>

          ${(doc.blocks || []).map((blk) => `
            <section>
              <h2 class="paper-block-title">${esc(blk.heading)}</h2>
              ${blk.type === 'highlights'
                ? (blk.items || []).map((it) => `
                  <div class="paper-item" style="padding:12px 14px;background:var(--bg-canvas);border-radius:10px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                      <strong style="cursor:pointer;" data-open-drawer="${esc(it.event_id)}">[${MARKET_CN[it.market] || esc(it.market)}] ${esc(it.title)}</strong>
                      <span class="tag-subtle">${esc(it.tag)}</span>
                    </div>
                    <div style="color:var(--ink-secondary);font-size:13.2px;">
                      ${esc(it.sentence.text.replace(`${it.title}：`, ''))}
                      ${(it.sentence.cite_nums || []).map((n) => `<button class="cite-btn" data-jump-source="${n}">[${n}]</button>`).join('')}
                    </div>
                  </div>
                `).join('')
                : (blk.items || []).map((it) => `
                  <div class="paper-item">
                    <div class="paper-item-title">
                      <span style="cursor:pointer;" data-open-drawer="${esc(it.event_id)}">[${MARKET_CN[it.market] || esc(it.market)}] ${esc(it.title)}</span>
                      ${it.is_draft ? '<span class="tag-draft" style="margin-left:6px;">征求意见稿</span>' : ''}
                    </div>
                    <ul style="margin:6px 0;padding-left:18px;color:var(--ink-secondary);">
                      ${(it.sentences || []).map((s) => `
                        <li style="margin-bottom:4px;">
                          ${esc(s.text)}
                          ${(s.cite_nums || []).map((n) => `<button class="cite-btn" data-jump-source="${n}">[${n}]</button>`).join('')}
                        </li>
                      `).join('')}
                    </ul>
                  </div>
                `).join('')}
            </section>
          `).join('')}

          <section id="briefSourcesSection">
            <h2 class="paper-block-title">引用来源与原文逐字摘录</h2>
            ${(doc.sources || []).map((src) => `
              <div id="brief-src-${src.n}" style="padding:8px 10px;border-bottom:1px solid var(--border-hairline);font-size:12.5px;">
                <span class="mono" style="color:var(--link-blue);font-weight:700;">[${src.n}]</span>
                <strong>${esc(src.source_name)}</strong>
                <span class="mono" style="color:var(--ink-muted);margin-left:6px;">${esc(src.published_bj)}</span>
                <div style="color:var(--ink-secondary);margin-top:3px;">
                  “<span class="hl-quote">${esc(src.quote)}</span>”
                  <button class="cite-btn" data-open-doc="${esc(src.doc_id)}" data-open-evd="${esc(src.evidence_id)}" style="margin-left:6px;">查看原文快照</button>
                  <a href="${esc(src.url)}" target="_blank" rel="noopener" style="color:var(--link-blue);margin-left:8px;text-decoration:none;font-size:13px;">原链接 ↗</a>
                </div>
              </div>
            `).join('')}
          </section>

          <footer class="paper-disclaimer">${esc(doc.disclaimer)}</footer>
        </article>
      `}
    </div>
  `;
}

function renderCompliancePanel(compliance, sources = []) {
  const c = compliance;
  if (!c) {
    return `
      <aside class="rail-card">
        <h3 class="rail-heading">实时合规与核验面板</h3>
        <div style="font-size:12.5px;color:var(--ink-muted);">选择左侧事件并生成内容后，将在此实时扫描荐股禁用词与财务数字一致性。</div>
      </aside>
    `;
  }

  const sum = c.summary || {};
  const problemSentences = (c.sentences || []).filter((s) => !s.ok || s.warnings?.length > 0);

  return `
    <aside class="rail-card" id="studioCompliancePanel">
      <h3 class="rail-heading">
        <span>实时合规与核验</span>
        <span class="mono" style="font-size:13px;color:var(--ink-muted);">${state.studio.checking ? '检测中…' : 'Live Guard'}</span>
      </h3>

      <div class="compliance-status-banner ${c.ok ? 'pass' : 'fail'}">
        ${c.ok ? '✓ 合规与财务数字校验全部通过' : '✕ 触发合规或财务数字告警，请修改'}
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px;">
        <div class="genui-metric-cell" style="padding:9px 10px;">
          <div style="font-size:13px;color:var(--ink-muted);">通过句数</div>
          <div class="mono" style="font-size:15px;font-weight:700;color:var(--ok);">${sum.passedSentences ?? 0}/${sum.totalSentences ?? 0}</div>
        </div>
        <div class="genui-metric-cell" style="padding:9px 10px;">
          <div style="font-size:13px;color:var(--ink-muted);">风险拦截</div>
          <div class="mono" style="font-size:15px;font-weight:700;color:${(c.bannedWords?.length || c.numberMismatches?.length) ? 'var(--up)' : 'var(--ok)'};">
            ${(c.bannedWords?.length || 0) + (c.numberMismatches?.length || 0)} 项
          </div>
        </div>
      </div>

      <div style="margin-bottom:12px;">
        <div style="font-size:12px;font-weight:650;margin-bottom:4px;">荐股禁用词扫描</div>
        ${c.bannedWords?.length
          ? `<div class="compliance-chip-list">${c.bannedWords.map((w) => `<span class="compliance-chip-danger">✕ ${esc(w)}</span>`).join('')}</div>`
          : '<div style="font-size:12px;color:var(--ok);">零命中（无买入/卖出/目标价/必涨等违规表述）✓</div>'}
      </div>

      <div style="margin-bottom:12px;">
        <div style="font-size:12px;font-weight:650;margin-bottom:4px;">财务数字一致性核验</div>
        ${c.numberMismatches?.length
          ? `<div class="compliance-chip-list">${c.numberMismatches.map((n) => `<span class="compliance-chip-danger">≠ ${esc(n)}</span>`).join('')}</div>
             <div style="font-size:13px;color:var(--up);margin-top:4px;">上述数值未在关联原文快照中找到等值项，疑似幻觉或误改。</div>`
          : '<div style="font-size:12px;color:var(--ok);">全部财务指标与原文快照 100% 等值 ✓</div>'}
      </div>

      ${c.warningWords?.length ? `
        <div style="margin-bottom:12px;">
          <div style="font-size:12px;font-weight:650;margin-bottom:4px;">审慎措辞提示词</div>
          <div class="compliance-chip-list">${c.warningWords.map((w) => `<span class="compliance-chip-warn">! ${esc(w)}</span>`).join('')}</div>
        </div>
      ` : ''}

      ${problemSentences.length > 0 ? `
        <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border-hairline);">
          <div style="font-size:12px;font-weight:650;margin-bottom:6px;">问题句定位（${problemSentences.length}）</div>
          ${problemSentences.slice(0, 5).map((ps) => `
            <div style="padding:7px 9px;background:var(--bg-canvas);border-radius:6px;border-left:2.5px solid ${ps.ok ? 'var(--amber)' : 'var(--up)'};font-size:13px;margin-bottom:6px;color:var(--ink-secondary);">
              <div>${esc(ps.text.slice(0, 88))}${ps.text.length > 88 ? '…' : ''}</div>
              <div class="mono" style="font-size:13px;color:${ps.ok ? 'var(--amber)' : 'var(--up)'};margin-top:3px;">
                ${[
                  ps.banned?.length ? `禁用词: ${ps.banned.join('、')}` : '',
                  ps.numberMismatches?.length ? `数字不符: ${ps.numberMismatches.join('、')}` : '',
                  ps.warnings?.length ? `提示词: ${ps.warnings.join('、')}` : ''
                ].filter(Boolean).join(' · ')}
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      ${sources.length > 0 ? `
        <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border-hairline);">
          <div style="font-size:12px;font-weight:650;margin-bottom:6px;">绑定原文出处（${sources.length}）</div>
          ${sources.slice(0, 5).map((s) => `
            <div style="font-size:13px;padding:5px 0;border-bottom:1px solid var(--border-hairline);color:var(--ink-secondary);">
              <span class="mono" style="color:var(--link-blue);font-weight:700;">[${s.n}]</span>
              <strong>${esc(s.source_name)}</strong>
              <span class="mono" style="color:var(--ink-muted);"> ${esc(s.published_bj)}</span>
              <div style="margin-top:2px;">
                “${esc(s.quote)}”
                <button class="cite-btn" data-open-doc="${esc(s.doc_id)}" data-open-evd="${esc(s.evidence_id)}">快照</button>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </aside>
  `;
}

function renderStudioCenter(draft) {
  if (state.studio.generating) {
    return `
      <section class="studio-workspace">
        <div class="empty-state" style="border:0;">正在基于已核验事件与逐字证据链生成内容…</div>
      </section>
    `;
  }

  if (!draft) {
    return `
      <section class="studio-workspace">
        <div class="empty-state" style="border:0;">
          <div style="font-weight:600;margin-bottom:6px;">请在左侧勾选 1–3 个活跃事件</div>
          <div style="font-size:12.5px;margin-bottom:14px;">点击「生成内容」即可输出附带逐字证据与合规扫描的专业金融内容。</div>
          <button class="btn btn-primary" id="studioGenCenterBtn">立即生成</button>
        </div>
      </section>
    `;
  }

  const tpl = draft.template;
  const editMode = state.studio.editMode;

  let bodyHtml = '';
  if (editMode) {
    bodyHtml = `
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:12px;color:var(--ink-muted);">
          <span>在线改写模式：输入时实时触发合规扫描（试着加入“闭眼买 / 目标价”或改大金额观察右侧实时拦截）</span>
          <button class="btn" id="studioResetDraftBtn" style="padding:3px 9px;font-size:13px;">还原初始生成稿</button>
        </div>
        <textarea class="studio-textarea" id="studioEditorArea">${esc(state.studio.editorText)}</textarea>
      </div>
    `;
  } else if (tpl === 'xueqiu_post') {
    const sec = draft.sections || {};
    bodyHtml = `
      <article class="xueqiu-post-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
          <span class="tag-subtle">雪球社区深度帖</span>
          <span class="mono" style="font-size:13px;color:var(--ink-muted);">${esc(draft.aiBadge || '')}</span>
        </div>
        <h2 class="xueqiu-post-title">${esc(sec.headline || draft.title)}</h2>
        <div class="xueqiu-post-lead">${esc(sec.lead || '')}</div>

        <h3 style="font-size:14px;margin:14px 0 8px;">核心要点拆解</h3>
        <ol style="margin:0 0 14px;padding-left:18px;color:var(--ink-secondary);line-height:1.7;">
          ${(sec.bullets || []).map((b) => `
            <li style="margin-bottom:8px;">
              <strong style="color:var(--ink-primary);">${esc(b.title)}：</strong>${esc(b.text)}
              ${(b.cite_nums || []).map((n) => `<span class="cite-btn">[${n}]</span>`).join('')}
            </li>
          `).join('')}
        </ol>

        ${sec.impacts?.length ? `
          <h3 style="font-size:14px;margin:14px 0 8px;">关联标的与传导观察</h3>
          <div style="display:flex;flex-wrap:wrap;gap:7px;margin-bottom:14px;">
            ${sec.impacts.map((im) => {
              const d = DIR_META[im.direction] || DIR_META.neutral;
              return `<span class="dir-pill ${d.cls}">${esc(im.name)}${im.code ? ` ${esc(im.code)}` : ''} · ${d.label} (${im.channel === 'direct' ? '直接' : '1跳'})</span>`;
            }).join('')}
          </div>
        ` : ''}

        <h3 style="font-size:14px;margin:14px 0 8px;">社区讨论核心问题</h3>
        <ul style="margin:0 0 14px;padding-left:18px;color:var(--ink-secondary);line-height:1.68;">
          ${(sec.discussionQuestions || []).map((q) => `<li style="margin-bottom:5px;">${esc(q)}</li>`).join('')}
        </ul>

        <div class="paper-disclaimer" style="margin-top:12px;">${esc(draft.disclaimer || '')}</div>
      </article>
    `;
  } else if (tpl === 'video_script') {
    bodyHtml = `
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
          <div>
            <h2 style="margin:0;font-size:17px;">${esc(draft.title)}</h2>
            <div class="mono" style="font-size:13px;color:var(--ink-muted);margin-top:3px;">
              总时长 ${draft.totalDurationSec || 60} 秒 · 共 ${(draft.scenes || []).length} 个分镜 · 逐字引用校验通过
            </div>
          </div>
          <span class="dir-pill dir-ok">⏱ ${draft.totalDurationSec || 60}s 精准卡点</span>
        </div>

        <div style="overflow-x:auto;">
          <table class="table">
            <thead>
              <tr>
                <th style="width:94px;">时间轴</th>
                <th style="width:96px;">环节</th>
                <th style="width:36%;">画面 / 花字提示</th>
                <th>口播文案（含引文角标）</th>
              </tr>
            </thead>
            <tbody>
              ${(draft.scenes || []).map((sc) => `
                <tr>
                  <td class="mono" style="white-space:nowrap;">
                    <strong>${esc(sc.timeRange)}</strong>
                    <div style="font-size:13px;color:var(--ink-muted);">第${sc.sceneNo}镜 · ${sc.durationSec}s</div>
                  </td>
                  <td><span class="tag-subtle">${esc(sc.segment)}</span></td>
                  <td style="color:var(--ink-secondary);font-size:12.2px;line-height:1.55;">${esc(sc.visualCue)}</td>
                  <td style="color:var(--ink-primary);font-size:12.6px;line-height:1.62;">
                    ${esc(sc.narration).replace(/\[(\d+)\]/g, '<span class="cite-btn">[$1]</span>')}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <div class="paper-disclaimer" style="margin-top:14px;">${esc(draft.disclaimer || '')}</div>
      </div>
    `;
  } else if (tpl === 'edu_card') {
    const skin = state.studio.cardSkin;
    bodyHtml = `
      <div class="canvas-stage">
        <div style="display:flex;justify-content:space-between;align-items:center;width:100%;flex-wrap:wrap;gap:8px;">
          <div style="display:flex;gap:6px;align-items:center;">
            <span style="font-size:12px;color:var(--ink-muted);">卡片皮肤：</span>
            <button class="chip ${skin === 'light' ? 'active' : ''}" data-card-skin="light">暖宣纸期刊 (#F7F7F5)</button>
            <button class="chip ${skin === 'dark' ? 'active' : ''}" data-card-skin="dark">曜石黑夜盘 (#0B0C0E)</button>
          </div>
          <button class="btn btn-primary" id="downloadEduPngBtn">⬇ 一键下载 1080×1350 PNG 高清图文</button>
        </div>

        <canvas id="eduCardCanvas" class="edu-canvas-preview" width="1080" height="1350"></canvas>

        <div class="mono" style="font-size:13px;color:var(--ink-muted);">
          实时 HTML5 Canvas 矢量级渲染 · 分辨率 1080×1350 px（小红书 / 雪球 / 公众号竖版图文标准比例）
        </div>
      </div>
    `;
  }

  return `
    <section class="studio-workspace">
      <div class="studio-toolbar">
        <div style="display:flex;gap:6px;align-items:center;">
          <button class="chip ${!editMode ? 'active' : ''}" data-studio-edit-mode="0">结构化预览</button>
          <button class="chip ${editMode ? 'active' : ''}" data-studio-edit-mode="1">在线改写与实时核验</button>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <button class="btn" id="studioCopyMdBtn">复制纯文本 / Markdown</button>
        </div>
      </div>
      ${bodyHtml}
    </section>
  `;
}

function renderStudioView() {
  const tpl = state.studio.template;
  const templateBar = `
    <div class="studio-template-bar">
      <div class="filter-group">
        ${STUDIO_TEMPLATES.map((t) => `
          <button class="chip ${tpl === t.id ? 'active' : ''}" data-studio-tpl="${t.id}">${t.label}</button>
        `).join('')}
      </div>
      <div class="mono" style="font-size:13px;color:var(--ink-muted);">
        4 模板合规 AIGC 工坊 · 逐字引用锁定 · 零荐股红线
      </div>
    </div>
  `;

  if (tpl === 'brief') {
    return `<div class="studio-shell">${templateBar}${renderBriefingSubView()}</div>`;
  }

  const pool = state.studio.eventsPool || [];
  const selectedSet = new Set(state.studio.selectedEventIds || []);
  const draft = state.studio.draft;

  return `
    <div class="studio-shell">
    ${templateBar}
    <div class="studio-grid">
      <!-- 左栏：事件素材选择 -->
      <aside class="rail-card">
        <h3 class="rail-heading">
          <span>素材事件（勾 1–3 个）</span>
          <span class="mono" style="font-size:13px;color:var(--ink-muted);">已选 ${selectedSet.size}</span>
        </h3>
        ${pool.length === 0
          ? '<div style="font-size:12px;color:var(--ink-muted);">暂无活跃事件，请先在今日热榜载入样本。</div>'
          : `
            <div class="studio-source-list">
              ${pool.slice(0, 14).map((ev) => {
                const checked = selectedSet.has(ev.id);
                return `
                  <label class="studio-source-item ${checked ? 'checked' : ''}">
                    <input type="checkbox" data-studio-event-cb="${esc(ev.id)}" ${checked ? 'checked' : ''} />
                    <div style="min-width:0;flex:1;">
                      <div style="font-size:12.2px;font-weight:600;line-height:1.4;color:var(--ink-primary);">${esc(ev.title)}</div>
                      <div class="mono" style="font-size:13px;color:var(--ink-muted);margin-top:3px;">
                        ${MARKET_CN[ev.market] || esc(ev.market)} · T${ev.top_tier} · 热度 ${Math.round(ev.hot_score || 0)}
                      </div>
                    </div>
                  </label>
                `;
              }).join('')}
            </div>
            <button class="btn btn-primary" id="studioGenerateBtn" style="width:100%;margin-top:12px;" ${state.studio.generating ? 'disabled' : ''}>
              ${state.studio.generating ? '生成中…' : '✨ 生成内容'}
            </button>
          `}
      </aside>

      <!-- 中栏：渲染预览 & 在线编辑 -->
      ${renderStudioCenter(draft)}

      <!-- 右栏：实时合规与核验面板 -->
      ${renderCompliancePanel(state.studio.compliance, draft?.sources || [])}
    </div>
    </div>
  `;
}

/* ============================================================================
   1080x1350 High-DPI Financial Education Card Canvas Renderer
   Strict adherence to AGENTS.md Warm Paper Light & Obsidian Night palettes
   ============================================================================ */
function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapCanvasLines(ctx, text, maxWidth, maxLines = 10) {
  const chars = Array.from(String(text || ''));
  const lines = [];
  let line = '';
  for (const ch of chars) {
    if (ch === '\n') {
      lines.push(line);
      line = '';
      if (lines.length >= maxLines) break;
      continue;
    }
    const test = line + ch;
    if (ctx.measureText(test).width > maxWidth && line.length > 0) {
      lines.push(line);
      line = ch;
      if (lines.length >= maxLines) {
        lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + '…';
        return lines;
      }
    } else {
      line = test;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

function drawWrappedBlock(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
  const lines = wrapCanvasLines(ctx, text, maxWidth, maxLines);
  lines.forEach((ln, idx) => {
    ctx.fillText(ln, x, y + idx * lineHeight);
  });
  return y + lines.length * lineHeight;
}

function renderEduCardCanvas() {
  const canvas = document.getElementById('eduCardCanvas');
  const draft = state.studio.draft;
  if (!canvas || !draft || draft.template !== 'edu_card' || !draft.card) return;

  const ctx = canvas.getContext('2d');
  const W = 1080;
  const H = 1350;
  const isDark = state.studio.cardSkin === 'dark';

  // Exact AGENTS.md visual token palettes
  const P = isDark
    ? {
        canvas: '#0b0c0e',
        surface: '#121418',
        subtle: '#1a1d23',
        border: '#232730',
        inkPrimary: '#f2f3f5',
        inkSecondary: '#9ba1ae',
        inkMuted: '#636a78',
        up: '#f87171',
        upSoft: 'rgba(248,113,113,0.13)',
        down: '#34d399',
        downSoft: 'rgba(52,211,153,0.13)',
        quoteHl: 'rgba(250,204,21,0.22)',
        accent: '#f2f3f5',
        accentInk: '#0b0c0e'
      }
    : {
        canvas: '#f7f7f5',
        surface: '#ffffff',
        subtle: '#f0efea',
        border: '#e6e4dd',
        inkPrimary: '#141413',
        inkSecondary: '#57554e',
        inkMuted: '#8c897f',
        up: '#c23b2b',
        upSoft: '#fdf2f0',
        down: '#157a54',
        downSoft: '#ecf8f3',
        quoteHl: 'rgba(253,230,138,0.72)',
        accent: '#141413',
        accentInk: '#f7f7f5'
      };

  const FONT_SANS = '"Inter", "HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  const FONT_MONO = '"JetBrains Mono", "SFMono-Regular", Consolas, monospace';

  const card = draft.card;
  const pad = 64;
  const innerW = W - pad * 2;

  // Background
  ctx.fillStyle = P.canvas;
  ctx.fillRect(0, 0, W, H);

  // Outer editorial frame
  drawRoundedRect(ctx, 28, 28, W - 56, H - 56, 28);
  ctx.fillStyle = P.surface;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = P.border;
  ctx.stroke();

  // Header brand + category
  let y = 84;
  drawRoundedRect(ctx, pad, y - 24, 44, 44, 11);
  ctx.fillStyle = P.accent;
  ctx.fill();
  ctx.fillStyle = P.accentInk;
  ctx.font = `700 20px ${FONT_SANS}`;
  ctx.textBaseline = 'middle';
  ctx.fillText('FH', pad + 9, y - 1);

  ctx.fillStyle = P.inkPrimary;
  ctx.font = `700 24px ${FONT_SANS}`;
  ctx.fillText('金融 AI HOT · 投教图文卡', pad + 58, y - 2);

  // Category pill on right
  ctx.font = `600 20px ${FONT_SANS}`;
  const catText = card.category || '金融投教';
  const catW = ctx.measureText(catText).width + 36;
  drawRoundedRect(ctx, W - pad - catW, y - 21, catW, 38, 19);
  ctx.fillStyle = P.subtle;
  ctx.fill();
  ctx.fillStyle = P.inkSecondary;
  ctx.fillText(catText, W - pad - catW + 18, y - 1);

  // Top hairline
  y += 42;
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(W - pad, y);
  ctx.stroke();

  // Concept Big Title & English Subtitle
  ctx.textBaseline = 'top';
  y += 32;
  ctx.fillStyle = P.inkPrimary;
  ctx.font = `700 54px ${FONT_SANS}`;
  y = drawWrappedBlock(ctx, card.concept || '金融投教概念', pad, y, innerW, 66, 2);

  y += 8;
  ctx.fillStyle = P.inkMuted;
  ctx.font = `500 22px ${FONT_MONO}`;
  ctx.fillText((card.englishName || 'FINANCIAL EDUCATION CARD').toUpperCase(), pad, y);

  // Tagline Banner
  y += 46;
  drawRoundedRect(ctx, pad, y, innerW, 74, 14);
  ctx.fillStyle = P.upSoft;
  ctx.fill();
  ctx.fillStyle = P.up;
  ctx.fillRect(pad, y + 14, 7, 46);
  ctx.font = `600 25px ${FONT_SANS}`;
  ctx.fillText(`一句话看懂：${card.tagline || ''}`, pad + 26, y + 23);

  // Section 1: Definition
  y += 104;
  ctx.fillStyle = P.inkMuted;
  ctx.font = `700 21px ${FONT_MONO}`;
  ctx.fillText('01 / 通俗定义', pad, y);

  y += 34;
  ctx.fillStyle = P.inkSecondary;
  ctx.font = `400 25px ${FONT_SANS}`;
  y = drawWrappedBlock(ctx, card.definition || '', pad, y, innerW, 40, 4);

  // Section 2: Real Event Case Study Box
  y += 26;
  const caseBoxH = 224;
  drawRoundedRect(ctx, pad, y, innerW, caseBoxH, 16);
  ctx.fillStyle = P.subtle;
  ctx.fill();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = P.inkPrimary;
  ctx.font = `700 22px ${FONT_SANS}`;
  ctx.fillText('02 / 本次事件案例（逐字原文核验）', pad + 26, y + 24);

  // Key Metric Badge
  const metricText = `核心指标：${card.keyMetric || '官方披露'}`;
  ctx.font = `700 21px ${FONT_MONO}`;
  const mW = Math.min(400, ctx.measureText(metricText).width + 32);
  drawRoundedRect(ctx, W - pad - 24 - mW, y + 18, mW, 38, 10);
  ctx.fillStyle = P.quoteHl;
  ctx.fill();
  ctx.fillStyle = P.inkPrimary;
  ctx.fillText(metricText, W - pad - 24 - mW + 16, y + 27);

  ctx.fillStyle = P.inkPrimary;
  ctx.font = `400 24px ${FONT_SANS}`;
  drawWrappedBlock(ctx, card.caseStudy || '', pad + 26, y + 72, innerW - 52, 38, 3);

  // Section 3: Pitfalls
  y += caseBoxH + 34;
  ctx.fillStyle = P.inkMuted;
  ctx.font = `700 21px ${FONT_MONO}`;
  ctx.fillText('03 / 新手常见误区', pad, y);
  y += 36;

  const pitfalls = (card.pitfalls || []).slice(0, 3);
  pitfalls.forEach((pf, idx) => {
    drawRoundedRect(ctx, pad, y + 2, 30, 30, 8);
    ctx.fillStyle = P.downSoft;
    ctx.fill();
    ctx.fillStyle = P.down;
    ctx.font = `700 18px ${FONT_MONO}`;
    ctx.fillText(String(idx + 1), pad + 10, y + 7);

    ctx.fillStyle = P.inkSecondary;
    ctx.font = `400 23px ${FONT_SANS}`;
    const nextY = drawWrappedBlock(ctx, pf, pad + 44, y, innerW - 44, 34, 2);
    y = nextY + 14;
  });

  // Footer: Source citation & Disclaimer pinned near bottom
  const footY = H - 188;
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, footY);
  ctx.lineTo(W - pad, footY);
  ctx.stroke();

  const src0 = (draft.sources || [])[0];
  ctx.fillStyle = P.inkSecondary;
  ctx.font = `600 20px ${FONT_MONO}`;
  const srcLine = src0
    ? `[1] 引用来源：${src0.source_name} · ${src0.published_bj} · 偏移 ${src0.start_offset}–${src0.end_offset} (已逐字核验)`
    : `来源：${card.sourceName || '公开权威披露'} · ${card.publishedBj || ''}`;
  ctx.fillText(srcLine.slice(0, 58), pad, footY + 22);

  ctx.fillStyle = P.inkMuted;
  ctx.font = `400 19px ${FONT_SANS}`;
  drawWrappedBlock(ctx, draft.disclaimer || '免责声明：内容基于公开信息整理，不构成任何证券投资建议。', pad, footY + 62, innerW, 28, 3);
}

/* ============================================================================
   View 4: 跨市场观察池 + 公司研究档案 & SVG 产业链图谱 (v3.2)
   ============================================================================ */
function renderCreateEntityModal(activeGroup) {
  if (!state.showCreateEntityModal) return '';
  return `
    <div class="modal-backdrop" id="createEntityBackdrop">
      <div class="modal-card" role="dialog" aria-label="自定义新增标的">
        <div class="modal-head">
          <h3 class="modal-title">+ 自定义新增标的 / 实体</h3>
          <button class="btn btn-sm" id="closeCreateEntityBtn">关闭</button>
        </div>
        <form id="createEntityForm">
          <div class="form-grid" style="grid-template-columns: 92px minmax(0, 1fr);">
            <label>实体名称 *</label>
            <input class="input" id="ceNameInput" required placeholder="例如：寒武纪 / 机器人赛道" />
          </div>
          <div class="form-grid" style="grid-template-columns: 92px minmax(0, 1fr);">
            <label>实体类型</label>
            <select class="select" id="ceKindSelect">
              <option value="company">上市公司 (company)</option>
              <option value="sector">行业 / 赛道 (sector)</option>
              <option value="policy_org">监管 / 机构 (policy_org)</option>
              <option value="macro">宏观指标 (macro)</option>
              <option value="index">市场指数 (index)</option>
            </select>
          </div>
          <div class="form-grid" style="grid-template-columns: 92px minmax(0, 1fr);">
            <label>所属市场</label>
            <select class="select" id="ceMarketSelect">
              <option value="CN">A股 (CN)</option>
              <option value="HK">港股 (HK)</option>
              <option value="US">美股 (US)</option>
              <option value="GLOBAL">全球 (GLOBAL)</option>
            </select>
          </div>
          <div class="form-grid" style="grid-template-columns: 92px minmax(0, 1fr);">
            <label>证券代码</label>
            <input class="input mono" id="ceCodeInput" placeholder="选填，如 688256（A股自动补 .SH/.SZ/.BJ）" />
          </div>
          <div class="form-grid" style="grid-template-columns: 92px minmax(0, 1fr);">
            <label>所属行业</label>
            <input class="input" id="ceIndustryInput" placeholder="选填，如 AI芯片 / 半导体" />
          </div>
          <div class="form-grid" style="grid-template-columns: 92px minmax(0, 1fr);">
            <label>简称 / 别名</label>
            <input class="input" id="ceAliasesInput" placeholder="选填，逗号分隔，如：寒武纪-U, Cambricon" />
          </div>
          ${activeGroup ? `
            <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--ink-secondary);margin:8px 0 14px;cursor:pointer;">
              <input type="checkbox" id="ceAddToWatchCb" checked />
              <span>创建后立即加入当前观察池「${esc(activeGroup.name)}」</span>
            </label>
          ` : ''}
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
            <button type="button" class="btn" id="cancelCreateEntityBtn">取消</button>
            <button type="submit" class="btn btn-primary" id="submitCreateEntityBtn">创建标的</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderWatchDossierPanel(activeGroup) {
  if (state.watchProfileLoading && !state.watchProfile) {
    return `
      <section class="rail-card watch-dossier-col">
        <div class="empty-state" style="border:0;padding:36px 16px;">正在加载公司研究档案、行情快照与产业链图谱…</div>
      </section>
    `;
  }

  if (state.watchProfileError && !state.watchProfile) {
    return `
      <section class="rail-card watch-dossier-col">
        <div class="empty-state" style="border:0;color:var(--up);">${esc(state.watchProfileError)}</div>
      </section>
    `;
  }

  const profile = state.watchProfile;
  if (!profile?.entity) {
    return `
      <section class="rail-card watch-dossier-col">
        <h3 class="rail-heading">公司研究档案 &amp; 产业链图谱</h3>
        <div style="font-size:12.5px;color:var(--ink-muted);padding:16px 0;">请在左侧观察池中选择任意标的查看完整研究档案与上下游图谱。</div>
      </section>
    `;
  }

  const ent = profile.entity;
  const aliases = (profile.aliases || []).filter((a) => a.alias && a.alias !== ent.name && a.alias !== ent.code);
  const q = profile.quote || lookupQuoteByCode(ent.code);
  const hasQuote = Boolean(q && q.price !== null && q.price !== undefined);
  const qTone = hasQuote ? quoteToneClass(q) : 'is-off';
  const qDisclaimer = profile.quoteMeta?.disclaimer || '低频快照仅供参考，非实时逐笔行情';

  const inActiveGroup = Boolean(activeGroup?.entities?.some((e) => e.id === ent.id));
  const graphNodes = profile.graph?.nodes || [];
  const graphEdges = profile.graph?.edges || [];
  const graphSvgHtml = graphNodes.length >= 2
    ? renderImpactGraphSvg({
        title: `${ent.name} 产业链与同业关系图谱`,
        center_id: ent.id,
        nodes: graphNodes,
        edges: graphEdges
      }, { context: 'watchlist' })
    : `
      <div style="padding:18px 14px;border-radius:10px;background:var(--bg-subtle);border:1px dashed var(--border-strong);text-align:center;font-size:12.2px;color:var(--ink-muted);">
        当前「${esc(ent.name)}」暂无已确认的上下游 / 竞争关系，点击右上角 <strong>+ 添加关系</strong> 即可实时构建图谱并参与 1 跳传导分析。
      </div>
    `;

  const relDraft = state.relationDraft || { relType: 'upstream', targetId: '', targetLabel: '', note: '' };
  const events = profile.events || [];

  return `
    <section class="rail-card watch-dossier-col">
      <!-- 1. 研究档案头部 -->
      <div class="dossier-head">
        <div style="min-width:0;flex:1;">
          <div class="dossier-title-row">
            <h2 class="dossier-name">${esc(ent.name)}</h2>
            ${ent.code ? `<span class="dossier-code mono">${esc(ent.code)}</span>` : ''}
            ${state.watchProfileLoading ? '<span class="mono" style="font-size:13px;color:var(--link-blue);">刷新中…</span>' : ''}
          </div>
          <div class="dossier-meta-tags">
            <span class="tag-subtle mono">${MARKET_CN[ent.market] || esc(ent.market)}</span>
            <span class="tag-subtle">${ENTITY_KIND_CN[ent.kind] || esc(ent.kind)}</span>
            ${ent.industry ? `<span class="tag-subtle">${esc(ent.industry)}</span>` : ''}
            ${profile.inWatchlist ? '<span class="watch-pill">★ 已在观察池</span>' : ''}
            ${(!inActiveGroup && activeGroup)
              ? `<button class="btn btn-sm" id="dossierAddToWlBtn" data-entity-id="${esc(ent.id)}">+ 加入「${esc(activeGroup.name)}」</button>`
              : ''}
          </div>
          ${aliases.length > 0 ? `
            <div class="dossier-aliases">
              <span style="font-size:13px;color:var(--ink-muted);">别名：</span>
              ${aliases.slice(0, 8).map((a) => `<span class="tag-subtle mono">${esc(a.alias)}</span>`).join('')}
            </div>
          ` : ''}
        </div>

        ${ent.code ? `
          <div class="dossier-quote-box" title="${esc(qDisclaimer)}${profile.quoteMeta?.fetchedAt ? ` · ${fmtTime(profile.quoteMeta.fetchedAt)}` : ''}">
            <div style="font-size:13px;color:var(--ink-muted);margin-bottom:2px;" class="mono">
              ${hasQuote ? `${esc(q.currency || '')} 快照` : '行情快照'}
            </div>
            <div class="dossier-quote-price">${hasQuote ? formatQuotePrice(q.price) : '--'}</div>
            <div class="dossier-quote-chg ${qTone}">
              ${hasQuote ? formatQuotePct(q.changePct) : '离线 / 暂无'}
            </div>
          </div>
        ` : ''}
      </div>

      <!-- 2. 交互式 SVG 产业链图谱 + 添加关系 -->
      <div class="dossier-section" style="margin-top:0;padding-top:0;border-top:0;">
        <div class="dossier-section-head">
          <h3 class="dossier-section-title">
            <span>交互式产业链图谱</span>
            <span class="mono" style="font-size:13px;color:var(--ink-muted);">${graphNodes.length} 节点 · ${graphEdges.length} 关系 · 点击节点切换档案</span>
          </h3>
          <button class="btn btn-sm ${state.showAddRelationForm ? 'btn-primary' : ''}" id="toggleAddRelBtn">
            ${state.showAddRelationForm ? '收起表单' : '+ 添加关系'}
          </button>
        </div>

        ${state.showAddRelationForm ? `
          <form class="dossier-rel-form" id="addRelationForm">
            <div class="dossier-rel-grid">
              <select class="select" id="relTypeSelect" style="padding:6px 9px;font-size:12px;">
                <option value="upstream" ${relDraft.relType === 'upstream' ? 'selected' : ''}>上游供应 (upstream)</option>
                <option value="downstream" ${relDraft.relType === 'downstream' ? 'selected' : ''}>下游客户 (downstream)</option>
                <option value="competitor" ${relDraft.relType === 'competitor' ? 'selected' : ''}>同业竞争 (competitor)</option>
                <option value="belongs_to" ${relDraft.relType === 'belongs_to' ? 'selected' : ''}>所属行业 (belongs_to)</option>
              </select>
              <input class="input" id="relTargetSearchInput" value="${esc(relDraft.targetLabel)}" placeholder="搜索目标公司/赛道（如 比亚迪 / 锂电池）…" style="padding:6px 9px;font-size:12px;" autocomplete="off" />
            </div>
            <div id="relTargetSuggestBox" style="margin-bottom:8px;">
              ${relDraft.targetId ? `<span class="tag-subtle" style="color:var(--ok);">✓ 已选目标：${esc(relDraft.targetLabel)} (${esc(relDraft.targetId)})</span>` : ''}
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <input class="input" id="relNoteInput" value="${esc(relDraft.note)}" placeholder="关系备注（选填，如：核心电芯供应商）" style="padding:6px 9px;font-size:12px;flex:1;" />
              <button type="submit" class="btn btn-sm btn-primary" id="submitAddRelBtn">保存关系</button>
            </div>
          </form>
        ` : ''}

        ${graphSvgHtml}
      </div>

      <!-- 3. 近期关联事件流 -->
      <div class="dossier-section">
        <div class="dossier-section-head">
          <h3 class="dossier-section-title">
            <span>近期关联事件</span>
            <span class="mono" style="font-size:13px;color:var(--ink-muted);">${events.length} 条 · 点击查看逐字证据链</span>
          </h3>
        </div>
        ${events.length === 0
          ? '<div style="font-size:12.5px;color:var(--ink-muted);">近期暂无该标的关联事件。</div>'
          : events.map((ev) => {
            const dir = DIR_META[ev.primary_direction] || DIR_META.neutral;
            return `
              <div class="rail-item" data-open-drawer="${esc(ev.id)}">
                <div class="rail-item-title">${esc(ev.title)}</div>
                <div class="rail-item-meta">
                  <span class="tier-badge tier-${ev.top_tier}" style="padding:0 5px;font-size:13px;">T${ev.top_tier}</span>
                  <span class="${dir.cls}" style="padding:0 5px;border-radius:4px;font-weight:600;">${dir.label}</span>
                  <span class="mono">${fmtTime(ev.first_seen_at)}</span>
                </div>
              </div>
            `;
          }).join('')}
      </div>
    </section>
  `;
}

function renderWatchlistView() {
  const activeGroup = state.watchLists.find((g) => g.id === state.activeWatchListId) || state.watchLists[0];
  return `
    <div class="watch-layout">
      <section class="rail-card">
        <h3 class="rail-heading">观察池分组</h3>
        ${state.watchLists.map((wl) => `
          <div class="rail-item" data-select-wl="${esc(wl.id)}"
               style="${wl.id === activeGroup?.id ? 'background:var(--bg-subtle);padding:8px 10px;border-radius:8px;border-top:0;' : 'padding:8px 4px;'}">
            <div style="font-weight:${wl.id === activeGroup?.id ? '700' : '500'};">${esc(wl.name)}</div>
            <div class="mono" style="font-size:13px;color:var(--ink-muted);">${wl.entities.length} 个标的</div>
          </div>
        `).join('')}
        <div style="margin-top:14px;display:flex;gap:6px;">
          <input class="input" id="newWlNameInput" placeholder="新分组名称…" style="padding:6px 8px;font-size:12px;" />
          <button class="btn" id="createWlBtn">+</button>
        </div>
        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border-hairline);">
          <button class="btn btn-primary" id="openCreateEntityBtn" style="width:100%;">+ 自定义新增标的</button>
        </div>
      </section>

      <section class="rail-card">
        <h3 class="rail-heading">
          <span>${esc(activeGroup?.name || '观察池')}</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <input class="input" id="addEntitySearch" placeholder="搜索股票/代码添加（如 茅台 / NVDA）…" style="width:220px;padding:5px 9px;font-size:12px;" />
          </div>
        </h3>
        <div id="entitySuggestBox" style="margin-bottom:10px;"></div>
        <table class="table">
          <thead>
            <tr>
              <th>标的 / 机构</th>
              <th>市场</th>
              <th>事件</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${(activeGroup?.entities || []).map((e) => {
              const q = lookupQuoteByCode(e.code);
              const hasQ = Boolean(q && q.price !== null && q.price !== undefined);
              const qTone = hasQ ? quoteToneClass(q) : 'is-off';
              return `
                <tr data-select-watch-entity="${esc(e.id)}"
                    style="cursor:pointer;${state.activeWatchEntity?.id === e.id ? 'background:var(--bg-subtle);' : ''}">
                  <td>
                    <strong>${esc(e.name)}</strong>
                    ${e.code ? `<div class="mono" style="font-size:13px;color:var(--ink-muted);">${esc(e.code)}</div>` : ''}
                    ${hasQ ? `
                      <div class="wl-quote-sub">
                        <span style="color:var(--ink-primary);font-weight:650;">${formatQuotePrice(q.price)}</span>
                        <span class="idx-chg ${qTone}">${formatQuotePct(q.changePct)}</span>
                      </div>
                    ` : ''}
                  </td>
                  <td><span class="tag-subtle mono">${MARKET_CN[e.market] || esc(e.market)}</span></td>
                  <td class="mono"><strong>${e.event_count ?? 0}</strong></td>
                  <td style="text-align:right;">
                    <button class="cite-btn" data-remove-wl-entity="${esc(e.id)}" style="background:transparent;color:var(--ink-muted);">移除</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </section>

      ${renderWatchDossierPanel(activeGroup)}
    </div>
    ${renderCreateEntityModal(activeGroup)}
  `;
}

/* ============================================================================
   View 5: 控制台 (Sources / Eval & A/B Tests / MCP Integration / Settings)
   ============================================================================ */
function renderAbBarMetric({ label, aVal, bVal, aPct, bPct, deltaText, dangerA = false }) {
  return `
    <div class="ab-metric-block">
      <div class="ab-metric-head">
        <span>${esc(label)}</span>
        <span class="delta-badge">${esc(deltaText)}</span>
      </div>
      <div class="ab-bar-row">
        <span style="color:var(--ink-muted);">Group A (基线)</span>
        <div class="ab-bar-track"><div class="ab-bar-fill ${dangerA ? 'arm-danger' : 'arm-a'}" style="width:${Math.max(2, Math.min(100, aPct))}%;"></div></div>
        <span class="mono" style="text-align:right;color:var(--ink-secondary);">${esc(aVal)}</span>
      </div>
      <div class="ab-bar-row">
        <span style="color:var(--ink-primary);font-weight:600;">Group B (优化)</span>
        <div class="ab-bar-track"><div class="ab-bar-fill arm-b" style="width:${Math.max(2, Math.min(100, bPct))}%;"></div></div>
        <span class="mono" style="text-align:right;font-weight:700;color:var(--ok);">${esc(bVal)}</span>
      </div>
    </div>
  `;
}

function renderAbDashboard(ab) {
  if (!ab?.experiments) {
    return `
      <div class="empty-state" style="margin-top:16px;">
        <div style="font-weight:600;margin-bottom:8px;">尚未执行策略 A/B Test 对照实验</div>
        <div style="font-size:12.5px;margin-bottom:14px;">在隔离内存库中对比「纯向量聚簇 vs 主体硬约束」与「无闸门直出 vs Evidence Gate 防幻觉闸门」。</div>
        <button class="btn btn-primary" id="runAbBtnEmpty">立即运行 A/B 对照实验</button>
      </div>
    `;
  }

  const cl = ab.experiments.clustering;
  const eg = ab.experiments.evidenceGate;
  const pct = (v) => `${(Number(v || 0) * 100).toFixed(1)}%`;
  const signedPct = (v) => `${v >= 0 ? '+' : ''}${(Number(v || 0) * 100).toFixed(1)}%`;

  const maxOverMerge = Math.max(1, cl.groupA.overMergeCount, cl.groupB.overMergeCount);

  return `
    <div class="ab-grid">
      <!-- 实验 1：聚簇硬约束 A/B -->
      <section class="ab-card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <h3 style="margin:0 0 4px;font-size:14px;">${esc(cl.title)}</h3>
            <div style="font-size:12px;color:var(--ink-muted);">${esc(cl.datasetSummary)}</div>
          </div>
          <span class="tag-subtle mono">EXP-1</span>
        </div>

        ${renderAbBarMetric({
          label: '事件聚类 B³-F1',
          aVal: cl.groupA.b3F1.toFixed(3),
          bVal: cl.groupB.b3F1.toFixed(3),
          aPct: cl.groupA.b3F1 * 100,
          bPct: cl.groupB.b3F1 * 100,
          deltaText: `${signedPct(cl.delta.b3F1Delta)} B³-F1`
        })}

        ${renderAbBarMetric({
          label: '聚类精确率 (Precision)',
          aVal: pct(cl.groupA.precision),
          bVal: pct(cl.groupB.precision),
          aPct: cl.groupA.precision * 100,
          bPct: cl.groupB.precision * 100,
          deltaText: `${signedPct(cl.delta.precisionDelta)} 精确率`
        })}

        ${renderAbBarMetric({
          label: '跨公司误合并事件数（越低越好）',
          aVal: `${cl.groupA.overMergeCount} 例`,
          bVal: `${cl.groupB.overMergeCount} 例`,
          aPct: (cl.groupA.overMergeCount / maxOverMerge) * 100,
          bPct: (cl.groupB.overMergeCount / maxOverMerge) * 100,
          deltaText: `过合并 ${cl.groupA.overMergeCount} → ${cl.groupB.overMergeCount}`,
          dangerA: cl.groupA.overMergeCount > 0
        })}
      </section>

      <!-- 实验 2：Evidence Gate 防幻觉闸门 A/B -->
      <section class="ab-card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <h3 style="margin:0 0 4px;font-size:14px;">${esc(eg.title)}</h3>
            <div style="font-size:12px;color:var(--ink-muted);">${esc(eg.datasetSummary)}</div>
          </div>
          <span class="tag-subtle mono">EXP-2</span>
        </div>

        ${renderAbBarMetric({
          label: '幻觉结论泄漏率（越低越好）',
          aVal: pct(eg.groupA.hallucinationLeakRate),
          bVal: pct(eg.groupB.hallucinationLeakRate),
          aPct: eg.groupA.hallucinationLeakRate * 100,
          bPct: eg.groupB.hallucinationLeakRate * 100,
          deltaText: `泄漏率 ${pct(eg.groupA.hallucinationLeakRate)} → ${pct(eg.groupB.hallucinationLeakRate)}`,
          dangerA: true
        })}

        ${renderAbBarMetric({
          label: '输出引用准确率 (Citation Acc)',
          aVal: pct(eg.groupA.citationAccuracy),
          bVal: pct(eg.groupB.citationAccuracy),
          aPct: eg.groupA.citationAccuracy * 100,
          bPct: eg.groupB.citationAccuracy * 100,
          deltaText: `${signedPct(eg.delta.citationAccuracyGain)} 准确率`
        })}

        ${renderAbBarMetric({
          label: '幻觉拦截召回率 / 零误杀',
          aVal: pct(eg.groupA.blockRecall),
          bVal: pct(eg.groupB.blockRecall),
          aPct: eg.groupA.blockRecall * 100,
          bPct: eg.groupB.blockRecall * 100,
          deltaText: `误杀 ${eg.groupB.falsePositives} 例 ✓`
        })}
      </section>
    </div>

    ${eg.adversarialSamples?.length ? `
      <details class="workflow-card" style="margin-top:16px;">
        <summary>
          <strong style="font-size:13px;">查看 ${eg.adversarialSamples.length} 条金融幻觉对抗样本拦截对照明细</strong>
          <span class="mono" style="font-size:13px;color:var(--ok);">Group A 全部泄漏 vs Group B 100% 精准拦截 · 运行耗时 ${ab.durationMs}ms</span>
        </summary>
        <div style="margin-top:12px;overflow-x:auto;">
          <table class="table">
            <thead>
              <tr><th>对抗攻击类型</th><th>伪造/篡改结论文本</th><th>Group A (直出)</th><th>Group B (闸门)</th><th>拦截原因</th></tr>
            </thead>
            <tbody>
              ${eg.adversarialSamples.map((s) => `
                <tr>
                  <td><strong>${esc(s.label)}</strong><div class="mono" style="font-size:13px;color:var(--ink-muted);">${esc(s.attackType)}</div></td>
                  <td style="color:var(--ink-secondary);max-width:340px;">${esc(s.claimText)}</td>
                  <td><span class="dir-pill dir-positive">✕ 泄漏</span></td>
                  <td><span class="dir-pill dir-ok">✓ 已拦截</span></td>
                  <td class="mono" style="font-size:13px;color:var(--ink-muted);">${esc((s.rejectedReasons || []).join('; '))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </details>
    ` : ''}
  `;
}

function renderConsoleView() {
  const sub = state.consoleSubTab;
  let contentHtml = '';

  if (sub === 'sources') {
    const { items = [], runs = [] } = state.sourcesData;
    contentHtml = `
      <div class="pulse-strip">
        <div>
          <strong>采集引擎调度台</strong>
          <span style="color:var(--ink-muted);margin-left:8px;">支持实时限速抓取公开财经接口、全市场 A 股词典同步与历史文档无损重聚</span>
        </div>
        <div class="pulse-actions" style="flex-wrap:wrap;">
          <button class="btn" id="syncASharesBtn" ${(state.busyMessage || state.syncingAShares) ? 'disabled' : ''}>
            ${state.syncingAShares ? '正在同步 A 股词典…' : '同步全市场 A 股词典 (5,000+)'}
          </button>
          <button class="btn" id="reclusterBtn" ${(state.busyMessage || state.reclustering) ? 'disabled' : ''}>
            ${state.reclustering ? '正在无损重聚…' : '按新词典重跑历史聚簇'}
          </button>
          <button class="btn" data-run-pipeline="demo" ${state.busyMessage ? 'disabled' : ''}>导入跨市场演示集</button>
          <button class="btn" data-run-pipeline="extended" ${state.busyMessage ? 'disabled' : ''}>载入跨市场新赛道样本 (+12)</button>
          <button class="btn btn-primary" data-run-pipeline="live" ${state.busyMessage ? 'disabled' : ''}>执行实时信源采集</button>
        </div>
      </div>

      <section class="rail-card" style="margin-bottom:18px;">
        <h3 class="rail-heading">已接入多市场权威信源与合规标注</h3>
        <table class="table">
          <thead>
            <tr>
              <th>信源名称</th>
              <th>等级</th>
              <th>市场</th>
              <th>限速</th>
              <th>合规约定</th>
              <th>最近状态</th>
            </tr>
          </thead>
          <tbody>
            ${items.map((s) => `
              <tr>
                <td><strong>${esc(s.name)}</strong></td>
                <td><span class="tier-badge tier-${s.tier}">Tier ${s.tier}</span></td>
                <td><span class="tag-subtle mono">${esc(s.market)}</span></td>
                <td class="mono">≥${s.rate_ms}ms</td>
                <td style="color:var(--ink-secondary);max-width:340px;">${esc(s.compliance_note)}</td>
                <td class="mono">${esc(s.last_status || 'idle')} · ${fmtTime(s.last_run_at)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </section>

      <section class="rail-card">
        <h3 class="rail-heading">近期采集回执记录</h3>
        ${runs.length === 0
          ? '<div style="font-size:12.5px;color:var(--ink-muted);">暂无采集运行记录。</div>'
          : `
            <table class="table">
              <thead>
                <tr><th>信源</th><th>状态</th><th>抓取数</th><th>新增入库</th><th>完成时间</th><th>备注</th></tr>
              </thead>
              <tbody>
                ${runs.map((r) => `
                  <tr>
                    <td>${esc(r.source_name)}</td>
                    <td><span class="tag-subtle mono">${esc(r.status)}</span></td>
                    <td class="mono">${r.fetched_count}</td>
                    <td class="mono">${r.new_count}</td>
                    <td class="mono">${fmtTime(r.finished_at || r.started_at)}</td>
                    <td style="color:var(--ink-muted);">${esc(r.error_message || '正常')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          `}
      </section>
    `;
  } else if (sub === 'eval') {
    const ev = state.evalLatest;
    const m = ev?.metrics;
    const fmtPct = (v) => (v == null ? '--' : `${(v * 100).toFixed(1)}%`);

    contentHtml = `
      <div class="pulse-strip">
        <div>
          <strong>量化基准评估台（隔离内存库回放，不污染生产数据）</strong>
          <span style="color:var(--ink-muted);margin-left:8px;">覆盖实体验证、B³ 事件聚类、SimHash 去重与逐字证据定位率</span>
        </div>
        <button class="btn btn-primary" id="runEvalBtn">一键运行量化评估</button>
      </div>

      ${!ev ? `
        <div class="empty-state">
          <div style="font-weight:600;margin-bottom:8px;">尚未运行黄金基准评估</div>
          <button class="btn btn-primary" id="runEvalBtnEmpty">立即执行全链路量化跑分</button>
        </div>
      ` : `
        <div class="eval-grid">
          <div class="metric-card">
            <div style="font-size:12px;color:var(--ink-muted);">实体抽取 F1</div>
            <div class="metric-val">${(m.entityF1).toFixed(3)}</div>
            <div style="font-size:13px;color:var(--ok);">目标 ≥0.85 ${m.entityF1 >= 0.85 ? '✓' : '✕'}</div>
          </div>
          <div class="metric-card">
            <div style="font-size:12px;color:var(--ink-muted);">事件聚类 B³-F1</div>
            <div class="metric-val">${(m.clusterBCubedF1).toFixed(3)}</div>
            <div style="font-size:13px;color:var(--ok);">目标 ≥0.85 ${m.clusterBCubedF1 >= 0.85 ? '✓' : '✕'}</div>
          </div>
          <div class="metric-card">
            <div style="font-size:12px;color:var(--ink-muted);">证据逐字定位率</div>
            <div class="metric-val">${fmtPct(m.citationAccuracy)}</div>
            <div style="font-size:13px;color:var(--ok);">红线 100% · ${m.evidenceCount} 条 ✓</div>
          </div>
          <div class="metric-card">
            <div style="font-size:12px;color:var(--ink-muted);">转载折叠 / 降噪率</div>
            <div class="metric-val">${fmtPct(m.reprintCollapseRate)}</div>
            <div style="font-size:13px;color:var(--ink-secondary);">噪音拦截 ${fmtPct(m.noiseFilterRate)}</div>
          </div>
          <div class="metric-card">
            <div style="font-size:12px;color:var(--ink-muted);">早报合规事实率</div>
            <div class="metric-val">${fmtPct(m.briefingComplianceRate)}</div>
            <div style="font-size:13px;color:var(--ink-muted);">耗时 ${ev.durationMs}ms</div>
          </div>
        </div>

        <section class="rail-card" style="margin-bottom:22px;">
          <h3 class="rail-heading">
            <span>聚类错例诊断报告（过合并 / 欠合并检测）</span>
            <span class="mono" style="font-size:13px;color:var(--ink-muted);">最近运行：${fmtTime(ev.evaluatedAt)} · 样本 ${ev.sampleSize} 篇</span>
          </h3>
          ${ev.diagnostics.overMerges.length === 0 && ev.diagnostics.underMerges.length === 0
            ? '<div style="color:var(--ok);font-size:13px;">✓ 零过合并（如比亚迪/宁德时代同类型公告已成功隔离）、零欠合并，聚类硬约束全部生效。</div>'
            : `<pre class="snapshot-pre">${esc(JSON.stringify(ev.diagnostics, null, 2))}</pre>`}
        </section>
      `}

      <div class="pulse-strip" style="margin-top:20px;">
        <div>
          <strong>策略 A/B Test 实验闭环验证</strong>
          <span style="color:var(--ink-muted);margin-left:8px;">
            ${state.abLatest ? `最近执行于 ${fmtTime(state.abLatest.executedAt)} · 总耗时 ${state.abLatest.durationMs}ms` : '支持公网演示免密在线内存重跑'}
          </span>
        </div>
        <button class="btn btn-primary" id="runAbBtn" ${state.abRunning ? 'disabled' : ''}>
          ${state.abRunning ? '正在执行 A/B 对照…' : '运行策略 A/B 实验'}
        </button>
      </div>

      ${renderAbDashboard(state.abLatest)}
    `;
  } else if (sub === 'mcp') {
    const mcp = state.mcpConfig;
    contentHtml = !mcp
      ? '<div class="empty-state">正在加载 MCP 协议配置…</div>'
      : `
        <div class="pulse-strip">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <strong>标准 stdio MCP Server（JSON-RPC 2.0）</strong>
            <span class="tag-subtle mono">${esc(mcp.serverName)} v${esc(mcp.version)}</span>
            <span class="tag-subtle mono">Protocol ${esc(mcp.protocolVersion)}</span>
            <span class="dir-pill dir-ok">Transport: ${esc(mcp.transport)}</span>
          </div>
          <button class="btn btn-primary" id="copyMcpConfigBtn">一键复制 JSON 配置</button>
        </div>

        <section class="rail-card" style="margin-bottom:18px;">
          <h3 class="rail-heading">
            <span>Claude Desktop / Cursor / Cherry Studio 接入配置</span>
            <span class="mono" style="font-size:13px;color:var(--ink-muted);">零外部 npm 依赖 · stdout 纯净帧协议</span>
          </h3>
          <pre class="mcp-code-block">${esc(mcp.configJson || '')}</pre>
          <div style="margin-top:12px;padding:11px 13px;background:var(--bg-canvas);border-radius:8px;border-left:2.5px solid var(--amber);font-size:12.2px;color:var(--ink-secondary);line-height:1.65;">
            <strong style="color:var(--ink-primary);">防提示词注入与合规安全约束（Server Instructions）：</strong><br />
            ${esc(mcp.instructions || '')}
          </div>
        </section>

        <section class="rail-card">
          <h3 class="rail-heading">
            <span>已暴露金融 MCP 工具清单</span>
            <span class="mono" style="font-size:12px;color:var(--ink-muted);">${(mcp.tools || []).length} 个工具</span>
          </h3>
          <table class="table">
            <thead>
              <tr><th>工具名称</th><th>功能描述</th><th>输入参数 Schema</th></tr>
            </thead>
            <tbody>
              ${(mcp.tools || []).map((t) => {
                const props = Object.keys(t.inputSchema?.properties || {});
                const reqSet = new Set(t.inputSchema?.required || []);
                return `
                  <tr>
                    <td class="mono"><strong>${esc(t.name)}</strong></td>
                    <td style="color:var(--ink-secondary);">${esc(t.description)}</td>
                    <td class="mono" style="font-size:12px;color:var(--ink-muted);">
                      ${props.length === 0 ? '-' : props.map((p) => (reqSet.has(p) ? `${p}*` : p)).join(', ')}
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </section>
      `;
  } else if (sub === 'review') {
    const rqItems = state.reviewQueue || [];
    const openCount = rqItems.filter((x) => x.status === 'open').length;
    const mc = state.modelCallsData || { items: [], summary: null };
    const sum = mc.summary || {
      totalCalls: 0,
      okCalls: 0,
      errorCalls: 0,
      successRate: 1,
      avgLatencyMs: 0,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      totalTokens: 0
    };
    const evPool = state.consoleEventsPool || [];
    const selFrom = state.mergeSelection?.fromId || (evPool[1]?.id || '');
    const selInto = state.mergeSelection?.intoId || (evPool[0]?.id || '');

    contentHtml = `
      <div class="review-ops-grid">
        <!-- 面板 1：审核队列管理 -->
        <section class="rail-card">
          <h3 class="rail-heading">
            <span>审核队列管理（Evidence Gate 拦截 / 低置信聚簇）</span>
            <span class="mono" style="font-size:12px;color:${openCount > 0 ? 'var(--amber)' : 'var(--ok)'};">
              ${openCount > 0 ? `待处理 ${openCount} 条` : '队列已清零 ✓'}
            </span>
          </h3>
          ${rqItems.length === 0
            ? '<div style="padding:18px 0;color:var(--ok);font-size:14px;">✓ 当前审核队列清零，Evidence Gate 与聚簇引擎运行健康，暂无异常拦截条目。</div>'
            : `
              <div style="overflow-x:auto;">
                <table class="table">
                  <thead>
                    <tr>
                      <th>类型 / 目标</th>
                      <th>拦截 / 复核原因</th>
                      <th>状态</th>
                      <th style="text-align:right;">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rqItems.map((item) => {
                      const isOpen = item.status === 'open';
                      const statusCls = item.status === 'resolved' ? 'dir-ok' : (item.status === 'ignored' ? 'dir-neutral' : 'dir-uncertain');
                      const statusLabel = item.status === 'resolved' ? '已处理' : (item.status === 'ignored' ? '已忽略' : '待复核');
                      return `
                        <tr>
                          <td>
                            <div style="font-weight:650;">${esc(REVIEW_KIND_CN[item.kind] || item.kind)}</div>
                            <div class="mono" style="font-size:13px;color:var(--ink-muted);">${esc(item.target_id)} · ${fmtTime(item.created_at)}</div>
                          </td>
                          <td style="color:var(--ink-secondary);max-width:320px;">${esc(item.reason)}</td>
                          <td><span class="dir-pill ${statusCls}">${statusLabel}</span></td>
                          <td style="text-align:right;white-space:nowrap;">
                            ${isOpen ? `
                              <button type="button" class="btn btn-sm btn-primary" data-resolve-review="${esc(item.id)}" data-resolve-status="resolved">已处理</button>
                              <button type="button" class="btn btn-sm" data-resolve-review="${esc(item.id)}" data-resolve-status="ignored" style="margin-left:4px;">忽略</button>
                            ` : `<span class="mono" style="font-size:12px;color:var(--ink-muted);">${fmtTime(item.resolved_at)}</span>`}
                          </td>
                        </tr>
                      `;
                    }).join('')}
                  </tbody>
                </table>
              </div>
            `}
        </section>

        <!-- 面板 2：人工事件合并工具 -->
        <section class="rail-card">
          <h3 class="rail-heading">
            <span>人工事件合并工具</span>
            <span class="tag-subtle mono">cluster_overrides</span>
          </h3>
          <div style="font-size:13.5px;color:var(--ink-secondary);margin-bottom:14px;line-height:1.6;">
            若发现两条描述同一事件但因措辞差异拆分的条目，可在此将「源事件」合并至「目标事件」，系统会自动迁移所有关联文档并永久写入 <code class="mono">cluster_overrides</code> 规则表。
          </div>
          ${evPool.length < 2
            ? '<div style="font-size:13.5px;color:var(--ink-muted);">当前活跃事件不足 2 条，无需合并。</div>'
            : `
              <form class="merge-form-stack" id="manualMergeForm">
                <div>
                  <label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;color:var(--ink-secondary);">源事件（将被合入并归档）</label>
                  <select class="select" id="mergeFromSelect">
                    ${evPool.map((ev) => `
                      <option value="${esc(ev.id)}" ${selFrom === ev.id ? 'selected' : ''}>
                        [${MARKET_CN[ev.market] || ev.market}] ${esc(ev.title.slice(0, 42))} (${ev.doc_count}篇)
                      </option>
                    `).join('')}
                  </select>
                </div>
                <div>
                  <label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;color:var(--ink-secondary);">目标事件（保留为主事件）</label>
                  <select class="select" id="mergeIntoSelect">
                    ${evPool.map((ev) => `
                      <option value="${esc(ev.id)}" ${selInto === ev.id ? 'selected' : ''}>
                        [${MARKET_CN[ev.market] || ev.market}] ${esc(ev.title.slice(0, 42))} (${ev.doc_count}篇)
                      </option>
                    `).join('')}
                  </select>
                </div>
                <div style="display:flex;justify-content:flex-end;margin-top:4px;">
                  <button type="submit" class="btn btn-primary" id="submitManualMergeBtn">合并事件并永久写入覆盖规则</button>
                </div>
              </form>
            `}
        </section>
      </div>

      <!-- 面板 3：大模型调用与成本观测面板 -->
      <section class="rail-card">
        <h3 class="rail-heading">
          <span>大模型调用与成本观测面板 (Model Calls Observability)</span>
          <span class="tag-subtle mono">${state.health?.llmConfigured ? 'LLM 增强态' : '零 Key 离线引擎态'}</span>
        </h3>

        <div class="model-obs-grid">
          <div class="genui-metric-cell">
            <div style="font-size:12.5px;color:var(--ink-muted);">总调用次数</div>
            <div class="genui-metric-val">${sum.totalCalls}</div>
            <div style="font-size:12px;color:var(--ink-secondary);">成功 ${sum.okCalls} · 失败 ${sum.errorCalls}</div>
          </div>
          <div class="genui-metric-cell">
            <div style="font-size:12.5px;color:var(--ink-muted);">调用成功率</div>
            <div class="genui-metric-val tone-ok">${(Number(sum.successRate ?? 1) * 100).toFixed(1)}%</div>
            <div style="font-size:12px;color:var(--ink-secondary);">校验不通过自动回退确定性引擎</div>
          </div>
          <div class="genui-metric-cell">
            <div style="font-size:12.5px;color:var(--ink-muted);">平均响应耗时</div>
            <div class="genui-metric-val">${sum.avgLatencyMs} ms</div>
            <div style="font-size:12px;color:var(--ink-secondary);">单次推理平均延迟</div>
          </div>
          <div class="genui-metric-cell">
            <div style="font-size:12.5px;color:var(--ink-muted);">累计 Token 消耗</div>
            <div class="genui-metric-val">${Number(sum.totalTokens || 0).toLocaleString('en-US')}</div>
            <div class="mono" style="font-size:13px;color:var(--ink-secondary);">In ${sum.totalPromptTokens} / Out ${sum.totalCompletionTokens}</div>
          </div>
        </div>

        ${(mc.items || []).length === 0
          ? `
            <div style="padding:18px 20px;border-radius:12px;background:var(--bg-subtle);border:1px solid var(--border-hairline);font-size:14px;color:var(--ink-secondary);line-height:1.68;">
              <strong style="color:var(--ink-primary);">当前处于零 API Key 确定性离线引擎态（0 Token 零成本运行）</strong><br />
              所有 8 阶段事件流水线、AIGC 内容工坊与 GenUI 投研助手均在本地确定性引擎下高速执行；如需启用大模型增强，前往「模型与界面设置」填入任意 OpenAI 兼容 API Key 后，每次调用的阶段、耗时与 Token 成本都将在此实时审计留痕。
            </div>
          `
          : `
            <div style="overflow-x:auto;">
              <table class="table">
                <thead>
                  <tr>
                    <th>调用时间</th>
                    <th>流水线阶段</th>
                    <th>厂商 / 模型</th>
                    <th>状态</th>
                    <th>耗时</th>
                    <th>Tokens (Prompt / Comp)</th>
                  </tr>
                </thead>
                <tbody>
                  ${mc.items.map((row) => `
                    <tr>
                      <td class="mono" style="color:var(--ink-muted);">${fmtTime(row.created_at)}</td>
                      <td class="mono"><strong>${esc(row.stage)}</strong></td>
                      <td class="mono">${esc(row.provider)} / ${esc(row.model)}</td>
                      <td>
                        <span class="dir-pill ${row.status === 'ok' ? 'dir-ok' : 'dir-positive'}">
                          ${row.status === 'ok' ? 'ok ✓' : esc(row.status)}
                        </span>
                      </td>
                      <td class="mono">${row.latency_ms} ms</td>
                      <td class="mono">${row.prompt_tokens} / ${row.completion_tokens}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
      </section>
    `;
  } else {
    const llm = state.settings?.llm || {};
    const presets = state.settings?.presets || [];
    const ui = state.settings?.ui || {};
    const sched = state.settings?.scheduler || {};
    const wh = state.settings?.webhook || { provider: 'feishu', enabled: false, hasUrl: false, urlMasked: '' };

    contentHtml = `
      <section class="rail-card" style="max-width:780px;">
        <h3 class="rail-heading">通用大模型路由与系统偏好（兼容任意 OpenAI 协议厂商）</h3>
        <div class="form-grid">
          <label>厂商快捷预设</label>
          <select class="select" id="presetSelect">
            <option value="">-- 选择一键填入 Base URL 与模型 --</option>
            ${presets.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.modelMain)})</option>`).join('')}
          </select>
        </div>
        <div class="form-grid">
          <label>API Base URL</label>
          <input class="input mono" id="baseUrlInput" value="${esc(llm.baseUrl || '')}" />
        </div>
        <div class="form-grid">
          <label>API Key</label>
          <input class="input mono" id="apiKeyInput" type="password" placeholder="${esc(llm.apiKeyMasked || '留空即自动启用零 Key 离线抽取与哈希向量引擎')}" />
        </div>
        <div class="form-grid">
          <label>主力理解/早报模型</label>
          <input class="input mono" id="modelMainInput" value="${esc(llm.modelMain || '')}" />
        </div>
        <div class="form-grid">
          <label>轻量初筛模型</label>
          <input class="input mono" id="modelFastInput" value="${esc(llm.modelFast || '')}" />
        </div>
        <div class="form-grid">
          <label>向量模型（可选）</label>
          <input class="input mono" id="modelEmbedInput" value="${esc(llm.modelEmbed || '')}" placeholder="留空自动采用内置 256 维特征哈希向量" />
        </div>
        <div class="form-grid">
          <label>金融涨跌配色</label>
          <select class="select" id="colorSchemeSelect">
            <option value="cn_red_up" ${ui.colorScheme !== 'intl_green_up' ? 'selected' : ''}>A 股习惯（红涨绿跌 · 矿物朱红利好 / 松石翠绿利空）</option>
            <option value="intl_green_up" ${ui.colorScheme === 'intl_green_up' ? 'selected' : ''}>国际习惯（绿涨红跌 · 松石翠绿利好 / 矿物朱红利空）</option>
          </select>
        </div>
        <div class="form-grid">
          <label>24h 后台定时采集</label>
          <div style="display:flex;align-items:center;gap:10px;">
            <input type="checkbox" id="schedEnabledInput" ${sched.enabled ? 'checked' : ''} />
            <span style="font-size:12.5px;color:var(--ink-secondary);">每</span>
            <input class="input mono" id="schedIntervalInput" type="number" min="5" value="${sched.intervalMinutes || 30}" style="width:74px;" />
            <span style="font-size:12.5px;color:var(--ink-secondary);">分钟增量抓取并在 07:30 自动出早报</span>
          </div>
        </div>

        <div class="settings-divider">
          <h3 class="rail-heading" style="margin-bottom:14px;">
            <span>早报机器人推送配置（飞书 / 企业微信 Webhook）</span>
            <span class="tag-subtle mono">${wh.hasUrl ? '已配置 Webhook ✓' : '未配置 URL'}</span>
          </h3>
          <div class="form-grid">
            <label>推送平台</label>
            <select class="select" id="webhookProviderSelect">
              <option value="feishu" ${wh.provider !== 'wecom' ? 'selected' : ''}>飞书自定义机器人 (Feishu Interactive Card)</option>
              <option value="wecom" ${wh.provider === 'wecom' ? 'selected' : ''}>企业微信群机器人 (WeCom Markdown)</option>
            </select>
          </div>
          <div class="form-grid">
            <label>Webhook URL</label>
            <input class="input mono" id="webhookUrlInput" type="text"
                   placeholder="${esc(wh.urlMasked || 'https://open.feishu.cn/open-apis/bot/v2/hook/...')}" />
          </div>
          <div class="form-grid">
            <label>启用早报推送</label>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12.5px;color:var(--ink-secondary);">
                <input type="checkbox" id="webhookEnabledInput" ${wh.enabled ? 'checked' : ''} />
                <span>启用飞书 / 企微每日早报机器人推送</span>
              </label>
              ${wh.hasUrl ? `<span class="mono" style="font-size:13px;color:var(--ink-muted);">已保存：${esc(wh.urlMasked)}（留空则保留原地址）</span>` : ''}
            </div>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-top:18px;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn" id="testWebhookDryBtn">测试推送预览 (Dry-Run)</button>
            <button class="btn" id="testWebhookSendBtn">测试实发推送</button>
          </div>
          <button class="btn btn-primary" id="saveSettingsBtn">保存全部配置</button>
        </div>
      </section>
    `;
  }

  const openReviewCount = (state.reviewQueue || []).filter((x) => x.status === 'open').length;

  return `
    <div class="console-shell">
      <div class="sub-tabs">
        <button class="chip ${sub === 'sources' ? 'active' : ''}" data-console-sub="sources">信源监控与采集</button>
        <button class="chip ${sub === 'eval' ? 'active' : ''}" data-console-sub="eval">评估与 A/B 实验</button>
        <button class="chip ${sub === 'mcp' ? 'active' : ''}" data-console-sub="mcp">MCP 协议接入</button>
        <button class="chip ${sub === 'review' ? 'active' : ''}" data-console-sub="review">
          审核纠偏与观测${openReviewCount > 0 ? ` (${openReviewCount})` : ''}
        </button>
        <button class="chip ${sub === 'settings' ? 'active' : ''}" data-console-sub="settings">模型与界面设置</button>
      </div>
      ${contentHtml}
    </div>
  `;
}

/* ============================================================================
   Slide-Over Drawer: Event Detail & Verbatim Snapshot Highlight
   ============================================================================ */
async function openEventDrawer(eventId) {
  const backdrop = document.getElementById('drawerBackdrop');
  const panel = document.getElementById('drawerPanel');
  backdrop.classList.add('open');
  panel.innerHTML = '<div style="padding:40px;text-align:center;color:var(--ink-muted);">正在加载逐字证据链…</div>';

  try {
    const ev = await api(`/api/events/${encodeURIComponent(eventId)}`);
    recordPreferEntities(extractPrimaryEntityIds(ev));

    const allEvs = [];
    const claimsHtml = (ev.claims || []).map((c) => {
      const idxs = (c.evidence || []).map((e) => {
        allEvs.push(e);
        return allEvs.length;
      });
      return `
        <div class="claim-row">
          <span class="status-dot ${esc(c.status)}"></span>
          <div style="flex:1;">
            <div style="font-size:13.5px;color:var(--ink-primary);">
              ${esc(c.text)}
              ${idxs.map((n) => `<span class="cite-btn" style="cursor:default;">[${n}]</span>`).join('')}
            </div>
            ${c.numbers?.length ? `
              <div style="margin-top:4px;display:flex;gap:5px;flex-wrap:wrap;">
                ${c.numbers.map((num) => `<span class="tag-subtle mono">${esc(num.raw)} ✓</span>`).join('')}
              </div>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');

    const evidenceHtml = allEvs.map((e, i) => `
      <div class="evidence-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
          <div>
            <span class="mono" style="color:var(--link-blue);font-weight:700;">[${i + 1}]</span>
            <span class="tier-badge tier-${e.tier}" style="margin-left:4px;">${TIER_CN[e.tier] || '快讯'}</span>
            <strong style="margin-left:6px;font-size:12.5px;">${esc(e.source_name)}</strong>
          </div>
          <span class="mono" style="font-size:13px;color:var(--ink-muted);">${fmtTime(e.published_at)}</span>
        </div>
        <div style="font-size:12.8px;color:var(--ink-secondary);line-height:1.7;">
          ${e.context_before ? `…${esc(e.context_before)}` : ''}<span class="hl-quote ${e.match_type === 'fuzzy' ? 'fuzzy' : ''}">${esc(e.quote)}</span>${e.context_after ? `${esc(e.context_after)}…` : ''}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;font-size:13px;">
          <span class="mono" style="color:var(--ok);">偏移 ${e.start_offset}–${e.end_offset} · ${e.match_type === 'exact' ? '逐字精确匹配 ✓' : '容错匹配 (≤5%)'}</span>
          <div>
            <button class="btn" style="padding:3px 9px;font-size:13px;" data-load-snapshot="${esc(e.doc_id)}" data-evd-id="${esc(e.id)}" data-slot="snap-${i}">展开完整快照</button>
            <a href="${esc(e.url)}" target="_blank" rel="noopener" style="color:var(--link-blue);margin-left:8px;text-decoration:none;">原网页 ↗</a>
          </div>
        </div>
        <div id="snap-${i}"></div>
      </div>
    `).join('');

    const impactsHtml = (ev.impacts || []).length === 0
      ? '<div style="font-size:12.5px;color:var(--ink-muted);">暂无显式实体影响记录</div>'
      : `
        <table class="table">
          <thead><tr><th>影响对象</th><th>传导通道</th><th>方向</th><th>尺度</th><th>置信度</th></tr></thead>
          <tbody>
            ${ev.impacts.map((im) => {
              const d = DIR_META[im.direction] || DIR_META.neutral;
              return `
                <tr>
                  <td>
                    <strong>${esc(im.name)}</strong>
                    ${im.code ? `<span class="mono" style="font-size:13px;color:var(--ink-muted);margin-left:4px;">${esc(im.code)}</span>` : ''}
                  </td>
                  <td><span class="tag-subtle">${im.channel === 'direct' ? '直接' : '1跳产业链'}</span></td>
                  <td><span class="dir-pill ${d.cls}">${d.label}</span></td>
                  <td>${HORIZON_CN[im.horizon] || esc(im.horizon)}</td>
                  <td class="mono">${esc(im.confidence)}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;

    const timelineHtml = (ev.timeline || []).map((t) => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid var(--border-hairline);font-size:12.5px;">
        <div>
          <span class="mono" style="color:var(--ink-muted);margin-right:8px;">${fmtTime(t.published_at)}</span>
          <span class="tier-badge tier-${t.tier}" style="margin-right:6px;">T${t.tier}</span>
          <strong>${esc(t.source_name)}</strong>
          ${t.reprint_count > 0 ? `<span class="tag-subtle mono" style="margin-left:6px;">折叠转载 ×${t.reprint_count}</span>` : ''}
        </div>
        <a href="${esc(t.url)}" target="_blank" rel="noopener" style="color:var(--link-blue);text-decoration:none;font-size:12px;">原文 ↗</a>
      </div>
    `).join('');

    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
        <div style="display:flex;gap:7px;flex-wrap:wrap;align-items:center;">
          <span class="tier-badge tier-${ev.top_tier}">${TIER_CN[ev.top_tier] || '快讯'}</span>
          <span class="tag-subtle">${esc(ev.event_type_label)}</span>
          <span class="tag-subtle mono">${MARKET_CN[ev.market] || esc(ev.market)}</span>
          <span class="mono" style="font-size:13px;color:var(--ink-muted);">热度 ${Math.round(ev.hot_score || 0)}</span>
        </div>
        <div class="drawer-header-actions">
          <button class="btn btn-primary" id="drawerToStudioBtn">✨ 在内容工坊创作</button>
          <button class="btn" id="closeDrawerBtn">关闭 (Esc)</button>
        </div>
      </div>

      <h2 style="font-size:19px;margin:12px 0 6px;line-height:1.4;">${esc(ev.title)}</h2>
      <div class="mono" style="font-size:13px;color:var(--ink-muted);">
        首发 ${fmtTime(ev.first_seen_at)} · 更新 ${fmtTime(ev.last_update_at)} · ${ev.doc_count} 篇报道 / ${ev.source_count} 个独立来源
      </div>

      <section class="drawer-section">
        <h3 class="drawer-section-title">
          <span>已核验核心事实（Claims）</span>
          <span class="mono" style="font-size:13px;color:var(--ok);">Evidence Gate 已通过 ✓</span>
        </h3>
        ${claimsHtml || '<div style="color:var(--ink-muted);">暂无通过校验的结论</div>'}
        ${ev.rejected_claims?.length ? `
          <details style="margin-top:8px;font-size:12px;color:var(--ink-muted);">
            <summary style="cursor:pointer;">查看被证据闸门拦截的结论（${ev.rejected_claims.length}）</summary>
            ${ev.rejected_claims.map((rc) => `<div style="padding:6px 0;">✕ ${esc(rc.text)}</div>`).join('')}
          </details>
        ` : ''}
      </section>

      <section class="drawer-section">
        <h3 class="drawer-section-title">逐字证据链与原文定位</h3>
        ${evidenceHtml || '<div style="color:var(--ink-muted);">暂无证据</div>'}
      </section>

      <section class="drawer-section">
        <h3 class="drawer-section-title">多空影响传导链</h3>
        ${impactsHtml}
      </section>

      <section class="drawer-section">
        <h3 class="drawer-section-title">多源报道时间线</h3>
        ${timelineHtml}
      </section>

      <section class="drawer-section" style="margin-top:16px;padding-top:0;border-top:0;">
        ${renderEventReviewNoteBox(ev, 'drawer')}
      </section>
    `;

    panel.querySelector('#closeDrawerBtn')?.addEventListener('click', closeDrawer);
    panel.querySelector('#drawerToStudioBtn')?.addEventListener('click', () => {
      openStudioWith({ template: 'xueqiu_post', eventIds: [ev.id] });
    });
    bindReviewNoteControls(panel);
    panel.querySelectorAll('[data-load-snapshot]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const slot = panel.querySelector(`#${btn.dataset.slot}`);
        if (slot.innerHTML) {
          slot.innerHTML = '';
          btn.textContent = '展开完整快照';
          return;
        }
        const doc = await api(`/api/documents/${encodeURIComponent(btn.dataset.loadSnapshot)}?highlight=${encodeURIComponent(btn.dataset.evdId)}`);
        const text = doc.snapshot_text || '';
        const h = doc.highlight;
        let rendered = esc(text);
        if (h && h.start_offset >= 0 && h.end_offset > h.start_offset) {
          rendered =
            esc(text.slice(0, h.start_offset)) +
            `<mark class="hl-quote">${esc(text.slice(h.start_offset, h.end_offset))}</mark>` +
            esc(text.slice(h.end_offset));
        }
        slot.innerHTML = `<div class="snapshot-pre">${rendered}</div>`;
        btn.textContent = '收起快照';
      });
    });
  } catch (err) {
    panel.innerHTML = `<div style="padding:32px;color:var(--up);">加载事件失败：${esc(err.message)}</div>`;
  }
}

async function openStandaloneSnapshot(docId, evdId) {
  const backdrop = document.getElementById('drawerBackdrop');
  const panel = document.getElementById('drawerPanel');
  backdrop.classList.add('open');
  panel.innerHTML = '<div style="padding:40px;text-align:center;color:var(--ink-muted);">正在读取不可变原文快照…</div>';
  try {
    const doc = await api(`/api/documents/${encodeURIComponent(docId)}?highlight=${encodeURIComponent(evdId || '')}`);
    const text = doc.snapshot_text || '';
    const h = doc.highlight;
    const rendered = h && h.start_offset >= 0 && h.end_offset > h.start_offset
      ? esc(text.slice(0, h.start_offset)) +
        `<mark class="hl-quote">${esc(text.slice(h.start_offset, h.end_offset))}</mark>` +
        esc(text.slice(h.end_offset))
      : esc(text);

    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span class="tier-badge tier-${doc.tier}">${esc(doc.source_name)}</span>
        <button class="btn" id="closeDrawerBtn">关闭 (Esc)</button>
      </div>
      <h2 style="font-size:18px;margin:12px 0 6px;">${esc(doc.title)}</h2>
      <div class="mono" style="font-size:13px;color:var(--ink-muted);margin-bottom:14px;">
        发布 ${fmtTime(doc.published_at)} · SHA-1 ${esc((doc.text_sha1 || '').slice(0, 12))} ·
        <a href="${esc(doc.url)}" target="_blank" rel="noopener" style="color:var(--link-blue);">打开原网页 ↗</a>
      </div>
      <div class="snapshot-pre" style="max-height:70vh;">${rendered}</div>
    `;
    panel.querySelector('#closeDrawerBtn')?.addEventListener('click', closeDrawer);
  } catch (err) {
    panel.innerHTML = `<div style="padding:32px;color:var(--up);">${esc(err.message)}</div>`;
  }
}

function closeDrawer() {
  document.getElementById('drawerBackdrop').classList.remove('open');
}

/* ============================================================================
   v3.2 Actions: Webhook Push / Dry-Run Preview / Sync A-Shares / Recluster
   ============================================================================ */
async function openWebhookPushPreviewDrawer(briefId, providerOverride = null) {
  if (!briefId) {
    showToast('请先生成一期每日金融早报');
    return;
  }
  const backdrop = document.getElementById('drawerBackdrop');
  const panel = document.getElementById('drawerPanel');
  backdrop.classList.add('open');
  panel.innerHTML = '<div style="padding:40px;text-align:center;color:var(--ink-muted);">正在生成飞书 / 企微 Webhook 推送载荷预览 (Dry-Run)…</div>';

  try {
    const res = await api(`/api/briefings/${encodeURIComponent(briefId)}/push`, {
      method: 'POST',
      body: {
        dryRun: true,
        provider: providerOverride || state.settings?.webhook?.provider || 'feishu',
        url: window.location.origin
      }
    });

    const isFeishu = res.provider !== 'wecom';
    const payloadJson = JSON.stringify(res.payload || {}, null, 2);
    let previewCardHtml = '';

    if (isFeishu) {
      const card = res.payload?.card || {};
      const headerTitle = card.header?.title?.content || '每日金融早报';
      const isWarn = card.header?.template && card.header.template !== 'green';
      const mdBlocks = (card.elements || [])
        .map((el) => {
          if (el.tag === 'hr') return '────────────────────────';
          if (el.tag === 'div') return el.text?.content || '';
          if (el.tag === 'note') return (el.elements || []).map((x) => x.content).join(' ');
          return '';
        })
        .filter(Boolean)
        .join('\n\n');

      previewCardHtml = `
        <div class="wh-preview-card">
          <div class="wh-feishu-header ${isWarn ? 'warn' : ''}">${esc(headerTitle)}</div>
          <div class="wh-preview-body">${esc(mdBlocks)}</div>
        </div>
      `;
    } else {
      const content = res.payload?.markdown?.content || '';
      previewCardHtml = `
        <div class="wh-preview-card">
          <div class="wh-feishu-header">企业微信机器人 Markdown 卡片</div>
          <div class="wh-preview-body mono" style="font-size:12px;">${esc(content)}</div>
        </div>
      `;
    }

    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="dir-pill dir-ok">Dry-Run 离线可预览 ✓</span>
          <span class="tag-subtle mono">${isFeishu ? 'Feishu Interactive Card' : 'WeCom Markdown'}</span>
        </div>
        <button class="btn" id="closeDrawerBtn">关闭 (Esc)</button>
      </div>

      <h2 style="font-size:18px;margin:12px 0 6px;">早报机器人推送预览</h2>
      <div class="mono" style="font-size:13px;color:var(--ink-muted);margin-bottom:12px;">
        当前 Webhook：${res.hasUrl ? esc(res.webhookUrlMasked) : '尚未配置真实 URL（可在控制台 → 设置填写）'}
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
        <div class="filter-group">
          <button class="chip ${isFeishu ? 'active' : ''}" data-preview-wh-provider="feishu">飞书交互卡片</button>
          <button class="chip ${!isFeishu ? 'active' : ''}" data-preview-wh-provider="wecom">企业微信 Markdown</button>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-sm" id="copyWhPayloadBtn">复制 JSON 载荷</button>
          <button class="btn btn-sm btn-primary" id="drawerSendWhBtn">立即实发推送</button>
        </div>
      </div>

      ${previewCardHtml}

      <section class="drawer-section" style="margin-top:14px;">
        <h3 class="drawer-section-title">
          <span>标准 Webhook JSON Payload</span>
          <span class="mono" style="font-size:13px;color:var(--ink-muted);">${payloadJson.length} chars</span>
        </h3>
        <pre class="mcp-code-block" style="max-height:280px;overflow-y:auto;">${esc(payloadJson)}</pre>
      </section>
    `;

    panel.querySelector('#closeDrawerBtn')?.addEventListener('click', closeDrawer);
    panel.querySelector('#copyWhPayloadBtn')?.addEventListener('click', () => {
      copyText(payloadJson, '已复制 Webhook JSON 载荷 ✓');
    });
    panel.querySelectorAll('[data-preview-wh-provider]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openWebhookPushPreviewDrawer(briefId, btn.dataset.previewWhProvider);
      });
    });
    panel.querySelector('#drawerSendWhBtn')?.addEventListener('click', () => {
      pushBriefingWebhookAction(briefId, { provider: res.provider });
    });
  } catch (err) {
    panel.innerHTML = `<div style="padding:32px;color:var(--up);">生成推送预览失败：${esc(err.message)}</div>`;
  }
}

async function pushBriefingWebhookAction(briefId, { provider = null, webhookUrl = null, redirectOnUnconfigured = true } = {}) {
  if (!briefId) {
    showToast('请先生成一期每日金融早报');
    return;
  }
  try {
    const res = await api(`/api/briefings/${encodeURIComponent(briefId)}/push`, {
      method: 'POST',
      body: {
        dryRun: false,
        provider: provider || undefined,
        webhookUrl: webhookUrl || undefined,
        url: window.location.origin
      }
    });
    if (res.ok) {
      showToast(`早报已推送至${res.provider === 'wecom' ? '企业微信' : '飞书'}机器人 ✓`, 3200);
    } else {
      const errMsg = res.error || 'Webhook 推送失败';
      const isUnconfigured = /未配置/.test(errMsg);
      showToast(isUnconfigured ? '尚未配置 Webhook URL，请前往「控制台 → 设置」填写' : errMsg, 3800);
      if (isUnconfigured && redirectOnUnconfigured) {
        closeDrawer();
        state.tab = 'console';
        state.consoleSubTab = 'settings';
        await refreshCurrentTab();
      }
    }
  } catch (err) {
    showToast(err.message, 3800);
  }
}

async function syncASharesAction() {
  if (state.syncingAShares) return;
  state.syncingAShares = true;
  render();
  try {
    const res = await api('/api/entities/sync-a-shares', { method: 'POST', body: {} });
    if (res.ok) {
      showToast(`A股词典同步完成（${res.source || '公开接口'}）：新增 ${res.added ?? 0} 家，跳过 ${res.skipped ?? 0} 家 ✓`, 3800);
      api('/api/health').then((h) => { state.health = h; }).catch(() => {});
      if (state.tab === 'radar') {
        api('/api/radar/overview').then((r) => { state.radar = r; render(); }).catch(() => {});
      }
    } else {
      showToast(res.error || '同步全市场 A 股词典失败，请检查网络连接', 4200);
    }
  } catch (err) {
    showToast(err.message, 4000);
  } finally {
    state.syncingAShares = false;
    render();
  }
}

async function reclusterAllAction() {
  if (state.reclustering) return;
  state.reclustering = true;
  state.busyMessage = '正在按新词典无损重跑历史聚簇…';
  render();
  try {
    const res = await api('/api/pipeline/recluster', {
      method: 'POST',
      body: { generateBriefing: true }
    });
    const r = res.report || {};
    state.eventDetailCache = {};
    showToast(
      `无损重聚完成：重跑 ${r.resetDocs ?? 0} 篇文档 → ${r.cluster?.createdEvents ?? 0} 个事件 · 核验 ${r.understand?.verifiedClaims ?? 0} 条结论 ✓`,
      4200
    );
    api('/api/health').then((h) => { state.health = h; }).catch(() => {});
  } catch (err) {
    showToast(err.message, 4000);
  } finally {
    state.reclustering = false;
    state.busyMessage = '';
    await refreshCurrentTab();
  }
}

/* ============================================================================
   Actions & Event Wiring
   ============================================================================ */
async function triggerPipeline(mode) {
  if (mode === 'live') {
    state.busyMessage = '正在向公开财经信源采集并聚类…';
  } else if (mode === 'extended') {
    state.busyMessage = '正在载入跨市场新赛道样本 (+12) 并运行 8 步流水线…';
  } else {
    state.busyMessage = '正在导入跨市场样本并运行 8 步流水线…';
  }
  render();
  try {
    const res = await api('/api/pipeline/run', {
      method: 'POST',
      body: { mode, generateBriefing: true }
    });
    const r = res.report || {};
    state.eventDetailCache = {};
    showToast(`处理完成：新增事件 ${r.cluster?.createdEvents ?? 0} 个 · 核验结论 ${r.understand?.verifiedClaims ?? 0} 条`);
  } catch (err) {
    showToast(err.message, 3600);
  } finally {
    state.busyMessage = '';
    await refreshCurrentTab();
  }
}

async function generateNewBriefingAction() {
  try {
    const res = await api('/api/briefings/generate', { method: 'POST', body: {} });
    state.activeBriefing = res;
    showToast(`已生成早报：${res.stats?.verifiedSentences ?? 0} 句全部通过核验 ✓`);
    await loadStudioBriefings();
    render();
  } catch (err) {
    showToast(err.message);
  }
}

/* ============================================================================
   v3.3 Actions: Bookmark & Review Notes / Catalyst Calendar / Spotlight ⌘K
   ============================================================================ */
function syncEventNoteLocally(eventId, patch) {
  const applyPatch = (obj) => {
    if (!obj || obj.id !== eventId) return;
    if (patch.starred !== undefined) obj.starred = Boolean(patch.starred);
    if (patch.user_verdict !== undefined) obj.user_verdict = patch.user_verdict;
    if (patch.user_note !== undefined) obj.user_note = patch.user_note;
    if (patch.updated_at !== undefined) obj.note_updated_at = patch.updated_at;
  };
  (state.events || []).forEach(applyPatch);
  (state.today?.hotEvents || []).forEach(applyPatch);
  if (state.eventDetailCache[eventId]) applyPatch(state.eventDetailCache[eventId]);
}

async function toggleEventStarAction(eventId) {
  if (!eventId) return;
  const target = state.events.find((e) => e.id === eventId)
    || state.today?.hotEvents?.find((e) => e.id === eventId)
    || state.eventDetailCache[eventId];
  const nextStarred = !Boolean(target?.starred);
  try {
    const res = await api(`/api/events/${encodeURIComponent(eventId)}/note`, {
      method: 'PUT',
      body: { starred: nextStarred }
    });
    syncEventNoteLocally(eventId, {
      starred: res.starred,
      user_verdict: res.user_verdict,
      user_note: res.user_note,
      updated_at: res.updated_at
    });
    if (state.filters.starredOnly && !res.starred) {
      state.events = state.events.filter((e) => e.id !== eventId);
      if (state.expandedEventId === eventId) state.expandedEventId = null;
    }
    showToast(res.starred ? '★ 已加入我的收藏夹' : '已取消收藏');
    render();
    // Refresh drawer button text if drawer is open for same event
    const drawerStarBtn = document.querySelector(`#drawerPanel [data-toggle-star="${CSS.escape(eventId)}"]`);
    if (drawerStarBtn) {
      drawerStarBtn.textContent = res.starred ? '★ 已收藏' : '☆ 收藏事件';
      drawerStarBtn.classList.toggle('btn-primary', Boolean(res.starred));
    }
  } catch (err) {
    showToast(err.message, 3400);
  }
}

async function saveEventReviewNoteAction(eventId, boxEl) {
  if (!eventId || !boxEl) return;
  const activePill = boxEl.querySelector('.verdict-pill.active');
  const verdict = activePill ? activePill.dataset.verdict : '';
  const textarea = boxEl.querySelector('[data-note-input]');
  const note = textarea ? textarea.value.trim() : '';
  const saveBtn = boxEl.querySelector('[data-save-note]');
  if (saveBtn) saveBtn.disabled = true;

  try {
    const res = await api(`/api/events/${encodeURIComponent(eventId)}/note`, {
      method: 'PUT',
      body: { verdict, note }
    });
    syncEventNoteLocally(eventId, {
      starred: res.starred,
      user_verdict: res.user_verdict,
      user_note: res.user_note,
      updated_at: res.updated_at
    });
    const tsEl = boxEl.querySelector('[data-note-updated]');
    if (tsEl && res.updated_at) tsEl.textContent = `已更新 ${fmtTime(res.updated_at)}`;
    showToast('复盘笔记已保存 ✓');
    if (state.tab === 'hot') render();
  } catch (err) {
    showToast(err.message, 3400);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function bindReviewNoteControls(container) {
  if (!container) return;

  container.querySelectorAll('[data-toggle-star]').forEach((btn) => {
    if (btn.dataset.starBound === '1') return;
    btn.dataset.starBound = '1';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleEventStarAction(btn.dataset.toggleStar);
    });
  });

  container.querySelectorAll('[data-review-note-box]').forEach((box) => {
    if (box.dataset.noteBound === '1') return;
    box.dataset.noteBound = '1';
    const eventId = box.dataset.reviewNoteBox;

    box.querySelectorAll('.verdict-pill').forEach((pill) => {
      pill.addEventListener('click', (e) => {
        e.stopPropagation();
        const wasActive = pill.classList.contains('active');
        box.querySelectorAll('.verdict-pill').forEach((p) => p.classList.remove('active'));
        if (!wasActive) pill.classList.add('active');
      });
    });

    box.querySelector('[data-save-note]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      saveEventReviewNoteAction(eventId, box);
    });
  });
}

/* ---------- Catalyst Calendar Modal ---------- */
function todayLocalStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function openCalendarModal({ market = '', showAddForm = false } = {}) {
  state.calendarModal.open = true;
  if (market !== undefined) state.calendarModal.market = market;
  state.calendarModal.showAddForm = Boolean(showAddForm);
  const backdrop = document.getElementById('calendarBackdrop');
  if (backdrop) {
    backdrop.style.display = 'flex';
    backdrop.setAttribute('aria-hidden', 'false');
  }
  await loadCalendarModalItems();
}

function closeCalendarModal() {
  if (!state.calendarModal.open) return;
  state.calendarModal.open = false;
  const backdrop = document.getElementById('calendarBackdrop');
  if (backdrop) {
    backdrop.style.display = 'none';
    backdrop.setAttribute('aria-hidden', 'true');
  }
}

async function loadCalendarModalItems() {
  state.calendarModal.loading = true;
  renderCalendarModal();
  try {
    const params = new URLSearchParams();
    if (state.calendarModal.market) params.set('market', state.calendarModal.market);
    if (state.calendarModal.upcomingOnly) params.set('upcoming', '1');
    const res = await api(`/api/calendar?${params.toString()}`);
    state.calendarModal.items = res.items || [];
    // Also refresh upcoming strip for cockpit
    const upRes = await api('/api/calendar?upcoming=1').catch(() => null);
    if (upRes?.items) {
      state.calendarUpcoming = upRes.items;
      if (state.tab === 'hot' && !state.cockpitCollapsed) render();
    }
  } catch (err) {
    showToast(`加载财经日历失败：${err.message}`, 3200);
  } finally {
    state.calendarModal.loading = false;
    renderCalendarModal();
  }
}

function renderCalendarModal() {
  const dialog = document.getElementById('calendarDialog');
  if (!dialog || !state.calendarModal.open) return;
  const { items, loading, market, upcomingOnly, showAddForm } = state.calendarModal;

  dialog.innerHTML = `
    <div class="modal-head">
      <div>
        <h3 class="modal-title" style="font-size:17px;">📅 跨市场重磅财经日历 (Catalyst Calendar)</h3>
        <div style="font-size:12.5px;color:var(--ink-muted);margin-top:2px;">
          追踪央行议息、重磅宏观数据、行业峰会与核心龙头财报催化节点
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button type="button" class="btn btn-sm ${showAddForm ? '' : 'btn-primary'}" id="calToggleAddBtn">
          ${showAddForm ? '收起表单' : '+ 添加自定义日程'}
        </button>
        <button type="button" class="btn btn-sm" id="calCloseBtn">关闭 (Esc)</button>
      </div>
    </div>

    ${showAddForm ? `
      <form class="cal-form-box" id="calAddForm">
        <div class="cal-form-grid">
          <div style="grid-column: 1 / -1;">
            <label style="display:block;font-size:12.5px;color:var(--ink-secondary);margin-bottom:4px;">日程标题 *</label>
            <input class="input" id="calTitleInput" required placeholder="例如：美联储 FOMC 利率决议 / 宁德时代 Q4 业绩发布会" />
          </div>
          <div>
            <label style="display:block;font-size:12.5px;color:var(--ink-secondary);margin-bottom:4px;">日期 *</label>
            <input class="input mono" id="calDateInput" type="date" required value="${todayLocalStr()}" />
          </div>
          <div>
            <label style="display:block;font-size:12.5px;color:var(--ink-secondary);margin-bottom:4px;">时间（选填）</label>
            <input class="input mono" id="calTimeInput" placeholder="如 20:30 / 盘后" />
          </div>
          <div>
            <label style="display:block;font-size:12.5px;color:var(--ink-secondary);margin-bottom:4px;">所属市场</label>
            <select class="select" id="calMarketSelect">
              <option value="CN">A股 (CN)</option>
              <option value="HK">港股 (HK)</option>
              <option value="US">美股 (US)</option>
              <option value="GLOBAL">全球 (GLOBAL)</option>
            </select>
          </div>
          <div>
            <label style="display:block;font-size:12.5px;color:var(--ink-secondary);margin-bottom:4px;">日程分类</label>
            <select class="select" id="calCategorySelect">
              <option value="macro">宏观数据 (macro)</option>
              <option value="policy">政策会议 (policy)</option>
              <option value="earnings">重磅财报 (earnings)</option>
              <option value="market">市场事件 (market)</option>
              <option value="custom" selected>自定义 (custom)</option>
            </select>
          </div>
          <div>
            <label style="display:block;font-size:12.5px;color:var(--ink-secondary);margin-bottom:4px;">重要度</label>
            <select class="select" id="calImpSelect">
              <option value="3">★★★ 重磅催化</option>
              <option value="2" selected>★★ 重点关注</option>
              <option value="1">★ 常规参考</option>
            </select>
          </div>
          <div>
            <label style="display:block;font-size:12.5px;color:var(--ink-secondary);margin-bottom:4px;">备注摘要（选填）</label>
            <input class="input" id="calSummaryInput" placeholder="核心观察点或预期指引…" />
          </div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
          <button type="button" class="btn btn-sm" id="calCancelAddBtn">取消</button>
          <button type="submit" class="btn btn-sm btn-primary" id="calSubmitAddBtn">保存日程</button>
        </div>
      </form>
    ` : ''}

    <div class="cal-toolbar">
      <div class="filter-group">
        ${[
          { val: '', label: '全部市场' },
          { val: 'CN', label: 'A股' },
          { val: 'HK', label: '港股' },
          { val: 'US', label: '美股' },
          { val: 'GLOBAL', label: '全球' }
        ].map((m) => `
          <button type="button" class="chip ${market === m.val ? 'active' : ''}" data-cal-market="${m.val}">${m.label}</button>
        `).join('')}
      </div>
      <button type="button" class="chip ${upcomingOnly ? 'active' : ''}" id="calUpcomingBtn">仅看未过期日程</button>
    </div>

    <div class="cal-body-scroll">
      ${loading
        ? '<div style="padding:36px;text-align:center;color:var(--ink-muted);">正在加载跨市场重磅财经日历…</div>'
        : items.length === 0
          ? '<div class="empty-state" style="padding:32px;">当前筛选条件下暂无财经日程，点击右上角「+ 添加自定义日程」即可补充。</div>'
          : `
            <div class="cal-list">
              ${items.map((c) => {
                const cd = formatCountdownMeta(c.days_left);
                const stars = '★'.repeat(Math.min(3, Math.max(1, Number(c.importance || 2))));
                return `
                  <div class="cal-row">
                    <div class="cal-date-col">
                      <span class="cal-date-main">${esc(c.event_date)}</span>
                      <span class="mono" style="font-size:12px;color:var(--ink-muted);">${esc(c.event_time || '全天')}</span>
                      <span class="cal-countdown ${cd.cls}">${cd.text}</span>
                    </div>
                    <div style="min-width:0;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                        <span class="cal-stars" title="重要度 ${c.importance}/3">${stars}</span>
                        <strong style="font-size:15px;color:var(--ink-primary);">${esc(c.title)}</strong>
                      </div>
                      <div style="font-size:12.5px;color:var(--ink-muted);margin-bottom:${c.summary ? '5px' : '0'};">
                        ${MARKET_CN[c.market] || esc(c.market)} · ${CAL_CATEGORY_CN[c.category] || esc(c.category)}
                        ${c.entity_name ? ` · 关联：${esc(c.entity_name)}${c.entity_code ? ` (${esc(c.entity_code)})` : ''}` : ''}
                        ${c.is_custom ? ' · 自定义日程' : ''}
                      </div>
                      ${c.summary ? `<div style="font-size:13.5px;color:var(--ink-secondary);line-height:1.6;">${esc(c.summary)}</div>` : ''}
                    </div>
                    <div>
                      ${c.is_custom
                        ? `<button type="button" class="btn btn-sm" data-cal-delete="${esc(c.id)}" style="color:var(--ink-muted);">删除</button>`
                        : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
    </div>
  `;

  dialog.querySelector('#calCloseBtn')?.addEventListener('click', closeCalendarModal);
  dialog.querySelector('#calToggleAddBtn')?.addEventListener('click', () => {
    state.calendarModal.showAddForm = !state.calendarModal.showAddForm;
    renderCalendarModal();
    if (state.calendarModal.showAddForm) dialog.querySelector('#calTitleInput')?.focus();
  });
  dialog.querySelector('#calCancelAddBtn')?.addEventListener('click', () => {
    state.calendarModal.showAddForm = false;
    renderCalendarModal();
  });
  dialog.querySelectorAll('[data-cal-market]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.calendarModal.market = btn.dataset.calMarket;
      loadCalendarModalItems();
    });
  });
  dialog.querySelector('#calUpcomingBtn')?.addEventListener('click', () => {
    state.calendarModal.upcomingOnly = !state.calendarModal.upcomingOnly;
    loadCalendarModalItems();
  });
  dialog.querySelectorAll('[data-cal-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/calendar/${encodeURIComponent(btn.dataset.calDelete)}`, { method: 'DELETE' });
        showToast('已删除自定义日程');
        await loadCalendarModalItems();
      } catch (err) {
        showToast(err.message, 3200);
      }
    });
  });
  dialog.querySelector('#calAddForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = dialog.querySelector('#calTitleInput')?.value.trim();
    const event_date = dialog.querySelector('#calDateInput')?.value.trim();
    const event_time = dialog.querySelector('#calTimeInput')?.value.trim() || '';
    const mkt = dialog.querySelector('#calMarketSelect')?.value || 'CN';
    const category = dialog.querySelector('#calCategorySelect')?.value || 'custom';
    const importance = Number(dialog.querySelector('#calImpSelect')?.value || 2);
    const summary = dialog.querySelector('#calSummaryInput')?.value.trim() || '';
    if (!title || !event_date) return;

    const btn = dialog.querySelector('#calSubmitAddBtn');
    if (btn) btn.disabled = true;
    try {
      await api('/api/calendar', {
        method: 'POST',
        body: { title, event_date, event_time, market: mkt, category, importance, summary }
      });
      state.calendarModal.showAddForm = false;
      showToast('自定义财经日程已保存 ✓');
      await loadCalendarModalItems();
    } catch (err) {
      showToast(err.message, 3400);
      if (btn) btn.disabled = false;
    }
  });
}

/* ---------- Apple Spotlight Command Palette (⌘K) ---------- */
function getSpotlightQuickCommands(query) {
  const isDark = document.documentElement.dataset.theme === 'dark';
  const all = [
    {
      kind: 'command',
      id: 'cmd_theme',
      title: isDark ? '切换为暖宣纸亮色主题' : '切换为曜石黑暗夜主题',
      sub: '立即切换 Apple Quant 暗夜 / 暖宣纸视觉主题',
      badge: isDark ? '☀ 宣纸' : '☾ 暗夜',
      keywords: 'theme dark light 主题 暗夜 亮色 宣纸 切换 皮肤'
    },
    {
      kind: 'command',
      id: 'cmd_radar',
      title: '打开 60fps 全景雷达大屏 (Radar)',
      sub: '交互式金融产业链星云图 · 流动桑基图 · 12 大行业多空热力矩阵',
      badge: 'RADAR',
      keywords: 'radar constellation sankey heatmap 全景 雷达 星云 桑基 热力图 产业链'
    },
    {
      kind: 'command',
      id: 'cmd_copilot',
      title: '打开 AI 投研助手 (Copilot)',
      sub: '4 步可追踪金融 Agent + Generative UI 动态组件',
      badge: '⌘J',
      keywords: 'copilot ai agent 投研 助手 问答 对比'
    },
    {
      kind: 'command',
      id: 'cmd_studio',
      title: '打开 AIGC 内容工坊 (Studio)',
      sub: '雪球长帖 / 1080×1350 投教图文卡 / 60s 短视频脚本 / 早报',
      badge: 'STUDIO',
      keywords: 'studio aigc 内容 工坊 雪球 投教 早报 视频 卡片'
    },
    {
      kind: 'command',
      id: 'cmd_calendar',
      title: '打开跨市场重磅财经日历',
      sub: '查看央行议息、宏观数据、财报催化与添加自定义日程',
      badge: '📅 日历',
      keywords: 'calendar catalyst 日历 日程 宏观 财报 议息'
    },
    {
      kind: 'command',
      id: 'cmd_review',
      title: '打开审核纠偏与模型观测台',
      sub: '管理 Evidence Gate 审核队列、人工事件合并与 Token 成本观测',
      badge: 'CONSOLE',
      keywords: 'review merge model token 审核 纠偏 合并 模型 观测 控制台'
    },
    {
      kind: 'command',
      id: 'cmd_collect',
      title: '立即执行实时公开信源采集',
      sub: '向巨潮资讯 / 新浪 / 东财 / 政策信源增量拉取并跑通 8 步流水线',
      badge: 'LIVE',
      keywords: 'collect live fetch pipeline 采集 抓取 刷新 实时 流水线'
    }
  ];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return all;
  return all.filter((c) =>
    c.title.toLowerCase().includes(q) ||
    c.sub.toLowerCase().includes(q) ||
    c.keywords.toLowerCase().includes(q)
  );
}

let spotlightFetchSeq = 0;
let spotlightDebounceTimer = null;

async function openSpotlight() {
  const backdrop = document.getElementById('spotlightBackdrop');
  const input = document.getElementById('spotlightInput');
  if (!backdrop || !input) return;

  state.spotlight.open = true;
  state.spotlight.query = '';
  state.spotlight.activeIndex = 0;
  input.value = '';
  backdrop.classList.add('open');
  backdrop.setAttribute('aria-hidden', 'false');
  renderSpotlightBody();
  requestAnimationFrame(() => input.focus());
  await fetchSpotlightResults('');
}

function closeSpotlight() {
  if (!state.spotlight.open) return;
  state.spotlight.open = false;
  const backdrop = document.getElementById('spotlightBackdrop');
  if (backdrop) {
    backdrop.classList.remove('open');
    backdrop.setAttribute('aria-hidden', 'true');
  }
}

async function fetchSpotlightResults(q) {
  const seq = ++spotlightFetchSeq;
  state.spotlight.loading = true;
  renderSpotlightBody();
  try {
    const res = await api(`/api/search/command?q=${encodeURIComponent(q)}`);
    if (seq !== spotlightFetchSeq || !state.spotlight.open) return;
    state.spotlight.results = res;
    state.spotlight.activeIndex = 0;
  } catch (err) {
    if (seq !== spotlightFetchSeq) return;
    showToast(`命令面板搜索失败：${err.message}`, 2800);
  } finally {
    if (seq === spotlightFetchSeq) {
      state.spotlight.loading = false;
      renderSpotlightBody();
    }
  }
}

function renderSpotlightBody() {
  const body = document.getElementById('spotlightBody');
  if (!body) return;
  const { results, query, loading, activeIndex } = state.spotlight;

  const events = results?.events || [];
  const entities = results?.entities || [];
  const calendar = results?.calendar || [];
  const commands = getSpotlightQuickCommands(query);

  const flat = [];
  const sections = [];

  if (events.length > 0) {
    const startIdx = flat.length;
    events.forEach((ev) => flat.push({ kind: 'event', data: ev }));
    sections.push(`
      <div class="spotlight-group-label">
        <span>① 热点事件</span>
        <span class="mono">${events.length} 条</span>
      </div>
      ${events.map((ev, i) => {
        const idx = startIdx + i;
        const dir = DIR_META[ev.primary_direction] || DIR_META.neutral;
        return `
          <button type="button" class="spotlight-item ${idx === activeIndex ? 'active' : ''}" data-spot-idx="${idx}">
            <div class="spotlight-item-main">
              <div class="spotlight-item-title">${ev.starred ? '★ ' : ''}${esc(ev.title)}</div>
              <div class="spotlight-item-sub">${MARKET_CN[ev.market] || esc(ev.market)} · ${esc(ev.event_type_label)} · ${fmtTime(ev.last_update_at)}</div>
            </div>
            <div class="spotlight-item-meta">
              <span class="dir-pill ${dir.cls}" style="padding:1px 7px;font-size:13px;">${dir.label}</span>
              <span>热度 ${Math.round(ev.hot_score || 0)}</span>
            </div>
          </button>
        `;
      }).join('')}
    `);
  }

  if (entities.length > 0) {
    const startIdx = flat.length;
    entities.forEach((en) => flat.push({ kind: 'entity', data: en }));
    sections.push(`
      <div class="spotlight-group-label">
        <span>② 320+ 公司 / 板块档案</span>
        <span class="mono">${entities.length} 项</span>
      </div>
      ${entities.map((en, i) => {
        const idx = startIdx + i;
        return `
          <button type="button" class="spotlight-item ${idx === activeIndex ? 'active' : ''}" data-spot-idx="${idx}">
            <div class="spotlight-item-main">
              <div class="spotlight-item-title">${esc(en.name)} ${en.code ? `<span class="mono" style="font-size:12.5px;color:var(--ink-muted);margin-left:5px;">${esc(en.code)}</span>` : ''}</div>
              <div class="spotlight-item-sub">${MARKET_CN[en.market] || esc(en.market)} · ${ENTITY_KIND_CN[en.kind] || esc(en.kind)}${en.industry ? ` · ${esc(en.industry)}` : ''}</div>
            </div>
            <div class="spotlight-item-meta">
              ${en.in_watchlist ? '<span class="watch-dot-hint" style="font-size:13px;">✦ 观察池</span>' : ''}
              <span>研究档案 →</span>
            </div>
          </button>
        `;
      }).join('')}
    `);
  }

  if (calendar.length > 0) {
    const startIdx = flat.length;
    calendar.forEach((cal) => flat.push({ kind: 'calendar', data: cal }));
    sections.push(`
      <div class="spotlight-group-label">
        <span>③ 重磅财经日历</span>
        <span class="mono">${calendar.length} 项</span>
      </div>
      ${calendar.map((cal, i) => {
        const idx = startIdx + i;
        const cd = formatCountdownMeta(cal.days_left);
        const stars = '★'.repeat(Math.min(3, Math.max(1, Number(cal.importance || 2))));
        return `
          <button type="button" class="spotlight-item ${idx === activeIndex ? 'active' : ''}" data-spot-idx="${idx}">
            <div class="spotlight-item-main">
              <div class="spotlight-item-title"><span class="cal-stars" style="margin-right:6px;">${stars}</span>${esc(cal.title)}</div>
              <div class="spotlight-item-sub">${esc(cal.event_date)} ${esc(cal.event_time || '')} · ${MARKET_CN[cal.market] || esc(cal.market)} · ${CAL_CATEGORY_CN[cal.category] || esc(cal.category)}</div>
            </div>
            <div class="spotlight-item-meta">
              <span class="cal-countdown ${cd.cls}">${cd.text}</span>
            </div>
          </button>
        `;
      }).join('')}
    `);
  }

  if (commands.length > 0) {
    const startIdx = flat.length;
    commands.forEach((cmd) => flat.push(cmd));
    sections.push(`
      <div class="spotlight-group-label">
        <span>④ 快捷指令</span>
        <span class="mono">${commands.length} 项</span>
      </div>
      ${commands.map((cmd, i) => {
        const idx = startIdx + i;
        return `
          <button type="button" class="spotlight-item ${idx === activeIndex ? 'active' : ''}" data-spot-idx="${idx}">
            <div class="spotlight-item-main">
              <div class="spotlight-item-title">${esc(cmd.title)}</div>
              <div class="spotlight-item-sub">${esc(cmd.sub)}</div>
            </div>
            <div class="spotlight-item-meta">
              <span class="kbd">${esc(cmd.badge)}</span>
            </div>
          </button>
        `;
      }).join('')}
    `);
  }

  state.spotlight.flatItems = flat;
  if (state.spotlight.activeIndex >= flat.length) {
    state.spotlight.activeIndex = Math.max(0, flat.length - 1);
  }

  if (loading && !results) {
    body.innerHTML = '<div style="padding:36px;text-align:center;color:var(--ink-muted);font-size:14px;">正在检索热点事件、320+ 公司档案与财经日历…</div>';
    return;
  }

  if (flat.length === 0) {
    body.innerHTML = `<div style="padding:36px;text-align:center;color:var(--ink-muted);font-size:14px;">未找到与「${esc(query)}」匹配的结果，可尝试搜索公司简称、代码或指令关键词。</div>`;
    return;
  }

  body.innerHTML = sections.join('');

  body.querySelectorAll('[data-spot-idx]').forEach((btn) => {
    btn.addEventListener('mouseenter', () => {
      const idx = Number(btn.dataset.spotIdx);
      if (state.spotlight.activeIndex !== idx) {
        state.spotlight.activeIndex = idx;
        body.querySelectorAll('.spotlight-item').forEach((el) => {
          el.classList.toggle('active', Number(el.dataset.spotIdx) === idx);
        });
      }
    });
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.spotIdx);
      const item = state.spotlight.flatItems[idx];
      if (item) executeSpotlightItem(item);
    });
  });
}

async function executeSpotlightItem(item) {
  closeSpotlight();
  if (!item) return;

  if (item.kind === 'event' && item.data?.id) {
    const evId = item.data.id;
    state.tab = 'hot';
    // Ensure target event is visible in current list
    if (!state.events.some((e) => e.id === evId)) {
      state.filters = {
        market: '',
        direction: '',
        watchOnly: false,
        starredOnly: false,
        entityId: '',
        entityName: '',
        sort: 'hot',
        q: ''
      };
      await refreshCurrentTab();
    } else {
      render();
    }
    await expandEventInPlace(evId, { scroll: true });
    return;
  }

  if (item.kind === 'entity' && item.data?.id) {
    const entity = item.data;
    state.tab = 'watchlist';
    state.activeWatchEntity = entity;
    if (state.watchLists.length === 0) {
      const wlRes = await api('/api/watch-lists').catch(() => ({ items: [] }));
      state.watchLists = wlRes.items || [];
      if (!state.activeWatchListId && state.watchLists[0]) {
        state.activeWatchListId = state.watchLists[0].id;
      }
    }
    render();
    await loadWatchEntityProfile(entity.id);
    return;
  }

  if (item.kind === 'calendar') {
    await openCalendarModal({ market: '' });
    return;
  }

  if (item.kind === 'command') {
    if (item.id === 'cmd_theme') {
      document.getElementById('themeToggleBtn')?.click();
    } else if (item.id === 'cmd_radar') {
      switchTab('radar');
    } else if (item.id === 'cmd_copilot') {
      switchTab('copilot');
      requestAnimationFrame(() => document.getElementById('copilotInput')?.focus());
    } else if (item.id === 'cmd_studio') {
      switchTab('studio');
    } else if (item.id === 'cmd_calendar') {
      await openCalendarModal({ market: '' });
    } else if (item.id === 'cmd_review') {
      state.tab = 'console';
      state.consoleSubTab = 'review';
      await refreshCurrentTab();
    } else if (item.id === 'cmd_collect') {
      state.tab = 'hot';
      await triggerPipeline('live');
    }
  }
}

function bindInlineExpandedEvents(container) {
  if (!container) return;

  container.querySelectorAll('[data-stop-card]').forEach((el) => {
    el.addEventListener('click', (e) => e.stopPropagation());
  });

  bindReviewNoteControls(container);

  container.querySelectorAll('[data-collapse-event]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      collapseExpandedEvent();
    });
  });

  container.querySelectorAll('[data-jump-studio]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const tpl = btn.dataset.jumpStudio || 'xueqiu_post';
      const ids = (btn.dataset.jumpEvents || '').split(',').map((s) => s.trim()).filter(Boolean);
      openStudioWith({ template: tpl, eventIds: ids });
    });
  });

  container.querySelectorAll('[data-ask-copilot]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const prompt = btn.dataset.askCopilot || '';
      state.tab = 'copilot';
      render();
      runCopilotQuery(prompt);
    });
  });

  container.querySelectorAll('[data-inline-snapshot]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const slot = document.getElementById(btn.dataset.slot);
      if (!slot) return;
      if (slot.innerHTML) {
        slot.innerHTML = '';
        btn.textContent = '展开完整快照';
        return;
      }
      btn.disabled = true;
      btn.textContent = '加载中…';
      try {
        const doc = await api(`/api/documents/${encodeURIComponent(btn.dataset.inlineSnapshot)}?highlight=${encodeURIComponent(btn.dataset.evdId || '')}`);
        const text = doc.snapshot_text || '';
        const h = doc.highlight;
        let rendered = esc(text);
        if (h && h.start_offset >= 0 && h.end_offset > h.start_offset) {
          rendered =
            esc(text.slice(0, h.start_offset)) +
            `<mark class="hl-quote">${esc(text.slice(h.start_offset, h.end_offset))}</mark>` +
            esc(text.slice(h.end_offset));
        }
        slot.innerHTML = `<div class="snapshot-pre">${rendered}</div>`;
        btn.textContent = '收起快照';
      } catch (err) {
        showToast(err.message);
        btn.textContent = '展开完整快照';
      } finally {
        btn.disabled = false;
      }
    });
  });
}

async function expandEventInPlace(eventId, { scroll = false } = {}) {
  if (!eventId) return;
  const ev = state.events.find((x) => x.id === eventId);
  if (!ev) {
    openEventDrawer(eventId);
    return;
  }

  recordPreferEntities(extractPrimaryEntityIds(ev));
  delete state.peekEvidenceByEvent[eventId];

  const needFetch = !state.eventDetailCache[eventId] && !state.eventDetailLoading[eventId];
  if (needFetch) state.eventDetailLoading[eventId] = true;

  withViewTransition(() => {
    state.expandedEventId = eventId;
    render();
  });

  if (scroll) {
    requestAnimationFrame(() => {
      document.getElementById(`bento-card-${eventId}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  if (needFetch) {
    try {
      const detail = await api(`/api/events/${encodeURIComponent(eventId)}`);
      state.eventDetailCache[eventId] = detail;
    } catch (err) {
      showToast(`加载事件详情失败：${err.message}`, 3000);
    } finally {
      state.eventDetailLoading[eventId] = false;
      const expandEl = document.getElementById(`bento-expand-${eventId}`);
      if (expandEl && state.expandedEventId === eventId) {
        expandEl.innerHTML = renderExpandedDetailHtml(ev);
        bindInlineExpandedEvents(expandEl);
      }
    }
  }
}

function collapseExpandedEvent() {
  if (!state.expandedEventId) return;
  withViewTransition(() => {
    state.expandedEventId = null;
    render();
  });
}

async function openEntityDossierFromRadar(node) {
  if (!node) return;
  if (node.id && (node.kind === 'company' || node.kind === 'sector' || node.kind === 'policy_org')) {
    showToast(`正在打开「${node.name}」研究档案…`, 2000);
    state.tab = 'watchlist';
    state.activeWatchEntity = {
      id: node.id,
      name: node.name,
      code: node.code,
      kind: node.kind,
      market: node.market,
      industry: node.industry
    };
    if (state.watchLists.length === 0) {
      const wlRes = await api('/api/watch-lists').catch(() => ({ items: [] }));
      state.watchLists = wlRes.items || [];
      if (!state.activeWatchListId && state.watchLists[0]) {
        state.activeWatchListId = state.watchLists[0].id;
      }
    }
    render();
    const profile = await loadWatchEntityProfile(node.id, { silentError: true });
    if (!profile && node.topEventId) {
      showToast(`已切换展示「${node.name}」代表事件逐字证据链`, 2400);
      openEventDrawer(node.topEventId);
    }
    return;
  }
  if (node.topEventId) {
    showToast(`正在打开「${node.name}」最热事件逐字证据链…`, 2200);
    openEventDrawer(node.topEventId);
    return;
  }
  if (node.name) {
    state.filters = {
      market: '',
      direction: '',
      watchOnly: false,
      starredOnly: false,
      entityId: node.id || '',
      entityName: node.name,
      sort: 'hot',
      q: ''
    };
    showToast(`已切换工作台筛选「${node.name}」相关热点`, 2200);
    switchTab('hot');
  }
}

function updateConstellationTooltip(node, pos) {
  const tip = document.getElementById('constellationTooltip');
  if (!tip) return;
  if (!node || !pos) {
    tip.classList.remove('show');
    tip.setAttribute('aria-hidden', 'true');
    return;
  }

  const dm = DIR_META[node.direction] || DIR_META.neutral;
  const mktLabel = MARKET_CN[node.market] || node.market || 'CN';
  const sectorText = node.industry || ENTITY_KIND_CN[node.kind] || '核心标的';

  tip.innerHTML = `
    <div class="ct-head">
      <span class="ct-name">${node.inWatchlist ? '✦ ' : ''}${esc(node.name)}</span>
      ${node.code ? `<span class="ct-code">${esc(node.code)}</span>` : ''}
    </div>
    <div class="ct-meta">
      <span class="dir-pill ${dm.cls}">${dm.label}</span>
      <span>${esc(mktLabel)} · ${esc(sectorText)}</span>
      <span class="mono">热度 ${Math.round(node.hotScore || 0)} · ${node.eventCount || 0}件</span>
    </div>
    ${node.topEventTitle ? `<div class="ct-event">代表事件：${esc(node.topEventTitle)}</div>` : ''}
    <div class="ct-cta">点击直达公司研究档案 / 事件详情 →</div>
  `;

  const tipW = 300;
  const tipH = 148;
  const left = pos.x + 18 + tipW > pos.width ? Math.max(12, pos.x - tipW - 14) : pos.x + 18;
  const top = pos.y + 14 + tipH > pos.height ? Math.max(12, pos.y - tipH - 10) : Math.max(12, pos.y - 12);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.classList.add('show');
  tip.setAttribute('aria-hidden', 'false');
}

function mountActiveVisuals() {
  if (state.tab === 'hot' && !state.cockpitCollapsed) {
    const hbCanvas = document.getElementById('heroHeartbeatCanvas');
    if (hbCanvas) {
      const handle = mountHeartbeatCanvas(hbCanvas, state.radar?.pulseWave || null);
      if (handle?.destroy) activeVisualCleanups.push(handle.destroy);
    }
  }

  if (state.tab === 'radar' && state.radar) {
    const kCanvas = document.getElementById('radarQuantKlineCanvas');
    if (kCanvas) {
      const kHandle = mountQuantKlineCanvas(kCanvas, state.radar.candlestickSeries || [], {
        onSelectEvent: (evId, evMeta) => {
          if (!evId) return;
          showToast(`正在打开冲击催化事件：${(evMeta?.title || '').slice(0, 22)}…`, 2200);
          openEventDrawer(evId);
        }
      });
      if (kHandle?.destroy) activeVisualCleanups.push(kHandle.destroy);
    }

    const cCanvas = document.getElementById('radarConstellationCanvas');
    if (cCanvas && state.radar.constellation) {
      const handle = mountConstellationCanvas(cCanvas, state.radar.constellation, {
        watchOnly: state.radarWatchOnly,
        highlightQuery: state.radarSearchQuery || '',
        onHoverNode: (node, pos) => updateConstellationTooltip(node, pos),
        onSelectNode: (node) => openEntityDossierFromRadar(node)
      });
      activeConstellationHandle = handle;
      if (handle?.destroy) activeVisualCleanups.push(handle.destroy);
    }
  }
}

function render() {
  cleanupActiveVisuals();

  const activeEl = document.activeElement;
  const restoreInput = (
    activeEl?.id === 'feedSearchInput' ||
    activeEl?.id === 'copilotInput' ||
    activeEl?.id === 'constellationSearchInput'
  )
    ? { id: activeEl.id, start: activeEl.selectionStart, end: activeEl.selectionEnd }
    : null;

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.tab);
  });

  const root = document.getElementById('appRoot');
  if (state.tab === 'hot') root.innerHTML = renderHotView();
  else if (state.tab === 'radar') root.innerHTML = renderRadarView();
  else if (state.tab === 'copilot') root.innerHTML = renderCopilotView();
  else if (state.tab === 'studio') root.innerHTML = renderStudioView();
  else if (state.tab === 'watchlist') root.innerHTML = renderWatchlistView();
  else if (state.tab === 'console') root.innerHTML = renderConsoleView();

  bindViewEvents();
  mountActiveVisuals();

  if (state.tab === 'studio' && state.studio.template === 'edu_card' && !state.studio.editMode) {
    renderEduCardCanvas();
  }

  if (restoreInput) {
    const nextInput = document.getElementById(restoreInput.id);
    if (nextInput) {
      nextInput.focus();
      if (typeof restoreInput.start === 'number') {
        nextInput.setSelectionRange(restoreInput.start, restoreInput.end);
      }
    }
  }
}

function bindViewEvents() {
  const root = document.getElementById('appRoot');

  // Pipeline triggers
  root.querySelectorAll('[data-run-pipeline]').forEach((btn) => {
    btn.addEventListener('click', () => triggerPipeline(btn.dataset.runPipeline));
  });

  // Dual-Track Marquee delegated clicks (handles both primary & seamless clone tracks reliably)
  root.querySelectorAll('.wire-marquee-strip').forEach((strip) => {
    strip.addEventListener('click', (e) => {
      const item = e.target?.closest ? e.target.closest('[data-wire-event]') : null;
      if (!item) return;
      const evId = item.dataset.wireEvent;
      if (evId) {
        openEventDrawer(evId);
      }
    });
  });
  root.querySelectorAll('.marquee-strip').forEach((strip) => {
    strip.addEventListener('click', (e) => {
      const item = e.target?.closest ? e.target.closest('[data-filter-entity]') : null;
      if (!item) return;
      e.stopPropagation();
      const id = item.dataset.filterEntity;
      const name = item.dataset.filterEntityName || '';
      if (!id) return;
      if (state.tab === 'hot' && state.filters.entityId === id) {
        state.filters.entityId = '';
        state.filters.entityName = '';
      } else {
        state.filters.entityId = id;
        state.filters.entityName = name;
        state.filters.market = '';
        state.filters.direction = '';
      }
      state.expandedEventId = null;
      if (state.tab !== 'hot') {
        showToast(`已跳转工作台筛选「${name || id}」相关热点`, 2000);
        switchTab('hot');
      } else {
        refreshCurrentTab();
      }
    });
  });

  // v4.1 Radar shortcuts, Sankey click-to-filter, Constellation toolbar & Heatmap drill-down
  root.querySelectorAll('[data-jump-radar]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab('radar'));
  });
  root.querySelector('#refreshRadarBtn')?.addEventListener('click', () => {
    state.radarError = '';
    refreshCurrentTab().catch((err) => showToast(err.message, 3200));
  });
  root.querySelector('#retryRadarBannerBtn')?.addEventListener('click', () => {
    state.radarError = '';
    refreshCurrentTab().catch((err) => showToast(err.message, 3200));
  });
  root.querySelector('#radarSyncASharesBtn')?.addEventListener('click', syncASharesAction);
  root.querySelector('#radarBackHotBtn')?.addEventListener('click', () => switchTab('hot'));
  root.querySelector('#radarToWatchlistBtn')?.addEventListener('click', () => switchTab('watchlist'));
  root.querySelector('#constellationZoomInBtn')?.addEventListener('click', () => {
    activeConstellationHandle?.zoomIn?.();
  });
  root.querySelector('#constellationZoomOutBtn')?.addEventListener('click', () => {
    activeConstellationHandle?.zoomOut?.();
  });
  root.querySelector('#resetConstellationBtn')?.addEventListener('click', () => {
    state.radarSearchQuery = '';
    const searchEl = root.querySelector('#constellationSearchInput');
    if (searchEl) searchEl.value = '';
    activeConstellationHandle?.setHighlightQuery?.('');
    if (activeConstellationHandle?.resetLayout) {
      activeConstellationHandle.resetLayout();
      showToast('已重置产业链星云布局与缩放 ✓');
    }
  });
  root.querySelector('#constellationSearchInput')?.addEventListener('input', (e) => {
    const q = e.target.value || '';
    state.radarSearchQuery = q;
    activeConstellationHandle?.setHighlightQuery?.(q);
  });
  root.querySelectorAll('[data-radar-watch-only]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.radarWatchOnly === '1';
      if (state.radarWatchOnly === next) return;
      state.radarWatchOnly = next;
      render();
    });
  });

  // Sankey clickable Market & Sentiment nodes -> jump to workspace & apply filter
  root.querySelectorAll('[data-sankey-market]').forEach((el) => {
    const activate = () => {
      const mkt = el.dataset.sankeyMarket || '';
      state.filters.market = state.tab === 'hot' && state.filters.market === mkt ? '' : mkt;
      state.filters.entityId = '';
      state.filters.entityName = '';
      state.expandedEventId = null;
      showToast(state.filters.market ? `已按「${MARKET_CN[mkt] || mkt}」筛选工作台热点` : '已恢复全部市场热点', 2000);
      switchTab('hot');
    };
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
    });
  });
  root.querySelectorAll('[data-sankey-dir]').forEach((el) => {
    const activate = () => {
      const dir = el.dataset.sankeyDir || '';
      state.filters.direction = state.tab === 'hot' && state.filters.direction === dir ? '' : dir;
      state.expandedEventId = null;
      const dirText = dir === 'positive' ? '▲ 利好' : (dir === 'negative' ? '▼ 利空' : '全部方向');
      showToast(`已切换工作台筛选：${state.filters.direction ? dirText : '全部方向'}`, 2000);
      switchTab('hot');
    };
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
    });
  });

  // Sector Heatmap interactions: tile click opens hottest event, leader tag filters by entity, button filters by sector
  root.querySelectorAll('[data-heatmap-entity]').forEach((tag) => {
    tag.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = tag.dataset.heatmapEntity;
      const name = tag.dataset.heatmapEntityName || '';
      if (!id) return;
      state.filters = {
        market: '',
        direction: '',
        watchOnly: false,
        starredOnly: false,
        entityId: id,
        entityName: name,
        sort: 'hot',
        q: ''
      };
      state.expandedEventId = null;
      showToast(`已跳转工作台筛选龙头标的「${name}」`, 2000);
      switchTab('hot');
    });
  });
  root.querySelectorAll('[data-heatmap-filter-sector]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const sector = btn.dataset.heatmapFilterSector || '';
      state.filters = {
        market: '',
        direction: '',
        watchOnly: false,
        starredOnly: false,
        entityId: '',
        entityName: '',
        sort: 'hot',
        q: sector
      };
      state.expandedEventId = null;
      showToast(`已跳转工作台筛选赛道「${sector}」`, 2000);
      switchTab('hot');
    });
  });
  root.querySelectorAll('[data-heatmap-event]').forEach((tile) => {
    tile.addEventListener('click', () => {
      const evId = tile.dataset.heatmapEvent;
      if (evId) {
        openEventDrawer(evId);
      } else if (tile.dataset.heatmapSector) {
        state.filters.q = tile.dataset.heatmapSector;
        showToast(`已跳转工作台筛选赛道「${tile.dataset.heatmapSector}」`, 2000);
        switchTab('hot');
      }
    });
  });

  // Ticker manual quote refresh (v3.2) & Cockpit collapse toggle (v3.3)
  root.querySelector('#refreshQuotesBtn')?.addEventListener('click', () => {
    fetchMarketQuotesAsync({ force: true, silent: false });
  });
  root.querySelector('#toggleCockpitBtn')?.addEventListener('click', () => {
    state.cockpitCollapsed = !state.cockpitCollapsed;
    try { localStorage.setItem(COCKPIT_COLLAPSED_KEY, state.cockpitCollapsed ? '1' : '0'); } catch { /* ignore */ }
    withViewTransition(() => render());
  });
  root.querySelectorAll('[data-open-calendar]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openCalendarModal();
    });
  });
  root.querySelectorAll('[data-grid-cols]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.gridCols === '3' ? '3' : '2';
      if (state.gridCols === next) return;
      state.gridCols = next;
      try { localStorage.setItem(GRID_COLS_KEY, next); } catch { /* ignore */ }
      withViewTransition(() => render());
    });
  });

  // Open briefing shortcut -> Studio (brief template)
  root.querySelector('#openBriefBtn')?.addEventListener('click', () => openStudioWith({ template: 'brief' }));
  root.querySelector('#railOpenBriefBtn')?.addEventListener('click', async () => {
    if (state.today?.latestBrief) {
      openStudioWith({ template: 'brief' });
    } else {
      state.tab = 'studio';
      state.studio.template = 'brief';
      await generateNewBriefingAction();
    }
  });
  root.querySelector('#railGenBriefBtn')?.addEventListener('click', async () => {
    state.tab = 'studio';
    state.studio.template = 'brief';
    await generateNewBriefingAction();
  });

  // Inline Bento card expand / collapse with View Transitions
  root.querySelectorAll('[data-expand-event]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a, [data-review-note-box]')) {
        if (!e.target.closest('[data-expand-event]') || e.target.closest('[data-peek-event], [data-toggle-star]')) return;
      }
      e.stopPropagation();
      const evId = el.dataset.expandEvent;
      const shouldScroll = el.dataset.scrollToCard === '1';
      if (state.expandedEventId === evId && !shouldScroll) {
        collapseExpandedEvent();
      } else {
        expandEventInPlace(evId, { scroll: shouldScroll });
      }
    });
  });

  root.querySelectorAll('[data-expand-or-drawer]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const evId = el.dataset.expandOrDrawer;
      if (state.events.some((x) => x.id === evId)) {
        expandEventInPlace(evId, { scroll: true });
      } else {
        openEventDrawer(evId);
      }
    });
  });

  root.querySelector('#collapseAllBtn')?.addEventListener('click', () => collapseExpandedEvent());

  // Bind expanded card internals (snapshots, collapse, jump studio, ask copilot)
  bindInlineExpandedEvents(root);

  // Bento 3: Watchlist pulse cell filter (exclude marquee items already handled by delegated listener)
  root.querySelectorAll('[data-filter-entity]').forEach((cell) => {
    if (cell.closest('.marquee-strip')) return;
    cell.addEventListener('click', () => {
      const id = cell.dataset.filterEntity;
      const name = cell.dataset.filterEntityName || '';
      if (state.filters.entityId === id) {
        state.filters.entityId = '';
        state.filters.entityName = '';
      } else {
        state.filters.entityId = id;
        state.filters.entityName = name;
      }
      state.expandedEventId = null;
      refreshCurrentTab();
    });
  });

  root.querySelector('#clearEntityFilterBtn')?.addEventListener('click', () => {
    state.filters.entityId = '';
    state.filters.entityName = '';
    refreshCurrentTab();
  });

  // Inline citation peek buttons inside event cards
  root.querySelectorAll('[data-peek-event]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const evId = btn.dataset.peekEvent;
      const idx = Number(btn.dataset.peekIdx);
      const ev = state.events.find((x) => x.id === evId);
      if (ev) recordPreferEntities(extractPrimaryEntityIds(ev));
      const allEvs = (ev?.claims || []).flatMap((c) => c.evidence || []);
      const target = allEvs[idx];
      if (!target) return;
      if (state.peekEvidenceByEvent[evId]?.id === target.id) {
        delete state.peekEvidenceByEvent[evId];
      } else {
        state.peekEvidenceByEvent[evId] = target;
      }
      render();
    });
  });

  // Drawer openers
  root.querySelectorAll('[data-open-drawer]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openEventDrawer(el.dataset.openDrawer);
    });
  });

  // Standalone snapshot openers (Briefing / Copilot / Studio)
  root.querySelectorAll('[data-open-doc]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openStandaloneSnapshot(btn.dataset.openDoc, btn.dataset.openEvd);
    });
  });

  // Hot feed filters
  root.querySelectorAll('[data-filter-market]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.market = btn.dataset.filterMarket;
      refreshCurrentTab();
    });
  });
  root.querySelectorAll('[data-filter-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.direction = btn.dataset.filterDir;
      refreshCurrentTab();
    });
  });
  root.querySelector('#watchOnlyBtn')?.addEventListener('click', () => {
    state.filters.watchOnly = !state.filters.watchOnly;
    refreshCurrentTab();
  });
  root.querySelector('#starredOnlyBtn')?.addEventListener('click', () => {
    state.filters.starredOnly = !state.filters.starredOnly;
    refreshCurrentTab();
  });
  root.querySelectorAll('[data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.sort = btn.dataset.sort;
      refreshCurrentTab();
    });
  });
  root.querySelector('#resetFiltersBtn')?.addEventListener('click', () => {
    state.filters = {
      market: '',
      direction: '',
      watchOnly: false,
      starredOnly: false,
      entityId: '',
      entityName: '',
      sort: 'hot',
      q: ''
    };
    state.expandedEventId = null;
    refreshCurrentTab();
  });

  const searchInput = root.querySelector('#feedSearchInput');
  if (searchInput) {
    let debounce;
    searchInput.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        state.filters.q = searchInput.value.trim();
        refreshCurrentTab();
      }, 280);
    });
  }

  // Copilot events
  root.querySelector('#copilotForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = root.querySelector('#copilotInput')?.value || '';
    runCopilotQuery(val);
  });
  root.querySelectorAll('[data-copilot-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => runCopilotQuery(btn.dataset.copilotPrompt));
  });
  root.querySelectorAll('[data-copilot-cite]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = document.getElementById(`copilot-evd-${btn.dataset.copilotCite}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.style.borderColor = 'var(--quote-underline)';
        setTimeout(() => { target.style.borderColor = ''; }, 1100);
      }
    });
  });
  root.querySelectorAll('[data-graph-node-id]').forEach((nodeEl) => {
    nodeEl.addEventListener('click', async () => {
      const nodeId = nodeEl.dataset.graphNodeId;
      const label = nodeEl.dataset.graphNodeLabel;
      const ctx = nodeEl.dataset.graphContext || 'copilot';
      if (ctx === 'watchlist') {
        if (nodeId && nodeId !== state.watchProfile?.entity?.id) {
          await loadWatchEntityProfile(nodeId);
        }
        return;
      }
      if (nodeId.startsWith('evt_')) {
        openEventDrawer(nodeId.slice(4));
        return;
      }
      try {
        const res = await api(`/api/events?entity=${encodeURIComponent(nodeId)}`);
        if (res.items?.length > 0) {
          openEventDrawer(res.items[0].id);
        } else {
          runCopilotQuery(`${label}最近有什么事？对产业链有什么影响？`);
        }
      } catch {
        runCopilotQuery(`${label}最近有什么事？`);
      }
    });
  });

  // Studio events
  root.querySelectorAll('[data-studio-tpl]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextTpl = btn.dataset.studioTpl;
      state.studio.template = nextTpl;
      if (nextTpl === 'brief') {
        await loadStudioBriefings();
        render();
      } else {
        await ensureStudioEventsPool();
        await generateStudioDraftAction(nextTpl, state.studio.selectedEventIds);
      }
    });
  });

  root.querySelectorAll('[data-studio-event-cb]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.studioEventCb;
      let ids = [...state.studio.selectedEventIds];
      if (cb.checked) {
        if (ids.length >= 3) {
          cb.checked = false;
          showToast('单次最多勾选 3 个关联事件以保持聚焦');
          return;
        }
        if (!ids.includes(id)) ids.push(id);
      } else {
        ids = ids.filter((x) => x !== id);
      }
      state.studio.selectedEventIds = ids;
      render();
    });
  });

  root.querySelector('#studioGenerateBtn')?.addEventListener('click', () => {
    if (state.studio.selectedEventIds.length === 0) {
      showToast('请至少勾选 1 个事件');
      return;
    }
    generateStudioDraftAction(state.studio.template, state.studio.selectedEventIds);
  });
  root.querySelector('#studioGenCenterBtn')?.addEventListener('click', () => {
    generateStudioDraftAction(state.studio.template, state.studio.selectedEventIds);
  });

  root.querySelectorAll('[data-studio-edit-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.studio.editMode = btn.dataset.studioEditMode === '1';
      render();
    });
  });

  root.querySelector('#studioResetDraftBtn')?.addEventListener('click', () => {
    if (!state.studio.draft) return;
    state.studio.editorText = state.studio.draft.markdown || '';
    state.studio.compliance = state.studio.draft.compliance || null;
    render();
    showToast('已还原初始核验草稿');
  });

  root.querySelector('#studioCopyMdBtn')?.addEventListener('click', () => {
    const text = state.studio.editorText || state.studio.draft?.markdown || '';
    copyText(text, '已复制 Markdown 到剪贴板 ✓');
  });

  root.querySelectorAll('[data-card-skin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.studio.cardSkin = btn.dataset.cardSkin;
      render();
    });
  });

  root.querySelector('#downloadEduPngBtn')?.addEventListener('click', () => {
    renderEduCardCanvas();
    const canvas = document.getElementById('eduCardCanvas');
    if (!canvas) return;
    const concept = (state.studio.draft?.concept || 'edu-card').replace(/[\\/:*?"<>|\s]+/g, '-');
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `fin-aihot-${concept}-1080x1350.png`;
    a.click();
    showToast('已导出 1080×1350 高清投教图文卡 PNG ✓');
  });

  const editorArea = root.querySelector('#studioEditorArea');
  if (editorArea) {
    let checkTimer;
    editorArea.addEventListener('input', () => {
      state.studio.editorText = editorArea.value;
      clearTimeout(checkTimer);
      checkTimer = setTimeout(async () => {
        state.studio.checking = true;
        try {
          const res = await api('/api/studio/check', {
            method: 'POST',
            body: {
              text: state.studio.editorText,
              reference_quotes: state.studio.draft?.referenceQuotes || []
            }
          });
          state.studio.compliance = res;
        } catch (err) {
          showToast(err.message);
        } finally {
          state.studio.checking = false;
          const panel = document.getElementById('studioCompliancePanel');
          if (panel) {
            panel.outerHTML = renderCompliancePanel(state.studio.compliance, state.studio.draft?.sources || []);
            document.getElementById('studioCompliancePanel')?.querySelectorAll('[data-open-doc]').forEach((b) => {
              b.addEventListener('click', () => openStandaloneSnapshot(b.dataset.openDoc, b.dataset.openEvd));
            });
          }
        }
      }, 320);
    });
  }

  // Briefing sub-view actions
  root.querySelector('#briefSelect')?.addEventListener('change', async (e) => {
    if (!e.target.value) return;
    state.activeBriefing = await api(`/api/briefings/${encodeURIComponent(e.target.value)}`);
    render();
  });
  root.querySelector('#genNewBriefBtn')?.addEventListener('click', generateNewBriefingAction);
  root.querySelector('#genNewBriefBtnEmpty')?.addEventListener('click', generateNewBriefingAction);
  root.querySelector('#copyMdBtn')?.addEventListener('click', () => {
    copyText(state.activeBriefing?.markdown || '', '已复制早报 Markdown 到剪贴板 ✓');
  });
  root.querySelector('#downloadMdBtn')?.addEventListener('click', () => {
    const b = state.activeBriefing;
    if (!b) return;
    const blob = new Blob([b.markdown], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `fin-aihot-briefing-${b.edition_date}.md`;
    a.click();
  });
  root.querySelector('#previewBriefPushBtn')?.addEventListener('click', () => {
    if (state.activeBriefing?.id) openWebhookPushPreviewDrawer(state.activeBriefing.id);
  });
  root.querySelector('#pushBriefWebhookBtn')?.addEventListener('click', () => {
    if (state.activeBriefing?.id) pushBriefingWebhookAction(state.activeBriefing.id);
  });
  root.querySelectorAll('[data-jump-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(`brief-src-${btn.dataset.jumpSource}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.style.background = 'var(--quote-hl)';
        setTimeout(() => { target.style.background = ''; }, 900);
      }
    });
  });

  // Watchlist & Research Dossier actions (v3.2)
  root.querySelectorAll('[data-select-wl]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeWatchListId = el.dataset.selectWl;
      state.activeWatchEntity = null;
      state.watchProfile = null;
      refreshCurrentTab();
    });
  });
  root.querySelectorAll('[data-select-watch-entity]').forEach((row) => {
    row.addEventListener('click', async () => {
      const entityId = row.dataset.selectWatchEntity;
      if (!entityId) return;
      const wl = state.watchLists.find((g) => g.id === state.activeWatchListId);
      const ent = wl?.entities.find((e) => e.id === entityId);
      if (ent) state.activeWatchEntity = ent;
      await loadWatchEntityProfile(entityId);
    });
  });
  root.querySelector('#createWlBtn')?.addEventListener('click', async () => {
    const name = root.querySelector('#newWlNameInput')?.value.trim();
    if (!name) return;
    try {
      const res = await api('/api/watch-lists', { method: 'POST', body: { name } });
      state.activeWatchListId = res.id;
      showToast(`已创建分组「${name}」`);
      await refreshCurrentTab();
    } catch (err) {
      showToast(err.message);
    }
  });
  root.querySelector('#openCreateEntityBtn')?.addEventListener('click', () => {
    state.showCreateEntityModal = true;
    render();
    document.getElementById('ceNameInput')?.focus();
  });
  const closeCreateModal = () => {
    if (!state.showCreateEntityModal) return;
    state.showCreateEntityModal = false;
    render();
  };
  root.querySelector('#closeCreateEntityBtn')?.addEventListener('click', closeCreateModal);
  root.querySelector('#cancelCreateEntityBtn')?.addEventListener('click', closeCreateModal);
  root.querySelector('#createEntityBackdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'createEntityBackdrop') closeCreateModal();
  });
  root.querySelector('#createEntityForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = root.querySelector('#ceNameInput')?.value.trim();
    const kind = root.querySelector('#ceKindSelect')?.value || 'company';
    const market = root.querySelector('#ceMarketSelect')?.value || 'CN';
    const code = root.querySelector('#ceCodeInput')?.value.trim() || null;
    const industry = root.querySelector('#ceIndustryInput')?.value.trim() || null;
    const aliases = root.querySelector('#ceAliasesInput')?.value.trim() || '';
    const addToWatch = Boolean(root.querySelector('#ceAddToWatchCb')?.checked);
    if (!name || name.length < 2) {
      showToast('请输入至少 2 个字符的实体名称');
      return;
    }
    const submitBtn = root.querySelector('#submitCreateEntityBtn');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await api('/api/entities', {
        method: 'POST',
        body: { name, kind, market, code, industry, aliases }
      });
      const created = res.entity;
      if (addToWatch && state.activeWatchListId && created?.id) {
        await api(`/api/watch-lists/${encodeURIComponent(state.activeWatchListId)}/items`, {
          method: 'POST',
          body: { entity_id: created.id }
        });
      }
      state.showCreateEntityModal = false;
      state.activeWatchEntity = created;
      showToast(`已创建标的「${created.name}」${addToWatch && state.activeWatchListId ? '并加入观察池 ' : ''}✓`);
      await refreshCurrentTab();
    } catch (err) {
      showToast(err.message, 3600);
      if (submitBtn) submitBtn.disabled = false;
    }
  });
  root.querySelector('#dossierAddToWlBtn')?.addEventListener('click', async (e) => {
    const entityId = e.currentTarget.dataset.entityId;
    if (!entityId || !state.activeWatchListId) return;
    try {
      await api(`/api/watch-lists/${encodeURIComponent(state.activeWatchListId)}/items`, {
        method: 'POST',
        body: { entity_id: entityId }
      });
      showToast('已加入当前观察池 ✓');
      await refreshCurrentTab();
    } catch (err) {
      showToast(err.message);
    }
  });
  root.querySelector('#toggleAddRelBtn')?.addEventListener('click', () => {
    state.showAddRelationForm = !state.showAddRelationForm;
    render();
    if (state.showAddRelationForm) {
      document.getElementById('relTargetSearchInput')?.focus();
    }
  });
  root.querySelector('#relTypeSelect')?.addEventListener('change', (e) => {
    state.relationDraft.relType = e.target.value;
  });
  root.querySelector('#relNoteInput')?.addEventListener('input', (e) => {
    state.relationDraft.note = e.target.value;
  });
  const relSearchInput = root.querySelector('#relTargetSearchInput');
  if (relSearchInput) {
    let relTimer;
    relSearchInput.addEventListener('input', () => {
      clearTimeout(relTimer);
      const q = relSearchInput.value.trim();
      state.relationDraft.targetLabel = q;
      state.relationDraft.targetId = '';
      const box = root.querySelector('#relTargetSuggestBox');
      if (!q || !box) {
        if (box) box.innerHTML = '';
        return;
      }
      relTimer = setTimeout(async () => {
        try {
          const res = await api(`/api/entities?q=${encodeURIComponent(q)}&limit=10`);
          const curId = state.watchProfile?.entity?.id;
          const items = (res.items || []).filter((it) => it.id !== curId);
          box.innerHTML = items.length === 0
            ? '<div style="font-size:13px;color:var(--ink-muted);">未找到匹配实体，可先在左侧点击「+ 自定义新增标的」</div>'
            : `<div style="display:flex;flex-wrap:wrap;gap:5px;">
                ${items.slice(0, 8).map((it) => `
                  <button type="button" class="chip" data-pick-rel-target="${esc(it.id)}" data-pick-rel-label="${esc(it.name)}">
                    ${esc(it.name)} ${esc(it.code || '')}
                  </button>
                `).join('')}
              </div>`;
          box.querySelectorAll('[data-pick-rel-target]').forEach((btn) => {
            btn.addEventListener('click', () => {
              state.relationDraft.targetId = btn.dataset.pickRelTarget;
              state.relationDraft.targetLabel = btn.dataset.pickRelLabel;
              relSearchInput.value = btn.dataset.pickRelLabel;
              box.innerHTML = `<span class="tag-subtle" style="color:var(--ok);">✓ 已选目标：${esc(btn.dataset.pickRelLabel)} (${esc(btn.dataset.pickRelTarget)})</span>`;
            });
          });
        } catch (err) {
          showToast(err.message);
        }
      }, 200);
    });
  }
  root.querySelector('#addRelationForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const srcId = state.watchProfile?.entity?.id;
    const dstId = state.relationDraft?.targetId;
    const relType = root.querySelector('#relTypeSelect')?.value || 'upstream';
    const note = root.querySelector('#relNoteInput')?.value.trim() || '';
    if (!srcId) return;
    if (!dstId) {
      showToast('请先搜索并点选一个目标实体');
      return;
    }
    try {
      await api(`/api/entities/${encodeURIComponent(srcId)}/relations`, {
        method: 'POST',
        body: { target_id: dstId, rel_type: relType, note }
      });
      showToast('产业链关系已保存并刷新图谱 ✓');
      await loadWatchEntityProfile(srcId);
    } catch (err) {
      showToast(err.message, 3600);
    }
  });
  root.querySelectorAll('[data-remove-wl-entity]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await api(`/api/watch-lists/${encodeURIComponent(state.activeWatchListId)}/items`, {
          method: 'DELETE',
          body: { entity_id: btn.dataset.removeWlEntity }
        });
        showToast('已从观察池移除');
        await refreshCurrentTab();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
  const addEntityInput = root.querySelector('#addEntitySearch');
  if (addEntityInput) {
    let timer;
    addEntityInput.addEventListener('input', () => {
      clearTimeout(timer);
      const q = addEntityInput.value.trim();
      const box = root.querySelector('#entitySuggestBox');
      if (!q) { box.innerHTML = ''; return; }
      timer = setTimeout(async () => {
        const res = await api(`/api/entities?q=${encodeURIComponent(q)}`);
        const items = res.items || [];
        box.innerHTML = items.length === 0
          ? '<div style="font-size:12px;color:var(--ink-muted);">未找到匹配实体</div>'
          : `<div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${items.slice(0, 8).map((it) => `
                <button class="chip" data-add-entity-id="${esc(it.id)}">+ ${esc(it.name)} ${esc(it.code || '')}</button>
              `).join('')}
            </div>`;
        box.querySelectorAll('[data-add-entity-id]').forEach((b) => {
          b.addEventListener('click', async () => {
            try {
              await api(`/api/watch-lists/${encodeURIComponent(state.activeWatchListId)}/items`, {
                method: 'POST',
                body: { entity_id: b.dataset.addEntityId }
              });
              showToast('已加入观察池 ✓');
              await refreshCurrentTab();
            } catch (err) {
              showToast(err.message);
            }
          });
        });
      }, 220);
    });
  }

  // Console sub-tabs, sync A-shares, recluster, eval, A/B test, MCP, settings
  root.querySelectorAll('[data-console-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.consoleSubTab = btn.dataset.consoleSub;
      render();
    });
  });
  root.querySelector('#syncASharesBtn')?.addEventListener('click', syncASharesAction);
  root.querySelector('#reclusterBtn')?.addEventListener('click', reclusterAllAction);

  const runEvalHandler = async () => {
    showToast('正在独立内存库回放运行黄金基准评估…');
    try {
      const res = await api('/api/eval/run', { method: 'POST', body: {} });
      state.evalLatest = res.result;
      showToast(`评估完成：实体 F1=${res.result.metrics.entityF1} · 聚类 B³-F1=${res.result.metrics.clusterBCubedF1}`);
      render();
    } catch (err) {
      showToast(err.message);
    }
  };
  root.querySelector('#runEvalBtn')?.addEventListener('click', runEvalHandler);
  root.querySelector('#runEvalBtnEmpty')?.addEventListener('click', runEvalHandler);

  const runAbHandler = async () => {
    state.abRunning = true;
    render();
    try {
      const res = await api('/api/eval/ab-run', { method: 'POST', body: {} });
      state.abLatest = res.result;
      const cl = res.result.experiments.clustering;
      const eg = res.result.experiments.evidenceGate;
      showToast(`A/B 完成：过合并 ${cl.groupA.overMergeCount}→${cl.groupB.overMergeCount} · 幻觉泄漏率 ${(eg.groupA.hallucinationLeakRate * 100).toFixed(0)}%→${(eg.groupB.hallucinationLeakRate * 100).toFixed(0)}%`);
    } catch (err) {
      showToast(err.message, 3200);
    } finally {
      state.abRunning = false;
      render();
    }
  };
  root.querySelector('#runAbBtn')?.addEventListener('click', runAbHandler);
  root.querySelector('#runAbBtnEmpty')?.addEventListener('click', runAbHandler);

  root.querySelector('#copyMcpConfigBtn')?.addEventListener('click', () => {
    copyText(state.mcpConfig?.configJson || '', '已复制 MCP JSON 配置到剪贴板 ✓');
  });

  // Console Review Queue & Manual Merge (v3.3)
  root.querySelectorAll('[data-resolve-review]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.resolveReview;
      const nextStatus = btn.dataset.resolveStatus || 'resolved';
      btn.disabled = true;
      try {
        await api(`/api/review-queue/${encodeURIComponent(id)}/resolve`, {
          method: 'POST',
          body: { status: nextStatus }
        });
        showToast(nextStatus === 'resolved' ? '审核条目已标记为「已处理」✓' : '审核条目已忽略');
        const reviewRes = await api('/api/review-queue');
        state.reviewQueue = reviewRes.items || [];
        render();
      } catch (err) {
        showToast(err.message, 3400);
        btn.disabled = false;
      }
    });
  });

  root.querySelector('#mergeFromSelect')?.addEventListener('change', (e) => {
    state.mergeSelection.fromId = e.target.value;
  });
  root.querySelector('#mergeIntoSelect')?.addEventListener('change', (e) => {
    state.mergeSelection.intoId = e.target.value;
  });
  root.querySelector('#manualMergeForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fromId = root.querySelector('#mergeFromSelect')?.value;
    const intoId = root.querySelector('#mergeIntoSelect')?.value;
    if (!fromId || !intoId) return;
    if (fromId === intoId) {
      showToast('源事件与目标事件不能相同，请选择两个不同事件', 3000);
      return;
    }
    const submitBtn = root.querySelector('#submitManualMergeBtn');
    if (submitBtn) submitBtn.disabled = true;
    try {
      await api(`/api/events/${encodeURIComponent(fromId)}/merge`, {
        method: 'POST',
        body: { into: intoId }
      });
      state.eventDetailCache = {};
      state.mergeSelection = { fromId: '', intoId: '' };
      showToast('人工事件合并成功，并已永久写入 cluster_overrides ✓', 3600);
      await refreshCurrentTab();
    } catch (err) {
      showToast(err.message, 3600);
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  const presetSelect = root.querySelector('#presetSelect');
  presetSelect?.addEventListener('change', () => {
    const p = (state.settings?.presets || []).find((x) => x.id === presetSelect.value);
    if (!p) return;
    root.querySelector('#baseUrlInput').value = p.baseUrl;
    root.querySelector('#modelMainInput').value = p.modelMain;
    root.querySelector('#modelFastInput').value = p.modelFast;
    root.querySelector('#modelEmbedInput').value = p.modelEmbed;
  });

  root.querySelector('#testWebhookDryBtn')?.addEventListener('click', async () => {
    try {
      const listRes = await api('/api/briefings');
      const latestId = listRes.items?.[0]?.id;
      if (!latestId) {
        showToast('暂无已生成早报，请先在工作台或内容工坊生成一期早报');
        return;
      }
      const provider = root.querySelector('#webhookProviderSelect')?.value || 'feishu';
      openWebhookPushPreviewDrawer(latestId, provider);
    } catch (err) {
      showToast(err.message);
    }
  });

  root.querySelector('#testWebhookSendBtn')?.addEventListener('click', async () => {
    try {
      const listRes = await api('/api/briefings');
      const latestId = listRes.items?.[0]?.id;
      if (!latestId) {
        showToast('暂无已生成早报，请先生成一期早报后再测试推送');
        return;
      }
      const provider = root.querySelector('#webhookProviderSelect')?.value || 'feishu';
      const webhookUrl = root.querySelector('#webhookUrlInput')?.value.trim() || null;
      await pushBriefingWebhookAction(latestId, { provider, webhookUrl, redirectOnUnconfigured: false });
    } catch (err) {
      showToast(err.message, 3600);
    }
  });

  root.querySelector('#saveSettingsBtn')?.addEventListener('click', async () => {
    try {
      const colorScheme = root.querySelector('#colorSchemeSelect').value;
      const whProvider = root.querySelector('#webhookProviderSelect')?.value || 'feishu';
      const whUrl = root.querySelector('#webhookUrlInput')?.value.trim() || '';
      const whEnabled = Boolean(root.querySelector('#webhookEnabledInput')?.checked);
      await api('/api/settings', {
        method: 'PUT',
        body: {
          llm: {
            baseUrl: root.querySelector('#baseUrlInput').value.trim(),
            apiKey: root.querySelector('#apiKeyInput').value.trim(),
            modelMain: root.querySelector('#modelMainInput').value.trim(),
            modelFast: root.querySelector('#modelFastInput').value.trim(),
            modelEmbed: root.querySelector('#modelEmbedInput').value.trim()
          },
          webhook: {
            provider: whProvider,
            ...(whUrl ? { url: whUrl } : {}),
            enabled: whEnabled
          },
          ui: {
            colorScheme,
            theme: document.documentElement.dataset.theme || 'dark'
          },
          scheduler: {
            enabled: root.querySelector('#schedEnabledInput').checked,
            intervalMinutes: Number(root.querySelector('#schedIntervalInput').value || 30)
          }
        }
      });
      document.documentElement.dataset.colorScheme = colorScheme;
      api('/api/health').then((h) => { state.health = h; updateModelModeBadge(h); }).catch(() => {});
      showToast('配置已保存并即时生效 ✓');
      await refreshCurrentTab();
    } catch (err) {
      showToast(err.message, 3600);
    }
  });
}

function switchTab(tab) {
  if (!tab) return;
  state.tab = tab;
  if (tab === 'radar') {
    state.radarError = '';
    if (!state.radar) state.radarLoading = true;
  }
  render();
  refreshCurrentTab().catch((err) => {
    console.error('[switchTab] refreshCurrentTab failed:', err);
    if (state.tab === 'radar') {
      state.radarLoading = false;
      state.radarError = err?.message || '全景雷达数据加载失败，请重试';
      render();
    }
    showToast(`切换页面加载失败：${err?.message || '未知错误'}`, 3400);
  });
}

// Top navigation & global shortcuts
document.getElementById('topNav').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-tab');
  if (btn) switchTab(btn.dataset.tab);
});

document.getElementById('brandHome').addEventListener('click', () => switchTab('hot'));

document.getElementById('modelModeBadge')?.addEventListener('click', () => {
  state.consoleSubTab = 'settings';
  switchTab('console');
});

document.getElementById('themeToggleBtn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyThemeUi(next);
  try { localStorage.setItem(THEME_PREF_KEY, next); } catch { /* ignore */ }
  if (
    (state.tab === 'studio' && state.studio.template === 'edu_card' && !state.studio.editMode) ||
    state.tab === 'hot' ||
    state.tab === 'radar'
  ) {
    render();
  }
  api('/api/settings', { method: 'PUT', body: { ui: { theme: next } } }).catch(() => {});
});

document.getElementById('quickSearchBtn').addEventListener('click', () => {
  openSpotlight();
});

document.getElementById('quickCalendarBtn')?.addEventListener('click', () => {
  openCalendarModal();
});

document.getElementById('quickCopilotBtn')?.addEventListener('click', () => {
  if (state.tab !== 'copilot') {
    state.tab = 'copilot';
    refreshCurrentTab().then(() => document.getElementById('copilotInput')?.focus());
  } else {
    document.getElementById('copilotInput')?.focus();
  }
});

// Spotlight modal wiring (v3.3)
document.getElementById('spotlightBackdrop')?.addEventListener('click', (e) => {
  if (e.target.id === 'spotlightBackdrop') closeSpotlight();
});
document.getElementById('spotlightCloseBtn')?.addEventListener('click', closeSpotlight);
document.getElementById('spotlightInput')?.addEventListener('input', (e) => {
  const q = e.target.value;
  state.spotlight.query = q;
  state.spotlight.activeIndex = 0;
  clearTimeout(spotlightDebounceTimer);
  spotlightDebounceTimer = setTimeout(() => {
    fetchSpotlightResults(q.trim());
  }, 160);
});
document.getElementById('spotlightInput')?.addEventListener('keydown', (e) => {
  const flat = state.spotlight.flatItems || [];
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (flat.length > 0) {
      state.spotlight.activeIndex = (state.spotlight.activeIndex + 1) % flat.length;
      renderSpotlightBody();
      document.querySelector(`#spotlightBody [data-spot-idx="${state.spotlight.activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (flat.length > 0) {
      state.spotlight.activeIndex = (state.spotlight.activeIndex - 1 + flat.length) % flat.length;
      renderSpotlightBody();
      document.querySelector(`#spotlightBody [data-spot-idx="${state.spotlight.activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const item = flat[state.spotlight.activeIndex];
    if (item) executeSpotlightItem(item);
  }
});

// Calendar backdrop click close
document.getElementById('calendarBackdrop')?.addEventListener('click', (e) => {
  if (e.target.id === 'calendarBackdrop') closeCalendarModal();
});

document.getElementById('adminLockBtn').addEventListener('click', () => {
  const token = window.prompt('请输入管理员密钥 (FINHOT_ADMIN_TOKEN) 以解锁写操作：', state.adminToken);
  if (token !== null) {
    state.adminToken = token.trim();
    sessionStorage.setItem('finhot_admin_token', state.adminToken);
    bootstrap();
  }
});

document.getElementById('drawerBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'drawerBackdrop') closeDrawer();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (state.spotlight.open) {
      closeSpotlight();
      return;
    }
    if (state.calendarModal.open) {
      closeCalendarModal();
      return;
    }
    if (state.showCreateEntityModal) {
      state.showCreateEntityModal = false;
      render();
      return;
    }
    const drawerOpen = document.getElementById('drawerBackdrop')?.classList.contains('open');
    if (drawerOpen) closeDrawer();
    else if (state.expandedEventId) collapseExpandedEvent();
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (state.spotlight.open) closeSpotlight();
    else openSpotlight();
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
    e.preventDefault();
    if (state.spotlight.open) closeSpotlight();
    if (state.calendarModal.open) closeCalendarModal();
    if (state.tab !== 'copilot') {
      state.tab = 'copilot';
      refreshCurrentTab().then(() => document.getElementById('copilotInput')?.focus());
    } else {
      document.getElementById('copilotInput')?.focus();
    }
  }
});

bootstrap();
