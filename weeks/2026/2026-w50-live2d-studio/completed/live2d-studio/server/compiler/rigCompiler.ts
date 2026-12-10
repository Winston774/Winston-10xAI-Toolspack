import type { ForgeQaReport, Nb3LayerSpec, PartBounds, PhysicsChainId, RigLandmarks, RigManifest, RigPartGroup, RigPartMeta, RigPartRole } from '../../shared/contracts.js';
import { atomicWrite, badRequest, getProject, partUrl, projectPath, projectUrl, saveProject, saveRig } from '../storage/projectStore.js';
import { alphaCompositeOver, blank, computeQaMetrics, computeTightBounds, cropRgba, defringeAlpha, encodePng,
  findLeftRightSplitX, pasteCropToCanvas, readRgba, splitConnectedComponents, type RgbaImage } from './imageOps.js';
import { solveZOrderDag, type ZUnit } from './zOrderDag.js';
import { exportRigToPsd } from './psdExporter.js';

type Point=[number,number];
export function rigLandmarks(parts:Pick<ZUnit,'bounds'|'role'>[],size:number):RigLandmarks {
  function point(role:RigPartRole,x:number,y:number,fallback:Point):Point {
    const b=parts.find(p=>p.role===role)?.bounds;
    return b?[(b.x+b.w*x)/size,(b.y+b.h*y)/size]:fallback;
  }
  const headPivot=point('face_base',.5,.94,[.5,.5]);
  const neckPivot=point('body_inner',.5,.28,[headPivot[0],Math.min(1,headPivot[1]+.1)]);
  return {headPivot,neckPivot,bodyPivot:point('body_inner',.5,.84,[.5,.84]),
    eyeCenterL:point('eye_L_sclera',.5,.5,[.58,.38]),eyeCenterR:point('eye_R_sclera',.5,.5,[.42,.38]),
    mouthCenter:point('mouth_closed',.5,.5,point('mouth_cavity',.5,.5,[.5,.47])),
    shoulderL:point('arm_L',.48,.08,point('body_inner',.88,.34,[.7,.65])),
    shoulderR:point('arm_R',.52,.08,point('body_inner',.12,.34,[.3,.65]))};
}
export function restVisible(role:RigPartRole) {
  return !/eye_[LR]_closed|^mouth_(cavity|open|teeth|tongue)$/.test(role);
}
function chain(role:RigPartRole):PhysicsChainId {
  if(role.startsWith('back_hair')) return 'hairBack';
  if(role.startsWith('hair_side')) return 'hairSide';
  if(role.startsWith('hair_')) return 'hairFront';
  if(role==='ahoge' || role==='headwear' || role==='accessory') return role;
  if(/lashes/.test(role)) return 'lashWiggle';
  if(/iris|pupil|highlight/.test(role)) return 'eyeJelly';
  if(/topwear|sleeve|garment/.test(role)) return 'cloth';
  return 'none';
}
export function partMetadata(projectId:string,id:string,role:RigPartRole,bounds:PartBounds,size:number,zIndex:number,marks:RigLandmarks):RigPartMeta {
  const physicsChain=chain(role);
  const group:RigPartGroup=/hair|ahoge/.test(role)?'hair':/headwear|accessory/.test(role)?'accessory':
    /face_base|ear_[LR]/.test(role)?'head':/eye_|brow|mouth|nose/.test(role)?'face':'body';
  const clipBy=role==='neck_shadow'?'body_inner':/^mouth_(tongue|teeth)$/.test(role)?'mouth_cavity':
    /^eye_[LR]_(iris|highlight|pupil)$/.test(role)?role.slice(0,6)+'sclera':undefined;
  let pivot:Point=[(bounds.x+bounds.w*.5)/size,(bounds.y+bounds.h*.12)/size];
  if(role==='body_inner') pivot=marks.bodyPivot;
  if(role==='face_base') pivot=marks.headPivot;
  if(/^arm_/.test(role)) pivot=role==='arm_L'?marks.shoulderL:marks.shoulderR;
  return {id,name:id,role,group,src:partUrl(projectId,id),bounds,pivot,zIndex,meshCols:role==='body_inner'?16:8,
    meshRows:role==='body_inner'?36:physicsChain.startsWith('hair')?18:8,visible:true,opacity:1,clipBy,
    physicsChain,physicsWeight:physicsChain==='none'?0:1};
}
function splitLayer(img:RgbaImage,spec:Nb3LayerSpec) {
  if(spec.splitComponents) return splitConnectedComponents(img,32).map((image,i)=>({id:'accessory_'+(i+1),role:spec.role,image}));
  if(!spec.splitLeftRight) return [{id:spec.role,role:spec.role,image:img}];
  // Measure the valley in the occupied area, including for off-center portraits.
  const bounds=computeTightBounds(img), split=bounds.x+findLeftRightSplitX(cropRgba(img,bounds));
  return (['R','L'] as const).map(side=>{
    const role=spec.role.replace(/_([LR])(?=_|$)/,'_'+side) as RigPartRole;
    const image=blank(img.width,img.height);
    for(let y=bounds.y;y<bounds.y+bounds.h;y++) {
      const x0=side==='R'?bounds.x:split, x1=side==='R'?split:bounds.x+bounds.w;
      const p=(y*img.width+x0)*4;
      img.data.copy(image.data,p,p,p+(x1-x0)*4);
    }
    return {id:role,role,image};
  });
}
export function clippedImage(img:RgbaImage,b:PartBounds,mask:RgbaImage,mb:PartBounds) {
  const data=Buffer.from(img.data);
  for(let y=0;y<b.h;y++) for(let x=0;x<b.w;x++) {
    const mx=x+b.x-mb.x,my=y+b.y-mb.y,p=(y*b.w+x)*4+3;
    const alpha=mx<0 || mx>=mb.w || my<0 || my>=mb.h?0:mask.data[(my*mb.w+mx)*4+3];
    data[p]=Math.round(data[p]*alpha/255);
  }
  return {...img,data};
}
export async function compileRig(id:string,exportPsd=false) {
  const project=await getProject(id),plan=project.plan;
  if(!plan || !plan.tasks.length || plan.tasks.some(t=>t.status!=='done' || t.outputFiles.length!==t.layerSpecs.length)) throw badRequest('Finish split tasks before compilation');
  const size=plan.canvasSize,units:ZUnit[]=[],warnings:string[]=[];
  let openMouthGuideUrl:string|undefined;
  for(const task of plan.tasks) {
    if(task.guideOnly) {
      if(task.id==='open_mouth') openMouthGuideUrl=projectUrl(id,task.outputFiles[0]);
      continue;
    }
    for(const [i,spec] of task.layerSpecs.entries()) {
      const img=defringeAlpha(await pasteCropToCanvas(await readRgba(projectPath(id,task.outputFiles[i])),task.cropBox,size));
      for(const part of splitLayer(img,spec)) {
        const bounds=computeTightBounds(part.image,8);
        if(!bounds.w) {warnings.push('Empty layer: '+part.id);continue;}
        units.push({...part,image:cropRgba(part.image,bounds),bounds,stratum:task.stratum,semanticKey:spec.semanticKey});
      }
    }
  }
  if(!units.length) throw badRequest('No nonempty rig layers');
  const [orig,seg,depth]=await Promise.all(['master_2k.png','stage0/part_seg.png','stage0/depth.png'].map(f=>readRgba(projectPath(id,f))));
  const {units:sorted,zOrderLog}=solveZOrderDag(units,seg,depth);
  const landmarks=rigLandmarks(sorted,size), raw=blank(size), rest=blank(size);
  const parts=sorted.map((u,i)=>partMetadata(id,u.id,u.role,u.bounds,size,i,landmarks));
  for(const u of units) if(restVisible(u.role)) alphaCompositeOver(raw,u.image,u.bounds.x,u.bounds.y);
  for(const [i,u] of sorted.entries()) {
    const part=parts[i],mask=sorted.find(other=>other.id===part.clipBy);
    if(part.clipBy && !mask) { warnings.push('Missing stencil '+part.clipBy+' for '+part.id);delete part.clipBy; }
    if(restVisible(u.role)) alphaCompositeOver(rest,mask?clippedImage(u.image,u.bounds,mask.image,mask.bounds):u.image,u.bounds.x,u.bounds.y);
    await atomicWrite(projectPath(id,'rig/parts',u.id+'.png'),encodePng(u.image));
  }
  const rawMae=computeQaMetrics(orig,raw).mae,final=computeQaMetrics(orig,rest);
  const heat='qa/overview_heatmap.png',composite='qa/rest_composite.png';
  await atomicWrite(projectPath(id,heat),encodePng(final.diffHeatmapImg));
  await atomicWrite(projectPath(id,composite),encodePng(rest));
  const rig:RigManifest={version:1,projectId:id,name:project.name,canvasWidth:size,canvasHeight:size,landmarks,parts,openMouthGuideUrl};
  const psdUrl=exportPsd?projectUrl(id,'export.psd'):undefined;
  if(exportPsd) await exportRigToPsd(id,rig);
  const passed=final.silhouetteIoU>=.93 && final.mae<=12;
  if(!passed) warnings.push('Rest composite exceeds silhouette or color error tolerance.');
  const qa:ForgeQaReport={layerCount:parts.length,silhouetteIoU:final.silhouetteIoU,rawMae,finalMae:final.mae,passed,warnings,
    overviewHeatmapUrl:projectUrl(id,heat),restCompositeUrl:projectUrl(id,composite),psdExportUrl:psdUrl,zOrderLog};
  const updated=await saveRig(id,rig);
  return {project:await saveProject({...updated,qa,psdUrl}),rig,qa};
}
