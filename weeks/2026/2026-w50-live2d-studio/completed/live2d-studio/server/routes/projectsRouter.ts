import { Router, type Request, type RequestHandler } from 'express';
import type { RigManifest } from '../../shared/contracts.js';
import { badRequest, deleteProject, getProject, getRig, listProjects, saveRig, savePartPng, validId } from '../storage/projectStore.js';
import { generateCharacterMaster, uploadCharacterMaster, runStage0, runSplitTasks, rerollTaskOrLayer } from '../nb3/forgeRunner.js';
import { buildForgePlan } from '../nb3/forgePlanner.js';
import { compileRig } from '../compiler/rigCompiler.js';

type Options={onRigReload?:(projectId:string,rigVersion:number)=>void};
const pending=new Map<string,Promise<unknown>>();
async function exclusive<T>(id:string,work:()=>Promise<T>) {
  const key=validId(id).toLowerCase(),prior=pending.get(key);
  const current=(prior??Promise.resolve()).catch(()=>undefined).then(work);
  pending.set(key,current);
  try {return await current;} finally {if(pending.get(key)===current) pending.delete(key);}
}
const handler=(fn:(req:Request)=>Promise<unknown>):RequestHandler=>(req,res)=>{
  fn(req).then(value=>res.json(value)).catch((e:Error & {code?:string;status?:number})=>{
    const status=e.status??(e.code==='ENOENT'?404:500);
    res.status(status).json({error:e.message});
  });
};
const projectId=(req:Request)=>validId(String(req.params.id));
const mutate=(fn:(req:Request,id:string)=>Promise<unknown>)=>handler(req=>{
  const id=projectId(req);
  return exclusive(id,()=>fn(req,id));
});
function validateTuning(rig:RigManifest,original:RigManifest) {
  if(!rig || rig.projectId!==original.projectId || rig.version!==1 ||
    rig.canvasWidth!==original.canvasWidth || rig.canvasHeight!==original.canvasHeight ||
    !Array.isArray(rig.parts) || rig.parts.length!==original.parts.length) throw badRequest('Invalid rig manifest');
  const ids=new Set<string>();
  for(const p of rig.parts) {
    const previous=original.parts.find(part=>part.id===p?.id);
    if(!previous || ids.has(p.id) || previous.src!==p.src || previous.role!==p.role ||
       !p.bounds || (['x','y','w','h'] as const).some(k=>p.bounds[k]!==previous.bounds[k]) ||
       !Array.isArray(p.pivot) || p.pivot.length!==2 || p.pivot.some(v=>!Number.isFinite(v)||v<0||v>1) ||
       !Number.isFinite(p.zIndex) || !Number.isFinite(p.physicsWeight) || !Number.isFinite(p.opacity) ||
       p.opacity<0 || p.opacity>1 || typeof p.visible!=='boolean') throw badRequest('Invalid part tuning');
    ids.add(p.id);
  }
}
/** Mount at /api/projects. Manifest schema version and broadcast revision are independent. */
export function createProjectsRouter(options:Options={}) {
  const router=Router();
  let revision=0;
  function reload(id:string) {
    revision=Math.max(Date.now(),revision+1);
    options.onRigReload?.(id,revision);
    return revision;
  }
  router.get('/',handler(async()=>({projects:await listProjects()})));
  router.post('/generate',handler(async req=>{
    const generate=()=>generateCharacterMaster(req.body);
    return {project:req.body.projectId?await exclusive(req.body.projectId,generate):await generate()};
  }));
  router.post('/upload',handler(async req=>({project:await uploadCharacterMaster(req.body.name,req.body.imageDataUrl)})));
  router.get('/:id',handler(async req=>{
    const project=await getProject(projectId(req));
    return {project,rig:project.hasRig?await getRig(project.id):undefined};
  }));
  router.delete('/:id',mutate(async(_,id)=>{await deleteProject(id);return {ok:true};}));
  router.post('/:id/forge/stage0',mutate(async({body},id)=>({project:await runStage0(id,body.apiConfig,body.tasks,body.force)})));
  router.post('/:id/forge/plan',mutate(async({body},id)=>{
    const plan=await buildForgePlan(id,body?.tier);
    return {project:await getProject(id),plan};
  }));
  router.post('/:id/forge/split',mutate(async({body},id)=>({project:await runSplitTasks(id,body.apiConfig,body.taskIds,body.force)})));
  router.post('/:id/forge/reroll',mutate(async({body},id)=>({project:await rerollTaskOrLayer(id,body.apiConfig,body.taskId,body.layerName,body.tweakInstruction)})));
  router.post('/:id/forge/compile',mutate(async({body},id)=>compileRig(id,body?.exportPsd)));
  router.put('/:id/rig',mutate(async({body},id)=>{
    validateTuning(body.rig,await getRig(id));
    const project=await saveRig(id,body.rig);
    return {ok:true,project,rig:body.rig,rigVersion:reload(id)};
  }));
  router.put('/:id/parts/:partId',mutate(async(req,id)=>{
    const project=await savePartPng(id,String(req.params.partId),req.body.imageDataUrl);
    return {ok:true,project,rigVersion:reload(id)};
  }));
  return router;
}
export default createProjectsRouter;

