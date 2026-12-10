/* ============================================================================
   金融 AI HOT v4.1 — 原生 60fps 动态可视化引擎 (Vanilla ESM, Zero Dependencies)
   - mountHeartbeatCanvas: 60fps 动态市场情绪心跳波形 (HiDPI Canvas)
   - mountQuantKlineCanvas: 60fps 量化情绪 K 线 + 量能柱 + 重大事件冲击波叠加图
   - renderAnimatedSankeySvg: 流动光粒子桑基能量流向图 (SVG + <animateMotion>)
   - mountConstellationCanvas: 360° 全息雷达扫描物理力学产业链星云图 (缩放/搜索高亮)
   - renderSectorHeatmap: Finviz 风格 16 赛道多空热力矩阵 + 内嵌发光迷你趋势折线
   ============================================================================ */

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Parse hex or rgb/rgba color string into [r, g, b] for alpha compositing on Canvas.
 */
function parseColorToRgb(colorStr, fallback = [148, 163, 184]) {
  const s = String(colorStr || '').trim();
  if (!s) return fallback;
  const hexMatch = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16)
    ];
  }
  const rgbMatch = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  return fallback;
}

function rgbaFromRgb(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/**
 * Dynamically read current theme & color-scheme CSS tokens so canvases always stay
 * strictly synchronized with light/dark theme and CN/INTL red-green semantics.
 */
function readThemePalette() {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const get = (name, fb) => cs.getPropertyValue(name).trim() || fb;
  const isDark = root.dataset.theme !== 'light';

  const up = get('--up', isDark ? '#f87171' : '#c23b2b');
  const down = get('--down', isDark ? '#34d399' : '#157a54');
  const neutral = get('--neutral', isDark ? '#94a3b8' : '#5c6470');
  const linkBlue = get('--link-blue', isDark ? '#60a5fa' : '#2563eb');
  const amber = get('--amber', isDark ? '#fbbf24' : '#a16207');
  const inkPrimary = get('--ink-primary', isDark ? '#f5f7fb' : '#141413');
  const inkSecondary = get('--ink-secondary', isDark ? '#c2c8d6' : '#57554e');
  const inkMuted = get('--ink-muted', isDark ? '#8b93a6' : '#6e6a61');
  const bgSurface = get('--bg-surface', isDark ? '#11141b' : '#ffffff');
  const bgSubtle = get('--bg-subtle', isDark ? '#181c26' : '#eae9e3');
  const hairline = get('--border-hairline', isDark ? 'rgba(255,255,255,0.09)' : 'rgba(20,20,19,0.09)');

  return {
    isDark,
    up,
    upRgb: parseColorToRgb(up, [248, 113, 113]),
    down,
    downRgb: parseColorToRgb(down, [52, 211, 153]),
    neutral,
    neutralRgb: parseColorToRgb(neutral, [148, 163, 184]),
    linkBlue,
    linkBlueRgb: parseColorToRgb(linkBlue, [96, 165, 250]),
    amber,
    amberRgb: parseColorToRgb(amber, [251, 191, 36]),
    inkPrimary,
    inkSecondary,
    inkMuted,
    bgSurface,
    bgSubtle,
    hairline
  };
}

function resizeCanvasHiDpi(canvas) {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(120, Math.round(rect.width || canvas.clientWidth || 320));
  const h = Math.max(64, Math.round(rect.height || canvas.clientHeight || 110));
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}

/* ============================================================================
   1. mountHeartbeatCanvas(canvas, pulseWave)
   60fps 动态市场情绪心跳波形：三次贝塞尔发光曲线 + 渐变填充 + 呼吸波 + 游走探测光点
   ============================================================================ */
export function mountHeartbeatCanvas(canvas, pulseWave) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { destroy() {} };
  }

  let destroyed = false;
  let rafId = null;
  let ro = null;

  const rawPoints = Array.isArray(pulseWave?.points) ? pulseWave.points : [];
  const baseValues = rawPoints.length >= 2
    ? rawPoints.map((p) => {
      const sv = Number(p.sentimentValue ?? 0);
      const hotFactor = Math.min(1, Math.max(0.35, Number(p.hotScore || 60) / 100));
      return {
        val: Math.max(-1, Math.min(1, sv * (0.72 + hotFactor * 0.28))),
        hotScore: Number(p.hotScore || 50),
        label: p.label || '',
        title: p.title || ''
      };
    })
    : [
      { val: 0.12, hotScore: 55, label: '', title: '' },
      { val: 0.28, hotScore: 62, label: '', title: '' },
      { val: -0.08, hotScore: 58, label: '', title: '' },
      { val: 0.36, hotScore: 70, label: '', title: '' },
      { val: 0.18, hotScore: 64, label: '', title: '' },
      { val: 0.42, hotScore: 76, label: '', title: '' }
    ];

  const sentimentIndex = Number(pulseWave?.sentimentIndex ?? 50);
  const reduced = prefersReducedMotion();
  const startTs = performance.now();

  function computeBezierSegments(pts) {
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      segs.push({ p1, cp1x, cp1y, cp2x, cp2y, p2 });
    }
    return segs;
  }

  function evalCubic(seg, t) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    const x = uuu * seg.p1.x + 3 * uu * t * seg.cp1x + 3 * u * tt * seg.cp2x + ttt * seg.p2.x;
    const y = uuu * seg.p1.y + 3 * uu * t * seg.cp1y + 3 * u * tt * seg.cp2y + ttt * seg.p2.y;
    return { x, y };
  }

  function drawFrame(now) {
    if (destroyed || !canvas.isConnected) {
      destroy();
      return;
    }

    const { ctx, w, h } = resizeCanvasHiDpi(canvas);
    const pal = readThemePalette();
    const tSec = reduced ? 0 : (now - startTs) / 1000;

    ctx.clearRect(0, 0, w, h);

    const padX = 12;
    const padT = 14;
    const padB = 14;
    const plotW = Math.max(40, w - padX * 2);
    const plotH = Math.max(36, h - padT - padB);
    const midY = padT + plotH / 2;

    // Pick semantic dominant color based on sentimentIndex
    const toneRgb = sentimentIndex >= 56
      ? pal.upRgb
      : (sentimentIndex <= 44 ? pal.downRgb : pal.linkBlueRgb);

    // Subtle horizontal reference grid + zero baseline
    ctx.save();
    ctx.strokeStyle = pal.isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(20, 20, 19, 0.06)';
    ctx.lineWidth = 1;
    [padT + plotH * 0.16, padT + plotH * 0.84].forEach((gy) => {
      ctx.beginPath();
      ctx.moveTo(padX, gy);
      ctx.lineTo(w - padX, gy);
      ctx.stroke();
    });

    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = pal.isDark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(20, 20, 19, 0.15)';
    ctx.beginPath();
    ctx.moveTo(padX, midY);
    ctx.lineTo(w - padX, midY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Build wave points with gentle organic breathing phase
    const n = baseValues.length;
    const pts = baseValues.map((item, i) => {
      const ratio = n > 1 ? i / (n - 1) : 0.5;
      const x = padX + ratio * plotW;
      const breath = reduced ? 0 : Math.sin(tSec * 2.1 - i * 0.55) * 0.065;
      const micro = reduced ? 0 : Math.cos(tSec * 1.2 + i * 0.9) * 0.025;
      const clamped = Math.max(-0.96, Math.min(0.96, item.val + breath + micro));
      const y = midY - clamped * (plotH * 0.44);
      return { x, y, val: clamped, raw: item };
    });

    const segs = computeBezierSegments(pts);

    // Soft vertical area gradient fill underneath curve
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (const s of segs) {
      ctx.bezierCurveTo(s.cp1x, s.cp1y, s.cp2x, s.cp2y, s.p2.x, s.p2.y);
    }
    ctx.lineTo(pts[pts.length - 1].x, h - padB + 4);
    ctx.lineTo(pts[0].x, h - padB + 4);
    ctx.closePath();

    const grad = ctx.createLinearGradient(0, padT, 0, h - padB + 4);
    grad.addColorStop(0, rgbaFromRgb(toneRgb, pal.isDark ? 0.28 : 0.18));
    grad.addColorStop(0.62, rgbaFromRgb(toneRgb, pal.isDark ? 0.09 : 0.05));
    grad.addColorStop(1, rgbaFromRgb(toneRgb, 0));
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    // Outer ambient glow stroke
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (const s of segs) {
      ctx.bezierCurveTo(s.cp1x, s.cp1y, s.cp2x, s.cp2y, s.p2.x, s.p2.y);
    }
    ctx.strokeStyle = rgbaFromRgb(toneRgb, pal.isDark ? 0.34 : 0.22);
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Crisp core luminous curve
    const lineGrad = ctx.createLinearGradient(padX, 0, w - padX, 0);
    lineGrad.addColorStop(0, rgbaFromRgb(toneRgb, 0.55));
    lineGrad.addColorStop(0.5, rgbaFromRgb(toneRgb, 0.98));
    lineGrad.addColorStop(1, rgbaFromRgb(toneRgb, 0.85));
    ctx.strokeStyle = lineGrad;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.restore();

    // Subtle key node dots along the wave
    const probeProgress = reduced ? 0.72 : ((tSec * 0.24) % 1);
    const totalSegs = Math.max(1, segs.length);
    const exactSegPos = probeProgress * totalSegs;
    const segIdx = Math.min(totalSegs - 1, Math.floor(exactSegPos));
    const localT = exactSegPos - segIdx;
    const probePos = segs[segIdx] ? evalCubic(segs[segIdx], localT) : pts[pts.length - 1];

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const distToProbe = Math.hypot(p.x - probePos.x, p.y - probePos.y);
      const proximity = Math.max(0, 1 - distToProbe / 56);
      const dotRgb = p.raw.val > 0.12 ? pal.upRgb : (p.raw.val < -0.12 ? pal.downRgb : pal.neutralRgb);
      const radius = 2.2 + proximity * 2.1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = rgbaFromRgb(dotRgb, 0.45 + proximity * 0.55);
      ctx.fill();
    }

    // Gliding luminous scanner probe + soft trail
    if (segs.length > 0) {
      const trailSteps = 10;
      for (let k = trailSteps; k >= 1; k--) {
        const backProg = probeProgress - k * 0.012;
        if (backProg < 0) continue;
        const bPos = backProg * totalSegs;
        const bIdx = Math.min(totalSegs - 1, Math.floor(bPos));
        const bt = bPos - bIdx;
        const tp = evalCubic(segs[bIdx], bt);
        const alpha = (1 - k / (trailSteps + 1)) * 0.36;
        ctx.beginPath();
        ctx.arc(tp.x, tp.y, 2.5 * (1 - k / (trailSteps + 2)) + 1.2, 0, Math.PI * 2);
        ctx.fillStyle = rgbaFromRgb(toneRgb, alpha);
        ctx.fill();
      }

      // Outer pulsing halo
      const pulseR = 10 + (reduced ? 0 : Math.sin(tSec * 5.2) * 2.5);
      const halo = ctx.createRadialGradient(probePos.x, probePos.y, 1, probePos.x, probePos.y, pulseR);
      halo.addColorStop(0, rgbaFromRgb(toneRgb, 0.65));
      halo.addColorStop(0.5, rgbaFromRgb(toneRgb, 0.22));
      halo.addColorStop(1, rgbaFromRgb(toneRgb, 0));
      ctx.beginPath();
      ctx.arc(probePos.x, probePos.y, pulseR, 0, Math.PI * 2);
      ctx.fillStyle = halo;
      ctx.fill();

      // Bright core probe dot
      ctx.beginPath();
      ctx.arc(probePos.x, probePos.y, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = pal.isDark ? '#ffffff' : pal.bgSurface;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = rgbaFromRgb(toneRgb, 1);
      ctx.stroke();
    }

    if (!reduced) {
      rafId = requestAnimationFrame(drawFrame);
    }
  }

  function destroy() {
    destroyed = true;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
  }

  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => {
      if (!destroyed && reduced) drawFrame(performance.now());
    });
    ro.observe(canvas);
  }

  rafId = requestAnimationFrame(drawFrame);
  return { destroy };
}

