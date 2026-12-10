import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CircleDashed,
  Cpu,
  Download,
  Hammer,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ScanEye,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ForgePlan,
  ForgeProjectSummary,
  ForgeQaReport,
  ForgeQualityTier,
  Nb3ApiConfig,
  Nb3SplitTask,
  RigManifest,
  Stage0MapKey,
} from '../../../shared/contracts';
import { buildPlan, compileForge, rerollForge, runSplit, runStage0 } from '../../lib/apiClient';

const STAGE0_MAPS: Array<{ key: Stage0MapKey; label: string; desc: string; optional?: boolean }> = [
  { key: 'part_seg', label: 'part_seg', desc: '語意分區色塊' },
  { key: 'depth', label: 'depth', desc: '深度遮擋排序' },
  { key: 'clay', label: 'clay', desc: '黏土光影體積' },
  { key: 'normals', label: 'normals', desc: '法線（選用）', optional: true },
  { key: 'metalness', label: 'metalness', desc: '金屬度（選用）', optional: true },
];

const SEMANTIC_LABEL: Record<string, string> = {
  bg: '背景',
  back_hair: '後髮',
  front_hair: '前髮',
  headwear: '頭飾',
  accessories: '配飾',
  face: '臉部',
  neck_chest: '頸胸',
  sleeves_outer: '外袖',
  arms_hands: '手臂',
  topwear: '上衣',
  waist_belt: '腰帶',
  lower_garment: '下身',
};

const fileUrl = (projectId: string, file: string, bust: string) => `/projects/${projectId}/${file}?t=${encodeURIComponent(bust)}`;
const withBust = (url: string | undefined, bust: string) => (url ? `${url}${url.includes('?') ? '&' : '?'}t=${encodeURIComponent(bust)}` : undefined);

