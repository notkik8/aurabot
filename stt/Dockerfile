FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 WHISPER_CACHE=/app/models STT_HOST=0.0.0.0
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY stt/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt && useradd --uid 10001 --create-home stt && mkdir /app/models && chown stt:stt /app/models
COPY --chown=stt:stt stt/server.py stt/validation.py ./
USER stt
CMD ["python", "server.py"]
