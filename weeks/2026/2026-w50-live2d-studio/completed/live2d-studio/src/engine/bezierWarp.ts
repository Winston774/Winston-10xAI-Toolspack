/**
 * Clean-room deformation & signal primitives for the BananaLive 2.5D engine.
 *
 * - OneEuroFilter:          adaptive low-pass filter (speed-dependent cutoff).
 * - CubicBezierSurface4x4:  tensor-product cubic Bernstein surface of 2D offsets.
 * - CubicBezierPath1D:      4-point cubic Bernstein curve of scalar offsets.
 * - MultiPendulumChain:     coupled N-link damped spring-pendulum solver.
 *
 * All math here is standard textbook material (Bernstein polynomials, first-order
 * exponential smoothing, semi-implicit Euler integration) written from scratch.
 */

const TWO_PI = Math.PI * 2;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Cubic Bernstein basis value B_i(t) for i in 0..3. */
export function bernstein3(i: number, t: number): number {
  const s = 1 - t;
  switch (i) {
    case 0:
      return s * s * s;
    case 1:
      return 3 * t * s * s;
    case 2:
      return 3 * t * t * s;
    default:
      return t * t * t;
  }
}

/** Writes the four cubic Bernstein weights for `t` into `out`. */
function bernsteinWeights(t: number, out: Float64Array): void {
  const s = 1 - t;
  out[0] = s * s * s;
  out[1] = 3 * t * s * s;
  out[2] = 3 * t * t * s;
  out[3] = t * t * t;
}

// ============================================================================
// One-Euro adaptive low-pass filter
// ============================================================================

export interface OneEuroOptions {
  minCutoff?: number; // Hz — lower = smoother when still
  beta?: number; // speed coefficient — higher = less lag on fast motion
  dCutoff?: number; // Hz — cutoff for the derivative estimate
}

export class OneEuroFilter {
  minCutoff: number;
  beta: number;
  dCutoff: number;
  private prevX: number | null = null;
  private prevDx = 0;

  constructor(opts: OneEuroOptions = {}) {
    this.minCutoff = opts.minCutoff ?? 1.0;
    this.beta = opts.beta ?? 0.02;
    this.dCutoff = opts.dCutoff ?? 1.0;
  }

  private static alpha(cutoffHz: number, dt: number): number {
    const tau = 1 / (TWO_PI * Math.max(1e-4, cutoffHz));
    return 1 / (1 + tau / dt);
  }

  /** Filters a new sample `x` taken `dt` seconds after the previous one. */
  filter(x: number, dt: number): number {
    if (!Number.isFinite(x)) return this.prevX ?? 0;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 1) : 1 / 60;
    if (this.prevX === null) {
      this.prevX = x;
      this.prevDx = 0;
      return x;
    }
    const rawDx = (x - this.prevX) / step;
    const aD = OneEuroFilter.alpha(this.dCutoff, step);
    const dx = aD * rawDx + (1 - aD) * this.prevDx;
    const cutoff = this.minCutoff + this.beta * Math.abs(dx);
    const a = OneEuroFilter.alpha(cutoff, step);
    const y = a * x + (1 - a) * this.prevX;
    this.prevX = y;
    this.prevDx = dx;
    return y;
  }

  /** Current filtered value (or null before the first sample). */
  get value(): number | null {
    return this.prevX;
  }

  reset(): void {
    this.prevX = null;
    this.prevDx = 0;
  }
}

// ============================================================================
// 4x4 cubic Bézier surface of 2D offsets
// ============================================================================

/**
 * Tensor-product cubic Bézier surface. The 16 control points are 2D *offsets*
 * stored row-major (`j` = row along v, `i` = column along u) as
 * `[dx00, dy00, dx10, dy10, ...]` — 32 floats. An all-zero grid is the identity.
 */
export class CubicBezierSurface4x4 {
  readonly control: Float32Array;
  private readonly bu = new Float64Array(4);
  private readonly bv = new Float64Array(4);

  constructor(control?: ArrayLike<number>) {
    this.control = new Float32Array(32);
    if (control) this.setAll(control);
  }

  setAll(control: ArrayLike<number>): void {
    const n = Math.min(32, control.length);
    for (let k = 0; k < n; k++) this.control[k] = control[k];
  }

  reset(): void {
    this.control.fill(0);
  }

  setControl(i: number, j: number, dx: number, dy: number): void {
    const k = (j * 4 + i) * 2;
    this.control[k] = dx;
    this.control[k + 1] = dy;
  }

  addControl(i: number, j: number, dx: number, dy: number): void {
    const k = (j * 4 + i) * 2;
    this.control[k] += dx;
    this.control[k + 1] += dy;
  }

