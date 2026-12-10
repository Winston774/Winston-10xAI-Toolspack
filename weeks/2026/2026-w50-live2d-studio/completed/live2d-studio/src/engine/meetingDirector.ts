import type { MeetingOverlayConfig, ParamId, ParamValues, TrackingConfig, TrackingMode } from '../../shared/contracts';
import { MEETING_REACTION_PRESETS, PARAM_SPECS } from '../../shared/defaults';
import { clamp, clamp01, lerp, smoothstep } from './bezierWarp';

interface DirectorInput {
  dt: number;
  timeSec: number;
  mode: TrackingMode;
  trackingConfig: TrackingConfig;
  overlay: MeetingOverlayConfig;
  manualParams: ParamValues;
  faceParams: Partial<ParamValues> | null;
  audio: { micLevel: number; isSpeaking: boolean; openY: number; funnel: number; form: number };
}

const tau = 2 * Math.PI;

export class MeetingDirector {
  private target = { x: 0, y: 0 };
  private gaze = { x: 0, y: 0 };
  private speech = 0;
  private rest = 0;
  private reactions = new Map<string, { trigger: number; weight: number }>();

  setPointerTarget(nx: number, ny: number): void {
    this.target = { x: clamp(nx, -1, 1), y: clamp(ny, -1, 1) };
  }

  step({ dt, timeSec: t, mode, trackingConfig, overlay, manualParams, faceParams, audio }: DirectorInput): ParamValues {
    const p = { ...manualParams };
    const step = clamp(dt, 0, 0.25);
    const follow = 1 - Math.exp(-step * 9);
    this.gaze.x = lerp(this.gaze.x, this.target.x, follow);
    this.gaze.y = lerp(this.gaze.y, this.target.y, follow);
    this.speech = lerp(this.speech, audio.isSpeaking && !overlay.isMicMuted ? audio.micLevel : 0, follow);
    if (mode === 'webcam') Object.assign(p, faceParams);
    if (mode === 'cursor') {
      p.ParamAngleX += 22 * this.gaze.x;
      p.ParamAngleY += 16 * this.gaze.y;
      p.ParamBodyAngleX += 6 * this.gaze.x;
      p.ParamEyeBallX += 0.7 * this.gaze.x;
      p.ParamEyeBallY += 0.6 * this.gaze.y;
    }
    if (mode === 'demo' || mode === 'voice-only') {
      const amp = mode === 'demo' ? 1 : 0.45;
      p.ParamBreath = 0.5 + 0.5 * Math.sin(t * 1.55);
      p.ParamAngleX += amp * (6 * Math.sin(t * 0.53) + 2 * Math.sin(t * 1.13));
      p.ParamAngleY += amp * 2.8 * Math.sin(t * 0.78);
      p.ParamAngleZ += amp * 3 * Math.sin(t * 0.47);
      p.ParamBodyAngleY += p.ParamBreath * 1.3;
      p.ParamBodyAngleX += amp * 1.8 * Math.sin(t * 0.53 - 0.3);
      // Short gaze shifts with small holds, on independent horizontal and vertical cycles.
      p.ParamEyeBallX += 0.15 * Math.tanh(5 * Math.sin(t * 1.79 + Math.sin(t * 0.61)));
      p.ParamEyeBallY += 0.09 * Math.tanh(4 * Math.sin(t * 1.31));
      if (mode === 'voice-only' && trackingConfig.autoNodOnSpeech) {
        p.ParamAngleY -= 7 * this.speech * (0.6 + 0.4 * Math.sin(t * 8.7));
        p.ParamAngleZ += 2.5 * this.speech * Math.sin(t * 4.6);
      }
    }

    const now = Date.now();
    for (const preset of MEETING_REACTION_PRESETS) {
      let state = this.reactions.get(preset.id);
      const active = overlay.activeReactionId === preset.id;
      if (active && (!state || state.trigger !== overlay.reactionTriggeredAt)) {
        state = { trigger: overlay.reactionTriggeredAt, weight: state?.weight ?? 0 };
        this.reactions.set(preset.id, state);
      }
      if (!state) continue;
      const age = Math.max(0, (now - state.trigger) / 1000);
      const envelope = active ? smoothstep(0, 0.16, age) *
        (preset.durationSec ? 1 - smoothstep(preset.durationSec - 0.32, preset.durationSec, age) : 1) : 0;
      state.weight = lerp(state.weight, envelope, 1 - Math.exp(-step * 20));
      const w = state.weight;
      if (!active && w < 0.001) { this.reactions.delete(preset.id); continue; }
      for (const id of Object.keys(preset.paramOverrides) as ParamId[]) {
        p[id] = lerp(p[id], preset.paramOverrides[id]!, w);
      }
      const phase = tau * age / (preset.durationSec || 5);
      switch (preset.autoMotion) {
        case 'nod': p.ParamAngleY -= 10 * w * Math.sin(phase) ** 2; break;
        case 'shake': p.ParamAngleX += 12 * w * Math.sin(2 * phase); break;
        case 'bounce': {
          const hop = Math.sin(phase * 1.5) ** 2;
          p.ParamBodyAngleY += 7 * w * hop;
          p.ParamBreath = lerp(p.ParamBreath, hop, w);
          break;
        }
        case 'wave': p.ParamAngleZ += 9 * w * Math.sin(phase * 2); break;
        case 'sleep': p.ParamAngleY -= w * (2 + 2 * Math.sin(age * 0.85)); break;
      }
    }

    if (trackingConfig.micLipSyncEnabled && !overlay.isMicMuted) {
      p.ParamMouthOpenY = Math.max(p.ParamMouthOpenY, audio.openY);
      p.ParamMouthFunnel = Math.max(p.ParamMouthFunnel, audio.funnel);
      p.ParamMouthForm = lerp(p.ParamMouthForm, audio.form, clamp01(audio.openY * 1.8));
    }
    this.rest = lerp(this.rest, overlay.brb.active ? 1 : 0, 1 - Math.exp(-step * 4));
    p.ParamEyeLOpen = lerp(p.ParamEyeLOpen, 0.08, this.rest);
    p.ParamEyeROpen = lerp(p.ParamEyeROpen, 0.08, this.rest);
    p.ParamAngleY = lerp(p.ParamAngleY, -10 + Math.sin(t) * 1.4, this.rest);
    p.ParamAngleZ = lerp(p.ParamAngleZ, 6, this.rest);
    p.ParamMouthOpenY *= 1 - this.rest;
    for (const { id, min, max } of PARAM_SPECS) p[id] = clamp(p[id], min, max);
    return p;
  }
}
