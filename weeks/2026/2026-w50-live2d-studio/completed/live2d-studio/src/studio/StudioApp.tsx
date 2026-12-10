/**
 * StudioApp — master state coordinator for BananaLive Studio.
 *
 * Owns every live engine (face tracker, mic lip-sync, physics, meeting director, WS bridge)
 * and runs ONE animation loop:
 *   tracker / mic / director → base params → physics → StageHub (all canvases) → RigBridge (OBS /output)
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  KeyRound,
  Layers,
  MonitorPlay,
  PanelRightClose,
  Plus,
  Radio,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import type {
  AnimeShaderConfig,
  ForgeProjectSummary,
  MeetingOverlayConfig,
  Nb3ApiConfig,
  ParamValues,
  PhysicsConfig,
  RigManifest,
  RigStateFrame,
  TrackingConfig,
  TrackingMode,
} from '../../shared/contracts';
import {
  DEFAULT_MEETING_OVERLAY,
  DEFAULT_PARAM_VALUES,
  DEFAULT_PHYSICS_CONFIG,
  DEFAULT_SHADER_CONFIG,
  DEFAULT_TRACKING_CONFIG,
  DEMO_PROJECT_ID,
  MEETING_REACTION_PRESETS,
} from '../../shared/defaults';
import { LocalFaceTracker } from '../engine/faceTracker';
import { AudioLipSyncEngine } from '../engine/audioLipSync';
import { MeetingDirector } from '../engine/meetingDirector';
import { Live2DPhysicsEngine } from '../engine/physics';
import { RigBridgeClient, type BridgeStats } from '../lib/wsClient';
import { deleteProject, getProject, listProjects, saveRig } from '../lib/apiClient';
import { StageHub } from './StageCanvasView';
import { ApiKeyModal, loadApiConfig } from './components/ApiKeyModal';
import { MeetingMiniDeck } from './components/MeetingMiniDeck';
import { GenerateTab } from './tabs/GenerateTab';
import { ForgeTab } from './tabs/ForgeTab';
import { TuneTab } from './tabs/TuneTab';
import { BroadcastTab } from './tabs/BroadcastTab';

// ============================================================================
// Shared studio types (imported by tabs as `import type`)
// ============================================================================

export type StudioStage = 'generate' | 'forge' | 'tune' | 'broadcast';

export interface DeviceState {
  cameraOn: boolean;
  cameraBusy: boolean;
  cameraError: string | null;
  micOn: boolean;
  micBusy: boolean;
  micError: string | null;
}

export interface MeetingControls {
  overlay: MeetingOverlayConfig;
  updateOverlay: (patch: Partial<MeetingOverlayConfig> | ((o: MeetingOverlayConfig) => MeetingOverlayConfig)) => void;
  tracking: TrackingConfig;
  updateTracking: (patch: Partial<TrackingConfig>) => void;
  devices: DeviceState;
  bridgeStats: BridgeStats;
  triggerReaction: (presetId: string) => void;
  clearReaction: () => void;
  toggleBrb: () => void;
  toggleMute: () => void;
  sendBubble: (text: string) => void;
  calibrate: () => void;
  startCamera: () => Promise<void>;
  stopCamera: () => void;
  startMic: () => Promise<void>;
  stopMic: () => void;
  setPointerTarget: (nx: number, ny: number) => void;
  tracker: LocalFaceTracker;
  getVideo: () => HTMLVideoElement | null;
}

// ============================================================================
// Persistence
// ============================================================================

const SETTINGS_KEY = 'bananalive.studio.v1';

interface PersistedSettings {
  stage: StudioStage;
  activeProjectId: string | null;
  tracking: TrackingConfig;
  physics: PhysicsConfig;
  shader: AnimeShaderConfig;
  overlay: MeetingOverlayConfig;
}

function loadSettings(): PersistedSettings {
  const base: PersistedSettings = {
    stage: 'generate',
    activeProjectId: DEMO_PROJECT_ID,
    tracking: { ...DEFAULT_TRACKING_CONFIG },
    physics: { ...DEFAULT_PHYSICS_CONFIG },
    shader: { ...DEFAULT_SHADER_CONFIG },
    overlay: structuredClone(DEFAULT_MEETING_OVERLAY),
  };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return base;
    const s = JSON.parse(raw) as Partial<PersistedSettings>;
    const overlay: MeetingOverlayConfig = {
      ...base.overlay,
      ...(s.overlay ?? {}),
      nameplate: { ...base.overlay.nameplate, ...(s.overlay?.nameplate ?? {}) },
      brb: { ...base.overlay.brb, ...(s.overlay?.brb ?? {}), active: false },
      framing: { ...base.overlay.framing, ...(s.overlay?.framing ?? {}) },
      // transient state never survives a reload
      activeReactionId: null,
      reactionTriggeredAt: 0,
      activeFx: 'none',
      fxBurstSeq: 0,
      customMessageBubble: undefined,
      messageBubbleExpiresAt: undefined,
      isMicMuted: false,
    };
    // Device-backed modes need a user gesture to restart — fall back to demo.
    const tracking = { ...base.tracking, ...(s.tracking ?? {}) };
    if (tracking.mode === 'webcam' || tracking.mode === 'voice-only') tracking.mode = 'demo';
    return {
      stage: s.stage ?? base.stage,
      activeProjectId: s.activeProjectId === undefined ? base.activeProjectId : s.activeProjectId,
      tracking,
      physics: { ...base.physics, ...(s.physics ?? {}) },
      shader: { ...base.shader, ...(s.shader ?? {}), showWireframe: false, showPivots: false, showBounds: false },
      overlay,
    };
  } catch {
    return base;
  }
}

const SILENT_AUDIO = { micLevel: 0, isSpeaking: false, openY: 0, funnel: 0, form: 0 };

const STAGES: Array<{ id: StudioStage; index: number; zh: string; en: string; icon: React.ReactNode }> = [
  { id: 'generate', index: 1, zh: '角色工坊', en: 'Generate', icon: <Wand2 className="h-3.5 w-3.5" /> },
  { id: 'forge', index: 2, zh: 'NB3 拆層', en: 'Forge', icon: <Layers className="h-3.5 w-3.5" /> },
  { id: 'tune', index: 3, zh: '綁定調教', en: 'Tune', icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
  { id: 'broadcast', index: 4, zh: '會議串流', en: 'Broadcast', icon: <Radio className="h-3.5 w-3.5" /> },
];

/** Background-safe ticker: rAF while visible, a worker clock while hidden (rAF stops in background tabs). */
function createWorkerClock(onTick: () => void): () => void {
  const src = 'let id=setInterval(()=>postMessage(0),1000/60);onmessage=()=>clearInterval(id);';
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const worker = new Worker(url);
  worker.onmessage = onTick;
  return () => {
    worker.postMessage('stop');
    worker.terminate();
    URL.revokeObjectURL(url);
  };
}

