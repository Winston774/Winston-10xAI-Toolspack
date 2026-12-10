import type { BridgeClientMessage, BridgeServerMessage, ObsStatus, RigStateFrame } from '../../shared/contracts';

export interface BridgeStats {
  connected: boolean;
  outputClients: number;
  studioClients: number;
  latencyMs: number;
}

interface Handlers {
  onRigState?: (frame: RigStateFrame) => void;
  onRigReload?: (projectId: string, rigVersion: number) => void;
  onObsStatus?: (status: ObsStatus) => void;
  onStatsChange?: (stats: BridgeStats) => void;
}

const initial: BridgeStats = { connected: false, outputClients: 0, studioClients: 0, latencyMs: 0 };

export class RigBridgeClient {
  private socket: WebSocket | null = null;
  private active = false;
  private retry?: number;
  private ping?: number;
  private flushTimer?: number;
  private retryDelay = 200;
  private lastSent = -Infinity;
  private latest: RigStateFrame | null = null;
  private stats = { ...initial };
  private frames = 0;
  private windowStart = 0;
  private fps = 0;

  constructor(private readonly role: 'studio' | 'output', private readonly handlers: Handlers = {}) {}

  getStats(): BridgeStats { return { ...this.stats }; }
  getFrameRate(): number { return this.fps; }

  private report(patch: Partial<BridgeStats>): void {
    this.stats = { ...this.stats, ...patch };
    this.handlers.onStatsChange?.(this.getStats());
  }

  connect(): void {
    if (this.active) return;
    this.active = true;
    this.open();
  }

  private open(): void {
    if (!this.active) return;
    const url = new URL('/ws/rig', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = this.socket = new WebSocket(url);
    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.send({ type: 'hello', role: this.role });
      this.retryDelay = 200;
      this.windowStart = performance.now();
      if (this.latest) this.sendRigState(this.latest);
      this.ping = window.setInterval(() => {
        const now = performance.now();
        this.fps = Math.round(this.frames * 1000 / Math.max(1, now - this.windowStart));
        this.frames = 0;
        this.windowStart = now;
        this.send({ type: 'ping', t: now });
      }, 1000);
    };
    socket.onmessage = event => {
      if (socket !== this.socket || typeof event.data !== 'string') return;
      let msg: BridgeServerMessage;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (!msg) return;
      switch (msg.type) {
        case 'welcome':
        case 'clients_update':
          this.report({ connected: true, outputClients: msg.outputClients, studioClients: msg.studioClients });
          break;
        case 'rig_state':
          this.frames++;
          this.handlers.onRigState?.(msg.frame);
          break;
        case 'rig_reload': this.handlers.onRigReload?.(msg.projectId, msg.rigVersion); break;
        case 'obs_status': this.handlers.onObsStatus?.(msg.status); break;
        case 'pong': this.report({ latencyMs: Math.max(0, Math.round(performance.now() - msg.t)) }); break;
      }
    };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.socket = null;
      this.resetTimers();
      this.report(initial);
      if (this.active) {
        this.retry = window.setTimeout(() => this.open(), this.retryDelay);
        this.retryDelay = Math.min(this.retryDelay * 2, 5000);
      }
    };
  }

  private resetTimers(): void {
    window.clearTimeout(this.retry);
    window.clearTimeout(this.flushTimer);
    window.clearInterval(this.ping);
    this.flushTimer = undefined;
    this.frames = this.fps = 0;
    this.lastSent = -Infinity;
  }

  disconnect(): void {
    this.active = false;
    this.resetTimers();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.latest = null;
    this.report(initial);
  }

  private send(msg: BridgeClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(msg));
  }

  sendRigState(frame: RigStateFrame): void {
    if (this.role !== 'studio') return;
    this.latest = frame;
    if (this.flushTimer === undefined) this.flush();
  }

  private flush(): void {
    this.flushTimer = undefined;
    if (this.socket?.readyState !== WebSocket.OPEN || !this.latest) return;
    const now = performance.now();
    const delay = 1000 / 60 - (now - this.lastSent);
    if (delay > 0.5 || this.socket.bufferedAmount > 0) {
      this.flushTimer = window.setTimeout(() => this.flush(), this.socket.bufferedAmount ? 16 : Math.ceil(delay));
      return;
    }
    this.send({ type: 'rig_state', frame: this.latest });
    this.lastSent = now;
  }

  sendRigReload(projectId: string, rigVersion: number): void {
    if (this.role === 'studio') this.send({ type: 'rig_reload', projectId, rigVersion });
  }
}
