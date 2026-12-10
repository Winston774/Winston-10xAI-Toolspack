import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { MeetingOverlayConfig, RigManifest, RigStateFrame } from '../../shared/contracts';
import { DEFAULT_MEETING_OVERLAY, DEFAULT_PARAM_VALUES, DEFAULT_SHADER_CONFIG, DEMO_PROJECT_ID } from '../../shared/defaults';
import { Live2DWebGLRenderer } from '../engine/webglRenderer';
import { MeetingOverlayRenderer } from '../engine/meetingFx';
import { RigBridgeClient } from '../lib/wsClient';

const canvasStyle: CSSProperties = {
  position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block', pointerEvents: 'none',
};

export function OutputStagePage(): JSX.Element {
  const back = useRef<HTMLCanvasElement>(null);
  const avatar = useRef<HTMLCanvasElement>(null);
  const front = useRef<HTMLCanvasElement>(null);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    const bg = back.current?.getContext('2d');
    const fg = front.current?.getContext('2d');
    const canvas = avatar.current;
    if (!bg || !fg || !canvas) return;
    document.body.classList.add('obs-transparent-body');
    let renderer: Live2DWebGLRenderer | undefined;
    try { renderer = new Live2DWebGLRenderer(canvas); }
    catch (error) { console.error('Output stage could not initialize WebGL2', error); }
    const fx = new MeetingOverlayRenderer();
    const query = new URLSearchParams(window.location.search);
    const pinned = query.get('project');
    const backdrop = query.get('bg');
    const nameplate = query.get('nameplate');
    const validBackdrops = new Set(['transparent', 'chroma-green', 'chroma-blue', 'studio-dark', 'studio-light', 'office-blur', 'cozy-room']);
    const configure = (base: MeetingOverlayConfig): MeetingOverlayConfig => ({
      ...base,
      backdrop: backdrop && validBackdrops.has(backdrop) ? (backdrop as MeetingOverlayConfig['backdrop']) : base.backdrop,
      nameplate: nameplate === '0' || nameplate === '1' ? { ...base.nameplate, enabled: nameplate === '1' } : base.nameplate,
    });

    let disposed = false;
    let frame: RigStateFrame | undefined;
    let overlay = configure(DEFAULT_MEETING_OVERLAY);
    let project = pinned || DEMO_PROJECT_ID;
    let revision = 0;
    let loadToken = 0;
    let fetchController: AbortController | undefined;
    let retry: number | undefined;
    let retryDelay = 1000;

    async function loadRig(): Promise<void> {
      if (!renderer) return;
      const token = ++loadToken;
      const id = project;
      const stamp = revision + '-' + Date.now() + '-' + token;
      fetchController?.abort();
      window.clearTimeout(retry);
      fetchController = new AbortController();
      try {
        const url = '/projects/' + encodeURIComponent(id) + '/rig/rig.json?v=' + stamp;
        const response = await fetch(url, { cache: 'no-store', signal: fetchController.signal });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const rig: RigManifest = await response.json();
        if (token !== loadToken || disposed) return;
        if (rig.projectId !== id || !Array.isArray(rig.parts)) throw new Error('Unexpected rig manifest');
        await renderer.loadRig({ ...rig, parts: rig.parts.map(part => {
          const src = new URL(part.src, response.url || window.location.href);
          src.searchParams.set('v', stamp);
          return { ...part, src: src.href };
        }) });
        if (token === loadToken) retryDelay = 1000;
      } catch (error) {
        if (token !== loadToken || disposed) return;
        console.warn('Output stage could not load rig', id, error);
        retry = window.setTimeout(() => void loadRig(), retryDelay);
        retryDelay = Math.min(10000, retryDelay * 2);
      }
    }

    let hintTimer: number | undefined;
    let studioOnline = false;
    const startHintTimer = () => {
      if (hintTimer === undefined) hintTimer = window.setTimeout(() => setWaiting(true), 5000);
    };
    startHintTimer();
    const bridge = new RigBridgeClient('output', {
      onRigState(next) {
        frame = next;
        overlay = configure(next.overlay);
        const id = pinned || next.projectId;
        const nextRevision = next.projectId === id ? next.rigVersion : revision;
        if (project !== id || revision !== nextRevision) {
          project = id;
          revision = nextRevision;
          void loadRig();
        }
      },
      onRigReload(id, version) {
        if (id === project) {
          revision = version;
          void loadRig();
        }
      },
      onStatsChange(stats) {
        if (disposed) return;
        const online = stats.connected && stats.studioClients > 0;
        if (online === studioOnline) return;
        studioOnline = online;
        if (online) {
          window.clearTimeout(hintTimer);
          hintTimer = undefined;
          setWaiting(false);
        } else startHintTimer();
      },
    });
    void loadRig();
    bridge.connect();

    let raf = 0, last = performance.now(), deadline = last;
    const interval = 1000 / 60;
    const idle = { ...DEFAULT_PARAM_VALUES };
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now + 0.5 < deadline) return;
      deadline += interval * Math.max(1, Math.floor((now - deadline + 0.5) / interval) + 1);
      const dt = Math.min(0.1, (now - last) / 1000), t = now / 1000;
      last = now;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      for (const layer of [bg.canvas, fg.canvas]) {
        if (layer.width !== w) layer.width = w;
        if (layer.height !== h) layer.height = h;
      }
      fx.renderBackdrop(bg, w, h, overlay, t);
      if (!frame) {
        idle.ParamBreath = 0.5 + Math.sin(t * 1.5) * 0.5;
        idle.ParamAngleX = Math.sin(t * 0.55) * 3;
      }
      renderer?.render(frame?.params ?? idle, frame?.shader ?? DEFAULT_SHADER_CONFIG, overlay.framing);
      const anchor = renderer?.getHeadAnchorScreenNormalized(overlay.framing);
      if (anchor) fx.setHeadAnchor(anchor.x, anchor.y, anchor.size);
      fg.clearRect(0, 0, w, h);
      fx.renderForeground(fg, w, h, overlay, frame?.micLevel ?? 0, frame?.isSpeaking ?? false, dt, t);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(hintTimer);
      window.clearTimeout(retry);
      fetchController?.abort();
      bridge.disconnect();
      renderer?.dispose();
      document.body.classList.remove('obs-transparent-body');
    };
  }, []);

  return (
    <main style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: 'transparent' }}>
      <canvas ref={back} style={canvasStyle} />
      <canvas ref={avatar} style={canvasStyle} />
      <canvas ref={front} style={canvasStyle} />
      {waiting && <small role="status" style={{ position: 'absolute', right: 10, bottom: 6,
        color: 'rgba(160,170,180,0.75)', font: '11px system-ui', pointerEvents: 'none' }}>等待 Studio 連線</small>}
    </main>
  );
}
