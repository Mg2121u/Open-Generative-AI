"use client";
import {useEffect,useRef,useState} from "react";

const KEY="micro-series-episode-v1";
const empty=()=>({title:"Untitled episode",script:"",shots:[],music:"",effects:[],cast:[]});
const uid=()=>crypto.randomUUID();
const terminal=["COMPLETED","ERROR","NOT_FOUND","SAVED"];
function db(){
 return new Promise((resolve,reject)=>{const r=indexedDB.open(KEY,1);r.onupgradeneeded=()=>r.result.createObjectStore("assets");r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
}
async function asset(key,value){
 const d=await db();
 try{return await new Promise((resolve,reject)=>{const t=d.transaction("assets",value===undefined?"readonly":"readwrite"),s=t.objectStore("assets");const r=value===undefined?s.get(key):s.put(value,key);t.oncomplete=()=>resolve(r.result);t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error)})}finally{d.close()}
}
function saveFile(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)}
async function compact(file){
 if(!file||!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>12000000)throw Error("Choose JPEG, PNG or WebP under 12 MB.");
 const img=await createImageBitmap(file),c=document.createElement("canvas");c.width=704;c.height=1280;
 const z=Math.max(c.width/img.width,c.height/img.height);c.getContext("2d").drawImage(img,(c.width-img.width*z)/2,(c.height-img.height*z)/2,img.width*z,img.height*z);img.close();
 const v=c.toDataURL("image/jpeg",0.8);if(v.length>1850000)throw Error("Image too large.");return v;
}
async function compactReference(file){
 if(!file||!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>12000000)throw Error("Choose JPEG, PNG or WebP under 12 MB.");
 const img=await createImageBitmap(file),c=document.createElement("canvas");const z=Math.min(1,1024/Math.max(img.width,img.height));c.width=Math.max(1,Math.round(img.width*z));c.height=Math.max(1,Math.round(img.height*z));c.getContext("2d").drawImage(img,0,0,c.width,c.height);img.close();
 const v=c.toDataURL("image/jpeg",.82);if(v.length>1850000)throw Error("Reference too large.");return v;
}
const pendingImage=s=>["IN_QUEUE","IN_PROGRESS","RECOVERING","COMPLETED","SUBMITTING","UNCERTAIN"].includes(s.imageStatus);
const pendingVideo=s=>["IN_QUEUE","IN_PROGRESS","RECOVERING","SUBMITTING","UNCERTAIN"].includes(s.status);
function scriptShots(script){
 return script.split(/\r?\n/).map(x=>x.trim()).filter(Boolean).slice(0,24).map((line,i)=>{
  const m=line.match(/^([^:]{1,45}):\s*(.+)$/),speaker=m?m[1]:"",dialogue=m?m[2]:"";
  const seconds=dialogue?Math.max(3,Math.min(5,Math.ceil(dialogue.split(/\s+/).length/2.3+0.5))):3;
  return {key:uid(),speaker,line:dialogue,prompt:m?"Cinematic close-up of "+speaker+". Natural expression, subtle eye and head movement, stable camera, preserve reference identity and wardrobe.":line,seconds,seed:42+i,status:"DRAFT",jobId:"",still:false,saved:false,approved:false,lipSync:false,voice:""};
 });
}
const style={background:"#14141b",color:"#f4f4fa",minHeight:"100vh",padding:24,fontFamily:"system-ui"};
const panel={border:"1px solid #424250",borderRadius:12,padding:16,margin:"14px 0",background:"#20202a"};
const field={display:"block",width:"100%",padding:8,margin:"6px 0 12px",color:"#16161b",background:"#fff",borderRadius:6};
const btn={padding:"8px 12px",margin:"4px",borderRadius:7,background:"#414b70",color:"white",border:"1px solid #68749b",cursor:"pointer"};
function Button({children,...p}){return <button type="button" style={{...btn,opacity:p.disabled ? .45 : 1}} {...p}>{children}</button>}
export default function EpisodeStudio(){
 const [project,setProject]=useState(empty),[loaded,setLoaded]=useState(false),[token,setToken]=useState(""),[busy,setBusy]=useState(""),[error,setError]=useState(""),[preview,setPreview]=useState(null);
 const current=useRef(project),inflight=useRef(false);const [castName,setCastName]=useState(""),[imageReady,setImageReady]=useState(null),[stillPreview,setStillPreview]=useState(null);
 const [voices,setVoices]=useState([]),[fxPrompt,setFxPrompt]=useState(""),[musicBrief,setMusicBrief]=useState(""),[finalUrl,setFinalUrl]=useState("");
 useEffect(()=>{try{const v=JSON.parse(localStorage.getItem(KEY)||"null");if(v&&Array.isArray(v.shots))setProject({...empty(),...v,cast:Array.isArray(v.cast)?v.cast:[]})}catch{}setLoaded(true)},[]);
 useEffect(()=>{current.current=project;if(loaded){try{localStorage.setItem(KEY,JSON.stringify(project))}catch{setError("Local metadata could not be saved. Keep this tab open and export your assets.")}}},[project,loaded]);
 useEffect(()=>()=>{if(preview?.url)URL.revokeObjectURL(preview.url)},[preview]);
 function patch(key,changes){setProject(p=>({...p,shots:p.shots.map(s=>s.key===key?{...s,...changes}:s)}))}
 async function api(path,options={}){
  const r=await fetch("/api/micro-series/shot"+path,{...options,headers:{Authorization:"Bearer "+token,...options.headers},cache:"no-store"});
  if(options.binary){if(!r.ok)throw Error("Clip download failed (HTTP "+r.status+"). Keep the worker running.");return r.blob()}
  const d=await r.json();if(!r.ok){const e=Error(d.error||"Request failed");e.status=r.status;throw e}return d
 }
 async function guard(key,fn){
  if(inflight.current)return;
  inflight.current=true;setBusy(key);setError("");
  try{await fn()}catch(e){setError(e.message||"Operation failed")}finally{inflight.current=false;setBusy("")}
 }
 async function qwen(path="",options={}){
  const r=await fetch("/api/micro-series/storyboard"+path,{...options,headers:{Authorization:"Bearer "+token,...options.headers},cache:"no-store"});
  if(options.binary&&r.ok)return r.blob();
  const d=await r.json();if(!r.ok){const e=Error(d.error||"Storyboard request failed");e.status=r.status;e.uncertain=d.uncertain===true;throw e}return d;
 }
 async function addCast(file){
  if(!file)return;await guard("cast",async()=>{
   const name=castName.trim();if(!name)throw Error("Enter a character name first.");
   const existing=project.cast.find(x=>x.name.toLowerCase()===name.toLowerCase());const key=existing?.key||uid();
   if(existing&&!window.confirm("Replace the identity reference for "+name+"?"))return;
   await asset("cast:"+key,await compactReference(file));
   setProject(p=>({...p,cast:[...p.cast.filter(x=>x.key!==key),{key,name}]}));setCastName("");
  });
 }
 async function qwenHealth(){await guard("qwen-health",async()=>{setImageReady(null);const d=await qwen("?health=1");setImageReady(d.ready);if(!d.ready)throw Error("Qwen GPU is not ready.")})}
 async function qwenRender(s){
  await guard(s.key,async()=>{
   if(!token)throw Error("Enter your owner token.");
   if(project.shots.some(x=>pendingVideo(x)||pendingImage(x)))throw Error("Resolve the current image or video job first.");
   const member=project.cast.find(x=>x.key===s.castKey)||project.cast.find(x=>x.name.toLowerCase()===s.speaker.trim().toLowerCase());
   if(!member)throw Error("Choose a cast identity for this shot.");
   const identity=await asset("cast:"+member.key);if(!identity)throw Error("Cast reference missing on this device.");
   const description=(s.imagePrompt||s.prompt||"").trim();if(!description)throw Error("Enter a storyboard prompt.");
   if(s.still&&!window.confirm("Replace this storyboard still?"))return;
   const scenery=s.useScenery?await asset("scene:"+s.key):null;if(s.useScenery&&!scenery)throw Error("Upload the scene reference.");
   patch(s.key,{imageStatus:"SUBMITTING",imageJobId:"",imageDetail:""});
   try{
    const d=await qwen("",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({identity,scenery,prompt:("Vertical 9:16 photorealistic cinematic still of "+member.name+". Preserve the exact identity from the reference. "+description).slice(0,2600)})});
    patch(s.key,{imageJobId:d.id,imageStatus:d.status,still:false,approved:false,lipSync:false});
   }catch(e){patch(s.key,{imageStatus:!e.status||e.uncertain?"UNCERTAIN":"ERROR",imageDetail:e.message});throw e}
  })
 }
 async function qwenCheck(s){
  if(!token||!/^[a-f0-9]{32}$/.test(s.imageJobId||""))return;
  await guard(s.key,async()=>{
   let d;try{d=await qwen("?id="+s.imageJobId)}catch(e){patch(s.key,{imageStatus:e.status===404?"NOT_FOUND":"RECOVERING",imageDetail:e.message});throw e}
   if(d.status==="COMPLETED"&&d.download_ready){
    try{const b=await qwen("?id="+s.imageJobId+"&download=1",{binary:true});if(!b.size||!b.type.startsWith("image/"))throw Error("Invalid storyboard image");const data=await compact(new File([b],"storyboard.png",{type:b.type}));await asset(s.key+":still",data);patch(s.key,{still:true,imageStatus:"SAVED",imageDetail:"",approved:false,lipSync:false});setStillPreview({key:s.key,data})}
    catch(e){patch(s.key,{imageStatus:"COMPLETED",imageDetail:e.message});throw e}
   }else patch(s.key,{imageStatus:d.status,imageDetail:d.error||""});
  })
 }
 useEffect(()=>{
  if(!loaded||!token||busy)return;
  const s=project.shots.find(x=>x.imageJobId&&["IN_QUEUE","IN_PROGRESS","RECOVERING","COMPLETED"].includes(x.imageStatus));
  if(!s)return;const t=setTimeout(()=>qwenCheck(s),9000);return()=>clearTimeout(t);
 },[loaded,token,busy,project.shots]);
 async function service(name,path="",options={}){
  const {binary,...opts}=options;
  const r=await fetch("/api/micro-series/"+name+path,{...opts,headers:{Authorization:"Bearer "+token,...opts.headers},cache:"no-store"});
  if(binary&&r.ok)return r;
  const d=await r.json().catch(()=>({}));if(!r.ok){const e=Error(d.error||("HTTP "+r.status));e.uncertain=d.uncertain===true;e.status=r.status;throw e}return d;
 }
 async function loadVoices(){await guard("voices",async()=>{const d=await service("audio");setVoices(d.voices||[]);if(!d.voices?.length)throw Error("No voices available.")})}
 async function audioLength(blob){
  const a=new Audio(),url=URL.createObjectURL(blob);
  try{return await new Promise((resolve,reject)=>{a.onloadedmetadata=()=>resolve(a.duration);a.onerror=()=>reject(Error("Cannot read audio duration."));a.src=url})}finally{URL.revokeObjectURL(url)}
 }
 async function speech(s){
  await guard(s.key,async()=>{
   if(!s.line.trim()||!s.voiceId)throw Error("Choose a voice and exact dialogue.");
   if(!window.confirm("Generate this line using ElevenLabs credits?"))return;
   patch(s.key,{voiceStatus:"SUBMITTING"});
   try{
    const r=await service("audio","",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind:"dialogue",voice:s.voiceId,text:s.line,confirm:true}),binary:true});
    const b=await r.blob(),length=await audioLength(b);await asset(s.key+":voice",b);
    patch(s.key,{voice:"dialogue.mp3",voiceDuration:length,voiceStatus:"SAVED",approved:false,lipSync:false});
    if(length>s.seconds+.02)setError("Dialogue is longer than this shot. Split or extend the shot before lip-sync.");
   }catch(e){patch(s.key,{voiceStatus:"REVIEW"});throw e}
  })
 }
 async function genEffect(){
  await guard("effect",async()=>{
   if(!fxPrompt.trim())throw Error("Describe a sound effect.");
   if(!window.confirm("Generate a three-second sound effect using ElevenLabs credits?"))return;
   const r=await service("audio","",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind:"effect",text:fxPrompt,seconds:3,confirm:true}),binary:true});
   const b=await r.blob(),key=uid();await asset(key,b);setProject(p=>({...p,effects:[...p.effects,{key,name:"effect.mp3",at:0,gain:.25}]}));setFxPrompt("");
  })
 }
 async function lip(s){
  await guard(s.key,async()=>{
   if(!s.saved||!s.voice)throw Error("Generate or import the shot and exact dialogue first.");
   if(["SUBMITTING","UNCERTAIN","IN_QUEUE","IN_PROGRESS"].includes(s.lipStatus))throw Error("Recover the existing lip-sync job.");
   const v=await asset(s.key+":video"),a=await asset(s.key+":voice");if(!v||!a)throw Error("Missing local assets.");
   const duration=await audioLength(a);if(duration>s.seconds+.02)throw Error("Dialogue is too long for this shot.");
   if(v.size+a.size>3800000)throw Error("Combined files exceed 3.8 MB. Import a compressed clip.");
   if(!window.confirm("Submit paid WaveSpeed Sync 2 lip-sync for this shot? Provider charges apply."))return;
   const form=new FormData();form.append("confirm","yes");form.append("video",v,"shot.mp4");form.append("audio",a,s.voice);
   patch(s.key,{lipStatus:"SUBMITTING",lipId:"",lipSync:false,approved:false});
   try{const d=await service("lipsync","",{method:"POST",body:form});patch(s.key,{lipId:d.id,lipStatus:d.status})}
   catch(e){patch(s.key,{lipStatus:!e.status||e.uncertain?"UNCERTAIN":"ERROR",lipDetail:e.message});throw e}
  })
 }
 async function lipCheck(s){
  await guard(s.key,async()=>{
   const d=await service("lipsync","?id="+encodeURIComponent(s.lipId));
   patch(s.key,{lipStatus:d.status,lipDetail:d.error||"",lipUrl:d.url||""});
   if(d.status==="COMPLETED"&&d.url){
    try{const r=await fetch(d.url,{cache:"no-store"});if(!r.ok)throw Error("Download failed");const b=await r.blob();if(!b.size||b.size>100000000||!b.type.startsWith("video/"))throw Error("Invalid video");await asset(s.key+":video",b);patch(s.key,{lipStatus:"SAVED",saved:true,approved:false,lipSync:false});}
    catch{setError("Provider video is ready. Download it using the link and import it into this shot.")}
   }
  })
 }
 useEffect(()=>{if(!token||busy)return;const s=project.shots.find(x=>x.lipId&&["IN_QUEUE","IN_PROGRESS"].includes(x.lipStatus));if(s){const t=setTimeout(()=>lipCheck(s),9000);return()=>clearTimeout(t)}},[token,busy,project.shots]);
 async function assembleEpisode(){
  await guard("assembly",async()=>{
   if(!token)throw Error("Enter owner token.");
   if(project.shots.some(x=>pendingVideo(x)||pendingImage(x)||["SUBMITTING","UNCERTAIN","IN_QUEUE","IN_PROGRESS"].includes(x.lipStatus)))throw Error("Resolve pending generation jobs first.");
   let id=project.assemblyId;
   if(id){const state=await service("assemble","?id="+id);if(state.status!=="UPLOADING")throw Error("Existing assembly: "+state.status+". Use Check / download.");}
   const blob=await makeArchive();
   if(!id){const d=await service("assemble","",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({size:blob.size})});id=d.id;setProject(p=>({...p,assemblyId:id,assemblyStatus:d.status}));localStorage.setItem(KEY,JSON.stringify({...current.current,assemblyId:id,assemblyStatus:d.status}));}
   const state=await service("assemble","?id="+id);
   if(state.size!==blob.size)throw Error("Archive differs from pending upload. Recover the original assets.");
   let offset=state.received||0;
   while(offset<blob.size){const chunk=blob.slice(offset,offset+2000000);const d=await service("assemble","?id="+id+"&offset="+offset,{method:"PUT",body:chunk,headers:{"Content-Type":"application/octet-stream"}});if(d.received!==offset+chunk.size)throw Error("Upload offset mismatch");offset=d.received;setProject(p=>({...p,assemblyStatus:"UPLOADING "+Math.round(offset/blob.size*100)+"%"}))}
   const d=await service("assemble","?id="+id+"&action=start",{method:"POST"});setProject(p=>({...p,assemblyStatus:d.status}));
  })
 }
 async function checkAssembly(){
  await guard("assembly",async()=>{
   const id=project.assemblyId;if(!id)throw Error("No assembly job.");
   const d=await service("assemble","?id="+id);setProject(p=>({...p,assemblyStatus:d.status,assemblyError:d.error||""}));
   if(d.status==="COMPLETED"){
    const parts=[];let offset=0;while(offset<d.size){const r=await service("assemble","?id="+id+"&action=video&offset="+offset,{binary:true});const b=await r.blob();if(!b.size||offset+b.size>d.size)throw Error("Invalid download");parts.push(b);offset+=b.size;}
    const mp4=new Blob(parts,{type:"video/mp4"});await asset("final:"+id,mp4);setFinalUrl(prev=>{if(prev)URL.revokeObjectURL(prev);return URL.createObjectURL(mp4)});setProject(p=>({...p,assemblyStatus:"SAVED",finalSaved:true}));
   }
  })
 }
 useEffect(()=>{if(!token||busy||!project.assemblyId||!["IN_QUEUE","IN_PROGRESS"].includes(project.assemblyStatus))return;const t=setTimeout(checkAssembly,7000);return()=>clearTimeout(t)},[token,busy,project.assemblyId,project.assemblyStatus]);
 async function check(s){
  if(!token||!s.jobId)return;
  await guard(s.key,async()=>{
   let d;try{d=await api("?id="+encodeURIComponent(s.jobId))}catch(e){if(e.status===404)patch(s.key,{status:"NOT_FOUND"});throw e}
   patch(s.key,{status:d.status,detail:d.error||"",elapsed:d.elapsed||0,stage:d.stage||""});
   if(d.status==="COMPLETED"&&d.download_ready&&!s.saved){
    const b=await api("?id="+encodeURIComponent(s.jobId)+"&download=1",{binary:true});
    if(!b.size||!b.type.startsWith("video/"))throw Error("Invalid clip response.");
    await asset(s.key+":video",b);patch(s.key,{saved:true,status:"SAVED"});
   }
  })
 }
 useEffect(()=>{
  if(!loaded||!token||busy)return;
  const s=project.shots.find(x=>x.jobId&&!terminal.includes(x.status));
  if(!s)return;const t=setTimeout(()=>check(s),8000);return()=>clearTimeout(t);
 },[loaded,token,busy,project.shots]);
 async function render(s){
  await guard(s.key,async()=>{
   if(!token)throw Error("Enter your owner access token.");
   if(project.shots.some(x=>pendingImage(x)||x.key!==s.key&&pendingVideo(x)))throw Error("Resolve the current image or video job first.");
   if(s.status==="UNCERTAIN")throw Error("Inspect the previous submission before retrying.");
   const frame=await asset(s.key+":still");if(!frame)throw Error("Upload the storyboard still first.");
   if(!s.prompt.trim())throw Error("Enter an action prompt.");
   if(s.saved&&!window.confirm("Replace this shot with a new GPU render?"))return;
   patch(s.key,{status:"SUBMITTING",saved:false,approved:false,lipSync:false,jobId:""});
   try{const d=await api("",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({prompt:s.prompt,start_frame:frame,seconds:s.seconds,seed:s.seed,profile:s.profile||"fast"})});patch(s.key,{jobId:d.id,status:d.status,detail:""})}
   catch(e){patch(s.key,{status:(!e.status||e.status===503)?"UNCERTAIN":"ERROR",detail:e.message});throw e}
  })
 }
 async function attach(s,file,type){
  if(!file)return;await guard(s.key,async()=>{
   if(type==="still"){await asset(s.key+":still",await compact(file));patch(s.key,{still:true})}
   else if(type==="video"){if(file.type!=="video/mp4"||file.size>100000000)throw Error("Select an MP4 under 100 MB.");await asset(s.key+":video",file);patch(s.key,{saved:true,status:"SAVED",approved:false,lipSync:false})}
   else{if(!file.type.startsWith("audio/")||file.size>50000000)throw Error("Select audio under 50 MB.");await asset(s.key+":voice",file);patch(s.key,{voice:file.name,lipSync:false,approved:false})}
  })
 }
 async function show(s,download=false){await guard(s.key,async()=>{const b=await asset(s.key+":video");if(!b)throw Error("Clip is not saved on this device. Check its render status.");if(download)saveFile(b,s.key+".mp4");else setPreview({key:s.key,url:URL.createObjectURL(b)})})}
 async function soundtrack(file){if(!file)return;await guard("music",async()=>{if(!file.type.startsWith("audio/")||file.size>50000000)throw Error("Select an audio file under 50 MB.");await asset("music",file);setProject(p=>({...p,music:file.name}))})}
 function manifest(){const shots=project.shots.map(s=>({video:"shots/"+s.key+".mp4",seconds:s.seconds,approved:s.approved,line:s.line,...(s.voice?{dialogue:"audio/"+s.key+"-"+s.voice.replace(/[^a-zA-Z0-9._-]/g,"_"),dialogue_offset:0,lip_sync_approved:s.lipSync}:{})}));return {title:project.title,shots,music:project.music?"audio/"+project.music.replace(/[^a-zA-Z0-9._-]/g,"_"):"",effects:project.effects.map(e=>({audio:"audio/"+e.key+"-"+e.name.replace(/[^a-zA-Z0-9._-]/g,"_"),at:e.at,gain:e.gain}))}}
 async function makeArchive(){
  const m=manifest();const missing=project.shots.filter(s=>!s.saved||!s.approved||(s.line&&(!s.voice||!s.lipSync)));
  if(!project.shots.length||missing.length||!project.music||!project.effects.length||!project.shots.some(s=>s.line))throw Error("Approve all shots and lip-sync, attach dialogue, soundtrack and at least one timed effect before exporting an assembly manifest.");
  const files=[];
  for(let i=0;i<project.shots.length;i++){const s=project.shots[i],entry=m.shots[i];const video=await asset(s.key+":video");if(!video)throw Error("Missing saved clip "+(i+1));files.push([entry.video,video]);if(s.voice){const voice=await asset(s.key+":voice");if(!voice)throw Error("Missing dialogue "+(i+1));files.push([entry.dialogue,voice])}}
  const music=await asset("music");if(!music)throw Error("Missing soundtrack");files.push([m.music,music]);
  for(let i=0;i<project.effects.length;i++){const e=project.effects[i],b=await asset(e.key);if(!b)throw Error("Missing sound effect");files.push([m.effects[i].audio,b])}
  files.push(["episode.json",new Blob([JSON.stringify(m,null,2)],{type:"application/json"})]);
  // Uncompressed ZIP: preserve the original MP4/audio bytes.
  const enc=new TextEncoder(),local=[],central=[];let offset=0,centralBytes=0;
  const u16=(v,o,n)=>v.setUint16(o,n,true),u32=(v,o,n)=>v.setUint32(o,n>>>0,true);
  const table=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0});
  if(files.reduce((sum,f)=>sum+f[1].size,0)>400000000)throw Error("Export exceeds 400 MB; download individual clips instead.");
  for(const [name,blob] of files){const n=enc.encode(name),data=new Uint8Array(await blob.arrayBuffer());let crc=0xffffffff;for(const x of data)crc=table[(crc^x)&255]^(crc>>>8);crc=(crc^0xffffffff)>>>0;
   const h=new Uint8Array(30+n.length),v=new DataView(h.buffer);u32(v,0,0x04034b50);u16(v,4,20);u16(v,6,2048);u32(v,14,crc);u32(v,18,data.length);u32(v,22,data.length);u16(v,26,n.length);h.set(n,30);
   const c=new Uint8Array(46+n.length),w=new DataView(c.buffer);u32(w,0,0x02014b50);u16(w,4,20);u16(w,6,20);u16(w,8,2048);u32(w,16,crc);u32(w,20,data.length);u32(w,24,data.length);u16(w,28,n.length);u32(w,42,offset);c.set(n,46);
   local.push(h,data);central.push(c);offset+=h.length+data.length;centralBytes+=c.length;
  }
  const end=new Uint8Array(22),v=new DataView(end.buffer);u32(v,0,0x06054b50);u16(v,8,files.length);u16(v,10,files.length);u32(v,12,centralBytes);u32(v,16,offset);
  return new Blob([...local,...central,end],{type:"application/zip"});
 }
 async function exportAssets(){await guard("export",async()=>saveFile(await makeArchive(),"episode-assets.zip"))}
 async function effect(file){if(!file)return;await guard("effect",async()=>{if(!file.type.startsWith("audio/")||file.size>50000000)throw Error("Select audio under 50 MB.");const key=uid();await asset(key,file);setProject(p=>({...p,effects:[...p.effects,{key,name:file.name,at:0,gain:0.25}]}))})}
 const seconds=project.shots.reduce((n,s)=>n+s.seconds,0);
 return <main style={style}><div style={{maxWidth:920,margin:"auto"}}>
 <a href="/micro-series" style={{color:"#b5c8ff"}}>← Single-shot studio</a><h1>Micro-series · Episode workspace</h1><p>Plan scenes, render one shot at a time, review and archive assets. Paid speech and lip-sync require explicit approval. No automatic paid fallback.</p>
 <div style={panel}><label>Owner access token<input type="password" autoComplete="off" style={field} value={token} onChange={e=>setToken(e.target.value)}/></label><label>Episode title<input style={field} value={project.title} onChange={e=>setProject(p=>({...p,title:e.target.value}))}/></label><label>Script (one action or SPEAKER: dialogue per line)<textarea rows={7} style={field} value={project.script} onChange={e=>setProject(p=>({...p,script:e.target.value}))}/></label><Button disabled={!loaded||!!busy||!project.script.trim()||project.shots.some(x=>pendingVideo(x)||pendingImage(x))} onClick={()=>{if(project.shots.length&&!window.confirm("Replace the current shot plan? Download existing clips first."))return;setProject(p=>({...p,shots:scriptShots(p.script)}))}}>Create editable shot plan</Button><p>{project.shots.length} shots · {seconds} seconds · {project.shots.filter(s=>s.saved).length} locally saved</p></div>
 <section style={panel}><h2>Cast identity vault · Qwen</h2><p>Upload one reference per named character. Reuse it across scenes to guide identity consistency; approve each still before animating. This uses the independent image GPU only.</p><label>Character name<input style={field} value={castName} onChange={e=>setCastName(e.target.value)}/></label><input type="file" accept="image/jpeg,image/png,image/webp" disabled={!!busy||!castName.trim()} onChange={e=>{const f=e.target.files?.[0];e.target.value="";addCast(f)}}/><p>{project.cast.length?project.cast.map(x=>x.name).join(" · "):"No cast references yet."}</p><Button disabled={!!busy||!token} onClick={qwenHealth}>Check Qwen GPU</Button>{imageReady!==null&&<span>{imageReady?"Ready":"Not ready"}</span>}</section>
 {error&&<p role="alert" style={{color:"#ffac9f"}}>{error}</p>}
 {project.shots.map((s,i)=><section style={panel} key={s.key}><h2>Shot {i+1} · {s.status}</h2>{s.detail&&<p>{s.detail}</p>}{s.jobId&&<small>Job: {s.jobId}</small>}{!!s.elapsed&&<p>Worker: {Math.round(s.elapsed)} sec {s.stage&&" · "+s.stage}</p>}
 <label>Speaker<input style={field} value={s.speaker} onChange={e=>patch(s.key,{speaker:e.target.value})}/></label><label>Exact dialogue<textarea style={field} value={s.line} onChange={e=>patch(s.key,{line:e.target.value,approved:false,lipSync:false})}/></label>{s.line.split(/\s+/).filter(Boolean).length>s.seconds*2.5&&<p style={{color:"#ffd38c"}}>Dialogue may be too long; split the line into shorter shots.</p>}
 <label>Action and camera prompt<textarea style={field} rows={3} value={s.prompt} onChange={e=>patch(s.key,{prompt:e.target.value})}/></label><label>Seconds <select value={s.seconds} onChange={e=>patch(s.key,{seconds:+e.target.value,approved:false})}>{[3,4,5].map(n=><option key={n}>{n}</option>)}</select></label>
 <label>Storyboard cast identity<select style={field} value={s.castKey||project.cast.find(x=>x.name.toLowerCase()===s.speaker.trim().toLowerCase())?.key||""} onChange={e=>patch(s.key,{castKey:e.target.value})}><option value="">Choose cast member</option>{project.cast.map(x=><option key={x.key} value={x.key}>{x.name}</option>)}</select></label>
 <label>Storyboard image direction<textarea style={field} rows={3} placeholder="Location, wardrobe, lighting, composition, emotional expression; no action sequence" value={s.imagePrompt??s.prompt} onChange={e=>patch(s.key,{imagePrompt:e.target.value})}/></label>
 <p>Optional fixed scenery <input type="file" accept="image/jpeg,image/png,image/webp" disabled={!!busy} onChange={e=>{const f=e.target.files?.[0];if(f)guard(s.key,async()=>{await asset("scene:"+s.key,await compactReference(f));patch(s.key,{useScenery:true,sceneSaved:true})})}}/> {s.sceneSaved&&<label><input type="checkbox" checked={!!s.useScenery} onChange={e=>patch(s.key,{useScenery:e.target.checked})}/> Use scene reference</label>}</p>
 <Button disabled={!!busy||!token||project.shots.some(x=>pendingVideo(x)||pendingImage(x))} onClick={()=>qwenRender(s)}>Generate Qwen storyboard</Button>
 <Button disabled={!!busy||!token||!/^[a-f0-9]{32}$/.test(s.imageJobId||"")} onClick={()=>qwenCheck(s)}>Check / recover Qwen job</Button>
 <p>Image status: {s.imageStatus||"DRAFT"} {s.imageDetail||""}</p>
 <details><summary>Recover known Qwen job</summary><input style={field} value={s.imageJobId||""} onChange={e=>patch(s.key,{imageJobId:e.target.value.trim(),imageStatus:"DRAFT"})}/></details>
 <p>Storyboard still {s.still?"— saved":""} <input type="file" accept="image/jpeg,image/png,image/webp" disabled={!!busy||pendingImage(s)} onChange={e=>attach(s,e.target.files?.[0],"still")}/></p>
 {s.still&&<Button disabled={!!busy} onClick={()=>guard(s.key,async()=>{const data=await asset(s.key+":still");if(!data)throw Error("Still missing from local storage.");setStillPreview({key:s.key,data})})}>Preview storyboard</Button>}
 {stillPreview?.key===s.key&&<img src={stillPreview.data} alt="Storyboard review" style={{display:"block",maxWidth:260,width:"100%"}}/>}
 <label>Render profile <select style={field} value={s.profile||"fast"} disabled={!!busy||pendingVideo(s)} onChange={e=>patch(s.key,{profile:e.target.value})}><option value="fast">Fast test · 8 steps, 16 unique frames/sec, 24 fps output</option><option value="standard">Standard · 12 steps, 24 unique frames/sec</option></select></label><p>Fast reduces compute but may soften motion and detail. Both profiles retain the 15-minute safety cap.</p>
 <Button disabled={!!busy||!token||!s.still||pendingVideo(s)||project.shots.some(x=>pendingImage(x)||x.key!==s.key&&pendingVideo(x))} onClick={()=>render(s)}>Render shot</Button>
 <Button disabled={!!busy||!token||!s.jobId} onClick={()=>check(s)}>Check / recover and save MP4</Button>
 <details><summary>Recover a known job ID</summary><input style={field} placeholder="32-character job ID" value={s.jobId} onChange={e=>patch(s.key,{jobId:e.target.value.trim(),status:"DRAFT"})}/></details>
 <p>Import approved or lip-synced MP4: <input type="file" accept="video/mp4" onChange={e=>attach(s,e.target.files?.[0],"video")}/></p>
 {s.saved&&<><Button disabled={!!busy} onClick={()=>show(s)}>Preview</Button><Button disabled={!!busy} onClick={()=>show(s,true)}>Download MP4</Button></>}
 {preview?.key===s.key&&<video src={preview.url} controls playsInline style={{display:"block",maxWidth:260,width:"100%"}}/>}
 {s.line&&<section><h3>Dialogue and lip-sync</h3><Button disabled={!!busy||!token} onClick={loadVoices}>Load ElevenLabs voices</Button><label>Voice ID<input style={field} value={s.voiceId||""} onChange={e=>patch(s.key,{voiceId:e.target.value})}/></label>{voices.length>0&&<select style={field} value={s.voiceId||""} onChange={e=>patch(s.key,{voiceId:e.target.value})}><option value="">Choose voice</option>{voices.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select>}
 <Button disabled={!!busy||!token||!s.voiceId} onClick={()=>speech(s)}>Generate exact dialogue (paid)</Button><p>{s.voiceStatus||""} {s.voiceDuration?Math.round(s.voiceDuration*100)/100+"s":""}</p>
 <p>Dialogue audio {s.voice||""}: <input type="file" accept="audio/*" onChange={e=>attach(s,e.target.files?.[0],"voice")}/></p>
 <Button disabled={!!busy||!s.voice} onClick={()=>guard(s.key,async()=>{const b=await asset(s.key+":voice");if(!b)throw Error("Missing dialogue.");saveFile(b,s.voice)})}>Download dialogue</Button>
 <Button disabled={!!busy||!token||!s.saved||!s.voice||["SUBMITTING","UNCERTAIN","IN_QUEUE","IN_PROGRESS"].includes(s.lipStatus)} onClick={()=>lip(s)}>Sync mouth to dialogue (paid)</Button>
 <Button disabled={!!busy||!token||!s.lipId} onClick={()=>lipCheck(s)}>Check lip-sync job</Button><p>{s.lipStatus||""} {s.lipDetail||""}</p>
 <details><summary>Recover lip-sync ID</summary><input style={field} value={s.lipId||""} onChange={e=>patch(s.key,{lipId:e.target.value.trim(),lipStatus:"RECOVERING"})}/></details>
 {s.lipUrl&&<a style={{color:"#b5c8ff"}} href={s.lipUrl} target="_blank" rel="noreferrer">Download provider video if automatic retrieval fails</a>}</section>}
 <p><label><input type="checkbox" disabled={!s.saved} checked={s.approved} onChange={e=>patch(s.key,{approved:e.target.checked})}/> Visual QA approved</label>{s.line&&<> · <label><input type="checkbox" disabled={!s.saved||!s.voice} checked={s.lipSync} onChange={e=>patch(s.key,{lipSync:e.target.checked})}/> Lip-sync reviewed and approved</label></>}</p></section>)}
 <section style={panel}><h2>Episode audio and export</h2><p>Create an instrumental score in Suno and import its MP3/WAV; direct Suno API access is not configured. <a href="https://suno.com/create" target="_blank" rel="noreferrer" style={{color:"#b5c8ff"}}>Open Suno</a></p><label>Music direction<textarea style={field} rows={3} value={musicBrief} onChange={e=>setMusicBrief(e.target.value)} placeholder="Instrumental cinematic tension, no vocals"/></label><Button onClick={()=>navigator.clipboard.writeText(musicBrief||"Instrumental cinematic suspense soundtrack, restrained tension, no vocals.")}>Copy Suno music brief</Button><label>Sound effect prompt<input style={field} value={fxPrompt} onChange={e=>setFxPrompt(e.target.value)}/></label><Button disabled={!!busy||!token||!fxPrompt.trim()} onClick={genEffect}>Generate sound effect (paid)</Button><label>Soundtrack {project.music}<input type="file" accept="audio/*" onChange={e=>soundtrack(e.target.files?.[0])}/></label><p>Timed effects / ambience <input type="file" accept="audio/*" onChange={e=>effect(e.target.files?.[0])}/></p>{project.effects.map(e=><p key={e.key}>{e.name} · At <input type="number" min={0} max={Math.max(0,seconds-.1)} step=".1" value={e.at} onChange={x=>setProject(p=>({...p,effects:p.effects.map(a=>a.key===e.key?{...a,at:+x.target.value}:a)}))}/> seconds · Gain <input type="number" min="0" max="1" step=".05" value={e.gain} onChange={x=>setProject(p=>({...p,effects:p.effects.map(a=>a.key===e.key?{...a,gain:+x.target.value}:a)}))}/></p>)}
 <Button disabled={!!busy} onClick={exportAssets}>Export approved episode assets + manifest (ZIP)</Button>
 <h3>Final episode MP4</h3><Button disabled={!!busy||!token||!project.shots.length} onClick={assembleEpisode}>Assemble approved episode</Button><Button disabled={!!busy||!token||!project.assemblyId} onClick={checkAssembly}>Check / download existing assembly</Button><p>{project.assemblyId||""} {project.assemblyStatus||""} {project.assemblyError||""}</p>
 <details><summary>Recover assembly job ID</summary><input style={field} value={project.assemblyId||""} onChange={e=>setProject(p=>({...p,assemblyId:e.target.value.trim(),assemblyStatus:"RECOVERING",finalSaved:false}))}/></details>
 {project.finalSaved&&<Button disabled={!!busy} onClick={()=>guard("final",async()=>{const b=await asset("final:"+project.assemblyId);if(!b)throw Error("Final MP4 missing on this device.");saveFile(b,"episode.mp4")})}>Save final MP4</Button>}{finalUrl&&<video src={finalUrl} controls playsInline style={{display:"block",width:"100%",maxWidth:360}}/>}<Button disabled={!project.shots.length} onClick={()=>saveFile(new Blob([JSON.stringify({title:project.title,script:project.script,shots:project.shots},null,2)],{type:"application/json"}),"shot-plan.json")}>Export shot plan</Button></section>
 <p>Local archive is browser-specific and may be cleared by browser storage settings. Download approved assets before stopping the GPU.</p>
 </div></main>
}
