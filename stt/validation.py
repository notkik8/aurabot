"""Small, dependency-free guards. Audio and transcripts are never persisted."""
import io
import math
import wave

MAX_BYTES = 2_500_000


def validate_wav(payload: bytes) -> float:
    if len(payload) > MAX_BYTES:
        raise ValueError("Audio too large")
    try:
        with wave.open(io.BytesIO(payload), "rb") as audio:
            if (audio.getsampwidth() != 2 or audio.getnchannels() not in (1, 2)
                    or audio.getframerate() not in (16_000, 48_000)
                    or audio.getcomptype() != "NONE"):
                raise ValueError("Expected PCM16 mono/stereo at 16/48 kHz")
            duration = audio.getnframes() / audio.getframerate()
            if not 0.45 <= duration <= 15:
                raise ValueError("Expected 0.45 to 15 seconds of audio")
            expected = audio.getnframes() * audio.getnchannels() * audio.getsampwidth()
            if len(audio.readframes(audio.getnframes())) != expected:
                raise ValueError("Truncated WAV")
            return duration
    except (wave.Error, EOFError) as error:
        raise ValueError("Invalid WAV") from error


def filter_segments(segments):
    texts = []
    confidences = []
    for segment in segments:
        if (segment.no_speech_prob > 0.55 or segment.avg_logprob < -0.8
                or segment.compression_ratio > 2.4 or not segment.text.strip()):
            continue
        texts.append(segment.text.strip())
        confidences.append(math.exp(min(0, segment.avg_logprob)))
    return {"text": " ".join(texts), "confidence": min(confidences) if confidences else 0.0}
