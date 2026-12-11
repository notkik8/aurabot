import io
import unittest
import wave
from types import SimpleNamespace

from validation import filter_segments, validate_wav


def wav(seconds=1, width=2):
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(2)
        audio.setsampwidth(width)
        audio.setframerate(48_000)
        audio.writeframes(b"\0" * int(48_000 * 2 * width * seconds))
    return output.getvalue()


class ValidationTests(unittest.TestCase):
    def test_wav_format_and_duration(self):
        self.assertEqual(validate_wav(wav()), 1)
        for invalid in [b"garbage", wav(0.1), wav(16), wav(width=1), wav()[:-100]]:
            with self.assertRaises(ValueError):
                validate_wav(invalid)

    def test_silence_low_confidence_and_repetitive_hallucinations_are_discarded(self):
        def segment(**overrides):
            values = dict(text="Пантера", no_speech_prob=0.05, avg_logprob=-0.2, compression_ratio=1)
            return SimpleNamespace(**(values | overrides))
        result = filter_segments([
            segment(), segment(no_speech_prob=0.9), segment(avg_logprob=-1.1),
            segment(compression_ratio=3), segment(text=" "),
        ])
        self.assertEqual(result["text"], "Пантера")
        self.assertGreater(result["confidence"], 0.8)
        self.assertEqual(filter_segments([]), {"text": "", "confidence": 0.0})


if __name__ == "__main__":
    unittest.main()