export function ForgeTab(props: {
  apiConfig: Nb3ApiConfig;
  project: ForgeProjectSummary | null;
  onProjectUpdated: (p: ForgeProjectSummary) => void;
  onRigCompiled: (p: ForgeProjectSummary, rig: RigManifest) => void;
  onGoGenerate: () => void;
  onGoTune: () => void;
}) {
  const { project, apiConfig } = props;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mapSel, setMapSel] = useState<Record<Stage0MapKey, boolean>>({
    part_seg: true,
    depth: true,
    clay: true,
    normals: false,
    metalness: false,
  });
  const [tier, setTier] = useState<ForgeQualityTier>('standard');
  const [exportPsd, setExportPsd] = useState(true);
  const [qa, setQa] = useState<ForgeQaReport | null>(null);
  const [running, setRunning] = useState<Record<string, number>>({}); // taskId -> started epoch ms
  const [rerollTask, setRerollTask] = useState<Nb3SplitTask | null>(null);
  const [now, setNow] = useState(Date.now());
  const [batchStop, setBatchStop] = useState(false);

  useEffect(() => setQa(null), [project?.id]);
  useEffect(() => {
    if (!Object.keys(running).length) return;
    const id = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [running]);

  if (!project) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="ui-panel max-w-sm p-6 text-center">
          <Layers className="mx-auto h-7 w-7 text-amber-400/70" />
          <div className="mt-3 text-sm">尚未選擇角色專案</div>
          <p className="mt-1 text-xs text-zinc-500">請先在「1. 角色工坊」生成或匯入一張 2K 正面立繪。</p>
          <button className="ui-btn-primary mt-4" onClick={props.onGoGenerate}>
            前往角色工坊
          </button>
        </div>
      </div>
    );
  }

  const bust = project.updatedAt;
  const plan: ForgePlan | undefined = project.plan;
  const tasks = plan?.tasks ?? [];
  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const allSplitDone = tasks.length > 0 && doneCount === tasks.length;
  const hasSeg = !!project.stage0Maps.part_seg && !!project.stage0Maps.depth;
  const report = qa ?? project.qa ?? null;

  const guard = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const doStage0 = (keys: Stage0MapKey[], force = false) =>
    guard(force ? `stage0:${keys[0]}` : 'stage0', async () => {
      props.onProjectUpdated(await runStage0(project.id, apiConfig, keys, force));
    });

  const doPlan = () =>
    guard('plan', async () => {
      const res = await buildPlan(project.id, tier);
      props.onProjectUpdated(res.project);
    });

  const runOne = async (task: Nb3SplitTask, force: boolean) => {
    setRunning((r) => ({ ...r, [task.id]: Date.now() }));
    try {
      const p = await runSplit(project.id, apiConfig, [task.id], force);
      props.onProjectUpdated(p);
      return p;
    } finally {
      setRunning((r) => {
        const { [task.id]: _, ...rest } = r;
        return rest;
      });
    }
  };

  /** Runs tasks one by one (plan order respects dependencies) so each card shows live status. */
  const doSplitAll = (force: boolean) =>
    guard('split', async () => {
      setBatchStop(false);
      let stopFlag = false;
      const unsub = () => (stopFlag = true);
      stopRef.current = unsub;
      for (const t of tasks) {
        if (stopFlag) break;
        if (!force && t.status === 'done') continue;
        await runOne(t, force);
      }
      stopRef.current = null;
    });

  const doCompile = () =>
    guard('compile', async () => {
      const res = await compileForge(project.id, exportPsd);
      setQa(res.qa);
      props.onRigCompiled(res.project, res.rig);
    });

  return (
    <div className="ui-scroll h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-4">
        {/* Header */}
        <div className="flex items-center gap-4">
          {project.masterImageUrl && (
            <img src={withBust(project.masterImageUrl, bust)} alt="" className="bg-checker h-16 w-16 rounded-lg border border-white/10 object-contain" />
          )}
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold">2. NB3 拆層管線 · {project.name}</h2>
            <p className="text-xs text-zinc-500">Nano Banana 3 單跳多尺度拆層：感知圖 → 自動排程 → 單層拆分（可單獨重抽）→ 編譯骨架與 QA。</p>
          </div>
          <PipelineProgress
            steps={[!!hasSeg, !!plan, allSplitDone, project.hasRig]}
            labels={['感知圖', '排程', '拆層', '編譯']}
          />
        </div>

        {project.isDemo && (
          <div className="rounded-lg border border-emerald-400/20 bg-emerald-400/5 px-3 py-2 text-xs text-emerald-200/90">
            ★ Demo 角色已內建編譯完成的骨架，可直接
            <button className="mx-1 underline" onClick={props.onGoTune}>
              前往調教
            </button>
            或串流；也可以在這裡體驗完整拆層流程。
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-400/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <button onClick={() => setError(null)} aria-label="關閉">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* ------------------------------------------------ Step A */}
        <StepCard letter="A" title="Stage 0 感知圖" done={hasSeg} icon={<ScanEye className="h-4 w-4" />}>
          <div className="flex flex-wrap items-center gap-2">
            {STAGE0_MAPS.map((m) => (
              <label
                key={m.key}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${
                  mapSel[m.key] ? 'border-amber-400/50 bg-amber-400/10 text-amber-100' : 'border-white/[0.07] text-zinc-400'
                }`}
              >
                <input
                  type="checkbox"
                  className="accent-amber-400"
                  checked={mapSel[m.key]}
                  onChange={(e) => setMapSel((s) => ({ ...s, [m.key]: e.target.checked }))}
                />
                <span className="font-mono">{m.label}</span>
              </label>
            ))}
            <button
              className="ui-btn-primary ml-auto flex items-center gap-1.5"
              disabled={!!busy || !project.masterImageUrl}
              onClick={() => void doStage0(STAGE0_MAPS.filter((m) => mapSel[m.key]).map((m) => m.key))}
            >
              {busy === 'stage0' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              一鍵生成感知圖
            </button>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 md:grid-cols-6">
            <MapThumb label="原圖 master" url={withBust(project.masterImageUrl, bust)} />
            {STAGE0_MAPS.map((m) => {
              const url = project.stage0Maps[m.key];
              return (
                <MapThumb
                  key={m.key}
                  label={`${m.label} · ${m.desc}`}
                  url={withBust(url, bust)}
                  busy={busy === 'stage0' && mapSel[m.key] && !url ? true : busy === `stage0:${m.key}`}
                  onRedo={url ? () => void doStage0([m.key], true) : undefined}
                  disabled={!!busy}
                />
              );
            })}
          </div>
        </StepCard>

        {/* ------------------------------------------------ Step B */}
        <StepCard letter="B" title="自動排程 Planner" done={!!plan} icon={<Cpu className="h-4 w-4" />} locked={!hasSeg} lockedHint="需先完成 part_seg 與 depth">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['standard', 'Standard（省額度）', '主要部位、最少呼叫次數'],
                ['pro', 'Pro（精細果凍眼+配飾）', '眼睛分層、配飾獨立物理'],
              ] as const
            ).map(([id, label, sub]) => (
              <button
                key={id}
                onClick={() => setTier(id)}
                className={`rounded-lg border px-3 py-2 text-left ${
                  tier === id ? 'border-amber-400/60 bg-amber-400/10' : 'border-white/[0.07] hover:border-white/20'
                }`}
              >
                <div className={`text-xs font-medium ${tier === id ? 'text-amber-100' : 'text-zinc-300'}`}>{label}</div>
                <div className="text-[10px] text-zinc-500">{sub}</div>
              </button>
            ))}
            <button className="ui-btn-primary ml-auto flex items-center gap-1.5" disabled={!!busy || !hasSeg} onClick={() => void doPlan()}>
              {busy === 'plan' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
              {plan ? '重新排程' : '執行排程'}
            </button>
          </div>
          {plan && <PlanSummary plan={plan} />}
        </StepCard>

        {/* ------------------------------------------------ Step C */}
        <StepCard
          letter="C"
          title="執行拆層 & 單層重抽"
          done={allSplitDone}
          icon={<Layers className="h-4 w-4" />}
          locked={!plan}
          lockedHint="需先完成排程"
          right={plan && <span className="font-mono text-[11px] text-zinc-500">{doneCount}/{tasks.length} done</span>}
        >
          <div className="flex flex-wrap items-center gap-2">
            <button className="ui-btn-primary flex items-center gap-1.5" disabled={!!busy || !plan || allSplitDone} onClick={() => void doSplitAll(false)}>
              {busy === 'split' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              一鍵執行全部拆層
            </button>
            {busy === 'split' && (
              <button
                className="ui-btn"
                disabled={batchStop}
                onClick={() => {
                  setBatchStop(true);
                  stopRef.current?.();
                }}
              >
                {batchStop ? '目前任務結束後停止…' : '停止'}
              </button>
            )}
            <button className="ui-btn flex items-center gap-1.5" disabled={!!busy || !plan} onClick={() => void doSplitAll(true)}>
              <RefreshCw className="h-3.5 w-3.5" /> 全部強制重跑
            </button>
            <span className="ml-auto text-[11px] text-zinc-500">可續跑：已完成的任務會自動跳過，不浪費 API 額度。</span>
          </div>
          <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {tasks.map((t) => (
              <TaskCard
                key={t.id}
                projectId={project.id}
                task={t}
                bust={bust}
                runningSince={running[t.id]}
                now={now}
                disabled={!!busy && busy !== 'split'}
                busyAll={!!busy}
                onRun={() => void guard(`task:${t.id}`, async () => void (await runOne(t, t.status === 'done')))}
                onReroll={() => setRerollTask(t)}
              />
            ))}
          </div>
        </StepCard>

        {/* ------------------------------------------------ Step D */}
        <StepCard letter="D" title="編譯骨架與 QA 檢查" done={project.hasRig} icon={<Hammer className="h-4 w-4" />} locked={!allSplitDone && !project.hasRig} lockedHint="需先完成全部拆層">
          <div className="flex flex-wrap items-center gap-3">
            <button className="ui-btn-primary flex items-center gap-1.5" disabled={!!busy || !allSplitDone} onClick={() => void doCompile()}>
              {busy === 'compile' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              編譯為即時 Live2D 模型
            </button>
            <label className="flex items-center gap-1.5 text-xs text-zinc-300">
              <input type="checkbox" className="accent-amber-400" checked={exportPsd} onChange={(e) => setExportPsd(e.target.checked)} />
              同時匯出分層 .PSD
            </label>
            {project.hasRig && (
              <button className="ui-btn ml-auto flex items-center gap-1.5" onClick={props.onGoTune}>
                前往綁定調教 <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {report && <QaPanel report={report} masterUrl={withBust(project.masterImageUrl, bust)} psdUrl={report.psdExportUrl ?? project.psdUrl} bust={bust} />}
        </StepCard>
      </div>

      {rerollTask && (
        <RerollModal
          projectId={project.id}
          task={rerollTask}
          bust={bust}
          onClose={() => setRerollTask(null)}
          onSubmit={async (tweak, layerName) => {
            const t = rerollTask;
            setRunning((r) => ({ ...r, [t.id]: Date.now() }));
            try {
              props.onProjectUpdated(await rerollForge(project.id, { apiConfig, taskId: t.id, layerName, tweakInstruction: tweak }));
            } finally {
              setRunning((r) => {
                const { [t.id]: _, ...rest } = r;
                return rest;
              });
            }
          }}
        />
      )}
    </div>
  );
}

// Module-level handle for the batch stop button (one ForgeTab instance at a time).
const stopRef: { current: (() => void) | null } = { current: null };

// ============================================================================
// Pieces
// ============================================================================

function PipelineProgress(props: { steps: boolean[]; labels: string[] }) {
  return (
    <div className="hidden items-center gap-1 md:flex">
      {props.steps.map((done, i) => (
        <div key={i} className="flex items-center gap-1">
          {i > 0 && <div className={`h-px w-4 ${done ? 'bg-amber-400/60' : 'bg-white/10'}`} />}
          <span
            className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ${
              done ? 'bg-amber-400/15 text-amber-200' : 'bg-white/5 text-zinc-500'
            }`}
          >
            {done ? <Check className="h-3 w-3" /> : <CircleDashed className="h-3 w-3" />}
            {props.labels[i]}
          </span>
        </div>
      ))}
    </div>
  );
}

