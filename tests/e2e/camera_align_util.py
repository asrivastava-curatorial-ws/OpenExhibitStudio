"""Helpers for simulated cameras: Y4M files Chrome can play as a camera, printed ArUco markers."""
import numpy as np
from PIL import Image, ImageDraw

# ARUCO_MIP_36h12 codes of the first markers (from js-aruco2), 6 × 6 bits, 1 = white.
CODES = [0xd2b63a09d, 0x6001134e5, 0x1206fbe72, 0xff8ad6cb4, 0x85da9bc49, 0xb461afe9c]


def write_y4m(path, rgb, frames=3):
    h, w, _ = rgb.shape
    r, g, b = [rgb[..., i].astype(np.float32) for i in range(3)]
    y = (0.257 * r + 0.504 * g + 0.098 * b + 16).clip(0, 255).astype(np.uint8)
    u = (-0.148 * r - 0.291 * g + 0.439 * b + 128)
    v = (0.439 * r - 0.368 * g - 0.071 * b + 128)
    u = u.reshape(h // 2, 2, w // 2, 2).mean((1, 3)).clip(0, 255).astype(np.uint8)
    v = v.reshape(h // 2, 2, w // 2, 2).mean((1, 3)).clip(0, 255).astype(np.uint8)
    with open(path, "wb") as f:
        f.write(f"YUV4MPEG2 W{w} H{h} F30:1 Ip A1:1 C420jpeg\n".encode())
        for _ in range(frames):
            f.write(b"FRAME\n")
            f.write(y.tobytes()); f.write(u.tobytes()); f.write(v.tobytes())


def marker_image(marker_id, size=(1280, 720), cell=28):
    """A sheet of paper with one marker in the middle, as a camera would see it (slightly grey)."""
    img = Image.new("RGB", size, (200, 196, 188))
    d = ImageDraw.Draw(img)
    bits = format(CODES[marker_id], "036b")
    n = 8
    x0, y0 = size[0] // 2 - n * cell // 2, size[1] // 2 - n * cell // 2
    d.rectangle([x0, y0, x0 + n * cell - 1, y0 + n * cell - 1], fill=(20, 20, 22))
    for k, bit in enumerate(bits):
        if bit == "1":
            cx, cy = k % 6 + 1, k // 6 + 1
            d.rectangle([x0 + cx * cell, y0 + cy * cell, x0 + (cx + 1) * cell - 1, y0 + (cy + 1) * cell - 1], fill=(225, 222, 215))
    return img
