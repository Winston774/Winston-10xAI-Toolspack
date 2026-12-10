import { writePsdBuffer, type Layer } from 'ag-psd';
import type { RigManifest } from '../../shared/contracts.js';
import { atomicWrite, getRig, projectPath, validId } from '../storage/projectStore.js';
import { alphaCompositeOver, blank, readRgba, type RgbaImage } from './imageOps.js';
import { clippedImage, restVisible } from './rigCompiler.js';

const pixels=(img:RgbaImage)=>({width:img.width,height:img.height,data:new Uint8ClampedArray(img.data)});
export async function exportRigToPsd(id:string,manifest?:RigManifest) {
  const rig=manifest??await getRig(id);
  const parts=[...rig.parts].sort((a,b)=>a.zIndex-b.zIndex);
  const images=new Map<string,RgbaImage>();
  for(const part of parts) images.set(part.id,await readRgba(projectPath(id,'rig/parts',validId(part.id)+'.png')));
  const composite=blank(rig.canvasWidth,rig.canvasHeight),groups:Layer[]=[];
  for(const part of parts) {
    const img=images.get(part.id)!, b=part.bounds;
    const hidden=!part.visible || !restVisible(part.role);
    const layer:Layer={name:part.name,top:b.y,left:b.x,opacity:part.opacity,hidden,imageData:pixels(img)};
    const stencil=parts.find(p=>p.id===part.clipBy);
    let rendered=img;
    if(stencil) {
      const mask=images.get(stencil.id)!, grayscale=pixels(mask);
      for(let p=0;p<grayscale.data.length;p+=4) {
        const alpha=grayscale.data[p+3];
        grayscale.data.fill(alpha,p,p+3);grayscale.data[p+3]=255;
      }
      layer.mask={left:stencil.bounds.x,top:stencil.bounds.y,defaultColor:0,imageData:grayscale};
      rendered=clippedImage(img,b,mask,stencil.bounds);
    }
    if(!hidden) alphaCompositeOver(composite,rendered,b.x,b.y,part.opacity);
    // Start a new folder whenever the group changes to preserve interleaved Z order.
    if(groups.at(-1)?.name!==part.group) groups.push({name:part.group,children:[]});
    groups.at(-1)!.children!.push(layer);
  }
  const buffer=writePsdBuffer({width:rig.canvasWidth,height:rig.canvasHeight,imageData:pixels(composite),children:groups});
  await atomicWrite(projectPath(id,'export.psd'),buffer);
  return buffer;
}
