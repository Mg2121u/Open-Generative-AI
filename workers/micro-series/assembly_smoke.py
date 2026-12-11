"""CPU-only integration smoke test; generated test patterns, no paid calls."""
import json, subprocess, sys, tempfile
from pathlib import Path

def run(*args):
    subprocess.run(list(map(str,args)),check=True,timeout=100,stdout=subprocess.DEVNULL)
with tempfile.TemporaryDirectory() as t:
    p=Path(t)
    (p/"shots").mkdir();(p/"audio").mkdir()
    ff=["ffmpeg","-hide_banner","-loglevel","error","-y"]
    run(*ff,"-f","lavfi","-i","color=c=blue:s=480x854:r=24:d=3","-c:v","libx264","-pix_fmt","yuv420p",p/"shots/a.mp4")
    run(*ff,"-f","lavfi","-i","color=c=red:s=480x854:r=24:d=3","-c:v","libx264","-pix_fmt","yuv420p",p/"shots/b.mp4")
    for name,freq in [("voice",440),("music",220),("fx",660)]:
        run(*ff,"-f","lavfi","-i",f"sine=frequency={freq}:duration=1","-c:a","pcm_s16le",p/f"audio/{name}.wav")
    m={"shots":[{"video":"shots/a.mp4","seconds":3,"approved":True,"line":"Test","dialogue":"audio/voice.wav","lip_sync_approved":True},{"video":"shots/b.mp4","seconds":3,"approved":True}],"music":"audio/music.wav","effects":[{"audio":"audio/fx.wav","at":3.1,"gain":0.2}]}
    (p/"episode.json").write_text(json.dumps(m))
    run(sys.executable,"/worker/assemble_episode.py",p/"episode.json",p/"output.mp4")
    probe=subprocess.check_output(["ffprobe","-v","error","-show_streams","-show_format","-of","json",str(p/"output.mp4")],text=True)
    d=json.loads(probe)
    assert {"audio","video"}.issubset({x["codec_type"] for x in d["streams"]})
    assert abs(float(d["format"]["duration"])-6)<0.12
    v=next(x for x in d["streams"] if x["codec_type"]=="video")
    assert (v["width"],v["height"],v["r_frame_rate"])==(480,854,"24/1")
    print("Episode assembly smoke passed: two distinct clips, audio mix, six seconds, 480x854 at 24 fps.")
