import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Download, ImageUp, Loader2, Lock, RefreshCw, Sparkles, Upload, Wand2, X } from 'lucide-react';
import type { CharacterGenerationRequest, ForgeProjectSummary, Nb3ApiConfig } from '../../../shared/contracts';
import { generateProject, uploadProject } from '../../lib/apiClient';

type StylePreset = CharacterGenerationRequest['stylePreset'];
type SourceMode = 'prompt' | 'reference';

const STYLES: Array<{ id: StylePreset; label: string }> = [
  { id: 'cel-anime', label: '賽璐珞動漫' },
  { id: 'painterly-anime', label: '厚塗插畫' },
  { id: 'chibi-vtuber', label: 'Q版 VTuber' },
  { id: 'cyber-stylized', label: '賽博機能' },
  { id: 'custom', label: '自訂' },
];

const TEMPLATES: Array<{ title: string; emoji: string; name: string; style: StylePreset; prompt: string }> = [
  {
    title: '溫暖系科技顧問女孩',
    emoji: '☀️',
    name: '暖暖 Nuan',
    style: 'cel-anime',
    prompt:
      '二十出頭的科技顧問女孩，栗棕色中長髮微捲、側邊別著香蕉造型髮夾，琥珀色大眼睛，米白針織上衣搭配淺卡其西裝外套，胸前別著小小的工作證，表情親切自信，正面半身站姿，雙手自然下垂。',
  },
  {
    title: '冷酷賽博工程師',
    emoji: '🛰️',
    name: 'Kairo 凱洛',
    style: 'cyber-stylized',
    prompt:
      '冷靜寡言的賽博工程師，銀灰色俐落短髮帶一撮螢光青挑染，左眼下方有細小的電路紋身，黑色高領機能外套配發光青色線條與金屬扣件，耳上掛著半透明 AR 耳機，正面半身站姿，神情冷淡但眼神專注。',
  },
  {
    title: '治癒系柴犬咖啡師',
    emoji: '☕',
    name: '小柴 Shiba',
    style: 'painterly-anime',
    prompt:
      '柴犬獸耳的咖啡師女孩，蓬鬆的橘棕色短髮與毛茸茸的柴犬耳朵，圓圓的深褐色眼睛，臉頰淡淡腮紅，奶茶色圍裙配白襯衫，領口繫著咖啡豆造型小領結，笑容溫暖療癒，正面半身站姿。',
  },
  {
    title: '元氣系遊戲實況主',
    emoji: '🎮',
    name: 'Mochi 麻糬',
    style: 'chibi-vtuber',
    prompt:
      '元氣滿滿的遊戲實況主少女，粉紫漸層雙馬尾，頭戴貓耳造型耳機，瞳孔有星星形狀的高光，寬鬆黑色連帽衫印著像素愛心圖案，正面半身站姿，充滿活力的笑容。',
  },
];

const REFINE_SUGGESTIONS = ['幫她加上細框眼鏡', '把外套改成米白色', '頭髮再長一點、到肩膀', '表情更溫柔、微笑', '移除手上的道具'];

