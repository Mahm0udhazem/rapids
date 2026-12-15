#!/usr/bin/env python3
"""Renders branding/riptide-mark.svg into every icon the builds need:
PNGs, a Windows .ico, a macOS .icns, extension icons and the site favicon."""
import os, struct, subprocess, tempfile, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SVG = os.path.join(ROOT, 'branding', 'riptide-mark.svg')
TMP = tempfile.mkdtemp()

def render(size, out):
    html = os.path.join(TMP, 'w.html')
    with open(html, 'w') as f:
        f.write(f'<!doctype html><body style="margin:0;background:transparent">'
                f'<img src="file://{SVG}" width="{size}" height="{size}" style="display:block"></body>')
    subprocess.run(['google-chrome', '--headless=new', '--no-sandbox', '--disable-gpu',
                    '--hide-scrollbars', '--default-background-color=00000000',
                    f'--window-size={size},{size}', '--virtual-time-budget=1200',
                    f'--screenshot={out}', f'file://{html}'],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

sizes = [16, 32, 48, 64, 128, 256, 512, 1024]
pngs = {}
for s in sizes:
    p = os.path.join(TMP, f'{s}.png')
    render(s, p)
    pngs[s] = p

def read(p):
    with open(p, 'rb') as f:
        return f.read()

# Windows .ico (PNG-compressed entries, Vista+)
ico_sizes = [16, 32, 48, 64, 128, 256]
entries, body, offset = b'', b'', 6 + 16 * len(ico_sizes)
for s in ico_sizes:
    data = read(pngs[s])
    dim = 0 if s >= 256 else s
    entries += struct.pack('<BBBBHHII', dim, dim, 0, 0, 1, 32, len(data), offset)
    offset += len(data)
    body += data
open(os.path.join(ROOT, 'build', 'icon.ico'), 'wb').write(struct.pack('<HHH', 0, 1, len(ico_sizes)) + entries + body)

# macOS .icns (PNG entries)
icns_map = [(16, b'icp4'), (32, b'icp5'), (64, b'icp6'), (128, b'ic07'),
            (256, b'ic08'), (512, b'ic09'), (1024, b'ic10')]
chunks = b''
for s, tag in icns_map:
    data = read(pngs[s])
    chunks += tag + struct.pack('>I', len(data) + 8) + data
open(os.path.join(ROOT, 'build', 'icon.icns'), 'wb').write(b'icns' + struct.pack('>I', len(chunks) + 8) + chunks)

# app / extension / site
shutil.copy(pngs[512], os.path.join(ROOT, 'build', 'icon.png'))
for s in [16, 32, 48, 128]:
    shutil.copy(pngs[s], os.path.join(ROOT, 'extension', 'icons', f'icon{s}.png'))
os.makedirs(os.path.join(ROOT, 'docs'), exist_ok=True)
shutil.copy(pngs[512], os.path.join(ROOT, 'docs', 'icon.png'))
shutil.copy(pngs[32], os.path.join(ROOT, 'docs', 'favicon-32.png'))
shutil.copy(pngs[16], os.path.join(ROOT, 'docs', 'favicon-16.png'))
shutil.copy(SVG, os.path.join(ROOT, 'docs', 'mark.svg'))
shutil.rmtree(TMP)
print('icons built: build/icon.{ico,icns,png}, extension/icons/*, docs/icon.png, docs/favicon-*.png')
