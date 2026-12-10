import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Run with the Node test runner on a fresh distribution copy, before npm ci.
const root = fileURLToPath(new URL('..', import.meta.url));
const read = name => readFile(path.join(root, name), 'utf8');
const json = async name => JSON.parse(await read(name));

test('learner entry points and lockfile are complete', async () => {
  const pkg = await json('package.json');
  const lock = await json('package-lock.json');
  assert.deepEqual(pkg.dependencies, lock.packages[''].dependencies);
  assert.deepEqual(pkg.devDependencies, lock.packages[''].devDependencies);
  assert.match(pkg.scripts.dev, /dev:server.*dev:web/);
  assert.equal(pkg.scripts['setup:face'], 'node scripts/setup-face.mjs');
  for (const name of ['index.html','server/index.ts','server/storage/demoRigGenerator.ts','src/main.tsx','src/output/OutputStagePage.tsx','shared/contracts.ts','START-WINDOWS.cmd','README.md']) {
    assert.ok((await stat(path.join(root,name))).isFile(), name);
  }
  for (const info of Object.values(lock.packages)) {
    if (info.resolved) assert.equal(new URL(info.resolved).origin, 'https://registry.npmjs.org');
  }
});

test('the source handoff excludes runtime files and keeps both servers local', async () => {
  for (const name of await readdir(root)) {
    assert.doesNotMatch(name, /^(data|dist|dist-server|node_modules|public|\.env(?:\..*)?)$/i, 'Run this on a fresh distribution copy');
  }
  assert.match(await read('server/index.ts'), /server\.listen\(port, '127\.0\.0\.1'/);
  assert.match(await read('vite.config.ts'), /host: '127\.0\.0\.1',\s*port: 5273,\s*strictPort: true/);
  assert.match(await read('shared/defaults.ts'), /apiKey: ''/);
});

test('optional face setup is pinned and keeps the browser model local', async () => {
  const setup = await read('scripts/setup-face.mjs');
  const tracker = await read('src/engine/faceTracker.ts');
  assert.match(setup, /storage\.googleapis\.com\/mediapipe-models\/face_landmarker\/face_landmarker\/float16\/1\/face_landmarker\.task/);
  assert.match(setup, /hash\(bytes\) !== modelHash/);
  assert.match(tracker, /forVisionTasks\('\/mediapipe\/wasm'\)/);
  assert.match(tracker, /modelAssetPath: '\/mediapipe\/face_landmarker\.task'/);
});
