"""Private HTTP adapter for local faster-whisper. One inference at a time."""
import hmac
import io
import json
import logging
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from faster_whisper import WhisperModel
from validation import MAX_BYTES, filter_segments, validate_wav

logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(message)s")
MODEL_NAME = os.getenv("WHISPER_MODEL", "small")
LANGUAGE = os.getenv("WHISPER_LANGUAGE", "ru")
SECRET = os.getenv("STT_SHARED_SECRET", "")
HOTWORDS = os.getenv("WHISPER_HOTWORDS", "").strip() or None
model = None
inference_lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    # Suppress HTTP access logs; do not print request bodies or decoded text.
    def log_message(self, *_args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def respond(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        if self.path != "/health":
            self.respond(404, {"error": "Not found"})
        else:
            self.respond(200 if model is not None else 503,
                         {"ready": model is not None, "model": MODEL_NAME})

    def do_POST(self):
        if self.path != "/transcribe":
            self.respond(404, {"error": "Not found"})
            return
        if SECRET and not hmac.compare_digest(self.headers.get("X-STT-Key", "").encode(), SECRET.encode()):
            self.respond(401, {"error": "Unauthorized"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.respond(400, {"error": "Invalid Content-Length"})
            return
        if length <= 44 or length > MAX_BYTES:
            self.respond(413, {"error": "Invalid audio size"})
            return
        if model is None:
            self.respond(503, {"error": "Model not ready"})
            return
        # Avoid a second server-side backlog after the bot's bounded work queue.
        if not inference_lock.acquire(blocking=False):
            self.respond(429, {"error": "Recognizer busy"})
            return
        try:
            payload = self.rfile.read(length)
            if len(payload) != length:
                raise ValueError("Truncated request")
            validate_wav(payload)
            segments, _info = model.transcribe(
                io.BytesIO(payload), language=LANGUAGE, beam_size=3,
                vad_filter=True, vad_parameters={"min_silence_duration_ms": 250},
                condition_on_previous_text=False, temperature=0,
                no_speech_threshold=0.55, log_prob_threshold=-0.8,
                compression_ratio_threshold=2.4, hotwords=HOTWORDS,
            )
            self.respond(200, filter_segments(segments))
        except ValueError:
            self.respond(400, {"error": "Invalid WAV"})
        except (TimeoutError, ConnectionError):
            pass
        except Exception:
            # Exception details can contain input data; log only a static message.
            logging.error("Transcription failed; check model files, CPU and memory")
            self.respond(500, {"error": "Transcription failed"})
        finally:
            inference_lock.release()


def main():
    global model
    model = WhisperModel(
        MODEL_NAME, device="cpu", compute_type="int8",
        cpu_threads=int(os.getenv("WHISPER_THREADS", "4")), num_workers=1,
        download_root=os.getenv("WHISPER_CACHE", "./models"),
    )
    print(f"STT ready: {MODEL_NAME} (CPU int8)", flush=True)
    host = os.getenv("STT_HOST", "127.0.0.1")
    ThreadingHTTPServer((host, 8000), Handler).serve_forever()


if __name__ == "__main__":
    main()