/* ============================================================================
   2. renderAnimatedSankeySvg(sankey, { compact = false })
   流动光粒子桑基能量流向图（SVG + <animateMotion>）
   信源等级 (T1/T2/T3) -> 跨市场 (A股/港股/美股) -> 多空方向 (利好/中性/利空)
   ============================================================================ */
let sankeyUidCounter = 0;

export function renderAnimatedSankeySvg(sankey, { compact = false } = {}) {
  const uid = `sk${++sankeyUidCounter}`;
  const tiersAll = Array.isArray(sankey?.tiers) ? sankey.tiers : [];
  const marketsAll = Array.isArray(sankey?.markets) ? sankey.markets : [];
  const sentimentsAll = Array.isArray(sankey?.sentiments) ? sankey.sentiments : [];
  const tierToMarket = Array.isArray(sankey?.tierToMarket) ? sankey.tierToMarket : [];
  const marketToSentiment = Array.isArray(sankey?.marketToSentiment) ? sankey.marketToSentiment : [];

  const tiers = tiersAll.filter((t) => Number(t.count) > 0);
  const markets = marketsAll.filter((m) => Number(m.count) > 0);
  const sentiments = sentimentsAll.filter((s) => Number(s.count) > 0);

  if (tiers.length === 0 || markets.length === 0 || sentiments.length === 0) {
    return `
      <div class="sankey-empty">
        暂无跨市场情报流向数据，点击「载入演示样本」或「实时采集」即刻点亮桑基流向图。
      </div>
    `;
  }

  const W = compact ? 580 : 620;
  const H = compact ? 228 : 284;
  const padT = compact ? 30 : 34;
  const padB = compact ? 14 : 18;
  const availH = H - padT - padB;
  const nodeW = compact ? 12 : 14;
  const gapY = compact ? 12 : 15;

  // Column x coordinates with comfortable room for 13.5-14px labels
  const col1X = compact ? 136 : 146;
  const col2X = Math.round(W * 0.50 - nodeW / 2);
  const col3X = compact ? W - 144 : W - 156;

  function layoutColumn(nodes, x) {
    const total = nodes.reduce((s, n) => s + Math.max(1, Number(n.count || 0)), 0);
    const totalGaps = Math.max(0, nodes.length - 1) * gapY;
    const usableH = Math.max(48, availH - totalGaps);
    const map = new Map();
    let curY = padT;
    const heights = nodes.map((n) => Math.max(24, (Math.max(1, Number(n.count || 0)) / total) * usableH));
    const sumH = heights.reduce((a, b) => a + b, 0);
    const scale = sumH > usableH ? usableH / sumH : 1;

    nodes.forEach((n, idx) => {
      const h = Math.max(20, heights[idx] * scale);
      map.set(n.id, {
        ...n,
        x,
        y: curY,
        w: nodeW,
        h,
        outOffset: 0,
        inOffset: 0
      });
      curY += h + gapY;
    });
    return map;
  }

  const tierNodes = layoutColumn(tiers, col1X);
  const marketNodes = layoutColumn(markets, col2X);
  const sentimentNodes = layoutColumn(sentiments, col3X);

  const tierColors = {
    tier1: 'var(--amber)',
    tier2: 'var(--link-blue)',
    tier3: 'var(--neutral)'
  };
  const marketColors = {
    CN: 'var(--link-blue)',
    HK: '#a78bfa',
    US: '#38bdf8'
  };
  const sentimentColors = {
    positive: 'var(--up)',
    neutral: 'var(--neutral)',
    negative: 'var(--down)'
  };

  const marketLabelCompact = { CN: 'A股', HK: '港股', US: '美股' };
  const sentimentLabelCompact = { positive: '▲ 利好', neutral: '● 中性', negative: '▼ 利空' };
  const tierLabelCompact = { tier1: '官方披露 T1', tier2: '权威媒体 T2', tier3: '实时快讯 T3' };

  const defs = [];
  const ribbonPaths = [];
  const motionParticles = [];
  let linkIdx = 0;

  function buildFlows(flowList, srcMap, dstMap, srcColorMap, dstColorMap, stageTag) {
    const srcTotals = new Map();
    const dstTotals = new Map();
    for (const f of flowList) {
      srcTotals.set(f.from, (srcTotals.get(f.from) || 0) + Number(f.value || 0));
      dstTotals.set(f.to, (dstTotals.get(f.to) || 0) + Number(f.value || 0));
    }

    for (const f of flowList) {
      const sNode = srcMap.get(f.from);
      const dNode = dstMap.get(f.to);
      if (!sNode || !dNode) continue;
      const val = Number(f.value || 0);
      if (val <= 0) continue;

      const sTotal = Math.max(1, srcTotals.get(f.from) || val);
      const dTotal = Math.max(1, dstTotals.get(f.to) || val);
      const sh = Math.max(4, (val / sTotal) * sNode.h);
      const dh = Math.max(4, (val / dTotal) * dNode.h);

      const y0Top = sNode.y + sNode.outOffset;
      const y1Top = dNode.y + dNode.inOffset;
      sNode.outOffset += sh;
      dNode.inOffset += dh;

      const x0 = sNode.x + sNode.w;
      const x1 = dNode.x;
      const cpx1 = x0 + (x1 - x0) * 0.44;
      const cpx2 = x0 + (x1 - x0) * 0.56;

      const midY0 = y0Top + sh / 2;
      const midY1 = y1Top + dh / 2;
      const strokeW = Math.max(4, Math.min(sh, dh) * 0.88);
      const pathId = `${uid}-p-${++linkIdx}`;
      const gradId = `${uid}-g-${linkIdx}`;

      const cStart = srcColorMap[f.from] || 'var(--link-blue)';
      const cEnd = dstColorMap[f.to] || 'var(--neutral)';

      defs.push(`
        <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="${cStart}" stop-opacity="0.72" />
          <stop offset="100%" stop-color="${cEnd}" stop-opacity="0.78" />
        </linearGradient>
      `);

      const dStr = `M ${x0.toFixed(1)} ${midY0.toFixed(1)} C ${cpx1.toFixed(1)} ${midY0.toFixed(1)}, ${cpx2.toFixed(1)} ${midY1.toFixed(1)}, ${x1.toFixed(1)} ${midY1.toFixed(1)}`;
      const tip = `${sNode.label} → ${dNode.label}：${val} 条活跃事件`;

      ribbonPaths.push(`
        <g class="sankey-link-group" data-stage="${stageTag}">
          <title>${esc(tip)}</title>
          <path id="${pathId}" class="sankey-ribbon" d="${dStr}"
                fill="none" stroke="url(#${gradId})" stroke-width="${strokeW.toFixed(1)}"
                stroke-linecap="butt" />
          <path class="sankey-core-line" d="${dStr}"
                fill="none" stroke="${cEnd}" stroke-width="1.25" opacity="0.35" />
        </g>
      `);

      // Attach 2-3 smoothly flowing glowing particles via native SVG <animateMotion>
      const particleCount = val >= 5 ? 3 : 2;
      const baseDur = (compact ? 2.8 : 3.2) + ((linkIdx % 4) * 0.42);
      const particleR = compact ? 2.5 : 3.0;
      for (let k = 0; k < particleCount; k++) {
        const beginSec = -((baseDur / particleCount) * k + (linkIdx * 0.27)).toFixed(2);
        motionParticles.push(`
          <circle class="sankey-particle" r="${particleR}" fill="${cEnd}" filter="url(#${uid}-glow)">
            <animateMotion dur="${baseDur.toFixed(2)}s" begin="${beginSec}s" repeatCount="indefinite" keyPoints="0;1" keyTimes="0;1" calcMode="linear">
              <mpath href="#${pathId}" />
            </animateMotion>
          </circle>
        `);
      }
    }
  }

  buildFlows(tierToMarket, tierNodes, marketNodes, tierColors, marketColors, 't2m');
  buildFlows(marketToSentiment, marketNodes, sentimentNodes, marketColors, sentimentColors, 'm2s');

  const labelFontSize = compact ? 13.5 : 14;
  const headerFontSize = compact ? 12.5 : 13;

  const renderTierNodes = [...tierNodes.values()].map((n) => {
    const color = tierColors[n.id] || 'var(--neutral)';
    const lbl = compact ? (tierLabelCompact[n.id] || n.label) : n.label;
    return `
      <g class="sankey-node">
        <title>${esc(n.label)}：${n.count} 条事件</title>
        <rect x="${n.x}" y="${n.y.toFixed(1)}" width="${n.w}" height="${n.h.toFixed(1)}" rx="5" fill="${color}" />
        <text x="${n.x - 10}" y="${(n.y + n.h / 2 - 1).toFixed(1)}" text-anchor="end" dominant-baseline="middle"
              fill="var(--ink-primary)" font-size="${labelFontSize}" font-weight="600" font-family="var(--font-sans)">${esc(lbl)}</text>
        <text x="${n.x - 10}" y="${(n.y + n.h / 2 + 15).toFixed(1)}" text-anchor="end" dominant-baseline="middle"
              fill="var(--ink-muted)" font-size="12" font-family="var(--font-mono)">${n.count} 件</text>
      </g>
    `;
  }).join('');

  const renderMarketNodes = [...marketNodes.values()].map((n) => {
    const color = marketColors[n.id] || 'var(--link-blue)';
    const lbl = compact ? (marketLabelCompact[n.id] || n.label) : n.label;
    const pillW = compact ? 74 : 96;
    const pillH = 26;
    const midX = n.x + n.w / 2;
    const midY = n.y + n.h / 2;
    return `
      <g class="sankey-node sankey-node-clickable" data-sankey-market="${esc(n.id)}" role="button" tabindex="0">
        <title>点击按「${esc(n.label)}」筛选工作台热点（${n.count} 件）</title>
        <rect x="${n.x}" y="${n.y.toFixed(1)}" width="${n.w}" height="${n.h.toFixed(1)}" rx="5" fill="${color}" />
        <rect class="sankey-mid-pill" x="${(midX - pillW / 2).toFixed(1)}" y="${(midY - pillH / 2).toFixed(1)}"
              width="${pillW}" height="${pillH}" rx="13" fill="var(--bg-surface)" stroke="${color}" stroke-width="1.2" />
        <text x="${midX.toFixed(1)}" y="${(midY + 0.5).toFixed(1)}" text-anchor="middle" dominant-baseline="middle"
              fill="var(--ink-primary)" font-size="${labelFontSize - 0.5}" font-weight="700" font-family="var(--font-sans)">
          ${esc(lbl)} ${n.count}
        </text>
      </g>
    `;
  }).join('');

  const renderSentimentNodes = [...sentimentNodes.values()].map((n) => {
    const color = sentimentColors[n.id] || 'var(--neutral)';
    const lbl = compact ? (sentimentLabelCompact[n.id] || n.label) : n.label;
    const clickableAttr = n.id === 'positive' || n.id === 'negative'
      ? `data-sankey-dir="${esc(n.id)}"`
      : 'data-sankey-dir=""';
    return `
      <g class="sankey-node sankey-node-clickable" ${clickableAttr} role="button" tabindex="0">
        <title>点击筛选「${esc(n.label)}」方向热点（${n.count} 件）</title>
        <rect x="${n.x}" y="${n.y.toFixed(1)}" width="${n.w}" height="${n.h.toFixed(1)}" rx="5" fill="${color}" />
        <text x="${n.x + n.w + 10}" y="${(n.y + n.h / 2 - 1).toFixed(1)}" text-anchor="start" dominant-baseline="middle"
              fill="${color}" font-size="${labelFontSize}" font-weight="700" font-family="var(--font-sans)">${esc(lbl)}</text>
        <text x="${n.x + n.w + 10}" y="${(n.y + n.h / 2 + 15).toFixed(1)}" text-anchor="start" dominant-baseline="middle"
              fill="var(--ink-muted)" font-size="12" font-family="var(--font-mono)">${n.count} 件</text>
      </g>
    `;
  }).join('');

  return `
    <div class="sankey-wrap ${compact ? 'is-compact' : ''}">
      <svg class="sankey-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="多源金融情报跨市场与多空情绪流动桑基图">
        <defs>
          ${defs.join('')}
          <filter id="${uid}-glow" x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="2.1" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <!-- Column Headers -->
        <text x="${col1X}" y="16" text-anchor="end" fill="var(--ink-muted)" font-size="${headerFontSize}" font-weight="600" font-family="var(--font-sans)">信源等级</text>
        <text x="${col2X + nodeW / 2}" y="16" text-anchor="middle" fill="var(--ink-muted)" font-size="${headerFontSize}" font-weight="600" font-family="var(--font-sans)">跨市场分布</text>
        <text x="${col3X + nodeW}" y="16" text-anchor="start" fill="var(--ink-muted)" font-size="${headerFontSize}" font-weight="600" font-family="var(--font-sans)">多空方向</text>

        <!-- Ribbons & Animated Flowing Particles -->
        <g class="sankey-ribbons" pointer-events="none">${ribbonPaths.join('')}</g>
        <g class="sankey-particles" pointer-events="none">${motionParticles.join('')}</g>

        <!-- Column Nodes -->
        <g class="sankey-nodes">
          ${renderTierNodes}
          ${renderMarketNodes}
          ${renderSentimentNodes}
        </g>
      </svg>
    </div>
  `;
}

