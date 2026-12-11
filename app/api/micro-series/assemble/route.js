import {NextResponse} from "next/server";
import {authenticate} from "../../../../lib/creator-studio/server";
export const runtime="nodejs";
export const maxDuration=30;
const reply=(d,s=200)=>NextResponse.json(d,{status:s,headers:{"Cache-Control":"no-store"}});
async function proxy(req,method){
 const auth=authenticate(req);if(!auth.ok)return reply({error:auth.error},auth.status);
 const endpoint=process.env.VIDEO_GPU_ENDPOINT,token=process.env.VIDEO_GPU_TOKEN;
 if(!endpoint||!endpoint.startsWith("https://")||!token)return reply({error:"Video worker not configured"},503);
 const p=new URL(req.url).searchParams,id=p.get("id"),action=p.get("action"),offset=p.get("offset")||"0";
 if(id&&!/^[a-f0-9]{32}$/.test(id)||!/^\d{1,10}$/.test(offset))return reply({error:"Invalid episode ID or offset"},400);
 let path="/episodes",body,contentType="application/json";
 if(method==="POST"&&!id){const x=await req.json().catch(()=>null);if(!Number.isInteger(x?.size)||x.size<1||x.size>400000000)return reply({error:"Invalid archive size"},422);body=JSON.stringify({size:x.size})}
 else if(method==="POST"&&id&&action==="start")path+="/"+id+"/start";
 else if(method==="PUT"&&id){path+="/"+id+"/chunk?offset="+offset;body=await req.arrayBuffer();if(!body.byteLength||body.byteLength>2000000)return reply({error:"Invalid chunk size"},413);contentType="application/octet-stream"}
 else if(method==="GET"&&id){path+="/"+id;if(action==="video")path+="/video?offset="+offset}
 else return reply({error:"Invalid operation"},400);
 try{
  const r=await fetch(endpoint.replace(/\/$/,"")+path,{method,body,headers:{Authorization:"Bearer "+token,"Content-Type":contentType},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(20000)});
  if(r.ok&&method==="GET"&&action==="video"){const b=await r.arrayBuffer();if(b.byteLength>2000000)return reply({error:"Invalid download chunk"},502);return new Response(b,{headers:{"Content-Type":"application/octet-stream","X-Total-Bytes":r.headers.get("X-Total-Bytes")||"0","Cache-Control":"no-store"}})}
  const d=await r.json().catch(()=>({}));return r.ok?reply(d,r.status):reply({error:typeof d.detail==="string"?d.detail:"Assembly worker HTTP "+r.status},r.status);
 }catch{return reply({error:"Assembly worker unavailable; recover the existing episode ID before retrying."},503)}
}
export const POST=req=>proxy(req,"POST");
export const PUT=req=>proxy(req,"PUT");
export const GET=req=>proxy(req,"GET");
