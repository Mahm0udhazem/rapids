#!/usr/bin/env python3
"""Generates branding/riptide-mark.svg: three streams falling into one point."""
import sys

def strand(x0, x1, ytop, ywaist, tipy, half=64):
    """A stream: rounded top, then a chisel that ends in a flat point."""
    r = (x1 - x0) / 2.0
    return (f"M {x0} {ytop + r} A {r} {r} 0 0 1 {x1} {ytop + r} "
            f"L {x1} {ywaist} L {512 + half} {tipy} L {512 - half} {tipy} L {x0} {ywaist} Z")

def build(bg=True):
    strands = [
        strand(196, 366, 348, 548, 820),
        strand(427, 597, 244, 588, 820),
        strand(658, 828, 348, 548, 820),
    ]
    body = "\n    ".join(f'<path d="{s}"/>' for s in strands)
    bgel = ('<rect x="0" y="0" width="1024" height="1024" rx="228" fill="url(#bg)"/>' if bg else "")
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0" stop-color="#0C1619"/>
      <stop offset="1" stop-color="#071F19"/>
    </linearGradient>
    <linearGradient id="ink" gradientUnits="userSpaceOnUse" x1="200" y1="240" x2="700" y2="840">
      <stop offset="0" stop-color="#7CF7C4"/>
      <stop offset="0.5" stop-color="#37D695"/>
      <stop offset="1" stop-color="#12A268"/>
    </linearGradient>
  </defs>
  {bgel}
  <g fill="url(#ink)" transform="translate(512 512) skewX(-5) translate(-512 -512)">
    {body}
  </g>
</svg>
'''

open('branding/riptide-mark.svg', 'w').write(build(True))
open('branding/riptide-mark-glyph.svg', 'w').write(build(False))
print('mark written')
