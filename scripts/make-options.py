#!/usr/bin/env python3
"""Renders three name + mark options for review (no publishing)."""
import os, subprocess, tempfile

TMP = tempfile.mkdtemp()
OUT = '/downloads/options'
os.makedirs(OUT, exist_ok=True)

DEFS = '''<defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0" stop-color="#0C1619"/><stop offset="1" stop-color="#071F19"/>
    </linearGradient>
    <linearGradient id="ink" gradientUnits="userSpaceOnUse" x1="180" y1="220" x2="760" y2="860">
      <stop offset="0" stop-color="#7CF7C4"/><stop offset="0.5" stop-color="#37D695"/><stop offset="1" stop-color="#12A268"/>
    </linearGradient>
  </defs>'''

def card(glyph, bg=True):
    b = '<rect width="1024" height="1024" rx="228" fill="url(#bg)"/>' if bg else ''
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">{DEFS}{b}{glyph}</svg>'

# A. Undertow: a current that curls under and pulls down.
undertow = '''<defs><mask id="bite">
      <rect width="1024" height="1024" fill="#fff"/>
      <circle cx="610" cy="368" r="292" fill="#000"/>
    </mask></defs>
  <g transform="rotate(112 512 512)">
    <circle cx="512" cy="512" r="322" fill="url(#ink)" mask="url(#bite)"/>
  </g>'''

# B. Sluice: a gate that funnels everything into one fast stream.
sluice = '''<g fill="url(#ink)">
    <path d="M 186 222 L 838 222 L 838 336 L 186 336 Z"/>
    <path d="M 236 392 L 788 392 L 626 646 L 398 646 Z"/>
    <rect x="470" y="646" width="84" height="96"/>
    <path d="M 410 742 L 614 742 L 512 872 Z"/>
  </g>'''

# C. Rapids: three cascading bars, each shorter, falling fast.
rapids = '''<g fill="none" stroke="url(#ink)" stroke-width="140" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 214 226 L 512 452 L 810 226"/>
    <path d="M 296 500 L 512 664 L 728 500"/>
    <path d="M 372 712 L 512 818 L 652 712"/>
  </g>'''

options = {
    'A-undertow': card(undertow),
    'B-sluice': card(sluice),
    'C-rapids': card(rapids),
}
for name, svg in options.items():
    p = os.path.join(TMP, f'{name}.svg')
    open(p, 'w').write(svg)
    for size in (512, 64, 16):
        html = os.path.join(TMP, f'w{size}.html')
        open(html, 'w').write(f'<!doctype html><body style="margin:0;background:transparent"><img src="file://{p}" width="{size}" height="{size}" style="display:block"></body>')
        subprocess.run(['google-chrome', '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
                        '--default-background-color=00000000', f'--window-size={size},{size}',
                        '--virtual-time-budget=1200', f'--screenshot={OUT}/{name}-{size}.png', f'file://{html}'],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
print('options rendered to', OUT)
