import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brush,
  Eye,
  EyeOff,
  Hand,
  Loader2,
  MonitorPlay,
  RotateCcw,
  Save,
  Search,
  Zap,
} from 'lucide-react';
import type {
  AnimeShaderConfig,
  CameraFraming,
  ParamValues,
  PhysicsChainId,
  PhysicsConfig,
  RigManifest,
  RigPartGroup,
  RigPartMeta,
} from '../../../shared/contracts';
import { DEFAULT_PARAM_VALUES, DEFAULT_PHYSICS_CONFIG, DEFAULT_SHADER_CONFIG, PARAM_SPECS, type ParamSpec } from '../../../shared/defaults';
import { LANDMARK_META, StageCanvasView, useLiveSample, type LandmarkKey, type StageHub } from '../StageCanvasView';
import { AlphaBrushModal } from '../components/AlphaBrushModal';
import type { MeetingControls } from '../StudioApp';

// ============================================================================
// Shared inspector primitives (also used by BroadcastTab)
// ============================================================================

export function RangeRow(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange?: (v: number) => void;
  onReset?: () => void;
  format?: (v: number) => string;
  readOnly?: boolean;
  hint?: string;
}) {
  const { value, min, max } = props;
  const fmt = props.format ?? ((v: number) => (Math.abs(max - min) > 10 ? v.toFixed(1) : v.toFixed(2)));
  const pct = ((value - min) / (max - min || 1)) * 100;
  return (
    <div className="group py-1" title={props.onReset ? '雙擊滑桿可重設預設值' : props.hint}>
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="text-zinc-300">{props.label}</span>
        <span className={`font-mono text-[11px] ${props.readOnly ? 'text-emerald-300/80' : 'text-zinc-400'}`}>{fmt(value)}</span>
      </div>
      {props.readOnly ? (
        <div className="relative h-1 overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className="absolute top-0 h-full bg-emerald-400/70"
            style={
              min < 0
                ? { left: `${Math.min(50, pct)}%`, width: `${Math.abs(pct - 50)}%` }
                : { left: 0, width: `${Math.max(0, Math.min(100, pct))}%` }
            }
          />
        </div>
      ) : (
        <input
          type="range"
          className="ui-range w-full"
          min={min}
          max={max}
          step={props.step ?? 0.01}
          value={value}
          onChange={(e) => props.onChange?.(Number(e.target.value))}
          onDoubleClick={props.onReset}
        />
      )}
    </div>
  );
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: React.ReactNode; hint?: string; live?: boolean }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5 text-xs" title={props.hint}>
      <span className="text-zinc-300">{props.label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={props.checked}
        onClick={() => props.onChange(!props.checked)}
        className={`relative h-[18px] w-8 shrink-0 rounded-full transition ${
          props.checked ? (props.live ? 'bg-emerald-400' : 'bg-amber-400') : 'bg-white/10'
        }`}
      >
        <span
          className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-zinc-950 shadow transition-all ${props.checked ? 'left-[16px]' : 'left-[2px]'}`}
        />
      </button>
    </label>
  );
}

export function Section(props: { title: string; children: React.ReactNode; right?: React.ReactNode; className?: string }) {
  return (
    <section className={`ui-panel p-3 ${props.className ?? ''}`}>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="ui-label">{props.title}</h3>
        {props.right}
      </div>
      {props.children}
    </section>
  );
}

// ============================================================================
// Tune tab
// ============================================================================

type InspectorTab = 'layers' | 'rig' | 'physics' | 'params';

const INSPECTOR_TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: 'layers', label: '圖層與修補' },
  { id: 'rig', label: '骨架與樞紐' },
  { id: 'physics', label: '物理與著色' },
  { id: 'params', label: '參數與表情' },
];

const GROUP_LABEL: Record<RigPartGroup, string> = {
  hair: '頭髮',
  head: '頭部',
  face: '五官',
  accessory: '配飾',
  body: '身體',
};

const GROUP_COLOR: Record<RigPartGroup, string> = {
  hair: 'bg-violet-400',
  head: 'bg-sky-400',
  face: 'bg-rose-400',
  accessory: 'bg-amber-400',
  body: 'bg-emerald-400',
};

const PHYSICS_CHAINS: PhysicsChainId[] = [
  'none',
  'hairFront',
  'hairSide',
  'hairBack',
  'ahoge',
  'headwear',
  'eyeJelly',
  'lashWiggle',
  'cloth',
  'accessory',
];

const PARAM_GROUPS: Array<{ id: ParamSpec['group']; label: string }> = [
  { id: 'head', label: '頭部 Head' },
  { id: 'eyes', label: '眼睛 Eyes' },
  { id: 'brows', label: '眉毛 Brows' },
  { id: 'mouth', label: '嘴巴 Mouth' },
  { id: 'body', label: '身體 Body' },
  { id: 'physics', label: '物理讀值 Physics（唯讀）' },
];

const VOWELS: Array<{ id: string; label: string; values: Partial<ParamValues> }> = [
  { id: 'A', label: 'A', values: { ParamMouthOpenY: 1, ParamMouthForm: 0.2, ParamMouthFunnel: 0, ParamMouthPucker: 0 } },
  { id: 'I', label: 'I', values: { ParamMouthOpenY: 0.35, ParamMouthForm: 0.9, ParamMouthFunnel: 0, ParamMouthPucker: 0 } },
  { id: 'U', label: 'U', values: { ParamMouthOpenY: 0.3, ParamMouthForm: -0.2, ParamMouthFunnel: 0.3, ParamMouthPucker: 0.8 } },
  { id: 'E', label: 'E', values: { ParamMouthOpenY: 0.55, ParamMouthForm: 0.6, ParamMouthFunnel: 0, ParamMouthPucker: 0 } },
  { id: 'O', label: 'O', values: { ParamMouthOpenY: 0.75, ParamMouthForm: -0.1, ParamMouthFunnel: 0.9, ParamMouthPucker: 0.2 } },
  { id: 'close', label: '閉口', values: { ParamMouthOpenY: 0, ParamMouthForm: 0.15, ParamMouthFunnel: 0, ParamMouthPucker: 0 } },
];

export interface TuneTabProps {
  hub: StageHub;
  rig: RigManifest | null;
  setRig: React.Dispatch<React.SetStateAction<RigManifest | null>>;
  rigVersion: number;
  rigDirty: boolean;
  rigSaving: boolean;
  onSaveRig: () => Promise<void>;
  onRevertRig: () => void;
  onPartImageSaved: (rigVersion: number) => void;
  shader: AnimeShaderConfig;
  setShader: React.Dispatch<React.SetStateAction<AnimeShaderConfig>>;
  physicsConfig: PhysicsConfig;
  setPhysicsConfig: React.Dispatch<React.SetStateAction<PhysicsConfig>>;
  onPhysicsImpulse: (vx: number, vy: number) => void;
  manualParams: ParamValues;
  setManualParams: React.Dispatch<React.SetStateAction<ParamValues>>;
  meeting: MeetingControls;
  onGoBroadcast: () => void;
}

export function TuneTab(props: TuneTabProps) {
  const { rig, setRig, meeting } = props;
  const [tab, setTab] = useState<InspectorTab>('layers');
  const [framing, setFraming] = useState<CameraFraming>({ preset: 'custom', zoom: 1, offsetX: 0, offsetY: 0 });
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [pivotEdit, setPivotEdit] = useState(false);
  const [showBackdrop, setShowBackdrop] = useState(false);
  const [brushPartId, setBrushPartId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const updatePart = (id: string, patch: Partial<RigPartMeta>) =>
    setRig((r) => (r ? { ...r, parts: r.parts.map((p) => (p.id === id ? { ...p, ...patch } : p)) } : r));

  const setLandmark = (key: LandmarkKey, v: [number, number]) =>
    setRig((r) => (r ? { ...r, landmarks: { ...r.landmarks, [key]: v } } : r));

  const brushPart = rig?.parts.find((p) => p.id === brushPartId) ?? null;

  const save = async () => {
    setSaveError(null);
    try {
      await props.onSaveRig();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex h-full min-h-0">
      {/* ---------------------------------------------------------------- Stage */}
      <div className="relative flex min-w-0 flex-1 flex-col border-r border-white/[0.06]">
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-3 py-2 text-xs">
          <span className="font-medium text-zinc-300">即時調教舞台</span>
          <span className="text-zinc-600">滾輪縮放 · 拖曳平移 · 雙擊重設鏡頭</span>
          <div className="ml-auto flex items-center gap-2">
            <button
              className={`ui-btn flex items-center gap-1 ${pivotEdit ? 'border-amber-400/60 text-amber-200' : ''}`}
              onClick={() => {
                setPivotEdit((v) => !v);
                setTab('rig');
              }}
            >
              <Hand className="h-3.5 w-3.5" /> 畫布拖曳樞紐 {pivotEdit ? 'ON' : 'OFF'}
            </button>
            <button className={`ui-btn ${showBackdrop ? 'text-amber-200' : ''}`} onClick={() => setShowBackdrop((v) => !v)}>
              {showBackdrop ? '會議背景' : '透明棋盤'}
            </button>
          </div>
        </div>
        <StageCanvasView
          hub={props.hub}
          rig={rig}
          rigVersion={props.rigVersion}
          shader={props.shader}
          overlay={meeting.overlay}
          framing={framing}
          onFramingChange={setFraming}
          variant="tune"
          showBackdrop={showBackdrop}
          showFx={showBackdrop}
          trackingMode={meeting.tracking.mode}
          outputClients={meeting.bridgeStats.outputClients}
          bridgeConnected={meeting.bridgeStats.connected}
          onPointerLook={meeting.setPointerTarget}
          pivotEdit={pivotEdit}
          selectedPartId={selectedPartId}
          onLandmarkChange={setLandmark}
          onPartPivotChange={(id, v) => updatePart(id, { pivot: v })}
          className="min-h-0 flex-1"
        />
        {(props.rigDirty || saveError) && (
          <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-amber-400/30 bg-zinc-950/90 px-4 py-2 text-xs shadow-xl backdrop-blur">
            <span className="h-2 w-2 rounded-full bg-amber-400" />
            <span className="text-zinc-300">{saveError ? <span className="text-rose-300">{saveError}</span> : '有尚未儲存的調教變更'}</span>
            <button className="ui-btn" onClick={props.onRevertRig}>
              <RotateCcw className="mr-1 inline h-3 w-3" />
              還原
            </button>
            <button className="ui-btn-primary flex items-center gap-1.5" onClick={() => void save()} disabled={props.rigSaving}>
              {props.rigSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              儲存調教結果（同步 OBS）
            </button>
          </div>
        )}
      </div>

      {/* ------------------------------------------------------------- Inspector */}
      <aside className="flex w-[380px] shrink-0 flex-col bg-zinc-950 xl:w-[420px]">
        <div className="grid grid-cols-4 border-b border-white/[0.06] p-1.5">
          {INSPECTOR_TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`rounded-md px-1 py-1.5 text-[11px] font-medium transition ${
                tab === t.id ? 'bg-amber-400/10 text-amber-200' : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="ui-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          {!rig ? (
            <div className="ui-panel p-6 text-center text-xs text-zinc-400">尚無可調教的模型。請先完成「2. NB3 拆層」的編譯，或在右上角選擇 ★ Demo 角色。</div>
          ) : tab === 'layers' ? (
            <LayersPanel
              rig={rig}
              setRig={setRig}
              selectedPartId={selectedPartId}
              onSelect={setSelectedPartId}
              updatePart={updatePart}
              onOpenBrush={setBrushPartId}
            />
          ) : tab === 'rig' ? (
            <RigPanel
              rig={rig}
              shader={props.shader}
              setShader={props.setShader}
              pivotEdit={pivotEdit}
              setPivotEdit={setPivotEdit}
              selectedPartId={selectedPartId}
              setLandmark={setLandmark}
              updatePart={updatePart}
              dirty={props.rigDirty}
              saving={props.rigSaving}
              onSave={() => void save()}
            />
          ) : tab === 'physics' ? (
            <PhysicsPanel {...props} />
          ) : (
            <ParamsPanel {...props} />
          )}
          {rig && (
            <button className="ui-btn flex w-full items-center justify-center gap-1.5 py-2" onClick={props.onGoBroadcast}>
              <MonitorPlay className="h-3.5 w-3.5" /> 調教完成，前往「4. 會議串流」
            </button>
          )}
        </div>
      </aside>

      {brushPart && rig && (
        <AlphaBrushModal
          projectId={rig.projectId}
          part={brushPart}
          rigVersion={props.rigVersion}
          onClose={() => setBrushPartId(null)}
          onSaved={props.onPartImageSaved}
        />
      )}
    </div>
  );
}

