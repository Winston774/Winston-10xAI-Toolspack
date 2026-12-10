import { useState } from 'react';
import { Eye, EyeOff, KeyRound, X } from 'lucide-react';
import type { Nb3ApiConfig, Nb3TransportMode } from '../../../shared/contracts';
import { DEFAULT_NB3_API_CONFIG } from '../../../shared/defaults';

export const API_CONFIG_STORAGE_KEY = 'bananalive.nb3.apiConfig';

export function loadApiConfig(): Nb3ApiConfig {
  try {
    const raw = localStorage.getItem(API_CONFIG_STORAGE_KEY);
    if (raw) return { ...DEFAULT_NB3_API_CONFIG, ...(JSON.parse(raw) as Partial<Nb3ApiConfig>) };
  } catch {
    /* ignore corrupt storage */
  }
  return { ...DEFAULT_NB3_API_CONFIG };
}

export function saveApiConfig(config: Nb3ApiConfig): void {
  localStorage.setItem(API_CONFIG_STORAGE_KEY, JSON.stringify(config));
}

const TRANSPORTS: Array<{ id: Nb3TransportMode; label: string; hint: string }> = [
  { id: 'auto', label: 'auto', hint: '自動偵測，優先 Interactions' },
  { id: 'interactions', label: 'interactions', hint: '多輪對話式精修' },
  { id: 'generateContent', label: 'generateContent', hint: '相容舊版單次呼叫' },
];

export function ApiKeyModal(props: { config: Nb3ApiConfig; onSave: (config: Nb3ApiConfig) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<Nb3ApiConfig>(props.config);
  const [reveal, setReveal] = useState(false);
  const set = <K extends keyof Nb3ApiConfig>(k: K, v: Nb3ApiConfig[K]) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onMouseDown={props.onClose} data-hotkey-block>
      <div
        className="w-full max-w-lg rounded-xl border border-white/10 bg-zinc-950 shadow-2xl shadow-black/60"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/5 px-5 py-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Nano Banana 3 API 設定</h2>
          </div>
          <button className="rounded p-1 text-zinc-500 hover:bg-white/5 hover:text-zinc-200" onClick={props.onClose} aria-label="關閉">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-sm">
          <div className="rounded-lg border border-emerald-400/20 bg-emerald-400/5 p-3 text-xs leading-relaxed text-emerald-200/90">
            未填 API Key 時，可用 <b>Demo Lumina</b> 體驗綁定調教與輸出舞台。新角色的 AI 生圖、感知圖、拆層與重抽需要 Gemini API Key。
          </div>

          <Field label="Gemini API Key">
            <div className="flex gap-2">
              <input
                type={reveal ? 'text' : 'password'}
                value={draft.apiKey}
                onChange={(e) => set('apiKey', e.target.value.trim())}
                placeholder="AIza…（只會儲存在這台電腦的 localStorage）"
                className="ui-input flex-1 font-mono"
                autoComplete="off"
              />
              <button className="ui-btn" onClick={() => setReveal((r) => !r)} aria-label="顯示金鑰">
                {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </Field>

          <Field label="Base URL">
            <input value={draft.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} className="ui-input w-full font-mono" />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Model">
              <input value={draft.model} onChange={(e) => set('model', e.target.value)} className="ui-input w-full font-mono" />
            </Field>
            <Field label="API Revision">
              <input value={draft.apiRevision} onChange={(e) => set('apiRevision', e.target.value)} className="ui-input w-full font-mono" />
            </Field>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {[
              'gemini-nano-banana-3',
              'gemini-3.1-flash-image-preview',
              'gemini-3-pro-image-preview',
              'gemini-2.5-flash-image',
            ].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => set('model', m)}
                className={`rounded-md border px-2 py-1 font-mono text-[11px] transition ${
                  draft.model === m
                    ? 'border-amber-400/60 bg-amber-400/15 text-amber-200'
                    : 'border-white/10 text-zinc-400 hover:border-white/25 hover:text-zinc-200'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <Field label="Transport">
            <div className="grid grid-cols-3 gap-2">
              {TRANSPORTS.map((t) => (
                <button
                  key={t.id}
                  onClick={() => set('transport', t.id)}
                  className={`rounded-lg border px-2 py-2 text-left transition ${
                    draft.transport === t.id
                      ? 'border-amber-400/60 bg-amber-400/10 text-amber-200'
                      : 'border-white/10 text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                  }`}
                >
                  <div className="font-mono text-xs">{t.label}</div>
                  <div className="mt-0.5 text-[10px] text-zinc-500">{t.hint}</div>
                </button>
              ))}
            </div>
          </Field>
        </div>

        <div className="flex items-center justify-between border-t border-white/5 px-5 py-3">
          <button className="text-xs text-zinc-500 hover:text-zinc-300" onClick={() => setDraft({ ...DEFAULT_NB3_API_CONFIG, apiKey: draft.apiKey })}>
            還原預設值
          </button>
          <div className="flex gap-2">
            <button className="ui-btn" onClick={props.onClose}>
              取消
            </button>
            <button
              className="rounded-lg bg-amber-400 px-4 py-1.5 text-sm font-semibold text-zinc-950 hover:bg-amber-300"
              onClick={() => {
                saveApiConfig(draft);
                props.onSave(draft);
                props.onClose();
              }}
            >
              儲存設定
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Field(props: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-500">{props.label}</div>
      {props.children}
    </label>
  );
}
