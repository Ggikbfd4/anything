FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 WHISPER_MODEL=tiny CPU_THREADS=2
# libass renders the burned-in captions, libgl/libglib support MediaPipe and
# OpenCV, and libgomp is used by the ONNX runtime.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg libass9 libgl1 libglib2.0-0 libgomp1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
# The same OFL fonts the browser preview uses; libass must not depend on host fonts.
COPY fonts ./fonts
RUN mkdir -p /data /app/models/vision
ENV CLIP_DATA_DIR=/data CLIP_FONT_DIR=/app/fonts CLIP_VISION_DIR=/app/models/vision
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