// ============================================================================
// Layers
// ============================================================================

function LayersPanel(props: {
  rig: RigManifest;
  setRig: TuneTabProps['setRig'];
  selectedPartId: string | null;
  onSelect: (id: string | null) => void;
  updatePart: (id: string, patch: Partial<RigPartMeta>) => void;
  onOpenBrush: (id: string) => void;
}) {
  const { rig, selectedPartId } = props;
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<RigPartGroup | 'all'>('all');

  const sorted = useMemo(() => rig.parts.slice().sort((a, b) => b.zIndex - a.zIndex), [rig.parts]);
  const filtered = sorted.filter(
    (p) =>
      (group === 'all' || p.group === group) &&
      (!query || p.name.toLowerCase().includes(query.toLowerCase()) || p.role.toLowerCase().includes(query.toLowerCase())),
  );
  const selected = rig.parts.find((p) => p.id === selectedPartId) ?? null;

  /** Swap z-order with the neighbour in the full (unfiltered) stack. dir +1 = move up (towards viewer). */
  const moveZ = (id: string, dir: 1 | -1) => {
    props.setRig((r) => {
      if (!r) return r;
      const asc = r.parts.slice().sort((a, b) => a.zIndex - b.zIndex);
      const i = asc.findIndex((p) => p.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= asc.length) return r;
      const za = asc[i].zIndex;
      const zb = asc[j].zIndex === za ? za + dir : asc[j].zIndex;
      const idA = asc[i].id;
      const idB = asc[j].id;
      return { ...r, parts: r.parts.map((p) => (p.id === idA ? { ...p, zIndex: zb } : p.id === idB ? { ...p, zIndex: za } : p)) };
    });
  };

  const groups = Array.from(new Set(rig.parts.map((p) => p.group)));

  return (
    <>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜尋圖層名稱 / role" className="ui-input w-full pl-7" />
        </div>
        <select value={group} onChange={(e) => setGroup(e.target.value as RigPartGroup | 'all')} className="ui-input text-xs">
          <option value="all">全部群組</option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {GROUP_LABEL[g]}
            </option>
          ))}
        </select>
      </div>

      <div className="ui-panel divide-y divide-white/[0.04] overflow-hidden">
        <div className="flex items-center justify-between px-3 py-1.5 text-[10px] text-zinc-500">
          <span>
            {filtered.length} / {rig.parts.length} 圖層 · 上方 = 前景
          </span>
          <span className="font-mono">Z</span>
        </div>
        <div className="ui-scroll max-h-[38vh] overflow-y-auto">
          {filtered.map((p) => {
            const sel = p.id === selectedPartId;
            return (
              <div
                key={p.id}
                onClick={() => props.onSelect(sel ? null : p.id)}
                className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs ${
                  sel ? 'bg-amber-400/10' : 'hover:bg-white/[0.03]'
                } ${p.visible ? '' : 'opacity-50'}`}
              >
                <span className={`h-2 w-2 shrink-0 rounded-sm ${GROUP_COLOR[p.group]}`} />
                <div className="min-w-0 flex-1">
                  <div className={`truncate ${sel ? 'text-amber-100' : 'text-zinc-200'}`}>{p.name}</div>
                  <div className="truncate font-mono text-[10px] text-zinc-500">{p.role}</div>
                </div>
                <span className="w-7 text-right font-mono text-[10px] text-zinc-500">{p.zIndex}</span>
                <button
                  className="rounded p-1 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.updatePart(p.id, { visible: !p.visible });
                  }}
                  aria-label="切換顯示"
                >
                  {p.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {selected ? (
        <Section
          title="選取圖層"
          right={<span className="max-w-[60%] truncate font-mono text-[10px] text-amber-200/80">{selected.id}</span>}
        >
          <div className="mb-2 flex items-center gap-2">
            <img src={selected.src} alt="" className="bg-checker h-14 w-14 rounded border border-white/10 object-contain" />
            <div className="min-w-0 flex-1 text-xs">
              <div className="truncate text-zinc-100">{selected.name}</div>
              <div className="font-mono text-[10px] text-zinc-500">
                {GROUP_LABEL[selected.group]} · {Math.round(selected.bounds.w)}×{Math.round(selected.bounds.h)} · mesh {selected.meshCols}×{selected.meshRows}
              </div>
              {selected.clipBy && <div className="font-mono text-[10px] text-zinc-500">clipBy: {selected.clipBy}</div>}
            </div>
            <div className="flex flex-col gap-1">
              <button className="ui-btn px-1.5 py-1" onClick={() => moveZ(selected.id, 1)} title="Z-Order 上移">
                <ArrowUp className="h-3 w-3" />
              </button>
              <button className="ui-btn px-1.5 py-1" onClick={() => moveZ(selected.id, -1)} title="Z-Order 下移">
                <ArrowDown className="h-3 w-3" />
              </button>
            </div>
          </div>
          <RangeRow
            label="不透明度"
            value={selected.opacity}
            min={0}
            max={1}
            onChange={(v) => props.updatePart(selected.id, { opacity: v })}
            onReset={() => props.updatePart(selected.id, { opacity: 1 })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <div className="mt-1 grid grid-cols-2 gap-2">
            <label className="text-[11px] text-zinc-400">
              物理鏈
              <select
                className="ui-input mt-1 w-full text-xs"
                value={selected.physicsChain}
                onChange={(e) => props.updatePart(selected.id, { physicsChain: e.target.value as PhysicsChainId })}
              >
                {PHYSICS_CHAINS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <RangeRow
              label="物理權重"
              value={selected.physicsWeight}
              min={0}
              max={2}
              onChange={(v) => props.updatePart(selected.id, { physicsWeight: v })}
              onReset={() => props.updatePart(selected.id, { physicsWeight: 1 })}
            />
          </div>
          <button className="ui-btn-primary mt-2 flex w-full items-center justify-center gap-1.5" onClick={() => props.onOpenBrush(selected.id)}>
            <Brush className="h-3.5 w-3.5" /> 開啟 Alpha 修補筆刷
          </button>
        </Section>
      ) : (
        <p className="px-1 text-[11px] text-zinc-500">點選圖層可在舞台上高亮邊界與樞紐，並開啟 Alpha 修補筆刷清除光暈或雜點。</p>
      )}
    </>
  );
}

// ============================================================================
// Rig & pivots
// ============================================================================

function RigPanel(props: {
  rig: RigManifest;
  shader: AnimeShaderConfig;
  setShader: TuneTabProps['setShader'];
  pivotEdit: boolean;
  setPivotEdit: (v: boolean) => void;
  selectedPartId: string | null;
  setLandmark: (key: LandmarkKey, v: [number, number]) => void;
  updatePart: (id: string, patch: Partial<RigPartMeta>) => void;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
}) {
  const { rig, shader, setShader } = props;
  const [openKey, setOpenKey] = useState<LandmarkKey | null>('headPivot');
  const selected = rig.parts.find((p) => p.id === props.selectedPartId) ?? null;
  const fmt = (v: number) => v.toFixed(3);

  return (
    <>
      <Section title="除錯顯示">
        <Toggle label="線框 Wireframe" checked={shader.showWireframe} onChange={(v) => setShader((s) => ({ ...s, showWireframe: v }))} />
        <Toggle label="樞紐點 Pivots" checked={shader.showPivots} onChange={(v) => setShader((s) => ({ ...s, showPivots: v }))} />
        <Toggle label="邊界框 Bounds" checked={shader.showBounds} onChange={(v) => setShader((s) => ({ ...s, showBounds: v }))} />
      </Section>

      <Section title="骨架樞紐 Landmarks">
        <Toggle
          label={<span className="font-medium text-amber-200">畫布拖曳樞紐模式</span>}
          hint="直接在左側舞台拖曳彩色控制點"
          checked={props.pivotEdit}
          onChange={props.setPivotEdit}
        />
        <div className="mt-1 space-y-1">
          {LANDMARK_META.map((m) => {
            const v = rig.landmarks[m.key];
            const open = openKey === m.key;
            return (
              <div key={m.key} className="rounded-lg border border-white/[0.05]">
                <button className="flex w-full items-center gap-2 px-2 py-1.5 text-xs" onClick={() => setOpenKey(open ? null : m.key)}>
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: m.color }} />
                  <span className="text-zinc-200">{m.label}</span>
                  <span className="ml-auto font-mono text-[10px] text-zinc-500">
                    {fmt(v[0])}, {fmt(v[1])}
                  </span>
                </button>
                {open && (
                  <div className="px-2 pb-2">
                    <RangeRow label="X" value={v[0]} min={0} max={1} step={0.001} format={fmt} onChange={(x) => props.setLandmark(m.key, [x, v[1]])} />
                    <RangeRow label="Y" value={v[1]} min={0} max={1} step={0.001} format={fmt} onChange={(y) => props.setLandmark(m.key, [v[0], y])} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Section>

      <Section title="選取圖層樞紐">
        {selected ? (
          <>
            <div className="mb-1 truncate text-xs text-amber-100">{selected.name}</div>
            <RangeRow
              label="Pivot X"
              value={selected.pivot[0]}
              min={0}
              max={1}
              step={0.001}
              format={fmt}
              onChange={(x) => props.updatePart(selected.id, { pivot: [x, selected.pivot[1]] })}
            />
            <RangeRow
              label="Pivot Y"
              value={selected.pivot[1]}
              min={0}
              max={1}
              step={0.001}
              format={fmt}
              onChange={(y) => props.updatePart(selected.id, { pivot: [selected.pivot[0], y] })}
            />
            <RangeRow
              label="2.5D 視差 Parallax"
              value={selected.parallaxScale ?? 0}
              min={-1}
              max={1}
              onChange={(v) => props.updatePart(selected.id, { parallaxScale: v })}
              onReset={() => props.updatePart(selected.id, { parallaxScale: undefined })}
            />
          </>
        ) : (
          <p className="text-[11px] text-zinc-500">到「圖層與修補」點選一個圖層，即可在這裡與舞台上調整它的樞紐點（黃色十字）。</p>
        )}
      </Section>

      <button className="ui-btn-primary flex w-full items-center justify-center gap-1.5 py-2" disabled={!props.dirty || props.saving} onClick={props.onSave}>
        {props.saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
        儲存調教結果（同步 OBS）
      </button>
    </>
  );
}

// ============================================================================
// Physics & shader
// ============================================================================

function PhysicsPanel(props: TuneTabProps) {
  const { physicsConfig: pc, setPhysicsConfig, shader, setShader } = props;
  const setP = <K extends keyof PhysicsConfig>(k: K, v: PhysicsConfig[K]) => setPhysicsConfig((c) => ({ ...c, [k]: v }));
  const setS = <K extends keyof AnimeShaderConfig>(k: K, v: AnimeShaderConfig[K]) => setShader((c) => ({ ...c, [k]: v }));
  const resetP = (k: keyof PhysicsConfig) => () => setP(k, DEFAULT_PHYSICS_CONFIG[k]);
  const resetS = (k: keyof AnimeShaderConfig) => () => setS(k, DEFAULT_SHADER_CONFIG[k]);
  const [kick, setKick] = useState(1);

  return (
    <>
      <button
        className="ui-btn-primary flex w-full items-center justify-center gap-1.5 py-2"
        onClick={() => {
          props.onPhysicsImpulse(9 * kick, 2.5);
          setKick((k) => -k);
        }}
      >
        <Zap className="h-3.5 w-3.5" /> 測試甩頭回彈
      </button>

      <Section title="Physics3 擺動" right={<Toggle label="" checked={pc.enabled} onChange={(v) => setP('enabled', v)} />}>
        <RangeRow label="頭髮硬度 Stiffness" value={pc.hairStiffness} min={0.4} max={2} onChange={(v) => setP('hairStiffness', v)} onReset={resetP('hairStiffness')} />
        <RangeRow label="頭髮阻尼 Damping" value={pc.hairDamping} min={0.4} max={2} onChange={(v) => setP('hairDamping', v)} onReset={resetP('hairDamping')} />
        <RangeRow label="果凍眼彈性" value={pc.eyeJellyIntensity} min={0} max={2} onChange={(v) => setP('eyeJellyIntensity', v)} onReset={resetP('eyeJellyIntensity')} />
        <RangeRow label="衣物擺動" value={pc.clothIntensity} min={0} max={2} onChange={(v) => setP('clothIntensity', v)} onReset={resetP('clothIntensity')} />
        <RangeRow label="配飾彈跳" value={pc.accessoryBounce} min={0} max={2} onChange={(v) => setP('accessoryBounce', v)} onReset={resetP('accessoryBounce')} />
      </Section>

      <Section title="呼吸與眨眼">
        <Toggle label="自動呼吸" checked={pc.breathEnabled} onChange={(v) => setP('breathEnabled', v)} />
        <RangeRow label="呼吸速度" value={pc.breathSpeed} min={0.5} max={2} onChange={(v) => setP('breathSpeed', v)} onReset={resetP('breathSpeed')} />
        <RangeRow label="呼吸幅度" value={pc.breathAmp} min={0} max={1.5} onChange={(v) => setP('breathAmp', v)} onReset={resetP('breathAmp')} />
        <Toggle label="自動眨眼" checked={pc.autoBlink} onChange={(v) => setP('autoBlink', v)} />
        <RangeRow
          label="眨眼間隔"
          value={pc.blinkIntervalSec}
          min={2}
          max={6}
          step={0.1}
          format={(v) => `${v.toFixed(1)}s`}
          onChange={(v) => setP('blinkIntervalSec', v)}
          onReset={resetP('blinkIntervalSec')}
        />
      </Section>

      <Section title="二次元著色 Anime Shader">
        <RangeRow label="透眉濃度" value={shader.translucentBrowsAlpha} min={0} max={1} onChange={(v) => setS('translucentBrowsAlpha', v)} onReset={resetS('translucentBrowsAlpha')} />
        <RangeRow label="透眼濃度" value={shader.translucentLashesAlpha} min={0} max={1} onChange={(v) => setS('translucentLashesAlpha', v)} onReset={resetS('translucentLashesAlpha')} />
        <RangeRow label="瀏海額頭陰影" value={shader.bangsShadowStrength} min={0} max={1} onChange={(v) => setS('bangsShadowStrength', v)} onReset={resetS('bangsShadowStrength')} />
        <RangeRow label="頸部陰影" value={shader.neckShadowStrength} min={0} max={1} onChange={(v) => setS('neckShadowStrength', v)} onReset={resetS('neckShadowStrength')} />
      </Section>
      <p className="px-1 text-[10px] text-zinc-600">雙擊任一滑桿可恢復預設值。物理與著色設定會即時同步到 OBS 輸出。</p>
    </>
  );
}

// ============================================================================
// Parameters & expressions
// ============================================================================

function ParamsPanel(props: TuneTabProps) {
  const { manualParams, setManualParams, meeting } = props;
  const live = useLiveSample(props.hub, 15);
  const isManual = meeting.tracking.mode === 'manual';

  const setParam = (id: ParamSpec['id'], v: number) => {
    if (!isManual) meeting.updateTracking({ mode: 'manual' });
    setManualParams((p) => ({ ...p, [id]: v }));
  };

  return (
    <>
      <div className={`ui-panel flex items-center justify-between p-2.5 text-xs ${isManual ? '' : 'border-amber-400/20'}`}>
        <span className="text-zinc-400">
          驅動模式：<span className={isManual ? 'text-amber-200' : 'text-zinc-200'}>{isManual ? '手動 Manual' : meeting.tracking.mode}</span>
        </span>
        {isManual ? (
          <button className="ui-btn" onClick={() => meeting.updateTracking({ mode: 'demo' })}>
            回到自動展示
          </button>
        ) : (
          <button className="ui-btn" onClick={() => meeting.updateTracking({ mode: 'manual' })}>
            切換為手動
          </button>
        )}
      </div>

      <Section
        title="AIUEO 口型測試"
        right={
          <button className="text-[10px] text-zinc-500 hover:text-zinc-200" onClick={() => setManualParams({ ...DEFAULT_PARAM_VALUES })}>
            全部歸零
          </button>
        }
      >
        <div className="grid grid-cols-6 gap-1">
          {VOWELS.map((v) => (
            <button
              key={v.id}
              className="ui-btn px-0 py-1.5 font-mono"
              onClick={() => {
                if (!isManual) meeting.updateTracking({ mode: 'manual' });
                setManualParams((p) => ({ ...p, ...v.values }));
              }}
            >
              {v.label}
            </button>
          ))}
        </div>
      </Section>

      {PARAM_GROUPS.map((g) => {
        const specs = PARAM_SPECS.filter((s) => s.group === g.id);
        if (!specs.length) return null;
        return (
          <Section key={g.id} title={g.label}>
            {specs.map((s) =>
              s.readOnly ? (
                <RangeRow key={s.id} label={s.label} value={live.params[s.id] ?? 0} min={s.min} max={s.max} readOnly />
              ) : (
                <RangeRow
                  key={s.id}
                  label={s.label}
                  value={manualParams[s.id] ?? s.defaultValue}
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  onChange={(v) => setParam(s.id, v)}
                  onReset={() => setParam(s.id, s.defaultValue)}
                />
              ),
            )}
          </Section>
        );
      })}
    </>
  );
}
