import sharp from 'sharp';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_NB3_API_CONFIG } from '../../shared/defaults.js';
import { buildSingleLayerRerollPrompt } from '../../shared/nb3Prompts.js';
import type { Nb3ApiConfig } from '../../shared/contracts.js';
import { badRequest } from '../storage/projectStore.js';

interface ImageRequest {
  prompt: string;
  inputs?: Buffer[];
  imageSize?: '1K'|'2K';
  layerNames?: string[];
}
interface Content {
  type?: string; data?: string; mime_type?: string; mimeType?: string;
  inlineData?: Content; inline_data?: Content;
}
interface Reply {
  steps?: {content?:Content[]}[];
  candidates?: {content?:{parts?:Content[]}}[];
}
function extractApiErrorMessage(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; status?: string } };
    const msg = parsed?.error?.message?.trim();
    if (msg) return msg.slice(0, 420);
  } catch {
    /* raw text fallback */
  }
  return raw.replace(/\s+/g, ' ').trim().slice(0, 300);
}
function parseRetryDelayMs(response: Response, detail: string, attempt: number): number | null {
  if (/limit:\s*0\b|billing|free.?tier/i.test(detail)) return null;
  const header = response.headers.get('retry-after');
  if (header) {
    const sec = Number(header);
    if (Number.isFinite(sec) && sec > 0) return Math.min(15_000, Math.round(sec * 1000));
  }
  const m = detail.match(/retry in\s+([\d.]+)s/i);
  if (m) {
    const sec = Number(m[1]);
    if (Number.isFinite(sec) && sec > 0) return Math.min(15_000, Math.round(sec * 1000));
  }
  return 1500 * 2 ** attempt;
}
class HttpError extends Error {
  readonly status: number;
  constructor(readonly code: number, readonly detail: string) {
    const summary = extractApiErrorMessage(detail);
    super(summary ? `NB3 HTTP ${code}: ${summary}` : `NB3 HTTP ${code}`);
    this.status = code === 429 ? 429 : code >= 400 && code < 500 ? code : 502;
  }
}
async function post(url:string, headers:Record<string,string>, body:unknown):Promise<Reply> {
  const payload=JSON.stringify(body);
  for(let attempt=0;;attempt++) {
    const response=await fetch(url,{method:'POST',headers,body:payload,signal:AbortSignal.timeout(240_000),redirect:'error'});
    if(response.ok) return await response.json() as Reply;
    const rawDetail = (await response.text()).slice(0, 2000);
    if(attempt<2 && (response.status===429 || response.status===503)) {
      const delayMs = parseRetryDelayMs(response, rawDetail, attempt);
      if (delayMs !== null) {
        await sleep(delayMs);
        continue;
      }
    }
    throw new HttpError(response.status, rawDetail);
  }
}
async function images(parts:Content[],dedupe:boolean):Promise<Buffer[]> {
  const seen=new Set<string>(), out:Buffer[]=[];
  for(const part of parts) {
    const image=part.inlineData??part.inline_data??part;
    const mime = (image.mimeType ?? image.mime_type ?? '').toLowerCase();
    if(!image.data || (part===image && part.type!=='image' && !mime.startsWith('image/'))) continue;
    const encoded=image.data.replace(/^data:image\/[a-z0-9.+-]+;base64,/i,'').replace(/\s/g,'');
    if(dedupe && seen.has(encoded)) continue;
    const buf=Buffer.from(encoded,'base64');
    const isPng = buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const normalized = isPng ? buf : await sharp(buf).ensureAlpha().png().toBuffer().catch(() => null);
    if(!normalized) continue;
    seen.add(encoded);
    out.push(normalized);
  }
  return out;
}
function incompatible(e:unknown) {
  return e instanceof HttpError && (e.code===404 || e.code===501 || (e.code===400 &&
    /unsupported|not supported|unknown (field|name|endpoint)|unrecognized|not implemented|response_format|generation_config|thinking_level/i.test(e.detail)));
}
export async function requestImages(config:Partial<Nb3ApiConfig>|undefined, req:ImageRequest):Promise<Buffer[]> {
  const cfg={...DEFAULT_NB3_API_CONFIG,...config}, base=cfg.baseUrl.replace(/\/+$/,'');
  if(!cfg.apiKey) throw badRequest('NB3 API key required');
  const headers={'x-goog-api-key':cfg.apiKey,'Content-Type':'application/json'};
  const inputs=(req.inputs??[]).map(buf=>buf.toString('base64')), count=req.layerNames?.length || 1;
  function checked(result:Buffer[]) {
    if(result.length!==count) throw Error('NB3 returned '+result.length+' PNGs, expected '+count);
    return result;
  }
  if(cfg.transport!=='generateContent') {
    try {
      const reply=await post(base+'/interactions',{...headers,'Api-Revision':cfg.apiRevision||'2026-05-20'},{
        model:cfg.model,input:[...inputs.map(data=>({type:'image',mime_type:'image/png',data})),{type:'text',text:req.prompt}],
        generation_config:{thinking_level:'high'},response_format:{type:'image',aspect_ratio:'1:1',mime_type:'image/png',image_size:req.imageSize??'2K'},
      });
      return checked(await images(reply.steps?.flatMap(s=>s.content??[])??[],true));
    } catch(e) { if(cfg.transport!=='auto' || !incompatible(e)) throw e; }
  }
  async function generate(prompt:string) {
    const endpoint = base+'/models/'+encodeURIComponent(cfg.model)+':generateContent';
    const contents = [{role:'user',parts:[...inputs.map(data=>({inlineData:{mimeType:'image/png',data}})),{text:prompt}]}];
    let reply: Reply;
    try {
      reply = await post(endpoint, headers, {
        contents,
        generationConfig:{responseModalities:['IMAGE'],response_format:{background:'transparent',mime_type:'image/png'}},
      });
    } catch (e) {
      if (e instanceof HttpError && e.code === 400 && /response_format/i.test(e.detail)) {
        reply = await post(endpoint, headers, {
          contents,
          generationConfig:{responseModalities:['IMAGE']},
        });
      } else {
        throw e;
      }
    }
    return images(reply.candidates?.[0]?.content?.parts??[],false);
  }
  const result=await generate(req.prompt);
  if(result.length===1 && count>1) {
    const layers=[];
    for(const name of req.layerNames!) {
      const one=await generate(buildSingleLayerRerollPrompt(name,req.prompt,''));
      if(one.length!==1) throw Error('Expected one PNG for '+name);
      layers.push(one[0]);
    }
    return layers;
  }
  return checked(result);
}
