import type {
  CharacterGenerationRequest, ForgePlan, ForgeProjectSummary, ForgeQaReport, ForgeQualityTier,
  Nb3ApiConfig, ObsConnectionConfig, ObsStatus, RigManifest, Stage0MapKey,
} from '../../shared/contracts';

interface ProjectResult { project: ForgeProjectSummary }
interface RigUpdate extends ProjectResult { ok: true; rigVersion: number }
interface RerollRequest {
  apiConfig: Nb3ApiConfig;
  taskId: string;
  layerName?: string;
  tweakInstruction: string;
}
interface SourceRequest { outputUrl: string; sourceName?: string; width?: number; height?: number }

async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api' + path, {
    method, cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(typeof detail?.error === 'string' ? detail.error : 'HTTP ' + response.status + ' ' + response.statusText);
  }
  return response.json() as Promise<T>;
}
const projectPath = (id: string) => '/projects/' + encodeURIComponent(id);

export function getHealth() {
  return request<{ ok: true; projectsDir: string; obsConnected: boolean }>('/health');
}
export async function listProjects() {
  return (await request<{ projects: ForgeProjectSummary[] }>('/projects')).projects;
}
export function getProject(id: string) {
  return request<ProjectResult & { rig?: RigManifest }>(projectPath(id));
}
export async function generateProject(req: CharacterGenerationRequest) {
  return (await request<ProjectResult>('/projects/generate', 'POST', req)).project;
}
export async function uploadProject(name: string, imageDataUrl: string) {
  return (await request<ProjectResult>('/projects/upload', 'POST', { name, imageDataUrl })).project;
}
export function deleteProject(id: string) {
  return request<{ ok: true }>(projectPath(id), 'DELETE');
}
export async function runStage0(id: string, apiConfig: Nb3ApiConfig, tasks?: Stage0MapKey[], force?: boolean) {
  return (await request<ProjectResult>(projectPath(id) + '/forge/stage0', 'POST', { apiConfig, tasks, force })).project;
}
export function buildPlan(id: string, tier?: ForgeQualityTier) {
  return request<ProjectResult & { plan: ForgePlan }>(projectPath(id) + '/forge/plan', 'POST', { tier });
}
export async function runSplit(id: string, apiConfig: Nb3ApiConfig, taskIds?: string[], force?: boolean) {
  return (await request<ProjectResult>(projectPath(id) + '/forge/split', 'POST', { apiConfig, taskIds, force })).project;
}
export async function rerollForge(id: string, payload: RerollRequest) {
  return (await request<ProjectResult>(projectPath(id) + '/forge/reroll', 'POST', payload)).project;
}
export function compileForge(id: string, exportPsd?: boolean) {
  return request<ProjectResult & { rig: RigManifest; qa: ForgeQaReport }>(projectPath(id) + '/forge/compile', 'POST', { exportPsd });
}
export function saveRig(id: string, rig: RigManifest) {
  return request<RigUpdate & { rig: RigManifest }>(projectPath(id) + '/rig', 'PUT', { rig });
}
export function updatePartImage(id: string, partId: string, imageDataUrl: string) {
  return request<RigUpdate>(projectPath(id) + '/parts/' + encodeURIComponent(partId), 'PUT', { imageDataUrl });
}

export function getObsStatus() { return request<ObsStatus>('/obs/status'); }
export function connectObs(config: ObsConnectionConfig) { return request<ObsStatus>('/obs/connect', 'POST', config); }
export function disconnectObs() { return request<ObsStatus>('/obs/disconnect', 'POST'); }
export function setObsVirtualCam(active: boolean) { return request<ObsStatus>('/obs/virtual-cam', 'POST', { active }); }
export function setupObsBrowserSource(payload: SourceRequest) {
  return request<ObsStatus>('/obs/setup-source', 'POST', payload);
}
