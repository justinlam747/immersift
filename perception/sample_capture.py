"""Generated inputs for model warmup and compute benchmarking; not an accuracy dataset."""
import base64
import io


def make_capture(hand_count=1):
    from PIL import Image, ImageDraw
    image = Image.new("RGB", (640, 360), (70, 75, 80))
    draw = ImageDraw.Draw(image)
    hands = []
    offsets = (0,) if hand_count == 1 else (-160, 160)
    for hand_index, offset in enumerate(offsets):
        draw.rounded_rectangle((235 + offset, 160, 360 + offset, 310), radius=28, fill=(196, 151, 127))
        for x, top in ((245, 70), (275, 50), (305, 62), (335, 90)):
            draw.rounded_rectangle((x + offset, top, x + offset + 22, 190), radius=11, fill=(196, 151, 127))
        points = [[.47 + offset / 640, .78, 0] for _ in range(21)]
        for index, point in {5: [.40, .50, 0], 9: [.45, .50, 0], 13: [.50, .50, 0], 17: [.54, .50, 0],
                             6: [.40, .40, 0], 7: [.40, .28, 0], 10: [.45, .35, 0], 11: [.45, .20, 0],
                             14: [.50, .38, 0], 15: [.50, .24, 0], 18: [.54, .40, 0], 19: [.54, .30, 0]}.items():
            points[index] = [point[0] + offset / 640, point[1], point[2]]
        hands.append({"side": "Left" if hand_index == 0 else "Right", "landmarks": points})
    buffer = io.BytesIO(); image.save(buffer, "JPEG")
    return {"seq": 0, "time": 0, "rgb": {"width": 640, "height": 360, "jpeg": base64.b64encode(buffer.getvalue()).decode()}, "hands": hands}
