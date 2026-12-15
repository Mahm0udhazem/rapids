#!/usr/bin/env python3
"""Draws Riptide's icon (a mint badge with a download arrow) as PNGs and a Windows .ico.
No image libraries: raw RGBA + zlib."""
import os, struct, zlib

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

def blend(dst, src, a):
    return tuple(int(round(d * (1 - a) + s * a)) for d, s in zip(dst, src))

def in_rounded(x, y, size, r):
    cx = min(max(x, r), size - r)
    cy = min(max(y, r), size - r)
    dx = x - cx
    dy = y - cy
    return dx * dx + dy * dy <= r * r

def arrow(x, y, s):
    # normalized coords
    nx, ny = x / s, y / s
    if 0.43 <= nx <= 0.57 and 0.26 <= ny <= 0.58:
        return True
    # triangle head, apex at bottom
    if 0.52 <= ny <= 0.76:
        half = 0.20 * (1 - (ny - 0.52) / 0.24)
        return abs(nx - 0.5) <= half
    return False

def render(size):
    r = size * 0.24
    px = bytearray()
    S = 4  # supersampling
    for y in range(size):
        for x in range(size):
            acc_bg = 0.0
            acc_ar = 0.0
            col = [0.0, 0.0, 0.0]
            for sy in range(S):
                for sx in range(S):
                    fx = x + (sx + 0.5) / S
                    fy = y + (sy + 0.5) / S
                    if in_rounded(fx, fy, size, r):
                        t = fy / size
                        bg = (
                            int(0x5E + (0x1F - 0x5E) * t),
                            int(0xF0 + (0x9C - 0xF0) * t),
                            int(0xB4 + (0x69 - 0xB4) * t),
                        )
                        if arrow(fx, fy, size):
                            bg = (0x06, 0x17, 0x0F)
                        col[0] += bg[0]
                        col[1] += bg[1]
                        col[2] += bg[2]
                        acc_bg += 1
            n = S * S
            if acc_bg == 0:
                px += bytes((0, 0, 0, 0))
            else:
                px += bytes((int(col[0] / acc_bg), int(col[1] / acc_bg), int(col[2] / acc_bg), int(255 * acc_bg / n)))
    return bytes(px)

def png(size, rgba):
    raw = b''.join(b'\x00' + rgba[y * size * 4:(y + 1) * size * 4] for y in range(size))
    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)
    ihdr = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

sizes = [16, 32, 48, 128, 256]
pngs = {}
for s in sizes:
    pngs[s] = png(s, render(s))

for s in [16, 32, 48, 128]:
    with open(os.path.join(OUT, 'extension', 'icons', f'icon{s}.png'), 'wb') as f:
        f.write(pngs[s])

# 512px PNG for the mac and linux builds
with open(os.path.join(OUT, 'build', 'icon.png'), 'wb') as f:
    f.write(png(512, render(512)))

# Windows .ico: header + directory entries, PNG-compressed images inside (Vista+)
ico_sizes = [16, 32, 48, 128, 256]
entries = b''
offset = 6 + 16 * len(ico_sizes)
body = b''
for s in ico_sizes:
    data = pngs[s]
    dim = 0 if s >= 256 else s
    entries += struct.pack('<BBBBHHII', dim, dim, 0, 0, 1, 32, len(data), offset)
    offset += len(data)
    body += data
with open(os.path.join(OUT, 'build', 'icon.ico'), 'wb') as f:
    f.write(struct.pack('<HHH', 0, 1, len(ico_sizes)) + entries + body)

print('wrote icons:', ', '.join(f'extension/icons/icon{s}.png' for s in [16, 32, 48, 128]), 'and build/icon.ico')