// ============================================================================
// Component
// ============================================================================

export function StudioApp() {
  const initial = useMemo(loadSettings, []);

  // ---- Engines (created once) ---------------------------------------------
  const engines = useMemo(
    () => ({
      tracker: new LocalFaceTracker(),
      lipSync: new AudioLipSyncEngine(),
      physics: new Live2DPhysicsEngine(),
      director: new MeetingDirector(),
      bridge: new RigBridgeClient('studio', {}),
    }),
    [],
  );
  const hub = useMemo(() => new StageHub(), []);
  const videoRef = useRef<HTMLVideoElement>(null);

  // ---- Studio state ---------------------------------------------------------
  const [stage, setStage] = useState<StudioStage>(initial.stage);
  const [apiConfig, setApiConfig] = useState<Nb3ApiConfig>(loadApiConfig);
  const [showApiModal, setShowApiModal] = useState(false);
  const [miniDeck, setMiniDeck] = useState(false);

  const [projects, setProjects] = useState<ForgeProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(initial.activeProjectId);
  const [project, setProject] = useState<ForgeProjectSummary | null>(null);
  const [rig, setRig] = useState<RigManifest | null>(null);
  const [savedRigJson, setSavedRigJson] = useState<string>('');
  const [rigVersion, setRigVersion] = useState(() => Date.now());
  const [backendError, setBackendError] = useState<string | null>(null);

  const [tracking, setTracking] = useState<TrackingConfig>(initial.tracking);
  const [physicsConfig, setPhysicsConfig] = useState<PhysicsConfig>(initial.physics);
  const [shader, setShader] = useState<AnimeShaderConfig>(initial.shader);
  const [overlay, setOverlay] = useState<MeetingOverlayConfig>(initial.overlay);
  const [manualParams, setManualParams] = useState<ParamValues>({ ...DEFAULT_PARAM_VALUES });
  const [devices, setDevices] = useState<DeviceState>({
    cameraOn: false,
    cameraBusy: false,
    cameraError: null,
    micOn: false,
    micBusy: false,
    micError: null,
  });
  const [bridgeStats, setBridgeStats] = useState<BridgeStats>({ connected: false, outputClients: 0, studioClients: 0, latencyMs: 0 });

  // ---- Refs read by the loop --------------------------------------------------
  const trackingRef = useRef(tracking);
  trackingRef.current = tracking;
  const physicsRef = useRef(physicsConfig);
  physicsRef.current = physicsConfig;
  const shaderRef = useRef(shader);
  shaderRef.current = shader;
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  const manualRef = useRef(manualParams);
  manualRef.current = manualParams;
  const rigMetaRef = useRef({ projectId: activeProjectId ?? '', rigVersion });
  rigMetaRef.current = { projectId: rig?.projectId ?? activeProjectId ?? '', rigVersion };

  // ---- Persist settings -------------------------------------------------------
  useEffect(() => {
    const id = window.setTimeout(() => {
      const { customBackdropDataUrl, ...rest } = overlay;
      const persisted: PersistedSettings = {
        stage,
        activeProjectId,
        tracking,
        physics: physicsConfig,
        shader,
        // Large custom backdrops may exceed the localStorage quota — keep them if small.
        overlay: customBackdropDataUrl && customBackdropDataUrl.length < 1_500_000 ? overlay : { ...rest, backdrop: rest.backdrop === 'custom-image' ? 'office-blur' : rest.backdrop },
      };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(persisted));
      } catch {
        /* quota — non fatal */
      }
    }, 400);
    return () => window.clearTimeout(id);
  }, [stage, activeProjectId, tracking, physicsConfig, shader, overlay]);

  // ---- Bridge lifecycle --------------------------------------------------------
  useEffect(() => {
    engines.bridge.connect();
    const id = window.setInterval(() => setBridgeStats({ ...engines.bridge.getStats() }), 500);
    return () => {
      window.clearInterval(id);
      engines.bridge.disconnect();
      engines.tracker.stop();
      engines.lipSync.stop();
    };
  }, [engines]);

  // ---- Projects ------------------------------------------------------------------
  const refreshProjects = useCallback(async () => {
    try {
      const list = await listProjects();
      setProjects(list);
      setBackendError(null);
      return list;
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : String(err));
      return [] as ForgeProjectSummary[];
    }
  }, []);

  const applyRig = useCallback((next: RigManifest | null | undefined, version?: number) => {
    setRig(next ?? null);
    setSavedRigJson(next ? JSON.stringify(next) : '');
    // Monotonic like the server's broadcast revision, doubles as a texture cache-buster.
    setRigVersion((v) => version ?? Math.max(Date.now(), v + 1));
    engines.physics.reset();
  }, [engines]);

  const loadProject = useCallback(
    async (id: string | null) => {
      if (!id) {
        setProject(null);
        applyRig(null);
        return;
      }
      try {
        const res = await getProject(id);
        setProject(res.project);
        applyRig(res.rig ?? null);
        setBackendError(null);
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
    },
    [applyRig],
  );

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  useEffect(() => {
    void loadProject(activeProjectId);
  }, [activeProjectId, loadProject]);

  /** Called by tabs whenever the backend returns an updated summary. */
  const onProjectUpdated = useCallback(
    (p: ForgeProjectSummary) => {
      setProject(p);
      setProjects((list) => {
        const i = list.findIndex((x) => x.id === p.id);
        if (i < 0) return [p, ...list];
        const copy = list.slice();
        copy[i] = p;
        return copy;
      });
      if (p.id !== activeProjectId) setActiveProjectId(p.id);
    },
    [activeProjectId],
  );

  const onRigCompiled = useCallback(
    (p: ForgeProjectSummary, nextRig: RigManifest) => {
      onProjectUpdated(p);
      // Compile does not broadcast on the server side — tell /output clients ourselves.
      const v = Math.max(Date.now(), rigMetaRef.current.rigVersion + 1);
      applyRig(nextRig, v);
      engines.bridge.sendRigReload(p.id, v);
    },
    [applyRig, engines, onProjectUpdated],
  );

  const rigDirty = !!rig && JSON.stringify(rig) !== savedRigJson;
  const [rigSaving, setRigSaving] = useState(false);
  const persistRig = useCallback(async () => {
    if (!rig) return;
    setRigSaving(true);
    try {
      // The server broadcasts `rig_reload` itself; we adopt its revision for outgoing frames.
      const res = await saveRig(rig.projectId, rig);
      setSavedRigJson(JSON.stringify(rig));
      // Update the loop's ref immediately so in-flight frames don't trigger a stale /output reload.
      rigMetaRef.current = { ...rigMetaRef.current, rigVersion: res.rigVersion };
      setRigVersion(res.rigVersion);
      setProject(res.project);
    } finally {
      setRigSaving(false);
    }
  }, [rig]);

  const onPartImageSaved = useCallback((serverRigVersion: number) => {
    rigMetaRef.current = { ...rigMetaRef.current, rigVersion: serverRigVersion };
    setRigVersion(serverRigVersion);
  }, []);

  const removeProject = async (id: string) => {
    if (id === DEMO_PROJECT_ID) return;
    if (!window.confirm('確定要刪除這個角色專案嗎？此動作無法復原。')) return;
    try {
      await deleteProject(id);
      const list = await refreshProjects();
      setActiveProjectId(list[0]?.id ?? null);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    }
  };

  // ---- Meeting controls ------------------------------------------------------------
  const updateOverlay = useCallback<MeetingControls['updateOverlay']>((patch) => {
    setOverlay((o) => (typeof patch === 'function' ? patch(o) : { ...o, ...patch }));
  }, []);

  const updateTracking = useCallback((patch: Partial<TrackingConfig>) => setTracking((t) => ({ ...t, ...patch })), []);

  const triggerReaction = useCallback((presetId: string) => {
    const preset = MEETING_REACTION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setOverlay((o) => {
      // Toggle-style presets (duration 0) switch off on a second press.
      if (preset.durationSec === 0 && o.activeReactionId === preset.id) {
        return { ...o, activeReactionId: null, activeFx: 'none' };
      }
      return {
        ...o,
        activeReactionId: preset.id,
        reactionTriggeredAt: Date.now(),
        activeFx: preset.fx,
        fxBurstSeq: o.fxBurstSeq + 1,
      };
    });
  }, []);

  const clearReaction = useCallback(() => {
    setOverlay((o) => ({ ...o, activeReactionId: null, activeFx: 'none' }));
  }, []);

  const toggleBrb = useCallback(() => setOverlay((o) => ({ ...o, brb: { ...o.brb, active: !o.brb.active } })), []);

  const toggleMute = useCallback(() => {
    const next = !overlayRef.current.isMicMuted;
    engines.lipSync.setMuted(next);
    setOverlay((o) => ({ ...o, isMicMuted: next }));
  }, [engines]);

  const sendBubble = useCallback((text: string) => {
    setOverlay((o) => ({ ...o, customMessageBubble: text, messageBubbleExpiresAt: Date.now() + 6000 }));
  }, []);

  const calibrate = useCallback(() => {
    if (engines.tracker.isRunning()) engines.tracker.calibrateNeutral();
    engines.physics.triggerImpulse(0, -1.5);
  }, [engines]);

  const startCamera = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    setDevices((d) => ({ ...d, cameraBusy: true, cameraError: null }));
    try {
      await engines.tracker.start(video);
      setDevices((d) => ({ ...d, cameraOn: true, cameraBusy: false }));
      setTracking((t) => ({ ...t, mode: 'webcam' }));
    } catch (err) {
      setDevices((d) => ({ ...d, cameraOn: false, cameraBusy: false, cameraError: err instanceof Error ? err.message : String(err) }));
    }
  }, [engines]);

  const stopCamera = useCallback(() => {
    engines.tracker.stop();
    setDevices((d) => ({ ...d, cameraOn: false }));
    setTracking((t) => (t.mode === 'webcam' ? { ...t, mode: engines.lipSync.isRunning() ? 'voice-only' : 'demo' } : t));
  }, [engines]);

  const startMic = useCallback(async () => {
    setDevices((d) => ({ ...d, micBusy: true, micError: null }));
    try {
      await engines.lipSync.start();
      engines.lipSync.setMuted(overlayRef.current.isMicMuted);
      setDevices((d) => ({ ...d, micOn: true, micBusy: false }));
      setTracking((t) => ({ ...t, micLipSyncEnabled: true }));
    } catch (err) {
      setDevices((d) => ({ ...d, micOn: false, micBusy: false, micError: err instanceof Error ? err.message : String(err) }));
    }
  }, [engines]);

  const stopMic = useCallback(() => {
    engines.lipSync.stop();
    setDevices((d) => ({ ...d, micOn: false }));
  }, [engines]);

  const setPointerTarget = useCallback((nx: number, ny: number) => engines.director.setPointerTarget(nx, ny), [engines]);

  const meeting: MeetingControls = {
    overlay,
    updateOverlay,
    tracking,
    updateTracking,
    devices,
    bridgeStats,
    triggerReaction,
    clearReaction,
    toggleBrb,
    toggleMute,
    sendBubble,
    calibrate,
    startCamera,
    stopCamera,
    startMic,
    stopMic,
    setPointerTarget,
    tracker: engines.tracker,
    getVideo: () => videoRef.current,
  };

  // ---- Reaction / bubble expiry ----------------------------------------------------
  useEffect(() => {
    const id = window.setInterval(() => {
      const o = overlayRef.current;
      const now = Date.now();
      let patch: Partial<MeetingOverlayConfig> | null = null;
      if (o.activeReactionId) {
        const preset = MEETING_REACTION_PRESETS.find((p) => p.id === o.activeReactionId);
        if (preset && preset.durationSec > 0 && now > o.reactionTriggeredAt + preset.durationSec * 1000) {
          patch = { activeReactionId: null, activeFx: 'none' };
        }
      }
      if (o.customMessageBubble && (o.messageBubbleExpiresAt ?? 0) + 800 < now) {
        patch = { ...(patch ?? {}), customMessageBubble: undefined, messageBubbleExpiresAt: undefined };
      }
      if (patch) {
        const p = patch;
        setOverlay((cur) => ({ ...cur, ...p }));
      }
    }, 200);
    return () => window.clearInterval(id);
  }, []);

  // ---- Global hotkeys ----------------------------------------------------------------
  const hotkeyRef = useRef({ triggerReaction, clearReaction, toggleBrb, calibrate });
  hotkeyRef.current = { triggerReaction, clearReaction, toggleBrb, calibrate };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (document.querySelector('[data-hotkey-block]')) return;
      const h = hotkeyRef.current;
      const preset = MEETING_REACTION_PRESETS.find((p) => p.hotkey === e.key);
      if (preset) {
        e.preventDefault();
        h.triggerReaction(preset.id);
      } else if (e.key === '0' || e.key === 'Escape') {
        h.clearReaction();
      } else if (e.key === 'b' || e.key === 'B') {
        h.toggleBrb();
      } else if (e.key === 'c' || e.key === 'C') {
        h.calibrate();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- THE loop -------------------------------------------------------------------------
  useEffect(() => {
    const { tracker, lipSync, director, physics, bridge } = engines;
    let last = performance.now();
    let lastSend = 0;
    let seq = 0;
    let fps = 60;
    let fpsFrames = 0;
    let fpsWindowStart = last;
    const t0 = last;

    const tick = () => {
      const now = performance.now();
      const dt = Math.min(0.1, Math.max(1 / 240, (now - last) / 1000));
      last = now;
      const timeSec = (now - t0) / 1000;

      fpsFrames++;
      if (now - fpsWindowStart >= 500) {
        fps = (fpsFrames * 1000) / (now - fpsWindowStart);
        fpsFrames = 0;
        fpsWindowStart = now;
      }

      const cfg = trackingRef.current;
      const ov = overlayRef.current;
      try {
        // 1. Tracker / mic / meeting director → base params
        const face = tracker.isRunning() ? tracker.step(cfg) : null;
        const faceParams = face?.params ?? null;
        const faceDetected = !!face?.telemetry.faceDetected;
        const trackerFps = face?.telemetry.fps ?? 0;
        const audio = lipSync.isRunning() && cfg.micLipSyncEnabled ? lipSync.step(cfg.micGain) : SILENT_AUDIO;
        const base = director.step({
          dt,
          timeSec,
          mode: cfg.mode,
          trackingConfig: cfg,
          overlay: ov,
          manualParams: manualRef.current,
          faceParams,
          audio,
        });

        // 2. Physics → final params
        // While a face is tracked, real blinks drive the eyelids instead of the auto-blinker.
        const pc = physicsRef.current;
        const params = physics.step(base, pc, dt, { enableAutoBlink: pc.autoBlink && !(cfg.mode === 'webcam' && faceDetected) });
        const micLevel = ov.isMicMuted ? 0 : audio.micLevel;
        const isSpeaking = !ov.isMicMuted && audio.isSpeaking;

        // 3. Render every live canvas (skipped while the tab is hidden)
        const live = { params, micLevel, isSpeaking, fps, timeSec, dt, faceDetected, trackerFps };
        if (!document.hidden) hub.publish(live);
        else hub.frame = live;

        // 4. Broadcast to OBS /output clients at ≤ 60 Hz
        if (now - lastSend >= 15.5) {
          const stats = bridge.getStats();
          if (stats.connected && stats.outputClients > 0) {
            lastSend = now;
            const meta = rigMetaRef.current;
            const frame: RigStateFrame = {
              seq: ++seq,
              timestamp: Date.now(),
              projectId: meta.projectId,
              rigVersion: meta.rigVersion,
              params,
              shader: shaderRef.current,
              overlay: ov,
              micLevel,
              isSpeaking,
            };
            bridge.sendRigState(frame);
          }
        }
      } catch (err) {
        console.error('[StudioApp] frame failed', err);
      }
    };

    let raf = 0;
    let stopWorker: (() => void) | null = null;
    const rafLoop = () => {
      raf = requestAnimationFrame(rafLoop);
      tick();
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      stopWorker?.();
      stopWorker = null;
      if (document.hidden) {
        try {
          stopWorker = createWorkerClock(tick);
        } catch {
          stopWorker = null;
        }
      } else {
        last = performance.now();
        raf = requestAnimationFrame(rafLoop);
      }
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      cancelAnimationFrame(raf);
      stopWorker?.();
    };
  }, [engines, hub]);

  // ---- Render ----------------------------------------------------------------------------
  const hasKey = apiConfig.apiKey.trim().length > 0;
  const obsLive = bridgeStats.connected && bridgeStats.outputClients > 0;
  const stageDone: Record<StudioStage, boolean> = {
    generate: !!project?.masterImageUrl,
    forge: !!project?.hasRig,
    tune: !!rig && !rigDirty,
    broadcast: obsLive,
  };

  const hiddenVideo = (
    <video
      ref={videoRef}
      muted
      playsInline
      className="pointer-events-none fixed left-0 top-0 h-px w-px opacity-0"
      aria-hidden
    />
  );

  if (miniDeck) {
    return (
      <div className="h-full">
        <StudioStyles />
        {hiddenVideo}
        <MeetingMiniDeck hub={hub} rig={rig} rigVersion={rigVersion} shader={shader} meeting={meeting} onExit={() => setMiniDeck(false)} />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-zinc-950 text-zinc-100">
      <StudioStyles />
      {hiddenVideo}

      {/* ------------------------------------------------------------ Top bar */}
      <header className="flex h-14 shrink-0 items-center gap-4 border-b border-white/[0.06] bg-zinc-950/95 px-4">
        <div className="flex items-center gap-2.5">
          <div className="relative flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-amber-300 to-amber-500 shadow-[0_0_18px_rgba(251,191,36,0.25)]">
            <Sparkles className="h-4 w-4 text-zinc-950" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight">BananaLive Studio</div>
            <div className="font-mono text-[10px] text-zinc-500">Nano Banana 3 · Live2D · OBS</div>
          </div>
        </div>

        {/* 4-stage pipeline stepper */}
        <nav className="mx-auto flex items-center" aria-label="製作流程">
          {STAGES.map((s, i) => {
            const active = s.id === stage;
            const done = stageDone[s.id];
            return (
              <div key={s.id} className="flex items-center">
                {i > 0 && <div className={`mx-1 h-px w-6 lg:w-10 ${stageDone[STAGES[i - 1].id] ? 'bg-amber-400/50' : 'bg-white/10'}`} />}
                <button
                  onClick={() => setStage(s.id)}
                  className={`group flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs transition ${
                    active
                      ? 'border-amber-400/60 bg-amber-400/10 text-amber-100'
                      : 'border-transparent text-zinc-400 hover:border-white/10 hover:text-zinc-200'
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10px] ${
                      active
                        ? 'bg-amber-400 text-zinc-950'
                        : done
                          ? s.id === 'broadcast'
                            ? 'bg-emerald-400/20 text-emerald-300'
                            : 'bg-amber-400/20 text-amber-300'
                          : 'bg-white/5 text-zinc-500'
                    }`}
                  >
                    {done && !active ? <Check className="h-3 w-3" /> : s.index}
                  </span>
                  <span className="hidden font-medium md:inline">{s.zh}</span>
                  <span className="hidden text-[10px] text-zinc-500 xl:inline">{s.en}</span>
                </button>
              </div>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          {/* Project selector */}
          <div className="relative flex items-center">
            <select
              value={activeProjectId ?? '__new__'}
              onChange={(e) => {
                const v = e.target.value;
                if (v === '__new__') {
                  setActiveProjectId(null);
                  setStage('generate');
                } else setActiveProjectId(v);
              }}
              className="ui-input max-w-[13rem] appearance-none pr-7 text-xs"
              title="切換角色專案"
            >
              <option value="__new__">＋ 新角色專案</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.isDemo ? '★ ' : ''}
                  {p.name}
                  {p.hasRig ? '' : '（未編譯）'}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-zinc-500" />
          </div>
          {activeProjectId && activeProjectId !== DEMO_PROJECT_ID && (
            <button className="ui-btn px-2" title="刪除專案" onClick={() => void removeProject(activeProjectId)}>
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          {!activeProjectId && (
            <span className="flex items-center gap-1 text-[11px] text-amber-300/80">
              <Plus className="h-3 w-3" /> 新專案
            </span>
          )}

          <button
            className={`ui-btn flex items-center gap-1.5 text-xs ${hasKey ? '' : 'border-amber-400/30 text-amber-200'}`}
            onClick={() => setShowApiModal(true)}
            title="Nano Banana 3 API 設定"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span className={`h-1.5 w-1.5 rounded-full ${hasKey ? 'bg-emerald-400' : 'bg-amber-400'}`} />
            <span className="hidden lg:inline">{hasKey ? 'API 已設定' : 'Demo Mode'}</span>
          </button>

          <button className="ui-btn flex items-center gap-1.5 text-xs" onClick={() => setMiniDeck(true)} title="切換精簡遙控面板（開會時放在 Google Meet 旁）">
            <PanelRightClose className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">Mini-Deck</span>
          </button>

          <button
            onClick={() => setStage('broadcast')}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] ${
              obsLive
                ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300'
                : bridgeStats.connected
                  ? 'border-white/10 text-zinc-400'
                  : 'border-rose-400/30 text-rose-300'
            }`}
            title={bridgeStats.connected ? `WebSocket 60Hz 已連線 · ${bridgeStats.latencyMs.toFixed(0)}ms` : 'WebSocket 橋接未連線（請確認 server 已啟動）'}
          >
            <MonitorPlay className="h-3.5 w-3.5" />
            <span className={`h-1.5 w-1.5 rounded-full ${obsLive ? 'animate-pulse bg-emerald-400' : bridgeStats.connected ? 'bg-zinc-500' : 'bg-rose-400'}`} />
            {obsLive ? `LIVE ×${bridgeStats.outputClients}` : bridgeStats.connected ? 'OUTPUT 0' : 'WS OFF'}
          </button>
        </div>
      </header>

      {backendError && (
        <div className="shrink-0 border-b border-rose-400/20 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-200">
          無法連線到本機後端（{backendError}）。請確認已執行 <code className="font-mono">npm run dev</code>。
          <button className="ml-2 underline" onClick={() => void refreshProjects().then(() => loadProject(activeProjectId))}>
            重試
          </button>
        </div>
      )}

      {/* ------------------------------------------------------------ Stage body */}
      <main className="min-h-0 flex-1">
        {stage === 'generate' && (
          <GenerateTab
            apiConfig={apiConfig}
            project={project}
            onProjectUpdated={onProjectUpdated}
            onGoForge={() => setStage('forge')}
            onOpenApiSettings={() => setShowApiModal(true)}
          />
        )}
        {stage === 'forge' && (
          <ForgeTab
            apiConfig={apiConfig}
            project={project}
            onProjectUpdated={onProjectUpdated}
            onRigCompiled={onRigCompiled}
            onGoGenerate={() => setStage('generate')}
            onGoTune={() => setStage('tune')}
          />
        )}
        {stage === 'tune' && (
          <TuneTab
            hub={hub}
            rig={rig}
            setRig={setRig}
            rigVersion={rigVersion}
            rigDirty={rigDirty}
            rigSaving={rigSaving}
            onSaveRig={persistRig}
            onRevertRig={() => setRig(savedRigJson ? (JSON.parse(savedRigJson) as RigManifest) : null)}
            onPartImageSaved={onPartImageSaved}
            shader={shader}
            setShader={setShader}
            physicsConfig={physicsConfig}
            setPhysicsConfig={setPhysicsConfig}
            onPhysicsImpulse={(vx, vy) => engines.physics.triggerImpulse(vx, vy)}
            manualParams={manualParams}
            setManualParams={setManualParams}
            meeting={meeting}
            onGoBroadcast={() => setStage('broadcast')}
          />
        )}
        {stage === 'broadcast' && <BroadcastTab hub={hub} rig={rig} rigVersion={rigVersion} shader={shader} meeting={meeting} />}
      </main>

      {showApiModal && <ApiKeyModal config={apiConfig} onSave={setApiConfig} onClose={() => setShowApiModal(false)} />}
    </div>
  );
}

/** Shared hairline UI primitives for the studio (scoped class names). */
function StudioStyles() {
  return (
    <style>{`
      .ui-input { background: rgb(24 24 27); border: 1px solid rgba(255,255,255,0.08); border-radius: 0.5rem; padding: 0.4rem 0.6rem; font-size: 0.8rem; color: rgb(228 228 231); outline: none; transition: border-color .15s; }
      .ui-input:focus { border-color: rgba(251,191,36,0.55); }
      .ui-input::placeholder { color: rgb(82 82 91); }
      textarea.ui-input { resize: vertical; line-height: 1.5; }
      .ui-btn { border: 1px solid rgba(255,255,255,0.08); border-radius: 0.5rem; padding: 0.35rem 0.7rem; font-size: 0.78rem; color: rgb(190 190 198); background: rgba(255,255,255,0.015); transition: all .15s; }
      .ui-btn:hover:not(:disabled) { color: rgb(244 244 245); border-color: rgba(255,255,255,0.2); background: rgba(255,255,255,0.04); }
      .ui-btn:disabled { opacity: .4; cursor: not-allowed; }
      .ui-btn-primary { border-radius: 0.5rem; padding: 0.4rem 0.85rem; font-size: 0.8rem; font-weight: 600; color: rgb(9 9 11); background: rgb(251 191 36); transition: all .15s; }
      .ui-btn-primary:hover:not(:disabled) { background: rgb(252 211 77); box-shadow: 0 0 16px rgba(251,191,36,0.25); }
      .ui-btn-primary:disabled { opacity: .4; cursor: not-allowed; }
      .ui-btn-live { border-radius: 0.5rem; padding: 0.4rem 0.85rem; font-size: 0.8rem; font-weight: 600; color: rgb(2 44 34); background: rgb(52 211 153); transition: all .15s; }
      .ui-btn-live:hover:not(:disabled) { background: rgb(110 231 183); }
      .ui-btn-live:disabled { opacity: .4; cursor: not-allowed; }
      .ui-chip { border: 1px solid rgba(255,255,255,0.08); border-radius: 999px; padding: 0.15rem 0.6rem; font-size: 0.7rem; color: rgb(161 161 170); transition: all .15s; }
      .ui-chip:hover { color: rgb(253 230 138); border-color: rgba(251,191,36,0.4); }
      .ui-panel { border: 1px solid rgba(255,255,255,0.06); border-radius: 0.75rem; background: rgba(255,255,255,0.015); }
      .ui-label { font-size: 0.68rem; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: rgb(113 113 122); }
      .ui-range { accent-color: rgb(251 191 36); height: 4px; cursor: pointer; }
      .ui-scroll::-webkit-scrollbar { width: 8px; height: 8px; }
      .ui-scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.08); border-radius: 8px; }
      .ui-scroll::-webkit-scrollbar-track { background: transparent; }
    `}</style>
  );
}

export type { TrackingMode };
