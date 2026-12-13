"""Deterministic PNG icon generator: book in background with gear icon overlay (Neo-Candy palette)."""

import math
import os
import struct
import zlib

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "extension", "icons")

CREAM_BG = (250, 247, 242, 255)   # #FAF7F2 Marshmallow off-white
LAVENDER_BOOK = (199, 210, 254, 255)  # #C7D2FE Soft periwinkle book cover
BOOK_SPINE = (99, 102, 241, 255)      # #6366F1 Indigo spine/outline
CANDY_PINK = (236, 72, 153, 255)      # #EC4899 Bubblegum gear
INK = (31, 27, 36, 255)               # #1F1B24 Soft ink
TRANSPARENT = (0, 0, 0, 0)


def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    chunk = chunk_type + data
    return struct.pack(">I", len(data)) + chunk + struct.pack(">I", zlib.crc32(chunk) & 0xFFFFFFFF)


def encode_png(width: int, height: int, pixels: list[tuple[int, int, int, int]]) -> bytes:
    raw = bytearray()
    for y in range(height):
        raw.append(0)
        for x in range(width):
            r, g, b, a = pixels[y * width + x]
            raw.extend((r, g, b, a))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    return b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")


def render_icon(size: int) -> bytes:
    pixels = []
    radius = size * 0.28
    pad = size * 0.04
    for y in range(size):
        for x in range(size):
            px, py = x + 0.5, y + 0.5
            cx = min(max(px, pad + radius), size - pad - radius)
            cy = min(max(py, pad + radius), size - pad - radius)
            if ((px - cx) ** 2 + (py - cy) ** 2) ** 0.5 > radius:
                pixels.append(TRANSPARENT)
                continue

            nx = px / size
            ny = py / size

            # Foreground gear centered around (0.60, 0.58)
            gx, gy = nx - 0.60, ny - 0.58
            gr = math.hypot(gx, gy)
            angle = math.atan2(gy, gx)
            tooth = 0.045 * (1.0 if math.cos(6 * angle) > 0.25 else 0.0)
            in_gear_outer = gr <= 0.22 + tooth
            in_gear_hole = gr <= 0.085

            if in_gear_outer and not in_gear_hole:
                pixels.append(CANDY_PINK)
                continue

            # Background book rectangle (left/upper area behind gear)
            in_book = 0.20 <= nx <= 0.72 and 0.18 <= ny <= 0.78
            if in_book:
                if nx <= 0.28:
                    pixels.append(BOOK_SPINE)
                elif (0.35 <= nx <= 0.64) and (abs(ny - 0.34) < 0.035 or abs(ny - 0.46) < 0.035):
                    pixels.append(INK)
                else:
                    pixels.append(LAVENDER_BOOK)
                continue

            pixels.append(CREAM_BG)
    return encode_png(size, size, pixels)


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    for sz in (16, 32, 48, 128):
        path = os.path.join(OUT_DIR, f"icon{sz}.png")
        with open(path, "wb") as f:
            f.write(render_icon(sz))
        print(f"Generated {path}")


if __name__ == "__main__":
    main()
