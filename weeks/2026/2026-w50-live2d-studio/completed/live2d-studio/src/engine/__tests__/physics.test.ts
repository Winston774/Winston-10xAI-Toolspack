import { describe, expect, it } from 'vitest';
import type { ParamId, ParamValues } from '../../../shared/contracts';
import { DEFAULT_PARAM_VALUES, DEFAULT_PHYSICS_CONFIG } from '../../../shared/defaults';
import { CubicBezierPath1D, CubicBezierSurface4x4, MultiPendulumChain, OneEuroFilter } from '../bezierWarp';
import { Live2DPhysicsEngine } from '../physics';

const DT = 1 / 60;

/** Deterministic pseudo-random noise in [-1, 1]. */
function noise(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

function stdDev(xs: number[]): number {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
}

describe('OneEuroFilter', () => {
  it('dampens high-frequency jitter when the signal is still', () => {
    const f = new OneEuroFilter({ minCutoff: 1.0, beta: 0.02, dCutoff: 1.0 });
    const rnd = noise(42);
    const raw: number[] = [];
    const filtered: number[] = [];
    for (let i = 0; i < 600; i++) {
      const x = 5 + rnd() * 0.2;
      raw.push(x);
      filtered.push(f.filter(x, DT));
    }
    const tailRaw = raw.slice(120);
    const tailFiltered = filtered.slice(120);
    expect(stdDev(tailFiltered)).toBeLessThan(stdDev(tailRaw) * 0.35);
    expect(Math.abs(tailFiltered.reduce((a, b) => a + b, 0) / tailFiltered.length - 5)).toBeLessThan(0.05);
  });

  it('converges quickly on a step input', () => {
    const f = new OneEuroFilter({ minCutoff: 1.0, beta: 0.5, dCutoff: 1.0 });
    for (let i = 0; i < 30; i++) f.filter(0, DT);
    let y = 0;
    let framesTo90 = -1;
    for (let i = 0; i < 120; i++) {
      y = f.filter(10, DT);
      if (framesTo90 < 0 && y >= 9) framesTo90 = i + 1;
    }
    expect(framesTo90).toBeGreaterThan(0);
    expect(framesTo90).toBeLessThanOrEqual(20); // ≤ ~1/3 s
    expect(y).toBeCloseTo(10, 2);
  });

  it('adapts: higher beta lags less on fast motion', () => {
    const slow = new OneEuroFilter({ minCutoff: 1, beta: 0 });
    const fast = new OneEuroFilter({ minCutoff: 1, beta: 1 });
    let eSlow = 0;
    let eFast = 0;
    for (let i = 0; i < 90; i++) {
      const x = i * 0.5; // ramp at 30 units/s
      eSlow = Math.abs(slow.filter(x, DT) - x);
      eFast = Math.abs(fast.filter(x, DT) - x);
    }
    expect(eFast).toBeLessThan(eSlow * 0.5);
  });

  it('reset() forgets history', () => {
    const f = new OneEuroFilter();
    f.filter(100, DT);
    f.reset();
    expect(f.filter(-3, DT)).toBe(-3);
  });
});

describe('CubicBezierSurface4x4', () => {
  it('identity control grid returns (0,0) everywhere', () => {
    const s = new CubicBezierSurface4x4();
    expect(s.isIdentity()).toBe(true);
    for (const u of [0, 0.25, 0.5, 0.9, 1]) {
      for (const v of [0, 0.3, 0.77, 1]) {
        const [dx, dy] = s.evaluate(u, v);
        expect(dx).toBeCloseTo(0, 9);
        expect(dy).toBeCloseTo(0, 9);
      }
    }
  });

  it('interpolates corners and blends smoothly in between', () => {
    const s = new CubicBezierSurface4x4();
    s.setControl(3, 3, 10, -4);
    expect(s.evaluate(1, 1)).toEqual([10, -4]);
    const [cx] = s.evaluate(0.5, 0.5);
    expect(cx).toBeCloseTo(10 / 64, 6); // B3(0.5)² = 1/64
    // Monotone toward the displaced corner along the diagonal.
    let prev = -Infinity;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const [dx] = s.evaluate(t, t);
      expect(dx).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = dx;
    }
  });

  it('uniform offset grid translates every point (partition of unity)', () => {
    const s = new CubicBezierSurface4x4();
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) s.setControl(i, j, 3, 7);
    const [dx, dy] = s.evaluate(0.37, 0.81);
    expect(dx).toBeCloseTo(3, 6);
    expect(dy).toBeCloseTo(7, 6);
  });
});

