import os, sys, subprocess, sqlite3, threading, time, uuid, base64, hmac, io, json
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from PIL import Image, ImageOps
from fastapi.responses import FileResponse
import re

ROOT=Path(os.environ.get("JOB_DIR","/data/jobs"))
ROOT.mkdir(parents=True,exist_ok=True)
WAN=Path(os.environ.get("WAN_REPO","/opt/Wan2.2"))
CKPT=Path(os.environ.get("WAN_CHECKPOINT","/models/Wan2.2-TI2V-5B"))
TOKEN=os.environ["VIDEO_WORKER_TOKEN"]

pool=ThreadPoolExecutor(max_workers=1)
lock=threading.Lock()
app=FastAPI()
from episode_api import router as episode_router
app.include_router(episode_router)
def db():
    c=sqlite3.connect(ROOT/"jobs.sqlite3",timeout=30)
    c.row_factory=sqlite3.Row
    return c
with db() as c:
    c.execute("CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, status TEXT, error TEXT, object_key TEXT, elapsed REAL)")
    c.execute("UPDATE jobs SET status='ERROR', error='Worker restarted; review before retrying' WHERE status IN ('IN_QUEUE','IN_PROGRESS')")
def auth(value):
    if not value or not hmac.compare_digest(value,"Bearer "+TOKEN):
        raise HTTPException(401,"Unauthorized")
def ready():
    return (WAN/"generate.py").is_file() and (CKPT/"config.json").is_file()
class Shot(BaseModel):
    prompt: str=Field(min_length=1,max_length=4000)
    start_frame: str=Field(max_length=1850000)
    seed: int=Field(default=42,ge=0,le=2147483647)
    seconds: int=Field(default=5,ge=3,le=5)
    profile: str=Field(default="standard",pattern="^(standard|fast)$")
def update(id,status,error=None,key=None,elapsed=None):
    with db() as c:
        c.execute("UPDATE jobs SET status=?,error=?,object_key=?,elapsed=? WHERE id=?",(status,error,key,elapsed,id))
def render(id,shot):
    started=time.monotonic()
    stage="model initialization or preprocessing"
    folder=ROOT/id
    try:
        update(id,"IN_PROGRESS")
        print(f"Render {id}: starting Wan generation", flush=True)
        frame=folder/"frame.jpg"
        raw=folder/"raw.mp4"
        out=folder/"shot.mp4"
        # Fast retry reduces the denoising workload and retimes the shorter
        # native 24 fps motion to the requested duration (16 unique frames/sec).
        fast=shot.profile=="fast"
        frames=shot.seconds*(16 if fast else 24)+1
        # Experimental lower-area TI2V pilot: upstream CLI permits 480*832
        # for other tasks; TI2V uses a dynamic, stride-aligned max-area calculation.
        # Enable this size only for this invocation, without modifying model weights.
        launcher="import sys,runpy; sys.path.insert(0,sys.argv[1]); import wan.configs as c; c.SUPPORTED_SIZES['ti2v-5B'] += ('480*832',); root=sys.argv.pop(1); sys.argv[0]=root+'/generate.py'; runpy.run_path(sys.argv[0],run_name='__main__')"
        steps=8 if fast else 12
        timeout=900
        cmd=[sys.executable,"-c",launcher,str(WAN),"--task","ti2v-5B","--size","480*832","--sample_steps",str(steps),"--ckpt_dir",str(CKPT),"--offload_model","True","--convert_model_dtype","--t5_cpu","--image",str(frame),"--prompt",shot.prompt,"--frame_num",str(frames),"--base_seed",str(shot.seed),"--save_file",str(raw)]
        try:
            gpu=subprocess.run(["nvidia-smi","--query-gpu=name,memory.total,memory.free","--format=csv,noheader"],capture_output=True,text=True,timeout=5).stdout.strip()
            print(f"Render {id}: GPU {gpu}",flush=True)
        except Exception:
            pass
        print(f"Render {id}: {shot.profile} profile, {frames} frames, {steps} sampling steps, {timeout}s cap",flush=True)
        with (folder/"render.log").open("w") as log:
            proc=subprocess.Popen(cmd,cwd=WAN,stdout=log,stderr=subprocess.STDOUT)
            try:
                while True:
                    try:
                        code=proc.wait(timeout=min(15,max(0.1,timeout-(time.monotonic()-started))))
                        if code: raise subprocess.CalledProcessError(code,cmd)
                        break
                    except subprocess.TimeoutExpired:
                        elapsed=time.monotonic()-started
                        if elapsed>=timeout:
                            raise subprocess.TimeoutExpired(cmd,timeout)
                        with (folder/"render.log").open("rb") as source:
                            source.seek(max(0,(folder/"render.log").stat().st_size-16384))
                            tail=source.read().decode(errors="replace")
                        progress=re.findall(r"(\d{1,3})%\|[^\r\n]*?\|\s*(\d+)\s*/\s*(\d+)",tail)
                        stage=f"sampling {progress[-1][1]}/{progress[-1][2]}" if progress else "model initialization or preprocessing"
                        print(f"Render {id}: {int(elapsed)}s, {stage}",flush=True)
                        update(id,"IN_PROGRESS",elapsed=elapsed)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
        subprocess.run(["ffmpeg","-nostdin","-y","-i",str(raw),"-vf",("setpts=1.5*PTS," if fast else "")+"scale=480:854:force_original_aspect_ratio=increase,crop=480:854,setsar=1,fps=24","-r","24","-t",str(shot.seconds),"-an","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart",str(out)],check=True,timeout=120,capture_output=True)
        print(f"Render {id}: completed", flush=True)
        key="shot.mp4"
        update(id,"COMPLETED",key=key,elapsed=time.monotonic()-started)
        raw.unlink(missing_ok=True)
    except Exception as exc:
        # Surface only technical exception lines, not prompts, tokens or source images.
        try:
            raw_log=(folder/"render.log").read_text(errors="replace")[-32000:]
        except OSError:
            raw_log=""
        stderr=getattr(exc,"stderr",None)
        if isinstance(stderr,bytes): stderr=stderr.decode(errors="replace")
        details=raw_log+"\n"+(stderr or "")
        matches=[line.strip() for line in details.splitlines() if re.match(r"^(?:[\w.]+(?:Error|Exception)|Error|AssertionError|RuntimeError|ValueError|ImportError|ModuleNotFoundError|TypeError|torch\.OutOfMemoryError|generate\.py: error):",line.strip())]
        message=type(exc).__name__
        if isinstance(exc,subprocess.CalledProcessError):
            message+=f" (exit {exc.returncode})"
        if matches:
            detail=matches[-1].replace(shot.prompt,"[prompt redacted]").replace(TOKEN,"[redacted]")
            detail=re.sub(r"(?i)(?:bearer\s+|hf_)[A-Za-z0-9_\-]+","[redacted]",detail)
            message+=": "+detail[:650]
        elif "CUDA out of memory" in details:
            message+=": CUDA out of memory"
        elif isinstance(exc,subprocess.TimeoutExpired):
            message+=f": {shot.profile} render exceeded 15-minute cap; last stage: {stage}; {frames} source frames, {steps} steps"
        print(f"Render {id} failed: {message}",flush=True)
        update(id,"ERROR",error=message,elapsed=time.monotonic()-started)
