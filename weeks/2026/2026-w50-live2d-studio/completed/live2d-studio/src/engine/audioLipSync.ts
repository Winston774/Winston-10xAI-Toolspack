import { clamp, clamp01, lerp } from './bezierWarp';

interface LipSample {
  micLevel: number;
  isSpeaking: boolean;
  openY: number;
  funnel: number;
  form: number;
}

const silence: LipSample = { micLevel: 0, isSpeaking: false, openY: 0, funnel: 0, form: 0 };

export class AudioLipSyncEngine {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private waveform = new Float32Array(1024);
  private spectrum = new Float32Array(512);
  private sample = { ...silence };
  private lastTime = 0;
  private generation = 0;
  private muted = false;

  async start(): Promise<void> {
    this.stop();
    const generation = this.generation;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (generation !== this.generation) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.stream = stream;
      this.setMuted(this.muted);
      const context = this.context = new AudioContext();
      const analyser = this.analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.42;
      this.source = context.createMediaStreamSource(stream);
      this.source.connect(analyser);
      if (context.state === 'suspended') await context.resume();
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop();
      throw error;
    }
  }

  stop(): void {
    this.generation++;
    this.source?.disconnect();
    this.analyser?.disconnect();
    this.stream?.getTracks().forEach(track => track.stop());
    if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {});
    this.context = null;
    this.analyser = null;
    this.source = null;
    this.stream = null;
    this.sample = { ...silence };
    this.lastTime = 0;
  }

  isRunning(): boolean { return !!this.stream?.active && this.context?.state === 'running'; }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    if (muted) this.sample = { ...silence };
  }

  step(gain: number): LipSample {
    const analyser = this.analyser;
    if (!this.isRunning() || !this.context || !analyser || this.muted) return { ...silence };
    const now = performance.now();
    const dt = this.lastTime ? clamp((now - this.lastTime) / 1000, 0, 0.15) : 1 / 60;
    this.lastTime = now;
    analyser.getFloatTimeDomainData(this.waveform);
    let sum = 0;
    for (const amplitude of this.waveform) sum += amplitude * amplitude;
    const rms = clamp01(Math.sqrt(sum / this.waveform.length) * gain * 5);
    const previous = this.sample;
    const micLevel = lerp(previous.micLevel, rms, 1 - Math.exp(-dt * (rms > previous.micLevel ? 35 : 12)));
    const isSpeaking = micLevel > (previous.isSpeaking ? 0.045 : 0.085);

    analyser.getFloatFrequencyData(this.spectrum);
    const binHz = this.context.sampleRate / analyser.fftSize;
    const energy = (from: number, to: number) => {
      let power = 0;
      const limit = Math.min(this.spectrum.length, Math.ceil(to / binHz));
      for (let i = Math.ceil(from / binHz); i < limit; i++) power += 10 ** (this.spectrum[i] / 10);
      return Math.sqrt(power);
    };
    const low = energy(180, 650), mid = energy(650, 1600), high = energy(1600, 3600);
    const total = low + mid + high + 1e-8;
    const round = clamp01((low - high) * 1.5 / total);
    const wide = clamp((high * 2 - low * 0.7) / total, -1, 1);
    const open = clamp01((micLevel - 0.035) * (1.7 + 2.8 * mid / total));
    const mix = 1 - Math.exp(-dt * 24);
    this.sample = { micLevel, isSpeaking,
      openY: lerp(previous.openY, isSpeaking ? open : 0, mix),
      funnel: lerp(previous.funnel, isSpeaking ? round * Math.sqrt(open) : 0, mix),
      form: lerp(previous.form, isSpeaking ? wide : 0, mix),
    };
    return { ...this.sample };
  }
}
