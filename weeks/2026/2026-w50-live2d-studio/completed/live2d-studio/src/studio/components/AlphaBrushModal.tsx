import { useCallback, useEffect, useRef, useState } from 'react';
import { Eraser, Loader2, Paintbrush, Save, Undo2, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { RigPartMeta } from '../../../shared/contracts';
import { updatePartImage } from '../../lib/apiClient';

type Tool = 'erase' | 'restore';

const MAX_UNDO = 30;

/**
 * Single-part alpha clean-up: erase halos / stray pixels, or softly paint the
 * original pixels back from the snapshot taken when the modal opened.
 */
export function AlphaBrushModal(props: {
  projectId: string;
  part: RigPartMeta;
  rigVersion: number;
  onClose: () => void;
  onSaved: (rigVersion: number) => void;
}) {
  const { part } = props;
  const viewRef = useRef<HTMLCanvasElement>(null);
  const origRef = useRef<HTMLCanvasElement | null>(null);
  const stampRef = useRef<HTMLCanvasElement | null>(null);
  const undoRef = useRef<ImageData[]>([]);
  const lastPt = useRef<[number, number] | null>(null);
  const painting = useRef(false);

  const [tool, setTool] = useState<Tool>('erase');
  const [size, setSize] = useState(28);
  const [hardness, setHardness] = useState(0.55);
  const [zoom, setZoom] = useState<'fit' | 2>('fit');
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [scale, setScale] = useState(1);

  // Load the part PNG into the editable canvas + keep a pristine snapshot.
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const view = viewRef.current;
      if (!view) return;
      view.width = w;
      view.height = h;
      view.getContext('2d')!.drawImage(img, 0, 0);
      const orig = document.createElement('canvas');
      orig.width = w;
      orig.height = h;
      orig.getContext('2d')!.drawImage(img, 0, 0);
      origRef.current = orig;
      setDims({ w, h });
    };
    img.onerror = () => setError('無法載入圖層 PNG');
    img.src = `${part.src}${part.src.includes('?') ? '&' : '?'}v=${props.rigVersion}-${Date.now()}`;
  }, [part.src, props.rigVersion]);

  // Compute display scale.
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!dims) return;
    const update = () => {
      const el = stageRef.current;
      if (!el) return;
      const fit = Math.min((el.clientWidth - 32) / dims.w, (el.clientHeight - 32) / dims.h, 4);
      setScale(zoom === 'fit' ? Math.max(0.05, fit) : Math.max(0.05, fit) * zoom);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [dims, zoom]);

  const pushUndo = () => {
    const view = viewRef.current;
    if (!view) return;
    const ctx = view.getContext('2d')!;
    undoRef.current.push(ctx.getImageData(0, 0, view.width, view.height));
    if (undoRef.current.length > MAX_UNDO) undoRef.current.shift();
    setUndoCount(undoRef.current.length);
  };

  const undo = useCallback(() => {
    const view = viewRef.current;
    const snap = undoRef.current.pop();
    if (!view || !snap) return;
    view.getContext('2d')!.putImageData(snap, 0, 0);
    setUndoCount(undoRef.current.length);
    setDirty(true);
  }, []);

  const stamp = (x: number, y: number) => {
    const view = viewRef.current;
    if (!view) return;
    const ctx = view.getContext('2d')!;
    const r = size / 2;
    const inner = r * Math.min(0.98, hardness);
    if (tool === 'erase') {
      const g = ctx.createRadialGradient(x, y, inner, x, y, r);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    const orig = origRef.current;
    if (!orig) return;
    const d = Math.ceil(size) + 2;
    let st = stampRef.current;
    if (!st) {
      st = document.createElement('canvas');
      stampRef.current = st;
    }
    if (st.width !== d || st.height !== d) {
      st.width = d;
      st.height = d;
    }
    const sctx = st.getContext('2d')!;
    sctx.globalCompositeOperation = 'source-over';
    sctx.clearRect(0, 0, d, d);
    const ox = Math.round(x - d / 2);
    const oy = Math.round(y - d / 2);
    sctx.drawImage(orig, ox, oy, d, d, 0, 0, d, d);
    const g = sctx.createRadialGradient(x - ox, y - oy, inner, x - ox, y - oy, r);
    g.addColorStop(0, 'rgba(0,0,0,0.6)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.globalCompositeOperation = 'destination-in';
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, d, d);
    ctx.drawImage(st, ox, oy);
  };

  const toImage = (e: React.PointerEvent): [number, number] => {
    const rect = viewRef.current!.getBoundingClientRect();
    return [((e.clientX - rect.left) / rect.width) * (dims?.w ?? 1), ((e.clientY - rect.top) / rect.height) * (dims?.h ?? 1)];
  };

  const strokeTo = (pt: [number, number]) => {
    const prev = lastPt.current ?? pt;
    const dist = Math.hypot(pt[0] - prev[0], pt[1] - prev[1]);
    const spacing = Math.max(1, size * 0.2);
    const n = Math.max(1, Math.ceil(dist / spacing));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      stamp(prev[0] + (pt[0] - prev[0]) * t, prev[1] + (pt[1] - prev[1]) * t);
    }
    lastPt.current = pt;
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dims || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pushUndo();
    painting.current = true;
    const pt = toImage(e);
    lastPt.current = null;
    stamp(pt[0], pt[1]);
    lastPt.current = pt;
    setDirty(true);
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    if (painting.current) strokeTo(toImage(e));
  };
  const onUp = () => {
    painting.current = false;
    lastPt.current = null;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      } else if (e.key === '[') setSize((s) => Math.max(2, s - 4));
      else if (e.key === ']') setSize((s) => Math.min(200, s + 4));
      else if (e.key.toLowerCase() === 'e') setTool('erase');
      else if (e.key.toLowerCase() === 'r') setTool('restore');
      else if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, props]);

  const save = async () => {
    const view = viewRef.current;
    if (!view) return;
    setSaving(true);
    setError(null);
    try {
      const res = await updatePartImage(props.projectId, part.id, view.toDataURL('image/png'));
      setDirty(false);
      props.onSaved(res.rigVersion);
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" data-hotkey-block>
      <div className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-white/10 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/5 px-4 py-3">
          <div>
            <div className="text-sm font-semibold text-zinc-100">Alpha 修補筆刷</div>
            <div className="font-mono text-[11px] text-zinc-500">
              {part.name} · {part.role} {dims && `· ${dims.w}×${dims.h} RGBA`}
            </div>
          </div>
          <button className="rounded p-1 text-zinc-500 hover:bg-white/5 hover:text-zinc-200" onClick={props.onClose} aria-label="關閉">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-b border-white/5 px-4 py-2 text-xs">
          <div className="flex overflow-hidden rounded-lg border border-white/10">
            <ToolBtn active={tool === 'erase'} onClick={() => setTool('erase')} icon={<Eraser className="h-3.5 w-3.5" />} label="橡皮擦 (E)" />
            <ToolBtn
              active={tool === 'restore'}
              onClick={() => setTool('restore')}
              icon={<Paintbrush className="h-3.5 w-3.5" />}
              label="柔性還原 (R)"
            />
          </div>
          <label className="flex items-center gap-2 text-zinc-400">
            筆刷 <span className="w-8 font-mono text-zinc-200">{size}px</span>
            <input type="range" className="ui-range w-28" min={2} max={200} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </label>
          <label className="flex items-center gap-2 text-zinc-400">
            硬度 <span className="w-8 font-mono text-zinc-200">{Math.round(hardness * 100)}%</span>
            <input
              type="range"
              className="ui-range w-24"
              min={0}
              max={0.95}
              step={0.05}
              value={hardness}
              onChange={(e) => setHardness(Number(e.target.value))}
            />
          </label>
          <button className="ui-btn flex items-center gap-1" onClick={() => setZoom((z) => (z === 'fit' ? 2 : 'fit'))}>
            {zoom === 'fit' ? <ZoomIn className="h-3.5 w-3.5" /> : <ZoomOut className="h-3.5 w-3.5" />}
            {zoom === 'fit' ? '放大 2x' : '符合視窗'}
          </button>
          <button className="ui-btn flex items-center gap-1 disabled:opacity-40" disabled={!undoCount} onClick={undo}>
            <Undo2 className="h-3.5 w-3.5" /> 復原 ({undoCount})
          </button>
          <span className="ml-auto text-[11px] text-zinc-500">[ ] 調整筆刷 · Ctrl+Z 復原</span>
        </div>

        <div ref={stageRef} className="relative flex-1 overflow-auto bg-zinc-900">
          <div className="flex min-h-full min-w-full items-center justify-center p-4">
            <div className="relative bg-checker" style={dims ? { width: dims.w * scale, height: dims.h * scale } : undefined}>
              <canvas
                ref={viewRef}
                className="block h-full w-full"
                style={{ cursor: 'none', imageRendering: scale > 1.5 ? 'pixelated' : 'auto' }}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onPointerLeave={() => setCursor(null)}
              />
              {cursor && (
                <div
                  className={`pointer-events-none absolute rounded-full border ${
                    tool === 'erase' ? 'border-rose-300/90' : 'border-emerald-300/90'
                  }`}
                  style={{
                    left: cursor.x - (size * scale) / 2,
                    top: cursor.y - (size * scale) / 2,
                    width: size * scale,
                    height: size * scale,
                    boxShadow: '0 0 0 1px rgba(0,0,0,0.6)',
                  }}
                />
              )}
            </div>
          </div>
          {!dims && !error && (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-zinc-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 載入圖層中…
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/5 px-4 py-3">
          <div className="text-xs text-rose-300">{error}</div>
          <div className="flex gap-2">
            <button className="ui-btn" onClick={props.onClose}>
              取消
            </button>
            <button className="ui-btn-primary flex items-center gap-1.5" disabled={!dirty || saving} onClick={save}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              儲存並即時重載
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolBtn(props: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      onClick={props.onClick}
      className={`flex items-center gap-1.5 px-3 py-1.5 ${
        props.active ? 'bg-amber-400/15 text-amber-200' : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'
      }`}
    >
      {props.icon}
      {props.label}
    </button>
  );
}
