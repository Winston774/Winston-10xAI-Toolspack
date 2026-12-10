import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express, { type Request, type RequestHandler } from 'express';
import { SERVER_PORT } from '../shared/defaults.js';
import type { ObsStatus } from '../shared/contracts.js';
import { createProjectsRouter } from './routes/projectsRouter.js';
import { ensureDemoProject, getProjectsRoot } from './storage/projectStore.js';
import { RigWebSocketBridge } from './bridge/wsBridge.js';
import { ObsBridgeController } from './bridge/obsController.js';

async function start(): Promise<void> {
  await ensureDemoProject();
  const app = express();
  const server = createServer(app);
  const bridge = new RigWebSocketBridge(server);
  const obs = new ObsBridgeController(status => bridge.broadcastObsStatus(status));

  app.use(cors({ origin: /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i }));
  app.use(express.json({ limit: '50mb' }));
  app.use('/projects', express.static(getProjectsRoot(), {
    setHeaders(res) { res.setHeader('Cache-Control', 'no-cache'); },
  }));
  app.use('/api/projects', createProjectsRouter({
    onRigReload: (id, version) => bridge.broadcastRigReload(id, version),
  }));
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, projectsDir: getProjectsRoot(), obsConnected: obs.getStatus().connected });
  });
  app.get('/api/obs/status', (_req, res) => { res.json(obs.getStatus()); });
  const action = (work: (req: Request) => Promise<ObsStatus>): RequestHandler =>
    (req, res, next) => { work(req).then(status => res.json(status)).catch(next); };
  app.post('/api/obs/connect', action(req => obs.connect(req.body)));
  app.post('/api/obs/disconnect', action(() => obs.disconnect()));
  app.post('/api/obs/virtual-cam', action(req => obs.setVirtualCam(req.body?.active)));
  app.post('/api/obs/setup-source', action(req => obs.setupBrowserSource(req.body)));

  const dist = path.resolve('dist');
  const index = path.join(dist, 'index.html');
  if (existsSync(index)) {
    app.use(express.static(dist));
    app.get('*', (req, res, next) => {
      if (/^\/(api|projects|ws|mediapipe|assets)(\/|$)/.test(req.path) || !req.accepts('html')) return next();
      res.sendFile(index);
    });
  }
  const port = Number(process.env.PORT || SERVER_PORT);
  server.listen(port, '127.0.0.1', () => console.info('BananaLive Studio listening on 127.0.0.1:' + port));
}

start().catch(error => {
  console.error('BananaLive Studio startup failed', error);
  process.exitCode = 1;
});