/* ============================================================================
   2b. mountQuantKlineCanvas(canvas, candlestickSeries, { onSelectEvent, onHoverBar })
   60fps 交互式量化情绪 K 线 + 量能柱 + 重大事件冲击波叠加图 (HiDPI Canvas)
   ============================================================================ */
export function mountQuantKlineCanvas(
  canvas,
  candlestickSeries,
  { onSelectEvent = null, onHoverBar = null } = {}
) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { destroy() {} };
  }

  const bars = Array.isArray(candlestickSeries) ? candlestickSeries : [];
  let destroyed = false;
  let rafId = null;
  let ro = null;
  const reduced = prefersReducedMotion();
  const startTs = performance.now();

  let hoverIdx = -1;
  let pointerX = -1;
  let pointerY = -1;
  let hoveredShockIdx = -1;
  let downX = 0;
  let downY = 0;
  let pointerIsDown = false;

  // Cached hitboxes rebuilt every frame for pinpoint clicks
  let barLayouts = [];
  let shockHitboxes = [];

  function extractShortShockTag(shockEvent) {
    if (!shockEvent) return '';
    let title = String(shockEvent.title || '')
      .replace(/^[【\[][^】\]]+[】\]]\s*/, '')
      .replace(/^(快讯|公告|速递|重磅|突发)[:：\s]*/i, '')
      .trim();
    // Try extracting leading entity / topic phrase before common verbs or punctuation
    const splitMatch = title.match(/^([^：:，,。；;（(]{2,12}?)(?:发布|宣布|公布|预告|获批|同比|环比|大涨|暴涨|飙升|大跌|下挫|突破|推出|落地|上调|下调|启动|签约|中标|财报|业绩|Q[1-4]|一季|半年|年报|：|:|，|,)/);
    let shortName = splitMatch ? splitMatch[1].trim() : title.slice(0, 6);
    if (shortName.length > 7) shortName = shortName.slice(0, 7);
    const arrow = shockEvent.direction === 'positive'
      ? ' ▲'
      : (shockEvent.direction === 'negative' ? ' ▼' : ' ●');
    return `${shortName}${arrow}`;
  }

  function computeSmoothCurve(pts) {
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      segs.push({
        p1,
        cp1x: p1.x + (p2.x - p0.x) / 6,
        cp1y: p1.y + (p2.y - p0.y) / 6,
        cp2x: p2.x - (p3.x - p1.x) / 6,
        cp2y: p2.y - (p3.y - p1.y) / 6,
        p2
      });
    }
    return segs;
  }

  function findHitShock(lx, ly) {
    for (let i = shockHitboxes.length - 1; i >= 0; i--) {
      const hb = shockHitboxes[i];
      if (Math.hypot(lx - hb.cx, ly - hb.cy) <= 18) return hb.barIdx;
      if (
        hb.pillRect &&
        lx >= hb.pillRect.x &&
        lx <= hb.pillRect.x + hb.pillRect.w &&
        ly >= hb.pillRect.y &&
        ly <= hb.pillRect.y + hb.pillRect.h
      ) {
        return hb.barIdx;
      }
    }
    return -1;
  }

  function findBarIndexByX(lx) {
    if (barLayouts.length === 0) return -1;
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < barLayouts.length; i++) {
      const d = Math.abs(lx - barLayouts[i].cx);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const maxSnap = Math.max(24, (barLayouts[0]?.stepW || 28) * 0.72);
    return bestDist <= maxSnap ? bestIdx : -1;
  }

  function getLocalPos(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function handlePointerMove(e) {
    const { x, y } = getLocalPos(e);
    pointerX = x;
    pointerY = y;
    const hitShock = findHitShock(x, y);
    hoveredShockIdx = hitShock;
    const nextIdx = hitShock >= 0 ? hitShock : findBarIndexByX(x);
    if (nextIdx !== hoverIdx) {
      hoverIdx = nextIdx;
      if (onHoverBar) {
        onHoverBar(hoverIdx >= 0 ? bars[hoverIdx] : null, hoverIdx);
      }
    }
    const bar = hoverIdx >= 0 ? bars[hoverIdx] : null;
    canvas.style.cursor = (hitShock >= 0 || bar?.shockEvent) ? 'pointer' : 'crosshair';
    if (reduced) drawFrame(performance.now());
  }

  function handlePointerDown(e) {
    if (e.button !== 0) return;
    const { x, y } = getLocalPos(e);
    downX = x;
    downY = y;
    pointerIsDown = true;
  }

  function handlePointerUp(e) {
    if (!pointerIsDown) return;
    pointerIsDown = false;
    const { x, y } = getLocalPos(e);
    if (Math.hypot(x - downX, y - downY) > 10) return;

    const hitShock = findHitShock(x, y);
    if (hitShock >= 0 && bars[hitShock]?.shockEvent && onSelectEvent) {
      onSelectEvent(bars[hitShock].shockEvent.id, bars[hitShock].shockEvent);
      return;
    }

    const idx = findBarIndexByX(x);
    if (idx >= 0 && bars[idx]?.shockEvent && onSelectEvent) {
      onSelectEvent(bars[idx].shockEvent.id, bars[idx].shockEvent);
    }
  }

  function handlePointerLeave() {
    pointerIsDown = false;
    pointerX = -1;
    pointerY = -1;
    hoverIdx = -1;
    hoveredShockIdx = -1;
    canvas.style.cursor = 'crosshair';
    if (onHoverBar) onHoverBar(null, -1);
    if (reduced) drawFrame(performance.now());
  }

  canvas.style.cursor = 'crosshair';
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointerleave', handlePointerLeave);

  function drawFrame(now) {
    if (destroyed || !canvas.isConnected) {
      destroy();
      return;
    }

    const { ctx, w, h } = resizeCanvasHiDpi(canvas);
    const pal = readThemePalette();
    const tSec = reduced ? 10 : (now - startTs) / 1000;

    ctx.clearRect(0, 0, w, h);

    if (bars.length === 0) {
      ctx.save();
      ctx.fillStyle = pal.inkMuted;
      ctx.font = '600 14px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('暂无量化情绪 K 线序列数据，请先载入演示样本或采集新闻', w / 2, h / 2);
      ctx.restore();
      return;
    }

    const padL = 54;
    const padR = 26;
    const padT = 40;
    const padB = 26;
    const plotW = Math.max(120, w - padL - padR);
    const availH = Math.max(120, h - padT - padB);
    const mainH = Math.round(availH * 0.72);
    const gapH = Math.max(8, Math.round(availH * 0.04));
    const volTop = padT + mainH + gapH;
    const volH = Math.max(28, availH - mainH - gapH);

    const minVal = 4;
    const maxVal = 104;
    const valToY = (v) => padT + (1 - (v - minVal) / (maxVal - minVal)) * mainH;
    const yToVal = (y) => minVal + (1 - (y - padT) / mainH) * (maxVal - minVal);

    const n = bars.length;
    const stepW = plotW / Math.max(1, n);
    const bodyW = Math.max(6, Math.min(24, stepW * 0.56));
    const maxVol = Math.max(1, ...bars.map((b) => Number(b.volume || 1)));

    // 1. Subtle background zones & horizontal reference grid (80 / 50 neutral / 20)
    ctx.save();
    const y80 = valToY(80);
    const y50 = valToY(50);
    const y20 = valToY(20);

    // Subtle bullish/bearish atmospheric bands above 50 / below 50
    const bullBand = ctx.createLinearGradient(0, padT, 0, y50);
    bullBand.addColorStop(0, rgbaFromRgb(pal.upRgb, pal.isDark ? 0.055 : 0.04));
    bullBand.addColorStop(1, rgbaFromRgb(pal.upRgb, 0));
    ctx.fillStyle = bullBand;
    ctx.fillRect(padL, padT, plotW, y50 - padT);

    const bearBand = ctx.createLinearGradient(0, y50, 0, padT + mainH);
    bearBand.addColorStop(0, rgbaFromRgb(pal.downRgb, 0));
    bearBand.addColorStop(1, rgbaFromRgb(pal.downRgb, pal.isDark ? 0.055 : 0.04));
    ctx.fillStyle = bearBand;
    ctx.fillRect(padL, y50, plotW, padT + mainH - y50);

    // Reference lines
    const gridLevels = [
      { v: 80, y: y80, label: '80', dash: [3, 5], alpha: pal.isDark ? 0.14 : 0.14 },
      { v: 50, y: y50, label: '50', dash: [6, 4], alpha: pal.isDark ? 0.28 : 0.26 },
      { v: 20, y: y20, label: '20', dash: [3, 5], alpha: pal.isDark ? 0.14 : 0.14 }
    ];
    ctx.font = '600 13px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const gl of gridLevels) {
      ctx.setLineDash(gl.dash);
      ctx.strokeStyle = pal.isDark
        ? `rgba(255, 255, 255, ${gl.alpha})`
        : `rgba(20, 20, 19, ${gl.alpha})`;
      ctx.lineWidth = gl.v === 50 ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(padL, gl.y);
      ctx.lineTo(padL + plotW, gl.y);
      ctx.stroke();

      ctx.fillStyle = gl.v === 50 ? pal.inkSecondary : pal.inkMuted;
      ctx.fillText(gl.label, padL - 8, gl.y);
    }
    ctx.setLineDash([]);

    // Neutral axis micro tag on right edge
    ctx.font = '600 13px "Inter", "PingFang SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.inkMuted;
    ctx.fillText('中性', padL + plotW + 4, y50);

    // Separator between main K-line area and volume sub-chart
    ctx.strokeStyle = pal.isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(20, 20, 19, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, volTop - gapH / 2);
    ctx.lineTo(padL + plotW, volTop - gapH / 2);
    ctx.stroke();

    ctx.font = '600 13px "Inter", "PingFang SC", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = pal.inkMuted;
    ctx.fillText('量能', padL - 8, volTop + volH * 0.52);
    ctx.restore();

    // 2. Highlight vertical band for hovered K-line
    barLayouts = [];
    const ma5Pts = [];

    for (let i = 0; i < n; i++) {
      const b = bars[i];
      const cx = padL + (i + 0.5) * stepW;
      const isUp = Number(b.close) >= Number(b.open);
      barLayouts.push({ cx, stepW, bar: b, isUp });
      ma5Pts.push({ x: cx, y: valToY(Number(b.ma5 ?? b.close)) });
    }

    if (hoverIdx >= 0 && barLayouts[hoverIdx]) {
      const hl = barLayouts[hoverIdx];
      ctx.save();
      ctx.fillStyle = pal.isDark ? 'rgba(96, 165, 250, 0.09)' : 'rgba(37, 99, 235, 0.07)';
      ctx.fillRect(hl.cx - stepW * 0.48, padT, stepW * 0.96, availH);
      ctx.restore();
    }

    // 3. Draw Volume bars (bottom 24%) & Candlesticks (top 72%) with smooth entrance growth
    for (let i = 0; i < n; i++) {
      const { cx, bar, isUp } = barLayouts[i];
      const toneRgb = isUp ? pal.upRgb : pal.downRgb;
      const isHovered = i === hoverIdx;
      const isLast = i === n - 1;

      // Smooth staggered entrance progress
      const delay = i * 0.022;
      const rawProg = reduced ? 1 : Math.max(0, Math.min(1, (tSec - delay) / 0.52));
      const grow = 1 - Math.pow(1 - rawProg, 3);

      // Volume bar
      const vRatio = Math.max(0.08, Number(bar.volume || 1) / maxVol);
      const vh = Math.max(3, vRatio * (volH - 4) * grow);
      const vy = volTop + volH - vh;
      ctx.save();
      ctx.fillStyle = rgbaFromRgb(toneRgb, isHovered ? 0.88 : (pal.isDark ? 0.42 : 0.48));
      ctx.beginPath();
      ctx.roundRect(cx - bodyW * 0.46, vy, bodyW * 0.92, vh, [3, 3, 0, 0]);
      ctx.fill();
      ctx.restore();

      // Candlestick wick & body (grow vertically from open)
      const openVal = Number(bar.open);
      const closeVal = openVal + (Number(bar.close) - openVal) * grow;
      const highVal = openVal + (Number(bar.high) - openVal) * grow;
      const lowVal = openVal + (Number(bar.low) - openVal) * grow;

      const yOpen = valToY(openVal);
      const yClose = valToY(closeVal);
      const yHigh = valToY(highVal);
      const yLow = valToY(lowVal);

      const topY = Math.min(yOpen, yClose);
      const rectH = Math.max(3, Math.abs(yClose - yOpen));

      ctx.save();
      // Subtle real-time breathing glow on the latest bar or hovered bar
      if (isHovered || (isLast && !reduced)) {
        const pulse = isHovered ? 0.36 : (0.18 + Math.sin(tSec * 3.2) * 0.11);
        ctx.shadowColor = rgbaFromRgb(toneRgb, pulse);
        ctx.shadowBlur = isHovered ? 16 : 12;
      }

      // Upper & lower wicks
      ctx.strokeStyle = rgbaFromRgb(toneRgb, isHovered ? 1 : 0.88);
      ctx.lineWidth = isHovered ? 2.1 : 1.55;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();

      // Candle body gradient
      const bodyGrad = ctx.createLinearGradient(0, topY, 0, topY + rectH);
      bodyGrad.addColorStop(0, rgbaFromRgb(toneRgb, isHovered ? 0.98 : 0.90));
      bodyGrad.addColorStop(1, rgbaFromRgb(toneRgb, isHovered ? 0.80 : (pal.isDark ? 0.62 : 0.72)));
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.roundRect(cx - bodyW / 2, topY, bodyW, rectH, 2.5);
      ctx.fill();

      ctx.lineWidth = isHovered ? 1.5 : 1;
      ctx.strokeStyle = rgbaFromRgb(toneRgb, 1);
      ctx.stroke();
      ctx.restore();

      // X-axis sparse time ticks (13px)
      const tickStep = Math.max(1, Math.ceil(n / 6));
      if (i % tickStep === 0 || i === n - 1) {
        ctx.save();
        ctx.font = '500 13px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = pal.inkMuted;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const shortTime = String(bar.label || '').slice(-5) || `#${i + 1}`;
        ctx.fillText(shortTime, cx, volTop + volH + 6);
        ctx.restore();
      }
    }

    // 4. Luminous MA5 smooth curve
    if (ma5Pts.length >= 2) {
      const segs = computeSmoothCurve(ma5Pts);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ma5Pts[0].x, ma5Pts[0].y);
      for (const s of segs) {
        ctx.bezierCurveTo(s.cp1x, s.cp1y, s.cp2x, s.cp2y, s.p2.x, s.p2.y);
      }
      ctx.strokeStyle = rgbaFromRgb(pal.amberRgb, pal.isDark ? 0.28 : 0.22);
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.strokeStyle = rgbaFromRgb(pal.amberRgb, 0.95);
      ctx.lineWidth = 2.1;
      ctx.stroke();

      // MA5 end tag
      const lastPt = ma5Pts[ma5Pts.length - 1];
      ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = pal.amber;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('MA5', Math.min(w - 30, lastPt.x + 5), lastPt.y);
      ctx.restore();
    }

    // 5. Major Shock Event Ripple Diamonds & Anti-overlap 13px Pills
    shockHitboxes = [];
    let lastTopPillRight = -999;
    let lastBotPillRight = -999;

    for (let i = 0; i < n; i++) {
      const { cx, bar } = barLayouts[i];
      if (!bar.shockEvent) continue;
      const se = bar.shockEvent;
      const isBull = se.direction === 'positive';
      const isBear = se.direction === 'negative';
      const sRgb = isBull ? pal.upRgb : (isBear ? pal.downRgb : pal.linkBlueRgb);
      const placeBelow = isBear;
      const anchorY = placeBelow
        ? Math.min(padT + mainH - 14, valToY(Number(bar.low)) + 16)
        : Math.max(padT + 14, valToY(Number(bar.high)) - 16);

      const isActive = i === hoverIdx || i === hoveredShockIdx;

      ctx.save();
      // Dual expanding breathing shockwave rings
      if (!reduced) {
        for (let rIdx = 0; rIdx < 2; rIdx++) {
          const prog = ((tSec * 0.55 + i * 0.19 + rIdx * 0.5) % 1);
          const rad = 5 + prog * (isActive ? 22 : 16);
          const alpha = (1 - prog) * (isActive ? 0.65 : 0.42);
          ctx.beginPath();
          ctx.arc(cx, anchorY, rad, 0, Math.PI * 2);
          ctx.strokeStyle = rgbaFromRgb(sRgb, alpha);
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }

      // Luminous shock diamond marker
      const dSize = isActive ? 7.2 : 5.6;
      ctx.beginPath();
      ctx.moveTo(cx, anchorY - dSize);
      ctx.lineTo(cx + dSize, anchorY);
      ctx.lineTo(cx, anchorY + dSize);
      ctx.lineTo(cx - dSize, anchorY);
      ctx.closePath();
      ctx.fillStyle = rgbaFromRgb(sRgb, 0.96);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = pal.isDark ? '#ffffff' : pal.bgSurface;
      ctx.stroke();

      // Inner bright core
      ctx.beginPath();
      ctx.arc(cx, anchorY, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();

      // Concise 13px pill label (anti-overlap check; always show when hovered)
      const tagText = extractShortShockTag(se);
      ctx.font = '600 13px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif';
      const tw = ctx.measureText(tagText).width;
      const pw = tw + 14;
      const ph = 22;
      const px = Math.max(padL + 2, Math.min(padL + plotW - pw - 2, cx - pw / 2));
      const py = placeBelow
        ? Math.min(padT + mainH - ph - 2, anchorY + 10)
        : Math.max(padT + 2, anchorY - ph - 10);

      let canDrawPill = isActive;
      if (!canDrawPill) {
        if (placeBelow) {
          if (px > lastBotPillRight + 6) {
            canDrawPill = true;
            lastBotPillRight = px + pw;
          }
        } else if (px > lastTopPillRight + 6) {
          canDrawPill = true;
          lastTopPillRight = px + pw;
        }
      }

      let pillRect = null;
      if (canDrawPill) {
        pillRect = { x: px, y: py, w: pw, h: ph };
        ctx.fillStyle = pal.isDark ? 'rgba(10, 13, 21, 0.88)' : 'rgba(255, 255, 255, 0.94)';
        ctx.strokeStyle = rgbaFromRgb(sRgb, isActive ? 0.95 : 0.58);
        ctx.lineWidth = isActive ? 1.5 : 1;
        ctx.beginPath();
        ctx.roundRect(px, py, pw, ph, 11);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isActive ? pal.inkPrimary : rgbaFromRgb(sRgb, 1);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tagText, px + pw / 2, py + ph / 2 + 0.5);
      }

      shockHitboxes.push({ barIdx: i, cx, cy: anchorY, pillRect });
      ctx.restore();
    }

    // 6. Interactive Crosshair HUD
    if (hoverIdx >= 0 && barLayouts[hoverIdx]) {
      const hl = barLayouts[hoverIdx];
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = pal.isDark ? 'rgba(255, 255, 255, 0.34)' : 'rgba(20, 20, 19, 0.32)';
      ctx.lineWidth = 1;

      // Vertical crosshair
      ctx.beginPath();
      ctx.moveTo(hl.cx, padT);
      ctx.lineTo(hl.cx, volTop + volH);
      ctx.stroke();

      // Horizontal crosshair inside main area
      if (pointerY >= padT && pointerY <= padT + mainH) {
        ctx.beginPath();
        ctx.moveTo(padL, pointerY);
        ctx.lineTo(padL + plotW, pointerY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Y-axis value pill
        const curVal = Math.max(0, Math.min(100, yToVal(pointerY))).toFixed(1);
        ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
        const vyW = 46;
        const vyH = 22;
        ctx.fillStyle = pal.isDark ? '#1e293b' : '#141413';
        ctx.beginPath();
        ctx.roundRect(4, pointerY - vyH / 2, vyW, vyH, 6);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(curVal, 4 + vyW / 2, pointerY + 0.5);
      }
      ctx.setLineDash([]);

      // X-axis time pill
      const timeText = String(hl.bar.label || '');
      ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
      const txW = ctx.measureText(timeText).width + 16;
      const txX = Math.max(padL, Math.min(padL + plotW - txW, hl.cx - txW / 2));
      ctx.fillStyle = pal.isDark ? '#1e293b' : '#141413';
      ctx.beginPath();
      ctx.roundRect(txX, volTop + volH + 2, txW, 22, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(timeText, txX + txW / 2, volTop + volH + 13.5);
      ctx.restore();
    }

    // 7. Top Live OHLC + MA5 + Shock Catalyst HUD Bar (always >= 13px)
    const hudBar = hoverIdx >= 0 ? bars[hoverIdx] : bars[bars.length - 1];
    if (hudBar) {
      const isUp = Number(hudBar.close) >= Number(hudBar.open);
      const toneColor = isUp ? pal.up : pal.down;
      ctx.save();
      ctx.font = '600 13px "JetBrains Mono", Consolas, monospace';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      let curX = padL;
      const hudY = 18;
      const segments = [
        { text: `${hudBar.label || '--'}`, color: pal.inkSecondary },
        { text: `开 ${Number(hudBar.open).toFixed(1)}`, color: pal.inkPrimary },
        { text: `高 ${Number(hudBar.high).toFixed(1)}`, color: pal.up },
        { text: `低 ${Number(hudBar.low).toFixed(1)}`, color: pal.down },
        { text: `收 ${Number(hudBar.close).toFixed(1)}`, color: toneColor },
        { text: `MA5 ${Number(hudBar.ma5).toFixed(1)}`, color: pal.amber },
        { text: `量 ${hudBar.volume}`, color: pal.inkSecondary }
      ];

      for (const seg of segments) {
        if (curX > w - 160) break;
        ctx.fillStyle = seg.color;
        ctx.fillText(seg.text, curX, hudY);
        curX += ctx.measureText(seg.text).width + 13;
      }

      // If hovered/latest bar has shockEvent, show crisp clickable prompt on right side of HUD
      if (hudBar.shockEvent && curX < w - 120) {
        const se = hudBar.shockEvent;
        const maxChars = Math.max(10, Math.floor((w - padR - curX - 96) / 13));
        const clipped = se.title.length > maxChars ? `${se.title.slice(0, maxChars)}…` : se.title;
        const shockStr = `⚡ ${clipped}（点击查看证据链 →）`;
        ctx.font = '600 13px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif';
        const sw = Math.min(w - padR - curX, ctx.measureText(shockStr).width + 18);
        const sx = w - padR - sw;
        const sRgb = se.direction === 'positive'
          ? pal.upRgb
          : (se.direction === 'negative' ? pal.downRgb : pal.linkBlueRgb);
        ctx.fillStyle = rgbaFromRgb(sRgb, pal.isDark ? 0.18 : 0.12);
        ctx.strokeStyle = rgbaFromRgb(sRgb, 0.55);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(sx, 6, sw, 24, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = pal.inkPrimary;
        ctx.textAlign = 'center';
        ctx.fillText(shockStr, sx + sw / 2, hudY + 0.5, sw - 12);
      }
      ctx.restore();
    }

    if (!reduced) {
      rafId = requestAnimationFrame(drawFrame);
    }
  }

  function destroy() {
    destroyed = true;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    canvas.removeEventListener('pointermove', handlePointerMove);
    canvas.removeEventListener('pointerdown', handlePointerDown);
    canvas.removeEventListener('pointerup', handlePointerUp);
    canvas.removeEventListener('pointerleave', handlePointerLeave);
  }

  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => {
      if (!destroyed && reduced) drawFrame(performance.now());
    });
    ro.observe(canvas);
  }

  rafId = requestAnimationFrame(drawFrame);
  return { destroy };
}

