"""Measure warm SAM compute, not physical accuracy or phone-to-preview latency."""
import argparse
import json
from pathlib import Path
import statistics

from worker import Segmenter
from sample_capture import make_capture


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frames", type=int, default=10)
    parser.add_argument("--hands", type=int, choices=(1, 2), default=2)
    parser.add_argument("--checkpoint", default=str(Path(__file__).resolve().parents[1] / "data/perception/sam2.1_hiera_tiny.pt"))
    args = parser.parse_args()
    if args.frames < 1:
        parser.error("--frames must be positive")
    body = make_capture(args.hands)
    segmenter = Segmenter(args.checkpoint, "cuda")
    # Decoder warmup uses the same complete prompt shape as the measured calls.
    segmenter.segment(body)
    durations = []
    for frame in range(args.frames):
        body["seq"], body["time"] = frame, frame / 30
        result = segmenter.segment(body)
        durations.append(result["inferenceMs"])
    print(json.dumps({"device": segmenter.device_name, "hands": args.hands, "frames": len(durations), "medianInferenceMs": statistics.median(durations),
                      "maxInferenceMs": max(durations), "masksOnLastFrame": len(result["masks"]),
                      "scope": "warm SAM model compute only; generated image; excludes Wi-Fi and preview"}, indent=2))
    segmenter.close()


if __name__ == "__main__":
    main()
