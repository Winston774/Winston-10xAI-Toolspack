/**
 * Live2D-style secondary motion ("Physics3") for BananaLive Studio.
 *
 * Ten independent coupled-pendulum chains turn head / body / gaze / blink
 * kinematics into the read-only physics params consumed by the renderer.
 * Also produces organic breathing and a randomized natural auto-blink.
 */

import type { ParamId, ParamValues, PhysicsConfig } from '../../shared/contracts';
import { DEFAULT_PARAM_VALUES } from '../../shared/defaults';
import { MultiPendulumChain, clamp, clamp01, type PendulumLinkSpec } from './bezierWarp';

export type PhysicsChainKey =
  | 'hairFront'
  | 'hairSide'
  | 'hairBack'
  | 'ahoge'
  | 'headwear'
  | 'eyeJellyX'
  | 'eyeJellyY'
  | 'lashWiggle'
  | 'cloth'
  | 'accessory';

export interface PhysicsStepOptions {
  /** Overrides `config.autoBlink` for this step. */
  enableAutoBlink?: boolean;
}

export interface Live2DPhysicsEngineOptions {
  /** Injectable RNG in [0,1) — makes blink timing deterministic in tests. */
  random?: () => number;
}

const link = (stiffness: number, damping: number, reaction: number, maxAngle: number, length = 1): PendulumLinkSpec => ({
  length,
  stiffness,
  damping,
  reaction,
  maxAngle,
});

/** Base tuning per chain (before PhysicsConfig multipliers). */
const CHAIN_PRESETS: Record<PhysicsChainKey, { links: PendulumLinkSpec[]; inheritance: number }> = {
  hairFront: { links: [link(140, 9, 1.6, 0.6)], inheritance: 0 },
  hairSide: { links: [link(110, 8, 1.5, 0.6), link(90, 6, 1.2, 0.7, 0.8)], inheritance: 0.7 },
  hairBack: { links: [link(70, 7, 1.3, 0.5, 1.1), link(55, 5, 1.1, 0.6, 0.9)], inheritance: 0.8 },
  ahoge: { links: [link(260, 5.5, 2.4, 0.8, 0.7)], inheritance: 0 },
  headwear: { links: [link(420, 14, 1.2, 0.4)], inheritance: 0 },
  eyeJellyX: { links: [link(300, 4.5, 1.0, 0.5)], inheritance: 0 },
  eyeJellyY: { links: [link(300, 4.5, 1.0, 0.5)], inheritance: 0 },
  lashWiggle: { links: [link(900, 12, 1.0, 0.5, 0.5)], inheritance: 0 },
  cloth: { links: [link(40, 6, 1.4, 0.5, 1.4)], inheritance: 0 },
  accessory: { links: [link(150, 6, 1.8, 0.7), link(120, 4, 1.5, 0.9, 0.8)], inheritance: 0.9 },
};

