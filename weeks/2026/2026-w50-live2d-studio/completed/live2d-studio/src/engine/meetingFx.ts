/**
 * Canvas2D meeting overlay renderer for Google Meet / OBS output.
 *
 * - renderBackdrop:   virtual backdrops drawn *behind* the WebGL avatar canvas.
 * - renderForeground: FX particles, thought / speech bubbles, speaking halo,
 *                     BRB card and lower-third nameplate drawn *over* the avatar.
 *
 * Neither method clears the target unless the backdrop kind requires it, so a
 * caller may composite several layers into one canvas.
 */

import type { BackdropKind, MeetingFxType, MeetingOverlayConfig } from '../../shared/contracts';

const FONT_STACK = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", Inter, system-ui, sans-serif';
const MAX_PARTICLES = 420;

type ParticleKind = 'sparkle' | 'heart' | 'confetti' | 'badge' | 'bang' | 'question' | 'zzz' | 'note' | 'ring';

interface Particle {
  kind: ParticleKind;
  x: number; // normalized [0..1] of width
  y: number; // normalized [0..1] of height
  vx: number;
  vy: number;
  ax: number;
  ay: number;
  drag: number;
  rot: number;
  vrot: number;
  size: number; // fraction of min(width, height)
  age: number;
  life: number;
  delay: number;
  color: string;
  text: string;
  phase: number;
}

// ----------------------------------------------------------------------------
// Small helpers
// ----------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const x = clamp01(t) - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
}

