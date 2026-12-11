"use client";
import {useEffect,useState} from "react";
export default function MicroSeries(){
 const [token,setToken]=useState(""),[prompt,setPrompt]=useState(""),[frame,setFrame]=useState(""),[seconds,setSeconds]=useState(3),[seed,setSeed]=useState(42),[id,setId]=useState(""),[job,setJob]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const [recoverId,setRecoverId]=useState("");
 const jobKey="micro-series-last-job-v1";
 useEffect(()=>{
  try{const previous=localStorage.getItem(jobKey);if(previous&&/^[a-f0-9]{32}$/.test(previous)){setId(previous);setRecoverId(previous);setJob({status:"RECOVERING"});}}catch{}
 },[]);
 function rememberJob(value){
  setId(value);setRecoverId(value);
  try{localStorage.setItem(jobKey,value)}catch{}
 }
 async function recover(){
  const value=recoverId.trim().toLowerCase();
  if(!token||!/^[a-f0-9]{32}$/.test(value)){setError("Enter your owner access token and the 32-character job ID.");return;}
  setBusy(true);setError("");
  try{
   const r=await fetch("/api/micro-series/shot?id="+encodeURIComponent(value),{headers:{Authorization:"Bearer "+token},cache:"no-store"});
   const d=await r.json();if(!r.ok)throw Error(d.error||"Job lookup failed");
   rememberJob(value);setJob(d);setUncertain(false);setVideoUrl("");
  }catch(e){setError(e.message)}finally{setBusy(false)}
 }
 async function upload(file){
  if(!file)return;
  try{
   if(file.size>12000000||!["image/jpeg","image/png","image/webp"].includes(file.type))throw Error("Choose a JPEG, PNG or WebP under 12 MB.");
   const image=await createImageBitmap(file),canvas=document.createElement("canvas");
   canvas.width=704;canvas.height=1280;const s=Math.max(704/image.width,1280/image.height);
   canvas.getContext("2d").drawImage(image,(704-image.width*s)/2,(1280-image.height*s)/2,image.width*s,image.height*s);
   image.close();const value=canvas.toDataURL("image/jpeg",0.85);
   if(value.length>1850000)throw Error("Image too large.");setFrame(value);setError("");
  }catch(e){setError(e.message)}
 }
 async function submit(e){
  e.preventDefault();setBusy(true);setError("");setJob(null);setVideoUrl("");
  try{
   const r=await fetch("/api/micro-series/shot",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({prompt,start_frame:frame,seconds,seed})});
   const d=await r.json();if(!r.ok){if(r.status===503&&d.error?.includes("uncertain"))setUncertain(true);throw Error(d.error||"Submission rejected")}
   rememberJob(d.id);setJob(d);
  }catch(e){setError(e.message);if(e instanceof TypeError)setUncertain(true)}finally{setBusy(false)}
 }
 useEffect(()=>{
  if(!id||!token||["COMPLETED","ERROR","NOT_FOUND"].includes(job?.status))return;
  let cancelled=false;
  const timer=setTimeout(async()=>{
   try{const r=await fetch("/api/micro-series/shot?id="+encodeURIComponent(id),{headers:{Authorization:"Bearer "+token},cache:"no-store"});const d=await r.json();if(cancelled)return;if(!r.ok){setError(d.error);setJob(x=>({...x,status:r.status===404?"NOT_FOUND":"RECOVERING"}));return;}setJob(d);setError("")}
   catch(e){if(!cancelled){setError("Worker unreachable; checking the same job.");setJob(x=>({...x,status:"RECOVERING"}))}}
  },5000);
  return()=>{cancelled=true;clearTimeout(timer)};
 },[id,token,job]);
 const [videoUrl,setVideoUrl]=useState("");
 useEffect(()=>()=>{if(videoUrl)URL.revokeObjectURL(videoUrl)},[videoUrl]);
 async function download(){try{const r=await fetch("/api/micro-series/shot?id="+encodeURIComponent(id)+"&download=1",{headers:{Authorization:"Bearer "+token}});if(!r.ok)throw Error("Video download failed; keep worker running.");setVideoUrl(URL.createObjectURL(await r.blob()));setError("")}catch(e){setError(e.message)}}
 const locked=busy||uncertain||(id&&!["COMPLETED","ERROR","NOT_FOUND"].includes(job?.status));
 return <main style={{maxWidth:800,margin:"auto",padding:32,color:"white",background:"#14141b",minHeight:"100vh",fontFamily:"system-ui"}}>
 <a href="/creator-studio">← Creator Studio</a><h1>Micro-series · Shot Studio</h1><p><a href="/micro-series/episode" style={{color:"#b5c8ff"}}>Open episode workspace →</a></p><p>Self-hosted Wan 2.2 5B · 480p vertical · 24 fps · no paid fallback</p>
 <form onSubmit={submit} style={{display:"grid",gap:14}}><label>Owner access token <input type="password" required value={token} onChange={e=>setToken(e.target.value)}/></label><label>Qwen storyboard still <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>upload(e.target.files?.[0])}/></label>{frame&&<img src={frame} alt="Start frame" style={{width:160}}/>}<label>Shot action and camera direction <textarea required maxLength={4000} value={prompt} onChange={e=>setPrompt(e.target.value)} rows={5} style={{width:"100%",color:"black"}}/></label><label>Duration <select value={seconds} onChange={e=>setSeconds(Number(e.target.value))}><option value={3}>3 seconds</option><option value={4}>4 seconds</option><option value={5}>5 seconds</option></select></label><label>Seed <input type="number" min={0} max={2147483647} value={seed} onChange={e=>setSeed(Number(e.target.value))}/></label><button type="submit" disabled={!!locked||!token||!frame||!prompt.trim()}>Render one shot</button></form>
 <section style={{marginTop:24,borderTop:"1px solid #444",paddingTop:16}}><h2>Recover existing render</h2><p>The most recent job ID is saved on this device. Enter your owner token and recover a previous job without starting another render. Older files are only available while the original GPU instance retains them.</p><label>Job ID <input value={recoverId} onChange={e=>setRecoverId(e.target.value)} placeholder="32-character job ID" style={{width:"100%",maxWidth:380}}/></label><button type="button" disabled={busy||!token||!/^[a-f0-9]{32}$/i.test(recoverId.trim())} onClick={recover}>Recover job / check status</button></section>
 {id&&<p>Job {id} · {job?.status}</p>}{error&&<p role="alert">{error}</p>}{job?.error&&<p>{job.error}</p>}{job?.elapsed&&<p>Worker seconds: {Math.round(job.elapsed)}</p>}{job?.download_ready&&<button type="button" onClick={download}>Load rendered shot</button>}{videoUrl&&<><video controls playsInline src={videoUrl} style={{width:"min(100%,360px)"}}/><p><a href={videoUrl} download="shot.mp4">Save MP4 before stopping GPU</a></p></>}
 <p>Dialogue and sound assembly are not enabled in this pilot.</p></main>
}
