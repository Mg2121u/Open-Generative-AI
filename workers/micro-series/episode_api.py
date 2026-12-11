"""Authenticated bounded episode upload, assembly and download."""
import hmac, os, re, sys, json, time, uuid, sqlite3, subprocess, zipfile, threading, shutil
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import Response

router=APIRouter()
ROOT=Path(os.getenv("JOB_DIR","/data/jobs"))/"episodes"
ROOT.mkdir(parents=True,exist_ok=True)
TOKEN=os.environ["VIDEO_WORKER_TOKEN"]
MAX=400_000_000
CHUNK=2_000_000
pool=ThreadPoolExecutor(max_workers=1)
lock=threading.Lock()
def auth(value):
    if not value or not hmac.compare_digest(value,"Bearer "+TOKEN):raise HTTPException(401,"Unauthorized")
def directory(id):
    if not re.fullmatch("[a-f0-9]{32}",id):raise HTTPException(400,"Invalid episode ID")
    p=ROOT/id
    if not p.is_dir():raise HTTPException(404,"Episode not found")
    return p
def write(p,data):
    tmp=p/"status.tmp";tmp.write_text(json.dumps(data));tmp.replace(p/"status.json")
def read(p):
    return json.loads((p/"status.json").read_text())
def render(p):
    try:
        write(p,{"status":"IN_PROGRESS"})
        extract=p/"assets";extract.mkdir()
        with zipfile.ZipFile(p/"input.zip") as z:
            entries=z.infolist()
            if not 1<=len(entries)<=100 or sum(e.file_size for e in entries)>MAX:raise ValueError("Archive size or file count exceeds limit")
            names=set()
            for e in entries:
                name=e.filename
                if not re.fullmatch(r"(?:episode\.json|(?:shots|audio)/[A-Za-z0-9._-]{1,180})",name) or name in names or e.is_dir():raise ValueError("Invalid archive entry")
                names.add(name)
                path=extract/name;path.parent.mkdir(exist_ok=True)
                with z.open(e) as src,path.open("wb") as dst:shutil.copyfileobj(src,dst)
        manifest=extract/"episode.json";m=json.loads(manifest.read_text())
        if not isinstance(m.get("shots"),list) or not 1<=len(m["shots"])<=24 or not isinstance(m.get("effects"),list) or not 1<=len(m["effects"])<=24:raise ValueError("Invalid episode manifest")
        if any(s.get("seconds") not in (3,4,5) for s in m["shots"]):raise ValueError("Invalid shot duration")
        out=p/"episode.mp4"
        run=subprocess.run([sys.executable,"/worker/assemble_episode.py",str(manifest),str(out)],capture_output=True,text=True,timeout=240)
        if run.returncode or not out.is_file() or not out.stat().st_size:
            detail=(run.stderr or "").strip().splitlines()
            msg=detail[-1][:350] if detail else "FFmpeg assembly failed"
            raise ValueError(msg)
        write(p,{"status":"COMPLETED","size":out.stat().st_size})
        shutil.rmtree(extract,ignore_errors=True);(p/"input.zip").unlink(missing_ok=True)
    except Exception as e:
        msg=str(e).replace(TOKEN,"[redacted]")[:400]
        write(p,{"status":"ERROR","error":msg})
        print(f"Episode {p.name}: {type(e).__name__}: {msg}",flush=True)
@router.post("/episodes",status_code=201)
async def begin(request:Request,authorization:str|None=Header(default=None)):
    auth(authorization);x=await request.json();size=x.get("size")
    if type(size) is not int or not 1<=size<=MAX:raise HTTPException(422,"Invalid archive size")
    with lock:
        if len(list(ROOT.iterdir()))>=12:raise HTTPException(409,"Episode storage limit reached")
        id=uuid.uuid4().hex;p=ROOT/id;p.mkdir();(p/"input.zip").touch()
        write(p,{"status":"UPLOADING","size":size,"received":0})
    return {"id":id,"status":"UPLOADING","received":0}
@router.put("/episodes/{id}/chunk")
async def chunk(id:str,request:Request,offset:int,authorization:str|None=Header(default=None)):
    auth(authorization);p=directory(id)
    b=await request.body()
    if not 1<=len(b)<=CHUNK:raise HTTPException(413,"Invalid upload chunk")
    with lock:
        d=read(p);file=p/"input.zip"
        if d["status"]!="UPLOADING":raise HTTPException(409,"Episode is not uploading")
        received=file.stat().st_size
        if offset!=received or received+len(b)>d["size"]:raise HTTPException(409,"Upload offset mismatch")
        with file.open("ab") as f:f.write(b)
        d["received"]=received+len(b);write(p,d)
    return d
@router.post("/episodes/{id}/start",status_code=202)
def start(id:str,authorization:str|None=Header(default=None)):
    auth(authorization);p=directory(id)
    with lock:
        d=read(p)
        if d["status"]!="UPLOADING":return d
        if (p/"input.zip").stat().st_size!=d["size"]:raise HTTPException(409,"Upload incomplete")
        write(p,{"status":"IN_QUEUE"});pool.submit(render,p)
    return {"status":"IN_QUEUE"}
@router.get("/episodes/{id}")
def status(id:str,authorization:str|None=Header(default=None)):
    auth(authorization);return read(directory(id))
@router.get("/episodes/{id}/video")
def video(id:str,offset:int=0,authorization:str|None=Header(default=None)):
    auth(authorization);p=directory(id);d=read(p);f=p/"episode.mp4"
    if d["status"]!="COMPLETED" or not f.is_file():raise HTTPException(409,"Episode not complete")
    size=f.stat().st_size
    if offset<0 or offset>=size:raise HTTPException(416,"Invalid download offset")
    with f.open("rb") as handle:handle.seek(offset);b=handle.read(CHUNK)
    return Response(b,media_type="application/octet-stream",headers={"Cache-Control":"no-store","X-Total-Bytes":str(size)})
