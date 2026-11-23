
import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { referenceForCreator } from "../../../lib/creator/references";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXPIRES_AT = Date.parse("2026-11-23T02:30:00Z");
// Isolated one-off Nicole image generated from the user-supplied reference. Preview only.
const NICOLE_SIDEWORK_IMAGE = "https://d2ol7oe51mr4n9.cloudfront.net/user_39XMI54QA8BSMIsjNDlgwm46YZU/3044f533-ec58-4590-b234-57722974696d.png";
const VOICE_AUDIO_IDS = Object.freeze({
  aria: "DF6JZKLiaYPLuyv0qDru",
  nicole: "s1sPgijegkp6sZ6FWrA2",
});
const PROMPTS = Object.freeze({
  aria: "Image 1 is the EXACT Aria identity to preserve. Handheld iPhone selfie talking to camera in a bright home office, unfiltered UGC influencer style, natural subtle gestures, friendly calm confident smile, realistic blinking, perfectly synced lip movements and expressions to Audio 1, natural breathing, no singing, no other people, no text overlays, no wardrobe or face drift. She explains a 30-page AI sidework guide and its ready-to-edit prompts, in a grounded conversational way, no income guarantees.",
  nicole: "Image 1 is the EXACT Nicole identity to preserve. Handheld iPhone selfie talking to camera at home, casual natural young Lebanese woman, subtle expressive smile, playful friendly gestures, authentic unpolished UGC style, soft window daylight, true-to-reference eyes face hair and skin texture, precise natural lip sync and expression to Audio 1, no singing or additional speakers, no face deformation or identity drift. Educational guide about learning useful AI services, not guaranteed income.",
});
function checkAuth(candidate) {
  const expected = process.env.SIDEWORK_LAUNCH_TOKEN;
  if (!expected || typeof candidate !== "string" || candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
}
function asJson(data, status=200){return NextResponse.json(data,{status,headers:{"Cache-Control":"no-store, no-cache"}})}
async function wavespeed(url, options){
  const response=await fetch(url,{...options,headers:{"Authorization":"Bearer "+process.env.WAVESPEED_API_KEY,"Accept":"application/json",...options?.headers},cache:"no-store",signal:AbortSignal.timeout(55000)});
  const content=await response.json().catch(()=>({}));
  if(!response.ok)throw Error("WaveSpeed HTTP "+response.status+": "+String(content.message||content.error||"API error").slice(0,120));
  return content.data||content;
}
export async function GET(req) {
  try{
    const params=new URL(req.url).searchParams;
    if(Date.now()>EXPIRES_AT) return asJson({error:"Expired test route"},410);
    if(!checkAuth(params.get("token")))return asJson({error:"Unauthorized"},401);
    if(!process.env.WAVESPEED_API_KEY)return asJson({error:"WaveSpeed not configured"},503);
    const action=params.get("action");
    if(action==="start"){
      const creator=params.get("creator");
      if(!Object.prototype.hasOwnProperty.call(VOICE_AUDIO_IDS,creator))return asJson({error:"Unsupported creator"},400);
      const image=creator==="nicole" ? NICOLE_SIDEWORK_IMAGE : referenceForCreator(creator);
      if(!image)return asJson({error:"Missing canonical "+creator+" reference"},409);
      const audio=params.get("audio");
      let parsed;
      try{parsed=new URL(audio)}catch{return asJson({error:"Invalid audio URL"},400)}
      if(parsed.protocol!=="https:" || !parsed.hostname.endsWith("elevenlabsusercontent.com") || !parsed.pathname.includes("/"+VOICE_AUDIO_IDS[creator]+"/"))return asJson({error:"Invalid audio reference"},400);
      const input={image,audio,resolution:"480p",prompt:PROMPTS[creator]};
      const task=await wavespeed("https://api.wavespeed.ai/api/v3/wavespeed-ai/infinitetalk",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
      return asJson({creator,model:"wavespeed-ai/infinitetalk",id:task.id||null,status:task.status||"submitted",submitted:!!task.id});
    }
    if(action==="status"){
      const id=params.get("id")||"";
      if(!/^[a-zA-Z0-9_-]{10,96}$/.test(id))return asJson({error:"Invalid prediction id"},400);
      const job=await wavespeed("https://api.wavespeed.ai/api/v3/predictions/"+encodeURIComponent(id)+"/result",{method:"GET"});
      return asJson({id,status:job.status||null,outputs:job.status==="completed"?job.outputs:[],error:job.error||null});
    }
    if(action==="preflight"){
      return asJson({ready:true,model:"wavespeed-ai/infinitetalk",characters:{aria:!!referenceForCreator("aria"),nicole:!!referenceForCreator("nicole")}});
    }
    return asJson({error:"Unknown action"},400);
  }catch(e){return asJson({error:String(e?.message||e).slice(0,200)},502)}
}