function easeOutCubic(t: number): number {
  const x = 1 - clamp01(t);
  return 1 - x * x * x;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

function starPath(ctx: CanvasRenderingContext2D, R: number, inner: number): void {
  ctx.beginPath();
  ctx.moveTo(0, -R);
  for (let i = 0; i < 4; i++) {
    const a0 = -Math.PI / 2 + i * (Math.PI / 2);
    const a1 = a0 + Math.PI / 2;
    const am = (a0 + a1) / 2;
    ctx.quadraticCurveTo(Math.cos(am) * inner, Math.sin(am) * inner, Math.cos(a1) * R, Math.sin(a1) * R);
  }
  ctx.closePath();
}

function heartPath(ctx: CanvasRenderingContext2D, s: number): void {
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.2);
  ctx.bezierCurveTo(0, -s * 0.5, -s * 0.5, -s * 0.5, -s * 0.5, -s * 0.2);
  ctx.bezierCurveTo(-s * 0.5, s * 0.1, 0, s * 0.25, 0, s * 0.5);
  ctx.bezierCurveTo(0, s * 0.25, s * 0.5, s * 0.1, s * 0.5, -s * 0.2);
  ctx.bezierCurveTo(s * 0.5, -s * 0.5, 0, -s * 0.5, 0, -s * 0.2);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    // CJK-friendly: break per character, prefer spaces for Latin words.
    let line = '';
    const tokens = para.match(/[　-鿿＀-￯]|[^\s　-鿿＀-￯]+|\s+/g) ?? [para];
    for (const tok of tokens) {
      const test = line + tok;
      if (ctx.measureText(test).width > maxWidth && line.trim()) {
        lines.push(line.trimEnd());
        line = tok.trimStart();
      } else {
        line = test;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines.slice(0, 5);
}

interface Orb {
  x: number;
  y: number;
  r: number;
  hue: number;
  sat: number;
  light: number;
  alpha: number;
  speed: number;
  phase: number;
}

// ----------------------------------------------------------------------------
// Renderer
// ----------------------------------------------------------------------------

export class MeetingOverlayRenderer {
  private particles: Particle[] = [];
  private rand = mulberry32(0xba7a7a);
  private lastBurstSeq: number | null = null;

  private headX = 0.6;
  private headY = 0.22;
  private headSize = 0.28;

  private haloLevel = 0;
  private haloAlpha = 0;
  private thinkLevel = 0;
  private sleepTimer = 0;
  private questionTimer = 0;
  private brbLevel = 0;

  private bubbleText = '';
  private bubbleStart = 0;

  private readonly imageCache = new Map<string, HTMLImageElement>();
  private staticCache: { key: string; canvas: HTMLCanvasElement } | null = null;
  private readonly officeOrbs: Orb[];
  private readonly cozyOrbs: Orb[];
  private readonly stars: Array<[number, number, number]>;

  constructor() {
    const r = mulberry32(20261210);
    const mkOrbs = (n: number, warm: boolean): Orb[] =>
      Array.from({ length: n }, () => ({
        x: r(),
        y: warm ? 0.1 + r() * 0.75 : r() * 0.85,
        r: 0.025 + r() * 0.07,
        hue: warm ? 22 + r() * 30 : 190 + r() * 60,
        sat: warm ? 85 : 40 + r() * 30,
        light: warm ? 62 + r() * 12 : 80 + r() * 12,
        alpha: 0.1 + r() * 0.2,
        speed: 0.004 + r() * 0.01,
        phase: r() * Math.PI * 2,
      }));
    this.officeOrbs = mkOrbs(16, false);
    this.cozyOrbs = mkOrbs(12, true);
    this.stars = Array.from({ length: 26 }, () => [r(), r(), 0.4 + r() * 0.6] as [number, number, number]);
  }

  /** Screen-normalized anchor near the top-right of the avatar's head (see renderer.getHeadAnchorScreenNormalized). */
  setHeadAnchor(x: number, y: number, size = this.headSize): void {
    if (Number.isFinite(x)) this.headX = clamp(x, 0.05, 0.95);
    if (Number.isFinite(y)) this.headY = clamp(y, 0.04, 0.9);
    if (Number.isFinite(size)) this.headSize = clamp(size, 0.05, 0.9);
  }

  reset(): void {
    this.particles = [];
    this.lastBurstSeq = null;
    this.thinkLevel = 0;
    this.brbLevel = 0;
    this.haloAlpha = 0;
    this.haloLevel = 0;
  }

  // ==========================================================================
  // Backdrops
  // ==========================================================================

  renderBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number, overlay: MeetingOverlayConfig, timeSec: number): void {
    const kind: BackdropKind = overlay.backdrop;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    switch (kind) {
      case 'transparent':
        ctx.clearRect(0, 0, width, height);
        break;
      case 'chroma-green':
        ctx.fillStyle = '#00FF00';
        ctx.fillRect(0, 0, width, height);
        break;
      case 'chroma-blue':
        ctx.fillStyle = '#0000FF';
        ctx.fillRect(0, 0, width, height);
        break;
      case 'custom-image': {
        const img = overlay.customBackdropDataUrl ? this.getImage(overlay.customBackdropDataUrl) : null;
        if (img && img.complete && img.naturalWidth > 0) {
          const s = Math.max(width / img.naturalWidth, height / img.naturalHeight);
          const dw = img.naturalWidth * s;
          const dh = img.naturalHeight * s;
          ctx.drawImage(img, (width - dw) / 2, (height - dh) / 2, dw, dh);
        } else {
          this.drawStatic(ctx, 'studio-dark', width, height);
        }
        break;
      }
      default:
        this.drawStatic(ctx, kind, width, height);
        if (kind === 'office-blur') this.drawOrbs(ctx, this.officeOrbs, width, height, timeSec);
        if (kind === 'cozy-room') this.drawCozyAnimated(ctx, width, height, timeSec);
        break;
    }
    ctx.restore();
  }

  private getImage(src: string): HTMLImageElement | null {
    if (typeof Image === 'undefined') return null;
    let img = this.imageCache.get(src);
    if (!img) {
      if (this.imageCache.size > 6) this.imageCache.clear();
      img = new Image();
      img.decoding = 'async';
      img.src = src;
      this.imageCache.set(src, img);
    }
    return img;
  }

  /** Static layers are painted once per (kind, size) into an offscreen canvas. */
  private drawStatic(ctx: CanvasRenderingContext2D, kind: BackdropKind, w: number, h: number): void {
    const key = `${kind}:${w}x${h}`;
    if (typeof document === 'undefined') {
      this.paintStatic(ctx, kind, w, h);
      return;
    }
    if (!this.staticCache || this.staticCache.key !== key) {
      const c = this.staticCache?.canvas ?? document.createElement('canvas');
      c.width = Math.max(1, Math.round(w));
      c.height = Math.max(1, Math.round(h));
      const cctx = c.getContext('2d');
      if (!cctx) {
        this.paintStatic(ctx, kind, w, h);
        return;
      }
      cctx.clearRect(0, 0, c.width, c.height);
      this.paintStatic(cctx, kind, c.width, c.height);
      this.staticCache = { key, canvas: c };
    }
    ctx.drawImage(this.staticCache.canvas, 0, 0, w, h);
  }

  private paintStatic(ctx: CanvasRenderingContext2D, kind: BackdropKind, w: number, h: number): void {
    const m = Math.min(w, h);
    switch (kind) {
      case 'studio-light': {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#f7f5f1');
        g.addColorStop(0.62, '#e7e9ef');
        g.addColorStop(1, '#cfd5df');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        const spot = ctx.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.42, m * 0.75);
        spot.addColorStop(0, 'rgba(255,255,255,0.85)');
        spot.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = spot;
        ctx.fillRect(0, 0, w, h);
        this.vignette(ctx, w, h, 'rgba(90,100,120,0.18)');
        break;
      }
      case 'office-blur': {
        ctx.save();
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, '#dbe4ec');
        g.addColorStop(0.55, '#c9d2dc');
        g.addColorStop(1, '#d8c9b8');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        ctx.filter = `blur(${Math.round(m * 0.03)}px)`;
        // Big window with daylight.
        const win = ctx.createLinearGradient(0, h * 0.05, 0, h * 0.7);
        win.addColorStop(0, '#f4fbff');
        win.addColorStop(1, '#cfe3f1');
        ctx.fillStyle = win;
        ctx.fillRect(w * 0.06, h * 0.06, w * 0.34, h * 0.6);
        ctx.fillStyle = 'rgba(150,165,180,0.55)';
        ctx.fillRect(w * 0.225, h * 0.06, w * 0.012, h * 0.6);
        ctx.fillRect(w * 0.06, h * 0.34, w * 0.34, h * 0.012);
        // Shelf with books on the right.
        ctx.fillStyle = 'rgba(120,96,76,0.75)';
        ctx.fillRect(w * 0.64, h * 0.28, w * 0.3, h * 0.02);
        ctx.fillRect(w * 0.64, h * 0.5, w * 0.3, h * 0.02);
        const bookColors = ['#5b7fa6', '#c98f5a', '#7b9e7a', '#b5655e', '#e0c27a', '#6d6a8f'];
        for (let i = 0; i < 12; i++) {
          ctx.fillStyle = bookColors[i % bookColors.length];
          const bx = w * (0.65 + i * 0.023);
          const bh = h * (0.1 + ((i * 37) % 5) * 0.012);
          ctx.fillRect(bx, h * 0.28 - bh, w * 0.018, bh);
          ctx.fillRect(bx + w * 0.004, h * 0.5 - bh * 0.9, w * 0.017, bh * 0.9);
        }
        // Plant.
        ctx.fillStyle = 'rgba(70,120,80,0.8)';
        for (let i = 0; i < 7; i++) {
          ctx.beginPath();
          ctx.ellipse(w * (0.52 + Math.sin(i * 1.7) * 0.04), h * (0.48 + Math.cos(i * 2.3) * 0.06), m * 0.05, m * 0.025, i, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = 'rgba(200,180,160,0.9)';
        ctx.fillRect(w * 0.49, h * 0.56, w * 0.07, h * 0.1);
        // Desk.
        ctx.fillStyle = 'rgba(170,140,115,0.85)';
        ctx.fillRect(0, h * 0.8, w, h * 0.2);
        ctx.restore();
        this.vignette(ctx, w, h, 'rgba(40,50,70,0.22)');
        break;
      }
      case 'cozy-room': {
        ctx.save();
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#2b2033');
        g.addColorStop(0.7, '#3a2a2c');
        g.addColorStop(1, '#22181c');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        ctx.filter = `blur(${Math.round(m * 0.012)}px)`;
        // Night window with moon.
        const wx = w * 0.62;
        const wy = h * 0.08;
        const ww = w * 0.3;
        const wh = h * 0.42;
        const sky = ctx.createLinearGradient(0, wy, 0, wy + wh);
        sky.addColorStop(0, '#1b2350');
        sky.addColorStop(1, '#4a3a6e');
        ctx.fillStyle = sky;
        roundRectPath(ctx, wx, wy, ww, wh, m * 0.015);
        ctx.fill();
        ctx.fillStyle = '#fff3cf';
        ctx.beginPath();
        ctx.arc(wx + ww * 0.72, wy + wh * 0.28, m * 0.035, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#1b2350';
        ctx.beginPath();
        ctx.arc(wx + ww * 0.72 + m * 0.014, wy + wh * 0.28 - m * 0.01, m * 0.03, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(70,50,45,0.95)';
        ctx.lineWidth = m * 0.012;
        roundRectPath(ctx, wx, wy, ww, wh, m * 0.015);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(wx + ww / 2, wy);
        ctx.lineTo(wx + ww / 2, wy + wh);
        ctx.stroke();
        // Bookshelf silhouettes on the left.
        ctx.fillStyle = 'rgba(25,16,20,0.85)';
        ctx.fillRect(0, h * 0.18, w * 0.2, h * 0.6);
        const spines = ['#8a4b4b', '#b2864c', '#4e6a86', '#6b8a5e', '#9b6f9e'];
        for (let row = 0; row < 3; row++) {
          for (let i = 0; i < 6; i++) {
            ctx.fillStyle = spines[(i + row) % spines.length];
            const bh = h * (0.09 + ((i * 13 + row * 7) % 4) * 0.012);
            ctx.fillRect(w * (0.015 + i * 0.03), h * (0.36 + row * 0.18) - bh, w * 0.024, bh);
          }
        }
        // Desk.
        ctx.fillStyle = '#3d2a22';
        ctx.fillRect(0, h * 0.82, w, h * 0.18);
        ctx.restore();
        // Desk lamp warm cone (left).
        const lamp = ctx.createRadialGradient(w * 0.12, h * 0.62, 0, w * 0.12, h * 0.62, m * 0.7);
        lamp.addColorStop(0, 'rgba(255,190,110,0.55)');
        lamp.addColorStop(0.4, 'rgba(255,150,80,0.18)');
        lamp.addColorStop(1, 'rgba(255,140,60,0)');
        ctx.fillStyle = lamp;
        ctx.fillRect(0, 0, w, h);
        this.vignette(ctx, w, h, 'rgba(10,5,10,0.55)');
        break;
      }
      case 'studio-dark':
      default: {
        const g = ctx.createRadialGradient(w * 0.5, h * 0.4, 0, w * 0.5, h * 0.45, Math.max(w, h) * 0.75);
        g.addColorStop(0, '#2b3150');
        g.addColorStop(0.55, '#171a2a');
        g.addColorStop(1, '#090b12');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        const floor = ctx.createRadialGradient(w * 0.5, h * 1.05, 0, w * 0.5, h * 1.05, m * 0.7);
        floor.addColorStop(0, 'rgba(120,140,255,0.18)');
        floor.addColorStop(1, 'rgba(120,140,255,0)');
        ctx.fillStyle = floor;
        ctx.fillRect(0, 0, w, h);
        this.vignette(ctx, w, h, 'rgba(0,0,0,0.45)');
        break;
      }
    }
  }

  private vignette(ctx: CanvasRenderingContext2D, w: number, h: number, edge: string): void {
    const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) * 0.6);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, edge);
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, w, h);
  }

  private drawOrbs(ctx: CanvasRenderingContext2D, orbs: Orb[], w: number, h: number, t: number): void {
    const m = Math.min(w, h);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const o of orbs) {
      const x = ((o.x + Math.sin(t * o.speed * 6 + o.phase) * 0.03 + t * o.speed * 0.3) % 1.1) * w;
      const y = (o.y + Math.cos(t * o.speed * 5 + o.phase) * 0.02) * h;
      const r = o.r * m * (0.9 + 0.1 * Math.sin(t * 0.8 + o.phase));
      const a = o.alpha * (0.75 + 0.25 * Math.sin(t * 0.6 + o.phase * 2));
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `hsla(${o.hue},${o.sat}%,${o.light}%,${a})`);
      g.addColorStop(0.7, `hsla(${o.hue},${o.sat}%,${o.light}%,${a * 0.6})`);
      g.addColorStop(1, `hsla(${o.hue},${o.sat}%,${o.light}%,0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawCozyAnimated(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
    const m = Math.min(w, h);
    // Twinkling stars in the window.
    const wx = w * 0.62;
    const wy = h * 0.08;
    const ww = w * 0.3;
    const wh = h * 0.42;
    ctx.save();
    for (const [sx, sy, b] of this.stars) {
      const a = b * (0.5 + 0.5 * Math.sin(t * (1.5 + b * 2) + sx * 40));
      ctx.fillStyle = `rgba(255,250,230,${a * 0.9})`;
      ctx.beginPath();
      ctx.arc(wx + ww * (0.05 + sx * 0.9), wy + wh * (0.05 + sy * 0.6), m * 0.0025 * (1 + b), 0, Math.PI * 2);
      ctx.fill();
    }
    // Fairy lights along the top.
    ctx.strokeStyle = 'rgba(40,30,30,0.8)';
    ctx.lineWidth = Math.max(1, m * 0.002);
    ctx.beginPath();
    ctx.moveTo(0, h * 0.04);
    ctx.quadraticCurveTo(w * 0.5, h * 0.14, w, h * 0.04);
    ctx.stroke();
    ctx.globalCompositeOperation = 'lighter';
    const bulbs = 18;
    for (let i = 0; i <= bulbs; i++) {
      const u = i / bulbs;
      const x = u * w;
      const y = (1 - u) * (1 - u) * h * 0.04 + 2 * u * (1 - u) * h * 0.14 + u * u * h * 0.04 + m * 0.01;
      const hue = [40, 330, 190, 55, 280][i % 5];
      const a = 0.55 + 0.45 * Math.sin(t * 2.2 + i * 1.3);
      const r = m * 0.028;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `hsla(${hue},95%,75%,${a})`);
      g.addColorStop(0.25, `hsla(${hue},95%,65%,${a * 0.45})`);
      g.addColorStop(1, `hsla(${hue},95%,60%,0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    this.drawOrbs(ctx, this.cozyOrbs, w, h, t);
  }

  // ==========================================================================
  // FX particles
  // ==========================================================================

  private spawn(p: Partial<Particle> & Pick<Particle, 'kind' | 'x' | 'y'>): void {
    if (this.particles.length >= MAX_PARTICLES) this.particles.shift();
    this.particles.push({
      vx: 0,
      vy: 0,
      ax: 0,
      ay: 0,
      drag: 0,
      rot: 0,
      vrot: 0,
      size: 0.04,
      age: 0,
      life: 2,
      delay: 0,
      color: '#ffffff',
      text: '',
      phase: this.rand() * Math.PI * 2,
      ...p,
    });
  }

  /** Fires a one-shot burst animation for the given FX type. */
  triggerBurst(fx: MeetingFxType): void {
    const r = this.rand;
    const hx = this.headX;
    const hy = this.headY;
    const hs = this.headSize;
    switch (fx) {
      case 'sparkle': {
        for (let i = 0; i < 20; i++) {
          const a = r() * Math.PI * 2;
          const d = hs * (0.35 + r() * 0.6);
          this.spawn({
            kind: 'sparkle',
            x: hx - hs * 0.3 + Math.cos(a) * d,
            y: hy + hs * 0.35 + Math.sin(a) * d * 0.8,
            vy: -0.02 - r() * 0.03,
            size: 0.018 + r() * 0.03,
            life: 1.1 + r() * 1.2,
            delay: r() * 0.5,
            vrot: (r() - 0.5) * 2,
            color: r() < 0.75 ? '#ffd54a' : '#fff7d6',
          });
        }
        break;
      }
      case 'thinking': {
        this.thinkLevel = Math.max(this.thinkLevel, 0.01);
        for (let i = 0; i < 5; i++) this.spawnQuestion(i * 0.18);
        break;
      }
      case 'exclamation': {
        this.spawn({ kind: 'bang', x: hx + hs * 0.05, y: hy + hs * 0.05, size: 0.11, life: 2.4, vrot: 0, rot: -0.12 });
        for (let i = 0; i < 8; i++) {
          const a = -Math.PI * 0.9 + (i / 7) * Math.PI * 0.8;
          this.spawn({
            kind: 'sparkle',
            x: hx + hs * 0.05,
            y: hy + hs * 0.05,
            vx: Math.cos(a) * 0.25,
            vy: Math.sin(a) * 0.25,
            drag: 4,
            size: 0.016,
            life: 0.7,
            color: '#ffe066',
          });
        }
        break;
      }
      case 'hearts': {
        for (let i = 0; i < 16; i++) {
          this.spawn({
            kind: 'heart',
            x: hx - hs * 0.4 + (r() - 0.5) * hs * 1.6,
            y: 0.75 + r() * 0.2,
            vy: -0.12 - r() * 0.1,
            vx: (r() - 0.5) * 0.03,
            size: 0.03 + r() * 0.035,
            life: 2.6 + r() * 1.4,
            delay: r() * 1.1,
            color: ['#ff6b9a', '#ff8fab', '#ff7a6b', '#ff4d8d'][i % 4],
          });
        }
        break;
      }
      case 'clap':
      case 'thumbs-up': {
        const emoji = fx === 'clap' ? '👏' : '👍';
        for (let i = 0; i < 3; i++) {
          this.spawn({
            kind: 'badge',
            text: emoji,
            x: hx + hs * (0.05 + i * 0.28) - hs * 0.2,
            y: hy + hs * (0.1 + (i % 2) * 0.22),
            vy: -0.02,
            size: 0.075 - i * 0.012,
            life: 2.4,
            delay: i * 0.16,
          });
        }
        for (let i = 0; i < 10; i++) {
          const a = r() * Math.PI * 2;
          this.spawn({
            kind: 'ring',
            x: hx + hs * 0.1,
            y: hy + hs * 0.2,
            vx: Math.cos(a) * 0.18,
            vy: Math.sin(a) * 0.18,
            drag: 3.5,
            size: 0.008 + r() * 0.008,
            life: 0.8,
            color: fx === 'clap' ? '#ffcf5a' : '#5ad1ff',
          });
        }
        break;
      }
      case 'confetti': {
        const palette = ['#ff5d73', '#ffd23f', '#3bceac', '#5b8cff', '#c77dff', '#ff9f1c'];
        for (let side = 0; side < 2; side++) {
          for (let i = 0; i < 55; i++) {
            const dir = side === 0 ? 1 : -1;
            const a = -Math.PI / 2 + dir * (0.25 + r() * 0.55);
            const sp = 0.7 + r() * 0.55;
            this.spawn({
              kind: 'confetti',
              x: side === 0 ? 0.02 : 0.98,
              y: 0.98,
              vx: Math.cos(a) * sp,
              vy: Math.sin(a) * sp,
              ay: 0.7,
              drag: 1.4,
              rot: r() * Math.PI,
              vrot: (r() - 0.5) * 12,
              size: 0.012 + r() * 0.012,
              life: 2.6 + r() * 1.2,
              delay: r() * 0.25,
              color: palette[Math.floor(r() * palette.length)],
            });
          }
        }
        break;
      }
      case 'music': {
        for (let i = 0; i < 8; i++) {
          this.spawn({
            kind: 'note',
            text: r() < 0.5 ? '♪' : '♫',
            x: hx - hs * 0.1 + (r() - 0.5) * hs,
            y: hy + hs * 0.5,
            vy: -0.07 - r() * 0.05,
            vx: (r() - 0.3) * 0.05,
            size: 0.04 + r() * 0.025,
            life: 2.4 + r(),
            delay: i * 0.18,
            color: ['#7c83ff', '#ff7ac6', '#4fd1c5'][i % 3],
          });
        }
        break;
      }
      case 'sleepy': {
        for (let i = 0; i < 3; i++) this.spawnZ(i * 0.45, i);
        break;
      }
      case 'none':
      default:
        break;
    }
  }

  private spawnQuestion(delay: number): void {
    const r = this.rand;
    this.spawn({
      kind: 'question',
      text: '?',
      x: this.headX + this.headSize * (0.05 + r() * 0.35),
      y: this.headY - this.headSize * (0.05 + r() * 0.15),
      vy: -0.04 - r() * 0.03,
      vx: (r() - 0.5) * 0.03,
      vrot: (r() < 0.5 ? -1 : 1) * (1.2 + r() * 1.5),
      size: 0.035 + r() * 0.025,
      life: 1.8 + r() * 0.8,
      delay,
      color: ['#7aa2ff', '#ffb347', '#ff7ab8'][Math.floor(r() * 3)],
    });
  }

  private spawnZ(delay: number, index: number): void {
    this.spawn({
      kind: 'zzz',
      text: index % 3 === 0 ? 'Z' : 'z',
      x: this.headX - this.headSize * 0.05,
      y: this.headY + this.headSize * 0.15,
      vx: 0.035,
      vy: -0.06,
      size: 0.035 + (index % 3 === 0 ? 0.02 : 0),
      life: 2.8,
      delay,
      color: '#b9c8ff',
    });
  }

  renderForeground(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    overlay: MeetingOverlayConfig,
    micLevel: number,
    isSpeaking: boolean,
    dt: number,
    timeSec: number,
  ): void {
    const step = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0, 0.1);

    // Fire bursts when the director bumps the sequence number.
    if (this.lastBurstSeq === null) {
      this.lastBurstSeq = overlay.fxBurstSeq;
    } else if (overlay.fxBurstSeq !== this.lastBurstSeq) {
      this.lastBurstSeq = overlay.fxBurstSeq;
      if (overlay.activeFx !== 'none') this.triggerBurst(overlay.activeFx);
    }

    // Ambient emitters for toggle-style reactions.
    const thinking = overlay.activeFx === 'thinking';
    this.thinkLevel += ((thinking ? 1 : 0) - this.thinkLevel) * Math.min(1, step * 6);
    if (thinking) {
      this.questionTimer -= step;
      if (this.questionTimer <= 0) {
        this.spawnQuestion(0);
        this.questionTimer = 0.9 + this.rand() * 0.5;
      }
    }
    if (overlay.activeFx === 'sleepy') {
      this.sleepTimer -= step;
      if (this.sleepTimer <= 0) {
        this.spawnZ(0, Math.floor(this.rand() * 3));
        this.sleepTimer = 0.85 + this.rand() * 0.4;
      }
    }

    ctx.save();
    this.updateAndDrawParticles(ctx, width, height, step, timeSec);
    if (this.thinkLevel > 0.01) this.drawThoughtBubble(ctx, width, height, timeSec);
    this.drawSpeechBubble(ctx, width, height, overlay, timeSec);
    this.drawSpeakingHalo(ctx, width, height, overlay, micLevel, isSpeaking, step, timeSec);
    this.brbLevel += ((overlay.brb.active ? 1 : 0) - this.brbLevel) * Math.min(1, step * 5);
    if (this.brbLevel > 0.01) this.drawBrb(ctx, width, height, overlay, timeSec);
    if (overlay.nameplate.enabled) this.drawNameplate(ctx, width, height, overlay, timeSec);
    ctx.restore();
  }

  private updateAndDrawParticles(ctx: CanvasRenderingContext2D, w: number, h: number, dt: number, t: number): void {
    const m = Math.min(w, h);
    const alive: Particle[] = [];
    for (const p of this.particles) {
      if (p.delay > 0) {
        p.delay -= dt;
        alive.push(p);
        continue;
      }
      p.age += dt;
      if (p.age >= p.life) continue;
      p.vx += p.ax * dt;
      p.vy += p.ay * dt;
      if (p.drag > 0) {
        const k = Math.exp(-p.drag * dt);
        p.vx *= k;
        p.vy *= k;
      }
      if (p.kind === 'heart' || p.kind === 'zzz') p.vx += Math.sin(p.age * 2.4 + p.phase) * 0.04 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vrot * dt;
      alive.push(p);

      const u = p.age / p.life;
      const fadeIn = clamp01(p.age / 0.15);
      const fadeOut = clamp01((p.life - p.age) / Math.min(0.5, p.life * 0.4));
      const alpha = fadeIn * fadeOut;
      const x = p.x * w;
      const y = p.y * h;
      const s = p.size * m;
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = alpha;
      switch (p.kind) {
        case 'sparkle': {
          const tw = 0.6 + 0.4 * Math.sin(t * 9 + p.phase);
          ctx.rotate(p.rot);
          ctx.scale(tw, tw);
          ctx.shadowColor = p.color;
          ctx.shadowBlur = s * 0.8;
          ctx.fillStyle = p.color;
          starPath(ctx, s, s * 0.16);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#ffffff';
          starPath(ctx, s * 0.45, s * 0.08);
          ctx.fill();
          break;
        }
        case 'heart': {
          const pulse = 1 + 0.08 * Math.sin(t * 6 + p.phase);
          ctx.rotate(Math.sin(p.age * 2 + p.phase) * 0.25);
          ctx.scale(pulse, pulse);
          const g = ctx.createLinearGradient(0, -s * 0.5, 0, s * 0.5);
          g.addColorStop(0, '#ffd1dc');
          g.addColorStop(0.35, p.color);
          g.addColorStop(1, '#e0306a');
          ctx.fillStyle = g;
          heartPath(ctx, s);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.7)';
          ctx.beginPath();
          ctx.ellipse(-s * 0.22, -s * 0.22, s * 0.08, s * 0.05, -0.6, 0, Math.PI * 2);
          ctx.fill();
          break;
        }
        case 'confetti': {
          ctx.rotate(p.rot);
          ctx.scale(1, Math.cos(p.age * 9 + p.phase));
          ctx.fillStyle = p.color;
          ctx.fillRect(-s * 0.5, -s * 0.22, s, s * 0.44);
          break;
        }
        case 'badge': {
          const pop = easeOutBack(p.age / 0.35);
          const bob = Math.sin(p.age * 7 + p.phase) * 0.05;
          ctx.translate(0, Math.abs(Math.sin(p.age * 6)) * -s * 0.15);
          ctx.rotate(bob);
          ctx.scale(pop, pop);
          ctx.shadowColor = 'rgba(0,0,0,0.25)';
          ctx.shadowBlur = s * 0.25;
          ctx.shadowOffsetY = s * 0.06;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(0, 0, s * 0.62, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowColor = 'transparent';
          ctx.font = `${Math.round(s * 0.78)}px ${FONT_STACK}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(p.text, 0, s * 0.04);
          break;
        }
        case 'bang': {
          const pop = easeOutBack(p.age / 0.3);
          const shake = p.age < 0.5 ? Math.sin(p.age * 60) * 0.06 * (1 - p.age / 0.5) : 0;
          ctx.rotate(p.rot + shake);
          ctx.scale(pop, pop);
          ctx.beginPath();
          const spikes = 12;
          for (let i = 0; i < spikes * 2; i++) {
            const a = (i / (spikes * 2)) * Math.PI * 2;
            const rr = i % 2 === 0 ? s : s * 0.68;
            const px = Math.cos(a) * rr;
            const py = Math.sin(a) * rr * 0.9;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle = '#ffd93b';
          ctx.fill();
          ctx.lineWidth = Math.max(2, s * 0.07);
          ctx.strokeStyle = '#2a1a0a';
          ctx.lineJoin = 'round';
          ctx.stroke();
          ctx.font = `900 ${Math.round(s * 1.15)}px ${FONT_STACK}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineWidth = Math.max(2, s * 0.12);
          ctx.strokeStyle = '#ffffff';
          ctx.strokeText('!', 0, s * 0.05);
          ctx.fillStyle = '#e8283a';
          ctx.fillText('!', 0, s * 0.05);
          break;
        }
        case 'question':
        case 'note':
        case 'zzz': {
          const grow = p.kind === 'zzz' ? 0.7 + u * 0.6 : 1;
          ctx.rotate(p.kind === 'question' ? Math.sin(p.rot) * 0.5 : p.kind === 'zzz' ? -0.2 : Math.sin(p.age * 3) * 0.2);
          ctx.scale(grow, grow);
          ctx.font = `800 ${Math.round(s)}px ${FONT_STACK}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineJoin = 'round';
          ctx.lineWidth = Math.max(2, s * 0.16);
          ctx.strokeStyle = 'rgba(255,255,255,0.95)';
          ctx.strokeText(p.text, 0, 0);
          ctx.fillStyle = p.color;
          ctx.fillText(p.text, 0, 0);
          break;
        }
        case 'ring': {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = Math.max(1.5, s * 0.4);
          ctx.beginPath();
          ctx.arc(0, 0, s * (1 + u * 1.5), 0, Math.PI * 2);
          ctx.stroke();
          break;
        }
      }
      ctx.restore();
    }
    this.particles = alive;
  }

  private drawThoughtBubble(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
    const m = Math.min(w, h);
    const a = clamp01(this.thinkLevel);
    const scale = easeOutBack(a);
    const cx = (this.headX + this.headSize * 0.42) * w;
    const cy = (this.headY - this.headSize * 0.18) * h + Math.sin(t * 1.8) * m * 0.006;
    const R = m * Math.max(0.05, this.headSize * 0.26);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.shadowColor = 'rgba(40,50,90,0.25)';
    ctx.shadowBlur = R * 0.3;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(70,90,150,0.55)';
    ctx.lineWidth = Math.max(1.5, R * 0.05);
    // Trailing puffs toward the head.
    const trail: Array<[number, number, number]> = [
      [-R * 1.05, R * 0.95, R * 0.16],
      [-R * 1.45, R * 1.35, R * 0.1],
    ];
    for (const [x, y, r] of trail) {
      ctx.beginPath();
      ctx.arc(x, y + Math.sin(t * 3 + x) * R * 0.03, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    // Cloud body from overlapping lobes.
    const lobes: Array<[number, number, number]> = [
      [-R * 0.55, R * 0.12, R * 0.5],
      [0, -R * 0.2, R * 0.62],
      [R * 0.6, R * 0.05, R * 0.5],
      [R * 0.2, R * 0.38, R * 0.45],
      [-R * 0.25, R * 0.4, R * 0.42],
    ];
    ctx.beginPath();
    for (const [x, y, r] of lobes) {
      const wob = 1 + Math.sin(t * 2 + x * 3) * 0.03;
      ctx.moveTo(x + r * wob, y);
      ctx.arc(x, y, r * wob, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.stroke();
    ctx.fill(); // re-fill hides interior lobe strokes
    // Animated "..." dots.
    for (let i = 0; i < 3; i++) {
      const bounce = Math.max(0, Math.sin(t * 5 - i * 0.7)) * R * 0.1;
      ctx.fillStyle = i === 1 ? '#7aa2ff' : '#9fb7ff';
      ctx.beginPath();
      ctx.arc((i - 1) * R * 0.32, R * 0.08 - bounce, R * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawSpeechBubble(ctx: CanvasRenderingContext2D, w: number, h: number, overlay: MeetingOverlayConfig, t: number): void {
    const text = overlay.customMessageBubble?.trim() ?? '';
    const expires = overlay.messageBubbleExpiresAt;
    const now = Date.now();
    if (!text || (expires !== undefined && expires > 0 && now >= expires)) {
      this.bubbleText = '';
      return;
    }
    if (text !== this.bubbleText) {
      this.bubbleText = text;
      this.bubbleStart = t;
    }
    const m = Math.min(w, h);
    const age = Math.max(0, t - this.bubbleStart);
    const pop = easeOutBack(age / 0.35);
    const fade = expires && expires > 0 ? clamp01((expires - now) / 400) : 1;
    const fontPx = Math.round(clamp(m * 0.04, 13, 42));
    ctx.save();
    ctx.font = `700 ${fontPx}px ${FONT_STACK}`;
    const lines = wrapText(ctx, text, Math.min(w * 0.42, fontPx * 16));
    const lineH = fontPx * 1.3;
    const textW = Math.max(...lines.map((l) => ctx.measureText(l).width), fontPx * 2);
    const padX = fontPx * 0.9;
    const padY = fontPx * 0.7;
    const bw = textW + padX * 2;
    const bh = lines.length * lineH + padY * 2;
    // Place above-right of the head, kept on screen.
    let bx = (this.headX + this.headSize * 0.25) * w;
    let by = (this.headY - this.headSize * 0.35) * h - bh;
    bx = clamp(bx, m * 0.02, w - bw - m * 0.02);
    by = clamp(by, m * 0.02, h - bh - m * 0.2);
    const tailX = clamp(this.headX * w, bx + bw * 0.12, bx + bw * 0.5);
    ctx.globalAlpha = fade;
    ctx.translate(tailX, by + bh);
    ctx.scale(pop, pop);
    ctx.translate(-tailX, -(by + bh));
    ctx.shadowColor = 'rgba(0,0,0,0.22)';
    ctx.shadowBlur = fontPx * 0.6;
    ctx.shadowOffsetY = fontPx * 0.15;
    ctx.fillStyle = '#ffffff';
    roundRectPath(ctx, bx, by, bw, bh, Math.min(bh * 0.45, fontPx * 1.1));
    ctx.fill();
    // Manga tail.
    ctx.beginPath();
    ctx.moveTo(tailX - fontPx * 0.5, by + bh - 1);
    ctx.lineTo(tailX - fontPx * 0.9, by + bh + fontPx * 1.1);
    ctx.lineTo(tailX + fontPx * 0.5, by + bh - 1);
    ctx.closePath();
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = Math.max(2, fontPx * 0.12);
    ctx.strokeStyle = '#1d1d2b';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const r = Math.min(bh * 0.45, fontPx * 1.1);
    // Outline with the tail merged in (manual path so the tail has no seam).
    ctx.moveTo(bx + r, by);
    ctx.lineTo(bx + bw - r, by);
    ctx.arcTo(bx + bw, by, bx + bw, by + r, r);
    ctx.lineTo(bx + bw, by + bh - r);
    ctx.arcTo(bx + bw, by + bh, bx + bw - r, by + bh, r);
    ctx.lineTo(tailX + fontPx * 0.5, by + bh);
    ctx.lineTo(tailX - fontPx * 0.9, by + bh + fontPx * 1.1);
    ctx.lineTo(tailX - fontPx * 0.5, by + bh);
    ctx.lineTo(bx + r, by + bh);
    ctx.arcTo(bx, by + bh, bx, by + bh - r, r);
    ctx.lineTo(bx, by + r);
    ctx.arcTo(bx, by, bx + r, by, r);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = '#1d1d2b';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => ctx.fillText(l, bx + padX, by + padY + lineH * (i + 0.5)));
    ctx.restore();
  }

  private drawSpeakingHalo(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    overlay: MeetingOverlayConfig,
    micLevel: number,
    isSpeaking: boolean,
    dt: number,
    t: number,
  ): void {
    const active = overlay.speakingHaloEnabled && isSpeaking && !overlay.isMicMuted;
    const lvl = clamp01(Number.isFinite(micLevel) ? micLevel : 0);
    const k = lvl > this.haloLevel ? 18 : 5; // fast attack, soft release
    this.haloLevel += (lvl - this.haloLevel) * Math.min(1, dt * k);
    this.haloAlpha += ((active ? 1 : 0) - this.haloAlpha) * Math.min(1, dt * 8);
    if (this.haloAlpha < 0.01) return;
    const m = Math.min(w, h);
    const color = overlay.speakingHaloColor || '#34d399';
    const level = 0.25 + this.haloLevel * 0.75;
    ctx.save();
    // Soft frame glow (like a meeting tile's active-speaker border).
    ctx.globalAlpha = this.haloAlpha * (0.35 + 0.4 * this.haloLevel);
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = m * 0.03;
    ctx.lineWidth = Math.max(2, m * 0.006);
    roundRectPath(ctx, m * 0.01, m * 0.01, w - m * 0.02, h - m * 0.02, m * 0.03);
    ctx.stroke();
    // Corner audio ring (top-left).
    const cx = m * 0.07;
    const cy = m * 0.07;
    const r = m * 0.028;
    ctx.globalAlpha = this.haloAlpha;
    ctx.shadowBlur = m * 0.02;
    for (let i = 0; i < 3; i++) {
      const ph = (t * 1.4 + i / 3) % 1;
      ctx.globalAlpha = this.haloAlpha * (1 - ph) * 0.6 * level;
      ctx.lineWidth = Math.max(1.5, m * 0.004);
      ctx.beginPath();
      ctx.arc(cx, cy, r * (1 + ph * 1.2 * level), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = this.haloAlpha;
    ctx.fillStyle = 'rgba(15,20,30,0.7)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    // Equalizer bars inside the ring.
    ctx.fillStyle = color;
    const bars = 4;
    const bwid = r * 0.22;
    for (let i = 0; i < bars; i++) {
      const wave = 0.35 + 0.65 * Math.abs(Math.sin(t * (7 + i * 1.7) + i * 1.3));
      const bh = r * 1.1 * clamp01(wave * level);
      const x = cx - r * 0.5 + i * (r / (bars - 1)) * 1.0 - bwid / 2;
      roundRectPath(ctx, x, cy - bh / 2, bwid, Math.max(bwid, bh), bwid / 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawNameplate(ctx: CanvasRenderingContext2D, w: number, h: number, overlay: MeetingOverlayConfig, t: number): void {
    const np = overlay.nameplate;
    const m = Math.min(w, h);
    const nameSize = Math.round(clamp(m * 0.042, 13, 40));
    const subSize = Math.round(nameSize * 0.62);
    const tagSize = Math.round(nameSize * 0.5);
    const pad = nameSize * 0.7;
    const accent = np.accentColor || '#f59e0b';
    const showMute = overlay.isMicMuted && overlay.muteBadgeEnabled;

    ctx.save();
    ctx.font = `800 ${nameSize}px ${FONT_STACK}`;
    const nameW = ctx.measureText(np.displayName || '').width;
    ctx.font = `500 ${subSize}px ${FONT_STACK}`;
    const subW = np.subtitle ? ctx.measureText(np.subtitle).width : 0;
    ctx.font = `800 ${tagSize}px ${FONT_STACK}`;
    const tag = (np.statusTag || '').trim();
    const tagW = tag ? ctx.measureText(tag).width + tagSize * 2.2 : 0;
    const iconW = showMute ? nameSize * 1.3 : 0;

    const contentW = Math.max(nameW + (tagW ? tagW + pad * 0.6 : 0) + iconW, subW);
    const cardW = Math.min(w - m * 0.06, contentW + pad * 2 + nameSize * 0.3);
    const cardH = nameSize * 1.25 + (np.subtitle ? subSize * 1.4 : 0) + pad * 1.1;
    const margin = m * 0.035;
    let x = margin;
    if (np.position === 'bottom-center') x = (w - cardW) / 2;
    else if (np.position === 'bottom-right') x = w - cardW - margin;
    const y = h - cardH - margin;
    const radius = nameSize * 0.55;

    // Frosted glass card.
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = nameSize * 0.8;
    ctx.shadowOffsetY = nameSize * 0.15;
    const glass = ctx.createLinearGradient(x, y, x, y + cardH);
    glass.addColorStop(0, 'rgba(255,255,255,0.22)');
    glass.addColorStop(1, 'rgba(255,255,255,0.08)');
    roundRectPath(ctx, x, y, cardW, cardH, radius);
    ctx.fillStyle = 'rgba(16,20,32,0.58)';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = glass;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.stroke();
    // Accent bar.
    ctx.save();
    roundRectPath(ctx, x, y, cardW, cardH, radius);
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, nameSize * 0.22, cardH);
    ctx.restore();

    const tx = x + pad + nameSize * 0.2;
    const nameY = y + pad * 0.55 + nameSize * 0.62;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `800 ${nameSize}px ${FONT_STACK}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(np.displayName || '', tx, nameY);
    let cursor = tx + nameW + pad * 0.6;

    if (tag) {
      const live = /live|直播/i.test(tag);
      const pillColor = live ? '#ef4444' : accent;
      const pillH = tagSize * 1.7;
      roundRectPath(ctx, cursor, nameY - pillH / 2, tagW, pillH, pillH / 2);
      ctx.fillStyle = pillColor;
      ctx.fill();
      const pulse = 0.55 + 0.45 * Math.sin(t * 4);
      ctx.fillStyle = `rgba(255,255,255,${pulse})`;
      ctx.beginPath();
      ctx.arc(cursor + tagSize * 0.75, nameY, tagSize * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `800 ${tagSize}px ${FONT_STACK}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(tag, cursor + tagSize * 1.3, nameY + 0.5);
      cursor += tagW + pad * 0.4;
    }
    if (showMute) this.drawMutedMic(ctx, cursor + nameSize * 0.45, nameY, nameSize * 0.48);

    if (np.subtitle) {
      ctx.font = `500 ${subSize}px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(226,232,240,0.85)';
      ctx.fillText(np.subtitle, tx, nameY + nameSize * 0.62 + subSize * 0.75);
    }
    ctx.restore();
  }

  private drawMutedMic(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number): void {
    ctx.save();
    ctx.fillStyle = 'rgba(239,68,68,0.92)';
    ctx.beginPath();
    ctx.arc(cx, cy, s, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.5, s * 0.12);
    ctx.lineCap = 'round';
    roundRectPath(ctx, cx - s * 0.2, cy - s * 0.55, s * 0.4, s * 0.7, s * 0.2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy - s * 0.05, s * 0.38, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy + s * 0.33);
    ctx.lineTo(cx, cy + s * 0.55);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.55, cy - s * 0.55);
    ctx.lineTo(cx + s * 0.55, cy + s * 0.55);
    ctx.stroke();
    ctx.restore();
  }

  private drawBrb(ctx: CanvasRenderingContext2D, w: number, h: number, overlay: MeetingOverlayConfig, t: number): void {
    const a = this.brbLevel;
    const m = Math.min(w, h);
    ctx.save();
    // Dimmed vignette.
    ctx.globalAlpha = a;
    ctx.fillStyle = 'rgba(8,10,18,0.45)';
    ctx.fillRect(0, 0, w, h);
    const v = ctx.createRadialGradient(w / 2, h / 2, m * 0.2, w / 2, h / 2, Math.hypot(w, h) * 0.6);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,0.6)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, w, h);

    // Card.
    const headSize = Math.round(clamp(m * 0.055, 16, 52));
    const subSize = Math.round(headSize * 0.5);
    ctx.font = `800 ${headSize}px ${FONT_STACK}`;
    const headW = ctx.measureText(overlay.brb.headline || '').width;
    ctx.font = `500 ${subSize}px ${FONT_STACK}`;
    const subW = ctx.measureText(overlay.brb.subtext || '').width;
    const icon = headSize * 1.6;
    const cardW = Math.min(w * 0.9, Math.max(headW, subW) + headSize * 2.4);
    const cardH = icon + headSize * 1.3 + subSize * 1.6 + headSize * 1.6;
    const enter = easeOutCubic(a);
    const x = (w - cardW) / 2;
    const y = (h - cardH) / 2 + (1 - enter) * m * 0.05;
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = headSize;
    ctx.shadowOffsetY = headSize * 0.25;
    roundRectPath(ctx, x, y, cardW, cardH, headSize * 0.7);
    const g = ctx.createLinearGradient(x, y, x + cardW, y + cardH);
    g.addColorStop(0, 'rgba(36,40,64,0.92)');
    g.addColorStop(1, 'rgba(22,24,40,0.92)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Gently pulsing coffee cup with steam.
    const cx = w / 2;
    const cy = y + headSize * 0.8 + icon * 0.55;
    const pulse = 1 + 0.05 * Math.sin(t * 2.4);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pulse, pulse);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, icon * 0.9);
    glow.addColorStop(0, 'rgba(255,190,120,0.35)');
    glow.addColorStop(1, 'rgba(255,190,120,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, icon * 0.9, 0, Math.PI * 2);
    ctx.fill();
    const cw = icon * 0.62;
    const ch = icon * 0.46;
    ctx.fillStyle = '#f4e3cf';
    roundRectPath(ctx, -cw / 2, -ch * 0.2, cw, ch, cw * 0.18);
    ctx.fill();
    ctx.fillStyle = '#7a4a2f';
    ctx.fillRect(-cw / 2 + cw * 0.08, -ch * 0.2, cw * 0.84, ch * 0.16);
    ctx.strokeStyle = '#f4e3cf';
    ctx.lineWidth = Math.max(2, icon * 0.07);
    ctx.beginPath();
    ctx.arc(cw / 2 + icon * 0.05, ch * 0.1, icon * 0.11, -Math.PI / 2, Math.PI / 2);
    ctx.stroke();
    ctx.fillStyle = '#d9c3a8';
    ctx.beginPath();
    ctx.ellipse(0, ch * 0.82, cw * 0.62, ch * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = Math.max(1.5, icon * 0.04);
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const sx = (i - 1) * cw * 0.25;
      const rise = (t * 0.6 + i * 0.33) % 1;
      ctx.globalAlpha = a * (1 - rise) * 0.9;
      ctx.beginPath();
      for (let k = 0; k <= 8; k++) {
        const yy = -ch * 0.3 - k * icon * 0.05 - rise * icon * 0.12;
        const xx = sx + Math.sin(k * 0.9 + t * 3 + i) * icon * 0.04;
        if (k === 0) ctx.moveTo(xx, yy);
        else ctx.lineTo(xx, yy);
      }
      ctx.stroke();
    }
    ctx.restore();

    ctx.globalAlpha = a;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${headSize}px ${FONT_STACK}`;
    ctx.fillStyle = '#ffffff';
    const headY = y + headSize * 0.8 + icon + headSize * 0.75;
    ctx.fillText(overlay.brb.headline || '', w / 2, headY);
    ctx.font = `500 ${subSize}px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(203,213,225,0.9)';
    ctx.fillText(overlay.brb.subtext || '', w / 2, headY + headSize * 0.6 + subSize);
    ctx.restore();
  }
}