function StepCard(props: {
  letter: string;
  title: string;
  done: boolean;
  icon: React.ReactNode;
  locked?: boolean;
  lockedHint?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className={`ui-panel overflow-hidden ${props.locked ? 'opacity-60' : ''}`}>
      <div className="flex items-center gap-2.5 border-b border-white/[0.05] px-4 py-2.5">
        <span
          className={`flex h-6 w-6 items-center justify-center rounded-md font-mono text-xs font-bold ${
            props.done ? 'bg-amber-400 text-zinc-950' : 'bg-white/5 text-zinc-400'
          }`}
        >
          {props.done ? <Check className="h-3.5 w-3.5" /> : props.letter}
        </span>
        <span className="text-zinc-400">{props.icon}</span>
        <h3 className="text-sm font-semibold">
          Step {props.letter} — {props.title}
        </h3>
        {props.locked && <span className="text-[11px] text-zinc-500">（{props.lockedHint}）</span>}
        <span className="ml-auto">{props.right}</span>
      </div>
      <div className="p-4">{props.children}</div>
    </section>
  );
}

function MapThumb(props: { label: string; url?: string; busy?: boolean; onRedo?: () => void; disabled?: boolean }) {
  return (
    <div className="group">
      <div className="bg-checker relative aspect-square overflow-hidden rounded-lg border border-white/10">
        {props.url ? (
          <a href={props.url} target="_blank" rel="noreferrer">
            <img src={props.url} alt={props.label} className="h-full w-full object-contain" />
          </a>
        ) : (
          <div className="flex h-full items-center justify-center bg-zinc-900/80 text-[10px] text-zinc-600">尚未生成</div>
        )}
        {props.busy && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50">
            <Loader2 className="h-5 w-5 animate-spin text-amber-300" />
          </div>
        )}
        {props.onRedo && (
          <button
            className="absolute right-1 top-1 hidden rounded bg-black/70 p-1 text-zinc-300 hover:text-amber-200 disabled:opacity-40 group-hover:block"
            onClick={props.onRedo}
            disabled={props.disabled}
            title="重新生成這張"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        )}
      </div>
      <div className="mt-1 truncate font-mono text-[10px] text-zinc-500">{props.label}</div>
    </div>
  );
}

