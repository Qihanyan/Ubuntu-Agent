import { useEffect, useRef } from 'react';

// 配色：浅蓝 → 紫
const PALETTE = ['#7dd3fc', '#93c5fd', '#a5b4fc', '#c4b5fd', '#d8b4fe'];

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// 画布按容器尺寸和 devicePixelRatio 自适应；draw(ctx, w, h, t) 每帧调用
function useCanvasLoop(draw) {
  const canvasRef = useRef(null);
  const drawRef = useRef(draw);

  useEffect(() => {
    drawRef.current = draw;
  }, [draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    let w = 0;
    let h = 0;
    let raf = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      w = Math.max(1, rect.width);
      h = Math.max(1, rect.height);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const loop = (t) => {
      drawRef.current(ctx, w, h, t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return canvasRef;
}

// 能量 0..1：低频段平均值，用来驱动转速和脉冲
function energyOf(freq) {
  if (!freq) return 0;
  let sum = 0;
  const n = Math.min(96, freq.length);
  for (let i = 0; i < n; i += 1) sum += freq[i];
  return sum / (n * 255);
}

// ---------------------------------------------------------------
// 中央 HUD：旋转刻度环 + 环形波形 + 中心频谱条
// ---------------------------------------------------------------
export function SonarStage({ engine }) {
  const state = useRef({ angle: 0, last: 0, energy: 0 });

  const canvasRef = useCanvasLoop((ctx, w, h, t) => {
    const s = state.current;
    const dt = s.last ? Math.min(0.05, (t - s.last) / 1000) : 0;
    s.last = t;

    const freq = engine.active ? engine.readFrequency() : null;
    const wave = engine.active ? engine.readWaveform() : null;
    s.energy += (energyOf(freq) - s.energy) * 0.15;
    const e = s.energy;
    const still = reducedMotion();
    if (!still) s.angle += dt * (0.12 + e * 1.6);

    const cx = w / 2;
    const cy = h / 2;
    const R = Math.min(w, h) * 0.42;
    ctx.clearRect(0, 0, w, h);

    // 背景光晕
    const glow = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, R * 1.25);
    glow.addColorStop(0, `rgba(167, 139, 250, ${0.1 + e * 0.25})`);
    glow.addColorStop(0.6, 'rgba(125, 211, 252, 0.04)');
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // 刻度环：三层，交替方向旋转
    const rings = [
      { r: R, ticks: 120, len: 8, major: 10, dir: 1, color: 'rgba(147, 197, 253, 0.55)' },
      { r: R * 0.84, ticks: 72, len: 6, major: 6, dir: -1.6, color: 'rgba(196, 181, 253, 0.5)' },
      { r: R * 0.68, ticks: 48, len: 4, major: 4, dir: 2.3, color: 'rgba(125, 211, 252, 0.35)' },
    ];
    ctx.lineCap = 'round';
    for (const ring of rings) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(s.angle * ring.dir);
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, ring.r, 0, Math.PI * 2);
      ctx.globalAlpha = 0.35;
      ctx.stroke();
      ctx.globalAlpha = 1;
      for (let i = 0; i < ring.ticks; i += 1) {
        const a = (i / ring.ticks) * Math.PI * 2;
        const major = i % ring.major === 0;
        const l = major ? ring.len * 2 : ring.len;
        ctx.lineWidth = major ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * ring.r, Math.sin(a) * ring.r);
        ctx.lineTo(Math.cos(a) * (ring.r - l), Math.sin(a) * (ring.r - l));
        ctx.stroke();
      }
      // 一段高亮弧
      ctx.strokeStyle = PALETTE[4];
      ctx.lineWidth = 2;
      ctx.shadowColor = PALETTE[3];
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(0, 0, ring.r + 4, 0, Math.PI * (0.18 + e * 0.5));
      ctx.stroke();
      ctx.restore();
    }

    // 环形波形
    const baseR = R * 0.5;
    const grad = ctx.createLinearGradient(cx - baseR, cy - baseR, cx + baseR, cy + baseR);
    grad.addColorStop(0, PALETTE[0]);
    grad.addColorStop(0.5, PALETTE[2]);
    grad.addColorStop(1, PALETTE[4]);
    ctx.strokeStyle = grad;
    ctx.lineWidth = 2;
    ctx.shadowColor = PALETTE[2];
    ctx.shadowBlur = 16 + e * 24;
    ctx.beginPath();
    const points = 180;
    for (let i = 0; i <= points; i += 1) {
      const a = (i / points) * Math.PI * 2 - Math.PI / 2;
      let v;
      if (wave) {
        v = (wave[Math.floor((i / points) * (wave.length - 1))] - 128) / 128;
      } else {
        // 待机：缓慢呼吸的正弦，纯装饰
        v = still ? 0 : Math.sin(a * 6 + t / 900) * 0.05 + Math.sin(a * 3 - t / 1400) * 0.04;
      }
      const r = baseR * (1 + v * 0.35 + e * 0.12);
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.shadowBlur = 0;

    // 中心频谱条（左右对称）
    const bars = 28;
    const bw = (baseR * 1.1) / bars;
    for (let i = 0; i < bars; i += 1) {
      let v;
      if (freq) {
        // 对数分布取样，低频不至于挤在一起
        const idx = Math.floor(Math.pow(i / bars, 1.7) * freq.length * 0.55);
        v = freq[idx] / 255;
      } else {
        v = still ? 0.04 : 0.04 + 0.03 * (1 + Math.sin(t / 500 + i * 0.6));
      }
      const bh = Math.max(2, v * baseR * 0.9);
      const color = PALETTE[Math.min(PALETTE.length - 1, Math.floor((i / bars) * PALETTE.length))];
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.85;
      const offset = i * bw + 1;
      ctx.fillRect(cx + offset, cy - bh / 2, bw - 2, bh);
      ctx.fillRect(cx - offset - bw + 2, cy - bh / 2, bw - 2, bh);
    }
    ctx.globalAlpha = 1;
  });

  return <canvas ref={canvasRef} className="stage-canvas" aria-hidden="true" />;
}

// ---------------------------------------------------------------
// 滚动频谱图
// ---------------------------------------------------------------
const SPEC_STOPS = [
  [0, [7, 10, 26]],
  [0.35, [30, 58, 138]],
  [0.6, [96, 165, 250]],
  [0.8, [167, 139, 250]],
  [1, [245, 208, 254]],
];

function specColor(v) {
  for (let i = 1; i < SPEC_STOPS.length; i += 1) {
    const [p1, c1] = SPEC_STOPS[i];
    const [p0, c0] = SPEC_STOPS[i - 1];
    if (v <= p1) {
      const k = (v - p0) / (p1 - p0);
      return `rgb(${c0.map((c, j) => Math.round(c + (c1[j] - c) * k)).join(',')})`;
    }
  }
  return 'rgb(245,208,254)';
}

export function Spectrogram({ engine }) {
  const canvasRef = useCanvasLoop((ctx, w, h) => {
    if (!engine.active || reducedMotion()) return; // 暂停时画面停住
    const freq = engine.readFrequency();
    if (!freq) return;
    const canvas = ctx.canvas;
    // 整体左移 2 个 CSS 像素，在最右侧画新的一列
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const shift = Math.round(2 * (canvas.width / w));
    ctx.drawImage(canvas, -shift, 0);
    ctx.restore();
    const rows = 64;
    const rh = h / rows;
    for (let r = 0; r < rows; r += 1) {
      const idx = Math.floor(Math.pow(r / rows, 2) * freq.length * 0.8);
      ctx.fillStyle = specColor(freq[idx] / 255);
      ctx.fillRect(w - 2, h - (r + 1) * rh, 2, rh + 0.5);
    }
  });
  return <canvas ref={canvasRef} className="spectrogram" aria-hidden="true" />;
}

// ---------------------------------------------------------------
// 左右声道电平表（直接改 DOM，不走 React 渲染）
// ---------------------------------------------------------------
export function VuMeters({ engine }) {
  const refs = { L: useRef(null), R: useRef(null), LdB: useRef(null), RdB: useRef(null) };
  const peak = useRef([-60, -60]);

  useCanvasLoopless(() => {
    const [l, r] = engine.active ? engine.readLevels() : [-Infinity, -Infinity];
    [l, r].forEach((db, i) => {
      const clamped = Math.max(-60, Math.min(0, db));
      // 下落速度限制，读数更稳
      peak.current[i] = clamped > peak.current[i] ? clamped : peak.current[i] - 0.8;
      const pct = ((peak.current[i] + 60) / 60) * 100;
      const bar = i === 0 ? refs.L.current : refs.R.current;
      const label = i === 0 ? refs.LdB.current : refs.RdB.current;
      if (bar) bar.style.width = `${Math.max(0, pct)}%`;
      if (label) label.textContent = peak.current[i] <= -59.5 ? '-∞' : peak.current[i].toFixed(1);
    });
  });

  return (
    <div className="vu">
      {['L', 'R'].map((ch) => (
        <div className="vu-row" key={ch}>
          <span className="vu-ch">{ch}</span>
          <div className="vu-track">
            <div className="vu-fill" ref={refs[ch]} />
            <div className="vu-scale" />
          </div>
          <span className="vu-db">
            <span ref={refs[`${ch}dB`]}>-∞</span> dB
          </span>
        </div>
      ))}
    </div>
  );
}

function useCanvasLoopless(tick) {
  const tickRef = useRef(tick);
  useEffect(() => {
    tickRef.current = tick;
  }, [tick]);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      tickRef.current();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
}

// ---------------------------------------------------------------
// 延迟折线（数据来自定时请求 /health 的真实往返时间）
// ---------------------------------------------------------------
export function Sparkline({ values, max = 300 }) {
  const W = 240;
  const H = 56;
  if (values.length < 2) {
    return (
      <svg className="sparkline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" y1={H - 1} x2={W} y2={H - 1} className="spark-base" />
      </svg>
    );
  }
  const top = Math.max(max, ...values);
  const step = W / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(H - 4 - (v / top) * (H - 8)).toFixed(1)}`);
  return (
    <svg className="sparkline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="spark-stroke" x1="0" x2="1">
          <stop offset="0" stopColor={PALETTE[0]} />
          <stop offset="1" stopColor={PALETTE[4]} />
        </linearGradient>
        <linearGradient id="spark-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={PALETTE[2]} stopOpacity="0.35" />
          <stop offset="1" stopColor={PALETTE[2]} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${H} ${pts.join(' ')} ${W},${H}`} fill="url(#spark-fill)" />
      <polyline points={pts.join(' ')} fill="none" stroke="url(#spark-stroke)" strokeWidth="1.6" />
    </svg>
  );
}