describe('CubicBezierPath1D', () => {
  it('hits endpoints and is smooth', () => {
    const p = new CubicBezierPath1D(0, 2, 2, 0);
    expect(p.evaluate(0)).toBe(0);
    expect(p.evaluate(1)).toBe(0);
    expect(p.evaluate(0.5)).toBeCloseTo(1.5, 9);
  });

  it('lip smile lifts the corners (negative y) and dips the middle', () => {
    const lips = CubicBezierPath1D.lips(1, 10);
    expect(lips.evaluate(0)).toBeLessThan(0);
    expect(lips.evaluate(1)).toBeLessThan(0);
    expect(lips.evaluate(0.5)).toBeGreaterThan(lips.evaluate(0));
  });
});

describe('MultiPendulumChain', () => {
  const makeChain = () =>
    new MultiPendulumChain(
      [
        { length: 1, stiffness: 110, damping: 8, reaction: 1.5, maxAngle: 0.6 },
        { length: 0.8, stiffness: 90, damping: 6, reaction: 1.2, maxAngle: 0.7 },
      ],
      { inheritance: 0.7 },
    );

  it('swings opposite to anchor acceleration and cascades to the child', () => {
    const c = makeChain();
    for (let i = 0; i < 6; i++) c.step(40, 0, DT);
    expect(c.links[0].angle).toBeLessThan(0);
    expect(Math.abs(c.links[1].angle)).toBeGreaterThan(0);
  });

  it('stays bounded and finite under huge dt spikes and accelerations', () => {
    const c = makeChain();
    const rnd = noise(7);
    for (let i = 0; i < 500; i++) {
      const dt = i % 7 === 0 ? 5 : i % 11 === 0 ? 0 : DT; // giant hitches & zero dt
      c.step(rnd() * 1e6, rnd() * 1e6, dt);
      for (const L of c.links) {
        expect(Number.isFinite(L.angle)).toBe(true);
        expect(Number.isFinite(L.velocity)).toBe(true);
        expect(Math.abs(L.angle)).toBeLessThanOrEqual(L.maxAngle + 1e-9);
      }
    }
    c.step(NaN, Infinity, NaN);
    expect(Number.isFinite(c.links[0].angle)).toBe(true);
  });

  it('settles back to rest once the drive stops', () => {
    const c = makeChain();
    for (let i = 0; i < 30; i++) c.step(120, -40, DT);
    c.impulse(10);
    expect(c.energy()).toBeGreaterThan(0.1);
    for (let i = 0; i < 60 * 6; i++) c.step(0, 0, DT);
    for (const L of c.links) {
      expect(Math.abs(L.angle)).toBeLessThan(1e-3);
      expect(Math.abs(L.velocity)).toBeLessThan(1e-2);
    }
  });

  it('dt is clamped to [0.001, 0.05]: one 1s step equals one 0.05s step', () => {
    const a = makeChain();
    const b = makeChain();
    a.step(50, 0, 1);
    b.step(50, 0, 0.05);
    expect(a.links[0].angle).toBeCloseTo(b.links[0].angle, 12);
  });
});

