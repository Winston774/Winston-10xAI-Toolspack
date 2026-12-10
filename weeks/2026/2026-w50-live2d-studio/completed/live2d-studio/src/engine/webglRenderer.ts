/**
 * Clean-room zero-SDK WebGL2 2.5D renderer for BananaLive rigs.
 *
 * Pipeline per frame:
 *   1. Build a FrameCtx (angles, live pivots, eye / mouth / face geometry).
 *   2. For every part, deform its rest grid on the CPU:
 *        local deform (blink, gaze, mouth, brows, cheek puff, hair sway)
 *        → kinematic chain (Body → Neck → Head, all heads anchored to liveHeadPivot)
 *   3. Draw in z-order with premultiplied alpha, using the stencil buffer for
 *      eye / mouth / neck / face clipping plus the anime convention passes
 *      (bangs forehead shadow, 透眉, 透眼, starry gleam).
 */

import type {
  AnimeShaderConfig,
  CameraFraming,
  ParamValues,
  PartBounds,
  RigLandmarks,
  RigManifest,
  RigPartMeta,
  RigPartRole,
} from '../../shared/contracts';
import { CubicBezierPath1D, CubicBezierSurface4x4, clamp, clamp01, smoothstep } from './bezierWarp';

export type Vec2 = [number, number];

// ============================================================================
// Shaders
// ============================================================================

const MESH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;
uniform vec4 u_view;    // rig px -> clip: (sx, sy, tx, ty)
uniform vec4 u_xform;   // extra scale about (x, y) by z
uniform vec2 u_offset;  // extra rig-px offset (shadow passes)
out vec2 v_uv;
void main() {
  vec2 p = (a_pos - u_xform.xy) * u_xform.z + u_xform.xy + u_offset;
  gl_Position = vec4(p.x * u_view.x + u_view.z, p.y * u_view.y + u_view.w, 0.0, 1.0);
  v_uv = a_uv;
}`;

const MESH_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
uniform int u_mode;        // 0 normal | 1 stencil mask | 3 shadow multiply | 5 star gleam
uniform vec4 u_tint;
uniform float u_brighten;
uniform float u_blush;
uniform vec4 u_cheeks;     // uv of cheek L (xy) and cheek R (zw)
uniform vec2 u_cheekRadius;
uniform float u_time;
out vec4 o_color;
void main() {
  vec4 c = texture(u_tex, v_uv);
  if (u_mode == 1) {
    if (c.a < 0.08) discard;
    o_color = vec4(0.0);
    return;
  }
  if (u_mode == 3) {
    float a = c.a * u_alpha;
    o_color = vec4(u_tint.rgb * a, a);
    return;
  }
  if (u_mode == 5) {
    vec2 d = v_uv - 0.5;
    float ax = abs(d.x);
    float ay = abs(d.y);
    float spikeH = max(0.0, 1.0 - ax * 2.1) * max(0.0, 1.0 - ay * 18.0);
    float spikeV = max(0.0, 1.0 - ay * 2.1) * max(0.0, 1.0 - ax * 18.0);
    float diagA = max(0.0, 1.0 - length(d) * 3.4) * max(0.0, 1.0 - abs(d.x - d.y) * 16.0);
    float diagB = max(0.0, 1.0 - length(d) * 3.4) * max(0.0, 1.0 - abs(d.x + d.y) * 16.0);
    float core = exp(-dot(d, d) * 120.0);
    float s = clamp(pow(spikeH, 1.5) + pow(spikeV, 1.5) + 0.45 * (diagA + diagB) + core, 0.0, 1.0);
    float twinkle = 0.78 + 0.22 * sin(u_time * 7.0);
    float a = s * u_alpha * twinkle;
    o_color = vec4(vec3(1.0, 0.96, 0.82) * a, a);
    return;
  }
  c *= u_alpha;
  if (u_brighten > 0.0) {
    c.rgb += c.a * u_brighten * vec3(0.55, 0.52, 0.40);
  }
  if (u_blush > 0.0) {
    vec2 dl = (v_uv - u_cheeks.xy) / u_cheekRadius;
    vec2 dr = (v_uv - u_cheeks.zw) / u_cheekRadius;
    float g = clamp((exp(-dot(dl, dl) * 2.0) + exp(-dot(dr, dr) * 2.0)) * u_blush, 0.0, 1.0);
    vec3 warm = c.rgb * vec3(1.0, 0.80, 0.80) + vec3(0.20, 0.05, 0.07) * c.a;
    c.rgb = mix(c.rgb, warm, g * 0.8);
  }
  o_color = vec4(min(c.rgb, vec3(c.a)), c.a);
}`;

const LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
uniform vec4 u_view;
void main() {
  gl_Position = vec4(a_pos.x * u_view.x + u_view.z, a_pos.y * u_view.y + u_view.w, 0.0, 1.0);
}`;

const LINE_FS = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 o_color;
void main() { o_color = vec4(u_color.rgb * u_color.a, u_color.a); }`;

const MODE_NORMAL = 0;
const MODE_STENCIL = 1;
const MODE_SHADOW = 3;
const MODE_STAR = 5;

// ============================================================================
// Rig conventions
// ============================================================================

const STENCIL_EYE_L = 1;
const STENCIL_EYE_R = 2;
const STENCIL_MOUTH = 3;
const STENCIL_BODY = 4;
const STENCIL_FACE = 5;

const ROLE_MASK_REF: Partial<Record<RigPartRole, number>> = {
  eye_L_sclera: STENCIL_EYE_L,
  eye_R_sclera: STENCIL_EYE_R,
  mouth_cavity: STENCIL_MOUTH,
  body_inner: STENCIL_BODY,
  face_base: STENCIL_FACE,
};

/** Default clipping when a part has no explicit `clipBy`. */
const ROLE_DEFAULT_CLIP: Partial<Record<RigPartRole, RigPartRole>> = {
  eye_L_iris: 'eye_L_sclera',
  eye_L_pupil: 'eye_L_sclera',
  eye_L_highlight: 'eye_L_sclera',
  eye_R_iris: 'eye_R_sclera',
  eye_R_pupil: 'eye_R_sclera',
  eye_R_highlight: 'eye_R_sclera',
  mouth_teeth: 'mouth_cavity',
  mouth_tongue: 'mouth_cavity',
  neck_shadow: 'body_inner',
};

const NECK_ROLES = new Set<RigPartRole>(['body_inner', 'neck_chest', 'neck_shadow']);
const BANGS_ROLES = new Set<RigPartRole>(['hair_bangs_center', 'hair_bangs_sides']);
const MOUTH_ROLES = new Set<RigPartRole>(['mouth_cavity', 'mouth_teeth', 'mouth_tongue', 'mouth_open', 'mouth_closed']);

/** Spherical depth parallax per role (+ = toward viewer). */
function defaultDepth(role: RigPartRole): number {
  switch (role) {
    case 'ear_L':
    case 'ear_R':
      return -0.65;
    case 'face_base':
      return 0;
    case 'nose':
      return 1.25;
    case 'hair_bangs_center':
    case 'hair_bangs_sides':
      return 1.15;
    case 'back_hair':
    case 'back_hair_left':
    case 'back_hair_right':
    case 'back_hair_accent':
      return -0.85;
    case 'hair_crown':
      return 0.35;
    case 'hair_side_L':
    case 'hair_side_R':
      return 0.3;
    case 'ahoge':
      return 0.5;
    case 'headwear':
      return 0.45;
    default:
      if (role.startsWith('eye_') || role.startsWith('brow_') || role.startsWith('mouth_')) return 0.85;
      return 0;
  }
}

type PartKind = 'head' | 'neck' | 'body';

