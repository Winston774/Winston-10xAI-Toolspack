import OBSWebSocket from 'obs-websocket-js';
import type { ObsConnectionConfig, ObsStatus } from '../../shared/contracts.js';

const offline: ObsStatus = {
  connected: false, currentScene: null, virtualCamActive: false, browserSourcePresent: false,
};
const defaultSource = 'BananaLive Studio';
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

interface SourceConfig {
  outputUrl: string;
  sourceName?: string;
  width?: number;
  height?: number;
}

export class ObsBridgeController {
  private socket: OBSWebSocket | null = null;
  private status = { ...offline };
  private sourceName = defaultSource;
  private previous = Promise.resolve();

  constructor(private readonly onStatus?: (status: ObsStatus) => void) {}

  getStatus(): ObsStatus { return { ...this.status }; }

  private publish(status: ObsStatus): void {
    this.status = status;
    this.onStatus?.(this.getStatus());
  }

  private run(work: () => Promise<void>): Promise<ObsStatus> {
    const task = this.previous.then(async () => {
      try { await work(); }
      catch (error) { this.publish({ ...this.status, error: message(error) }); }
      return this.getStatus();
    });
    this.previous = task.then(() => {}, () => {});
    return task;
  }

  private async close(): Promise<void> {
    const socket = this.socket;
    this.socket = null;
    this.publish({ ...offline });
    if (socket) await socket.disconnect();
  }

  private async inspectScene(socket: OBSWebSocket, sceneName: string): Promise<void> {
    const sourceName = this.sourceName;
    const { sceneItems } = await socket.call('GetSceneItemList', { sceneName });
    if (socket === this.socket && sceneName === this.status.currentScene && sourceName === this.sourceName) {
      this.publish({ ...this.status, browserSourcePresent: sceneItems.some(item =>
        item.sourceName === sourceName && item.inputKind === 'browser_source') });
    }
  }

  connect(config: ObsConnectionConfig): Promise<ObsStatus> {
    return this.run(async () => {
      await this.close();
      const socket = this.socket = new OBSWebSocket();
      socket.on('ConnectionClosed', error => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.publish({ ...offline, error: error?.message || 'OBS connection closed' });
      });
      socket.on('VirtualcamStateChanged', ({ outputActive }) => {
        if (socket === this.socket) this.publish({ ...this.status, virtualCamActive: outputActive });
      });
      socket.on('CurrentProgramSceneChanged', ({ sceneName }) => {
        if (socket !== this.socket) return;
        this.publish({ ...this.status, currentScene: sceneName, browserSourcePresent: false });
        void this.inspectScene(socket, sceneName).catch(error => {
          if (socket === this.socket && this.status.currentScene === sceneName) {
            this.publish({ ...this.status, error: message(error) });
          }
        });
      });
      try {
        await socket.connect(config?.url || 'ws://127.0.0.1:4455', config?.password || undefined);
      } catch (error) {
        await this.close();
        throw error;
      }
      this.publish({ ...this.status, connected: true, error: undefined });
      const [version, scene, cam] = await Promise.all([
        socket.call('GetVersion'), socket.call('GetCurrentProgramScene'), socket.call('GetVirtualCamStatus'),
      ]);
      if (this.socket !== socket) return;
      const currentScene = this.status.currentScene ?? scene.currentProgramSceneName ?? scene.sceneName;
      this.publish({ ...this.status, obsVersion: version.obsVersion, currentScene, virtualCamActive: cam.outputActive });
      await this.inspectScene(socket, currentScene);
    });
  }

  disconnect(): Promise<ObsStatus> { return this.run(() => this.close()); }

  private connectedSocket(): OBSWebSocket {
    if (!this.socket || !this.status.connected) throw new Error('OBS is disconnected');
    return this.socket;
  }

  setVirtualCam(active: boolean): Promise<ObsStatus> {
    return this.run(async () => {
      const socket = this.connectedSocket();
      if (typeof active !== 'boolean') throw new Error('active must be a boolean');
      const current = await socket.call('GetVirtualCamStatus');
      if (active !== current.outputActive) await socket.call(active ? 'StartVirtualCam' : 'StopVirtualCam');
      const { outputActive } = await socket.call('GetVirtualCamStatus');
      if (this.socket === socket) this.publish({ ...this.status, virtualCamActive: outputActive, error: undefined });
    });
  }

  setupBrowserSource(config: SourceConfig): Promise<ObsStatus> {
    return this.run(async () => {
      const socket = this.connectedSocket();
      const { outputUrl, sourceName = defaultSource, width = 1920, height = 1080 } = config;
      if (!['http:', 'https:'].includes(new URL(outputUrl).protocol)) throw new Error('Invalid output URL');
      if (![width, height].every(n => Number.isInteger(n) && n > 0)) throw new Error('Invalid source dimensions');
      const scene = await socket.call('GetCurrentProgramScene');
      const sceneName = scene.currentProgramSceneName ?? scene.sceneName;
      const [{ inputs }, { sceneItems }] = await Promise.all([
        socket.call('GetInputList'), socket.call('GetSceneItemList', { sceneName }),
      ]);
      const input = inputs.find(item => item.inputName === sourceName);
      const inputSettings = {
        url: outputUrl, width, height, is_local_file: false, fps: 60, fps_custom: true, reroute_audio: false,
        css: 'body { background-color: rgba(0,0,0,0); margin: 0; overflow: hidden; }',
      };
      if (input) {
        if (input.inputKind !== 'browser_source') throw new Error('An existing non-browser input uses this name');
        await socket.call('SetInputSettings', { inputName: sourceName, inputSettings, overlay: true });
        if (!sceneItems.some(item => item.sourceName === sourceName)) {
          await socket.call('CreateSceneItem', { sceneName, sourceName, sceneItemEnabled: true });
        }
      } else {
        await socket.call('CreateInput', {
          sceneName, inputName: sourceName, inputKind: 'browser_source', inputSettings, sceneItemEnabled: true,
        });
      }
      if (this.socket !== socket) return;
      this.sourceName = sourceName;
      const currentScene = this.status.currentScene ?? sceneName;
      this.publish({ ...this.status, error: undefined });
      await this.inspectScene(socket, currentScene);
    });
  }
}