const PHYSICS_OUTPUT_PARAMS: ParamId[] = [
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

/** Max magnitude of any derived acceleration fed into the chains (normalized units/s²). */
const MAX_ACCEL = 160;
/** Velocity smoothing time constant (s) — tames tracker jitter before differentiation. */
const VELOCITY_TAU = 0.045;

/** Tracks a scalar signal's smoothed velocity and acceleration. */
class KinematicProbe {
  private prev: number | null = null;
  private vel = 0;
  accel = 0;
  velocity = 0;

  update(x: number, dt: number): void {
    if (this.prev === null) {
      this.prev = x;
      this.vel = 0;
      this.accel = 0;
      this.velocity = 0;
      return;
    }
    const rawVel = (x - this.prev) / dt;
    const a = 1 - Math.exp(-dt / VELOCITY_TAU);
    const nextVel = this.vel + (rawVel - this.vel) * a;
    this.accel = clamp((nextVel - this.vel) / dt, -MAX_ACCEL, MAX_ACCEL);
    this.vel = nextVel;
    this.velocity = nextVel;
    this.prev = x;
  }

  reset(): void {
    this.prev = null;
    this.vel = 0;
    this.accel = 0;
    this.velocity = 0;
  }
}

type BlinkPhase = 'idle' | 'closing' | 'hold' | 'opening';

const BLINK_CLOSE_SEC = 0.075;
const BLINK_HOLD_SEC = 0.035;
const BLINK_OPEN_SEC = 0.14;

export class Live2DPhysicsEngine {
  readonly chains: Record<PhysicsChainKey, MultiPendulumChain>;

  private readonly random: () => number;
  private readonly headX = new KinematicProbe();
  private readonly headY = new KinematicProbe();
  private readonly bodyX = new KinematicProbe();
  private readonly bodyY = new KinematicProbe();
  private readonly gazeX = new KinematicProbe();
  private readonly gazeY = new KinematicProbe();
  private readonly lids = new KinematicProbe();

  private breathPhase = 0;
  private blinkPhase: BlinkPhase = 'idle';
  private blinkT = 0;
  private blinkTimer = 0;
  private pendingDoubleBlink = false;
  private pendingImpulseX = 0;
  private pendingImpulseY = 0;

  constructor(opts: Live2DPhysicsEngineOptions = {}) {
    this.random = opts.random ?? Math.random;
    const chains = {} as Record<PhysicsChainKey, MultiPendulumChain>;
    for (const key of Object.keys(CHAIN_PRESETS) as PhysicsChainKey[]) {
      const preset = CHAIN_PRESETS[key];
      chains[key] = new MultiPendulumChain(preset.links, { inheritance: preset.inheritance });
    }
    this.chains = chains;
    this.blinkTimer = 1.2 + this.random() * 1.6;
  }

  /** Queues a fun bounce / pointer-drag kick, applied on the next `step`. Units ≈ rad/s. */
  triggerImpulse(vx: number, vy: number): void {
    if (Number.isFinite(vx)) this.pendingImpulseX = clamp(this.pendingImpulseX + vx, -20, 20);
    if (Number.isFinite(vy)) this.pendingImpulseY = clamp(this.pendingImpulseY + vy, -20, 20);
  }

  reset(): void {
    for (const c of Object.values(this.chains)) c.reset();
    for (const p of [this.headX, this.headY, this.bodyX, this.bodyY, this.gazeX, this.gazeY, this.lids]) p.reset();
    this.breathPhase = 0;
    this.blinkPhase = 'idle';
    this.blinkT = 0;
    this.blinkTimer = 1.2 + this.random() * 1.6;
    this.pendingDoubleBlink = false;
    this.pendingImpulseX = 0;
    this.pendingImpulseY = 0;
  }

  step(baseParams: ParamValues, config: PhysicsConfig, dt: number, options: PhysicsStepOptions = {}): ParamValues {
    const out = sanitizeParams(baseParams);
    const h = clamp(Number.isFinite(dt) ? dt : 1 / 60, MultiPendulumChain.MIN_DT, MultiPendulumChain.MAX_DT);

    // --- Breathing: slightly asymmetric inhale/exhale wave. ---------------------
    if (config.breathEnabled) {
      const speed = clamp(config.breathSpeed, 0.1, 4);
      this.breathPhase = (this.breathPhase + (h * Math.PI * 2 * speed) / 4.2) % (Math.PI * 2);
      const s = 0.5 - 0.5 * Math.cos(this.breathPhase);
      const wave = s * s * (3 - 2 * s); // ease → lingering at full lungs / empty
      const amp = clamp(config.breathAmp, 0, 1.5) / 1.5;
      out.ParamBreath = clamp01(out.ParamBreath + wave * amp);
    }

    // --- Auto-blink: multiplies the tracked openness so both blend cleanly. -----
    const autoBlink = options.enableAutoBlink ?? config.autoBlink;
    const closure = autoBlink ? this.advanceBlink(h, config.blinkIntervalSec) : this.cancelBlink();
    if (closure > 0) {
      out.ParamEyeLOpen *= 1 - closure;
      out.ParamEyeROpen *= 1 - closure;
    }

    // --- Kinematic probes (normalized to ~[-1, 1] ranges). -----------------------
    this.headX.update(out.ParamAngleX / 30 + (out.ParamAngleZ / 30) * 0.6, h);
    this.headY.update(out.ParamAngleY / 30, h);
    this.bodyX.update(out.ParamBodyAngleX / 12 + (out.ParamBodyAngleZ / 12) * 0.5, h);
    this.bodyY.update(out.ParamBodyAngleY / 10 + out.ParamBreath * 0.08, h);
    this.gazeX.update(out.ParamEyeBallX, h);
    this.gazeY.update(out.ParamEyeBallY, h);
    this.lids.update((out.ParamEyeLOpen + out.ParamEyeROpen) * 0.5, h);

    if (!config.enabled) {
      for (const c of Object.values(this.chains)) c.reset();
      this.pendingImpulseX = 0;
      this.pendingImpulseY = 0;
      for (const id of PHYSICS_OUTPUT_PARAMS) out[id] = 0;
      return out;
    }

    this.applyConfigScales(config);

    if (this.pendingImpulseX !== 0 || this.pendingImpulseY !== 0) {
      const ix = this.pendingImpulseX;
      const iy = this.pendingImpulseY;
      const c = this.chains;
      c.hairFront.impulse(ix);
      c.hairSide.impulse(ix * 0.9);
      c.hairBack.impulse(ix * 0.7);
      c.ahoge.impulse(ix * 1.3 + iy * 0.4);
      c.headwear.impulse(iy * 0.8 + Math.abs(ix) * 0.2);
      c.eyeJellyX.impulse(ix * 0.8);
      c.eyeJellyY.impulse(iy * 0.8);
      c.cloth.impulse(ix * 0.5);
      c.accessory.impulse(ix * 1.1);
      this.pendingImpulseX = 0;
      this.pendingImpulseY = 0;
    }

    // Head-space acceleration seen by anything attached to the skull.
    const headAx = this.headX.accel + this.bodyX.accel * 0.4;
    const headAy = -this.headY.accel * 0.7 + this.bodyY.accel * 0.5;
    const bodyAx = this.bodyX.accel + this.headX.accel * 0.15;
    const bodyAy = this.bodyY.accel;

    const c = this.chains;
    c.hairFront.step(headAx, headAy, h);
    c.hairSide.step(headAx, headAy, h);
    c.hairBack.step(headAx * 0.9, headAy + bodyAy * 0.3, h);
    c.ahoge.step(headAx * 1.1, headAy, h);
    c.headwear.step(headAx * 0.35, headAy * 1.4, h);
    c.eyeJellyX.step(this.gazeX.accel * 0.6 + headAx * 0.8, 0, h);
    c.eyeJellyY.step(-(this.gazeY.accel * 0.6) + headAy * 0.8, 0, h);
    // Blink velocity (not acceleration) kicks the lashes — fast lid motion = wiggle.
    c.lashWiggle.step(this.lids.velocity * 2.2, 0, h);
    c.cloth.step(bodyAx, bodyAy, h);
    c.accessory.step(headAx * 0.6 + bodyAx * 0.6, headAy * 0.5 + bodyAy * 0.5, h);

    const jelly = clamp(config.eyeJellyIntensity, 0, 2);
    out.ParamHairFront = c.hairFront.normalized(0);
    out.ParamHairSide1 = c.hairSide.normalized(0);
    out.ParamHairSide2 = c.hairSide.normalized(1);
    out.ParamHairBack1 = c.hairBack.normalized(0);
    out.ParamHairBack2 = c.hairBack.normalized(1);
    out.ParamAhoge = c.ahoge.normalized(0);
    out.ParamHeadwearBounce = c.headwear.normalized(0);
    // Jelly X is the inertial lag of the iris (opposes the drive), so expose it as-is.
    out.ParamEyeJellyX = clamp(c.eyeJellyX.normalized(0) * jelly, -1, 1);
    out.ParamEyeJellyY = clamp(-c.eyeJellyY.normalized(0) * jelly, -1, 1);
    out.ParamLashWiggle = c.lashWiggle.normalized(0);
    out.ParamClothSway = c.cloth.normalized(0);
    out.ParamAccessorySway = c.accessory.normalized(1);

    for (const id of PHYSICS_OUTPUT_PARAMS) {
      const v = out[id];
      out[id] = Number.isFinite(v) ? clamp(v, -1, 1) : 0;
    }
    return out;
  }

  private applyConfigScales(config: PhysicsConfig): void {
    const stiff = clamp(config.hairStiffness, 0.2, 3);
    const damp = clamp(config.hairDamping, 0.2, 3);
    const cloth = clamp(config.clothIntensity, 0, 2);
    const bounce = clamp(config.accessoryBounce, 0, 2);
    const jelly = clamp(config.eyeJellyIntensity, 0, 2);
    const c = this.chains;
    for (const hair of [c.hairFront, c.hairSide, c.hairBack, c.ahoge]) {
      hair.stiffnessScale = stiff;
      hair.dampingScale = damp;
    }
    c.ahoge.reactionScale = 0.5 + 0.5 * bounce;
    c.headwear.reactionScale = bounce;
    c.accessory.reactionScale = bounce;
    c.cloth.reactionScale = cloth;
    // Jelly reacts a bit more eagerly as intensity rises, output is scaled separately.
    c.eyeJellyX.reactionScale = 0.6 + 0.4 * jelly;
    c.eyeJellyY.reactionScale = 0.6 + 0.4 * jelly;
  }

  /** Returns current lid closure in [0,1] (1 = fully shut) and advances the blink FSM. */
  private advanceBlink(dt: number, intervalSec: number): number {
    switch (this.blinkPhase) {
      case 'idle': {
        this.blinkTimer -= dt;
        if (this.blinkTimer <= 0) {
          this.blinkPhase = 'closing';
          this.blinkT = 0;
        }
        return 0;
      }
      case 'closing': {
        this.blinkT += dt;
        const t = clamp01(this.blinkT / BLINK_CLOSE_SEC);
        if (t >= 1) {
          this.blinkPhase = 'hold';
          this.blinkT = 0;
        }
        return t * t; // accelerate shut
      }
      case 'hold': {
        this.blinkT += dt;
        if (this.blinkT >= BLINK_HOLD_SEC) {
          this.blinkPhase = 'opening';
          this.blinkT = 0;
        }
        return 1;
      }
      case 'opening': {
        this.blinkT += dt;
        const t = clamp01(this.blinkT / BLINK_OPEN_SEC);
        if (t >= 1) {
          this.blinkPhase = 'idle';
          this.blinkT = 0;
          if (this.pendingDoubleBlink) {
            this.pendingDoubleBlink = false;
            this.blinkTimer = 0.12 + this.random() * 0.08;
          } else {
            const base = clamp(Number.isFinite(intervalSec) ? intervalSec : 3.6, 0.8, 12);
            this.blinkTimer = base * (0.45 + this.random() * 1.1);
            this.pendingDoubleBlink = this.random() < 0.16;
          }
          return 0;
        }
        const e = 1 - t;
        return e * e * (3 - 2 * e); // ease-out reopening
      }
    }
  }

  private cancelBlink(): number {
    if (this.blinkPhase !== 'idle') {
      this.blinkPhase = 'idle';
      this.blinkT = 0;
      this.blinkTimer = 1 + this.random();
    }
    return 0;
  }
}

/** Copies params, replacing missing / non-finite values with defaults. */
function sanitizeParams(src: ParamValues): ParamValues {
  const out = { ...DEFAULT_PARAM_VALUES };
  for (const key of Object.keys(DEFAULT_PARAM_VALUES) as ParamId[]) {
    const v = src?.[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
  }
  return out;
}
