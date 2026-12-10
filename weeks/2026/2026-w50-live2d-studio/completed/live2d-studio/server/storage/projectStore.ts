import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import type { ForgeProjectSummary, RigManifest } from '../../shared/contracts.js';
import { DEMO_PROJECT_ID } from '../../shared/defaults.js';

export const getProjectsRoot = () => path.resolve(process.cwd(), 'data', 'projects');
export function validId(value: string) {
  if (typeof value !== 'string' || !/^[a-z0-9_-]{1,100}$/i.test(value) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)) throw badRequest('Invalid identifier');
  return value;
}
export function badRequest(message: string) { return Object.assign(new Error(message), { status:400 }); }
export function projectPath(id: string, ...segments: string[]) {
  const root = path.join(getProjectsRoot(), validId(id));
  const file = path.resolve(root, ...segments);
  if (file !== root && !file.startsWith(root+path.sep)) throw badRequest('Invalid project path');
  return file;
}
export const projectUrl = (id: string, file: string) => '/projects/'+validId(id)+'/'+file;
export const partUrl = (id: string, part: string) => projectUrl(id,'rig/parts/'+validId(part)+'.png');
export async function exists(file: string) {
  try { await access(file); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e; }
}
export async function atomicWrite(file: string, data: Buffer | string) {
  await mkdir(path.dirname(file), { recursive:true });
  const temp = file+'.'+randomUUID()+'.tmp';
  try { await writeFile(temp,data); await rename(temp,file); } finally { await rm(temp,{force:true}); }
}
const writeJson = (file: string, data: unknown) => atomicWrite(file,JSON.stringify(data,null,2));
export async function getProject(id: string): Promise<ForgeProjectSummary> {
  return JSON.parse(await readFile(projectPath(id,'project.json'),'utf8'));
}
export async function saveProject(summary: ForgeProjectSummary) {
  const updated = { ...summary, updatedAt:new Date().toISOString() };
  if (updated.plan) await writeJson(projectPath(updated.id,'plan.json'),updated.plan);
  await writeJson(projectPath(updated.id,'project.json'),updated);
  return updated;
}
export async function deleteProject(id: string) {
  if (id.toLowerCase() === DEMO_PROJECT_ID) throw badRequest('Built-in demo is protected');
  await getProject(id);
  await rm(projectPath(id),{recursive:true});
}
export async function getRig(id: string): Promise<RigManifest> {
  return JSON.parse(await readFile(projectPath(id,'rig/rig.json'),'utf8'));
}
export async function saveRig(id: string, rig: RigManifest) {
  if (rig.projectId !== id || rig.version !== 1 || !Array.isArray(rig.parts)) throw badRequest('Invalid rig manifest');
  const project = await getProject(id);
  await writeJson(projectPath(id,'rig/rig.json'),rig);
  return saveProject({...project,hasRig:true,rigUrl:projectUrl(id,'rig/rig.json')});
}
export function decodeImage(dataUrl: string) {
  const match = typeof dataUrl === 'string' && /^data:image\/(png|jpe?g|webp);base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) throw badRequest('Expected a base64 PNG, JPEG, or WebP image');
  return Buffer.from(match[2],'base64');
}
export async function savePartPng(id: string, partId: string, dataUrl: string) {
  const part = (await getRig(id)).parts.find(p=>p.id === validId(partId));
  if (!part) throw badRequest('Unknown rig part');
  const { data,info } = await sharp(decodeImage(dataUrl)).toColourspace('srgb').ensureAlpha().png().toBuffer({resolveWithObject:true});
  if (info.width !== part.bounds.w || info.height !== part.bounds.h) throw badRequest('Part dimensions differ from rig bounds');
  await atomicWrite(projectPath(id,'rig/parts',partId+'.png'),data);
  return saveProject(await getProject(id));
}
let building: Promise<ForgeProjectSummary> | undefined;
export async function ensureDemoProject() {
  if (await exists(projectPath(DEMO_PROJECT_ID,'project.json'))) {
    const project = await getProject(DEMO_PROJECT_ID);
    if (project.hasRig && await exists(projectPath(DEMO_PROJECT_ID,'rig/rig.json'))) return project;
  }
  building ??= import('./demoRigGenerator.js').then(m=>m.generateDemoRig()).finally(()=>{building=undefined;});
  return building;
}
export async function listProjects() {
  await ensureDemoProject();
  const result: ForgeProjectSummary[] = [];
  for (const entry of await readdir(getProjectsRoot(),{withFileTypes:true})) {
    if (entry.isDirectory() && await exists(projectPath(entry.name,'project.json'))) result.push(await getProject(entry.name));
  }
  return result.sort((a,b)=>Number(!!b.isDemo)-Number(!!a.isDemo) || b.updatedAt.localeCompare(a.updatedAt));
}
