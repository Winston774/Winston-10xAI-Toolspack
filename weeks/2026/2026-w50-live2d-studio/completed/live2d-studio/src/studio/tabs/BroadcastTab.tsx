import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Check,
  ChevronDown,
  Clipboard,
  Coffee,
  Crosshair,
  ExternalLink,
  Grid3x3,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  Plug,
  PlugZap,
  ScanFace,
  Unplug,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type {
  AnimeShaderConfig,
  BackdropKind,
  CameraFraming,
  MeetingNameplateConfig,
  ObsConnectionConfig,
  ObsStatus,
  RigManifest,
  TrackingMode,
} from '../../../shared/contracts';
import { FRAMING_PRESETS } from '../../../shared/defaults';
import { connectObs, disconnectObs, getObsStatus, setObsVirtualCam, setupObsBrowserSource } from '../../lib/apiClient';
import { StageCanvasView, useLiveSample, type StageHub } from '../StageCanvasView';
import { MicMeter, ReactionGrid, SpeechBubbleInput } from '../components/MeetingMiniDeck';
import type { MeetingControls } from '../StudioApp';
import { RangeRow, Toggle } from './TuneTab';

const BACKDROPS: Array<{ id: BackdropKind; label: string; swatch: string }> = [
  { id: 'transparent', label: '透明底 OBS', swatch: 'bg-checker' },
  { id: 'chroma-green', label: '綠幕', swatch: 'bg-[#00b140]' },
  { id: 'office-blur', label: '柔和辦公室', swatch: 'bg-gradient-to-br from-slate-300 to-sky-200' },
  { id: 'cozy-room', label: '暖光書房', swatch: 'bg-gradient-to-br from-amber-700 to-orange-300' },
  { id: 'studio-dark', label: '深色攝影棚', swatch: 'bg-gradient-to-br from-zinc-900 to-indigo-950' },
  { id: 'studio-light', label: '淺色攝影棚', swatch: 'bg-gradient-to-br from-zinc-100 to-zinc-300' },
];

const FRAMINGS: Array<{ id: keyof typeof FRAMING_PRESETS; label: string }> = [
  { id: 'headshot', label: '大頭特寫' },
  { id: 'bust', label: '半身會議' },
  { id: 'half-body', label: '全身展示' },
];

const MODES: Array<{ id: TrackingMode; label: string; sub: string }> = [
  { id: 'webcam', label: '實體鏡頭', sub: 'ARKit 52' },
  { id: 'voice-only', label: '純語音', sub: 'Voice-Only' },
  { id: 'cursor', label: '滑鼠跟隨', sub: 'Cursor' },
  { id: 'demo', label: '自動展示', sub: 'Demo' },
  { id: 'manual', label: '手動', sub: 'Manual' },
];

const ACCENTS = ['#f59e0b', '#34d399', '#38bdf8', '#f472b6', '#a78bfa', '#f87171'];

const OBS_STORAGE_KEY = 'bananalive.obs.connection';

