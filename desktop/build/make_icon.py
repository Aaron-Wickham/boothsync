"""Draws build/icon.png (1024 px, transparent corners) from the MultiCut app-icon geometry
(docs/brand/multicut-app-icon.svg) on Apple's icon grid: an 824 px tile centred on 1024."""
import struct
import zlib

import numpy as np

S = 4  # supersampling
N = 1024 * S
K = 3.21875  # 256-unit icon -> 824 px
y, x = np.mgrid[0:N, 0:N].astype(np.float32) / S


def rrect(x0, y0, x1, y1, r_tl, r_tr, r_br, r_bl):
    inside = (x >= x0) & (x <= x1) & (y >= y0) & (y <= y1)
    for cx, cy, r, sx, sy in ((x0 + r_tl, y0 + r_tl, r_tl, -1, -1), (x1 - r_tr, y0 + r_tr, r_tr, 1, -1),
                              (x1 - r_br, y1 - r_br, r_br, 1, 1), (x0 + r_bl, y1 - r_bl, r_bl, -1, 1)):
        if r <= 0:
            continue
        corner = ((x - cx) * sx > 0) & ((y - cy) * sy > 0)
        inside &= ~corner | ((x - cx) ** 2 + (y - cy) ** 2 <= r * r)
    return inside


def u(v):  # icon units -> px
    return 100 + v * K


tile = rrect(u(0), u(0), u(256), u(256), *(57.6 * K,) * 4)
g = lambda a: u(29.44 + a * 0.77)  # the inner group's transform
gy = lambda a: u(30.98 + a * 0.77)
r = 40 * 0.77 * K
left = rrect(g(40), gy(23), g(117), gy(199), r, 0, 0, r)
right = rrect(g(139), gy(53), g(216), gy(229), 0, r, r, 0)
amber = left | right


def down(m):
    return m.reshape(1024, S, 1024, S).mean(axis=(1, 3))


a_tile, a_amber = down(tile.astype(np.float32)), down(amber.astype(np.float32))
bg, fg = np.array([7, 7, 8], np.float32), np.array([255, 178, 62], np.float32)
rgb = bg[None, None] * (1 - a_amber[..., None]) + fg[None, None] * a_amber[..., None]
alpha = np.maximum(a_tile, a_amber)
img = np.dstack([rgb, alpha[..., None] * 255]).round().clip(0, 255).astype(np.uint8)


def png(arr):
    h, w, _ = arr.shape
    raw = b"".join(b"\x00" + arr[i].tobytes() for i in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + \
        chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


open("icon.png", "wb").write(png(img))
print("ok")
