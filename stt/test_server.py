import http.client
import io
import json
import threading
import unittest
import wave
from http.server import ThreadingHTTPServer
from types import SimpleNamespace

import server
from faster_whisper.audio import decode_audio


def valid_wav():
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(2)
        audio.setsampwidth(2)
        audio.setframerate(48_000)
        audio.writeframes(b"\0" * 192_000)
    return output.getvalue()


class FakeModel:
    def transcribe(self, payload, **kwargs):
        assert kwargs["vad_filter"] is True
        assert kwargs["condition_on_previous_text"] is False
        assert payload.read(4) == b"RIFF"
        return iter([SimpleNamespace(text="Пантера", no_speech_prob=0.05,
                                    avg_logprob=-0.2, compression_ratio=1)]), None


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.original_model, self.original_secret = server.model, server.SECRET
        server.model = FakeModel()
        server.SECRET = "test-key"
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=2)
        server.model, server.SECRET = self.original_model, self.original_secret

    def request(self, method, path, payload=None, authorized=True):
        connection = http.client.HTTPConnection(*self.httpd.server_address, timeout=3)
        try:
            headers = {"X-STT-Key": "test-key"} if authorized else {}
            connection.request(method, path, payload, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def test_health_and_real_http_wav_contract(self):
        decoded = decode_audio(io.BytesIO(valid_wav()))
        self.assertEqual(decoded.shape, (16_000,))
        self.assertEqual(self.request("GET", "/health")[0], 200)
        status, result = self.request("POST", "/transcribe", valid_wav())
        self.assertEqual(status, 200)
        self.assertEqual(result["text"], "Пантера")
        self.assertGreater(result["confidence"], 0.8)

    def test_unauthorized_invalid_and_overload_requests(self):
        self.assertEqual(self.request("POST", "/transcribe", valid_wav(), authorized=False)[0], 401)
        self.assertEqual(self.request("POST", "/transcribe", b"garbage" * 20)[0], 400)
        self.assertEqual(self.request("POST", "/transcribe", b"tiny")[0], 413)
        self.assertEqual(self.request("GET", "/wrong")[0], 404)
        server.inference_lock.acquire()
        try:
            self.assertEqual(self.request("POST", "/transcribe", valid_wav())[0], 429)
        finally:
            server.inference_lock.release()


if __name__ == "__main__":
    unittest.main()
