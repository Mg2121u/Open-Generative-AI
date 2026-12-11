import { NextResponse } from "next/server";
import { authenticate } from "../../../../lib/creator-studio/server";
export const runtime="nodejs";
export const maxDuration=30;
function reply(data,status=200){return NextResponse.json(data,{status,headers:{"Cache-Control":"no-store"}})}
async function proxy(request,method){
 const auth=authenticate(request); if(!auth.ok)return reply({error:auth.error},auth.status);
 const base=process.env.VIDEO_GPU_ENDPOINT, token=process.env.VIDEO_GPU_TOKEN;
 if(!base||!base.startsWith("https://")||!token)return reply({error:"Video GPU worker is not configured. No paid fallback."},503);
 try{
  let path="/jobs",body;
  if(method==="POST"){
   const x=await request.json();
   if(typeof x.prompt!=="string"||!x.prompt.trim()||x.prompt.length>4000||typeof x.start_frame!=="string"||x.start_frame.length>1850000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(x.start_frame)||![3,4,5].includes(x.seconds)||!Number.isInteger(x.seed)||x.seed<0||x.seed>2147483647)return reply({error:"Invalid shot settings"},422);
   if(x.profile!==undefined&&!["standard","fast"].includes(x.profile))return reply({error:"Invalid render profile"},422);
   body=JSON.stringify({prompt:x.prompt,start_frame:x.start_frame,seconds:x.seconds,seed:x.seed,profile:x.profile||"standard"});
  }else{
   const id=new URL(request.url).searchParams.get("id");
   if(!id||!/^[a-f0-9]{32}$/.test(id))return reply({error:"Invalid job ID"},400);
   path+="/"+id;
   if(new URL(request.url).searchParams.get("download")==="1")path+="/video";
  }
  const r=await fetch(base.replace(/\/$/,"")+path,{method,body,headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(18000)});
  if(path.endsWith("/video")&&r.ok){
   if(!r.headers.get("Content-Type")?.startsWith("video/mp4")||!r.body)return reply({error:"Invalid video response"},502);
   return new Response(r.body,{headers:{"Content-Type":"video/mp4","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
  }
  const data=await r.json().catch(()=>({}));
  if(!r.ok)return reply({error:typeof data.detail==="string"?data.detail:"GPU worker returned "+r.status},r.status);
  return reply(data,r.status);
 }catch{return reply({error:method==="POST"?"Submission outcome uncertain; inspect worker logs before retrying.":"Worker unreachable; check existing job again."},503)}
}
export function POST(request){return proxy(request,"POST")}
export function GET(request){return proxy(request,"GET")}