export function BroadcastTab(props: { hub: StageHub; rig: RigManifest | null; rigVersion: number; shader: AnimeShaderConfig; meeting: MeetingControls }) {
  const { meeting } = props;
  const { overlay } = meeting;
  const [safeFrame, setSafeFrame] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  const setFraming = (f: CameraFraming) => meeting.updateOverlay({ framing: f });

  const uploadBackdrop = async (file: File) => {
    const url = await downscaleImage(file, 1280, 720);
    meeting.updateOverlay({ backdrop: 'custom-image', customBackdropDataUrl: url });
  };

  return (
    <div className="flex h-full min-h-0">
      {/* ------------------------------------------------------------- Monitor */}
      <div className="ui-scroll flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">會議輸出監看</h2>
          <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">16:9 · WYSIWYG = OBS / Google Meet</span>
          <button
            className={`ui-btn ml-auto flex items-center gap-1 text-[11px] ${safeFrame ? 'text-amber-200' : ''}`}
            onClick={() => setSafeFrame((v) => !v)}
          >
            <Grid3x3 className="h-3.5 w-3.5" /> Meet 安全框
          </button>
        </div>

        <div className="mx-auto w-full max-w-[1100px]">
          <StageCanvasView
            hub={props.hub}
            rig={props.rig}
            rigVersion={props.rigVersion}
            shader={{ ...props.shader, showWireframe: false, showPivots: false, showBounds: false }}
            overlay={overlay}
            framing={overlay.framing}
            onFramingChange={setFraming}
            variant="broadcast"
            showBackdrop
            showFx
            showSafeFrame={safeFrame}
            trackingMode={meeting.tracking.mode}
            outputClients={meeting.bridgeStats.outputClients}
            bridgeConnected={meeting.bridgeStats.connected}
            onPointerLook={meeting.setPointerTarget}
            className="aspect-video w-full rounded-xl border border-white/10 shadow-2xl shadow-black/50"
          />
        </div>

        <div className="mx-auto grid w-full max-w-[1100px] gap-3 lg:grid-cols-[auto_1fr]">
          <div className="ui-panel p-3">
            <div className="ui-label mb-2">鏡頭構圖</div>
            <div className="flex gap-1.5">
              {FRAMINGS.map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFraming({ ...FRAMING_PRESETS[f.id] })}
                  className={`rounded-lg border px-3 py-1.5 text-xs transition ${
                    overlay.framing.preset === f.id
                      ? 'border-amber-400/60 bg-amber-400/10 text-amber-100'
                      : 'border-white/[0.07] text-zinc-300 hover:border-white/20'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="mt-2 w-full max-w-[280px]">
              <RangeRow
                label="縮放 Zoom"
                value={overlay.framing.zoom}
                min={0.6}
                max={2.4}
                format={(v) => `${v.toFixed(2)}x`}
                onChange={(v) => setFraming({ ...overlay.framing, preset: 'custom', zoom: v })}
                onReset={() => setFraming({ ...FRAMING_PRESETS.bust })}
              />
              <p className="text-[10px] text-zinc-600">監看畫面可直接滾輪縮放、拖曳平移。</p>
            </div>
          </div>

          <div className="ui-panel p-3">
            <div className="ui-label mb-2">會議背景 Backdrop</div>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
              {BACKDROPS.map((b) => (
                <BackdropButton key={b.id} active={overlay.backdrop === b.id} label={b.label} onClick={() => meeting.updateOverlay({ backdrop: b.id })}>
                  <div className={`h-full w-full ${b.swatch}`} />
                </BackdropButton>
              ))}
              <BackdropButton
                active={overlay.backdrop === 'custom-image'}
                label="上傳自訂會議背景"
                onClick={() => (overlay.customBackdropDataUrl ? meeting.updateOverlay({ backdrop: 'custom-image' }) : fileRef.current?.click())}
              >
                {overlay.customBackdropDataUrl ? (
                  <img src={overlay.customBackdropDataUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-white/[0.03]">
                    <ImagePlus className="h-4 w-4 text-zinc-500" />
                  </div>
                )}
              </BackdropButton>
            </div>
            <div className="mt-2 flex items-center gap-2 text-[10px] text-zinc-500">
              <button className="underline-offset-2 hover:text-zinc-200 hover:underline" onClick={() => fileRef.current?.click()}>
                更換自訂背景圖…
              </button>
              <span>· 透明底適合在 OBS 疊加其他畫面；直接當 Meet 鏡頭時建議選擇有背景的場景。</span>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void uploadBackdrop(f);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      </div>

      {/* -------------------------------------------------------- Control deck */}
      <aside className="ui-scroll w-[400px] shrink-0 space-y-3 overflow-y-auto border-l border-white/[0.06] bg-zinc-950 p-3 xl:w-[440px]">
        <TrackingDeck hub={props.hub} meeting={meeting} />
        <ReactionDeck meeting={meeting} />
        <NameplateDeck meeting={meeting} />
        <ObsDeck meeting={meeting} />
      </aside>
    </div>
  );
}

function BackdropButton(props: { active: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={props.onClick} className="group text-left" title={props.label}>
      <div
        className={`aspect-video overflow-hidden rounded-md border transition ${
          props.active ? 'border-amber-400 ring-1 ring-amber-400/40' : 'border-white/10 group-hover:border-white/30'
        }`}
      >
        {props.children}
      </div>
      <div className={`mt-1 truncate text-[10px] ${props.active ? 'text-amber-200' : 'text-zinc-500'}`}>{props.label}</div>
    </button>
  );
}

function Deck(props: { index: number; title: string; children: React.ReactNode; defaultOpen?: boolean; badge?: React.ReactNode }) {
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  return (
    <section className="ui-panel">
      <button className="flex w-full items-center gap-2 px-3 py-2.5" onClick={() => setOpen((o) => !o)}>
        <span className="flex h-5 w-5 items-center justify-center rounded-md bg-amber-400/15 font-mono text-[10px] text-amber-300">{props.index}</span>
        <span className="text-xs font-semibold text-zinc-100">{props.title}</span>
        <span className="ml-auto">{props.badge}</span>
        <ChevronDown className={`h-3.5 w-3.5 text-zinc-500 transition ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && <div className="space-y-3 border-t border-white/[0.05] px-3 pb-3 pt-3">{props.children}</div>}
    </section>
  );
}