/* ============================================================================
   3. mountConstellationCanvas(canvas, constellation, options)
   360° 全息旋转雷达扫描星云图：同心极坐标轨道 + 扫描光扇 + 扫过脉冲 + 滚轮缩放 + 搜索高亮
   ============================================================================ */
export function mountConstellationCanvas(
  canvas,
  constellation,
  { onSelectNode = null, onHoverNode = null, watchOnly = false, highlightQuery = '' } = {}
) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return {
      destroy() {},
      resetLayout() {},
      zoomIn() {},
      zoomOut() {},
      resetZoom() {},
      setHighlightQuery() {},
      getZoom() { return 1; }
    };
  }

  const rawNodes = Array.isArray(constellation?.nodes) ? constellation.nodes : [];
  const rawEdges = Array.isArray(constellation?.edges) ? constellation.edges : [];

  // Optional watchlist-centric filter: keep watchlist entities + their 1-hop neighbors
  let activeNodesRaw = rawNodes;
  if (watchOnly) {
    const watchSet = new Set(rawNodes.filter((n) => n.inWatchlist).map((n) => n.id));
    if (watchSet.size > 0) {
      const keepIds = new Set(watchSet);
      for (const e of rawEdges) {
        if (watchSet.has(e.source)) keepIds.add(e.target);
        if (watchSet.has(e.target)) keepIds.add(e.source);
      }
      activeNodesRaw = rawNodes.filter((n) => keepIds.has(n.id));
    }
  }

  const nodeIdSet = new Set(activeNodesRaw.map((n) => n.id));
  const activeEdgesRaw = rawEdges.filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target));

  let destroyed = false;
  let rafId = null;
  let ro = null;
  let width = 760;
  let height = 520;
  const reduced = prefersReducedMotion();

  // Zoom state (0.75x - 1.8x) with smooth interpolation
  const MIN_ZOOM = 0.75;
  const MAX_ZOOM = 1.8;
  let zoom = 1;
  let targetZoom = 1;

  // Search highlight state
  let currentQuery = '';
  let matchedIds = new Set();
  let matchedNeighbors = new Set();

  // Build adjacency map for fast hover & search neighborhood highlighting
  const adjacency = new Map();
  for (const n of activeNodesRaw) adjacency.set(n.id, new Set([n.id]));
  for (const e of activeEdgesRaw) {
    adjacency.get(e.source)?.add(e.target);
    adjacency.get(e.target)?.add(e.source);
  }

  function recomputeSearchMatches(q) {
    currentQuery = String(q || '').trim().toLowerCase();
    matchedIds = new Set();
    matchedNeighbors = new Set();
    if (!currentQuery) return;
    for (const n of activeNodesRaw) {
      const hay = `${n.name || ''} ${n.code || ''} ${n.industry || ''} ${n.market || ''}`.toLowerCase();
      if (hay.includes(currentQuery)) {
        matchedIds.add(n.id);
        matchedNeighbors.add(n.id);
        const nbrs = adjacency.get(n.id);
        if (nbrs) {
          for (const id of nbrs) matchedNeighbors.add(id);
        }
      }
    }
  }

  recomputeSearchMatches(highlightQuery);

  const simNodes = [];
  const simNodeById = new Map();
  const simEdges = [];

  function initLayout() {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(320, Math.round(rect.width || canvas.clientWidth || 760));
    height = Math.max(320, Math.round(rect.height || canvas.clientHeight || 520));
    const cx = width / 2;
    const cy = height / 2;
    const rx = Math.max(130, width * 0.43);
    const ry = Math.max(120, height * 0.41);
    const goldenAngle = 2.399963229728653;

    simNodes.length = 0;
    simNodeById.clear();

    activeNodesRaw.forEach((n, idx) => {
      const hot = Math.max(35, Math.min(100, Number(n.hotScore || 55)));
      const radius = 9 + ((hot - 35) / 65) * 8.5; // 9px ~ 17.5px glowing orbs
      const ringFrac = activeNodesRaw.length > 1 ? Math.sqrt((idx + 0.5) / activeNodesRaw.length) : 0;
      const angle = idx * goldenAngle;
      const x = cx + Math.cos(angle) * rx * ringFrac;
      const y = cy + Math.sin(angle) * ry * ringFrac;

      const node = {
        ...n,
        radius,
        x,
        y,
        vx: 0,
        vy: 0,
        phase: (idx * 1.37) % (Math.PI * 2),
        _labelW: Math.max(46, Math.min(118, String(n.name || '').slice(0, 8).length * 13 + 16))
      };
      simNodes.push(node);
      simNodeById.set(node.id, node);
    });

    simEdges.length = 0;
    activeEdgesRaw.forEach((e, idx) => {
      const a = simNodeById.get(e.source);
      const b = simNodeById.get(e.target);
      if (!a || !b) return;
      simEdges.push({
        ...e,
        a,
        b,
        speed: 0.19 + (idx % 5) * 0.035,
        phase: (idx * 0.29) % 1
      });
    });

    // Warm-up physics steps so the first frame already looks balanced and non-overlapping
    for (let step = 0; step < 44; step++) {
      stepPhysics(0.85);
    }
  }

  let hoveredNode = null;
  let draggedNode = null;
  let pointerDownNode = null;
  let downX = 0;
  let downY = 0;
  let movedDuringDrag = false;

  function stepPhysics(cooling = 1) {
    const cx = width / 2;
    const cy = height / 2;
    const count = simNodes.length;
    if (count === 0) return;

    // 1. Coulomb repulsion between all node pairs (airy anti-overlap layout for up to 32 nodes)
    const repulseK = count > 22 ? 17000 : (count > 16 ? 15000 : 18500);
    for (let i = 0; i < count; i++) {
      const ni = simNodes[i];
      for (let j = i + 1; j < count; j++) {
        const nj = simNodes[j];
        let dx = nj.x - ni.x;
        let dy = nj.y - ni.y;
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = (Math.random() - 0.5) * 2;
          dy = (Math.random() - 0.5) * 2;
          distSq = 4;
        }
        const dist = Math.sqrt(distSq);
        const minDist = ni.radius + nj.radius + 64;
        let force = repulseK / distSq;
        if (dist < minDist) {
          force += (minDist - dist) * 0.48;
        }
        const fx = (dx / dist) * force * cooling;
        const fy = (dy / dist) * force * cooling;
        if (ni !== draggedNode) { ni.vx -= fx * 0.062; ni.vy -= fy * 0.062; }
        if (nj !== draggedNode) { nj.vx += fx * 0.062; nj.vy += fy * 0.062; }
      }
    }

    // 2. Spring attraction along edges
    for (const edge of simEdges) {
      const { a, b } = edge;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const idealLen = edge.rel_type === 'co_event' ? 192 : 154;
      const k = (edge.rel_type === 'co_event' ? 0.0085 : 0.0155) * Number(edge.strength || 0.8);
      const disp = dist - idealLen;
      const fx = (dx / dist) * disp * k * cooling;
      const fy = (dy / dist) * disp * k * cooling;
      if (a !== draggedNode) { a.vx += fx; a.vy += fy; }
      if (b !== draggedNode) { b.vx -= fx; b.vy -= fy; }
    }

    // 3. Gentle center gravity + soft boundary padding + velocity damping
    const padX = 58;
    const padT = 38;
    const padB = 58;
    for (const n of simNodes) {
      if (n === draggedNode) {
        n.vx = 0;
        n.vy = 0;
        continue;
      }
      const gx = (cx - n.x) * 0.0015;
      const gy = (cy - n.y) * 0.0021;
      n.vx = (n.vx + gx) * 0.86;
      n.vy = (n.vy + gy) * 0.86;

      // Speed clamp for smooth organic feel
      const speed = Math.hypot(n.vx, n.vy);
      if (speed > 7) {
        n.vx = (n.vx / speed) * 7;
        n.vy = (n.vy / speed) * 7;
      }

      n.x += n.vx;
      n.y += n.vy;

      // Soft boundary walls
      if (n.x < padX) { n.x = padX; n.vx *= -0.4; }
      else if (n.x > width - padX) { n.x = width - padX; n.vx *= -0.4; }
      if (n.y < padT) { n.y = padT; n.vy *= -0.4; }
      else if (n.y > height - padB) { n.y = height - padB; n.vy *= -0.4; }
    }
  }

  function nodeRgbFor(node, pal) {
    if (node.direction === 'positive') return pal.upRgb;
    if (node.direction === 'negative') return pal.downRgb;
    return pal.linkBlueRgb;
  }

  function toScreen(wx, wy) {
    const cx = width / 2;
    const cy = height / 2;
    return {
      x: cx + (wx - cx) * zoom,
      y: cy + (wy - cy) * zoom
    };
  }

  function toWorld(sx, sy) {
    const cx = width / 2;
    const cy = height / 2;
    return {
      x: cx + (sx - cx) / zoom,
      y: cy + (sy - cy) / zoom
    };
  }

  function hitTestNode(localX, localY) {
    const { x: wx, y: wy } = toWorld(localX, localY);
    const padTol = 11 / Math.max(0.75, zoom);
    for (let i = simNodes.length - 1; i >= 0; i--) {
      const n = simNodes[i];
      const d = Math.hypot(wx - n.x, wy - n.y);
      if (d <= n.radius + padTol) return n;
      // Also allow clicking directly on the node's crisp label capsule beneath the orb
      const pillW = (n._labelW || 68) / Math.max(0.85, zoom);
      const pillTop = n.y + n.radius + (n.inWatchlist ? 5 : 3);
      const pillBot = pillTop + 26 / Math.max(0.85, zoom);
      if (
        Math.abs(wx - n.x) <= pillW * 0.55 &&
        wy >= pillTop &&
        wy <= pillBot
      ) {
        return n;
      }
    }
    return null;
  }

  function getLocalCoords(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      rect
    };
  }

  function handlePointerMove(e) {
    const { x, y } = getLocalCoords(e);
    if (draggedNode) {
      if (Math.hypot(x - downX, y - downY) > 8) movedDuringDrag = true;
      const wPos = toWorld(x, y);
      draggedNode.x = Math.max(46, Math.min(width - 46, wPos.x));
      draggedNode.y = Math.max(36, Math.min(height - 46, wPos.y));
      draggedNode.vx = 0;
      draggedNode.vy = 0;
      if (onHoverNode) onHoverNode(draggedNode, { x, y, width, height });
      return;
    }

    const hit = hitTestNode(x, y);
    if (hit !== hoveredNode) {
      hoveredNode = hit;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
    }
    if (onHoverNode) {
      onHoverNode(hit, { x, y, width, height });
    }
  }

  function handlePointerDown(e) {
    if (e.button !== 0) return;
    const { x, y } = getLocalCoords(e);
    const hit = hitTestNode(x, y);
    if (!hit) return;
    pointerDownNode = hit;
    draggedNode = hit;
    downX = x;
    downY = y;
    movedDuringDrag = false;
    canvas.style.cursor = 'grabbing';
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  function handlePointerUp(e) {
    if (draggedNode) {
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    const clicked = pointerDownNode && !movedDuringDrag ? pointerDownNode : null;
    draggedNode = null;
    pointerDownNode = null;
    canvas.style.cursor = hoveredNode ? 'pointer' : 'grab';
    if (clicked && onSelectNode) {
      onSelectNode(clicked);
    }
  }

  function handlePointerLeave() {
    if (!draggedNode) {
      hoveredNode = null;
      canvas.style.cursor = 'grab';
      if (onHoverNode) onHoverNode(null, null);
    }
  }

  function handleWheel(e) {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    targetZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((targetZoom * factor).toFixed(3))));
    if (reduced) {
      zoom = targetZoom;
      drawFrame(performance.now());
    }
  }

  canvas.style.cursor = 'grab';
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointercancel', handlePointerUp);
  canvas.addEventListener('pointerleave', handlePointerLeave);
  canvas.addEventListener('wheel', handleWheel, { passive: false });

  const startTs = performance.now();

  function drawFrame(now) {
    if (destroyed || !canvas.isConnected) {
      destroy();
      return;
    }

    const { ctx, w, h } = resizeCanvasHiDpi(canvas);
    width = w;
    height = h;
    const pal = readThemePalette();
    const tSec = reduced ? 0 : (now - startTs) / 1000;

    // Smooth zoom interpolation
    if (Math.abs(targetZoom - zoom) > 0.002) {
      zoom += (targetZoom - zoom) * 0.16;
    } else {
      zoom = targetZoom;
    }

    if (!reduced) {
      stepPhysics(1);
    }

    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const radarR = Math.min(w, h) * 0.46;
    const sweepAngle = reduced ? -Math.PI / 4 : ((tSec * 0.42) % (Math.PI * 2));

    // =========================================================================
    // 0. 360° Holographic Polar Coordinate Rings & Rotating Radar Sweep Beam
    // =========================================================================
    ctx.save();
    const ringStroke = pal.isDark ? 'rgba(96, 165, 250, 0.11)' : 'rgba(37, 99, 235, 0.11)';
    const axisStroke = pal.isDark ? 'rgba(255, 255, 255, 0.055)' : 'rgba(20, 20, 19, 0.06)';

    // Concentric polar orbit rings
    [0.24, 0.48, 0.72, 0.96].forEach((f, idx) => {
      ctx.beginPath();
      ctx.arc(cx, cy, radarR * f, 0, Math.PI * 2);
      ctx.strokeStyle = idx === 3 ? ringStroke : axisStroke;
      ctx.lineWidth = idx === 3 ? 1.2 : 1;
      if (idx === 1 || idx === 2) ctx.setLineDash([4, 6]);
      else ctx.setLineDash([]);
      ctx.stroke();
    });
    ctx.setLineDash([]);

    // Subtle polar crosshair axes & 12 clock-face degree ticks
    ctx.strokeStyle = axisStroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - radarR * 0.98, cy);
    ctx.lineTo(cx + radarR * 0.98, cy);
    ctx.moveTo(cx, cy - radarR * 0.98);
    ctx.lineTo(cx, cy + radarR * 0.98);
    ctx.stroke();

    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      const rIn = radarR * (deg % 90 === 0 ? 0.91 : 0.94);
      const rOut = radarR * 0.98;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(rad) * rIn, cy + Math.sin(rad) * rIn);
      ctx.lineTo(cx + Math.cos(rad) * rOut, cy + Math.sin(rad) * rOut);
      ctx.strokeStyle = pal.isDark ? 'rgba(96, 165, 250, 0.22)' : 'rgba(37, 99, 235, 0.20)';
      ctx.stroke();
    }

    // Smooth 360° rotating translucent radar sweep cone (layered slices for universal browser support)
    if (!reduced) {
      const sweepSpan = 0.72; // ~41 degrees beam width
      const slices = 18;
      const sliceAngle = sweepSpan / slices;
      for (let s = 0; s < slices; s++) {
        const a0 = sweepAngle - (slices - s) * sliceAngle;
        const a1 = a0 + sliceAngle + 0.008;
        const frac = (s + 1) / slices;
        const alpha = Math.pow(frac, 2.2) * (pal.isDark ? 0.14 : 0.09);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radarR * 0.96, a0, a1);
        ctx.closePath();
        ctx.fillStyle = rgbaFromRgb(pal.linkBlueRgb, alpha);
        ctx.fill();
      }

      // Crisp leading-edge holographic laser beam
      const lx = cx + Math.cos(sweepAngle) * radarR * 0.96;
      const ly = cy + Math.sin(sweepAngle) * radarR * 0.96;
      const beamGrad = ctx.createLinearGradient(cx, cy, lx, ly);
      beamGrad.addColorStop(0, rgbaFromRgb(pal.linkBlueRgb, 0.08));
      beamGrad.addColorStop(0.65, rgbaFromRgb(pal.linkBlueRgb, pal.isDark ? 0.48 : 0.34));
      beamGrad.addColorStop(1, rgbaFromRgb(pal.linkBlueRgb, pal.isDark ? 0.85 : 0.62));
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(lx, ly);
      ctx.strokeStyle = beamGrad;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.restore();

    if (simNodes.length === 0) {
      ctx.save();
      ctx.fillStyle = pal.inkMuted;
      ctx.font = '600 14.5px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('暂无产业链星云节点数据，请先导入演示样本或采集新闻', cx, cy);
      ctx.restore();
      return;
    }

    const focusNode = draggedNode || hoveredNode;
    const focusNeighbors = focusNode ? (adjacency.get(focusNode.id) || new Set([focusNode.id])) : null;
    const hasSearchFilter = Boolean(currentQuery && matchedIds.size > 0);

    // Pre-compute zoomed screen positions for each node
    const screenPos = new Map();
    for (const n of simNodes) {
      const wx = n.x + (reduced || n === draggedNode ? 0 : Math.sin(tSec * 1.05 + n.phase) * 1.4);
      const wy = n.y + (reduced || n === draggedNode ? 0 : Math.cos(tSec * 0.88 + n.phase) * 1.4);
      const sp = toScreen(wx, wy);

      // Compute instantaneous radar sweep pulse when the beam passes over this node
      let sweepGlow = 0;
      if (!reduced) {
        const nodeAngle = Math.atan2(sp.y - cy, sp.x - cx);
        let diff = (sweepAngle - nodeAngle) % (Math.PI * 2);
        if (diff < 0) diff += Math.PI * 2;
        if (diff < 0.62) {
          sweepGlow = Math.pow(1 - diff / 0.62, 2.1);
        }
      }
      screenPos.set(n.id, { x: sp.x, y: sp.y, sweepGlow });
    }

    // 1. Draw supply-chain & co-event edges + flowing light beam particles
    for (const edge of simEdges) {
      const { a, b } = edge;
      const pa = screenPos.get(a.id);
      const pb = screenPos.get(b.id);
      if (!pa || !pb) continue;

      const hoverHit = focusNode && (a.id === focusNode.id || b.id === focusNode.id);
      const searchHit = hasSearchFilter && (matchedIds.has(a.id) || matchedIds.has(b.id));
      const isHighlight = Boolean(hoverHit || searchHit);
      const isDimmed = Boolean((focusNode && !hoverHit) || (!focusNode && hasSearchFilter && !searchHit));

      const toneRgb = edge.rel_type === 'competitor'
        ? pal.amberRgb
        : (edge.rel_type === 'co_event' ? pal.neutralRgb : pal.linkBlueRgb);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      if (edge.rel_type === 'competitor') {
        ctx.setLineDash([5, 5]);
      } else if (edge.rel_type === 'co_event') {
        ctx.setLineDash([2, 4]);
      }
      const baseAlpha = edge.rel_type === 'co_event'
        ? (pal.isDark ? 0.16 : 0.15)
        : (pal.isDark ? 0.32 : 0.28);
      ctx.strokeStyle = rgbaFromRgb(toneRgb, isHighlight ? 0.88 : (isDimmed ? 0.06 : baseAlpha));
      ctx.lineWidth = isHighlight ? 2.2 : (edge.rel_type === 'co_event' ? 1 : 1.45);
      ctx.stroke();
      ctx.setLineDash([]);

      // Show relationship label on highlighted edges (13px crisp capsule)
      if (isHighlight && edge.label) {
        const mx = (pa.x + pb.x) / 2;
        const my = (pa.y + pb.y) / 2;
        ctx.font = '600 13px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif';
        const tw = ctx.measureText(edge.label).width;
        const pw = tw + 14;
        const ph = 22;
        ctx.fillStyle = pal.isDark ? 'rgba(10, 14, 24, 0.92)' : 'rgba(255, 255, 255, 0.95)';
        ctx.strokeStyle = rgbaFromRgb(toneRgb, 0.65);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(mx - pw / 2, my - ph / 2, pw, ph, 11);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = pal.inkPrimary;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(edge.label, mx, my + 0.5);
      }

      // Flowing glowing signal particle along the edge direction
      if (!isDimmed && !reduced) {
        const prog = (tSec * edge.speed + edge.phase) % 1;
        const px = pa.x + (pb.x - pa.x) * prog;
        const py = pa.y + (pb.y - pa.y) * prog;
        const beamR = isHighlight ? 3.2 : (edge.rel_type === 'co_event' ? 1.8 : 2.3);
        const halo = ctx.createRadialGradient(px, py, 0.4, px, py, beamR * 3.1);
        halo.addColorStop(0, rgbaFromRgb(toneRgb, isHighlight ? 0.95 : 0.72));
        halo.addColorStop(1, rgbaFromRgb(toneRgb, 0));
        ctx.beginPath();
        ctx.arc(px, py, beamR * 3.1, 0, Math.PI * 2);
        ctx.fillStyle = halo;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(px, py, beamR * 0.65, 0, Math.PI * 2);
        ctx.fillStyle = pal.isDark ? '#ffffff' : rgbaFromRgb(toneRgb, 1);
        ctx.fill();
      }
      ctx.restore();
    }

    // 2. Draw constellation glowing spheres, radar sweep pulses & crisp 13px capsule labels
    for (const n of simNodes) {
      const sp = screenPos.get(n.id);
      if (!sp) continue;
      const nx = sp.x;
      const ny = sp.y;
      const sweepGlow = sp.sweepGlow;

      const isFocused = Boolean(focusNode && n.id === focusNode.id);
      const isSearchTarget = hasSearchFilter && matchedIds.has(n.id);
      const isVisibleByFocus = focusNeighbors ? focusNeighbors.has(n.id) : true;
      const isVisibleBySearch = hasSearchFilter ? matchedNeighbors.has(n.id) : true;

      let alphaScale = 1;
      if (focusNode) {
        alphaScale = isVisibleByFocus ? 1 : 0.20;
      } else if (hasSearchFilter) {
        alphaScale = isVisibleBySearch ? 1 : 0.16;
      }

      const rgb = nodeRgbFor(n, pal);
      const scaledR = n.radius * Math.max(0.84, Math.min(1.28, zoom));
      const r = (isFocused || isSearchTarget) ? scaledR * 1.18 : scaledR;

      ctx.save();
      ctx.globalAlpha = alphaScale;

      // Instantaneous holographic radar sweep flash ring when beam sweeps across node
      if (sweepGlow > 0.04) {
        const flashR = r + (1 - sweepGlow) * 26 + 4;
        ctx.beginPath();
        ctx.arc(nx, ny, flashR, 0, Math.PI * 2);
        ctx.strokeStyle = rgbaFromRgb(pal.linkBlueRgb, sweepGlow * 0.78);
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      // Search match precision target reticle
      if (isSearchTarget) {
        const reticleR = r + 9 + (reduced ? 0 : Math.sin(tSec * 4.5) * 2);
        ctx.beginPath();
        ctx.arc(nx, ny, reticleR, 0, Math.PI * 2);
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = rgbaFromRgb(pal.amberRgb, 0.95);
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Expanding organic breathing ripple ring for hot/watchlist/focused nodes
      if (!reduced && (n.hotScore >= 68 || n.inWatchlist || isFocused)) {
        const rippleProg = ((tSec * 0.42 + n.phase * 0.35) % 1);
        const rippleR = r + rippleProg * (isFocused ? 24 : 16);
        const rippleAlpha = (1 - rippleProg) * (isFocused ? 0.55 : 0.30);
        ctx.beginPath();
        ctx.arc(nx, ny, rippleR, 0, Math.PI * 2);
        ctx.strokeStyle = rgbaFromRgb(rgb, rippleAlpha);
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      // Soft outer nebula aura (intensified on radar sweep pass)
      const auraR = r * (isFocused || isSearchTarget ? 2.55 : (1.95 + sweepGlow * 0.65));
      const aura = ctx.createRadialGradient(nx, ny, r * 0.25, nx, ny, auraR);
      const auraBoost = sweepGlow * 0.28;
      aura.addColorStop(0, rgbaFromRgb(rgb, Math.min(0.85, (pal.isDark ? 0.44 : 0.28) + auraBoost)));
      aura.addColorStop(0.55, rgbaFromRgb(rgb, (pal.isDark ? 0.14 : 0.08) + auraBoost * 0.35));
      aura.addColorStop(1, rgbaFromRgb(rgb, 0));
      ctx.beginPath();
      ctx.arc(nx, ny, auraR, 0, Math.PI * 2);
      ctx.fillStyle = aura;
      ctx.fill();

      // Core glossy mineral sphere
      const sphereGrad = ctx.createRadialGradient(nx - r * 0.32, ny - r * 0.32, r * 0.12, nx, ny, r);
      sphereGrad.addColorStop(0, pal.isDark ? 'rgba(255, 255, 255, 0.95)' : '#ffffff');
      sphereGrad.addColorStop(0.32, rgbaFromRgb(rgb, 0.96));
      sphereGrad.addColorStop(1, rgbaFromRgb(rgb, pal.isDark ? 0.58 : 0.82));
      ctx.beginPath();
      ctx.arc(nx, ny, r, 0, Math.PI * 2);
      ctx.fillStyle = sphereGrad;
      ctx.fill();

      // Fine specular rim
      ctx.strokeStyle = (isFocused || isSearchTarget || sweepGlow > 0.45)
        ? (pal.isDark ? '#ffffff' : pal.inkPrimary)
        : rgbaFromRgb(rgb, 0.9);
      ctx.lineWidth = (isFocused || isSearchTarget) ? 2.1 : 1.15;
      ctx.stroke();

      // Delicate gold outer halo ring for watchlist entities
      if (n.inWatchlist) {
        ctx.beginPath();
        ctx.arc(nx, ny, r + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = rgbaFromRgb(pal.amberRgb, 0.94);
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      // Crisp 13px Chinese entity label inside dark/light rounded capsule to prevent line ghosting
      const label = String(n.name || '').slice(0, 8);
      ctx.font = `${isFocused || isSearchTarget || n.inWatchlist ? '700' : '600'} 13px "Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", sans-serif`;
      const tw = ctx.measureText(label).width;
      const pillW = tw + 14;
      const pillH = 22;
      n._labelW = pillW;
      const labelY = ny + r + (n.inWatchlist ? 7 : 5);

      ctx.fillStyle = pal.isDark
        ? (isFocused || isSearchTarget ? 'rgba(14, 20, 34, 0.95)' : 'rgba(8, 12, 20, 0.84)')
        : (isFocused || isSearchTarget ? 'rgba(255, 255, 255, 0.98)' : 'rgba(255, 255, 255, 0.90)');
      ctx.strokeStyle = isSearchTarget
        ? rgbaFromRgb(pal.amberRgb, 0.85)
        : (isFocused ? rgbaFromRgb(rgb, 0.8) : (pal.isDark ? 'rgba(255,255,255,0.12)' : 'rgba(20,20,19,0.12)'));
      ctx.lineWidth = (isFocused || isSearchTarget) ? 1.3 : 0.9;
      ctx.beginPath();
      ctx.roundRect(nx - pillW / 2, labelY, pillW, pillH, 11);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = (isFocused || isSearchTarget) ? pal.inkPrimary : (pal.isDark ? '#f1f5fb' : '#141413');
      ctx.fillText(label, nx, labelY + pillH / 2 + 0.5);

      ctx.restore();
    }

    // 3. Top-right subtle zoom indicator when zoomed
    if (Math.abs(zoom - 1) > 0.03) {
      ctx.save();
      const zText = `${Math.round(zoom * 100)}%`;
      ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
      const zw = ctx.measureText(zText).width + 16;
      ctx.fillStyle = pal.isDark ? 'rgba(12, 16, 26, 0.84)' : 'rgba(255, 255, 255, 0.90)';
      ctx.strokeStyle = pal.hairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(w - zw - 14, 14, zw, 24, 12);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.inkSecondary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(zText, w - zw / 2 - 14, 26.5);
      ctx.restore();
    }

    // 4. Search empty-match gentle banner inside canvas
    if (currentQuery && matchedIds.size === 0) {
      ctx.save();
      const msg = `未在当前星云图中找到「${currentQuery.slice(0, 14)}」`;
      ctx.font = '600 13px "Inter", "PingFang SC", sans-serif';
      const mw = ctx.measureText(msg).width + 24;
      ctx.fillStyle = pal.isDark ? 'rgba(14, 18, 28, 0.92)' : 'rgba(255, 255, 255, 0.95)';
      ctx.strokeStyle = rgbaFromRgb(pal.amberRgb, 0.55);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(cx - mw / 2, 16, mw, 28, 14);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.amber;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg, cx, 30.5);
      ctx.restore();
    }

    if (!reduced) {
      rafId = requestAnimationFrame(drawFrame);
    }
  }

  function destroy() {
    destroyed = true;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    canvas.removeEventListener('pointermove', handlePointerMove);
    canvas.removeEventListener('pointerdown', handlePointerDown);
    canvas.removeEventListener('pointerup', handlePointerUp);
    canvas.removeEventListener('pointercancel', handlePointerUp);
    canvas.removeEventListener('pointerleave', handlePointerLeave);
    canvas.removeEventListener('wheel', handleWheel);
  }

  function resetLayout() {
    targetZoom = 1;
    zoom = 1;
    initLayout();
    if (reduced) drawFrame(performance.now());
  }

  function zoomIn() {
    targetZoom = Math.min(MAX_ZOOM, Number((targetZoom * 1.18).toFixed(3)));
    if (reduced) { zoom = targetZoom; drawFrame(performance.now()); }
  }

  function zoomOut() {
    targetZoom = Math.max(MIN_ZOOM, Number((targetZoom / 1.18).toFixed(3)));
    if (reduced) { zoom = targetZoom; drawFrame(performance.now()); }
  }

  function resetZoom() {
    targetZoom = 1;
    if (reduced) { zoom = 1; drawFrame(performance.now()); }
  }

  function setHighlightQuery(q) {
    recomputeSearchMatches(q);
    if (reduced) drawFrame(performance.now());
  }

  function getZoom() {
    return zoom;
  }

  initLayout();
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => {
      if (!destroyed && reduced) drawFrame(performance.now());
    });
    ro.observe(canvas);
  }
  rafId = requestAnimationFrame(drawFrame);

  return { destroy, resetLayout, zoomIn, zoomOut, resetZoom, setHighlightQuery, getZoom };
}

