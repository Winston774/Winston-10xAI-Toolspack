import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { BridgeClientMessage, BridgeServerMessage, ObsStatus, RigStateFrame } from '../../shared/contracts.js';

type Role = 'studio' | 'output';
const projectKey = (id: unknown) => typeof id === 'string' && /^[\w-]+$/.test(id);

export class RigWebSocketBridge {
  private readonly server: WebSocketServer;
  private readonly clients = new Map<WebSocket, Role>();
  private readonly pending = new Set<WebSocket>();
  private latest: { frame: RigStateFrame; wire: string } | null = null;
  private obs?: ObsStatus;

  constructor(http: Server) {
    this.server = new WebSocketServer({ server: http, path: '/ws/rig', perMessageDeflate: false });
    // Keep one pending pose per output. A slow browser skips intermediate poses.
    const timer = setInterval(() => this.flush(), 1000 / 60);
    timer.unref();
    this.server.on('close', () => clearInterval(timer));
    this.server.on('connection', socket => {
      socket.on('error', () => socket.terminate());
      socket.on('close', () => {
        this.pending.delete(socket);
        if (this.clients.delete(socket)) this.updateCounts();
      });
      socket.on('message', (data, binary) => {
        if (binary) return socket.close(1003, 'JSON text required');
        const wire = data.toString();
        let msg: BridgeClientMessage;
        try { msg = JSON.parse(wire); }
        catch { return socket.close(1007, 'Invalid JSON'); }
        if (!msg || typeof msg !== 'object') return;
        const role = this.clients.get(socket);
        if (msg.type === 'hello' && !role && (msg.role === 'studio' || msg.role === 'output')) {
          this.clients.set(socket, msg.role);
          this.send(socket, { type: 'welcome', role: msg.role, ...this.getClientCounts() });
          if (msg.role === 'output' && this.latest) socket.send(this.latest.wire);
          if (msg.role === 'studio' && this.obs) this.send(socket, { type: 'obs_status', status: this.obs });
          this.updateCounts();
        } else if (role && msg.type === 'ping') {
          this.send(socket, { type: 'pong', t: msg.t });
        } else if (role === 'studio' && msg.type === 'rig_state') {
          const f = msg.frame;
          if (!f || !projectKey(f.projectId) || !Number.isFinite(f.rigVersion) ||
              !f.params || !f.shader || !f.overlay?.framing || !f.overlay.nameplate || !f.overlay.brb) return;
          this.latest = { frame: f, wire };
          for (const [output, kind] of this.clients) if (kind === 'output') this.pending.add(output);
        } else if (role === 'studio' && msg.type === 'rig_reload') {
          this.broadcastRigReload(msg.projectId, msg.rigVersion);
        }
      });
    });
  }

  private flush(): void {
    if (!this.latest) return;
    for (const socket of this.pending) {
      if (socket.bufferedAmount || socket.readyState !== WebSocket.OPEN) continue;
      socket.send(this.latest.wire);
      this.pending.delete(socket);
    }
  }

  private send(socket: WebSocket, message: BridgeServerMessage): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  private updateCounts(): void {
    const counts = this.getClientCounts();
    for (const socket of this.clients.keys()) this.send(socket, { type: 'clients_update', ...counts });
  }

  getClientCounts(): { studioClients: number; outputClients: number } {
    let studioClients = 0;
    for (const role of this.clients.values()) if (role === 'studio') studioClients++;
    return { studioClients, outputClients: this.clients.size - studioClients };
  }

  broadcastRigReload(projectId: string, rigVersion: number): void {
    if (!projectKey(projectId) || !Number.isFinite(rigVersion)) return;
    if (this.latest?.frame.projectId === projectId) {
      const frame = { ...this.latest.frame, rigVersion };
      this.latest = { frame, wire: JSON.stringify({ type: 'rig_state', frame }) };
    }
    for (const socket of this.clients.keys()) this.send(socket, { type: 'rig_reload', projectId, rigVersion });
  }

  broadcastObsStatus(status: ObsStatus): void {
    this.obs = status;
    for (const [socket, role] of this.clients) {
      if (role === 'studio') this.send(socket, { type: 'obs_status', status });
    }
  }
}