  getControl(i: number, j: number): [number, number] {
    const k = (j * 4 + i) * 2;
    return [this.control[k], this.control[k + 1]];
  }

  /** True when every control offset is (near) zero, so evaluation can be skipped. */
  isIdentity(eps = 1e-6): boolean {
    for (let k = 0; k < 32; k++) if (Math.abs(this.control[k]) > eps) return false;
    return true;
  }

  /**
   * Evaluates the offset at (u, v) ∈ [0,1]² as Σ_i Σ_j B_i(u)·B_j(v)·P_ij.
   * Writes into `out` (allocated if absent) and returns it.
   */
  evaluate(u: number, v: number, out: [number, number] = [0, 0]): [number, number] {
    bernsteinWeights(clamp01(u), this.bu);
    bernsteinWeights(clamp01(v), this.bv);
    let dx = 0;
    let dy = 0;
    const c = this.control;
    for (let j = 0; j < 4; j++) {
      const wv = this.bv[j];
      if (wv === 0) continue;
      for (let i = 0; i < 4; i++) {
        const w = this.bu[i] * wv;
        const k = (j * 4 + i) * 2;
        dx += w * c[k];
        dy += w * c[k + 1];
      }
    }
    out[0] = dx;
    out[1] = dy;
    return out;
  }
}

// ============================================================================
// 1D cubic Bézier deformation path
// ============================================================================

/**
 * Scalar cubic Bézier along normalized u ∈ [0,1]. Used as an offset profile
 * (e.g. vertical displacement along a brow, lash line, or lip line).
 */
export class CubicBezierPath1D {
  p0: number;
  p1: number;
  p2: number;
  p3: number;

  constructor(p0 = 0, p1 = 0, p2 = 0, p3 = 0) {
    this.p0 = p0;
    this.p1 = p1;
    this.p2 = p2;
    this.p3 = p3;
  }

  set(p0: number, p1: number, p2: number, p3: number): this {
    this.p0 = p0;
    this.p1 = p1;
    this.p2 = p2;
    this.p3 = p3;
    return this;
  }

  evaluate(u: number): number {
    const t = clamp01(u);
    const s = 1 - t;
    return s * s * s * this.p0 + 3 * t * s * s * this.p1 + 3 * t * t * s * this.p2 + t * t * t * this.p3;
  }

  /** First derivative d/du — useful for orienting strokes along the curve. */
  derivative(u: number): number {
    const t = clamp01(u);
    const s = 1 - t;
    return 3 * s * s * (this.p1 - this.p0) + 6 * s * t * (this.p2 - this.p1) + 3 * t * t * (this.p3 - this.p2);
  }

  /**
   * Brow profile from Live2D-style params, with u = 0 at the inner (nose-side) end.
   *  - y:     whole-brow raise (+ = up), in units of `amp`
   *  - angle: + raises the inner end and lowers the outer end (worried/surprised)
   *  - form:  + arches the middle upward, − flattens/dips it (angry)
   * Returned values are *screen-space* y offsets (negative = up).
   */
  static brow(y: number, angle: number, form: number, amp: number, out = new CubicBezierPath1D()): CubicBezierPath1D {
    const base = -y * amp;
    const tilt = angle * amp * 0.55;
    const arch = form * amp * 0.45;
    return out.set(base - tilt, base - tilt * 0.35 - arch, base + tilt * 0.35 - arch, base + tilt);
  }

  /**
   * Lip line profile: + form lifts both corners (smile) while the center dips a
   * touch; − form drops the corners (frown). Offsets are screen-space y.
   */
  static lips(form: number, amp: number, out = new CubicBezierPath1D()): CubicBezierPath1D {
    const corner = -form * amp;
    const mid = form * amp * 0.32;
    return out.set(corner, mid, mid, corner);
  }
}

// ============================================================================
// Coupled multi-link damped spring-pendulum chain
// ============================================================================

export interface PendulumLink {
  length: number; // relative lever length (≥ 0.05)
  stiffness: number; // spring constant toward rest (rad/s² per rad)
  damping: number; // viscous damping (1/s)
  reaction: number; // gain applied to the anchor's inertial acceleration
  maxAngle: number; // radians — hard limit of the relative angle
  angle: number; // radians — relative to parent link (0 = rest)
  velocity: number; // rad/s
}

export type PendulumLinkSpec = Omit<PendulumLink, 'angle' | 'velocity'>;

export interface PendulumChainOptions {
  /** 0..1 — how much of the parent's angular acceleration each child counter-inherits (S-wave). */
  inheritance?: number;
}

