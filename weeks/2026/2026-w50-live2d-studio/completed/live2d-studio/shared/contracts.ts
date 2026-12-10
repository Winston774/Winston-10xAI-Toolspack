/**
 * Canonical Shared Contracts for BananaLive Studio (Nano Banana 3 Live2D + OBS/Google Meet).
 * This file is the Single Source of Truth shared across Frontend, Engine, Backend NB3 Pipeline,
 * and the 60Hz Local WebSocket OBS Bridge.
 */

// ============================================================================
// 1. Nano Banana 3 API & Forge Pipeline Contracts
// ============================================================================

export type Nb3TransportMode = 'auto' | 'interactions' | 'generateContent';
export type ForgeQualityTier = 'standard' | 'pro';
export type Stage0MapKey = 'depth' | 'normals' | 'clay' | 'part_seg' | 'metalness';

export interface Nb3ApiConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  apiRevision: string;
  transport: Nb3TransportMode;
}

export interface CharacterGenerationRequest {
  projectId?: string;
  name: string;
  prompt: string;
  stylePreset: 'cel-anime' | 'painterly-anime' | 'chibi-vtuber' | 'cyber-stylized' | 'custom';
  referenceImageDataUrl?: string;
  refinementInstruction?: string;
  aspectRatio?: '1:1' | '3:4';
  apiConfig?: Partial<Nb3ApiConfig>;
}

export interface SemanticColorSpec {
  id:
    | 'bg'
    | 'back_hair'
    | 'front_hair'
    | 'headwear'
    | 'accessories'
    | 'face'
    | 'neck_chest'
    | 'sleeves_outer'
    | 'arms_hands'
    | 'topwear'
    | 'waist_belt'
    | 'lower_garment';
  hex: string;
  rgb: [number, number, number];
}

export interface OcclusionAnalysis {
  topwearPx: number;
  occlPx: number;
  occlRatio: number;
  majorComponents: number;
  occluders: string[];
  triggered2Hop: boolean;
}

export interface Nb3LayerSpec {
  name: string;
  role: RigPartRole;
  semanticKey: string;
  allowAnchor: boolean;
  splitLeftRight?: boolean;
  splitComponents?: boolean;
}

export interface Nb3SplitTask {
  id: string;
  label: string;
  semanticKey: string;
  stratum: 0 | 1 | 2;
  imageSize: '1K' | '2K';
  cropBox: [number, number, number, number] | null; // [x0, y0, x1, y1] in 2048x2048 space
  singleOutput: boolean;
  guideOnly: boolean;
  inputMode: 'standard' | 'orig_only';
  dependsOn?: string;
  layerSpecs: Nb3LayerSpec[];
  prompt: string;
  status: 'pending' | 'running' | 'done' | 'error';
  outputFiles: string[];
  error?: string;
  durationMs?: number;
}

export interface ForgePlan {
  projectId: string;
  tier: ForgeQualityTier;
  canvasSize: number;
  semanticPixelCounts: Record<string, number>;
  occlusion: OcclusionAnalysis;
  tasks: Nb3SplitTask[];
  createdAt: string;
}

export interface ForgeQaReport {
  layerCount: number;
  silhouetteIoU: number;
  rawMae: number;
  finalMae: number;
  passed: boolean;
  warnings: string[];
  overviewHeatmapUrl?: string;
  restCompositeUrl?: string;
  psdExportUrl?: string;
  zOrderLog: string[];
}

export interface ForgeProjectSummary {
  id: string;
  name: string;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
  masterImageUrl?: string;
  thumbnailUrl?: string;
  stage0Maps: Partial<Record<Stage0MapKey, string>>;
  plan?: ForgePlan;
  qa?: ForgeQaReport;
  hasRig: boolean;
  rigUrl?: string;
  psdUrl?: string;
}

// ============================================================================
// 2. Rig Manifest & Part Contracts (Character-Agnostic)
// ============================================================================

export type RigPartGroup = 'hair' | 'head' | 'face' | 'accessory' | 'body';

export type RigPartRole =
  | 'back_hair'
  | 'back_hair_left'
  | 'back_hair_right'
  | 'back_hair_accent'
  | 'body_inner'
  | 'neck_chest'
  | 'neck_shadow'
  | 'lower_garment'
  | 'waist_belt'
  | 'topwear_base'
  | 'topwear_detail'
  | 'sleeve_L'
  | 'sleeve_R'
  | 'arm_L'
  | 'arm_R'
  | 'forearm_L'
  | 'forearm_R'
  | 'hand'
  | 'ear_L'
  | 'ear_R'
  | 'face_base'
  | 'nose'
  | 'eye_L_sclera'
  | 'eye_R_sclera'
  | 'eye_L_iris'
  | 'eye_R_iris'
  | 'eye_L_pupil'
  | 'eye_R_pupil'
  | 'eye_L_highlight'
  | 'eye_R_highlight'
  | 'eye_L_lashes_lower'
  | 'eye_R_lashes_lower'
  | 'eye_L_lashes_upper'
  | 'eye_R_lashes_upper'
  | 'eye_L_closed'
  | 'eye_R_closed'
  | 'mouth_cavity'
  | 'mouth_teeth'
  | 'mouth_tongue'
  | 'mouth_open'
  | 'mouth_closed'
  | 'brow_L'
  | 'brow_R'
  | 'hair_crown'
  | 'hair_side_L'
  | 'hair_side_R'
  | 'hair_bangs_sides'
  | 'hair_bangs_center'
  | 'ahoge'
  | 'headwear'
  | 'accessory';

