#!/usr/bin/env python3
"""
Personalized 5-interior compositor from the 30-template library (6 architectural styles x 5 rooms).
Uses cached cutout.webp per carpet (zero re-download, zero paid API).
Matches each carpet's actual brightness, warmth, saturation, design & shape to 5 complementary styles/rooms.
"""
import json, os, sys, time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(r'C:\Users\h4lhar\Documents\miraj-carpets-site')
CATALOG_PATH = ROOT / 'data' / 'catalog.json'
OUT_DIR = ROOT / 'private' / 'interiors-v3'
TPL30_DIR = OUT_DIR / 'templates-30'
MANIFEST_PATH = OUT_DIR / 'manifest.json'

W, H = 900, 675

# Base rooms: (room_key, label_ru, quad_norm, light_dir, orient)
BASE_ROOMS = {
    'living':  ('Интерьер: гостиная', ((0.27, 0.585), (0.73, 0.585), (0.91, 0.935), (0.09, 0.935)), 'left',  'wide'),
    'bedroom': ('Интерьер: спальня',  ((0.14, 0.610), (0.62, 0.610), (0.79, 0.945), (0.05, 0.945)), 'right', 'wide'),
    'dining':  ('Интерьер: столовая', ((0.29, 0.525), (0.74, 0.525), (0.86, 0.920), (0.12, 0.920)), 'right', 'wide'),
    'study':   ('Интерьер: кабинет',  ((0.26, 0.465), (0.76, 0.465), (0.89, 0.935), (0.11, 0.935)), 'right', 'wide'),
    'hallway': ('Интерьер: прихожая', ((0.39, 0.595), (0.61, 0.595), (0.79, 0.955), (0.21, 0.955)), 'right', 'long'),
}

# Styles & whether their template was horizontally flipped in build_templates_30.py
STYLE_META = {
    'quiet_luxury':     ('тёплый минимализм',  False),
    'dark_graphite':    ('графитовый премиум', True),
    'nordic_cool':      ('скандинавский свет', True),
    'terracotta':       ('тёплый южный свет',  False),
    'emerald_boutique': ('глубокий бутик',     True),
    'loft_concrete':    ('современный лофт',   False),
}

def flip_quad(q):
    # Horizontal flip of (tl, tr, br, bl) -> new (tl, tr, br, bl)
    tl, tr, br, bl = q
    return ((1.0 - tr[0], tr[1]), (1.0 - tl[0], tl[1]), (1.0 - bl[0], bl[1]), (1.0 - br[0], br[1]))

def flip_dir(d):
    return 'right' if d == 'left' else 'left'

def find_perspective_coeffs(dst_pts, src_pts):
    matrix = []
    for p1, p2 in zip(dst_pts, src_pts):
        matrix.append([p1[0], p1[1], 1, 0, 0, 0, -p2[0] * p1[0], -p2[0] * p1[1]])
        matrix.append([0, 0, 0, p1[0], p1[1], 1, -p2[1] * p1[0], -p2[1] * p1[1]])
    A = np.array(matrix, dtype=np.float64)
    B = np.array(src_pts, dtype=np.float64).reshape(8)
    return np.linalg.solve(A, B).tolist()

def shape_kind(p: dict) -> str:
    col = str(p.get('collection') or '').upper()
    name = str(p.get('name') or '').upper()
    labels = ' '.join(str(s.get('label', '')) for s in (p.get('sizes') or [])).lower()
    if 'COW' in col or 'COW' in name: return 'irregular'
    if 'круглый' in labels and 'прямоугольный' not in labels and 'овальный' not in labels: return 'round'
    if 'овальный' in labels and 'прямоугольный' not in labels: return 'oval'
    if 'дорожка' in labels and 'прямоугольный' not in labels: return 'runner'
    return 'rect'

