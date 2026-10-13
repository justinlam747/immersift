import base64
import io
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import numpy as np
from PIL import Image
from hand_masks import encode_runs, hand_prompts, mask_supported


def hand(side="Left", offset=0):
    points = [[.5 + offset, .5, 0] for _ in range(21)]
    points[0] = [.5 + offset, .7, 0]
    for index, x in ((5, .4), (9, .45), (13, .5), (17, .55)):
        points[index] = [x + offset, .45, 0]
    return {"side": side, "landmarks": points}


class MaskHelpers(unittest.TestCase):
    def test_rle_starts_with_background_and_covers_every_pixel(self):
        for values, expected in (([1, 1, 0, 1], [0, 2, 1, 1]), ([0, 0], [2]), ([1, 1], [0, 2])):
            self.assertEqual(encode_runs(values), expected)
            self.assertEqual(sum(expected), len(values))

    def test_prompts_use_pixels_and_other_hand_is_negative(self):
        left, right = hand(), hand("Right", .3)
        result = hand_prompts(left, [left, right], 640, 360)
        self.assertGreater(result["points"][0][0], 200)
        self.assertIn(0, result["labels"])
        self.assertEqual(len(result["points"]), len(result["labels"]))
        self.assertTrue(all(0 <= point[0] < 640 and 0 <= point[1] < 360 for point in result["points"]))

    def test_overlapping_points_do_not_become_contradictory_negative_prompts(self):
        left, right = hand(), hand("Right")
        # Exact same positive interior points must not also be labeled background.
        result = hand_prompts(left, [left, right], 640, 360)
        positive = {tuple(p) for p, label in zip(result["points"], result["labels"]) if label}
        negative = {tuple(p) for p, label in zip(result["points"], result["labels"]) if not label}
        self.assertFalse(positive & negative)

    def test_cropped_or_degenerate_palms_do_not_create_a_fake_mask(self):
        broken = hand(); broken["landmarks"][5] = [2, .5, 0]; broken["landmarks"][9] = [2, .5, 0]
        self.assertIsNone(hand_prompts(broken, [broken], 640, 360))
        collapsed = {"side": "Left", "landmarks": [[.5, .5, 0]] * 21}
        self.assertIsNone(hand_prompts(collapsed, [collapsed], 640, 360))

    def test_rejects_background_blob_low_score_and_disagreeing_masks(self):
        prompts = hand_prompts(hand(), [hand()], 100, 100)
        valid = np.zeros((100, 100), dtype=bool); valid[35:75, 35:60] = True
        self.assertTrue(mask_supported(valid, prompts, .9))
        self.assertFalse(mask_supported(np.ones((100, 100), dtype=bool), prompts, .9))
        self.assertFalse(mask_supported(valid, prompts, .3))
        self.assertFalse(mask_supported(np.zeros((100, 100), dtype=bool), prompts, .9))


class WorkerCaptureValidation(unittest.TestCase):
    def segmenter(self):
        from worker import Segmenter
        result = Segmenter.__new__(Segmenter)
        result.np, result.Image, result.device = np, Image, "cpu"
        return result

    def capture(self):
        buffer = io.BytesIO(); Image.new("RGB", (4, 3)).save(buffer, "JPEG")
        return {"seq": 1, "time": 1, "rgb": {"width": 4, "height": 3, "jpeg": base64.b64encode(buffer.getvalue()).decode()}, "hands": []}

    def test_rejects_jpeg_dimension_mismatch_before_model_inference(self):
        body = self.capture(); body["rgb"]["width"] = 5
        with self.assertRaisesRegex(ValueError, "dimensions"):
            self.segmenter()._segment(body)

    def test_rejects_wrong_format_duplicate_hands_and_nonfinite_timestamps(self):
        for mutation in (lambda b: b["rgb"].update(jpeg="aGVsbG8="),
                         lambda b: b.update(hands=[hand(), hand()]),
                         lambda b: b.update(time=float("nan"))):
            body = self.capture(); mutation(body)
            with self.assertRaises(ValueError):
                self.segmenter()._segment(body)

    def test_no_observed_hands_returns_empty_measurement_without_model(self):
        result = self.segmenter()._segment(self.capture())
        self.assertEqual(result["masks"], [])
        self.assertEqual(result["seq"], 1)
        self.assertEqual(result["model"], "sam2.1-tiny")


if __name__ == "__main__":
    unittest.main()
