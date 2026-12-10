"""Assemble approved shot files and supplied ElevenLabs/Suno audio, without API spend."""
import argparse, json, subprocess, tempfile
from pathlib import Path

def run(*args):
    subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-nostdin","-y",*map(str,args)],check=True)
def duration(path, stream):
    p=subprocess.run(["ffprobe","-v","error","-select_streams",stream,"-show_entries","stream=duration:format=duration","-of","json",str(path)],capture_output=True,text=True,check=True)
    data=json.loads(p.stdout)
    if not data.get("streams"): raise ValueError(f"No {stream} stream in {path}")
    return float(data["streams"][0].get("duration") or data["format"]["duration"])
def assemble(manifest_path,output):
    root=manifest_path.resolve().parent
    m=json.loads(manifest_path.read_text())
    def asset(path):
        p=(root/path).resolve()
        if not p.is_relative_to(root) or not p.is_file(): raise ValueError(f"Missing or invalid asset: {path}")
        return p
    shots=m["shots"]
    if not shots or not any(s.get("dialogue") for s in shots): raise ValueError("Dialogue-bearing episode requires dialogue audio.")
    if not m.get("music"): raise ValueError("Supply soundtrack before assembling.")
    if not m.get("effects"): raise ValueError("Supply timed ambience or sound effects before assembling.")
    output=output.resolve()
    with tempfile.TemporaryDirectory() as tmp:
        temp=Path(tmp); parts=[]; total=0
        for i,shot in enumerate(shots):
            if shot.get("approved") is not True: raise ValueError(f"Shot {i+1} not approved.")
            video=asset(shot["video"])
            seconds=round(float(shot["seconds"])*24)/24
            if seconds<=0 or seconds>60: raise ValueError("Invalid shot length.")
            if duration(video,"v:0")+0.05<seconds: raise ValueError(f"Shot {i+1} video too short.")
            offset=float(shot.get("dialogue_offset",0))
            if offset<0: raise ValueError("Negative dialogue offset.")
            if shot.get("dialogue"):
                if shot.get("lip_sync_approved") is not True: raise ValueError(f"Shot {i+1} requires approved lip-sync.")
                voice=asset(shot["dialogue"])
                if offset+duration(voice,"a:0")>seconds+0.02: raise ValueError(f"Dialogue would be cut in shot {i+1}; lengthen shot.")
                audio_input=["-i",voice]
                audio_filter=f"[1:a]aresample=48000,aformat=channel_layouts=stereo,adelay={round(offset*1000)}:all=1,apad[a]"
            else:
                if shot.get("line"): raise ValueError(f"Missing ElevenLabs dialogue in shot {i+1}.")
                audio_input=["-f","lavfi","-i","anullsrc=r=48000:cl=stereo"]
                audio_filter="[1:a]anull[a]"
            part=temp/f"part{i:04d}.mp4"
            run("-i",video,*audio_input,"-filter_complex","[0:v]scale=480:854:force_original_aspect_ratio=increase,crop=480:854,setsar=1,fps=24,format=yuv420p[v];"+audio_filter,"-map","[v]","-map","[a]","-t",seconds,"-c:v","libx264","-preset","fast","-crf","19","-c:a","aac","-b:a","192k","-ar","48000",part)
            parts.append(part);total+=seconds
        concat=temp/"concat.txt"
        concat.write_text("".join(f"file '{p.name}'\n" for p in parts))
        joined=temp/"joined.mp4"
        run("-f","concat","-safe","1","-i",concat,"-c","copy",joined)
        music=asset(m["music"])
        inputs=["-i",joined,"-stream_loop","-1","-i",music]
        filters=["[0:a]aresample=48000,aformat=channel_layouts=stereo,asplit=2[dialogue][duck]","[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.18[music]","[music][duck]sidechaincompress=threshold=0.02:ratio=8:attack=15:release=300[bed]"]
        labels=["[dialogue]","[bed]"]
        for i,e in enumerate(m["effects"],start=2):
            t=float(e["at"]);gain=float(e.get("gain",0.35))
            if not 0<=t<total or not 0<=gain<=1: raise ValueError("Invalid effect time/gain.")
            inputs+=["-i",asset(e["audio"])]
            filters.append(f"[{i}:a]aresample=48000,aformat=channel_layouts=stereo,volume={gain},adelay={round(t*1000)}:all=1[fx{i}]")
            labels.append(f"[fx{i}]")
        filters.append("".join(labels)+f"amix=inputs={len(labels)}:duration=first:normalize=0,alimiter=limit=0.9[mix]")
        run(*inputs,"-filter_complex",";".join(filters),"-map","0:v:0","-map","[mix]","-t",total,"-c:v","copy","-c:a","aac","-b:a","192k","-movflags","+faststart",output)
        print(json.dumps({"output":str(output),"seconds":total,"shots":len(shots)}))
if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("manifest",type=Path);parser.add_argument("output",type=Path)
    args=parser.parse_args()
    assemble(args.manifest,args.output)