function BigButton(props: {
  on?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  sub?: string;
  live?: boolean;
}) {
  return (
    <button
      disabled={props.disabled || props.busy}
      onClick={props.onClick}
      className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
        props.on
          ? props.live
            ? 'border-emerald-400/50 bg-emerald-400/10 text-emerald-100'
            : 'border-amber-400/50 bg-amber-400/10 text-amber-100'
          : 'border-white/[0.07] bg-white/[0.02] text-zinc-200 hover:border-white/20'
      }`}
    >
      <span className="shrink-0">{props.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : props.icon}</span>
      <span className="min-w-0">
        <span className="block text-xs font-medium">{props.label}</span>
        {props.sub && <span className="block truncate text-[10px] text-zinc-500">{props.sub}</span>}
      </span>
    </button>
  );
}

// ============================================================================
// 1. Tracking & mic
// ============================================================================

function TrackingDeck(props: { hub: StageHub; meeting: MeetingControls }) {
  const { meeting } = props;
  const { tracking: t, devices, overlay } = meeting;
  const live = useLiveSample(props.hub, 4);

  const setMode = (mode: TrackingMode) => {
    meeting.updateTracking({ mode });
    if (mode === 'webcam' && !devices.cameraOn) void meeting.startCamera();
    if (mode === 'voice-only' && !devices.micOn) void meeting.startMic();
  };

  return (
    <Deck
      index={1}
      title="鏡頭面捕與語音驅動"
      badge={
        devices.cameraOn ? (
          <span className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${live.faceDetected ? 'bg-emerald-400/15 text-emerald-300' : 'bg-amber-400/15 text-amber-300'}`}>
            {live.faceDetected ? `FACE ${live.trackerFps}fps` : '找不到臉'}
          </span>
        ) : null
      }
    >
      <div className="grid grid-cols-5 gap-1">
        {MODES.map((m) => (
          <button
            key={m.id}
            onClick={() => setMode(m.id)}
            className={`rounded-lg border px-1 py-1.5 text-center transition ${
              t.mode === m.id ? 'border-emerald-400/50 bg-emerald-400/10 text-emerald-100' : 'border-white/[0.07] text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <div className="text-[11px] font-medium">{m.label}</div>
            <div className="font-mono text-[9px] text-zinc-500">{m.sub}</div>
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <BigButton
          on={devices.cameraOn}
          live
          busy={devices.cameraBusy}
          onClick={() => (devices.cameraOn ? meeting.stopCamera() : void meeting.startCamera())}
          icon={devices.cameraOn ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
          label={devices.cameraOn ? '停止鏡頭面捕' : '啟動鏡頭面捕'}
          sub="MediaPipe · 全程本機運算"
        />
        <BigButton
          onClick={meeting.calibrate}
          disabled={!devices.cameraOn}
          icon={<Crosshair className="h-4 w-4" />}
          label="一鍵歸零校正"
          sub="看著鏡頭按下（C）"
        />
        <BigButton
          on={t.privacyMode}
          onClick={() => meeting.updateTracking({ privacyMode: !t.privacyMode })}
          icon={<ScanFace className="h-4 w-4" />}
          label="隱私點雲模式"
          sub={t.privacyMode ? '只顯示臉部點雲' : '顯示鏡頭預覽'}
        />
        <BigButton
          on={devices.micOn}
          live
          busy={devices.micBusy}
          onClick={() => (devices.micOn ? meeting.stopMic() : void meeting.startMic())}
          icon={devices.micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
          label="麥克風嘴型聯動"
          sub={devices.micOn ? 'AIUEO 頻譜分析中' : '點擊授權麥克風'}
        />
      </div>

      {(devices.cameraError || devices.micError) && (
        <div className="rounded-lg border border-rose-400/20 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
          {devices.cameraError && <div>鏡頭：{devices.cameraError}</div>}
          {devices.micError && <div>麥克風：{devices.micError}</div>}
        </div>
      )}

      {devices.cameraOn && <TrackingPreview hub={props.hub} meeting={meeting} />}

      <div className="flex items-center gap-2 rounded-lg border border-white/[0.06] px-2.5 py-2">
        <MicMeter hub={props.hub} muted={overlay.isMicMuted} active={devices.micOn} />
        <button
          onClick={meeting.toggleMute}
          className={`ml-auto flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
            overlay.isMicMuted ? 'border-rose-400/50 bg-rose-400/15 text-rose-200' : 'border-white/10 text-zinc-300 hover:border-white/20'
          }`}
        >
          {overlay.isMicMuted ? <MicOff className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
          {overlay.isMicMuted ? '已靜音' : '靜音'}
        </button>
      </div>

      <div className="rounded-lg border border-amber-400/15 bg-amber-400/[0.03] p-2.5">
        <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">✦ Google Meet 專屬神器</div>
        <RangeRow
          label="眼神注視鏡頭補償 Eye-Contact Assist"
          value={t.eyeContactAssist}
          min={0}
          max={1}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => meeting.updateTracking({ eyeContactAssist: v })}
          onReset={() => meeting.updateTracking({ eyeContactAssist: 0.35 })}
        />
        <Toggle label="說話自動微點頭" checked={t.autoNodOnSpeech} onChange={(v) => meeting.updateTracking({ autoNodOnSpeech: v })} />
        <Toggle label="鏡像 Mirror" checked={t.mirror} onChange={(v) => meeting.updateTracking({ mirror: v })} />
        <RangeRow label="頭部靈敏度" value={t.headSensitivity} min={0.5} max={2} onChange={(v) => meeting.updateTracking({ headSensitivity: v })} onReset={() => meeting.updateTracking({ headSensitivity: 1.15 })} />
        <RangeRow label="眼睛靈敏度" value={t.eyeSensitivity} min={0.5} max={2} onChange={(v) => meeting.updateTracking({ eyeSensitivity: v })} onReset={() => meeting.updateTracking({ eyeSensitivity: 1.1 })} />
        <RangeRow label="嘴巴靈敏度" value={t.mouthSensitivity} min={0.5} max={2} onChange={(v) => meeting.updateTracking({ mouthSensitivity: v })} onReset={() => meeting.updateTracking({ mouthSensitivity: 1.2 })} />
        <RangeRow label="平滑度 Smoothing" value={t.smoothing} min={0.1} max={1} onChange={(v) => meeting.updateTracking({ smoothing: v })} onReset={() => meeting.updateTracking({ smoothing: 0.42 })} />
        <RangeRow label="麥克風增益 Gain" value={t.micGain} min={0.5} max={3} format={(v) => `${v.toFixed(1)}x`} onChange={(v) => meeting.updateTracking({ micGain: v })} onReset={() => meeting.updateTracking({ micGain: 1.4 })} />
      </div>
    </Deck>
  );
}

function TrackingPreview(props: { hub: StageHub; meeting: MeetingControls }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const metaRef = useRef(props.meeting);
  metaRef.current = props.meeting;

  useEffect(() => {
    let n = 0;
    return props.hub.subscribe(() => {
      if (n++ % 2) return; // ~30 fps is plenty for a preview
      const c = ref.current;
      if (!c) return;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      const { tracking, tracker, getVideo } = metaRef.current;
      const w = c.width;
      const h = c.height;
      if (tracking.privacyMode) {
        tracker.drawPrivacyLandmarks(ctx, w, h, tracking.mirror);
        return;
      }
      const v = getVideo();
      if (!v || v.readyState < 2) {
        ctx.fillStyle = '#09090b';
        ctx.fillRect(0, 0, w, h);
        return;
      }
      const vr = v.videoWidth / Math.max(1, v.videoHeight);
      const cr = w / h;
      let sw = v.videoWidth;
      let sh = v.videoHeight;
      if (vr > cr) sw = sh * cr;
      else sh = sw / cr;
      ctx.save();
      if (tracking.mirror) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, w, h);
      ctx.restore();
    });
  }, [props.hub]);

  return (
    <div className="relative overflow-hidden rounded-lg border border-white/10">
      <canvas ref={ref} width={320} height={180} className="block aspect-video w-full bg-zinc-900" />
      <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-zinc-300">
        {props.meeting.tracking.privacyMode ? <ScanFace className="h-3 w-3" /> : <Camera className="h-3 w-3" />}
        {props.meeting.tracking.privacyMode ? '隱私點雲' : '本機預覽（不會外流）'}
      </span>
    </div>
  );
}

// ============================================================================
// 2. Reactions, bubble, BRB
// ============================================================================

function ReactionDeck(props: { meeting: MeetingControls }) {
  const { meeting } = props;
  const { overlay } = meeting;
  return (
    <Deck index={2} title="會議快捷表情與特效盤" badge={<span className="font-mono text-[10px] text-zinc-500">1–9 · 0/Esc</span>}>
      <ReactionGrid overlay={overlay} meeting={meeting} />
      <button
        className="ui-btn flex w-full items-center justify-center gap-1 text-[11px] disabled:opacity-40"
        disabled={!overlay.activeReactionId}
        onClick={meeting.clearReaction}
      >
        <X className="h-3 w-3" /> 清除表情（0 / Esc）
      </button>

      <div>
        <div className="ui-label mb-1.5">即時對話泡泡 Quick Speech Bubble</div>
        <SpeechBubbleInput meeting={meeting} overlay={overlay} showSuggestions />
      </div>

      <div className={`rounded-lg border p-2.5 ${overlay.brb.active ? 'border-amber-400/40 bg-amber-400/[0.06]' : 'border-white/[0.06]'}`}>
        <div className="flex items-center gap-2">
          <Coffee className={`h-4 w-4 ${overlay.brb.active ? 'text-amber-300' : 'text-zinc-500'}`} />
          <span className="text-xs font-medium">一鍵暫離 BRB</span>
          <kbd className="font-mono text-[10px] text-zinc-600">B</kbd>
          <button className={`ml-auto ${overlay.brb.active ? 'ui-btn-primary' : 'ui-btn'}`} onClick={meeting.toggleBrb}>
            {overlay.brb.active ? '結束暫離' : '啟動暫離'}
          </button>
        </div>
        <div className="mt-2 space-y-1.5">
          <input
            className="ui-input w-full"
            value={overlay.brb.headline}
            onChange={(e) => meeting.updateOverlay((o) => ({ ...o, brb: { ...o.brb, headline: e.target.value } }))}
            placeholder="主標題"
          />
          <input
            className="ui-input w-full"
            value={overlay.brb.subtext}
            onChange={(e) => meeting.updateOverlay((o) => ({ ...o, brb: { ...o.brb, subtext: e.target.value } }))}
            placeholder="副標題"
          />
        </div>
      </div>
    </Deck>
  );
}

// ============================================================================
// 3. Lower-third & halo
// ============================================================================

function NameplateDeck(props: { meeting: MeetingControls }) {
  const { meeting } = props;
  const { overlay } = meeting;
  const np = overlay.nameplate;
  const setNp = (patch: Partial<MeetingNameplateConfig>) => meeting.updateOverlay((o) => ({ ...o, nameplate: { ...o.nameplate, ...patch } }));

  return (
    <Deck index={3} title="會議名牌與說話光環" defaultOpen={false}>
      <Toggle label="顯示下方名牌 Lower-Third" checked={np.enabled} onChange={(v) => setNp({ enabled: v })} />
      <div className={`space-y-1.5 ${np.enabled ? '' : 'pointer-events-none opacity-40'}`}>
        <input className="ui-input w-full" value={np.displayName} onChange={(e) => setNp({ displayName: e.target.value })} placeholder="顯示名稱" />
        <div className="grid grid-cols-[1fr_7rem] gap-1.5">
          <input className="ui-input" value={np.subtitle} onChange={(e) => setNp({ subtitle: e.target.value })} placeholder="職稱 / 副標" />
          <input className="ui-input" value={np.statusTag} onChange={(e) => setNp({ statusTag: e.target.value })} placeholder="狀態標籤" />
        </div>
        <div className="flex items-center gap-1.5">
          {(['bottom-left', 'bottom-center', 'bottom-right'] as const).map((pos) => (
            <button
              key={pos}
              onClick={() => setNp({ position: pos })}
              className={`flex-1 rounded-md border py-1 text-[11px] ${
                np.position === pos ? 'border-amber-400/60 bg-amber-400/10 text-amber-100' : 'border-white/[0.07] text-zinc-400'
              }`}
            >
              {pos === 'bottom-left' ? '左下' : pos === 'bottom-center' ? '置中' : '右下'}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-zinc-400">主題色</span>
          {ACCENTS.map((c) => (
            <button
              key={c}
              onClick={() => setNp({ accentColor: c })}
              className={`h-5 w-5 rounded-full border-2 ${np.accentColor.toLowerCase() === c ? 'border-white' : 'border-transparent'}`}
              style={{ background: c }}
              aria-label={c}
            />
          ))}
          <input
            type="color"
            value={np.accentColor}
            onChange={(e) => setNp({ accentColor: e.target.value })}
            className="ml-auto h-6 w-8 cursor-pointer rounded border border-white/10 bg-transparent"
          />
        </div>
      </div>
      <div className="border-t border-white/[0.05] pt-2">
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <Toggle label="說話光環 Speaking Halo" live checked={overlay.speakingHaloEnabled} onChange={(v) => meeting.updateOverlay({ speakingHaloEnabled: v })} />
          </div>
          <input
            type="color"
            value={overlay.speakingHaloColor}
            onChange={(e) => meeting.updateOverlay({ speakingHaloColor: e.target.value })}
            className="h-6 w-8 cursor-pointer rounded border border-white/10 bg-transparent"
          />
        </div>
        <Toggle label="靜音徽章 Mute Badge" checked={overlay.muteBadgeEnabled} onChange={(v) => meeting.updateOverlay({ muteBadgeEnabled: v })} />
      </div>
    </Deck>
  );
}

// ============================================================================
// 4. OBS & Google Meet
// ============================================================================

function loadObsConnection(): ObsConnectionConfig {
  try {
    const raw = localStorage.getItem(OBS_STORAGE_KEY);
    if (raw) return { url: 'ws://127.0.0.1:4455', password: '', ...(JSON.parse(raw) as Partial<ObsConnectionConfig>) };
  } catch {
    /* ignore */
  }
  return { url: 'ws://127.0.0.1:4455', password: '' };
}

function ObsDeck(props: { meeting: MeetingControls }) {
  const { bridgeStats } = props.meeting;
  const [conn, setConn] = useState<ObsConnectionConfig>(loadObsConnection);
  const [status, setStatus] = useState<ObsStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const outputUrl = `${window.location.origin}/output?bg=transparent`;

  useEffect(() => {
    let alive = true;
    const poll = () =>
      getObsStatus()
        .then((s) => alive && setStatus(s))
        .catch(() => undefined);
    void poll();
    const id = window.setInterval(poll, 3000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const run = async (key: string, fn: () => Promise<ObsStatus>) => {
    setBusy(key);
    setError(null);
    try {
      const s = await fn();
      setStatus(s);
      if (s.error) setError(s.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(outputUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      window.prompt('複製 OBS 瀏覽器來源網址：', outputUrl);
    }
  };

  const obsOn = !!status?.connected;

  return (
    <Deck
      index={4}
      title="OBS Studio & Google Meet 串流"
      badge={
        <span className={`flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] ${bridgeStats.outputClients > 0 ? 'bg-emerald-400/15 text-emerald-300' : 'bg-white/5 text-zinc-500'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${bridgeStats.outputClients > 0 ? 'animate-pulse bg-emerald-400' : 'bg-zinc-600'}`} />
          /output ×{bridgeStats.outputClients}
        </span>
      }
    >
      <div className="grid grid-cols-3 gap-1.5 text-center">
        <Stat label="WebSocket 60Hz" value={bridgeStats.connected ? '已連線' : '未連線'} ok={bridgeStats.connected} />
        <Stat label="/output 用戶端" value={String(bridgeStats.outputClients)} ok={bridgeStats.outputClients > 0} />
        <Stat label="延遲" value={bridgeStats.connected ? `${bridgeStats.latencyMs}ms` : '—'} ok={bridgeStats.connected && bridgeStats.latencyMs < 30} />
      </div>

      <div>
        <div className="ui-label mb-1.5">OBS 瀏覽器來源網址（1920×1080）</div>
        <div className="flex gap-1.5">
          <input readOnly value={outputUrl} className="ui-input min-w-0 flex-1 font-mono text-[11px]" onFocus={(e) => e.target.select()} />
          <button className="ui-btn flex items-center gap-1" onClick={() => void copy()}>
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Clipboard className="h-3.5 w-3.5" />}
            {copied ? '已複製' : '複製'}
          </button>
        </div>
        <button
          className="ui-btn mt-1.5 flex w-full items-center justify-center gap-1.5"
          onClick={() => window.open(outputUrl, 'bananalive-output', 'width=1280,height=720,menubar=no,toolbar=no')}
        >
          <ExternalLink className="h-3.5 w-3.5" /> 開新視窗彈出純淨舞台
        </button>
      </div>

      <div className="rounded-lg border border-white/[0.06] p-2.5">
        <div className="mb-2 flex items-center gap-2">
          <span className="text-xs font-medium">OBS WebSocket v5 直連控制</span>
          <span className={`ml-auto rounded-full px-1.5 py-0.5 font-mono text-[10px] ${obsOn ? 'bg-emerald-400/15 text-emerald-300' : 'bg-white/5 text-zinc-500'}`}>
            {obsOn ? `OBS ${status?.obsVersion ?? ''}`.trim() : '未連線'}
          </span>
        </div>
        <div className="space-y-1.5">
          <input className="ui-input w-full font-mono text-[11px]" value={conn.url} onChange={(e) => setConn((c) => ({ ...c, url: e.target.value }))} placeholder="ws://127.0.0.1:4455" />
          <input
            className="ui-input w-full font-mono text-[11px]"
            type="password"
            value={conn.password}
            onChange={(e) => setConn((c) => ({ ...c, password: e.target.value }))}
            placeholder="OBS WebSocket 密碼（工具 → WebSocket 伺服器設定）"
          />
        </div>
        <div className="mt-2 grid grid-cols-1 gap-1.5">
          {obsOn ? (
            <button className="ui-btn flex items-center justify-center gap-1.5" disabled={!!busy} onClick={() => void run('disconnect', disconnectObs)}>
              {busy === 'disconnect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unplug className="h-3.5 w-3.5" />} 中斷 OBS 連線
            </button>
          ) : (
            <button
              className="ui-btn-live flex items-center justify-center gap-1.5"
              disabled={!!busy}
              onClick={() => {
                localStorage.setItem(OBS_STORAGE_KEY, JSON.stringify(conn));
                void run('connect', () => connectObs(conn));
              }}
            >
              {busy === 'connect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plug className="h-3.5 w-3.5" />} 連線 OBS
            </button>
          )}
          <button
            className="ui-btn flex items-center justify-center gap-1.5"
            disabled={!obsOn || !!busy}
            onClick={() => void run('source', () => setupObsBrowserSource({ outputUrl, sourceName: 'BananaLive Avatar', width: 1920, height: 1080 }))}
          >
            {busy === 'source' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            一鍵建立 OBS 瀏覽器來源
            {status?.browserSourcePresent && <Check className="h-3.5 w-3.5 text-emerald-300" />}
          </button>
          <button
            className={`${status?.virtualCamActive ? 'ui-btn-live' : 'ui-btn'} flex items-center justify-center gap-1.5`}
            disabled={!obsOn || !!busy}
            onClick={() => void run('vcam', () => setObsVirtualCam(!status?.virtualCamActive))}
          >
            {busy === 'vcam' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : status?.virtualCamActive ? <Video className="h-3.5 w-3.5" /> : <CameraOff className="h-3.5 w-3.5" />}
            {status?.virtualCamActive ? '停止 OBS 虛擬攝影機' : '一鍵啟動 OBS 虛擬攝影機'}
          </button>
        </div>
        {status?.currentScene && <div className="mt-1.5 text-[10px] text-zinc-500">目前場景：{status.currentScene}</div>}
        {error && <div className="mt-1.5 text-[11px] text-rose-300">{error}</div>}
      </div>

      <div className="rounded-lg border border-white/[0.06]">
        <button className="flex w-full items-center gap-2 px-2.5 py-2 text-xs" onClick={() => setGuideOpen((o) => !o)}>
          <span className="font-medium">OBS → Google Meet 三步驟快速指南</span>
          <ChevronDown className={`ml-auto h-3.5 w-3.5 text-zinc-500 transition ${guideOpen ? '' : '-rotate-90'}`} />
        </button>
        {guideOpen && (
          <ol className="space-y-2 border-t border-white/[0.05] px-2.5 py-2.5">
            {[
              ['開啟 OBS Studio', '確認「工具 → WebSocket 伺服器設定」已啟用（預設連接埠 4455）。'],
              ['新增 Browser Source', '貼上上方網址（1920×1080），或直接按「連線 OBS → 一鍵建立瀏覽器來源 → 啟動虛擬攝影機」。'],
              ['Google Meet 選擇鏡頭', 'Meet 設定 → 視訊 → 攝影機選「OBS Virtual Camera」，開會即可上線！'],
            ].map(([title, desc], i) => (
              <li key={title} className="flex gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-400/15 font-mono text-[10px] text-emerald-300">{i + 1}</span>
                <div>
                  <div className="text-xs text-zinc-200">{title}</div>
                  <div className="text-[11px] leading-relaxed text-zinc-500">{desc}</div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Deck>
  );
}

function Stat(props: { label: string; value: string; ok: boolean }) {
  return (
    <div className="rounded-lg border border-white/[0.06] px-1 py-1.5">
      <div className={`font-mono text-xs ${props.ok ? 'text-emerald-300' : 'text-zinc-400'}`}>{props.value}</div>
      <div className="text-[9px] text-zinc-500">{props.label}</div>
    </div>
  );
}

// ============================================================================
// Helpers
// ============================================================================

function downscaleImage(file: File, maxW: number, maxH: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s);
      c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      // JPEG keeps the 60 Hz bridge payload small.
      resolve(c.toDataURL('image/jpeg', 0.78));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('無法讀取圖片'));
    };
    img.src = url;
  });
}
