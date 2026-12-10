import { useState } from 'react';
import { Coffee, Crosshair, Maximize2, Mic, MicOff, Send, X } from 'lucide-react';
import type { AnimeShaderConfig, MeetingOverlayConfig, RigManifest } from '../../../shared/contracts';
import { MEETING_REACTION_PRESETS } from '../../../shared/defaults';
import { StageCanvasView, useLiveSample, type StageHub } from '../StageCanvasView';
import type { MeetingControls } from '../StudioApp';

// ============================================================================
// Reusable meeting widgets (also used by BroadcastTab)
// ============================================================================

export function MicMeter(props: { hub: StageHub; muted: boolean; active: boolean; compact?: boolean }) {
  const frame = useLiveSample(props.hub, 20);
  const level = props.muted || !props.active ? 0 : Math.min(1, frame.micLevel * 1.15);
  const bars = props.compact ? 14 : 22;
  return (
    <div className="flex h-4 items-end gap-[2px]" aria-label="麥克風音量">
      {Array.from({ length: bars }, (_, i) => {
        const t = (i + 1) / bars;
        const on = level >= t - 0.5 / bars;
        const color = t > 0.85 ? 'bg-rose-400' : t > 0.6 ? 'bg-amber-300' : 'bg-emerald-400';
        return (
          <span
            key={i}
            className={`w-[3px] rounded-sm transition-[height] duration-75 ${on ? color : 'bg-white/10'}`}
            style={{ height: `${30 + t * 70}%` }}
          />
        );
      })}
      {props.muted && <span className="ml-1.5 text-[10px] font-medium text-rose-300">MUTED</span>}
    </div>
  );
}

export function ReactionGrid(props: { overlay: MeetingOverlayConfig; meeting: MeetingControls; compact?: boolean }) {
  const { overlay, meeting } = props;
  return (
    <div className={`grid grid-cols-3 ${props.compact ? 'gap-1' : 'gap-1.5'}`}>
      {MEETING_REACTION_PRESETS.map((p) => {
        const active = overlay.activeReactionId === p.id;
        return (
          <button
            key={p.id}
            onClick={() => meeting.triggerReaction(p.id)}
            title={`${p.label}（快捷鍵 ${p.hotkey}）${p.durationSec === 0 ? ' · 切換式' : ` · ${p.durationSec}s`}`}
            className={`group relative flex items-center gap-1.5 rounded-lg border text-left transition ${
              props.compact ? 'px-1.5 py-1.5' : 'px-2 py-2'
            } ${
              active
                ? 'border-amber-400/70 bg-amber-400/15 text-amber-100 shadow-[0_0_0_1px_rgba(251,191,36,0.25)]'
                : 'border-white/[0.07] bg-white/[0.02] text-zinc-300 hover:border-white/20 hover:bg-white/[0.05]'
            }`}
          >
            <span className={props.compact ? 'text-base leading-none' : 'text-lg leading-none'}>{p.emoji}</span>
            {!props.compact && <span className="truncate text-xs">{p.label}</span>}
            <kbd className="absolute right-1 top-1 font-mono text-[9px] text-zinc-500 group-hover:text-zinc-300">{p.hotkey}</kbd>
          </button>
        );
      })}
    </div>
  );
}

const BUBBLE_SUGGESTIONS = ['網路稍卡一下！', '這個提案 +1', '等等分享畫面', '我先靜音喔', '馬上回來 🙏'];