def analyze_carpet(rgba: Image.Image):
    arr = np.asarray(rgba, dtype=np.uint8)
    mask = arr[:, :, 3] > 180
    if mask.sum() < 50:
        return 140.0, 0.0, 20.0
    px = arr[:, :, :3][mask].astype(np.float32)
    luma = float((0.299 * px[:, 0] + 0.587 * px[:, 1] + 0.114 * px[:, 2]).mean())
    warmth = float((px[:, 0] - px[:, 2]).mean())
    sat = float((px.max(axis=1) - px.min(axis=1)).mean())
    return luma, warmth, sat

def choose_5_styles(p: dict, luma: float, warmth: float, sat: float):
    """
    Pick 5 diverse styles (1 per room) from the 6 styles based on carpet color, warmth, design & country.
    Ensures strong visual contrast and variety across all 5 interior slides (never 5 identical beige rooms!).
    """
    country = str(p.get('country') or '')
    name = (str(p.get('name') or '') + ' ' + str(p.get('collection') or '')).lower()
    is_classic = country == 'Иран' or any(k in name for k in ('klass', 'class', 'royal', 'sultan', 'shah', 'pers', 'isfahan', 'tabriz'))

    if luma >= 165:
        # Light / cream / ivory carpet -> showcase on rich dark & contrast interiors first
        order = ['dark_graphite', 'emerald_boutique', 'loft_concrete', 'terracotta', 'nordic_cool']
    elif luma <= 105:
        # Dark / deep carpet -> showcase on bright Scandinavian & warm travertine interiors first
        order = ['nordic_cool', 'quiet_luxury', 'loft_concrete', 'terracotta', 'emerald_boutique']
    elif warmth < -4:
        # Cool / blue / grey carpet -> pair with terracotta, loft concrete, nordic cool & graphite
        order = ['terracotta', 'loft_concrete', 'nordic_cool', 'dark_graphite', 'quiet_luxury']
    elif is_classic or sat > 42:
        # Rich oriental / classic / colorful carpet -> pair with emerald boutique, nordic light, graphite & quiet luxury
        order = ['emerald_boutique', 'nordic_cool', 'dark_graphite', 'quiet_luxury', 'terracotta']
    else:
        # Warm neutral / modern carpet -> varied architectural mix
        order = ['loft_concrete', 'dark_graphite', 'terracotta', 'nordic_cool', 'emerald_boutique']

    rooms = ['living', 'bedroom', 'dining', 'study', 'hallway']
    return list(zip(rooms, order))

def composite_room(tpl_rgb: Image.Image, tpl_luma: np.ndarray, carpet_rgba: Image.Image, quad_norm, light_dir: str, orient: str, kind: str) -> Image.Image:
    c = carpet_rgba
    cw, ch = c.size
    if kind != 'irregular':
        if orient == 'wide' and ch > cw * 1.15:
            c = c.transpose(Image.Transpose.ROTATE_90)
            cw, ch = c.size
        elif orient == 'long' and cw > ch * 1.15:
            c = c.transpose(Image.Transpose.ROTATE_90)
            cw, ch = c.size

    tl, tr, br, bl = [(x * W, y * H) for x, y in quad_norm]
    aspect = cw / max(1, ch)
    if orient == 'wide' and (aspect < 1.18 or kind in ('round', 'irregular')):
        shrink = 0.14
        tl = (tl[0] + (tr[0] - tl[0]) * shrink, tl[1])
        tr = (tr[0] - (tr[0] - tl[0]) * shrink, tr[1])
        bl = (bl[0] + (br[0] - bl[0]) * shrink, bl[1])
        br = (br[0] - (br[0] - bl[0]) * shrink, br[1])

    coeffs = find_perspective_coeffs([tl, tr, br, bl], [(0, 0), (cw - 1, 0), (cw - 1, ch - 1), (0, ch - 1)])
    warped = c.transform((W, H), Image.Transform.PERSPECTIVE, coeffs, resample=Image.Resampling.BICUBIC)
    w_arr = np.asarray(warped, dtype=np.float32)
    alpha = w_arr[:, :, 3:4] / 255.0

    xs = np.linspace(0.0, 1.0, W, dtype=np.float32)[None, :]
    ys = np.linspace(0.0, 1.0, H, dtype=np.float32)[:, None]
    dir_grad = (1.035 - 0.070 * xs) if light_dir == 'left' else (0.965 + 0.070 * xs)
    depth_grad = 0.965 + 0.045 * ys
    floor_cue = np.clip(0.89 + 0.13 * tpl_luma, 0.93, 1.07)
    shade = np.clip(dir_grad * depth_grad * floor_cue, 0.89, 1.08)[:, :, None]
    lit_rgb = np.clip(w_arr[:, :, :3] * shade, 0, 255)

    a_ch = warped.getchannel('A')
    ao_blur = a_ch.filter(ImageFilter.GaussianBlur(2.2))
    ao_mask = Image.new('L', (W, H), 0); ao_mask.paste(ao_blur, (0, 2))
    cast_blur = a_ch.filter(ImageFilter.GaussianBlur(7))
    cast_mask = Image.new('L', (W, H), 0); cast_mask.paste(cast_blur, (4 if light_dir == 'left' else -4, 5))

    sh_arr = (
        np.asarray(ao_mask, dtype=np.float32) / 255.0 * 0.28 +
        np.asarray(cast_mask, dtype=np.float32) / 255.0 * 0.20
    )[:, :, None]

    base = np.asarray(tpl_rgb, dtype=np.float32)
    shadowed = base * (1.0 - np.clip(sh_arr, 0, 0.44) * (1.0 - alpha * 0.88))
    out = shadowed * (1.0 - alpha) + lit_rgb * alpha
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode='RGB')