function PlanSummary(props: { plan: ForgePlan }) {
  const { plan } = props;
  const regions = useMemo(() => {
    const entries = Object.entries(plan.semanticPixelCounts).filter(([k, v]) => k !== 'bg' && v > 0);
    const total = entries.reduce((s, [, v]) => s + v, 0) || 1;
    return entries.sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ key: k, pct: (v / total) * 100 }));
  }, [plan.semanticPixelCounts]);
  const o = plan.occlusion;
  return (
    <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_280px]">
      <div>
        <div className="ui-label mb-1.5">偵測到的語意區域</div>
        <div className="flex flex-wrap gap-1.5">
          {regions.map((r) => (
            <span key={r.key} className="rounded-md border border-white/[0.07] bg-white/[0.02] px-2 py-1 text-[11px]">
              <span className="text-zinc-200">{SEMANTIC_LABEL[r.key] ?? r.key}</span>
              <span className="ml-1.5 font-mono text-zinc-500">{r.pct.toFixed(1)}%</span>
            </span>
          ))}
        </div>
        <div className="mt-2 text-[11px] text-zinc-500">
          {plan.tasks.length} 個拆層任務 · tier <span className="font-mono text-zinc-300">{plan.tier}</span> · canvas{' '}
          <span className="font-mono text-zinc-300">{plan.canvasSize}px</span>
        </div>
      </div>
      <div className={`rounded-lg border p-2.5 text-[11px] ${o.triggered2Hop ? 'border-amber-400/30 bg-amber-400/5' : 'border-white/[0.07]'}`}>
        <div className="mb-1 flex items-center gap-1.5 font-medium">
          {o.triggered2Hop ? <AlertTriangle className="h-3.5 w-3.5 text-amber-300" /> : <Check className="h-3.5 w-3.5 text-emerald-300" />}
          遮擋分析 Occlusion {o.triggered2Hop ? '→ 啟用 2-hop' : '→ 單跳即可'}
        </div>
        <div className="space-y-0.5 font-mono text-zinc-400">
          <div>遮擋比例 {(o.occlRatio * 100).toFixed(1)}%</div>
          <div>主要連通塊 {o.majorComponents}</div>
          <div className="truncate">遮擋物 {o.occluders.length ? o.occluders.join(', ') : '—'}</div>
        </div>
      </div>
    </div>
  );
}