/* ============================================================================
   4. renderSectorHeatmap(heatmap)
   Finviz 风格交互式 16 大行业赛道多空热力矩阵 + 内嵌发光迷你 SVG 趋势折线
   ============================================================================ */
let sparklineUidCounter = 0;

function renderMiniSparklineSvg(points, tone) {
  const arr = Array.isArray(points) && points.length >= 2
    ? points.map((v) => Number(v || 50))
    : [46, 50, 48, 54, 52, 56, 58];
  const uid = `sp${++sparklineUidCounter}`;
  const W = 160;
  const H = 36;
  const padX = 4;
  const padT = 5;
  const padB = 4;
  const minV = Math.min(...arr);
  const maxV = Math.max(...arr);
  const span = Math.max(8, maxV - minV);

  const coords = arr.map((v, i) => {
    const x = padX + (i / Math.max(1, arr.length - 1)) * (W - padX * 2);
    const norm = (v - minV) / span;
    const y = padT + (1 - norm) * (H - padT - padB);
    return { x, y };
  });

  const lineD = coords.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const last = coords[coords.length - 1];
  const first = coords[0];
  const areaD = `${lineD} L ${last.x.toFixed(1)} ${(H - 1).toFixed(1)} L ${first.x.toFixed(1)} ${(H - 1).toFixed(1)} Z`;

  const colorVar = tone === 'positive'
    ? 'var(--up)'
    : (tone === 'negative' ? 'var(--down)' : 'var(--link-blue)');

  const delta = Number((arr[arr.length - 1] - arr[0]).toFixed(1));
  const trendStr = delta > 1.5 ? `↗ +${delta}` : (delta < -1.5 ? `↘ ${delta}` : '→ 持平');

  return `
    <div class="hm-sparkline-row" aria-hidden="true">
      <svg class="hm-sparkline-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="${uid}-fill" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="${colorVar}" stop-opacity="0.36" />
            <stop offset="100%" stop-color="${colorVar}" stop-opacity="0.02" />
          </linearGradient>
        </defs>
        <path d="${areaD}" fill="url(#${uid}-fill)" />
        <path d="${lineD}" fill="none" stroke="${colorVar}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity="0.22" />
        <path d="${lineD}" fill="none" stroke="${colorVar}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="3.1" fill="${colorVar}" />
        <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="1.3" fill="#ffffff" />
      </svg>
      <span class="hm-spark-trend mono" style="color:${colorVar};">${esc(trendStr)}</span>
    </div>
  `;
}