describe('Live2DPhysicsEngine', () => {
  const PHYSICS_IDS: ParamId[] = [
    'ParamHairFront',
    'ParamHairSide1',
    'ParamHairSide2',
    'ParamHairBack1',
    'ParamHairBack2',
    'ParamAhoge',
    'ParamHeadwearBounce',
    'ParamEyeJellyX',
    'ParamEyeJellyY',
    'ParamLashWiggle',
    'ParamClothSway',
    'ParamAccessorySway',
  ];

  const allFinite = (p: ParamValues) => Object.values(p).every((v) => Number.isFinite(v));

  it('responds to head motion with hair / eye-jelly / cloth sway and never NaNs', () => {
    const engine = new Live2DPhysicsEngine({ random: () => 0.5 });
    const cfg = { ...DEFAULT_PHYSICS_CONFIG, autoBlink: false };
    const peak: Partial<Record<ParamId, number>> = {};
    for (let i = 0; i < 90; i++) {
      const t = i * DT;
      const base: ParamValues = {
        ...DEFAULT_PARAM_VALUES,
        ParamAngleX: 30 * Math.sin(t * 9),
        ParamBodyAngleX: 10 * Math.sin(t * 6),
        ParamEyeBallX: Math.sin(t * 12),
      };
      const out = engine.step(base, cfg, DT);
      expect(allFinite(out)).toBe(true);
      for (const id of PHYSICS_IDS) {
        expect(Math.abs(out[id])).toBeLessThanOrEqual(1);
        peak[id] = Math.max(peak[id] ?? 0, Math.abs(out[id]));
      }
      // Base params pass through untouched.
      expect(out.ParamAngleX).toBe(base.ParamAngleX);
    }
    expect(peak.ParamHairFront!).toBeGreaterThan(0.05);
    expect(peak.ParamHairSide2!).toBeGreaterThan(0.02);
    expect(peak.ParamHairBack1!).toBeGreaterThan(0.02);
    expect(peak.ParamEyeJellyX!).toBeGreaterThan(0.02);
    expect(peak.ParamClothSway!).toBeGreaterThan(0.02);
  });

  it('settles to rest when the head stops and returns a fresh object', () => {
    const engine = new Live2DPhysicsEngine({ random: () => 0.5 });
    const cfg = { ...DEFAULT_PHYSICS_CONFIG, autoBlink: false, breathEnabled: false };
    const base = { ...DEFAULT_PARAM_VALUES };
    for (let i = 0; i < 20; i++) engine.step({ ...base, ParamAngleX: i % 2 ? 30 : -30 }, cfg, DT);
    let out = base;
    for (let i = 0; i < 60 * 6; i++) out = engine.step({ ...base, ParamAngleX: 0 }, cfg, DT);
    expect(out).not.toBe(base);
    for (const id of PHYSICS_IDS) expect(Math.abs(out[id])).toBeLessThan(0.01);
  });

  it('survives garbage input (NaN params, absurd dt)', () => {
    const engine = new Live2DPhysicsEngine();
    const bad = { ...DEFAULT_PARAM_VALUES, ParamAngleX: NaN, ParamEyeBallY: Infinity } as ParamValues;
    for (const dt of [NaN, -1, 0, 1e9, DT]) {
      const out = engine.step(bad, DEFAULT_PHYSICS_CONFIG, dt);
      expect(allFinite(out)).toBe(true);
    }
  });

  it('triggerImpulse kicks hair and ahoge', () => {
    const engine = new Live2DPhysicsEngine({ random: () => 0.5 });
    const cfg = { ...DEFAULT_PHYSICS_CONFIG, autoBlink: false };
    engine.triggerImpulse(8, -4);
    let maxAhoge = 0;
    let maxHair = 0;
    for (let i = 0; i < 20; i++) {
      const out = engine.step(DEFAULT_PARAM_VALUES, cfg, DT);
      maxAhoge = Math.max(maxAhoge, Math.abs(out.ParamAhoge));
      maxHair = Math.max(maxHair, Math.abs(out.ParamHairFront));
    }
    expect(maxAhoge).toBeGreaterThan(0.1);
    expect(maxHair).toBeGreaterThan(0.1);
  });

  it('breathes and auto-blinks within the configured interval', () => {
    const engine = new Live2DPhysicsEngine({ random: () => 0.5 });
    const cfg = { ...DEFAULT_PHYSICS_CONFIG, blinkIntervalSec: 2 };
    let minOpen = 1;
    let maxBreath = 0;
    let minBreath = 1;
    for (let i = 0; i < 60 * 8; i++) {
      const out = engine.step(DEFAULT_PARAM_VALUES, cfg, DT);
      minOpen = Math.min(minOpen, out.ParamEyeLOpen);
      maxBreath = Math.max(maxBreath, out.ParamBreath);
      minBreath = Math.min(minBreath, out.ParamBreath);
      expect(out.ParamEyeLOpen).toBeGreaterThanOrEqual(0);
      expect(out.ParamEyeLOpen).toBeLessThanOrEqual(1);
    }
    expect(minOpen).toBeLessThan(0.05);
    expect(maxBreath - minBreath).toBeGreaterThan(0.3);

    const noBlink = new Live2DPhysicsEngine({ random: () => 0.5 });
    let minOpen2 = 1;
    for (let i = 0; i < 60 * 8; i++) {
      const out = noBlink.step(DEFAULT_PARAM_VALUES, cfg, DT, { enableAutoBlink: false });
      minOpen2 = Math.min(minOpen2, out.ParamEyeLOpen);
    }
    expect(minOpen2).toBe(1);
  });

  it('disabled physics zeroes the outputs', () => {
    const engine = new Live2DPhysicsEngine();
    const out = engine.step(
      { ...DEFAULT_PARAM_VALUES, ParamAngleX: 25 },
      { ...DEFAULT_PHYSICS_CONFIG, enabled: false },
      DT,
    );
    for (const id of PHYSICS_IDS) expect(out[id]).toBe(0);
  });
});
