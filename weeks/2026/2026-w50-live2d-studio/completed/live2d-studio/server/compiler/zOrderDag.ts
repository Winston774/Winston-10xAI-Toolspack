import type { PartBounds, RigPartRole } from '../../shared/contracts.js';
import { classifySemantic, semanticIndex } from '../nb3/forgePlanner.js';
import type { RgbaImage } from './imageOps.js';

export interface ZUnit {
  id:string; role:RigPartRole; stratum:0|1|2; semanticKey:string;
  image:RgbaImage; bounds:PartBounds;
}
interface Edge {from:number;to:number;weight:number}
function cycle(edges:Edge[],remaining:Set<number>) {
  const visiting=new Set<number>(),finished=new Set<number>(),path:Edge[]=[];
  function walk(n:number):Edge[]|undefined {
    visiting.add(n);
    for(const edge of edges) {
      if(edge.from!==n || !remaining.has(edge.to) || finished.has(edge.to)) continue;
      if(visiting.has(edge.to)) {
        const start=path.findIndex(e=>e.from===edge.to);
        return [...path.slice(start<0?path.length:start),edge];
      }
      path.push(edge);
      const found=walk(edge.to);
      if(found) return found;
      path.pop();
    }
    visiting.delete(n);finished.add(n);
  }
  for(const n of remaining) if(!finished.has(n)) {const found=walk(n);if(found) return found;}
}
function depthMedian(unit:ZUnit,labels:Uint8Array,width:number,depth:RgbaImage) {
  const hist=new Uint32Array(256), key=semanticIndex(unit.semanticKey);
  let samples=0;
  for(let y=0;y<unit.bounds.h;y++) for(let x=0;x<unit.bounds.w;x++) {
    const p=(unit.bounds.y+y)*width+unit.bounds.x+x;
    if(unit.image.data[(y*unit.image.width+x)*4+3]>32 && labels[p]===key) {hist[depth.data[p*4]]++;samples++;}
  }
  if(!samples) return undefined;
  let sum=0;
  for(let k=0;k<256;k++) if((sum+=hist[k])>=samples/2) return k;
}
function anatomicalRank(role: RigPartRole): number | null {
  switch (role) {
    // Stratum 1 hard invariants
    case 'body_inner':
    case 'neck_chest':
      return 10;
    case 'neck_shadow':
      return 11;
    case 'topwear_base':
      return 20;
    case 'topwear_detail':
      return 21;
    // Stratum 2 hard head/face/hair invariants
    case 'ear_L':
    case 'ear_R':
      return 100;
    case 'face_base':
      return 110;
    case 'nose':
    case 'eye_L_sclera':
    case 'eye_R_sclera':
    case 'mouth_cavity':
      return 120;
    case 'eye_L_iris':
    case 'eye_R_iris':
    case 'mouth_tongue':
    case 'mouth_teeth':
      return 130;
    case 'eye_L_pupil':
    case 'eye_R_pupil':
    case 'eye_L_highlight':
    case 'eye_R_highlight':
    case 'eye_L_lashes_lower':
    case 'eye_R_lashes_lower':
    case 'mouth_open':
    case 'mouth_closed':
      return 140;
    case 'eye_L_lashes_upper':
    case 'eye_R_lashes_upper':
    case 'eye_L_closed':
    case 'eye_R_closed':
    case 'brow_L':
    case 'brow_R':
      return 150;
    case 'hair_crown':
    case 'hair_side_L':
    case 'hair_side_R':
    case 'hair_bangs_sides':
    case 'hair_bangs_center':
    case 'ahoge':
      return 160;
    case 'headwear':
      return 170;
    default:
      return null;
  }
}

export function solveZOrderDag<T extends ZUnit>(units:T[],seg:RgbaImage,depth:RgbaImage) {
  const labels=classifySemantic(seg), medians=units.map(u=>depthMedian(u,labels,seg.width,depth));
  const zOrderLog:string[]=[], sorted:T[]=[];
  for(const stratum of [0,1,2]) {
    const remaining=new Set(units.map((_,i)=>i).filter(i=>units[i].stratum===stratum));
    const edges:Edge[]=[];
    for(const i of remaining) for(const j of remaining) {
      if(j<=i) continue;
      const a=units[i],b=units[j],ab=a.bounds,bb=b.bounds;
      const ra=anatomicalRank(a.role), rb=anatomicalRank(b.role);
      // Enforce strict anatomical Live2D invariants within the same anatomical band (e.g. face_base < eyes/brows/mouth < front_hair)
      if (ra !== null && rb !== null && ra !== rb) {
        const sameFamily =
          (ra >= 100 && rb >= 100) ||
          (ra >= 10 && ra <= 11 && rb >= 10 && rb <= 11) ||
          (ra >= 20 && ra <= 21 && rb >= 20 && rb <= 21);
        if (sameFamily) {
          const from = ra < rb ? i : j;
          const to = ra < rb ? j : i;
          edges.push({ from, to, weight: 10 });
          continue;
        }
      }
      const ak=semanticIndex(a.semanticKey),bk=semanticIndex(b.semanticKey);
      // Internal face and garment details share one semantic/depth surface.
      // Preserve their incoming back-to-front layer-spec order with an explicit edge so other edges can't invert them.
      if(ak===bk) {
        edges.push({ from: i, to: j, weight: 0.5 });
        continue;
      }
      let overlap=0,votes=0;
      for(let y=Math.max(ab.y,bb.y);y<Math.min(ab.y+ab.h,bb.y+bb.h);y++)
        for(let x=Math.max(ab.x,bb.x);x<Math.min(ab.x+ab.w,bb.x+bb.w);x++) {
          if(a.image.data[((y-ab.y)*ab.w+x-ab.x)*4+3]<32 || b.image.data[((y-bb.y)*bb.w+x-bb.x)*4+3]<32) continue;
          const key=labels[y*seg.width+x];overlap++;
          votes+=Number(key===bk)-Number(key===ak);
        }
      if(!overlap) continue;
      const da=medians[i],db=medians[j];
      const difference=da===undefined || db===undefined?0:db-da;
      const strength=Math.abs(votes)/overlap;
      const useVotes=strength>=.05;
      const direction=useVotes?votes:difference;
      if(!direction) continue;
      const from=direction>0?i:j,to=direction>0?j:i;
      edges.push({from,to,weight:useVotes?1+strength:Math.abs(difference)/255});
      zOrderLog.push(units[from].id+' < '+units[to].id+' ('+(useVotes?'semantic votes '+votes:'median depth '+difference)+')');
    }
    while(remaining.size) {
      const next=[...remaining].find(i=>!edges.some(e=>e.to===i && remaining.has(e.from)));
      if(next!==undefined) {sorted.push(units[next]);remaining.delete(next);continue;}
      const ring=cycle(edges,remaining);
      if(!ring) throw Error('Inconsistent ordering graph');
      const weakest=ring.reduce((a,b)=>a.weight<=b.weight?a:b);
      edges.splice(edges.indexOf(weakest),1);
      zOrderLog.push('Cycle: removed '+units[weakest.from].id+' < '+units[weakest.to].id+' (weight '+weakest.weight.toFixed(3)+')');
    }
  }
  zOrderLog.push('Back to front: '+sorted.map(u=>u.id).join(', '));
  return {units:sorted,zOrderLog};
}