export function renderSectorHeatmap(heatmap) {
  const sectors = Array.isArray(heatmap) ? heatmap.slice(0, 16) : [];
  if (sectors.length === 0) {
    return `
      <div class="empty-state" style="padding:32px 20px;">
        暂无细分行业赛道多空聚合数据，请先载入演示样本或执行实时信源采集。
      </div>
    `;
  }

  // Weight-based Bento mosaic span classes: top 3 hottest sectors occupy larger prominent blocks
  const spanForIndex = (idx, total) => {
    if (total <= 4) return 'hm-span-lg';
    if (idx === 0) return 'hm-span-hero';
    if (idx === 1 || idx === 2) return 'hm-span-lg';
    return 'hm-span-md';
  };

  return `
    <div class="sector-heatmap-grid">
      ${sectors.map((item, idx) => {
        const net = Number(item.netScore || 0);
        let toneCls = 'hm-neutral';
        let sparkTone = 'neutral';
        let dirBadge = '● 多空均衡';
        if (net > 0.1) {
          toneCls = net >= 0.6 ? 'hm-bull-strong' : 'hm-bull';
          sparkTone = 'positive';
          dirBadge = `▲ 偏多 +${Math.round(net * 100)}%`;
        } else if (net < -0.1) {
          toneCls = net <= -0.6 ? 'hm-bear-strong' : 'hm-bear';
          sparkTone = 'negative';
          dirBadge = `▼ 偏空 ${Math.round(net * 100)}%`;
        }

        const spanCls = spanForIndex(idx, sectors.length);
        const leaders = (item.entities || []).slice(0, idx < 3 ? 4 : 3);
        const leadEntity = leaders[0];
        const totalCnt = Math.max(1, Number(item.eventCount || 1));
        const bullW = Math.round(((item.bullish || 0) / totalCnt) * 100);
        const bearW = Math.round(((item.bearish || 0) / totalCnt) * 100);
        const neuW = Math.max(0, 100 - bullW - bearW);

        return `
          <article class="heatmap-tile ${spanCls} ${toneCls}"
                   data-heatmap-event="${esc(item.topEventId || '')}"
                   data-heatmap-sector="${esc(item.sector)}"
                   title="点击展开「${esc(item.sector)}」最热事件详情：${esc(item.topEventTitle || '')}">
            <div class="hm-head">
              <div class="hm-title-wrap">
                <h4 class="hm-sector-name">${esc(item.sector)}</h4>
                <span class="hm-dir-badge mono">${esc(dirBadge)}</span>
              </div>
              <div class="hm-hot-score mono" title="赛道累计量化热度分">${Math.round(item.totalHot || 0)}</div>
            </div>

            <div class="hm-stats mono">
              <span><strong>${item.eventCount}</strong> 事件</span>
              <span class="hm-dot-sep">·</span>
              <span class="hm-stat-up">利好 ${item.bullish}</span>
              <span class="hm-stat-neu">中 ${item.neutral}</span>
              <span class="hm-stat-down">利空 ${item.bearish}</span>
            </div>

            <div class="hm-ratio-bar" aria-hidden="true">
              ${bullW > 0 ? `<span class="hm-bar-up" style="width:${bullW}%;"></span>` : ''}
              ${neuW > 0 ? `<span class="hm-bar-neu" style="width:${neuW}%;"></span>` : ''}
              ${bearW > 0 ? `<span class="hm-bar-down" style="width:${bearW}%;"></span>` : ''}
            </div>

            ${leaders.length > 0 ? `
              <div class="hm-leaders">
                ${leaders.map((en) => `
                  <span class="hm-leader-tag" data-heatmap-entity="${esc(en.id)}" data-heatmap-entity-name="${esc(en.name)}" title="点击按「${esc(en.name)}」筛选热点">
                    ${esc(en.name)}
                  </span>
                `).join('')}
              </div>
            ` : ''}

            ${renderMiniSparklineSvg(item.sparkline, sparkTone)}

            ${item.topEventTitle ? `
              <div class="hm-top-event">
                <span class="hm-top-event-text">${esc(item.topEventTitle)}</span>
                <button type="button" class="hm-filter-btn"
                        data-heatmap-filter-sector="${esc(item.sector)}"
                        data-heatmap-filter-entity="${esc(leadEntity?.id || '')}"
                        title="跳转工作台按该赛道筛选">筛选 →</button>
              </div>
            ` : ''}
          </article>
        `;
      }).join('')}
    </div>
  `;
}
