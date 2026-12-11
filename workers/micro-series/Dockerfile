# GPU pilot candidate; validate on RTX 3090 before season production.
FROM pytorch/pytorch:2.5.1-cuda12.4-cudnn9-devel
ARG WAN_REV=main
ENV PYTHONUNBUFFERED=1 HF_HOME=/models/hf TORCH_CUDA_ARCH_LIST=8.6 MAX_JOBS=2
RUN apt-get update && apt-get install -y --no-install-recommends git ffmpeg libgl1 libglib2.0-0 build-essential && rm -rf /var/lib/apt/lists/*
RUN git clone https://github.com/Wan-Video/Wan2.2.git /opt/Wan2.2 && git -C /opt/Wan2.2 checkout "$WAN_REV" && git -C /opt/Wan2.2 rev-parse HEAD >/opt/Wan2.2/BUILD_REVISION
RUN grep -vE '^flash_attn' /opt/Wan2.2/requirements.txt >/tmp/wan-requirements.txt && pip install --no-cache-dir -r /tmp/wan-requirements.txt fastapi uvicorn pillow huggingface_hub einops scipy ninja packaging decord==0.6.0 librosa==0.11.0 peft==0.15.2 diffusers==0.33.1 transformers==4.51.3 huggingface_hub==0.36.2 && pip install --no-cache-dir --no-build-isolation flash-attn==2.7.4.post1
# Wan imports speech/animation modules eagerly, even for TI2V. Verify CLI imports
# without a GPU; only substitute the import-time default CUDA device in this test.
RUN python -c 'import decord, librosa, peft, torch, runpy, sys; torch.cuda.current_device=lambda: 0; sys.path.insert(0,"/opt/Wan2.2"); sys.argv=["generate.py","--help"]; runpy.run_path("/opt/Wan2.2/generate.py",run_name="__main__")'
WORKDIR /worker
COPY video_worker.py episode_api.py assemble_episode.py assembly_smoke.py .
RUN python -m py_compile /worker/video_worker.py /worker/episode_api.py /worker/assemble_episode.py && python /worker/assembly_smoke.py
RUN mkdir -p /models /data/jobs
EXPOSE 8000
CMD ["sh","-ec","hf download Wan-AI/Wan2.2-TI2V-5B --local-dir /models/Wan2.2-TI2V-5B && exec uvicorn video_worker:app --host :: --port 8000 --workers 1"]