export class MultiPendulumChain {
  static readonly MIN_DT = 0.001;
  static readonly MAX_DT = 0.05;
  /** Internal fixed sub-step — keeps stiff springs stable regardless of frame time. */
  static readonly SUBSTEP = 1 / 240;
  static readonly MAX_VELOCITY = 80;

  readonly links: PendulumLink[];
  inheritance: number;
  stiffnessScale = 1;
  dampingScale = 1;
  reactionScale = 1;

  constructor(specs: PendulumLinkSpec[], opts: PendulumChainOptions = {}) {
    if (specs.length === 0) throw new Error('MultiPendulumChain requires at least one link');
    this.links = specs.map((s) => ({
      length: Math.max(0.05, s.length),
      stiffness: Math.max(0, s.stiffness),
      damping: Math.max(0, s.damping),
      reaction: s.reaction,
      maxAngle: Math.max(1e-3, s.maxAngle),
      angle: 0,
      velocity: 0,
    }));
    this.inheritance = clamp01(opts.inheritance ?? 0.65);
  }

  /**
   * Advances the chain. `accelX`/`accelY` are the anchor's linear acceleration
   * (screen convention: +x right, +y down). Inertia makes each link swing
   * opposite to the anchor's horizontal acceleration; vertical acceleration
   * modulates the effective restoring force. `dt` is clamped to [0.001, 0.05].
   */
  step(accelX: number, accelY: number, dt: number): void {
    const ax = Number.isFinite(accelX) ? accelX : 0;
    const ay = Number.isFinite(accelY) ? accelY : 0;
    const total = clamp(Number.isFinite(dt) ? dt : MultiPendulumChain.MIN_DT, MultiPendulumChain.MIN_DT, MultiPendulumChain.MAX_DT);
    const n = Math.max(1, Math.ceil(total / MultiPendulumChain.SUBSTEP - 1e-9));
    const h = total / n;
    const kS = this.stiffnessScale;
    const cS = this.dampingScale;
    const rS = this.reactionScale;
    const inh = this.inheritance;

    for (let s = 0; s < n; s++) {
      let parentAbsAngle = 0;
      let parentAbsAccel = 0;
      for (let i = 0; i < this.links.length; i++) {
        const L = this.links[i];
        const absAngle = parentAbsAngle + L.angle;
        const cosA = Math.cos(absAngle);
        const sinA = Math.sin(absAngle);
        const drive = ((-ax * cosA + ay * sinA) * L.reaction * rS) / L.length;
        const acc =
          -L.stiffness * kS * L.angle - L.damping * cS * L.velocity + drive - (i > 0 ? inh * parentAbsAccel : 0);

        // Semi-implicit (symplectic) Euler.
        L.velocity = clamp(L.velocity + acc * h, -MultiPendulumChain.MAX_VELOCITY, MultiPendulumChain.MAX_VELOCITY);
        L.angle += L.velocity * h;

        if (L.angle > L.maxAngle) {
          L.angle = L.maxAngle;
          if (L.velocity > 0) L.velocity *= -0.25;
        } else if (L.angle < -L.maxAngle) {
          L.angle = -L.maxAngle;
          if (L.velocity < 0) L.velocity *= -0.25;
        }
        if (!Number.isFinite(L.angle) || !Number.isFinite(L.velocity)) {
          L.angle = 0;
          L.velocity = 0;
        }

        parentAbsAngle += L.angle;
        parentAbsAccel += acc;
      }
    }
  }

  /** Adds an instantaneous angular velocity kick; tips receive progressively more. */
  impulse(angularVelocity: number): void {
    if (!Number.isFinite(angularVelocity)) return;
    for (let i = 0; i < this.links.length; i++) {
      const L = this.links[i];
      L.velocity = clamp(L.velocity + angularVelocity * (1 + i * 0.35), -MultiPendulumChain.MAX_VELOCITY, MultiPendulumChain.MAX_VELOCITY);
    }
  }

  /** Relative angle of link `i` normalized by its `maxAngle` → [-1, 1]. */
  normalized(i: number): number {
    const L = this.links[i];
    return L ? clamp(L.angle / L.maxAngle, -1, 1) : 0;
  }

  /** Absolute (accumulated) angle of link `i` in radians. */
  absoluteAngle(i: number): number {
    let a = 0;
    for (let k = 0; k <= i && k < this.links.length; k++) a += this.links[k].angle;
    return a;
  }

  /** Total mechanical energy proxy — handy for tests and idle detection. */
  energy(): number {
    let e = 0;
    for (const L of this.links) e += 0.5 * L.velocity * L.velocity + 0.5 * L.stiffness * this.stiffnessScale * L.angle * L.angle;
    return e;
  }

  reset(): void {
    for (const L of this.links) {
      L.angle = 0;
      L.velocity = 0;
    }
  }
}