export function SpeechBubbleInput(props: { meeting: MeetingControls; overlay: MeetingOverlayConfig; showSuggestions?: boolean }) {
  const [text, setText] = useState('');
  const send = (value: string) => {
    const v = value.trim();
    if (!v) return;
    props.meeting.sendBubble(v);
    setText('');
  };
  const live = props.overlay.customMessageBubble && (props.overlay.messageBubbleExpiresAt ?? 0) > Date.now();
  return (
    <div>
      <div className="flex gap-1.5">
        <input
          value={text}
          maxLength={40}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') send(text);
            if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
          }}
          placeholder="輸入短訊，Enter 彈出對話泡泡（6 秒）"
          className="ui-input min-w-0 flex-1"
        />
        <button className="ui-btn-primary px-2.5" onClick={() => send(text)} aria-label="送出泡泡">
          <Send className="h-3.5 w-3.5" />
        </button>
      </div>
      {props.showSuggestions && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {BUBBLE_SUGGESTIONS.map((s) => (
            <button key={s} className="ui-chip" onClick={() => send(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      {live && (
        <div className="mt-1.5 truncate text-[11px] text-emerald-300/90">
          💬 顯示中：「{props.overlay.customMessageBubble}」
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Mini-Deck
// ============================================================================

export function MeetingMiniDeck(props: {
  hub: StageHub;
  rig: RigManifest | null;
  rigVersion: number;
  shader: AnimeShaderConfig;
  meeting: MeetingControls;
  onExit: () => void;
}) {
  const { meeting } = props;
  const { overlay, devices, bridgeStats } = meeting;
  const obsLive = bridgeStats.connected && bridgeStats.outputClients > 0;

  return (
    <div className="flex h-full flex-col bg-zinc-950 text-zinc-100">
      <div className="flex items-center justify-between border-b border-white/5 px-3 py-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="h-2 w-2 rounded-full bg-amber-400" />
          <span className="font-semibold">Mini-Deck</span>
          <span className={`flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] ${obsLive ? 'bg-emerald-400/15 text-emerald-300' : 'bg-white/5 text-zinc-500'}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${obsLive ? 'animate-pulse bg-emerald-400' : 'bg-zinc-600'}`} />
            {obsLive ? `LIVE ×${bridgeStats.outputClients}` : 'OBS 未連'}
          </span>
        </div>
        <button className="ui-btn flex items-center gap-1 px-2 py-1 text-[11px]" onClick={props.onExit} title="回到完整工作室">
          <Maximize2 className="h-3 w-3" /> 完整模式
        </button>
      </div>

      <div className="mx-auto w-full max-w-md flex-1 space-y-3 overflow-y-auto p-3">
        <StageCanvasView
          hub={props.hub}
          rig={props.rig}
          rigVersion={props.rigVersion}
          shader={props.shader}
          overlay={overlay}
          framing={overlay.framing}
          variant="mini"
          showBackdrop
          showFx
          className="aspect-video w-full rounded-lg border border-white/10"
        />

        <div className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-2">
          <MicMeter hub={props.hub} muted={overlay.isMicMuted} active={devices.micOn} compact />
          <span className="font-mono text-[10px] text-zinc-500">{devices.micOn ? 'MIC ON' : 'MIC OFF'}</span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <DeckButton
            active={false}
            onClick={meeting.calibrate}
            icon={<Crosshair className="h-4 w-4" />}
            label="歸零校正"
            hint="C"
            disabled={!devices.cameraOn}
          />
          <DeckButton
            active={overlay.isMicMuted}
            danger
            onClick={meeting.toggleMute}
            icon={overlay.isMicMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            label={overlay.isMicMuted ? '已靜音' : '靜音'}
          />
          <DeckButton active={overlay.brb.active} onClick={meeting.toggleBrb} icon={<Coffee className="h-4 w-4" />} label="暫離 BRB" hint="B" />
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="ui-label">快捷表情 1–9</span>
            {overlay.activeReactionId && (
              <button className="flex items-center gap-0.5 text-[10px] text-zinc-500 hover:text-zinc-200" onClick={meeting.clearReaction}>
                <X className="h-3 w-3" /> 清除 (0)
              </button>
            )}
          </div>
          <ReactionGrid overlay={overlay} meeting={meeting} compact />
        </div>

        <div>
          <div className="ui-label mb-1.5">對話泡泡</div>
          <SpeechBubbleInput meeting={meeting} overlay={overlay} />
        </div>

        <p className="text-center text-[10px] leading-relaxed text-zinc-600">
          小提示：把這個視窗縮窄放在 Google Meet 旁邊，鍵盤 1–9 / 0 / B / C 依然有效。
        </p>
      </div>
    </div>
  );
}

function DeckButton(props: {
  active: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  hint?: string;
}) {
  const activeCls = props.danger ? 'border-rose-400/60 bg-rose-400/15 text-rose-200' : 'border-amber-400/60 bg-amber-400/15 text-amber-100';
  return (
    <button
      disabled={props.disabled}
      onClick={props.onClick}
      className={`relative flex flex-col items-center gap-1 rounded-lg border px-2 py-2 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-40 ${
        props.active ? activeCls : 'border-white/[0.07] bg-white/[0.02] text-zinc-300 hover:border-white/20'
      }`}
    >
      {props.icon}
      {props.label}
      {props.hint && <kbd className="absolute right-1 top-1 font-mono text-[9px] text-zinc-600">{props.hint}</kbd>}
    </button>
  );
}
