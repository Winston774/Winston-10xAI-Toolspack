import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readPsd } from 'ag-psd';
import sharp from 'sharp';
import { NB3_SEMANTIC_PALETTE as palette } from '../../shared/nb3Prompts.js';
import { ensureDemoProject, getRig, projectPath, saveProject, atomicWrite } from '../storage/projectStore.js';
import { blank, computeQaMetrics, computeTightBounds, encodePng, findLeftRightSplitX, readRgba } from '../compiler/imageOps.js';
import { solveZOrderDag, type ZUnit } from '../compiler/zOrderDag.js';
import { compileRig } from '../compiler/rigCompiler.js';
import { exportRigToPsd } from '../compiler/psdExporter.js';
import { requestImages } from '../nb3/nb3Client.js';

describe('Forge compiler',()=>{
  let tmp:string;
  beforeAll(async()=>{
    tmp=await mkdtemp(path.join(os.tmpdir(),'banana-wp1-'));
    vi.spyOn(process,'cwd').mockReturnValue(tmp);
    await ensureDemoProject();
  },60_000);
  afterAll(async()=>{vi.restoreAllMocks();if(tmp) await rm(tmp,{recursive:true,force:true});});
  it('builds an immediately usable layered Lumina rig on the 1024px canvas',async()=>{
    const rig=await getRig('demo-lumina');
    expect(rig).toMatchObject({version:1,canvasWidth:1024,canvasHeight:1024,name:'Lumina · 示範角色'});
    expect(new Set(rig.parts.map(p=>p.id)).size).toBe(rig.parts.length);
    expect(rig.parts.length).toBeGreaterThanOrEqual(32);
    for(const part of rig.parts) {
      const img=await readRgba(projectPath(rig.projectId,'rig/parts',part.id+'.png'));
      expect([img.width,img.height]).toEqual([part.bounds.w,part.bounds.h]);
      expect(computeTightBounds(img).w).toBeGreaterThan(0);
      expect(part.pivot.every(n=>n>=0 && n<=1)).toBe(true);
      if(part.clipBy) expect(rig.parts.some(mask=>mask.id===part.clipBy)).toBe(true);
    }
    expect(rig.parts.find(p=>p.id==='body_inner')).toMatchObject({meshCols:16,meshRows:36});
    expect((await sharp(projectPath(rig.projectId,'master_2k.png')).metadata()).width).toBe(2048);
    expect((await sharp(projectPath(rig.projectId,'thumbnail.png')).metadata()).hasAlpha).toBe(true);
  },30_000);
  it('splits paired eyes at the transparent column valley',()=>{
    const img=blank(80,15);
    for(let x=12;x<68;x++) if(x!==44) for(let y=3;y<=11;y++) img.data[(y*80+x)*4+3]=255;
    expect(findLeftRightSplitX(img)).toBe(44);
    img.data.fill(0);
    for(let x=15;x<65;x++) if(x<32 || x>=48) img.data[(7*80+x)*4+3]=255;
    expect(findLeftRightSplitX(img)).toBe(40);
  });
  it('removes the weakest edge on an actual three-way semantic cycle and preserves strata',()=>{
    const seg=blank(6,1),depth=blank(6,1);
    const colors=['front_hair','front_hair','topwear','headwear','headwear','topwear'];
    colors.forEach((key,i)=>seg.data.set([...palette.find(p=>p.id===key)!.rgb,255],i*4));
    function unit(id:string,key:string,columns:number[],stratum:0|1|2=2):ZUnit {
      const image=blank(6,1);
      for(const x of columns) image.data[x*4+3]=255;
      return {id,role:'accessory',semanticKey:key,stratum,image,bounds:{x:0,y:0,w:6,h:1}};
    }
    const a=unit('a','topwear',[0,1,2,5]),b=unit('b','front_hair',[0,1,2,3,4]),c=unit('c','headwear',[3,4,5]);
    const order=solveZOrderDag([a,c,b,unit('body','face',[0],1),unit('back','back_hair',[0],0)],seg,depth);
    expect(order.units.map(u=>u.id)).toEqual(['back','body','b','c','a']);
    expect(order.zOrderLog.join('\n')).toContain('Cycle: removed a < b');
  });
  it('gives identical buffers a perfect silhouette score and zero pixel error',()=>{
    const img=blank(32);
    img.data.set([231,99,127,180],40);
    expect(computeQaMetrics(img,{...img,data:Buffer.from(img.data)})).toMatchObject({silhouetteIoU:1,mae:0});
  });
  it('writes a layered PSD with named groups, individual parts and a composite',async()=>{
    const id='demo-lumina',rig=await getRig(id),buffer=await exportRigToPsd(id,rig);
    expect(buffer.toString('ascii',0,4)).toBe('8BPS');
    expect(await readFile(projectPath(id,'export.psd'))).toEqual(buffer);
    const psd=readPsd(buffer,{skipLayerImageData:true,skipCompositeImageData:true,skipThumbnail:true});
    expect(psd.width).toBe(1024);
    expect(psd.children?.flatMap(g=>g.children??[]).map(l=>l.name)).toEqual(rig.parts.map(p=>p.name));
  },30_000);
  it('registers a cropped eye layer and writes separate anatomical L/R parts and QA',async()=>{
    const id='crop-test',crop=blank(8);
    crop.data.set([255,255,255,255],(3*8+2)*4);crop.data.set([255,255,255,255],(3*8+6)*4);
    const full=blank(16);
    full.data.set([255,255,255,255],(7*16+6)*4);full.data.set([255,255,255,255],(7*16+10)*4);
    const output='split_layers/eyes_layer_01.png';
    await saveProject({id,name:id,createdAt:'test',updatedAt:'test',stage0Maps:{},hasRig:false,plan:{projectId:id,tier:'standard',
      canvasSize:16,createdAt:'test',semanticPixelCounts:{},occlusion:{topwearPx:0,occlPx:0,occlRatio:0,majorComponents:0,occluders:[],triggered2Hop:false},
      tasks:[{id:'eyes',label:'eyes',semanticKey:'face',stratum:2,imageSize:'1K',cropBox:[4,4,12,12],singleOutput:true,guideOnly:false,
        inputMode:'standard',layerSpecs:[{name:'sclera',role:'eye_R_sclera',semanticKey:'face',allowAnchor:false,splitLeftRight:true}],
        prompt:'eyes',status:'done',outputFiles:[output]}]}});
    for(const f of ['master_2k.png','stage0/part_seg.png','stage0/depth.png',output]) await atomicWrite(projectPath(id,f),encodePng(f===output?crop:full));
    const {rig,qa}=await compileRig(id,true);
    expect(rig.parts.map(p=>p.id)).toEqual(['eye_R_sclera','eye_L_sclera']);
    expect(qa).toMatchObject({layerCount:2,silhouetteIoU:1,finalMae:0,rawMae:0,passed:true});
    expect((await readRgba(projectPath(id,'qa/rest_composite.png'))).data).toEqual(full.data);
  });
  it('deduplicates Interactions images and targets individual layers on fallback',async()=>{
    const first=blank(2),second=blank(2);second.data.fill(255);
    const [a,b]=[first,second].map(img=>encodePng(img).toString('base64'));
    const image=(data:string)=>({type:'image',mime_type:'image/png',data});
    const reply=(data:string)=>Response.json({candidates:[{content:{parts:[{inline_data:{data,mime_type:'image/png'}}]}}]});
    const fetchMock=vi.spyOn(globalThis,'fetch');
    try {
      fetchMock.mockResolvedValueOnce(Response.json({steps:[{content:[image(a),image(b)]},{content:[image(b)]}]}));
      const config={apiKey:'fixture',baseUrl:'http://localhost',transport:'auto' as const};
      const request={prompt:'Extract',layerNames:['face','ears']};
      expect((await requestImages(config,request)).map(x=>x.toString('base64'))).toEqual([a,b]);
      fetchMock.mockResolvedValueOnce(new Response('unknown endpoint',{status:404}))
        .mockResolvedValueOnce(reply(a)).mockResolvedValueOnce(reply(a)).mockResolvedValueOnce(reply(b));
      expect((await requestImages(config,request)).map(x=>x.toString('base64'))).toEqual([a,b]);
      expect(String(fetchMock.mock.calls.at(-1)?.[1]?.body)).toContain('ears');
    } finally {fetchMock.mockRestore();}
  });
});

