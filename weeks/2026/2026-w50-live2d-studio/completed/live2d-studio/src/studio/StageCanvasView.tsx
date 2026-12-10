/**
 * StageCanvasView — shared live stage used by the Tune / Broadcast tabs and the Mini-Deck.
 *
 * Three stacked layers:
 *   1. Backdrop 2D   (MeetingOverlayRenderer.renderBackdrop)
 *   2. WebGL2 Avatar (Live2DWebGLRenderer)
 *   3. FX / Nameplate / BRB 2D + Tune handles (MeetingOverlayRenderer.renderForeground)
 *
 * The view does not own an animation loop: it subscribes to the StudioApp `StageHub`
 * and draws once per hub tick, so the whole studio runs on a single rAF loop.
 */

import { useEffect, useRef, useState } from 'react';
import type {
  AnimeShaderConfig,
  CameraFraming,
  MeetingOverlayConfig,
  ParamValues,
  RigLandmarks,
  RigManifest,
  TrackingMode,
} from '../../shared/contracts';
import { DEFAULT_PARAM_VALUES } from '../../shared/defaults';
import { Live2DWebGLRenderer, canvasToRigNormalized, rigNormalizedToCanvas } from '../engine/webglRenderer';
import { MeetingOverlayRenderer } from '../engine/meetingFx';

// ============================================================================
// Live frame hub (shared single-loop fan-out)
// ============================================================================

export interface LiveFrame {
  params: ParamValues;
  micLevel: number;
  isSpeaking: boolean;
  fps: number;
  timeSec: number;
  dt: number;
  faceDetected: boolean;
  trackerFps: number;
}

export type LiveFrameListener = (frame: LiveFrame) => void;

export class StageHub {
  frame: LiveFrame = {
    params: { ...DEFAULT_PARAM_VALUES },
    micLevel: 0,
    isSpeaking: false,
    fps: 0,
    timeSec: 0,
    dt: 1 / 60,
    faceDetected: false,
    trackerFps: 0,
  };
  private listeners = new Set<LiveFrameListener>();

