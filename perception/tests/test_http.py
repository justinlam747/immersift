import json
from pathlib import Path
import sys
import threading
import unittest
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker import make_handler


class FakeSegmenter:
    device_name = "test GPU"

    def __init__(self):
        self.lock = threading.Lock()

    def segment(self, body):
        return {"seq": body["seq"], "time": body["time"], "masks": [], "inferenceMs": 1, "model": "sam2.1-tiny"}


class WorkerHTTP(unittest.TestCase):
    def setUp(self):
        self.segmenter = FakeSegmenter()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.segmenter))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()

    def request(self, path, data=None, headers=None):
        try:
            response = urlopen(Request(self.url + path, data=data, headers=headers or {}), timeout=2)
        except HTTPError as error:
            response = error
        with response:
            return response.status, json.loads(response.read())

    def test_health_and_capture_preserve_frame_identity(self):
        status, health = self.request("/health")
        self.assertEqual(status, 200); self.assertEqual(health["device"], "test GPU")
        status, result = self.request("/segment", json.dumps({"seq": 3, "time": .1}).encode())
        self.assertEqual(status, 200); self.assertEqual(result["seq"], 3); self.assertEqual(result["time"], .1)

    def test_second_inference_is_rejected_instead_of_queued(self):
        self.segmenter.lock.acquire()
        try:
            status, _ = self.request("/segment", b"{}")
            self.assertEqual(status, 429)
        finally:
            self.segmenter.lock.release()

    def test_invalid_and_oversized_bodies_cannot_enter_inference(self):
        self.assertEqual(self.request("/segment", b"invalid")[0], 400)
        self.assertEqual(self.request("/segment", b"[]")[0], 400)
        self.assertEqual(self.request("/segment", b"{}", {"Content-Length": "700001"})[0], 413)

    def test_unknown_endpoint_returns_json_404(self):
        self.assertEqual(self.request("/unknown")[0], 404)
        self.assertEqual(self.request("/unknown", b"{}")[0], 404)


if __name__ == "__main__":
    unittest.main()
