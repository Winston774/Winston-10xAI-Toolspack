import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const upstream = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const modelHash = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff';
const runtime = 'node_modules/@mediapipe/tasks-vision/wasm';
const target = 'public/mediapipe';
const wasmNames = ['vision_wasm_internal', 'vision_wasm_module_internal', 'vision_wasm_nosimd_internal']
  .flatMap(name => [`${name}.js`, `${name}.wasm`]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function lstatOrNull(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function prepare() {
  for (const name of wasmNames) {
    if (!(await lstatOrNull(path.join(root, runtime, name)))?.isFile()) {
      throw new Error('MediaPipe npm runtime is missing. Run npm ci --include=dev in live2d-studio first.');
    }
  }
  const modelPath = path.join(root, target, 'face_landmarker.task');
  for (const relative of ['public', target, `${target}/wasm`]) {
    const info = await lstatOrNull(path.join(root, relative));
    if (info && !info.isDirectory()) throw new Error(`Expected a regular directory at ${relative}.`);
  }
  const present = await lstatOrNull(modelPath);
  let bytes;
  if (present) {
    if (!present.isFile() || present.size !== 3758596 || hash(await readFile(modelPath)) !== modelHash) {
      throw new Error('Existing face_landmarker.task does not match the pinned download. Back it up or move it out of public/mediapipe, then retry.');
    }
  } else {
    console.log('Downloading Google MediaPipe Face Landmarker from storage.googleapis.com...');
    const response = await fetch(upstream, { signal: AbortSignal.timeout(60_000), redirect: 'error' });
    if (!response.ok) throw new Error(`Model download failed (HTTP ${response.status}).`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== 3758596 || hash(bytes) !== modelHash) throw new Error('Model SHA-256 mismatch. Nothing has been installed.');
  }
  const output = path.join(root, target, 'wasm');
  await mkdir(output, { recursive: true });
  if (bytes) await writeFile(modelPath, bytes, { flag: 'wx' });
  for (const name of wasmNames) {
    const file = path.join(output, name);
    const info = await lstatOrNull(file);
    if (info && !info.isFile()) throw new Error(`Refusing to overwrite a non-regular file: ${name}`);
    await copyFile(path.join(root, runtime, name), file);
  }
  console.log('Face tracking files ready under public/mediapipe/. No API key needed.');
}

prepare().catch(error => {
  console.error(`Face tracking setup stopped: ${error.message}`);
  process.exitCode = 1;
});