  subscribe(fn: LiveFrameListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  publish(frame: LiveFrame): void {
    this.frame = frame;
    for (const fn of this.listeners) {
      try {
        fn(frame);
      } catch (err) {
        console.error('[StageHub] listener failed', err);
      }
    }
  }
}

/** Samples the hub at a low UI rate (meters, readouts) without re-rendering at 60 Hz. */
export function useLiveSample(hub: StageHub, hz = 10): LiveFrame {
  const [frame, setFrame] = useState<LiveFrame>(hub.frame);
  useEffect(() => {
    const id = window.setInterval(() => setFrame(hub.frame), 1000 / hz);
    return () => window.clearInterval(id);
  }, [hub, hz]);
  return frame;
}

// ============================================================================
// Pivot handles
// ============================================================================

export type LandmarkKey = keyof RigLandmarks;

export const LANDMARK_META: Array<{ key: LandmarkKey; label: string; color: string }> = [
  { key: 'headPivot', label: '頭部 Head', color: '#4ade80' },
  { key: 'neckPivot', label: '頸部 Neck', color: '#38bdf8' },
  { key: 'bodyPivot', label: '身體 Body', color: '#f472b6' },
  { key: 'eyeCenterL', label: '左眼 Eye L', color: '#fbbf24' },
  { key: 'eyeCenterR', label: '右眼 Eye R', color: '#fbbf24' },
  { key: 'mouthCenter', label: '嘴巴 Mouth', color: '#fb7185' },
  { key: 'shoulderL', label: '左肩 Shoulder L', color: '#a78bfa' },
  { key: 'shoulderR', label: '右肩 Shoulder R', color: '#a78bfa' },
];

type HandleId = { kind: 'landmark'; key: LandmarkKey } | { kind: 'part'; partId: string };

type DragState =
  | { kind: 'pivot'; handle: HandleId; pointerId: number }
  | { kind: 'pan'; pointerId: number; startX: number; startY: number; start: CameraFraming };

// ============================================================================
// Component
// ============================================================================

export interface StageCanvasViewProps {
  hub: StageHub;
  rig: RigManifest | null;
  /** Bump to force texture reload (e.g. after alpha-brush save). */
  rigVersion: number;
  shader: AnimeShaderConfig;
  overlay: MeetingOverlayConfig;
  framing: CameraFraming;
  onFramingChange?: (framing: CameraFraming) => void;
  variant: 'tune' | 'broadcast' | 'mini';
  /** Draw meeting backdrop (otherwise transparent over a checkerboard). */
  showBackdrop?: boolean;
  /** Draw FX / nameplate / BRB foreground. */
  showFx?: boolean;
  showSafeFrame?: boolean;
  trackingMode?: TrackingMode;
  outputClients?: number;
  bridgeConnected?: boolean;
  onPointerLook?: (nx: number, ny: number) => void;
  // Tune-only
  pivotEdit?: boolean;
  selectedPartId?: string | null;
  onLandmarkChange?: (key: LandmarkKey, value: [number, number]) => void;
  onPartPivotChange?: (partId: string, value: [number, number]) => void;
  className?: string;
  emptyHint?: string;
}

const MODE_LABEL: Record<TrackingMode, string> = {
  webcam: 'ARKit 52',
  'voice-only': 'Voice-Only',
  cursor: '滑鼠跟隨',
  demo: '自動展示',
  manual: '手動',
};

function rigStructureKey(rig: RigManifest | null): string {
  if (!rig) return 'none';
  return `${rig.projectId}|${rig.canvasWidth}x${rig.canvasHeight}|${rig.parts
    .map((p) => `${p.id}:${p.zIndex}:${p.src}:${p.meshCols}x${p.meshRows}:${p.clipBy ?? ''}`)
    .join(',')}`;
}

function cloneRigForRenderer(rig: RigManifest, version: number): RigManifest {
  const bust = (src: string) => `${src}${src.includes('?') ? '&' : '?'}v=${version}`;
  return {
    ...rig,
    landmarks: JSON.parse(JSON.stringify(rig.landmarks)) as RigLandmarks,
    parts: rig.parts.map((p) => ({ ...p, pivot: [p.pivot[0], p.pivot[1]], bounds: { ...p.bounds }, src: bust(p.src) })),
  };
}

/** Copies cheap-to-apply edits (pivots, visibility, opacity, weights) onto the renderer's rig in place. */
function syncLiveRig(target: RigManifest, source: RigManifest): void {
  for (const k of Object.keys(source.landmarks) as LandmarkKey[]) {
    const v = source.landmarks[k];
    target.landmarks[k] = [v[0], v[1]];
  }
  const byId = new Map(source.parts.map((p) => [p.id, p]));
  for (const p of target.parts) {
    const s = byId.get(p.id);
    if (!s) continue;
    p.pivot = [s.pivot[0], s.pivot[1]];
    p.visible = s.visible;
    p.opacity = s.opacity;
    p.physicsWeight = s.physicsWeight;
    p.physicsChain = s.physicsChain;
    p.parallaxScale = s.parallaxScale;
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function StageCanvasView(props: StageCanvasViewProps) {
  const {
    hub,
    rig,
    rigVersion,
    variant,
    showSafeFrame,
    trackingMode,
    outputClients = 0,
    bridgeConnected = false,
    className = '',
    emptyHint,
  } = props;

  const wrapRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);
  const fxRendererRef = useRef<MeetingOverlayRenderer | null>(null);
  const liveRigRef = useRef<RigManifest | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const dragRef = useRef<DragState | null>(null);
  const hoverRef = useRef<HandleId | null>(null);
  const [glError, setGlError] = useState<string | null>(null);
  const [rigLoading, setRigLoading] = useState(false);
  const [cursor, setCursor] = useState<string>('default');

  // --- Engine lifecycle -----------------------------------------------------
  useEffect(() => {
    const canvas = glRef.current;
    if (!canvas) return;
    let renderer: Live2DWebGLRenderer;
    try {
      renderer = new Live2DWebGLRenderer(canvas);
    } catch (err) {
      setGlError(err instanceof Error ? err.message : String(err));
      return;
    }
    rendererRef.current = renderer;
    fxRendererRef.current = new MeetingOverlayRenderer();
    return () => {
      renderer.dispose();
      rendererRef.current = null;
      fxRendererRef.current = null;
      liveRigRef.current = null;
    };
  }, []);

  // --- Rig (re)load: only when structure / version changes ------------------
  const structureKey = rigStructureKey(rig);
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !rig) {
      liveRigRef.current = null;
      return;
    }
    const clone = cloneRigForRenderer(rig, rigVersion);
    let cancelled = false;
    setRigLoading(true);
    renderer
      .loadRig(clone)
      .then(() => {
        if (cancelled) return;
        liveRigRef.current = clone;
        const latest = propsRef.current.rig;
        if (latest) syncLiveRig(clone, latest);
      })
      .catch((err: unknown) => console.error('[StageCanvasView] loadRig failed', err))
      .finally(() => {
        if (!cancelled) setRigLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structureKey, rigVersion, glError]);

  // Cheap edits (pivots / visibility / opacity) are applied in place.
  useEffect(() => {
    if (rig && liveRigRef.current) syncLiveRig(liveRigRef.current, rig);
  }, [rig]);

  // --- Draw on every hub tick -----------------------------------------------
  useEffect(() => {
    return hub.subscribe((frame) => {
      const renderer = rendererRef.current;
      const fx = fxRendererRef.current;
      const bg = bgRef.current;
      const top = fxRef.current;
      if (!renderer || !fx || !bg || !top) return;
      const p = propsRef.current;
      const framing = p.framing;

      renderer.render(frame.params, p.shader, framing, { selectedPartId: p.selectedPartId ?? null });
      const w = renderer.canvas.width;
      const h = renderer.canvas.height;
      if (w <= 1 || h <= 1) return;
      for (const c of [bg, top]) {
        if (c.width !== w) c.width = w;
        if (c.height !== h) c.height = h;
      }

      const bctx = bg.getContext('2d');
      if (bctx) {
        if (p.showBackdrop) fx.renderBackdrop(bctx, w, h, p.overlay, frame.timeSec);
        else bctx.clearRect(0, 0, w, h);
      }

      const anchor = renderer.getHeadAnchorScreenNormalized(framing);
      if (anchor) fx.setHeadAnchor(anchor.x, anchor.y, anchor.size);

      const ctx = top.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      if (p.showFx) fx.renderForeground(ctx, w, h, p.overlay, frame.micLevel, frame.isSpeaking, frame.dt, frame.timeSec);
      if (p.variant === 'tune' && p.rig) drawTuneHandles(ctx, w, h, p, hoverRef.current, dragRef.current);
    });
  }, [hub]);

  // --- Pointer helpers --------------------------------------------------------
  const localRect = () => {
    const el = fxRef.current;
    if (!el) return null;
    return el.getBoundingClientRect();
  };

  const handleCandidates = (): Array<{ id: HandleId; pos: [number, number] }> => {
    const p = propsRef.current;
    const r = p.rig;
    if (!r || p.variant !== 'tune' || !p.pivotEdit) return [];
    const list: Array<{ id: HandleId; pos: [number, number] }> = LANDMARK_META.map((m) => ({
      id: { kind: 'landmark', key: m.key },
      pos: r.landmarks[m.key],
    }));
    if (p.selectedPartId) {
      const part = r.parts.find((x) => x.id === p.selectedPartId);
      if (part) list.unshift({ id: { kind: 'part', partId: part.id }, pos: part.pivot });
    }
    return list;
  };

  const hitTest = (clientX: number, clientY: number): HandleId | null => {
    const rect = localRect();
    const r = propsRef.current.rig;
    if (!rect || !r) return null;
    const view = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    let best: HandleId | null = null;
    let bestD = 14;
    for (const c of handleCandidates()) {
      const [sx, sy] = rigNormalizedToCanvas(c.pos[0], c.pos[1], propsRef.current.framing, view, r.canvasWidth, r.canvasHeight);
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d < bestD) {
        bestD = d;
        best = c.id;
      }
    }
    return best;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = propsRef.current;
    const hit = hitTest(e.clientX, e.clientY);
    if (hit) {
      dragRef.current = { kind: 'pivot', handle: hit, pointerId: e.pointerId };
      e.currentTarget.setPointerCapture(e.pointerId);
      setCursor('grabbing');
      return;
    }
    if (p.onFramingChange && (e.button === 0 || e.button === 1)) {
      dragRef.current = { kind: 'pan', pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, start: { ...p.framing } };
      e.currentTarget.setPointerCapture(e.pointerId);
      setCursor('grabbing');
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = propsRef.current;
    const rect = localRect();
    if (!rect) return;
    if (p.onPointerLook && p.trackingMode === 'cursor') {
      const nx = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      const ny = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      p.onPointerLook(nx, ny);
    }
    const drag = dragRef.current;
    if (drag?.kind === 'pivot' && p.rig) {
      const [nx, ny] = canvasToRigNormalized(
        e.clientX,
        e.clientY,
        p.framing,
        { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        p.rig.canvasWidth,
        p.rig.canvasHeight,
      );
      const v: [number, number] = [Number(clamp(nx, 0, 1).toFixed(4)), Number(clamp(ny, 0, 1).toFixed(4))];
      if (drag.handle.kind === 'landmark') p.onLandmarkChange?.(drag.handle.key, v);
      else p.onPartPivotChange?.(drag.handle.partId, v);
      return;
    }
    if (drag?.kind === 'pan' && p.onFramingChange) {
      const dx = (e.clientX - drag.startX) / rect.width;
      const dy = (e.clientY - drag.startY) / rect.height;
      p.onFramingChange({
        ...drag.start,
        preset: 'custom',
        offsetX: Number(clamp(drag.start.offsetX + dx, -0.5, 0.5).toFixed(4)),
        offsetY: Number(clamp(drag.start.offsetY + dy, -0.5, 0.5).toFixed(4)),
      });
      return;
    }
    if (p.variant === 'tune' && p.pivotEdit) {
      const hit = hitTest(e.clientX, e.clientY);
      hoverRef.current = hit;
      setCursor(hit ? 'grab' : p.onFramingChange ? 'move' : 'default');
    }
  };

  const endDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
    }
    dragRef.current = null;
    setCursor(propsRef.current.onFramingChange ? 'move' : 'default');
  };

