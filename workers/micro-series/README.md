# Micro-series GPU pilot
This isolated worker uses the official Apache-2.0 Wan2.2 TI2V 5B model. The 720-class source is resized to vertical 480x854 at 24 fps. No external generation API or automatic paid fallback.
## Deployment
Use a separate single-replica CUDA Linux container on the rented 24 GB GPU. Do not replace the working Qwen worker. Stop the idle service when unused. Allocate enough disk for the 34.2 GB checkpoint plus CUDA environment and job outputs; use persistent storage for /models and /data. Allow ample host RAM for CPU offload.
Install the official Wan2.2 repo and its requirements using the upstream installation instructions:
https://github.com/Wan-Video/Wan2.2
Clone to /opt/Wan2.2, install ffmpeg and the matching CUDA/PyTorch dependencies, then install fastapi, uvicorn, boto3, pillow, huggingface_hub. Download weights:
```sh
hf download Wan-AI/Wan2.2-TI2V-5B --local-dir /models/Wan2.2-TI2V-5B
```
Provide only VIDEO_WORKER_TOKEN (random secret). Pilot videos use temporary local storage and authenticated downloads. Save the video before stopping the worker; preemption can erase it.
```sh
uvicorn video_worker:app --host 0.0.0.0 --port 8000 --workers 1
```
On Vercel branch preview only, set VIDEO_GPU_ENDPOINT (HTTPS gateway) and VIDEO_GPU_TOKEN (same secret). Existing STUDIO_ACCESS_TOKEN is used for owner authentication. Open /micro-series. No secrets should be committed.
## Acceptance
Run one 3-second portrait shot, then 5-second shot. Check GPU peak VRAM, render time, 480x854 output, 24 fps, motion, identity and storage download. Record GPU cost with measured runtime and cold-start cost. Do not begin season renders until the pilot passes.
Dialogue, lip-sync and music assembly are separate phases, not implemented by this shot worker.

Build trigger: rebuild the pilot after repository Actions are enabled.

Actions fork activation confirmed by owner; rebuild candidate.