function classifyPart(meta: RigPartMeta, lm: RigLandmarks): PartKind {
  if (NECK_ROLES.has(meta.role)) return 'neck';
  if (meta.group === 'hair' || meta.group === 'head' || meta.group === 'face') return 'head';
  if (meta.role === 'headwear' || meta.role === 'ahoge') return 'head';
  if (meta.group === 'accessory') return meta.pivot[1] < lm.neckPivot[1] ? 'head' : 'body';
  return 'body';
}

// ============================================================================
// Framing math (shared with the Tune tab)
// ============================================================================

export interface FramingTransform {
  scale: number; // rig px -> view px
  tx: number;
  ty: number;
}

export function computeFramingTransform(
  rigWidth: number,
  rigHeight: number,
  viewWidth: number,
  viewHeight: number,
  framing: CameraFraming,
): FramingTransform {
  const zoom = clamp(Number.isFinite(framing.zoom) ? framing.zoom : 1, 0.1, 8);
  const scale = Math.min(viewWidth / Math.max(1, rigWidth), viewHeight / Math.max(1, rigHeight)) * zoom;
  const tx = viewWidth * 0.5 + (framing.offsetX || 0) * viewWidth - rigWidth * 0.5 * scale;
  const ty = viewHeight * 0.5 + (framing.offsetY || 0) * viewHeight - rigHeight * 0.5 * scale;
  return { scale, tx, ty };
}

export interface ViewRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Maps a pointer position (client px) to normalized rig coords [0..1] for the
 * given framing. Pure function — the renderer exposes a bound convenience method.
 */
export function canvasToRigNormalized(
  clientX: number,
  clientY: number,
  framing: CameraFraming,
  rect: ViewRect,
  rigWidth: number,
  rigHeight: number,
): Vec2 {
  const t = computeFramingTransform(rigWidth, rigHeight, rect.width, rect.height, framing);
  const rx = (clientX - rect.left - t.tx) / t.scale;
  const ry = (clientY - rect.top - t.ty) / t.scale;
  return [rx / Math.max(1, rigWidth), ry / Math.max(1, rigHeight)];
}

/** Inverse of `canvasToRigNormalized`: normalized rig coords → client px. */
export function rigNormalizedToCanvas(
  nx: number,
  ny: number,
  framing: CameraFraming,
  rect: ViewRect,
  rigWidth: number,
  rigHeight: number,
): Vec2 {
  const t = computeFramingTransform(rigWidth, rigHeight, rect.width, rect.height, framing);
  return [rect.left + t.tx + nx * rigWidth * t.scale, rect.top + t.ty + ny * rigHeight * t.scale];
}

// ============================================================================
// Runtime structures
// ============================================================================

interface RenderPart {
  meta: RigPartMeta;
  kind: PartKind;
  depth: number;
  cols: number;
  rows: number;
  rest: Float32Array; // rig px (x, y)
  uv: Float32Array; // normalized part-local (u, v) — also the texture coords
  pos: Float32Array; // deformed rig px
  indexCount: number;
  wireCount: number;
  borderCount: number;
  vao: WebGLVertexArrayObject;
  lineVao: WebGLVertexArrayObject;
  posBuf: WebGLBuffer;
  uvBuf: WebGLBuffer;
  idxBuf: WebGLBuffer;
  lineIdxBuf: WebGLBuffer;
  tex: WebGLTexture | null;
  centerX: number;
  centerY: number;
}

interface EyeGeom {
  cx: number;
  cy: number;
  w: number;
  h: number;
  closureY: number;
  open: number;
  smile: number;
  closedMix: number;
  hasClosed: boolean;
}

interface MouthGeom {
  cx: number;
  cy: number;
  w: number;
  h: number;
  open: number;
  openMix: number;
}

interface FrameCtx {
  p: ParamValues;
  shader: AnimeShaderConfig;
  W: number;
  H: number;
  time: number;
  // head
  sinYaw: number;
  sinPitch: number;
  foreX: number;
  foreY: number;
  rollCos: number;
  rollSin: number;
  roll: number;
  headR: number;
  headPivot: Vec2;
  faceCenter: Vec2;
  bxPivot: number;
  byPivot: number;
  headShift: Vec2;
  // body
  bodyPivot: Vec2;
  bodyCosRoll: number;
  bodySinRoll: number;
  bodyForeX: number;
  bodySinX: number;
  bodySinY: number;
  // chain
  neckLive: Vec2;
  headBody: Vec2;
  liveHead: Vec2;
  // features
  eyeL: EyeGeom;
  eyeR: EyeGeom;
  mouth: MouthGeom;
  face: PartBounds;
  shoulderL: Vec2;
  shoulderR: Vec2;
}

export interface RenderOptions {
  clearTransparent?: boolean;
  selectedPartId?: string | null;
}

export interface DebugOverlayOptions {
  showWireframe?: boolean;
  showPivots?: boolean;
  showBounds?: boolean;
  selectedPartId?: string | null;
  labels?: boolean;
}

const deg2rad = (d: number) => (d * Math.PI) / 180;

// ============================================================================
// Renderer
// ============================================================================

