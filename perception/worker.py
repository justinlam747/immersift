"""Local SAM2.1 Tiny hand segmentation worker. RGB observations stay on the desktop."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
import io
import json
import math
from pathlib import Path
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from hand_masks import encode_runs, hand_prompts, mask_supported

MAX_BODY = 700_000
MODEL = "sam2.1-tiny"


class Segmenter:
    def __init__(self, checkpoint, device):
        self.lock = threading.Lock()
        # CUDA and CPU library handles stay on one thread across HTTP requests.
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sam-inference")
        try:
            self.executor.submit(self._initialize, checkpoint, device).result()
        except Exception:
            self.executor.shutdown(wait=True)
            raise

    def _initialize(self, checkpoint, device):
        import numpy as np
        import torch
        from PIL import Image
        from sam2.build_sam import build_sam2
        from sam2.sam2_image_predictor import SAM2ImagePredictor
        self.np, self.torch, self.Image = np, torch, Image
        if device == "cuda":
            if not torch.cuda.is_available():
                raise RuntimeError("CUDA PyTorch/GPU is unavailable. Install a build supporting this GPU.")
            capability = torch.cuda.get_device_capability()
            # Check the compiled architectures too: CUDA availability alone is insufficient on Blackwell.
            if capability[0] >= 12 and "sm_120" not in torch.cuda.get_arch_list():
                raise RuntimeError("This PyTorch build does not include Blackwell sm_120. Use CUDA 12.8 or newer PyTorch.")
        self.device = device
        self.predictor = SAM2ImagePredictor(build_sam2("configs/sam2.1/sam2.1_hiera_t.yaml", str(checkpoint), device=device))
        self.device_name = torch.cuda.get_device_name() if device == "cuda" else "CPU (benchmark only)"
        # Exercise the image encoder before serving so compilation/initialization do not pollute capture latency.
        with torch.inference_mode(), self.context():
            self.predictor.set_image(np.zeros((360, 640, 3), dtype=np.uint8))
            # Warm both hand prompt shapes, including the box decoder path used by actual captures.
            for count in (11, 16):
                self.predictor.predict(point_coords=np.array([[320, 180]] * count, dtype=np.float32),
                                       point_labels=np.ones(count, dtype=np.int32),
                                       box=np.array([280, 140, 360, 220], dtype=np.float32), multimask_output=False)
        if device == "cuda":
            torch.cuda.synchronize()
        # A nonblank representative capture also warms conditional decoder paths.
        # These masks are discarded and never emitted as observations.
        from sample_capture import make_capture
        self._segment(make_capture(1))
        self._segment(make_capture(2))

    def context(self):
        if self.device != "cuda":
            return nullcontext()
        dtype = self.torch.bfloat16 if self.torch.cuda.is_bf16_supported() else self.torch.float16
        return self.torch.autocast("cuda", dtype=dtype)

    def segment(self, body):
        return self.executor.submit(self._segment, body).result()

    def close(self):
        self.executor.shutdown(wait=True)

    def _segment(self, body):
        rgb = body.get("rgb", {})
        width, height = rgb.get("width"), rgb.get("height")
        seq, stamp, hands = body.get("seq"), body.get("time"), body.get("hands")
        if (not isinstance(seq, int) or isinstance(seq, bool) or not 0 <= seq <= 2**53 - 1
                or not isinstance(stamp, (int, float)) or not math.isfinite(stamp) or stamp < 0
                or not isinstance(width, int) or not isinstance(height, int) or not 1 <= width <= 640
                or not 1 <= height <= 640 or not isinstance(hands, list) or len(hands) > 2
                or any(not isinstance(hand, dict) or hand.get("side") not in ("Left", "Right") for hand in hands)
                or len({hand["side"] for hand in hands}) != len(hands)):
            raise ValueError("Invalid RGB capture and hand prompts.")
        encoded = rgb.get("jpeg")
        if not isinstance(encoded, str) or len(encoded) > MAX_BODY:
            raise ValueError("Invalid JPEG data.")
        raw = base64.b64decode(encoded, validate=True)
        if not raw.startswith(b"\xff\xd8") or not raw.endswith(b"\xff\xd9"):
            raise ValueError("RGB capture must be JPEG.")
        with self.Image.open(io.BytesIO(raw)) as image:
            if image.size != (width, height):
                raise ValueError("JPEG dimensions do not match capture metadata.")
            image = self.np.array(image.convert("RGB"))
        prompts = [(hand, hand_prompts(hand, hands, width, height)) for hand in hands]
        prompts = [(hand, prompt) for hand, prompt in prompts if prompt]
        started = time.perf_counter()
        masks = []
        if prompts:
            with self.torch.inference_mode(), self.context():
                self.predictor.set_image(image)
                for hand, prompt in prompts:
                    predicted, scores, _ = self.predictor.predict(
                        point_coords=self.np.asarray(prompt["points"], dtype=self.np.float32),
                        point_labels=self.np.asarray(prompt["labels"], dtype=self.np.int32),
                        box=self.np.asarray(prompt["box"], dtype=self.np.float32), multimask_output=False)
                    mask, score = predicted[0] > 0, float(scores[0])
                    if not mask_supported(mask, prompt, score):
                        continue
                    scale = min(1, 256 / width, 256 / height)
                    output_width, output_height = max(1, round(width * scale)), max(1, round(height * scale))
                    reduced = self.Image.fromarray(mask.astype(self.np.uint8) * 255).resize(
                        (output_width, output_height), self.Image.Resampling.NEAREST)
                    masks.append({"side": hand["side"], "width": output_width, "height": output_height,
                                  "runs": encode_runs(self.np.asarray(reduced).ravel()),
                                  "score": min(1, max(0, score))})
        if self.device == "cuda":
            self.torch.cuda.synchronize()
        return {"seq": seq, "time": stamp, "masks": masks, "inferenceMs": (time.perf_counter() - started) * 1000,
                "model": MODEL}


def make_handler(segmenter, error=None):
    class Handler(BaseHTTPRequestHandler):
        def send_json(self, status, value):
            data = json.dumps(value, allow_nan=False, separators=(",", ":")).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path != "/health":
                self.send_json(404, {"error": "Unknown endpoint"})
            elif segmenter is None:
                self.send_json(503, {"state": "unavailable", "model": MODEL, "message": error})
            else:
                self.send_json(200, {"state": "ready", "model": MODEL, "device": segmenter.device_name})

        def do_POST(self):
            if self.path != "/segment":
                self.send_json(404, {"error": "Unknown endpoint"})
                return
            if segmenter is None:
                self.send_json(503, {"error": error})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= MAX_BODY:
                    self.send_json(413, {"error": "Capture exceeds payload budget"})
                    return
            except ValueError:
                self.send_json(400, {"error": "Invalid content length"})
                return
            if not segmenter.lock.acquire(blocking=False):
                self.send_json(429, {"error": "One capture is already being segmented"})
                return
            try:
                self.connection.settimeout(2)
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict):
                    raise ValueError("Capture must be an object")
                self.send_json(200, segmenter.segment(body))
            except (ValueError, KeyError, TypeError, OSError) as exc:
                self.send_json(400, {"error": str(exc)[:180]})
            except Exception as exc:
                print(f"SAM inference failed: {exc}", flush=True)
                self.send_json(500, {"error": "SAM inference failed"})
            finally:
                segmenter.lock.release()

        def log_message(self, *_args):
            pass
    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", default=str(Path(__file__).resolve().parents[1] / "data/perception/sam2.1_hiera_tiny.pt"))
    parser.add_argument("--device", choices=("cuda", "cpu"), default="cuda")
    parser.add_argument("--port", type=int, default=8767)
    args = parser.parse_args()
    error, segmenter = None, None
    try:
        if not Path(args.checkpoint).is_file():
            raise RuntimeError("SAM checkpoint missing. Run perception/setup.ps1 first.")
        segmenter = Segmenter(args.checkpoint, args.device)
        print(f"SAM2.1 Tiny ready on {segmenter.device_name}; http://127.0.0.1:{args.port}", flush=True)
    except Exception as exc:
        error = str(exc)[:180]
        print(f"SAM unavailable: {error}", flush=True)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(segmenter, error))
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if segmenter is not None:
            segmenter.close()


if __name__ == "__main__":
    main()