  // Wheel zoom (native listener so we can preventDefault).
  useEffect(() => {
    const el = fxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const p = propsRef.current;
      if (!p.onFramingChange) return;
      e.preventDefault();
      const zoom = clamp(p.framing.zoom * Math.exp(-e.deltaY * 0.0012), 0.6, 2.4);
      p.onFramingChange({ ...p.framing, preset: 'custom', zoom: Number(zoom.toFixed(3)) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const interactive = Boolean(props.onFramingChange || props.pivotEdit || props.onPointerLook);
  const checker = !props.showBackdrop || props.overlay.backdrop === 'transparent';

  return (
    <div
      ref={wrapRef}
      className={`relative overflow-hidden select-none ${checker ? 'bg-checker' : 'bg-zinc-950'} ${className}`}
    >
      <canvas ref={bgRef} className="absolute inset-0 h-full w-full" />
      <canvas ref={glRef} className="absolute inset-0 h-full w-full" />
      <canvas
        ref={fxRef}
        className="absolute inset-0 h-full w-full touch-none"
        style={{ cursor: interactive ? (cursor === 'default' && props.onFramingChange ? 'move' : cursor) : 'default' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={() => {
          const p = propsRef.current;
          if (p.onFramingChange) p.onFramingChange({ preset: 'custom', zoom: 1, offsetX: 0, offsetY: 0 });
        }}
      />

      {showSafeFrame && <SafeFrameGuide />}

      {variant !== 'mini' && (
        <StageBadge hub={hub} mode={trackingMode} outputClients={outputClients} bridgeConnected={bridgeConnected} />
      )}

      {(glError || !rig || rigLoading) && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="rounded-lg border border-white/10 bg-zinc-950/80 px-4 py-3 text-center text-xs text-zinc-300 backdrop-blur">
            {glError ? (
              <>
                <div className="font-medium text-rose-300">WebGL2 無法啟用</div>
                <div className="mt-1 text-zinc-400">{glError}</div>
              </>
            ) : !rig ? (
              <div>{emptyHint ?? '尚未載入 Live2D 模型 — 請先在「2. NB3 拆層」編譯骨架，或選擇 Demo 角色。'}</div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" /> 載入圖層材質中…
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Overlays
// ============================================================================

function SafeFrameGuide() {
  // Google Meet may crop a 16:9 feed to 4:3 or 1:1 tiles — show both centered crops.
  return (
    <div className="pointer-events-none absolute inset-0">
      <div className="absolute inset-[5%] rounded-sm border border-dashed border-white/25" />
      <div className="absolute inset-y-0 left-1/2 aspect-[4/3] h-full -translate-x-1/2 border-x border-amber-300/30">
        <span className="absolute left-1 top-1 rounded bg-black/40 px-1 font-mono text-[9px] text-amber-200/80">4:3</span>
      </div>
      <div className="absolute inset-y-0 left-1/2 aspect-square h-full -translate-x-1/2 border-x border-emerald-300/25">
        <span className="absolute bottom-1 left-1 rounded bg-black/40 px-1 font-mono text-[9px] text-emerald-200/80">1:1 Grid</span>
      </div>
      <div className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2">
        <div className="absolute left-1/2 top-0 h-full w-px bg-white/30" />
        <div className="absolute left-0 top-1/2 h-px w-full bg-white/30" />
      </div>
    </div>
  );
}

function StageBadge(props: { hub: StageHub; mode?: TrackingMode; outputClients: number; bridgeConnected: boolean }) {
  const frame = useLiveSample(props.hub, 4);
  const obsLive = props.bridgeConnected && props.outputClients > 0;
  return (
    <div className="pointer-events-none absolute right-2 top-2 flex items-center gap-1.5 rounded-md border border-white/10 bg-zinc-950/70 px-2 py-1 font-mono text-[10px] text-zinc-300 backdrop-blur">
      <span className={frame.fps >= 50 ? 'text-emerald-300' : frame.fps >= 30 ? 'text-amber-300' : 'text-rose-300'}>
        {Math.round(frame.fps)} FPS
      </span>
      {props.mode && (
        <>
          <span className="text-zinc-600">·</span>
          <span>{MODE_LABEL[props.mode]}</span>
        </>
      )}
      <span className="text-zinc-600">·</span>
      <span className={`flex items-center gap-1 ${obsLive ? 'text-emerald-300' : 'text-zinc-500'}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${obsLive ? 'animate-pulse bg-emerald-400' : 'bg-zinc-600'}`} />
        OBS {props.outputClients}
      </span>
    </div>
  );
}

function drawTuneHandles(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  p: StageCanvasViewProps,
  hover: HandleId | null,
  drag: DragState | null,
): void {
  const rig = p.rig;
  if (!rig) return;
  const view = { left: 0, top: 0, width: w, height: h };
  const dpr = w / Math.max(1, ctx.canvas.clientWidth || w);
  const toScreen = (v: [number, number]) => rigNormalizedToCanvas(v[0], v[1], p.framing, view, rig.canvasWidth, rig.canvasHeight);
  const same = (a: HandleId | null, b: HandleId) =>
    !!a && a.kind === b.kind && (a.kind === 'landmark' ? a.key === (b as typeof a).key : a.partId === (b as typeof a).partId);
  const active = drag?.kind === 'pivot' ? drag.handle : null;

  ctx.save();
  ctx.font = `${Math.round(10 * dpr)}px "Segoe UI", "Noto Sans TC", sans-serif`;

  if (p.selectedPartId) {
    const part = rig.parts.find((x) => x.id === p.selectedPartId);
    if (part) {
      const [x0, y0] = toScreen([part.bounds.x / rig.canvasWidth, part.bounds.y / rig.canvasHeight]);
      const [x1, y1] = toScreen([(part.bounds.x + part.bounds.w) / rig.canvasWidth, (part.bounds.y + part.bounds.h) / rig.canvasHeight]);
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.strokeStyle = 'rgba(251,191,36,0.8)';
      ctx.lineWidth = 1 * dpr;
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }
  }

  if (!p.pivotEdit) {
    ctx.restore();
    return;
  }

  const drawHandle = (id: HandleId, v: [number, number], color: string, label: string, ring = false) => {
    const [x, y] = toScreen(v);
    const hot = same(hover, id) || same(active, id);
    const r = (hot ? 7 : 5) * dpr;
    ctx.beginPath();
    ctx.arc(x, y, r + 2 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(9,9,11,0.75)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = ring ? 'rgba(0,0,0,0)' : color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2 * dpr;
    ctx.fill();
    ctx.stroke();
    if (ring) {
      ctx.beginPath();
      ctx.moveTo(x - r * 1.8, y);
      ctx.lineTo(x + r * 1.8, y);
      ctx.moveTo(x, y - r * 1.8);
      ctx.lineTo(x, y + r * 1.8);
      ctx.stroke();
    }
    if (hot || ring) {
      const text = `${label}  ${v[0].toFixed(3)}, ${v[1].toFixed(3)}`;
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(9,9,11,0.85)';
      ctx.fillRect(x + 10 * dpr, y - 18 * dpr, tw + 8 * dpr, 15 * dpr);
      ctx.fillStyle = color;
      ctx.fillText(text, x + 14 * dpr, y - 7 * dpr);
    }
  };

  for (const m of LANDMARK_META) drawHandle({ kind: 'landmark', key: m.key }, rig.landmarks[m.key], m.color, m.label);
  if (p.selectedPartId) {
    const part = rig.parts.find((x) => x.id === p.selectedPartId);
    if (part) drawHandle({ kind: 'part', partId: part.id }, part.pivot, '#fde047', part.name, true);
  }
  ctx.restore();
}