def main():
    catalog = json.loads(CATALOG_PATH.read_text(encoding='utf-8'))
    manifest = json.loads(MANIFEST_PATH.read_text(encoding='utf-8')) if MANIFEST_PATH.exists() else {}

    # Preload all 30 templates into memory
    tpls = {}
    for skey, (slabel, is_flipped) in STYLE_META.items():
        for rkey, (rlabel, quad, ldir, orient) in BASE_ROOMS.items():
            t = Image.open(TPL30_DIR / f'{skey}__{rkey}.jpg').convert('RGB').resize((W, H), Image.Resampling.LANCZOS)
            luma = np.asarray(t.convert('L'), dtype=np.float32) / 255.0
            q = flip_quad(quad) if is_flipped else quad
            d = flip_dir(ldir) if is_flipped else ldir
            tpls[(skey, rkey)] = (t, luma, f'{rlabel} ({slabel})', q, d, orient)

    targets = [p for p in catalog if (OUT_DIR / p['id'] / 'cutout.webp').exists()]
    t0 = time.time()
    done = err = 0

    def run_one(p):
        pid = p['id']
        pdir = OUT_DIR / pid
        cutout = Image.open(pdir / 'cutout.webp').convert('RGBA')
        kind = shape_kind(p)
        luma, warmth, sat = analyze_carpet(cutout)
        picks = choose_5_styles(p, luma, warmth, sat)
        interiors = []
        for rkey, skey in picks:
            t, tluma, label, quad, ldir, orient = tpls[(skey, rkey)]
            comp = composite_room(t, tluma, cutout, quad, ldir, orient, kind)
            comp.save(pdir / f'{rkey}.webp', 'WEBP', quality=82, method=4)
            interiors.append({'src': f'/assets/interiors/{pid}/{rkey}.webp', 'label': label})
        return pid, {'cutout': f'/assets/interiors/{pid}/cutout.webp', 'interiors': interiors, 'details': []}

    with ThreadPoolExecutor(max_workers=8) as ex:
        futs = [ex.submit(run_one, p) for p in targets]
        for idx, fut in enumerate(as_completed(futs), 1):
            try:
                pid, entry = fut.result()
                manifest[pid] = entry
                done += 1
            except Exception as e:
                err += 1
                if err <= 5:
                    print(f'ERR: {e}', file=sys.stderr)
            if idx % 200 == 0 or idx == len(targets):
                print(f'PROGRESS {idx}/{len(targets)} done={done} err={err} elapsed={time.time()-t0:.1f}s', flush=True)

    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'COMPLETE total={len(manifest)} done={done} err={err} elapsed={time.time()-t0:.1f}s')

if __name__ == '__main__':
    main()