export class Live2DWebGLRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;

  private meshProgram: WebGLProgram;
  private lineProgram: WebGLProgram;
  private meshU: Record<string, WebGLUniformLocation | null> = {};
  private lineU: Record<string, WebGLUniformLocation | null> = {};
  private emptyTex: WebGLTexture;
  private debugVao: WebGLVertexArrayObject;
  private debugBuf: WebGLBuffer;

  private rig: RigManifest | null = null;
  private parts: RenderPart[] = [];
  private partById = new Map<string, RenderPart>();
  private maskRefByPartId = new Map<string, number>();
  private clipRefByPartId = new Map<string, number>();
  private loadGeneration = 0;
  private pixelRatio = 1;
  private disposed = false;
  private contextLost = false;
  private lastView: FramingTransform = { scale: 1, tx: 0, ty: 0 };
  private lastFrame: FrameCtx | null = null;
  private readonly startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();

  private readonly faceSurface = new CubicBezierSurface4x4();
  private readonly browPath = new CubicBezierPath1D();
  private readonly lipPath = new CubicBezierPath1D();
  private readonly tmpA: Vec2 = [0, 0];
  private readonly tmpB: Vec2 = [0, 0];

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
  };
  private readonly onContextRestored = () => {
    this.contextLost = false;
    this.initGpuState();
    if (this.rig) void this.loadRig(this.rig);
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser');
    this.gl = gl;
    this.pixelRatio = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
    // Assigned in initGpuState (definite assignment for the compiler).
    this.meshProgram = null as unknown as WebGLProgram;
    this.lineProgram = null as unknown as WebGLProgram;
    this.emptyTex = null as unknown as WebGLTexture;
    this.debugVao = null as unknown as WebGLVertexArrayObject;
    this.debugBuf = null as unknown as WebGLBuffer;
    this.initGpuState();
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  // --------------------------------------------------------------------------
  // GPU setup
  // --------------------------------------------------------------------------

  private initGpuState(): void {
    const gl = this.gl;
    this.meshProgram = this.buildProgram(MESH_VS, MESH_FS);
    this.lineProgram = this.buildProgram(LINE_VS, LINE_FS);
    this.meshU = {};
    for (const name of [
      'u_view',
      'u_xform',
      'u_offset',
      'u_tex',
      'u_alpha',
      'u_mode',
      'u_tint',
      'u_brighten',
      'u_blush',
      'u_cheeks',
      'u_cheekRadius',
      'u_time',
    ]) {
      this.meshU[name] = gl.getUniformLocation(this.meshProgram, name);
    }
    this.lineU = {
      u_view: gl.getUniformLocation(this.lineProgram, 'u_view'),
      u_color: gl.getUniformLocation(this.lineProgram, 'u_color'),
    };

    this.emptyTex = this.createTexture(null);
    this.debugVao = gl.createVertexArray()!;
    this.debugBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.debugVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.debugBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  private buildProgram(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        const log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error(`Shader compile failed: ${log}`);
      }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'a_pos');
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error(`Program link failed: ${log}`);
    }
    return prog;
  }

  private createTexture(source: TexImageSource | null): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (source) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  private static loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to load part image: ${url}`));
      img.src = url;
    });
  }

  // --------------------------------------------------------------------------
  // Rig loading
  // --------------------------------------------------------------------------

  get loadedRig(): RigManifest | null {
    return this.rig;
  }

  async loadRig(rig: RigManifest): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.loadGeneration;
    const images = await Promise.all(
      rig.parts.map((p) =>
        Live2DWebGLRenderer.loadImage(p.src).catch((err: unknown) => {
          console.warn('[Live2DWebGLRenderer]', err);
          return null;
        }),
      ),
    );
    if (generation !== this.loadGeneration || this.disposed) return; // superseded

    this.releaseRigResources();
    this.rig = rig;
    const order = rig.parts.map((meta, i) => ({ meta, i, img: images[i] }));
    order.sort((a, b) => a.meta.zIndex - b.meta.zIndex || a.i - b.i);
    for (const { meta, img } of order) {
      const rp = this.buildPart(meta, rig, img);
      this.parts.push(rp);
      this.partById.set(meta.id, rp);
    }
    this.resolveStencilRefs();
  }

  private buildPart(meta: RigPartMeta, rig: RigManifest, img: HTMLImageElement | null): RenderPart {
    const gl = this.gl;
    const cols = clamp(Math.round(meta.meshCols) || 1, 1, 64);
    const rows = clamp(Math.round(meta.meshRows) || 1, 1, 64);
    const vx = cols + 1;
    const vy = rows + 1;
    const n = vx * vy;
    const rest = new Float32Array(n * 2);
    const uv = new Float32Array(n * 2);
    const b = meta.bounds;
    for (let r = 0; r < vy; r++) {
      for (let c = 0; c < vx; c++) {
        const k = (r * vx + c) * 2;
        const u = c / cols;
        const v = r / rows;
        uv[k] = u;
        uv[k + 1] = v;
        rest[k] = b.x + u * b.w;
        rest[k + 1] = b.y + v * b.h;
      }
    }
    const tris: number[] = [];
    const lines: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i0 = r * vx + c;
        const i1 = i0 + 1;
        const i2 = i0 + vx;
        const i3 = i2 + 1;
        // Alternate the diagonal for a symmetric deformation response.
        if ((r + c) % 2 === 0) tris.push(i0, i2, i1, i1, i2, i3);
        else tris.push(i0, i2, i3, i0, i3, i1);
      }
    }
    for (let r = 0; r < vy; r++) for (let c = 0; c < cols; c++) lines.push(r * vx + c, r * vx + c + 1);
    for (let c = 0; c < vx; c++) for (let r = 0; r < rows; r++) lines.push(r * vx + c, (r + 1) * vx + c);
    const wireCount = lines.length;
    for (let c = 0; c < cols; c++) lines.push(c, c + 1, rows * vx + c, rows * vx + c + 1);
    for (let r = 0; r < rows; r++) lines.push(r * vx, (r + 1) * vx, r * vx + cols, (r + 1) * vx + cols);
    const borderCount = lines.length - wireCount;

    const vao = gl.createVertexArray()!;
    const posBuf = gl.createBuffer()!;
    const uvBuf = gl.createBuffer()!;
    const idxBuf = gl.createBuffer()!;
    const lineIdxBuf = gl.createBuffer()!;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, rest, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(tris), gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    const lineVao = gl.createVertexArray()!;
    gl.bindVertexArray(lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineIdxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(lines), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    return {
      meta,
      kind: classifyPart(meta, rig.landmarks),
      depth: meta.parallaxScale ?? defaultDepth(meta.role),
      cols,
      rows,
      rest,
      uv,
      pos: new Float32Array(rest),
      indexCount: tris.length,
      wireCount,
      borderCount,
      vao,
      lineVao,
      posBuf,
      uvBuf,
      idxBuf,
      lineIdxBuf,
      tex: img ? this.createTexture(img) : null,
      centerX: b.x + b.w * 0.5,
      centerY: b.y + b.h * 0.5,
    };
  }

  private resolveStencilRefs(): void {
    this.maskRefByPartId.clear();
    this.clipRefByPartId.clear();
    const firstByRole = new Map<RigPartRole, RenderPart>();
    for (const rp of this.parts) {
      if (!firstByRole.has(rp.meta.role)) firstByRole.set(rp.meta.role, rp);
      const ref = ROLE_MASK_REF[rp.meta.role];
      if (ref) this.maskRefByPartId.set(rp.meta.id, ref);
    }
    let nextRef = 6;
    const maskRefFor = (mask: RenderPart): number => {
      let ref = this.maskRefByPartId.get(mask.meta.id);
      if (!ref) {
        ref = Math.min(255, nextRef++);
        this.maskRefByPartId.set(mask.meta.id, ref);
      }
      return ref;
    };
    for (const rp of this.parts) {
      let mask: RenderPart | undefined;
      if (rp.meta.clipBy) {
        mask = this.partById.get(rp.meta.clipBy) ?? firstByRole.get(rp.meta.clipBy as RigPartRole);
      } else {
        const role = ROLE_DEFAULT_CLIP[rp.meta.role];
        if (role) mask = firstByRole.get(role);
      }
      if (mask && mask !== rp) this.clipRefByPartId.set(rp.meta.id, maskRefFor(mask));
    }
  }

  private releaseRigResources(): void {
    const gl = this.gl;
    for (const rp of this.parts) {
      gl.deleteVertexArray(rp.vao);
      gl.deleteVertexArray(rp.lineVao);
      gl.deleteBuffer(rp.posBuf);
      gl.deleteBuffer(rp.uvBuf);
      gl.deleteBuffer(rp.idxBuf);
      gl.deleteBuffer(rp.lineIdxBuf);
      if (rp.tex) gl.deleteTexture(rp.tex);
    }
    this.parts = [];
    this.partById.clear();
    this.maskRefByPartId.clear();
    this.clipRefByPartId.clear();
    this.rig = null;
    this.lastFrame = null;
  }

  // --------------------------------------------------------------------------
  // Sizing & coordinate helpers
  // --------------------------------------------------------------------------

  setPixelRatio(ratio: number): void {
    this.pixelRatio = clamp(ratio || 1, 0.25, 4);
  }

  /** Resizes the drawing buffer. Without args it follows the element's CSS size × pixel ratio. */
  resize(width?: number, height?: number): void {
    let w = width;
    let h = height;
    if (w === undefined || h === undefined) {
      const cw = this.canvas.clientWidth;
      const ch = this.canvas.clientHeight;
      if (cw <= 0 || ch <= 0) return;
      w = Math.round(cw * this.pixelRatio);
      h = Math.round(ch * this.pixelRatio);
    }
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  /** Pointer → normalized rig coords using this canvas' on-screen rect. */
  canvasToRigNormalized(clientX: number, clientY: number, framing: CameraFraming): Vec2 {
    const rect = this.canvas.getBoundingClientRect();
    const rig = this.rig;
    return canvasToRigNormalized(clientX, clientY, framing, rect, rig?.canvasWidth ?? 1, rig?.canvasHeight ?? 1);
  }

  /** Live (deformed) head pivot from the last rendered frame, normalized rig coords. */
  getLiveHeadPivotNormalized(): Vec2 | null {
    const f = this.lastFrame;
    return f ? [f.liveHead[0] / f.W, f.liveHead[1] / f.H] : null;
  }

  /**
   * Screen-normalized [0..1] anchor near the top-right of the head (for FX bubbles),
   * based on the last rendered frame.
   */
  getHeadAnchorScreenNormalized(framing: CameraFraming): { x: number; y: number; size: number } | null {
    const f = this.lastFrame;
    if (!f) return null;
    const bw = this.canvas.width || 1;
    const bh = this.canvas.height || 1;
    const t = computeFramingTransform(f.W, f.H, bw, bh, framing);
    const x = (f.liveHead[0] + f.headR * 0.9) * t.scale + t.tx;
    const y = (f.liveHead[1] - f.headR * 1.9) * t.scale + t.ty;
    return { x: x / bw, y: y / bh, size: (f.headR * 2 * t.scale) / bh };
  }

  // --------------------------------------------------------------------------
  // Kinematic chain (public API works in rig canvas pixels)
  // --------------------------------------------------------------------------

  /** Torso transform around `bodyPivot`: breathing expansion + ParamBodyAngleX/Y/Z. */
  evalBodyPoint(x: number, y: number, params: ParamValues, landmarks?: RigLandmarks): Vec2 {
    const f = this.makeFrameCtx(params, null, landmarks);
    const out: Vec2 = [0, 0];
    if (f) this.bodyPoint(x, y, f, out);
    return out;
  }

  /** Neck band blend (0% → 45% → 100% of head motion) applied to a body-space point. */
  applyNeckDeform(x: number, y: number, params: ParamValues, landmarks?: RigLandmarks): Vec2 {
    const f = this.makeFrameCtx(params, null, landmarks);
    const out: Vec2 = [x, y];
    if (f) this.neckPoint(x, y, f, out);
    return out;
  }

  private bodyPoint(x: number, y: number, f: FrameCtx, out: Vec2): void {
    const bp = f.bodyPivot;
    let dx = x - bp[0];
    let dy = y - bp[1];
    const upper = clamp01(-dy / (f.H * 0.35));
    const br = f.p.ParamBreath;
    // Breathing: upper torso expands slightly upward, shoulders lift a touch.
    dy = dy * (1 + br * 0.012 * upper) - br * f.H * 0.0035 * upper;
    dx = dx * (1 + br * 0.005 * upper);
    // Body turn: horizontal foreshortening + upper body slide.
    dx = dx * f.bodyForeX + f.bodySinX * f.H * 0.05 * upper;
    // Body lean: torso shortens and drops a little when leaning forward.
    dy = dy * (1 - f.bodySinY * 0.06 * upper) + f.bodySinY * f.H * 0.012 * upper;
    out[0] = bp[0] + dx * f.bodyCosRoll - dy * f.bodySinRoll;
    out[1] = bp[1] + dx * f.bodySinRoll + dy * f.bodyCosRoll;
  }

  private neckPoint(x: number, y: number, f: FrameCtx, out: Vec2): void {
    const n = f.neckLive;
    const hb = f.headBody;
    const sx = hb[0] - n[0];
    const sy = hb[1] - n[1];
    const len2 = sx * sx + sy * sy || 1;
    const t = clamp01(((x - n[0]) * sx + (y - n[1]) * sy) / len2);
    // Smooth 3-tier cubic: w(0)=0, w(0.5)=0.45, w(1)=1, w'(0)=0, monotone.
    const w = t * t * (2.6 - 1.6 * t);
    if (w <= 0) {
      out[0] = x;
      out[1] = y;
      return;
    }
    const a = w * f.roll;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dx = x - n[0];
    const dy = y - n[1];
    out[0] = n[0] + dx * c - dy * s + w * f.headShift[0];
    out[1] = n[1] + dx * s + dy * c + w * f.headShift[1];
  }

  /**
   * 2.5D head transform: separable cylindrical bulge + per-part depth parallax
   * (x depends only on yaw, y only on pitch → no diagonal shear), then true 2D
   * roll, anchored to liveHeadPivot.
   */
  private headPoint(x: number, y: number, depth: number, f: FrameCtx, out: Vec2): void {
    const R = f.headR;
    const dx = x - f.headPivot[0];
    const dy = y - f.headPivot[1];
    const cx = (x - f.faceCenter[0]) / R;
    const cy = (y - f.faceCenter[1]) / (R * 1.15);
    const bx = Math.sqrt(Math.max(0, 1 - cx * cx));
    const by = Math.sqrt(Math.max(0, 1 - cy * cy));
    const zx = R * (0.3 * (bx - f.bxPivot) + 0.3 * depth);
    const zy = R * (0.24 * (by - f.byPivot) + 0.22 * depth);
    const x1 = dx * f.foreX + zx * f.sinYaw;
    const y1 = dy * f.foreY - zy * f.sinPitch;
    out[0] = f.liveHead[0] + x1 * f.rollCos - y1 * f.rollSin;
    out[1] = f.liveHead[1] + x1 * f.rollSin + y1 * f.rollCos;
  }

  // --------------------------------------------------------------------------
  // Frame context
  // --------------------------------------------------------------------------

  private findPart(role: RigPartRole): RenderPart | undefined {
    for (const rp of this.parts) if (rp.meta.role === role) return rp;
    return undefined;
  }

  private makeFrameCtx(params: ParamValues, shader: AnimeShaderConfig | null, landmarks?: RigLandmarks): FrameCtx | null {
    const rig = this.rig;
    const lm = landmarks ?? rig?.landmarks;
    if (!lm) return null;
    const W = rig?.canvasWidth ?? 1;
    const H = rig?.canvasHeight ?? 1;
    const p = params;
    const px = (v: [number, number]): Vec2 => [v[0] * W, v[1] * H];

    const faceRp = this.findPart('face_base');
    const headPivot = px(lm.headPivot);
    const face: PartBounds = faceRp
      ? faceRp.meta.bounds
      : { x: headPivot[0] - W * 0.12, y: headPivot[1] - H * 0.26, w: W * 0.24, h: H * 0.26 };
    const headR = Math.max(8, face.w * 0.5);
    const faceCenter: Vec2 = [face.x + face.w * 0.5, face.y + face.h * 0.5];

    const yaw = deg2rad(clamp(p.ParamAngleX, -45, 45));
    const pitch = deg2rad(clamp(p.ParamAngleY, -45, 45)) * 0.85;
    const roll = -deg2rad(clamp(p.ParamAngleZ, -45, 45));
    const bodyX = deg2rad(clamp(p.ParamBodyAngleX, -30, 30));
    const bodyY = deg2rad(clamp(p.ParamBodyAngleY, -30, 30));
    const bodyZ = -deg2rad(clamp(p.ParamBodyAngleZ, -30, 30));

    const pcx = (headPivot[0] - faceCenter[0]) / headR;
    const pcy = (headPivot[1] - faceCenter[1]) / (headR * 1.15);

    const f: FrameCtx = {
      p,
      shader: shader ?? {
        translucentBrowsAlpha: 0,
        translucentLashesAlpha: 0,
        bangsShadowStrength: 0,
        neckShadowStrength: 0,
        showWireframe: false,
        showPivots: false,
        showBounds: false,
      },
      W,
      H,
      time: ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - this.startTime) / 1000,
      sinYaw: Math.sin(yaw),
      sinPitch: Math.sin(pitch),
      foreX: 1 - (1 - Math.cos(yaw)) * 0.7,
      foreY: 1 - (1 - Math.cos(pitch)) * 0.6,
      roll,
      rollCos: Math.cos(roll),
      rollSin: Math.sin(roll),
      headR,
      headPivot,
      faceCenter,
      bxPivot: Math.sqrt(Math.max(0, 1 - pcx * pcx)),
      byPivot: Math.sqrt(Math.max(0, 1 - pcy * pcy)),
      headShift: [Math.sin(yaw) * headR * 0.1, -Math.sin(pitch) * headR * 0.06],
      bodyPivot: px(lm.bodyPivot),
      bodyCosRoll: Math.cos(bodyZ),
      bodySinRoll: Math.sin(bodyZ),
      bodyForeX: 1 - (1 - Math.cos(bodyX)) * 0.6,
      bodySinX: Math.sin(bodyX),
      bodySinY: Math.sin(bodyY),
      neckLive: [0, 0],
      headBody: [0, 0],
      liveHead: [0, 0],
      eyeL: null as unknown as EyeGeom,
      eyeR: null as unknown as EyeGeom,
      mouth: null as unknown as MouthGeom,
      face,
      shoulderL: px(lm.shoulderL),
      shoulderR: px(lm.shoulderR),
    };

    // Body → Neck → Head: the single source of truth for where the head sits.
    const neckRest = px(lm.neckPivot);
    this.bodyPoint(neckRest[0], neckRest[1], f, f.neckLive);
    this.bodyPoint(headPivot[0], headPivot[1], f, f.headBody);
    this.neckPoint(f.headBody[0], f.headBody[1], f, f.liveHead);

    f.eyeL = this.eyeGeom('L', px(lm.eyeCenterL), p.ParamEyeLOpen, p.ParamEyeLSmile, W, H);
    f.eyeR = this.eyeGeom('R', px(lm.eyeCenterR), p.ParamEyeROpen, p.ParamEyeRSmile, W, H);

    const closed = this.findPart('mouth_closed');
    const opened = this.findPart('mouth_open') ?? this.findPart('mouth_cavity');
    const mc = px(lm.mouthCenter);
    const mw = closed?.meta.bounds.w ?? opened?.meta.bounds.w ?? W * 0.06;
    const mh = opened?.meta.bounds.h ?? mw * 0.55;
    const open = clamp(p.ParamMouthOpenY, 0, 1.2);
    f.mouth = { cx: mc[0], cy: mc[1], w: mw, h: mh, open, openMix: smoothstep(0.08, 0.28, open) };
    return f;
  }

  private eyeGeom(side: 'L' | 'R', center: Vec2, openParam: number, smileParam: number, W: number, H: number): EyeGeom {
    const sclera = this.findPart(side === 'L' ? 'eye_L_sclera' : 'eye_R_sclera');
    const b = sclera?.meta.bounds;
    const cx = b ? b.x + b.w * 0.5 : center[0];
    const cy = b ? b.y + b.h * 0.5 : center[1];
    const w = b?.w ?? W * 0.07;
    const h = b?.h ?? H * 0.045;
    const open = clamp(Number.isFinite(openParam) ? openParam : 1, 0, 1.2);
    const hasClosed = !!this.findPart(side === 'L' ? 'eye_L_closed' : 'eye_R_closed');
    return {
      cx,
      cy,
      w,
      h,
      closureY: cy + h * 0.22,
      open,
      smile: clamp01(smileParam),
      closedMix: hasClosed ? 1 - smoothstep(0.05, 0.25, open) : 0,
      hasClosed,
    };
  }

  // --------------------------------------------------------------------------
  // Per-part deformation
  // --------------------------------------------------------------------------

  private deformPart(rp: RenderPart, f: FrameCtx): void {
    const { rest, uv, pos } = rp;
    const role = rp.meta.role;
    const n = rest.length / 2;
    const a = this.tmpA;
    const b = this.tmpB;
    this.preparePart(rp, f);
    for (let i = 0; i < n; i++) {
      const k = i * 2;
      this.localDeform(rp, rest[k], rest[k + 1], uv[k], uv[k + 1], f, a);
      if (rp.kind === 'head') {
        this.headPoint(a[0], a[1], rp.depth, f, b);
      } else {
        this.bodyPoint(a[0], a[1], f, b);
        if (rp.kind === 'neck') this.neckPoint(b[0], b[1], f, b);
      }
      pos[k] = b[0];
      pos[k + 1] = b[1];
    }
    if (role === 'eye_L_highlight' || role === 'eye_R_highlight') {
      // keep center cached for the starry gleam pass
      let sx = 0;
      let sy = 0;
      for (let i = 0; i < n; i++) {
        sx += pos[i * 2];
        sy += pos[i * 2 + 1];
      }
      rp.centerX = sx / n;
      rp.centerY = sy / n;
    }
  }

  /** Per-part setup of shared Bézier evaluators before the vertex loop. */
  private preparePart(rp: RenderPart, f: FrameCtx): void {
    const role = rp.meta.role;
    const p = f.p;
    if (role === 'face_base') {
      const s = this.faceSurface;
      s.reset();
      const W = f.face.w;
      const H = f.face.h;
      const puff = clamp01(p.ParamCheekPuff);
      if (puff > 0) {
        for (let j = 2; j <= 3; j++) {
          const k = j === 2 ? 0.75 : 0.5;
          s.setControl(0, j, -puff * W * 0.055 * k, puff * H * 0.004);
          s.setControl(3, j, puff * W * 0.055 * k, puff * H * 0.004);
          s.setControl(1, j, -puff * W * 0.02 * k, puff * H * 0.008);
          s.setControl(2, j, puff * W * 0.02 * k, puff * H * 0.008);
        }
      }
      const jaw = f.mouth.open * H * 0.022;
      if (jaw > 0) {
        s.addControl(1, 3, 0, jaw);
        s.addControl(2, 3, 0, jaw);
        s.addControl(0, 3, 0, jaw * 0.4);
        s.addControl(3, 3, 0, jaw * 0.4);
      }
    } else if (role === 'brow_L' || role === 'brow_R') {
      const L = role === 'brow_L';
      CubicBezierPath1D.brow(
        L ? p.ParamBrowLY : p.ParamBrowRY,
        L ? p.ParamBrowLAngle : p.ParamBrowRAngle,
        L ? p.ParamBrowLForm : p.ParamBrowRForm,
        rp.meta.bounds.h * 1.1,
        this.browPath,
      );
    } else if (MOUTH_ROLES.has(role)) {
      CubicBezierPath1D.lips(clamp(p.ParamMouthForm, -1, 1), f.mouth.h * 0.22, this.lipPath);
    }
  }

  private localDeform(rp: RenderPart, x0: number, y0: number, u: number, v: number, f: FrameCtx, out: Vec2): void {
    const meta = rp.meta;
    const role = meta.role;
    const p = f.p;
    let x = x0;
    let y = y0;

    switch (role) {
      case 'face_base': {
        if (!this.faceSurface.isIdentity()) {
          const d = this.faceSurface.evaluate(u, v, this.tmpB);
          x += d[0];
          y += d[1];
        }
        break;
      }
      case 'eye_L_sclera':
      case 'eye_R_sclera':
      case 'eye_L_closed':
      case 'eye_R_closed':
      case 'eye_L_lashes_upper':
      case 'eye_R_lashes_upper':
      case 'eye_L_lashes_lower':
      case 'eye_R_lashes_lower':
      case 'eye_L_iris':
      case 'eye_R_iris':
      case 'eye_L_pupil':
      case 'eye_R_pupil':
      case 'eye_L_highlight':
      case 'eye_R_highlight': {
        const e = role.startsWith('eye_L') ? f.eyeL : f.eyeR;
        const sq = e.open * (1 - 0.3 * e.smile);
        if (role.endsWith('sclera')) {
          y = e.closureY + (y - e.closureY) * sq;
          if (y > e.cy) y -= e.smile * e.h * 0.18 * clamp01((y - e.cy) / (e.h * 0.5));
        } else if (role.endsWith('lashes_upper')) {
          const lidTop = e.cy - e.h * 0.5;
          y += (1 - sq) * (e.closureY - lidTop);
          // Closed lashes curve into a soft arc; wiggle adds high-frequency life.
          const arc = Math.sin(u * Math.PI);
          y += (1 - clamp01(sq)) * arc * e.h * 0.08;
          y += p.ParamLashWiggle * e.h * 0.05 * arc;
          x += p.ParamLashWiggle * e.w * 0.012;
        } else if (role.endsWith('lashes_lower')) {
          const lidBottom = e.cy + e.h * 0.5;
          y += (1 - clamp01(sq)) * (e.closureY - lidBottom) * 0.4;
          y -= e.smile * e.h * 0.28 * (0.6 + 0.4 * Math.sin(u * Math.PI));
        } else if (role.endsWith('closed')) {
          y -= e.smile * e.h * 0.12 * Math.sin(u * Math.PI);
        } else {
          // iris / pupil / highlight: gaze + liquid jelly, clipped by the sclera stencil.
          const hl = role.endsWith('highlight');
          const gx = clamp(p.ParamEyeBallX, -1, 1);
          const gy = clamp(p.ParamEyeBallY, -1, 1);
          const gain = hl ? 0.75 : 1;
          const jelly = hl ? 1.6 : 1;
          x += gx * e.w * 0.2 * gain + p.ParamEyeJellyX * e.w * 0.06 * jelly;
          y += -gy * e.h * 0.22 * gain + p.ParamEyeJellyY * e.h * 0.07 * jelly;
          if (hl) {
            const starry = clamp01(p.ParamEyeStarry);
            const s = 1 + 0.35 * starry;
            x = rp.meta.bounds.x + rp.meta.bounds.w * 0.5 + (x - rp.meta.bounds.x - rp.meta.bounds.w * 0.5) * s;
            y = rp.meta.bounds.y + rp.meta.bounds.h * 0.5 + (y - rp.meta.bounds.y - rp.meta.bounds.h * 0.5) * s;
          }
        }
        break;
      }
      case 'brow_L':
      case 'brow_R': {
        const b = meta.bounds;
        const onLeft = b.x + b.w * 0.5 < f.faceCenter[0];
        const along = onLeft ? 1 - u : u; // 0 at the inner (nose-side) end
        y += this.browPath.evaluate(along);
        break;
      }
      case 'mouth_cavity':
      case 'mouth_teeth':
      case 'mouth_tongue':
      case 'mouth_open':
      case 'mouth_closed': {
        const m = f.mouth;
        const funnel = clamp01(p.ParamMouthFunnel);
        const pucker = clamp01(p.ParamMouthPucker);
        const form = clamp(p.ParamMouthForm, -1, 1);
        const widthScale = 1 - 0.26 * funnel - 0.36 * pucker + 0.06 * Math.max(0, form);
        let dx = (x - m.cx) * widthScale + clamp(p.ParamMouthX, -1, 1) * m.w * 0.12;
        let dy = y - m.cy;
        const lipU = clamp01((x - (m.cx - m.w * 0.5)) / Math.max(1, m.w));
        const lipY = this.lipPath.evaluate(lipU);
        const top = -m.h * 0.3;
        if (role === 'mouth_closed') {
          dy = dy * (1 + 0.25 * pucker) + lipY;
        } else if (role === 'mouth_cavity') {
          const sY = m.open * (1 + 0.3 * funnel + 0.15 * pucker);
          dy = top + (dy - top) * sY + lipY * 0.6;
        } else if (role === 'mouth_open') {
          const sY = 0.35 + 0.65 * m.open * (1 + 0.2 * funnel);
          dy = top + (dy - top) * sY + lipY * 0.8;
        } else if (role === 'mouth_teeth') {
          dy += lipY * 0.5;
        } else {
          dy += (m.open - 0.7) * m.h * 0.25 + lipY * 0.3;
          dx *= 1 + 0.1 * funnel;
        }
        x = m.cx + dx;
        y = m.cy + dy;
        break;
      }
      case 'arm_L':
      case 'arm_R':
      case 'forearm_L':
      case 'forearm_R':
      case 'sleeve_L':
      case 'sleeve_R':
      case 'hand': {
        const left =
          role === 'hand' ? meta.bounds.x + meta.bounds.w * 0.5 < f.bodyPivot[0] : role.endsWith('_L');
        const sh = left ? f.shoulderL : f.shoulderR;
        const ang = deg2rad(clamp(left ? p.ParamArmL : p.ParamArmR, -1, 1) * 18) * (left ? 1 : -1);
        if (ang !== 0) {
          const wgt = clamp01((y - sh[1]) / Math.max(1, meta.bounds.h * 0.25));
          const a2 = ang * wgt;
          const c = Math.cos(a2);
          const s = Math.sin(a2);
          const dx = x - sh[0];
          const dy = y - sh[1];
          x = sh[0] + dx * c - dy * s;
          y = sh[1] + dx * s + dy * c;
        }
        break;
      }
      default:
        break;
    }

    // Secondary physics sway: quadratic-ish (v^1.6) weighting from root to tip.
    if (meta.physicsChain !== 'none' && meta.physicsChain !== 'eyeJelly' && meta.physicsChain !== 'lashWiggle') {
      const weight = Number.isFinite(meta.physicsWeight) ? meta.physicsWeight : 1;
      if (weight !== 0) {
        const b = meta.bounds;
        const rootAtBottom = meta.physicsChain === 'ahoge' || meta.physicsChain === 'headwear';
        const t = rootAtBottom ? 1 - v : v;
        const wt = Math.pow(clamp01(t), 1.6);
        const amp = Math.min(b.h * 0.18, f.H * 0.06) * weight;
        let sway = 0;
        let bounce = 0;
        switch (meta.physicsChain) {
          case 'hairFront':
            sway = p.ParamHairFront * wt;
            break;
          case 'hairSide':
            sway = p.ParamHairSide1 * wt + p.ParamHairSide2 * wt * wt * 0.8;
            break;
          case 'hairBack':
            sway = p.ParamHairBack1 * wt + p.ParamHairBack2 * wt * wt * 0.8;
            break;
          case 'ahoge':
            sway = p.ParamAhoge * wt * 1.3;
            break;
          case 'headwear':
            sway = p.ParamHeadwearBounce * wt * 0.25;
            bounce = p.ParamHeadwearBounce * wt * 0.35;
            break;
          case 'cloth':
            sway = p.ParamClothSway * wt * 0.6;
            break;
          case 'accessory':
            sway = p.ParamAccessorySway * wt;
            break;
        }
        x += sway * amp;
        y += -Math.abs(sway) * amp * 0.12 + bounce * amp;
      }
    }

    out[0] = x;
    out[1] = y;
  }

  // --------------------------------------------------------------------------
  // Rendering
  // --------------------------------------------------------------------------

  render(params: ParamValues, shader: AnimeShaderConfig, framing: CameraFraming, opts: RenderOptions = {}): void {
    if (this.disposed || this.contextLost) return;
    const gl = this.gl;
    this.resize();
    const bw = gl.drawingBufferWidth;
    const bh = gl.drawingBufferHeight;
    gl.viewport(0, 0, bw, bh);
    if (opts.clearTransparent === false) gl.clearColor(0.05, 0.06, 0.09, 1);
    else gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.stencilMask(0xff);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    const rig = this.rig;
    if (!rig || this.parts.length === 0) return;
    const f = this.makeFrameCtx(params, shader);
    if (!f) return;
    this.lastFrame = f;

    const view = computeFramingTransform(f.W, f.H, bw, bh, framing);
    this.lastView = view;
    const viewVec: [number, number, number, number] = [
      (2 * view.scale) / bw,
      (-2 * view.scale) / bh,
      (2 * view.tx) / bw - 1,
      1 - (2 * view.ty) / bh,
    ];

    // 1. Deform & upload every part.
    for (const rp of this.parts) {
      this.deformPart(rp, f);
      gl.bindBuffer(gl.ARRAY_BUFFER, rp.posBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, rp.pos);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    // 2. Shared GL state.
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.useProgram(this.meshProgram);
    gl.uniform4f(this.meshU.u_view, viewVec[0], viewVec[1], viewVec[2], viewVec[3]);
    gl.uniform1i(this.meshU.u_tex, 0);
    gl.uniform1f(this.meshU.u_time, f.time);
    gl.activeTexture(gl.TEXTURE0);

    let lastBangsIndex = -1;
    for (let i = 0; i < this.parts.length; i++) if (BANGS_ROLES.has(this.parts[i].meta.role)) lastBangsIndex = i;

    // 3. Z-ordered draw with stencil clipping & anime passes.
    for (let i = 0; i < this.parts.length; i++) {
      const rp = this.parts[i];
      const role = rp.meta.role;
      const clipRef = this.clipRefByPartId.get(rp.meta.id) ?? 0;
      const alpha = rp.meta.visible ? this.partAlpha(rp, f) : 0;

      if (alpha > 0.002) {
        let brighten = 0;
        if (role === 'eye_L_highlight' || role === 'eye_R_highlight') brighten = 0.35 * clamp01(f.p.ParamEyeStarry);
        const offset = role === 'neck_shadow' ? this.neckShadowOffset(f) : null;
        this.drawMesh(rp, {
          alpha,
          mode: MODE_NORMAL,
          clipRef,
          brighten,
          blush: role === 'face_base' ? clamp01(f.p.ParamCheekBlush) : 0,
          offset,
        });
      }

      const maskRef = this.maskRefByPartId.get(rp.meta.id);
      if (maskRef) this.writeStencil(rp, maskRef);

      if (role === 'face_base' && rp.meta.visible) this.drawBangsShadow(f);

      if ((role === 'eye_L_highlight' || role === 'eye_R_highlight') && alpha > 0.002) {
        const starry = clamp01(f.p.ParamEyeStarry);
        if (starry > 0.01) {
          const b = rp.meta.bounds;
          const span = Math.max(b.w, b.h);
          const e = role === 'eye_L_highlight' ? f.eyeL : f.eyeR;
          const scale = Math.max(1.6, (e.w * 0.55) / Math.max(1, span)) * (0.85 + 0.15 * starry);
          this.drawMesh(rp, {
            alpha: starry * alpha,
            mode: MODE_STAR,
            clipRef,
            xform: [rp.centerX, rp.centerY, scale],
            additive: true,
          });
        }
      }

      if (i === lastBangsIndex) this.drawTranslucentFeatures(f);
    }

    gl.disable(gl.STENCIL_TEST);
    gl.bindVertexArray(null);

    // 4. Debug overlays.
    const selected = opts.selectedPartId ?? null;
    if (shader.showWireframe || shader.showBounds || shader.showPivots || selected) {
      this.drawDebugLines(f, viewVec, shader, selected);
    }
  }

  private partAlpha(rp: RenderPart, f: FrameCtx): number {
    const role = rp.meta.role;
    let a = clamp01(rp.meta.opacity);
    if (role.startsWith('eye_L') || role.startsWith('eye_R')) {
      const e = role.startsWith('eye_L') ? f.eyeL : f.eyeR;
      if (role.endsWith('closed')) return a * e.closedMix;
      if (e.hasClosed) a *= 1 - e.closedMix;
      if (role.endsWith('highlight')) a = clamp01(a * (1 + 0.3 * clamp01(f.p.ParamEyeStarry)));
      return a;
    }
    switch (role) {
      case 'mouth_closed':
        return a * (1 - f.mouth.openMix);
      case 'mouth_open':
      case 'mouth_cavity':
        return a * f.mouth.openMix;
      case 'neck_shadow':
        return a * clamp01(f.shader.neckShadowStrength);
      default:
        return a;
    }
  }

  private neckShadowOffset(f: FrameCtx): Vec2 {
    // The chin casts the shadow: it slides with yaw and shrinks when looking up.
    return [f.sinYaw * f.headR * 0.06, -f.sinPitch * f.headR * 0.07];
  }

  private drawBangsShadow(f: FrameCtx): void {
    const strength = clamp01(f.shader.bangsShadowStrength);
    if (strength <= 0.002) return;
    const offset: Vec2 = [
      -f.sinYaw * f.headR * 0.05 + f.rollSin * f.headR * 0.03,
      f.headR * (0.06 - 0.04 * f.sinPitch),
    ];
    for (const rp of this.parts) {
      if (!BANGS_ROLES.has(rp.meta.role) || !rp.meta.visible) continue;
      this.drawMesh(rp, {
        alpha: strength * clamp01(rp.meta.opacity),
        mode: MODE_SHADOW,
        clipRef: STENCIL_FACE,
        offset,
        tint: [0.6, 0.56, 0.86],
        multiply: true,
      });
    }
  }

  /** 透眉 / 透眼: second passes of brows and upper lashes on top of the bangs. */
  private drawTranslucentFeatures(f: FrameCtx): void {
    const browA = clamp01(f.shader.translucentBrowsAlpha);
    const lashA = clamp01(f.shader.translucentLashesAlpha);
    for (const rp of this.parts) {
      if (!rp.meta.visible) continue;
      const role = rp.meta.role;
      if ((role === 'brow_L' || role === 'brow_R') && browA > 0.002) {
        this.drawMesh(rp, { alpha: browA * this.partAlpha(rp, f), mode: MODE_NORMAL, clipRef: 0 });
      } else if ((role === 'eye_L_lashes_upper' || role === 'eye_R_lashes_upper') && lashA > 0.002) {
        this.drawMesh(rp, { alpha: lashA * this.partAlpha(rp, f), mode: MODE_NORMAL, clipRef: 0 });
      }
    }
  }

  private drawMesh(
    rp: RenderPart,
    o: {
      alpha: number;
      mode: number;
      clipRef: number;
      brighten?: number;
      blush?: number;
      offset?: Vec2 | null;
      xform?: [number, number, number];
      tint?: [number, number, number];
      additive?: boolean;
      multiply?: boolean;
    },
  ): void {
    const gl = this.gl;
    const U = this.meshU;
    if (o.clipRef > 0) {
      gl.enable(gl.STENCIL_TEST);
      gl.stencilMask(0x00);
      gl.stencilFunc(gl.EQUAL, o.clipRef, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    } else {
      gl.disable(gl.STENCIL_TEST);
    }
    if (o.multiply) gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    else if (o.additive) gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.colorMask(true, true, true, true);
    gl.bindTexture(gl.TEXTURE_2D, rp.tex ?? this.emptyTex);
    gl.uniform1f(U.u_alpha, o.alpha);
    gl.uniform1i(U.u_mode, o.mode);
    gl.uniform1f(U.u_brighten, o.brighten ?? 0);
    const x = o.xform ?? [0, 0, 1];
    gl.uniform4f(U.u_xform, x[0], x[1], x[2], 0);
    const off = o.offset ?? [0, 0];
    gl.uniform2f(U.u_offset, off[0], off[1]);
    const t = o.tint ?? [1, 1, 1];
    gl.uniform4f(U.u_tint, t[0], t[1], t[2], 1);
    const blush = o.blush ?? 0;
    gl.uniform1f(U.u_blush, blush);
    if (blush > 0) this.setCheekUniforms(rp);
    gl.bindVertexArray(rp.vao);
    gl.drawElements(gl.TRIANGLES, rp.indexCount, gl.UNSIGNED_SHORT, 0);
  }

  private setCheekUniforms(face: RenderPart): void {
    const f = this.lastFrame;
    if (!f) return;
    const b = face.meta.bounds;
    const toUv = (x: number, y: number): Vec2 => [(x - b.x) / Math.max(1, b.w), (y - b.y) / Math.max(1, b.h)];
    const cheek = (e: EyeGeom): Vec2 => {
      const x = e.cx + (e.cx - f.faceCenter[0]) * 0.12;
      const y = e.cy + (f.mouth.cy - e.cy) * 0.55;
      return toUv(x, y);
    };
    const l = cheek(f.eyeL);
    const r = cheek(f.eyeR);
    this.gl.uniform4f(this.meshU.u_cheeks, l[0], l[1], r[0], r[1]);
    this.gl.uniform2f(this.meshU.u_cheekRadius, (b.w * 0.12) / Math.max(1, b.w), (b.w * 0.075) / Math.max(1, b.h));
  }

  private writeStencil(rp: RenderPart, ref: number): void {
    const gl = this.gl;
    gl.enable(gl.STENCIL_TEST);
    gl.stencilMask(0xff);
    gl.stencilFunc(gl.ALWAYS, ref, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    gl.colorMask(false, false, false, false);
    gl.bindTexture(gl.TEXTURE_2D, rp.tex ?? this.emptyTex);
    gl.uniform1f(this.meshU.u_alpha, 1);
    gl.uniform1i(this.meshU.u_mode, MODE_STENCIL);
    gl.uniform4f(this.meshU.u_xform, 0, 0, 1, 0);
    gl.uniform2f(this.meshU.u_offset, 0, 0);
    gl.uniform1f(this.meshU.u_blush, 0);
    gl.uniform1f(this.meshU.u_brighten, 0);
    gl.bindVertexArray(rp.vao);
    gl.drawElements(gl.TRIANGLES, rp.indexCount, gl.UNSIGNED_SHORT, 0);
    gl.colorMask(true, true, true, true);
    gl.stencilMask(0x00);
  }

  // --------------------------------------------------------------------------
  // Debug overlays
  // --------------------------------------------------------------------------

  private drawDebugLines(
    f: FrameCtx,
    viewVec: [number, number, number, number],
    shader: AnimeShaderConfig,
    selected: string | null,
  ): void {
    const gl = this.gl;
    gl.disable(gl.STENCIL_TEST);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.lineProgram);
    gl.uniform4f(this.lineU.u_view, viewVec[0], viewVec[1], viewVec[2], viewVec[3]);
    const color = (r: number, g: number, b: number, a: number) => gl.uniform4f(this.lineU.u_color, r, g, b, a);

    for (const rp of this.parts) {
      const isSel = rp.meta.id === selected;
      if (!rp.meta.visible && !isSel) continue;
      gl.bindVertexArray(rp.lineVao);
      if (shader.showWireframe || isSel) {
        if (isSel) color(1, 0.75, 0.2, 0.75);
        else color(0.35, 0.85, 1, 0.28);
        gl.drawElements(gl.LINES, rp.wireCount, gl.UNSIGNED_SHORT, 0);
      }
      if (shader.showBounds || isSel) {
        if (isSel) color(1, 0.8, 0.15, 1);
        else color(1, 0.35, 0.65, 0.55);
        gl.drawElements(gl.LINES, rp.borderCount, gl.UNSIGNED_SHORT, rp.wireCount * 2);
      }
    }

    if (shader.showPivots || selected) {
      const segs: number[] = [];
      const cross = (x: number, y: number, s: number) => {
        segs.push(x - s, y, x + s, y, x, y - s, x, y + s);
      };
      const s = Math.max(f.W, f.H) * 0.012;
      if (shader.showPivots) {
        const tmp: Vec2 = [0, 0];
        cross(f.liveHead[0], f.liveHead[1], s * 1.6);
        cross(f.neckLive[0], f.neckLive[1], s * 1.3);
        this.bodyPoint(f.bodyPivot[0], f.bodyPivot[1], f, tmp);
        cross(tmp[0], tmp[1], s * 1.3);
        for (const e of [f.eyeL, f.eyeR]) {
          this.headPoint(e.cx, e.cy, 0.85, f, tmp);
          cross(tmp[0], tmp[1], s * 0.7);
        }
        this.headPoint(f.mouth.cx, f.mouth.cy, 0.85, f, tmp);
        cross(tmp[0], tmp[1], s * 0.7);
      }
      for (const rp of this.parts) {
        if (rp.meta.id !== selected && !shader.showPivots) continue;
        cross(rp.meta.pivot[0] * f.W, rp.meta.pivot[1] * f.H, s * (rp.meta.id === selected ? 1.2 : 0.4));
      }
      if (segs.length) {
        gl.bindVertexArray(this.debugVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.debugBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(segs), gl.STREAM_DRAW);
        color(0.4, 1, 0.55, 0.95);
        gl.drawArrays(gl.LINES, 0, segs.length / 2);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
      }
    }
    gl.bindVertexArray(null);
  }

  /**
   * Optional 2D overlay (labels, pivots, outlines) drawn on a Canvas2D stacked
   * over the WebGL canvas. Uses the geometry of the most recent `render()`.
   * `ctx` is expected to match the WebGL canvas' pixel size.
   */
  renderDebugOverlay(ctx: CanvasRenderingContext2D, opts: DebugOverlayOptions = {}): void {
    const f = this.lastFrame;
    if (!f) return;
    const sx = ctx.canvas.width / Math.max(1, this.canvas.width);
    const sy = ctx.canvas.height / Math.max(1, this.canvas.height);
    const v = this.lastView;
    const X = (x: number) => (x * v.scale + v.tx) * sx;
    const Y = (y: number) => (y * v.scale + v.ty) * sy;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = `${Math.round(11 * Math.max(1, sx * this.pixelRatio))}px system-ui, sans-serif`;
    for (const rp of this.parts) {
      const isSel = rp.meta.id === opts.selectedPartId;
      if (!isSel && !opts.showBounds && !opts.showWireframe) continue;
      const vx = rp.cols + 1;
      const pos = rp.pos;
      ctx.strokeStyle = isSel ? 'rgba(255,200,40,0.95)' : 'rgba(255,90,170,0.55)';
      ctx.beginPath();
      const ring: number[] = [];
      for (let c = 0; c <= rp.cols; c++) ring.push(c);
      for (let r = 1; r <= rp.rows; r++) ring.push(r * vx + rp.cols);
      for (let c = rp.cols - 1; c >= 0; c--) ring.push(rp.rows * vx + c);
      for (let r = rp.rows - 1; r >= 1; r--) ring.push(r * vx);
      ring.forEach((idx, k) => {
        const px = X(pos[idx * 2]);
        const py = Y(pos[idx * 2 + 1]);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.stroke();
      if (isSel && opts.labels !== false) {
        ctx.fillStyle = 'rgba(255,220,120,1)';
        ctx.fillText(`${rp.meta.name} (${rp.meta.role})`, X(pos[0]) + 2, Y(pos[1]) - 4);
      }
    }
    if (opts.showPivots) {
      const mark = (x: number, y: number, label: string, color: string) => {
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(X(x), Y(y), 5, 0, Math.PI * 2);
        ctx.stroke();
        if (opts.labels !== false) ctx.fillText(label, X(x) + 7, Y(y) - 6);
      };
      mark(f.liveHead[0], f.liveHead[1], 'head', '#4ade80');
      mark(f.neckLive[0], f.neckLive[1], 'neck', '#38bdf8');
      const tmp: Vec2 = [0, 0];
      this.bodyPoint(f.bodyPivot[0], f.bodyPivot[1], f, tmp);
      mark(tmp[0], tmp[1], 'body', '#f472b6');
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // Teardown
  // --------------------------------------------------------------------------

  dispose(): void {
    if (this.disposed) return;
    this.loadGeneration++;
    this.releaseRigResources();
    const gl = this.gl;
    gl.deleteTexture(this.emptyTex);
    gl.deleteBuffer(this.debugBuf);
    gl.deleteVertexArray(this.debugVao);
    gl.deleteProgram(this.meshProgram);
    gl.deleteProgram(this.lineProgram);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.disposed = true;
  }
}
