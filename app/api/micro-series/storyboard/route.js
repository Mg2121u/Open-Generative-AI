import { NextResponse } from "next/server";
import { authenticate } from "../../../../lib/creator-studio/server";

export const runtime="nodejs";
export const maxDuration=30;
const reply=(data,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"no-store"}});
const idOK=x=>typeof x==="string"&&/^[a-f0-9]{32}$/.test(x);
const imageOK=x=>typeof x==="string"&&x.length<=1850000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(x);

function configuration(){
 const endpoint=process.env.PRIVATE_GPU_ENDPOINT,token=process.env.PRIVATE_GPU_TOKEN;
 if(!endpoint||!token)return null;
 try{const u=new URL(endpoint);if(u.protocol!=="https:"||u.username||u.password||u.port||u.pathname!=="/"||u.search||u.hash)return null;return {base:u.origin,token}}catch{return null}
}
async function requestWorker(c,path,options={}){
 return fetch(c.base+path,{...options,headers:{Authorization:"Bearer "+c.token,"Content-Type":"application/json",...options.headers},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(18000)});
}
async function readiness(c){
 const r=await requestWorker(c,"/readyz");if(!r.ok)return false;
 const m=await requestWorker(c,"/model-info");if(!m.ok)return false;
 const d=await m.json();return d.engine==="qwen-image-edit-2511"&&d.mode==="image-edit";
}
function checkedAsset(c,value,id){
 try{const u=new URL(value);
 // The existing ephemeral Qwen worker provides a signed same-gateway PNG.
 // Do not fetch arbitrary client-supplied URLs or follow redirects.
 if(u.origin!==c.base||u.pathname!=="/assets/"+id+".png"||u.username||u.password||u.hash)return null;
 if(!/^\d+$/.test(u.searchParams.get("expires")||"")||!/^[a-f0-9]{64}$/.test(u.searchParams.get("sig")||""))return null;
 return u.href;
 }catch{return null}
}
export async function POST(req){
 const a=authenticate(req);if(!a.ok)return reply({error:a.error},a.status);
 const c=configuration();if(!c)return reply({error:"Qwen GPU connection not configured on this preview branch."},503);
 let x;try{x=await req.json()}catch{return reply({error:"Invalid JSON"},400)}
 if(!x||typeof x.prompt!=="string"||x.prompt.trim().length<3||x.prompt.length>2600||!imageOK(x.identity)|| (x.scenery&&!imageOK(x.scenery)))return reply({error:"A compact cast identity JPEG and a scene prompt are required."},422);
 try{if(!await readiness(c))return reply({error:"Qwen image worker is not ready. No job submitted."},503)}catch{return reply({error:"Qwen worker unavailable. No job submitted."},503)}
 try{
  const r=await requestWorker(c,"/jobs",{method:"POST",body:JSON.stringify({character:"Aria",mode:"image",prompt:x.prompt,reference_images:{identity:x.identity,...(x.scenery?{scenery:x.scenery}:{})},placement:"foreground_floor",aspect_ratio:"9:16"})});
  const d=await r.json().catch(()=>({}));if(!r.ok)return reply({error:typeof d.detail==="string"?d.detail.slice(0,300):"Qwen submission HTTP "+r.status,uncertain:r.status>=500},r.status);
  if(!idOK(d.id))return reply({error:"Qwen did not return a usable job ID.",uncertain:true},502);
  return reply({id:d.id,status:"IN_QUEUE"},202);
 }catch{return reply({error:"Qwen submission outcome uncertain; inspect existing job before retrying.",uncertain:true},503)}
}
export async function GET(req){
 const a=authenticate(req);if(!a.ok)return reply({error:a.error},a.status);
 const c=configuration();if(!c)return reply({error:"Qwen GPU connection not configured on this preview branch."},503);
 const p=new URL(req.url).searchParams,id=p.get("id");
 try{
  if(p.get("health")==="1")return reply({ready:await readiness(c)});
  if(!idOK(id))return reply({error:"Invalid Qwen job ID"},400);
  const r=await requestWorker(c,"/jobs/"+id);
  if(!r.ok)return reply({error:r.status===404?"Qwen job not found. The instance may have restarted.":"Qwen status HTTP "+r.status},r.status);
  const d=await r.json();const status=String(d.status||"IN_QUEUE").toUpperCase();
  if(p.get("download")!=="1")return reply({status,error:d.error||null,download_ready:status==="COMPLETED"&&Array.isArray(d.assets)&&!!d.assets[0]});
  if(status!=="COMPLETED")return reply({error:"Storyboard not complete"},409);
  const url=checkedAsset(c,d.assets?.[0],id);if(!url)return reply({error:"This worker returned an unsupported asset origin. Configure private ephemeral image storage or use the existing studio to download the still."},502);
  const img=await fetch(url,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(18000)});
  if(!img.ok||!img.headers.get("content-type")?.startsWith("image/png"))return reply({error:"Qwen image unavailable"},502);
  if(Number(img.headers.get("content-length")||0)>12000000)return reply({error:"Qwen image too large"},413);
  const bytes=await img.arrayBuffer();if(bytes.byteLength>12000000)return reply({error:"Qwen image too large"},413);
  return new Response(bytes,{headers:{"Content-Type":"image/png","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }catch{return reply({error:"Qwen worker temporarily unavailable. Check the same job again."},503)}
}