@app.get("/healthz")
def health():
    return {"ok":True}
@app.get("/readyz")
def readiness():
    if not ready(): raise HTTPException(503,"Model not installed")
    return {"ready":True,"model":"wan2.2-ti2v-5b"}
@app.post("/jobs",status_code=202)
def submit(shot:Shot,authorization:str|None=Header(default=None)):
    auth(authorization)
    if not ready(): raise HTTPException(503,"Model not ready")
    try:
        prefix,data=shot.start_frame.split(",",1)
        if prefix!="data:image/jpeg;base64": raise ValueError()
        image=Image.open(io.BytesIO(base64.b64decode(data,validate=True)))
        if image.width*image.height>4_000_000: raise ValueError()
        image=ImageOps.fit(image.convert("RGB"),(704,1280))
    except Exception: raise HTTPException(422,"Use a valid compact JPEG")
    with lock,db() as c:
        if c.execute("SELECT count(*) FROM jobs WHERE status IN ('IN_QUEUE','IN_PROGRESS')").fetchone()[0]>=1:
            raise HTTPException(409,"One job at a time during GPU pilot")
        id=uuid.uuid4().hex
        folder=ROOT/id
        folder.mkdir()
        image.save(folder/"frame.jpg",quality=92)
        c.execute("INSERT INTO jobs(id,status) VALUES (?,?)",(id,"IN_QUEUE"))
    pool.submit(render,id,shot)
    return {"id":id,"status":"IN_QUEUE"}
@app.get("/jobs/{id}")
def status(id:str,authorization:str|None=Header(default=None)):
    auth(authorization)
    with db() as c:
        row=c.execute("SELECT * FROM jobs WHERE id=?",(id,)).fetchone()
    if row is None: raise HTTPException(404,"Unknown job")
    value=dict(row)
    key=value.pop("object_key")
    value["download_ready"]=bool(key and (ROOT/id/"shot.mp4").is_file())
    if value["status"]=="IN_PROGRESS":
        try:
            log=ROOT/id/"render.log"
            with log.open("rb") as source:
                source.seek(max(0,log.stat().st_size-16384));tail=source.read().decode(errors="replace")
            progress=re.findall(r"(\d{1,3})%\|[^\r\n]*?\|\s*(\d+)\s*/\s*(\d+)",tail)
            value["stage"]=f"sampling {progress[-1][1]}/{progress[-1][2]}" if progress else "model initialization or preprocessing"
        except OSError:
            value["stage"]="model initialization"
    return value

@app.get("/jobs/{id}/video")
def video(id:str,authorization:str|None=Header(default=None)):
    auth(authorization)
    if not re.fullmatch(r"[a-f0-9]{32}",id): raise HTTPException(404,"Unknown job")
    with db() as c:
        row=c.execute("SELECT status FROM jobs WHERE id=?",(id,)).fetchone()
    path=ROOT/id/"shot.mp4"
    if row is None or row["status"]!="COMPLETED" or not path.is_file(): raise HTTPException(404,"Video unavailable")
    return FileResponse(path,media_type="video/mp4",headers={"Cache-Control":"no-store"})
