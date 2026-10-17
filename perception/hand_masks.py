"""Coordinate and mask helpers, independent of PyTorch and model installation."""
import math

PALM = (0, 5, 9, 13, 17)
# Interior phalanges are safer prompts than endpoints on the silhouette boundary.
INTERIOR = (2, 3, 6, 7, 10, 11, 14, 15, 18, 19)


def valid_point(point):
    return (isinstance(point, (list, tuple)) and len(point) >= 2
            and all(isinstance(v, (float, int)) and math.isfinite(v) and 0 <= v <= 1 for v in point[:2]))


def hand_prompts(hand, hands, width, height):
    landmarks = hand.get("landmarks", [])
    if len(landmarks) != 21 or sum(valid_point(landmarks[i]) for i in PALM) < 4:
        return None
    palm = [landmarks[i] for i in PALM if valid_point(landmarks[i])]
    center = [sum(p[axis] for p in palm) / len(palm) for axis in (0, 1)]
    spread = max(math.dist(point[:2], center) for point in palm)
    if spread < .008:
        return None
    positives = [center] + [landmarks[i][:2] for i in INTERIOR if valid_point(landmarks[i])]
    visible = [p for p in landmarks if valid_point(p)]
    margin = max(.015, spread * .35)
    box = [max(0, min(p[0] for p in visible) - margin) * width,
           max(0, min(p[1] for p in visible) - margin) * height,
           min(1, max(p[0] for p in visible) + margin) * width,
           min(1, max(p[1] for p in visible) + margin) * height]
    negatives = []
    for other in hands:
        if other.get("side") == hand.get("side"):
            continue
        other_points = other.get("landmarks", [])
        if len(other_points) != 21:
            continue
        for index in PALM:
            point = other_points[index]
            # Overlapping hands need uncertainty, not mutually contradictory prompts at the same pixel.
            if valid_point(point) and min(math.dist(point[:2], p) for p in positives) > .025:
                negatives.append(point[:2])
    points = [[min(width - 1, p[0] * width), min(height - 1, p[1] * height)] for p in positives + negatives]
    return {"points": points, "labels": [1] * len(positives) + [0] * len(negatives), "box": box}


def encode_runs(values):
    runs, current, count = [], False, 0
    for value in values:
        value = bool(value)
        if value != current:
            runs.append(count)
            current, count = value, 0
        count += 1
    runs.append(count)
    return runs


def mask_supported(mask, prompts, score):
    """Reject unrelated background/blob results; prompt agreement is validation, not independent confidence."""
    if not math.isfinite(score) or score < .55:
        return False
    height, width = mask.shape
    area = int(mask.sum())
    x1, y1, x2, y2 = prompts["box"]
    if area < 8 or area > max(32, (x2 - x1) * (y2 - y1) * 2.5):
        return False
    agreement = 0
    positives = [(p, label) for p, label in zip(prompts["points"], prompts["labels"]) if label]
    for point, _ in positives:
        x, y = min(width - 1, int(point[0])), min(height - 1, int(point[1]))
        agreement += bool(mask[y, x])
    return agreement >= max(1, math.ceil(len(positives) * .7))
