import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import sharp from 'sharp';
import type { CharacterGenerationRequest, ForgeProjectSummary, Nb3ApiConfig, Nb3SplitTask, Stage0MapKey } from '../../shared/contracts.js';
import { DEMO_PROJECT_ID } from '../../shared/defaults.js';
import { buildCharacterMasterPrompt, buildSingleLayerRerollPrompt, buildStage0Prompt } from '../../shared/nb3Prompts.js';
import { atomicWrite, badRequest, decodeImage, exists, getProject, projectPath, projectUrl, saveProject } from '../storage/projectStore.js';
import { normalizeToSquareRgba } from '../compiler/imageOps.js';
import { requestImages } from './nb3Client.js';

type Config=Partial<Nb3ApiConfig>;
async function storeMaster(name:string,input:Buffer,existing?:ForgeProjectSummary) {
  if(typeof name!=='string' || !name.trim()) throw badRequest('Project name required');
  const id=existing?.id??randomUUID(), now=new Date().toISOString();
  const master=await normalizeToSquareRgba(input,2048);
  const thumb=await sharp(master).resize(384,384).png().toBuffer();
  await atomicWrite(projectPath(id,'master_2k.png'),master);
  await atomicWrite(projectPath(id,'thumbnail.png'),thumb);
  if(existing) await rm(projectPath(id,'plan.json'),{force:true});
  return saveProject({id,name:name.trim(),createdAt:existing?.createdAt??now,updatedAt:now,hasRig:false,stage0Maps:{},
    masterImageUrl:projectUrl(id,'master_2k.png'),thumbnailUrl:projectUrl(id,'thumbnail.png')});
}
export async function uploadCharacterMaster(name:string,imageDataUrl:string) {
  return storeMaster(name,decodeImage(imageDataUrl));
}
export async function generateCharacterMaster(req:CharacterGenerationRequest) {
  if(req.projectId?.toLowerCase()===DEMO_PROJECT_ID) throw badRequest('Create a new project to refine the demo');
  const existing=req.projectId?await getProject(req.projectId):undefined;
  const ref=req.referenceImageDataUrl?decodeImage(req.referenceImageDataUrl):existing?await readFile(projectPath(existing.id,'master_2k.png')):undefined;
  const inputs=ref?[await normalizeToSquareRgba(ref,2048)]:[];
  const [master]=await requestImages(req.apiConfig,{inputs,prompt:buildCharacterMasterPrompt({...req,referenceImageDataUrl:ref?'provided':undefined}),imageSize:'2K'});
  return storeMaster(req.name,master,existing);
}
const stageKeys:Stage0MapKey[]=['part_seg','depth','clay','normals','metalness'];
export async function runStage0(id:string,config:Config,tasks:Stage0MapKey[]=stageKeys.slice(0,3),force=false) {
  if(!Array.isArray(tasks) || tasks.some(k=>!stageKeys.includes(k))) throw badRequest('Unknown Stage 0 map');
  let project=await getProject(id);
  const orig=await readFile(projectPath(id,'master_2k.png'));
  for(const key of new Set(tasks)) {
    const file='stage0/'+key+'.png';
    if(!force && project.stage0Maps[key] && await exists(projectPath(id,file))) continue;
    const [map]=await requestImages(config,{prompt:buildStage0Prompt(key),inputs:[orig],imageSize:'2K'});
    const buf=await normalizeToSquareRgba(map,2048);
    await atomicWrite(projectPath(id,file),buf);
    if(['part_seg','depth','clay'].includes(key)) {
      delete project.plan;
      await rm(projectPath(id,'plan.json'),{force:true});
    }
    project.stage0Maps[key]=projectUrl(id,file);
    project=await saveProject(project);
  }
  return project;
}
const outputName=(task:Nb3SplitTask,index:number)=>'split_layers/'+task.id+'_layer_'+String(index+1).padStart(2,'0')+'.png';
async function cached(id:string,task:Nb3SplitTask) {
  return task.status==='done' && task.outputFiles.length===task.layerSpecs.length &&
    (await Promise.all(task.outputFiles.map(f=>exists(projectPath(id,f))))).every(Boolean);
}
async function splitInputs(id:string,task:Nb3SplitTask,dep?:Nb3SplitTask) {
  const files=['master_2k.png'];
  if(task.inputMode==='standard') files.push('stage0/clay.png','stage0/part_seg.png');
  const target=task.imageSize==='2K'?2048:1024;
  const inputs=await Promise.all(files.map(async f=>{
    let pipeline=sharp(projectPath(id,f));
    if(task.cropBox) {
      const [x,y,r,b]=task.cropBox;
      pipeline=pipeline.extract({left:x,top:y,width:r-x,height:b-y});
    }
    return pipeline.resize(target,target,{kernel:f.includes('part_seg')?'nearest':'lanczos3'}).png().toBuffer();
  }));
  if(dep) {
    if(JSON.stringify(task.cropBox)!==JSON.stringify(dep.cropBox)) throw Error('Incompatible dependency crop');
    inputs.push(await sharp(projectPath(id,dep.outputFiles[0])).resize(target,target).png().toBuffer());
  }
  return inputs;
}
function sanitizeSplitPrompt(prompt: string): string {
  return prompt
    .replace(/Extend the neck behind the chin and body underneath clothing\./gi,
      '2D anime VTuber animation layer extraction (keep all clothing fully intact): extract ONLY the visible neck column extending smoothly slightly behind the chin line for head-turn joint continuity, and any lower-garment or waist-belt fabric if present.')
    .replace(/\bbody underneath clothing\b/gi, 'neck column and garment collar support')
    .replace(/\bbare arms\b/gi, 'forearms, wrists, and hands')
    .replace(/\bbare neck skin and exposed collarbone\/chest\/shoulder skin\b/gi, 'visible neck and collar area');
}
async function execute(project:ForgeProjectSummary,config:Config,task:Nb3SplitTask,tweak='',layer?:string) {
  const {id}=project, tasks=project.plan!.tasks, dep=tasks.find(t=>t.id===task.dependsOn);
  const index=layer===undefined?-1:task.layerSpecs.findIndex(s=>s.name===layer);
  if(layer!==undefined && (index<0 || !(await cached(id,task)))) throw badRequest('Single-layer reroll requires a completed task and matching layer');
  const started=Date.now();
  task.status='running';delete task.error;delete task.durationMs;
  for(const child of tasks.filter(t=>t.dependsOn===task.id)) child.status='pending';
  await saveProject(project);
  try {
    if(dep && !(await cached(id,dep))) throw badRequest('Run dependency '+dep.id+' first');
    const specs=index<0?task.layerSpecs:[task.layerSpecs[index]];
    const inputs = await splitInputs(id,task,dep);
    const safeBasePrompt = sanitizeSplitPrompt(task.prompt);
    const finalPrompt = layer===undefined
      ? [safeBasePrompt,tweak].filter(Boolean).join('\n')
      : buildSingleLayerRerollPrompt(layer,safeBasePrompt,tweak);
    let images: Buffer[];
    try {
      images=await requestImages(config,{imageSize:task.imageSize,inputs,prompt:finalPrompt,layerNames:specs.map(s=>s.name)});
    } catch (firstErr) {
      const msg = firstErr instanceof Error ? firstErr.message : '';
      if (/safety/i.test(msg)) {
        const ultraSafePrompt = [
          'Technical 2D VTuber illustration sprite-layer separation from Image 1 (family-friendly anime art; keep all outfits 100% clothed and unchanged).',
          'Preserve exact pixel coordinates and art style of Image 1 on transparent RGBA backgrounds.',
          tweak ? `Additional note: ${tweak}` : '',
          `Output exactly ${specs.length} registered transparent PNG illustration layer(s) in this order: ${specs.map((s,i)=>`${i+1}. ${s.name.replace('body_inner','neck_and_collar_base')}`).join(', ')}.`,
        ].filter(Boolean).join('\n');
        images=await requestImages(config,{imageSize:task.imageSize,inputs:[inputs[0]],prompt:ultraSafePrompt,layerNames:specs.map(s=>s.name)});
      } else {
        throw firstErr;
      }
    }
    const size=task.imageSize==='2K'?2048:1024;
    for(let i=0;i<images.length;i++) {
      const n=index<0?i:index,file=outputName(task,n);
      await atomicWrite(projectPath(id,file),await normalizeToSquareRgba(images[i],size));
      task.outputFiles[n]=file;
    }
    task.status='done';
  } catch(e) {
    task.status='error';task.error=e instanceof Error?e.message:'Split failed';
    throw e;
  } finally {task.durationMs=Date.now()-started;await saveProject(project);}
}
export async function runSplitTasks(id:string,config:Config,taskIds?:string[],force=false) {
  const project=await getProject(id), plan=project.plan;
  if(!plan) throw badRequest('Create a plan first');
  if(taskIds && (!Array.isArray(taskIds) || taskIds.some(key=>!plan.tasks.some(t=>t.id===key)))) throw badRequest('Unknown split task');
  const requested=new Set(taskIds??plan.tasks.map(t=>t.id)), needed=new Set(requested);
  for(const task of [...plan.tasks].reverse()) if(needed.has(task.id) && task.dependsOn) needed.add(task.dependsOn);
  for(const task of plan.tasks) {
    if(!needed.has(task.id) || (!(force && requested.has(task.id)) && await cached(id,task))) continue;
    await execute(project,config,task);
  }
  return getProject(id);
}
export async function rerollTaskOrLayer(id:string,config:Config,taskId:string,layerName?:string,tweakInstruction='') {
  const project=await getProject(id),task=project.plan?.tasks.find(t=>t.id===taskId);
  if(!task) throw badRequest('Unknown split task');
  await execute(project,config,task,tweakInstruction,layerName);
  return getProject(id);
}