export type PhysicsChainId =
  | 'none'
  | 'hairFront'
  | 'hairSide'
  | 'hairBack'
  | 'ahoge'
  | 'headwear'
  | 'eyeJelly'
  | 'lashWiggle'
  | 'cloth'
  | 'accessory';

export interface PartBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RigPartMeta {
  id: string;
  name: string;
  role: RigPartRole;
  group: RigPartGroup;
  src: string; // URL path e.g. /projects/<id>/rig/parts/<id>.png
  zIndex: number;
  bounds: PartBounds; // In canonical canvas pixel space
  pivot: [number, number]; // Normalized [0..1] in canonical canvas space
  meshCols: number;
  meshRows: number;
  visible: boolean;
  opacity: number;
  clipBy?: string; // ID of stencil mask part (e.g., eye_L_sclera, mouth_cavity, body_inner)
  physicsChain: PhysicsChainId;
  physicsWeight: number;
  parallaxScale?: number; // Custom 2.5D X parallax override
}

export interface RigLandmarks {
  headPivot: [number, number]; // Normalized [0..1]
  neckPivot: [number, number];
  bodyPivot: [number, number];
  eyeCenterL: [number, number];
  eyeCenterR: [number, number];
  mouthCenter: [number, number];
  shoulderL: [number, number];
  shoulderR: [number, number];
}

export interface RigManifest {
  version: 1;
  projectId: string;
  name: string;
  canvasWidth: number;
  canvasHeight: number;
  landmarks: RigLandmarks;
  parts: RigPartMeta[];
  openMouthGuideUrl?: string;
}

// ============================================================================
// 3. Live2D Standard Parameters, Physics & Anime Shader Config
// ============================================================================

export type ParamId =
  // Head & Body
  | 'ParamAngleX'
  | 'ParamAngleY'
  | 'ParamAngleZ'
  | 'ParamBodyAngleX'
  | 'ParamBodyAngleY'
  | 'ParamBodyAngleZ'
  | 'ParamBreath'
  // Eyes
  | 'ParamEyeLOpen'
  | 'ParamEyeROpen'
  | 'ParamEyeLSmile'
  | 'ParamEyeRSmile'
  | 'ParamEyeBallX'
  | 'ParamEyeBallY'
  | 'ParamEyeStarry'
  // Brows
  | 'ParamBrowLY'
  | 'ParamBrowRY'
  | 'ParamBrowLAngle'
  | 'ParamBrowRAngle'
  | 'ParamBrowLForm'
  | 'ParamBrowRForm'
  // Mouth & Cheek (AIUEO + VBridger)
  | 'ParamMouthOpenY'
  | 'ParamMouthForm'
  | 'ParamMouthFunnel'
  | 'ParamMouthPucker'
  | 'ParamMouthX'
  | 'ParamCheekPuff'
  | 'ParamCheekBlush'
  // Limbs
  | 'ParamArmL'
  | 'ParamArmR'
  // Physics3 Coupled Pendulum Outputs
  | 'ParamHairFront'
  | 'ParamHairSide1'
  | 'ParamHairSide2'
  | 'ParamHairBack1'
  | 'ParamHairBack2'
  | 'ParamAhoge'
  | 'ParamHeadwearBounce'
  | 'ParamEyeJellyX'
  | 'ParamEyeJellyY'
  | 'ParamLashWiggle'
  | 'ParamClothSway'
  | 'ParamAccessorySway';

export type ParamValues = Record<ParamId, number>;

export interface PhysicsConfig {
  enabled: boolean;
  hairStiffness: number; // 0.4 .. 2.0
  hairDamping: number; // 0.4 .. 2.0
  eyeJellyIntensity: number; // 0 .. 2.0
  clothIntensity: number; // 0 .. 2.0
  accessoryBounce: number; // 0 .. 2.0
  breathEnabled: boolean;
  breathSpeed: number; // 0.5 .. 2.0
  breathAmp: number; // 0 .. 1.5
  autoBlink: boolean;
  blinkIntervalSec: number; // 2.0 .. 6.0
}

export interface AnimeShaderConfig {
  translucentBrowsAlpha: number; // Default ~0.68 (透眉)
  translucentLashesAlpha: number; // Default ~0.28 (透眼)
  bangsShadowStrength: number; // Default ~0.26 (瀏海額頭陰影)
  neckShadowStrength: number; // Default ~0.42
  showWireframe: boolean;
  showPivots: boolean;
  showBounds: boolean;
}

