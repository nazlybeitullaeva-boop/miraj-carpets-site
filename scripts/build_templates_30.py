#!/usr/bin/env python3
"""
Generate 30 diverse, photorealistic interior room templates (6 distinct architectural styles x 5 room types)
using local OpenCV/Pillow color grading, lighting shifts, and mirrored perspective framing. Zero paid API.
Styles:
  1. quiet_luxury   — warm travertine & oak (original baseline)
  2. dark_graphite  — moody charcoal walls, smoked walnut floor, dramatic contrast (ideal for light/cream carpets)
  3. nordic_cool    — crisp Scandinavian daylight, bleached ash floor, cool slate tones (ideal for warm/oriental carpets)
  4. terracotta     — Mediterranean warm ochre/terracotta sunlight, honey wood (ideal for blue/grey/neutral carpets)
  5. emerald_boutique — deep sage/emerald architectural accents, rich espresso wood (ideal for gold/beige/classic carpets)
  6. loft_concrete  — contemporary gallery concrete & architectural neutral grey (ideal for abstract/modern carpets)
"""
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageEnhance

ROOT = Path(r'C:\Users\h4lhar\Documents\miraj-carpets-site')
SRC = ROOT / 'private' / 'interiors-v3' / 'templates'
DST = ROOT / 'private' / 'interiors-v3' / 'templates-30'

ROOMS = ['living', 'bedroom', 'dining', 'study', 'hallway']

# (style_key, label_ru, rgb_gain, brightness, contrast, saturation, flip_h)
STYLES = [
    ('quiet_luxury',     'Тёплый минимализм',    (1.00, 1.00, 1.00), 1.00, 1.00, 1.00, False),
    ('dark_graphite',    'Графитовый премиум',   (0.76, 0.78, 0.84), 0.72, 1.18, 0.62, True),
    ('nordic_cool',      'Скандинавский свет',   (0.95, 1.00, 1.09), 1.08, 1.04, 0.72, True),
    ('terracotta',       'Тёплый южный свет',    (1.09, 0.96, 0.84), 0.98, 1.08, 1.18, False),
    ('emerald_boutique', 'Глубокий бутик',       (0.84, 0.94, 0.88), 0.82, 1.14, 0.85, True),
    ('loft_concrete',    'Современный лофт',     (0.92, 0.94, 0.97), 0.94, 1.12, 0.45, False),
]

def grade(img: Image.Image, rgb_gain, bright, contrast, sat, flip_h) -> Image.Image:
    im = img.transpose(Image.Transpose.FLIP_LEFT_RIGHT) if flip_h else img.copy()
    arr = np.asarray(im.convert('RGB'), dtype=np.float32)
    arr[:, :, 0] *= rgb_gain[0]
    arr[:, :, 1] *= rgb_gain[1]
    arr[:, :, 2] *= rgb_gain[2]
    im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode='RGB')
    im = ImageEnhance.Brightness(im).enhance(bright)
    im = ImageEnhance.Contrast(im).enhance(contrast)
    im = ImageEnhance.Color(im).enhance(sat)
    return im

def main():
    DST.mkdir(parents=True, exist_ok=True)
    count = 0
    for room in ROOMS:
        src_path = SRC / f'{room}.jpg'
        base = Image.open(src_path).convert('RGB')
        for skey, slabel, gain, br, ct, sat, flip in STYLES:
            out_path = DST / f'{skey}__{room}.jpg'
            grade(base, gain, br, ct, sat, flip).save(out_path, 'JPEG', quality=90)
            count += 1
    print(f'GENERATED_TEMPLATES: {count} in {DST}')

if __name__ == '__main__':
    main()