export function GenerateTab(props: {
  apiConfig: Nb3ApiConfig;
  project: ForgeProjectSummary | null;
  onProjectUpdated: (p: ForgeProjectSummary) => void;
  onGoForge: () => void;
  onOpenApiSettings: () => void;
}) {
  const { project, apiConfig } = props;
  const demoMode = !apiConfig.apiKey.trim();

  const [mode, setMode] = useState<SourceMode>('prompt');
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [style, setStyle] = useState<StylePreset>('cel-anime');
  const [aspect, setAspect] = useState<'1:1' | '3:4'>('3:4');
  const [refImage, setRefImage] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [refine, setRefine] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [busy, setBusy] = useState<null | 'generate' | 'import' | 'transform' | 'refine'>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 100);
    return () => window.clearInterval(id);
  }, [busy, startedAt]);

  // Reset refinement history when switching projects.
  useEffect(() => setHistory([]), [project?.id]);

  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<ForgeProjectSummary>, after?: () => void) => {
    setBusy(kind);
    setError(null);
    setStartedAt(Date.now());
    setElapsed(0);
    try {
      const p = await fn();
      props.onProjectUpdated(p);
      after?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const fallbackName = () => name.trim() || `我的角色 ${new Date().toLocaleDateString('zh-TW')}`;

  const generateFromPrompt = () =>
    run('generate', () =>
      generateProject({ name: fallbackName(), prompt: prompt.trim(), stylePreset: style, aspectRatio: aspect, apiConfig }),
    );

  const importDirect = () => refImage && run('import', () => uploadProject(fallbackName(), refImage), props.onGoForge);

  const transformReference = () =>
    refImage &&
    run('transform', () =>
      generateProject({
        name: fallbackName(),
        prompt: prompt.trim() || '依照參考圖的人物特徵，轉繪為正面、左右對稱、適合 Live2D 拆層的二次元半身立繪。',
        stylePreset: style,
        aspectRatio: aspect,
        referenceImageDataUrl: refImage,
        apiConfig,
      }),
    );

  const doRefine = (instruction: string) => {
    const text = instruction.trim();
    if (!project || !text) return;
    return run(
      'refine',
      () =>
        generateProject({
          projectId: project.id,
          name: project.name,
          prompt: prompt.trim(),
          stylePreset: style,
          refinementInstruction: text,
          apiConfig,
        }),
      () => {
        setHistory((h) => [...h, text]);
        setRefine('');
      },
    );
  };

  const onFile = async (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    try {
      setRefImage(await readImageAsDataUrl(file, 2048));
      if (!name) setName(file.name.replace(/\.[^.]+$/, ''));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const master = project?.masterImageUrl ? `${project.masterImageUrl}?t=${encodeURIComponent(project.updatedAt)}` : null;

  return (
    <div className="flex h-full min-h-0">
      {/* ----------------------------------------------------------- Creator */}
      <aside className="ui-scroll w-[440px] shrink-0 space-y-4 overflow-y-auto border-r border-white/[0.06] p-4">
        <div>
          <h2 className="text-base font-semibold">1. 角色工坊</h2>
          <p className="mt-0.5 text-xs text-zinc-500">用一句話或一張照片，讓 Nano Banana 3 產出適合拆層的 2K RGBA 正面立繪。</p>
        </div>

        {demoMode && (
          <button
            onClick={props.onOpenApiSettings}
            className="w-full rounded-lg border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2 text-left text-[11px] leading-relaxed text-amber-100/90 hover:border-amber-400/40"
          >
            目前未設定 API Key：可直接匯入母圖，或用內建 Demo Lumina 練習調教與串流。AI 生圖與拆層需要 Gemini API Key。點此設定 →
          </button>
        )}

        <div className="grid grid-cols-2 rounded-lg border border-white/[0.07] p-1">
          {(
            [
              ['prompt', '從文字描述生成', <Wand2 key="i" className="h-3.5 w-3.5" />],
              ['reference', '照片／參考圖轉 Live2D', <ImageUp key="i" className="h-3.5 w-3.5" />],
            ] as const
          ).map(([id, label, icon]) => (
            <button
              key={id}
              onClick={() => setMode(id)}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs transition ${
                mode === id ? 'bg-amber-400/15 text-amber-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>

        <label className="block">
          <span className="ui-label">角色名稱</span>
          <input className="ui-input mt-1.5 w-full" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：暖暖 Nuan" />
        </label>

        {mode === 'reference' && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void onFile(e.dataTransfer.files?.[0]);
            }}
            onClick={() => !refImage && fileRef.current?.click()}
            className={`relative flex min-h-[180px] cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-dashed transition ${
              dragOver ? 'border-amber-400 bg-amber-400/5' : 'border-white/15 hover:border-white/30'
            }`}
          >
            {refImage ? (
              <>
                <img src={refImage} alt="參考圖" className="bg-checker max-h-[260px] w-full object-contain" />
                <button
                  className="absolute right-2 top-2 rounded-md bg-black/60 p-1 text-zinc-300 hover:text-white"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRefImage(null);
                  }}
                  aria-label="移除參考圖"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <div className="p-6 text-center">
                <Upload className="mx-auto h-6 w-6 text-zinc-500" />
                <div className="mt-2 text-xs text-zinc-300">拖放或點擊上傳參考圖</div>
                <div className="mt-1 text-[10px] text-zinc-500">真人照片、手繪草稿或既有的動漫立繪皆可 · PNG / JPG / WebP</div>
              </div>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void onFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
        )}

        <label className="block">
          <span className="ui-label">{mode === 'prompt' ? '角色概念描述' : '轉繪指示（選填）'}</span>
          <textarea
            className="ui-input mt-1.5 w-full"
            rows={mode === 'prompt' ? 6 : 3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={
              mode === 'prompt'
                ? '描述髮型、髮色、眼睛、服裝、配件與個性…越具體，拆層越精準。'
                : '例如：保留眼鏡與髮型，服裝改成深藍色西裝外套。'
            }
          />
        </label>

        <div>
          <span className="ui-label">風格 Style Preset</span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {STYLES.map((s) => (
              <button
                key={s.id}
                onClick={() => setStyle(s.id)}
                className={`rounded-full border px-3 py-1 text-xs transition ${
                  style === s.id ? 'border-amber-400/70 bg-amber-400/15 text-amber-100' : 'border-white/10 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-2 text-[11px] text-zinc-500">
            比例
            {(['3:4', '1:1'] as const).map((a) => (
              <button key={a} onClick={() => setAspect(a)} className={`rounded px-1.5 py-0.5 font-mono ${aspect === a ? 'bg-white/10 text-zinc-200' : 'hover:text-zinc-300'}`}>
                {a}
              </button>
            ))}
            <span className="ml-auto">輸出 2048×2048 RGBA</span>
          </div>
        </div>

        {mode === 'prompt' ? (
          <>
            <div>
              <span className="ui-label">靈感模板 · 一鍵填入</span>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                {TEMPLATES.map((t) => (
                  <button
                    key={t.title}
                    onClick={() => {
                      setName(t.name);
                      setPrompt(t.prompt);
                      setStyle(t.style);
                    }}
                    className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-2 text-left transition hover:border-amber-400/40"
                  >
                    <div className="text-base leading-none">{t.emoji}</div>
                    <div className="mt-1 text-xs text-zinc-200">{t.title}</div>
                  </button>
                ))}
              </div>
            </div>
            <button
              className="ui-btn-primary flex w-full items-center justify-center gap-2 py-2.5"
              disabled={!!busy || !prompt.trim()}
              onClick={() => void generateFromPrompt()}
            >
              {busy === 'generate' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              以 Nano Banana 3 生成 2K 透明立繪
            </button>
          </>
        ) : (
          <div className="space-y-2">
            <button className="ui-btn flex w-full items-center justify-center gap-2 py-2.5" disabled={!refImage || !!busy} onClick={() => void importDirect()}>
              {busy === 'import' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
              直接匯入為母圖（跳過生圖，直接進入拆層）
            </button>
            <button
              className="ui-btn-primary flex w-full items-center justify-center gap-2 py-2.5"
              disabled={!refImage || !!busy}
              onClick={() => void transformReference()}
            >
              {busy === 'transform' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              以此圖為參考，請 NB3 轉繪為 Live2D 正面立繪
            </button>
          </div>
        )}

        {error && <div className="rounded-lg border border-rose-400/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>}
      </aside>

      {/* ----------------------------------------------------------- Preview */}
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 text-xs">
          <span className="font-medium text-zinc-200">{project ? project.name : '尚未建立角色'}</span>
          {project && <span className="font-mono text-[10px] text-zinc-500">master_2k.png · RGBA</span>}
          {busy && (
            <span className="ml-2 flex items-center gap-1.5 text-amber-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> NB3 生成中… {elapsed.toFixed(1)}s
            </span>
          )}
          {master && (
            <a href={master} download className="ml-auto flex items-center gap-1 text-zinc-500 hover:text-zinc-200">
              <Download className="h-3.5 w-3.5" /> 下載 PNG
            </a>
          )}
        </div>

        <div className="relative min-h-0 flex-1 p-4">
          {master ? (
            <div className="bg-checker relative flex h-full items-center justify-center overflow-hidden rounded-xl border border-white/10">
              <img src={master} alt={project?.name} className={`max-h-full max-w-full object-contain transition ${busy ? 'opacity-40 blur-[1px]' : ''}`} />
            </div>
          ) : (
            <EmptyPreview busy={!!busy} />
          )}
        </div>

        {project?.masterImageUrl && (
          <div className="border-t border-white/[0.06] p-4">
            <div className="mb-2 flex items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 text-amber-400" />
              <span className="text-xs font-semibold">多輪精修 Multi-Turn Refinement</span>
              {history.length > 0 && <span className="text-[10px] text-zinc-500">已精修 {history.length} 次</span>}
            </div>
            {history.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1">
                {history.map((h, i) => (
                  <span key={i} className="rounded-full bg-white/5 px-2 py-0.5 text-[10px] text-zinc-400">
                    {i + 1}. {h}
                  </span>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <input
                className="ui-input flex-1"
                value={refine}
                onChange={(e) => setRefine(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void doRefine(refine)}
                placeholder="例如：幫她加上細框眼鏡、把外套改成米白色"
                disabled={!!busy}
              />
              <button className="ui-btn flex items-center gap-1.5" disabled={!!busy || !refine.trim()} onClick={() => void doRefine(refine)}>
                {busy === 'refine' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                精修
              </button>
              <button className="ui-btn-primary flex items-center gap-1.5" disabled={!!busy} onClick={props.onGoForge}>
                <Lock className="h-3.5 w-3.5" /> 鎖定母圖，前往拆層 <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {REFINE_SUGGESTIONS.map((s) => (
                <button key={s} className="ui-chip" disabled={!!busy} onClick={() => setRefine(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function EmptyPreview(props: { busy: boolean }) {
  const steps = [
    ['1', '角色工坊', '生成或匯入 2K 正面立繪'],
    ['2', 'NB3 拆層', '感知圖 → 排程 → 單跳拆層 → 編譯'],
    ['3', '綁定調教', '樞紐、物理、二次元著色'],
    ['4', '會議串流', 'OBS 虛擬攝影機 → Google Meet'],
  ];
  return (
    <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-white/10 text-center">
      {props.busy ? (
        <>
          <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
          <div className="mt-3 text-sm text-zinc-300">Nano Banana 3 正在繪製你的角色…</div>
          <div className="mt-1 text-xs text-zinc-500">通常需要 15–40 秒</div>
        </>
      ) : (
        <>
          <Sparkles className="h-8 w-8 text-amber-400/70" />
          <div className="mt-3 text-sm text-zinc-200">從左側建立你的第一個 Live2D 角色</div>
          <div className="mt-6 grid max-w-2xl grid-cols-2 gap-2 px-6 md:grid-cols-4">
            {steps.map(([n, t, d]) => (
              <div key={n} className="ui-panel p-3 text-left">
                <div className="font-mono text-[10px] text-amber-300">STEP {n}</div>
                <div className="mt-1 text-xs text-zinc-200">{t}</div>
                <div className="mt-0.5 text-[10px] leading-relaxed text-zinc-500">{d}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function readImageAsDataUrl(file: File, maxSide: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s);
      c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('無法讀取這張圖片'));
    };
    img.src = url;
  });
}
