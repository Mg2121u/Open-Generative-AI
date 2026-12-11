import {NextResponse} from "next/server";
import {authenticate} from "../../../../lib/creator-studio/server";
export const runtime="nodejs";
export const maxDuration=60;
const reply=(d,s=200)=>NextResponse.json(d,{status:s,headers:{"Cache-Control":"no-store"}});
const ROOT="https://api.wavespeed.ai/api/v3";
const validId=x=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
async function upload(key,file,name){
 const form=new FormData();form.append("file",file,name);
 const r=await fetch(ROOT+"/media/upload/binary",{method:"POST",headers:{Authorization:"Bearer "+key},body:form,signal:AbortSignal.timeout(12000)});
 const d=await r.json().catch(()=>({}));const url=d?.data?.download_url||d?.data?.url;
 if(!r.ok||typeof url!=="string"||!url.startsWith("https://"))throw Error("Media upload HTTP "+r.status);
 return url;
}
export async function POST(req){
 const auth=authenticate(req);if(!auth.ok)return reply({error:auth.error},auth.status);
 const key=process.env.WAVESPEED_API_KEY;if(!key)return reply({error:"WAVESPEED_API_KEY is not configured."},503);
 if(Number(req.headers.get("content-length")||0)>4000000)return reply({error:"Media exceeds 4 MB combined upload limit."},413);
 let x;try{x=await req.formData()}catch{return reply({error:"Invalid media upload"},400)}
 const v=x.get("video"),a=x.get("audio");
 if(x.get("confirm")!=="yes"||!(v instanceof File)||!(a instanceof File)||v.type!=="video/mp4"||!a.type.startsWith("audio/")||v.size+a.size>3800000||!v.size||!a.size)return reply({error:"Confirm paid processing and supply MP4 plus audio under 3.8 MB combined."},422);
 let video,audio;
 try{video=await upload(key,v,"shot.mp4");audio=await upload(key,a,"dialogue."+(a.type.includes("wav")?"wav":"mp3"))}catch{return reply({error:"Media upload failed; no lip-sync generation submitted."},502)}
 try{
  const r=await fetch(ROOT+"/sync/lipsync-2",{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify({video,audio,sync_mode:"silence"}),signal:AbortSignal.timeout(18000)});
  const d=await r.json().catch(()=>({}));const id=d?.data?.id||d.id;
  if(!r.ok||!validId(id))return reply({error:"Lip-sync submission not confirmed. Check WaveSpeed history before retrying.",uncertain:true},502);
  return reply({id,status:"IN_QUEUE"},202);
 }catch{return reply({error:"Lip-sync outcome uncertain; do not retry until checked.",uncertain:true},503)}
}
export async function GET(req){
 const a=authenticate(req);if(!a.ok)return reply({error:a.error},a.status);
 const key=process.env.WAVESPEED_API_KEY;if(!key)return reply({error:"WAVESPEED_API_KEY is not configured."},503);
 const id=new URL(req.url).searchParams.get("id");if(!validId(id))return reply({error:"Invalid job ID"},400);
 try{
  const r=await fetch(ROOT+"/predictions/"+encodeURIComponent(id)+"/result",{headers:{Authorization:"Bearer "+key},cache:"no-store",signal:AbortSignal.timeout(15000)});
  const d=await r.json().catch(()=>({}));if(!r.ok)return reply({error:"WaveSpeed status HTTP "+r.status},r.status);
  const p=d.data||d,state=String(p.status||"").toLowerCase();
  if(["failed","cancelled","timeout","deleted"].includes(state))return reply({status:"ERROR",error:"Lip-sync "+state});
  if(state!=="completed")return reply({status:state==="processing"?"IN_PROGRESS":"IN_QUEUE"});
  const url=typeof p.outputs?.[0]==="string"?p.outputs[0]:p.outputs?.[0]?.url;
  if(typeof url!=="string"||!url.startsWith("https://"))return reply({error:"Completed job has no video URL"},502);
  // Return the provider output; browser downloads it directly, without an SSRF proxy.
  return reply({status:"COMPLETED",url});
 }catch{return reply({error:"Lip-sync status unavailable; recover the same job."},503)}
}