const STATUS_STYLE: Record<Nb3SplitTask['status'], string> = {
  pending: 'bg-white/5 text-zinc-400',
  running: 'bg-amber-400/15 text-amber-200',
  done: 'bg-emerald-400/15 text-emerald-300',
  error: 'bg-rose-400/15 text-rose-300',
};

function TaskCard(props: {
  projectId: string;
  task: Nb3SplitTask;
  bust: string;
  runningSince?: number;
  now: number;
  disabled: boolean;
  busyAll: boolean;
  onRun: () => void;
  onReroll: () => void;
}) {
  const { task } = props;
  const isRunning = props.runningSince !== undefined;
  const status: Nb3SplitTask['status'] = isRunning ? 'running' : task.status;
  const elapsed = isRunning ? (props.now - props.runningSince!) / 1000 : task.durationMs !== undefined ? task.durationMs / 1000 : null;

  return (
    <div className={`rounded-lg border bg-zinc-950/50 p-2.5 ${isRunning ? 'border-amber-400/40' : 'border-white/[0.07]'}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-zinc-100">{task.label}</div>
          <div className="mt-0.5 flex flex-wrap gap-1 font-mono text-[9px] text-zinc-500">
            <span>S{task.stratum}</span>
            <span>{task.imageSize}</span>
            <span>{task.layerSpecs.length} 層</span>
            {task.guideOnly && <span className="text-sky-300/80">guide</span>}
            {task.dependsOn && <span>← {task.dependsOn}</span>}
          </div>
        </div>
        <span className={`flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] ${STATUS_STYLE[status]}`}>
          {isRunning && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
          {status}
        </span>
      </div>

      <div className="mt-2 grid grid-cols-6 gap-1">
        {task.layerSpecs.map((spec, i) => {
          const file = task.outputFiles[i];
          return (
            <div key={spec.name} className="bg-checker aspect-square overflow-hidden rounded border border-white/10" title={`${spec.name} · ${spec.role}`}>
              {file ? <img src={fileUrl(props.projectId, file, props.bust)} alt={spec.name} className="h-full w-full object-contain" /> : null}
            </div>
          );
        })}
      </div>
      <div className="mt-1 truncate text-[10px] text-zinc-500">{task.layerSpecs.map((s) => s.name).join(' · ')}</div>
      {task.error && status === 'error' && <div className="mt-1 line-clamp-2 text-[10px] text-rose-300">{task.error}</div>}

      <div className="mt-2 flex items-center gap-1.5">
        <span className="font-mono text-[10px] text-zinc-500">{elapsed !== null ? `${elapsed.toFixed(1)}s` : '—'}</span>
        <button className="ui-btn ml-auto px-2 py-1 text-[11px]" disabled={props.busyAll || isRunning} onClick={props.onRun}>
          {task.status === 'done' ? '重跑' : '執行'}
        </button>
        <button className="ui-btn px-2 py-1 text-[11px] text-amber-200" disabled={props.busyAll || isRunning || task.status !== 'done'} onClick={props.onReroll}>
          重抽調整
        </button>
      </div>
    </div>
  );
}

function RerollModal(props: {
  projectId: string;
  task: Nb3SplitTask;
  bust: string;
  onClose: () => void;
  onSubmit: (tweak: string, layerName?: string) => Promise<void>;
}) {
  const { task } = props;
  const [tweak, setTweak] = useState('');
  const [layer, setLayer] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tips = ['保留完整耳環，不要切到瀏海', '邊緣更乾淨，不要殘留背景色', '補完被頭髮遮住的部分', '眼睛高光要獨立保留'];

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await props.onSubmit(tweak.trim(), layer || undefined);
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" data-hotkey-block onMouseDown={() => !busy && props.onClose()}>
      <div className="w-full max-w-lg rounded-xl border border-white/10 bg-zinc-950 p-5 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">重抽調整 · {task.label}</h3>
          <button className="text-zinc-500 hover:text-zinc-200" onClick={props.onClose} aria-label="關閉">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1 text-xs text-zinc-500">只重新執行這個任務（或其中一層），其餘圖層維持不變，不浪費 API 額度。</p>

        <div className="mt-3">
          <div className="ui-label mb-1.5">重抽範圍</div>
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setLayer('')}
              className={`rounded-md border px-2 py-1 text-[11px] ${layer === '' ? 'border-amber-400/60 bg-amber-400/10 text-amber-100' : 'border-white/10 text-zinc-400'}`}
            >
              整個任務（{task.layerSpecs.length} 層）
            </button>
            {task.layerSpecs.map((s, i) => (
              <button
                key={s.name}
                onClick={() => setLayer(s.name)}
                className={`flex items-center gap-1.5 rounded-md border px-1.5 py-1 text-[11px] ${
                  layer === s.name ? 'border-amber-400/60 bg-amber-400/10 text-amber-100' : 'border-white/10 text-zinc-400'
                }`}
              >
                {task.outputFiles[i] && <img src={fileUrl(props.projectId, task.outputFiles[i], props.bust)} alt="" className="bg-checker h-5 w-5 rounded object-contain" />}
                {s.name}
              </button>
            ))}
          </div>
        </div>

        <label className="mt-3 block">
          <span className="ui-label">調整指示</span>
          <textarea
            className="ui-input mt-1.5 w-full"
            rows={3}
            value={tweak}
            onChange={(e) => setTweak(e.target.value)}
            placeholder="例如：保留完整耳環，不要切到瀏海"
            autoFocus
          />
        </label>
        <div className="mt-1.5 flex flex-wrap gap-1">
          {tips.map((t) => (
            <button key={t} className="ui-chip" onClick={() => setTweak(t)}>
              {t}
            </button>
          ))}
        </div>
        {error && <div className="mt-2 text-xs text-rose-300">{error}</div>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="ui-btn" onClick={props.onClose} disabled={busy}>
            取消
          </button>
          <button className="ui-btn-primary flex items-center gap-1.5" disabled={busy || !tweak.trim()} onClick={() => void submit()}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            只重抽這{layer ? '一層' : '個任務'}
          </button>
        </div>
      </div>
    </div>
  );
}

function QaPanel(props: { report: ForgeQaReport; masterUrl?: string; psdUrl?: string; bust: string }) {
  const { report } = props;
  const [showLog, setShowLog] = useState(false);
  const iouOk = report.silhouetteIoU >= 0.95;
  const maeOk = report.passed;
  return (
    <div className="mt-4 space-y-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Metric label="輪廓 IoU" value={report.silhouetteIoU.toFixed(4)} ok={iouOk} />
        <Metric label="MAE 誤差" value={`${report.finalMae.toFixed(3)}`} sub={`raw ${report.rawMae.toFixed(3)}`} ok={maeOk} />
        <Metric label="層數" value={String(report.layerCount)} ok />
        <Metric label="QA 結果" value={report.passed ? 'PASSED' : 'REVIEW'} ok={report.passed} />
      </div>

      {report.warnings.length > 0 && (
        <ul className="space-y-0.5 rounded-lg border border-amber-400/20 bg-amber-400/5 px-3 py-2 text-[11px] text-amber-100/90">
          {report.warnings.map((w, i) => (
            <li key={i}>⚠ {w}</li>
          ))}
        </ul>
      )}

      <div className="grid grid-cols-3 gap-2">
        <QaImage label="原圖" url={props.masterUrl} />
        <QaImage label="合成 Composite" url={withBust(report.restCompositeUrl, props.bust)} />
        <QaImage label="5x 差異熱力圖" url={withBust(report.overviewHeatmapUrl, props.bust)} dark />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button className="ui-btn text-[11px]" onClick={() => setShowLog((v) => !v)}>
          Z-Order DAG 摘要（{report.zOrderLog.length}）{showLog ? '▲' : '▼'}
        </button>
        {props.psdUrl && (
          <a href={props.psdUrl} download className="ui-btn flex items-center gap-1.5 text-[11px] text-amber-200">
            <Download className="h-3.5 w-3.5" /> 下載分層 .psd
          </a>
        )}
      </div>
      {showLog && (
        <pre className="ui-scroll max-h-48 overflow-auto rounded-lg border border-white/[0.06] bg-black/40 p-2.5 font-mono text-[10px] leading-relaxed text-zinc-400">
          {report.zOrderLog.join('\n')}
        </pre>
      )}
    </div>
  );
}

function Metric(props: { label: string; value: string; sub?: string; ok: boolean }) {
  return (
    <div className="rounded-lg border border-white/[0.07] px-3 py-2">
      <div className="text-[10px] text-zinc-500">{props.label}</div>
      <div className={`font-mono text-sm ${props.ok ? 'text-emerald-300' : 'text-amber-300'}`}>{props.value}</div>
      {props.sub && <div className="font-mono text-[9px] text-zinc-600">{props.sub}</div>}
    </div>
  );
}

function QaImage(props: { label: string; url?: string; dark?: boolean }) {
  return (
    <div>
      <div className={`${props.dark ? 'bg-black' : 'bg-checker'} aspect-square overflow-hidden rounded-lg border border-white/10`}>
        {props.url ? (
          <a href={props.url} target="_blank" rel="noreferrer">
            <img src={props.url} alt={props.label} className="h-full w-full object-contain" />
          </a>
        ) : (
          <div className="flex h-full items-center justify-center text-[10px] text-zinc-600">—</div>
        )}
      </div>
      <div className="mt-1 text-center text-[10px] text-zinc-500">{props.label}</div>
    </div>
  );
}
