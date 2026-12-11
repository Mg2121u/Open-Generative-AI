import { NextResponse } from "next/server";
import { authenticate } from "../../../../lib/creator-studio/server";
export const runtime="nodejs";
export const maxDuration=60;
const reply=(data,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function GET(req){
 const a=authenticate(req);if(!a.ok)return reply({error:a.error},a.status);
 const key=process.env.ELEVENLABS_API_KEY;if(!key)return reply({error:"ELEVENLABS_API_KEY is not configured."},503);
 try{
  const r=await fetch("https://api.elevenlabs.io/v2/voices?page_size=100",{headers:{"xi-api-key":key},cache:"no-store",signal:AbortSignal.timeout(15000)});
  if(!r.ok)return reply({error:"ElevenLabs voice list HTTP "+r.status},r.status);
  const d=await r.json();return reply({voices:(d.voices||[]).map(v=>({id:v.voice_id,name:v.name})),hasMore:!!d.has_more});
 }catch{return reply({error:"ElevenLabs unavailable"},502)}
}
export async function POST(req){
 const a=authenticate(req);if(!a.ok)return reply({error:a.error},a.status);
 const key=process.env.ELEVENLABS_API_KEY;if(!key)return reply({error:"ELEVENLABS_API_KEY is not configured."},503);
 let x;try{x=await req.json()}catch{return reply({error:"Invalid JSON"},400)}
 if(!x||x.confirm!==true||typeof x.text!=="string"||!x.text.trim()||x.text.length>800)return reply({error:"Confirm generation and enter a short prompt."},422);
 let path,body;
 if(x.kind==="dialogue"&&typeof x.voice==="string"&&/^[A-Za-z0-9_-]{10,100}$/.test(x.voice)){
  path="/v1/text-to-speech/"+x.voice+"?output_format=mp3_44100_128";
  body={text:x.text,model_id:"eleven_multilingual_v2",voice_settings:{stability:0.5,similarity_boost:0.75}};
 }else if(x.kind==="effect"&&Number.isFinite(x.seconds)&&x.seconds>=1&&x.seconds<=10){
  path="/v1/sound-generation?output_format=mp3_44100_128";body={text:x.text,duration_seconds:x.seconds,prompt_influence:0.4};
 }else return reply({error:"Invalid audio settings"},422);
 try{
  const r=await fetch("https://api.elevenlabs.io"+path,{method:"POST",headers:{"xi-api-key":key,"Content-Type":"application/json",Accept:"audio/mpeg"},body:JSON.stringify(body),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(45000)});
  if(!r.ok)return reply({error:"ElevenLabs generation HTTP "+r.status+"; check provider history before retrying."},r.status);
  if(!r.headers.get("content-type")?.startsWith("audio/"))return reply({error:"Invalid audio response"},502);
  const b=await r.arrayBuffer();if(!b.byteLength||b.byteLength>4000000)return reply({error:"Audio exceeds response limit"},502);
  return new Response(b,{headers:{"Content-Type":"audio/mpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }catch{return reply({error:"Generation outcome uncertain. Check ElevenLabs history before retrying."},503)}
}
