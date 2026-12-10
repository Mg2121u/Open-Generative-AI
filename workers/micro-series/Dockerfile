# GPU pilot candidate; validate on RTX 3090 before season production.
FROM pytorch/pytorch:2.5.1-cuda12.4-cudnn9-devel
ARG WAN_REV=main
ENV PYTHONUNBUFFERED=1 HF_HOME=/models/hf TORCH_CUDA_ARCH_LIST=8.6 MAX_JOBS=2
RUN apt-get update && apt-get install -y --no-install-recommends git ffmpeg libgl1 libglib2.0-0 build-essential && rm -rf /var/lib/apt/lists/*
RUN git clone https://github.com/Wan-Video/Wan2.2.git /opt/Wan2.2 && git -C /opt/Wan2.2 checkout "$WAN_REV" && git -C /opt/Wan2.2 rev-parse HEAD >/opt/Wan2.2/BUILD_REVISION
RUN grep -vE '^flash_attn' /opt/Wan2.2/requirements.txt >/tmp/wan-requirements.txt && pip install --no-cache-dir -r /tmp/wan-requirements.txt fastapi uvicorn boto3 pillow huggingface_hub einops scipy ninja packaging && pip install --no-cache-dir --no-build-isolation flash-attn==2.7.4.post1
WORKDIR /worker
COPY video_worker.py .
RUN mkdir -p /models /data/jobs
EXPOSE 8000
CMD ["sh","-ec","hf download Wan-AI/Wan2.2-TI2V-5B --local-dir /models/Wan2.2-TI2V-5B && exec uvicorn video_worker:app --host 0.0.0.0 --port 8000 --workers 1"]
