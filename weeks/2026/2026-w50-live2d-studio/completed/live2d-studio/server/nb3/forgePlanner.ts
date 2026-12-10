import { NB3_SEMANTIC_PALETTE as palette, NB3_SPLIT_COMMON_HEADER } from '../../shared/nb3Prompts.js';
import type { ForgePlan, ForgeQualityTier, Nb3LayerSpec, Nb3SplitTask, PartBounds, RigPartRole } from '../../shared/contracts.js';
import { readRgba, visitComponents, type CropBox, type RgbaImage } from '../compiler/imageOps.js';
import { badRequest, getProject, projectPath, saveProject } from '../storage/projectStore.js';

type Key=typeof palette[number]['id'];
export const semanticIndex=(key:string)=>palette.findIndex(color=>color.id===key);
export function classifySemantic(img:RgbaImage) {
  const labels=new Uint8Array(img.width*img.height);
  const cache=new Map<number,number>();
  for(let i=0;i<labels.length;i++) {
    const p=i*4;
    if(img.data[p+3]<16) continue;
    const r=img.data[p],g=img.data[p+1],b=img.data[p+2], color=(r<<16)|(g<<8)|b;
    let label=cache.get(color);
    if(label===undefined) {
      let best=Infinity;label=0;
      for(let k=0;k<palette.length;k++) {
        const rgb=palette[k].rgb, distance=(r-rgb[0])**2+(g-rgb[1])**2+(b-rgb[2])**2;
        if(distance<best) {best=distance;label=k;}
      }
      if(cache.size<65536) cache.set(color,label);
    }
    labels[i]=label;
  }
  return labels;
}
function union(boxes:PartBounds[]):PartBounds {
  const x=Math.min(...boxes.map(b=>b.x)), y=Math.min(...boxes.map(b=>b.y));
  return {x,y,w:Math.max(...boxes.map(b=>b.x+b.w))-x,h:Math.max(...boxes.map(b=>b.y+b.h))-y};
}
function square(b:PartBounds,size:number,padding=.15):CropBox {
  const side=Math.min(size,Math.ceil(Math.max(b.w,b.h)*(1+padding*2)));
  const x=Math.max(0,Math.min(size-side,Math.round(b.x+(b.w-side)/2)));
  const y=Math.max(0,Math.min(size-side,Math.round(b.y+(b.h-side)/2)));
  return [x,y,x+side,y+side];
}
function analyzeOcclusion(labels:Uint8Array,depth:RgbaImage,box:PartBounds|undefined) {
  const mask=new Uint8Array(labels.length), histogram=new Uint32Array(256);
  const topwear=semanticIndex('topwear'),size=depth.width;
  let topwearPx=0,occlPx=0,majorComponents=0;
  const occluders=new Set<string>();
  for(let i=0;i<labels.length;i++) if(labels[i]===topwear) {topwearPx++;histogram[depth.data[i*4]]++;}
  let median=0,sum=0;
  while(median<255 && sum+histogram[median]<topwearPx/2) sum+=histogram[median++];
  if(box) {
    const candidates=['arms_hands','sleeves_outer','front_hair','accessories'].map(semanticIndex);
    for(let y=box.y;y<box.y+box.h;y++) for(let x=box.x;x<box.x+box.w;x++) {
      const i=y*size+x,key=labels[i];
      if(candidates.includes(key) && depth.data[i*4]>median+6) mask[i]=key;
    }
    visitComponents(mask,size,(key,pixels)=>{
      if(pixels.length<Math.max(32,topwearPx*.003)) return;
      majorComponents++;occlPx+=pixels.length;occluders.add(palette[key].id);
    });
  }
  const occlRatio=occlPx/Math.max(1,occlPx+topwearPx);
  return {topwearPx,occlPx,occlRatio,majorComponents,occluders:[...occluders],triggered2Hop:majorComponents>0 && occlRatio>=.12};
}
export async function buildForgePlan(id:string,tier:ForgeQualityTier='standard'):Promise<ForgePlan> {
  if(tier!=='standard' && tier!=='pro') throw badRequest('Invalid tier');
  const project=await getProject(id);
  if(!project.stage0Maps.part_seg || !project.stage0Maps.depth) throw badRequest('Run part_seg and depth before planning');
  const [seg,depth,master]=await Promise.all(['stage0/part_seg.png','stage0/depth.png','master_2k.png'].map(f=>readRgba(projectPath(id,f))));
  const size=2048;
  if([seg,depth,master].some(img=>img.width!==size || img.height!==size)) throw Error('Expected registered 2048px inputs');
  const labels=classifySemantic(seg), counts:Record<string,number>={}, boxes:Partial<Record<Key,PartBounds>>={};
  const totals=new Uint32Array(palette.length);
  for(const k of labels) totals[k]++;
  palette.forEach((color,i)=>{counts[color.id]=totals[i];});
  const faceComps: Array<{ box: PartBounds; area: number }> = [];
  visitComponents(labels,size,(index,pixels,b)=>{
    if(pixels.length<Math.max(24,totals[index]*.0005)) return;
    const key=palette[index].id;
    if (key === 'face') {
      faceComps.push({ box: b, area: pixels.length });
      return;
    }
    const previous=boxes[key];
    boxes[key]=previous?union([previous,b]):b;
  });
  if (faceComps.length > 0) {
    // Pick the primary head/face component in the upper region so exposed legs/thighs colored warm peach never stretch head_box/eyes_box!
    const upperComps = faceComps.filter(c => (c.box.y + c.box.h * 0.5) < size * 0.65);
    const pool = upperComps.length > 0 ? upperComps : faceComps;
    pool.sort((a, b) => b.area - a.area);
    const mainFace = pool[0].box;
    const nearbyFace = pool
      .filter(c => {
        const cx = c.box.x + c.box.w * 0.5;
        const cy = c.box.y + c.box.h * 0.5;
        return (
          cx >= mainFace.x - mainFace.w * 0.35 &&
          cx <= mainFace.x + mainFace.w * 1.35 &&
          cy >= mainFace.y - mainFace.h * 0.25 &&
          cy <= mainFace.y + mainFace.h * 1.25
        );
      })
      .map(c => c.box);
    boxes.face = union([mainFace, ...nearbyFace]);
  }
  const face=boxes.face??{x:size*.25,y:size*.12,w:size*.5,h:size*.5};
  const head_box=square(face,size,.28);
  const eyes_box=square({x:face.x+face.w*.05,y:face.y+face.h*.24,w:face.w*.90,h:face.h*.36},size,.16);
  const front_hair_box=square(boxes.front_hair??face,size);
  const arms=[boxes.arms_hands,boxes.sleeves_outer].filter((b):b is PartBounds=>!!b);
  const arms_box=arms.length?square(union(arms),size):null;
  const headwear_box=square(boxes.headwear??face,size);
  const accessories_box=square(boxes.accessories??face,size);
  const occlusion=analyzeOcclusion(labels,depth,boxes.topwear);
  const pro=tier==='pro',tasks:Nb3SplitTask[]=[];
  const spec=(role:RigPartRole,key:Key,name:string=role,pair=false):Nb3LayerSpec=>({
    role,semanticKey:key,name,allowAnchor:false,splitLeftRight:pair,splitComponents:role==='accessory',
  });
  function task(id:string,key:Key,stratum:0|1|2,cropBox:CropBox|null,layerSpecs:Nb3LayerSpec[],instruction:string,options:Partial<Nb3SplitTask>={}) {
    const guideOnly=!!options.guideOnly;
    tasks.push({id,label:id.replaceAll('_',' '),semanticKey:key,stratum,cropBox,imageSize:cropBox?'1K':'2K',
      singleOutput:layerSpecs.length===1,guideOnly,inputMode:'standard',layerSpecs,status:'pending',outputFiles:[],
      prompt:[options.inputMode==='orig_only'?'Use the original art as your only spatial reference.':NB3_SPLIT_COMMON_HEADER,instruction,
        'Output in this exact order: '+layerSpecs.map((s,i)=>(i+1)+'. '+s.name).join(', ')].join('\n'),...options});
  }
  task('back_hair','back_hair',0,null,[spec('back_hair','back_hair')],'Extract the continuous back hair 2D illustration layer behind the head and shoulders.');
  const bodySpecs: Nb3LayerSpec[] = [spec('body_inner','neck_chest'), spec('neck_shadow','neck_chest')];
  if ((counts.lower_garment ?? 0) >= 800) bodySpecs.push(spec('lower_garment','lower_garment'));
  if ((counts.waist_belt ?? 0) >= 600) bodySpecs.push(spec('waist_belt','waist_belt'));
  task(
    'body',
    'neck_chest',
    1,
    null,
    bodySpecs,
    '2D anime VTuber animation layer extraction (keep all clothing fully intact): extract ONLY the visible neck column extending smoothly slightly behind the chin line for head-turn joint continuity, the separate soft chin cast shadow on the neck, and any lower-garment or waist-belt fabric if listed below.'
  );
  const peel=pro && occlusion.triggered2Hop;
  if(peel) task('topwear_peel_base','topwear',1,null,[spec('topwear_base','topwear')],'Reconstruct the complete front outer garment illustration cleanly behind overlapping hair or sleeves.',{guideOnly:true});
  task('topwear','topwear',1,null,[spec('topwear_base','topwear'),spec('topwear_detail','topwear')],'Separate the upper outer garment illustration and its front collar/trim details.'+(peel?' Use Image 4 as the garment reference guide.':''),peel?{dependsOn:'topwear_peel_base'}:{});
  task('arms','arms_hands',1,arms_box,[spec('arm_R','arms_hands','arms',true),spec('sleeve_R','sleeves_outer','sleeves',true)],'Separate the sleeves, forearms, wrists, and hands cleanly into paired left/right 2D animation layers; include both sides in each paired layer.');
  task('face','face',2,head_box,[spec('ear_R','face','ears',true),spec('face_base','face'),spec('nose','face'),spec('brow_R','face','eyebrows',true),spec('mouth_closed','face')],'Extract clean 2D anime facial animation layers: ears, smooth face skin base (with eyes, nose, brows and mouth separated onto their own layers), nose, eyebrows, and closed mouth.');
  const eyeRoles:RigPartRole[]=['eye_R_sclera','eye_R_iris',...(pro?['eye_R_pupil' as const]:[]),'eye_R_highlight','eye_R_lashes_lower','eye_R_lashes_upper'];
  task('eyes','face',2,eyes_box,eyeRoles.map(r=>spec(r,'face',r.slice(6),true)),'Ultra-zoomed paired eyes. Preserve both eyes in register on every layer. '+(pro?'Isolate pupils.':'Include pupils with irises.'));
  task('front_hair','front_hair',2,front_hair_box,[spec('hair_side_R','front_hair','side locks',true),spec('hair_bangs_center','front_hair'),spec('ahoge','front_hair')],'Separate side locks, bangs/crown and flyaway.');
  if(pro) {
    task('open_mouth','face',2,head_box,[spec('mouth_open','face','open mouth guide')],'Render the same aligned face with a natural open mouth, upper teeth and tongue.',{guideOnly:true,inputMode:'orig_only'});
    task('mouth','face',2,head_box,(['mouth_cavity','mouth_tongue','mouth_teeth','mouth_open'] as const).map(r=>spec(r,'face')),'Use Image 4 as the open-mouth guide. Separate the cavity, tongue, upper teeth and lip outline.',{dependsOn:'open_mouth'});
    if(boxes.headwear) task('headwear','headwear',2,headwear_box,[spec('headwear','headwear')],'Isolate head ornaments.');
    if(boxes.accessories) task('accessories','accessories',2,accessories_box,[spec('accessory','accessories')],'Extract all disconnected accessories.');
  }
  // Preserve any already-completed tasks whose cropBox and layer list did not change
  const prevById = new Map((project.plan?.tasks ?? []).map(t => [t.id, t]));
  for (const t of tasks) {
    const old = prevById.get(t.id);
    if (
      old &&
      old.status === 'done' &&
      old.outputFiles.length === t.layerSpecs.length &&
      JSON.stringify(old.cropBox) === JSON.stringify(t.cropBox) &&
      old.layerSpecs.map(s => s.name).join(',') === t.layerSpecs.map(s => s.name).join(',')
    ) {
      t.status = 'done';
      t.outputFiles = old.outputFiles;
      t.durationMs = old.durationMs;
    }
  }
  const plan:ForgePlan={projectId:id,tier,canvasSize:size,semanticPixelCounts:counts,occlusion,tasks,createdAt:new Date().toISOString()};
  await saveProject({...project,plan});
  return plan;
}