// ============================================================================
// 4. Face Tracking, Audio Lip-Sync & Fun Meeting Features
// ============================================================================

export type TrackingMode = 'webcam' | 'voice-only' | 'cursor' | 'manual' | 'demo';

export interface TrackingConfig {
  mode: TrackingMode;
  mirror: boolean;
  privacyMode: boolean; // Hides raw webcam video, renders dark landmark wireframe
  smoothing: number; // 0.1 .. 1.0 (maps to One-Euro minCutoff/beta)
  headSensitivity: number; // 0.5 .. 2.0
  eyeSensitivity: number; // 0.5 .. 2.0
  mouthSensitivity: number; // 0.5 .. 2.0
  eyeContactAssist: number; // 0 .. 1.0 (gently biases gaze toward camera during meetings!)
  micLipSyncEnabled: boolean;
  micGain: number; // 0.5 .. 3.0
  autoNodOnSpeech: boolean; // Subtle rhythmic head motion in voice-only or low-motion mode
}

export interface TrackingTelemetry {
  active: boolean;
  mode: TrackingMode;
  fps: number;
  faceDetected: boolean;
  micLevel: number; // 0..1 normalized RMS
  isSpeaking: boolean;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  error?: string;
}

export type MeetingFxType =
  | 'none'
  | 'sparkle'
  | 'thinking'
  | 'exclamation'
  | 'hearts'
  | 'clap'
  | 'thumbs-up'
  | 'confetti'
  | 'music'
  | 'sleepy';

export type MeetingAutoMotion = 'none' | 'nod' | 'shake' | 'bounce' | 'wave' | 'sleep';

export interface MeetingReactionPreset {
  id: string;
  hotkey: string; // '1' .. '9'
  label: string;
  emoji: string;
  durationSec: number; // 0 = toggle until cleared
  paramOverrides: Partial<ParamValues>;
  fx: MeetingFxType;
  autoMotion: MeetingAutoMotion;
  statusText?: string;
}

export type BackdropKind =
  | 'transparent'
  | 'chroma-green'
  | 'chroma-blue'
  | 'studio-dark'
  | 'studio-light'
  | 'office-blur'
  | 'cozy-room'
  | 'custom-image';

export interface CameraFraming {
  preset: 'headshot' | 'bust' | 'half-body' | 'custom';
  zoom: number; // 0.6 .. 2.4
  offsetX: number; // -0.5 .. 0.5
  offsetY: number; // -0.5 .. 0.5
}

export interface MeetingNameplateConfig {
  enabled: boolean;
  displayName: string;
  subtitle: string;
  statusTag: string;
  position: 'bottom-left' | 'bottom-center' | 'bottom-right';
  accentColor: string;
}

export interface MeetingBrbConfig {
  active: boolean;
  headline: string;
  subtext: string;
}

export interface MeetingOverlayConfig {
  backdrop: BackdropKind;
  customBackdropDataUrl?: string;
  framing: CameraFraming;
  nameplate: MeetingNameplateConfig;
  brb: MeetingBrbConfig;
  speakingHaloEnabled: boolean;
  speakingHaloColor: string;
  muteBadgeEnabled: boolean;
  isMicMuted: boolean;
  activeReactionId: string | null;
  reactionTriggeredAt: number; // epoch ms
  activeFx: MeetingFxType;
  fxBurstSeq: number; // increments every time a burst animation should fire
  customMessageBubble?: string; // Optional quick floating chat bubble on avatar!
  messageBubbleExpiresAt?: number;
}

// ============================================================================
// 5. Real-Time 60Hz Local WebSocket Bridge & OBS WebSocket v5 Contracts
// ============================================================================

export interface RigStateFrame {
  seq: number;
  timestamp: number;
  projectId: string;
  rigVersion: number;
  params: ParamValues;
  shader: AnimeShaderConfig;
  overlay: MeetingOverlayConfig;
  micLevel: number;
  isSpeaking: boolean;
}

export interface ObsConnectionConfig {
  url: string; // Default ws://127.0.0.1:4455
  password: string;
}

export interface ObsStatus {
  connected: boolean;
  virtualCamActive: boolean;
  currentScene: string | null;
  browserSourcePresent: boolean;
  obsVersion?: string;
  error?: string;
}

export type BridgeClientMessage =
  | { type: 'hello'; role: 'studio' | 'output' }
  | { type: 'rig_state'; frame: RigStateFrame }
  | { type: 'rig_reload'; projectId: string; rigVersion: number }
  | { type: 'ping'; t: number };

export type BridgeServerMessage =
  | { type: 'welcome'; role: 'studio' | 'output'; outputClients: number; studioClients: number }
  | { type: 'rig_state'; frame: RigStateFrame }
  | { type: 'rig_reload'; projectId: string; rigVersion: number }
  | { type: 'clients_update'; outputClients: number; studioClients: number }
  | { type: 'obs_status'; status: ObsStatus }
  | { type: 'pong'; t: number };
