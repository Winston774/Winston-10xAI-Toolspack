import sharp from 'sharp';
import { PNG } from 'pngjs';
import { readFile, writeFile } from 'node:fs/promises';
import type { PartBounds } from '../../shared/contracts.js';

export interface RgbaImage { width: number; height: number; data: Buffer }
export type CropBox = [number, number, number, number];
export const blank = (width: number, height = width): RgbaImage => ({ width,height,data:Buffer.alloc(width*height*4) });
export async function readRgba(filePath: string): Promise<RgbaImage> {
  return PNG.sync.read(await readFile(filePath));
}
export const encodePng = (img: RgbaImage) => PNG.sync.write(img as PNG);
export const writeRgba = (file: string, img: RgbaImage) => writeFile(file,encodePng(img));
export const normalizeToSquareRgba = (buf: Buffer, size: number) => sharp(buf).rotate().toColourspace('srgb').ensureAlpha()
  .resize(size,size,{fit:'contain',background:{r:0,g:0,b:0,alpha:0}}).png().toBuffer();

// An opaque neighbor estimates the original ink color. Preserve translucent artwork
// unless its RGB actually matches a dark or white matte blended with that ink.
export function defringeAlpha(img: RgbaImage, threshold = 8): RgbaImage {
  const {width,height} = img, data = Buffer.from(img.data);
  for (let p = 0; p < data.length; p += 4) {
    const a = data[p+3];
    if (a < threshold) { if (a || data[p] || data[p+1] || data[p+2]) data.fill(0,p,p+4); continue; }
    if (a >= 245) continue;
    const x = (p>>>2)%width, y = Math.floor((p>>>2)/width);
    let best = p;
    for (let j=Math.max(0,y-1); j<=Math.min(height-1,y+1); j++) {
      for (let i=Math.max(0,x-1); i<=Math.min(width-1,x+1); i++) {
        const q = (width*j+i)*4;
        if (img.data[q+3]>img.data[best+3]) best=q;
      }
    }
    if (img.data[best+3]<245) continue;
    for (const matte of [0,255]) {
      let error=0;
      for (let c=0;c<3;c++) error+=Math.abs(data[p+c]-(img.data[best+c]*a+matte*(255-a))/255);
      if (error<45) { img.data.copy(data,p,best,best+3); break; }
    }
  }
  return {width,height,data};
}
export async function pasteCropToCanvas(img: RgbaImage, box: CropBox|null, size: number) {
  const [x,y,right,bottom]=box??[0,0,size,size], w=right-x, h=bottom-y;
  if(x<0 || y<0 || right>size || bottom>size || w<=0 || h<=0) throw Error('Invalid crop');
  const data = img.width===w && img.height===h ? img.data : await sharp(img.data,{raw:{width:img.width,height:img.height,channels:4}})
    .resize(w,h,{fit:'fill',kernel:'lanczos3'}).raw().toBuffer();
  if(w===size && h===size) return {width:size,height:size,data};
  const out=blank(size);
  for(let j=0;j<h;j++) data.copy(out.data,((y+j)*size+x)*4,j*w*4,(j+1)*w*4);
  return out;
}
export function findLeftRightSplitX(img: RgbaImage) {
  const counts=new Float64Array(img.width);
  for(let p=3;p<img.data.length;p+=4) counts[(p>>>2)%img.width]+=img.data[p];
  let best=Math.floor(img.width/2);
  for(let x=Math.ceil(img.width*.25);x<img.width*.75;x++)
    if(counts[x]<counts[best] || (counts[x]===counts[best] && Math.abs(x-img.width/2)<Math.abs(best-img.width/2))) best=x;
  return best;
}
// Queue storage is reused. The callback consumes its pixel view synchronously.
export function visitComponents(labels: Uint8Array, width: number, visit:(key:number,pixels:Int32Array,b:PartBounds)=>void) {
  const seen=new Uint8Array(labels.length), queue=new Int32Array(labels.length);
  for(let start=0;start<labels.length;start++) {
    const key=labels[start];
    if(!key || seen[start]) continue;
    let end=1, left=width, top=labels.length/width, right=0, bottom=0;
    queue[0]=start; seen[start]=1;
    function enqueue(i:number) {
      if(!seen[i] && labels[i]===key) {seen[i]=1; queue[end++]=i;}
    }
    for(let n=0;n<end;n++) {
      const i=queue[n], x=i%width, y=Math.floor(i/width);
      left=Math.min(left,x); right=Math.max(right,x); top=Math.min(top,y); bottom=Math.max(bottom,y);
      if(x) enqueue(i-1);
      if(x+1<width) enqueue(i+1);
      if(i>=width) enqueue(i-width);
      if(i+width<labels.length) enqueue(i+width);
    }
    visit(key,queue.subarray(0,end),{x:left,y:top,w:right-left+1,h:bottom-top+1});
  }
}
export function splitConnectedComponents(img:RgbaImage,minArea=16) {
  const mask=new Uint8Array(img.width*img.height), result:RgbaImage[]=[];
  for(let i=0;i<mask.length;i++) mask[i]=Number(img.data[i*4+3]>0);
  visitComponents(mask,img.width,(_,pixels)=>{
    if(pixels.length<minArea) return;
    const out=blank(img.width,img.height);
    for(const i of pixels) img.data.copy(out.data,i*4,i*4,i*4+4);
    result.push(out);
  });
  return result;
}
export function computeTightBounds(img:RgbaImage,padPx=0): PartBounds {
  let l=img.width,r=-1,t=img.height,b=-1;
  for(let p=3;p<img.data.length;p+=4) if(img.data[p]) {
    const x=(p>>>2)%img.width,y=Math.floor((p>>>2)/img.width);
    l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
  }
  if(r<l) return {x:0,y:0,w:0,h:0};
  l=Math.max(0,l-padPx);t=Math.max(0,t-padPx);
  return {x:l,y:t,w:Math.min(img.width,r+1+padPx)-l,h:Math.min(img.height,b+1+padPx)-t};
}
export function cropRgba(img:RgbaImage,{x,y,w,h}:PartBounds) {
  const out=blank(w,h);
  for(let j=0;j<h;j++) {
    const p=((y+j)*img.width+x)*4;
    img.data.copy(out.data,j*w*4,p,p+w*4);
  }
  return out;
}
export function alphaCompositeOver(dst:RgbaImage,src:RgbaImage,x=0,y=0,opacity=1) {
  for(let j=0;j<src.height;j++) for(let i=0;i<src.width;i++) {
    const p=(j*src.width+i)*4,q=((y+j)*dst.width+x+i)*4;
    const sa=src.data[p+3]/255*opacity;
    if(!sa) continue;
    const da=dst.data[q+3]/255*(1-sa),a=sa+da;
    for(let c=0;c<3;c++) dst.data[q+c]=Math.round((src.data[p+c]*sa+dst.data[q+c]*da)/a);
    dst.data[q+3]=Math.round(a*255);
  }
  return dst;
}
export function computeQaMetrics(orig:RgbaImage,composite:RgbaImage) {
  if(orig.width!==composite.width || orig.height!==composite.height) throw Error('QA dimensions differ');
  const heat=blank(orig.width,orig.height);
  let union=0,intersection=0,error=0;
  for(let p=0;p<orig.data.length;p+=4) {
    const a=orig.data[p+3],b=composite.data[p+3];
    if(a>=16 || b>=16) union++;
    if(a>=16 && b>=16) intersection++;
    let diff=Math.abs(a-b);
    for(let c=0;c<3;c++) diff+=Math.abs(orig.data[p+c]*a-composite.data[p+c]*b)/255;
    error+=diff;heat.data[p]=Math.min(255,Math.round(diff));heat.data[p+3]=255;
  }
  return {silhouetteIoU:union?intersection/union:1,mae:error/orig.data.length,diffHeatmapImg:heat};
}
