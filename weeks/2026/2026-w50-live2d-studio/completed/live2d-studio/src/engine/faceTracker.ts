import { FaceLandmarker, FilesetResolver, type NormalizedLandmark, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import type { ParamId, ParamValues, TrackingConfig, TrackingTelemetry } from '../../shared/contracts';
import { clamp, clamp01, OneEuroFilter } from './bezierWarp';

const origin = { yaw: 0, pitch: 0, roll: 0, jaw: 0 };
const deg = 180 / Math.PI;

export class LocalFaceTracker {
  private model: FaceLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private generation = 0;
  private videoTime = -1;
  private sampleTime = 0;
  private fps = 0;
  private error?: string;
  private landmarks: NormalizedLandmark[] = [];
  private raw = { ...origin };
  private neutral = { ...origin };
  private filters = new Map<ParamId, OneEuroFilter>();
  private params: Partial<ParamValues> | null = null;

  async start(videoEl: HTMLVideoElement): Promise<void> {
    this.stop();
    const generation = this.generation;
    this.video = videoEl;
    try {
      if (!videoEl.srcObject && !videoEl.currentSrc && !videoEl.src) {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
        if (generation !== this.generation) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        this.stream = stream;
        videoEl.srcObject = stream;
      }
      videoEl.playsInline = true;
      await videoEl.play();
      if (generation !== this.generation) return;
      const files = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      const create = (delegate: 'GPU' | 'CPU') => FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/mediapipe/face_landmarker.task', delegate },
        runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
      });
      let model: FaceLandmarker;
      try { model = await create('GPU'); }
      catch {
        if (generation !== this.generation) return;
        model = await create('CPU');
      }
      if (generation === this.generation) this.model = model;
      else model.close();
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop();
      this.error = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  stop(): void {
    this.generation++;
    this.model?.close();
    if (this.video && this.stream && this.video.srcObject === this.stream) this.video.srcObject = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.model = null;
    this.video = null;
    this.stream = null;
    this.landmarks = [];
    this.params = null;
    this.raw = { ...origin };
    this.neutral = { ...origin };
    this.filters.clear();
    this.videoTime = -1;
    this.sampleTime = this.fps = 0;
    this.error = undefined;
  }

  isRunning(): boolean { return this.model !== null; }

  calibrateNeutral(): void {
    if (this.landmarks.length) {
      this.neutral = { ...this.raw };
      this.filters.clear();
    }
  }

  private mapFace(result: FaceLandmarkerResult, config: TrackingConfig, dt: number): Partial<ParamValues> {
    const scores = new Map(result.faceBlendshapes[0]?.categories.map(c => [c.categoryName, c.score] as const));
    const s = (name: string) => scores.get(name) ?? 0;
    const m = result.facialTransformationMatrixes[0]?.data;
    // Column-major rotation basis. Ratios cancel any uniform scale.
    this.raw = {
      yaw: m ? Math.atan2(-m[2], Math.hypot(m[0], m[1])) * deg : 0,
      pitch: m ? Math.atan2(m[6], m[10]) * deg : 0,
      roll: m ? Math.atan2(m[1], m[0]) * deg : 0,
      jaw: s('jawOpen'),
    };
    const sign = config.mirror ? -1 : 1;
    const head = (axis: 'yaw' | 'pitch' | 'roll') => {
      const angle = ((this.raw[axis] - this.neutral[axis] + 540) % 360) - 180;
      return clamp(angle * config.headSensitivity * (axis === 'pitch' ? 1 : sign), -30, 30);
    };
    const x = head('yaw'), y = head('pitch'), z = head('roll');
    const gaze = config.eyeSensitivity * (1 - 0.78 * clamp01(config.eyeContactAssist));
    const brow = (side: string) => s('browOuterUp' + side) - s('browDown' + side);
    const eye = (side: string) => clamp(1 + config.eyeSensitivity *
      (0.22 * s('eyeWide' + side) - s('eyeBlink' + side)), 0, 1.2);
    const smile = (side: string) => s('mouthSmile' + side) - s('mouthFrown' + side);
    const values: Partial<ParamValues> = {
      ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z,
      ParamBodyAngleX: x * 0.35, ParamBodyAngleY: y * 0.28, ParamBodyAngleZ: z * 0.31,
      ParamEyeLOpen: eye('Left'), ParamEyeROpen: eye('Right'),
      ParamEyeLSmile: s('cheekSquintLeft'), ParamEyeRSmile: s('cheekSquintRight'),
      ParamEyeBallX: clamp(sign * gaze * (s('eyeLookInLeft') + s('eyeLookOutRight')
        - s('eyeLookOutLeft') - s('eyeLookInRight')) / 2, -1, 1),
      ParamEyeBallY: clamp(gaze * (s('eyeLookUpLeft') + s('eyeLookUpRight')
        - s('eyeLookDownLeft') - s('eyeLookDownRight')) / 2, -1, 1),
      ParamBrowLY: clamp(brow('Left') + 0.5 * s('browInnerUp'), -1, 1),
      ParamBrowRY: clamp(brow('Right') + 0.5 * s('browInnerUp'), -1, 1),
      ParamBrowLAngle: s('browOuterUpLeft') - s('browInnerUp'),
      ParamBrowRAngle: s('browOuterUpRight') - s('browInnerUp'),
      ParamBrowLForm: s('browInnerUp') - s('browDownLeft'),
      ParamBrowRForm: s('browInnerUp') - s('browDownRight'),
      ParamMouthOpenY: clamp((this.raw.jaw - this.neutral.jaw) * config.mouthSensitivity, 0, 1.2),
      ParamMouthForm: clamp((smile('Left') + smile('Right')) * config.mouthSensitivity / 2, -1, 1),
      ParamMouthFunnel: clamp01(s('mouthFunnel') * config.mouthSensitivity),
      ParamMouthPucker: clamp01(s('mouthPucker') * config.mouthSensitivity),
      ParamMouthX: sign * (s('mouthRight') - s('mouthLeft')), ParamCheekPuff: s('cheekPuff'),
    };
    const smoothing = clamp01(config.smoothing);
    for (const id of Object.keys(values) as ParamId[]) {
      let filter = this.filters.get(id);
      if (!filter) this.filters.set(id, filter = new OneEuroFilter());
      filter.minCutoff = 5 - 4.4 * smoothing;
      filter.beta = 0.09 - 0.075 * smoothing;
      values[id] = filter.filter(values[id]!, dt);
    }
    return values;
  }

  step(config: TrackingConfig): { params: Partial<ParamValues> | null; telemetry: TrackingTelemetry } {
    const video = this.video, now = performance.now();
    if (this.model && video && video.readyState >= 2 && video.currentTime !== this.videoTime) {
      this.videoTime = video.currentTime;
      const dt = this.sampleTime ? (now - this.sampleTime) / 1000 : 1 / 30;
      this.sampleTime = now;
      this.fps = this.fps ? 0.85 * this.fps + 0.15 / Math.max(0.001, dt) : 1 / dt;
      try {
        const result = this.model.detectForVideo(video, now);
        this.landmarks = result.faceLandmarks[0] ?? [];
        this.params = this.landmarks.length ? this.mapFace(result, config, dt) : null;
        this.error = undefined;
      } catch (error) {
        this.landmarks = [];
        this.error = error instanceof Error ? error.message : String(error);
      }
    }
    if (!this.landmarks.length || now - this.sampleTime > 500) {
      this.landmarks = [];
      this.params = null;
      this.filters.clear();
    }
    return { params: this.params, telemetry: {
      active: this.isRunning(), mode: config.mode, fps: now - this.sampleTime > 500 ? 0 : Math.round(this.fps),
      faceDetected: !!this.params, micLevel: 0, isSpeaking: false,
      headYaw: this.params?.ParamAngleX ?? 0, headPitch: this.params?.ParamAngleY ?? 0,
      headRoll: this.params?.ParamAngleZ ?? 0, error: this.error,
    } };
  }

  drawPrivacyLandmarks(ctx: CanvasRenderingContext2D, width: number, height: number, mirror: boolean): void {
    ctx.save();
    ctx.fillStyle = '#06151b';
    ctx.fillRect(0, 0, width, height);
    if (mirror) { ctx.translate(width, 0); ctx.scale(-1, 1); }
    const lines = (edges: { start: number; end: number }[], color: string, weight: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = weight;
      ctx.beginPath();
      for (const { start, end } of edges) {
        const a = this.landmarks[start], b = this.landmarks[end];
        if (!a || !b) continue;
        ctx.moveTo(a.x * width, a.y * height);
        ctx.lineTo(b.x * width, b.y * height);
      }
      ctx.stroke();
    };
    if (this.landmarks.length) {
      lines(FaceLandmarker.FACE_LANDMARKS_TESSELATION, '#21616e', 0.65);
      lines(FaceLandmarker.FACE_LANDMARKS_CONTOURS, '#efb251', 1.35);
    }
    ctx.restore();
  }
}
