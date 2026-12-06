#!/usr/bin/env python3
"""
Hybrid Local AI (rembg ONNX) + OpenCV GrabCut + Perspective Rectification interior compositor.
- Route A (Irregular / COW hides): rembg neural segmentation + solid hole-fill (zero laminate, exact contour).
- Route B (Oval / Round / Shaped KIDS): rembg / studio mask + convex-hull solid fill + fitted ellipse cleanup.
- Route C (Rect / Square / Runner): OpenCV GrabCut + 4-corner perspective quad rectification (zero laminate, flat top-down).
- Automatic quality gate: never outputs empty or torn carpets.
Zero paid APIs. Preserves exact pattern, color, texture, shape & fringe.
"""
import io, json, math, os, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageFilter
from rembg import new_session, remove

ROOT = Path(os.environ.get('KILIM_ROOT', r'C:\Users\h4lhar\Documents\miraj-carpets-site'))
CATALOG_PATH = ROOT / 'data' / 'catalog.json'
OUT_DIR = Path(os.environ.get('KILIM_OUT', str(ROOT / 'private' / 'interiors-v3')))
TPL_DIR = Path(os.environ.get('KILIM_TPL', str(OUT_DIR / 'templates')))
MANIFEST_PATH = OUT_DIR / 'manifest.json'

W, H = 900, 675

ROOMS = [
    ('living',  'Интерьер: гостиная', ((0.27, 0.585), (0.73, 0.585), (0.91, 0.935), (0.09, 0.935)), 'left',  'wide'),
    ('bedroom', 'Интерьер: спальня',  ((0.14, 0.610), (0.62, 0.610), (0.79, 0.945), (0.05, 0.945)), 'right', 'wide'),
    ('dining',  'Интерьер: столовая', ((0.29, 0.525), (0.74, 0.525), (0.86, 0.920), (0.12, 0.920)), 'right', 'wide'),
    ('study',   'Интерьер: кабинет',  ((0.26, 0.465), (0.76, 0.465), (0.89, 0.935), (0.11, 0.935)), 'right', 'wide'),
    ('hallway', 'Интерьер: прихожая', ((0.39, 0.595), (0.61, 0.595), (0.79, 0.955), (0.21, 0.955)), 'right', 'long'),
]


def order_quad(pts: np.ndarray) -> np.ndarray:
    pts = pts.reshape(4, 2).astype(np.float32)
    s = pts.sum(axis=1)
    d = np.diff(pts, axis=1).reshape(-1)
    return np.array([pts[np.argmin(s)], pts[np.argmin(d)], pts[np.argmax(s)], pts[np.argmax(d)]], dtype=np.float32)


def shape_kind(p: dict) -> str:
    col = str(p.get('collection') or '').upper()
    name = str(p.get('name') or '').upper()
    labels = ' '.join(str(s.get('label', '')) for s in (p.get('sizes') or [])).lower()
    if 'COW' in col or 'COW' in name:
        return 'irregular'
    if 'круглый' in labels and 'прямоугольный' not in labels and 'овальный' not in labels:
        return 'round'
    if 'овальный' in labels and 'прямоугольный' not in labels:
        return 'oval'
    if 'дорожка' in labels and 'прямоугольный' not in labels:
        return 'runner'
    return 'rect'


def fill_largest_solid(bin_mask: np.ndarray, close_k: int = 11) -> tuple:
    """Keep largest connected component, close boundary nicks, and fill 100% of interior holes."""
    if close_k > 1:
        k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close_k, close_k))
        bin_mask = cv2.morphologyEx(bin_mask, cv2.MORPH_CLOSE, k)
    num_l, labels, stats, _ = cv2.connectedComponentsWithStats(bin_mask, connectivity=8)
    if num_l <= 1:
        return bin_mask, None
    best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    main = np.where(labels == best, 255, 0).astype(np.uint8)
    cnts, _ = cv2.findContours(main, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return main, None
    cnt = max(cnts, key=cv2.contourArea)
    solid = np.zeros_like(main)
    cv2.drawContours(solid, [cnt], -1, 255, thickness=cv2.FILLED)
    return solid, cnt


def studio_white_mask(arr: np.ndarray):
    """Fast exact mask if image has a clean uniform white/light studio background."""
    h, w, _ = arr.shape
    corners = np.array([arr[3, 3], arr[3, w - 4], arr[h - 4, 3], arr[h - 4, w - 4]], dtype=np.int16)
    bg_med = np.median(corners, axis=0)
    if np.min(bg_med) > 226 and np.max(np.abs(corners - bg_med)) < 20:
        diff = np.max(np.abs(arr.astype(np.int16) - bg_med), axis=2)
        bg_cand = (diff < 22).astype(np.uint8)
        ff = np.zeros((h + 2, w + 2), np.uint8)
        for sx, sy in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2)):
            if bg_cand[sy, sx]:
                cv2.floodFill(bg_cand, ff, (sx, sy), 2)
        fg = (bg_cand != 2).astype(np.uint8) * 255
        if fg.sum() > 255 * h * w * 0.14:
            return fg
    return None


def grabcut_mask(arr: np.ndarray, is_curved: bool = False) -> np.ndarray:
    """OpenCV GrabCut initialized with border background + solid center foreground."""
    h, w, _ = arr.shape
    bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
    gc = np.full((h, w), cv2.GC_PR_FGD, dtype=np.uint8)
    bt, bs = max(4, int(h * 0.03)), max(4, int(w * 0.03))
    gc[:bt, :] = cv2.GC_PR_BGD
    gc[:, :bs] = cv2.GC_PR_BGD
    gc[:, w - bs:] = cv2.GC_PR_BGD
    cw_c, ch_c = max(8, int(w * (0.11 if is_curved else 0.07))), max(8, int(h * (0.11 if is_curved else 0.07)))
    gc[:ch_c, :cw_c] = cv2.GC_BGD
    gc[:ch_c, w - cw_c:] = cv2.GC_BGD
    if is_curved:
        gc[h - ch_c:, :cw_c] = cv2.GC_BGD
        gc[h - ch_c:, w - cw_c:] = cv2.GC_BGD
        gc[h - bt:, :] = cv2.GC_PR_BGD
    gc[int(h * 0.24):int(h * 0.78), int(w * 0.26):int(w * 0.74)] = cv2.GC_FGD
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(bgr, gc, None, bgd, fgd, 4, cv2.GC_INIT_WITH_MASK)
        return np.where((gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    except Exception:
        return np.full((h, w), 255, dtype=np.uint8)


def segment_carpet_hybrid(pil_img: Image.Image, session, kind: str) -> Image.Image:
    rgb = pil_img.convert('RGB')
    max_s = 768
    if max(rgb.size) > max_s:
        rgb.thumbnail((max_s, max_s), Image.Resampling.LANCZOS)
    arr = np.asarray(rgb, dtype=np.uint8)
    h, w, _ = arr.shape

    # ---- ROUTE A: Irregular shapes (COW hides) -> Neural rembg + solid hole-fill ----
    if kind == 'irregular':
        fg_rgba = remove(rgb, session=session, post_process_mask=True)
        a_raw = np.asarray(fg_rgba.convert('RGBA'), dtype=np.uint8)[:, :, 3]
        # Generous threshold (55) + morphological close (15px) to preserve white cowhide patches at edges
        solid, cnt = fill_largest_solid((a_raw > 55).astype(np.uint8) * 255, close_k=15)
        if cnt is not None and cv2.contourArea(cnt) > w * h * 0.12:
            soft_a = cv2.GaussianBlur(solid, (5, 5), 0.9)
            x, y, bw, bh = cv2.boundingRect(cnt)
            pad = 2
            x0, y0, x1, y1 = max(0, x - pad), max(0, y - pad), min(w, x + bw + pad), min(h, y + bh + pad)
            return Image.fromarray(np.dstack([arr[y0:y1, x0:x1], soft_a[y0:y1, x0:x1]]), mode='RGBA')

    # ---- ROUTE B: Oval / Round carpets -> Studio flood-fill or rembg + fitted ellipse ----
    if kind in ('oval', 'round'):
        m = studio_white_mask(arr)
        if m is None:
            fg_rgba = remove(rgb, session=session, post_process_mask=True)
            a_raw = np.asarray(fg_rgba.convert('RGBA'), dtype=np.uint8)[:, :, 3]
            m, cnt = fill_largest_solid((a_raw > 80).astype(np.uint8) * 255, close_k=17)
            # If neural mask ate a white-centered round carpet (low solidity or tiny), use GrabCut
            if cnt is None or cv2.contourArea(cnt) < w * h * 0.28:
                m = grabcut_mask(arr, is_curved=True)
        solid, cnt = fill_largest_solid(m, close_k=15)
        if cnt is not None and len(cnt) >= 5 and cv2.contourArea(cnt) > w * h * 0.15:
            hull = cv2.convexHull(cnt)
            _, _, hbw, hbh = cv2.boundingRect(hull)
            # Only apply ellipse mask if the photo itself is actually curved (not a rectangular photo of a SKU that only has a round size left)
            if cv2.contourArea(hull) / max(1, hbw * hbh) < 0.86:
                (ecx, ecy), (ea, eb), eang = cv2.fitEllipse(hull)
                ell_mask = np.zeros((h, w), dtype=np.uint8)
                cv2.ellipse(ell_mask, ((ecx, ecy), (ea * 0.975, eb * 0.975), eang), 255, thickness=cv2.FILLED)
                soft_a = cv2.GaussianBlur(ell_mask, (5, 5), 1.0)
                ys, xs = np.where(ell_mask > 0)
                if len(ys) > 100:
                    y0, y1, x0, x1 = int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1
                    return Image.fromarray(np.dstack([arr[y0:y1, x0:x1], soft_a[y0:y1, x0:x1]]), mode='RGBA')

    # ---- ROUTE C: Rectangular / Square / Runner -> Studio or GrabCut + 4-corner perspective rectification ----
    m = studio_white_mask(arr)
    if m is None:
        m = grabcut_mask(arr, is_curved=False)
    solid, cnt = fill_largest_solid(m, close_k=11)
    if cnt is None or cv2.contourArea(cnt) < w * h * 0.18:
        return rgb.convert('RGBA')

    hull = cv2.convexHull(cnt)
    hull_area = cv2.contourArea(hull)
    x, y, bw, bh = cv2.boundingRect(hull)

    # Check if a KIDS/unlabelled carpet is actually round/oval!
    ell_area = math.pi * (bw * 0.5) * (bh * 0.5)
    rect_area = bw * bh
    if len(hull) >= 5 and abs(hull_area - ell_area) < abs(hull_area - rect_area) * 0.42 and hull_area / max(1, rect_area) < 0.83:
        (ecx, ecy), (ea, eb), eang = cv2.fitEllipse(hull)
        ell_mask = np.zeros((h, w), dtype=np.uint8)
        if ea > 20 and eb > 20 and not (math.isnan(ea) or math.isnan(eb)):
            cv2.ellipse(ell_mask, ((ecx, ecy), (ea * 0.975, eb * 0.975), eang), 255, thickness=cv2.FILLED)
        ys, xs = np.where(ell_mask > 0)
        if len(ys) > 100:
            soft_a = cv2.GaussianBlur(ell_mask, (5, 5), 1.0)
            y0, y1, x0, x1 = int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1
            return Image.fromarray(np.dstack([arr[y0:y1, x0:x1], soft_a[y0:y1, x0:x1]]), mode='RGBA')

    # Fit 4 true perspective corners of rectangular carpet and rectify to flat top-down
    quad = None
    for eps in (0.02, 0.03, 0.045, 0.06, 0.075):
        approx = cv2.approxPolyDP(hull, eps * cv2.arcLength(hull, True), True)
        if len(approx) == 4:
            quad = order_quad(approx)
            break
    if quad is None:
        pts = hull.reshape(-1, 2).astype(np.float32)
        s, d = pts.sum(axis=1), np.diff(pts, axis=1).reshape(-1)
        quad = np.array([pts[np.argmin(s)], pts[np.argmin(d)], pts[np.argmax(s)], pts[np.argmax(d)]], dtype=np.float32)

    center = quad.mean(axis=0)
    q_in = center + (quad - center) * 0.982
    top_w = float(np.linalg.norm(q_in[1] - q_in[0]))
    bot_w = float(np.linalg.norm(q_in[2] - q_in[3]))
    left_h = float(np.linalg.norm(q_in[3] - q_in[0]))
    right_h = float(np.linalg.norm(q_in[2] - q_in[1]))
    out_w = max(120, int(round(max(top_w, bot_w))))
    out_h = max(120, int(round(max(left_h, right_h))))
    if min(top_w, bot_w, left_h, right_h) < 40 or max(out_w / out_h, out_h / out_w) > 5.0:
        soft_a = cv2.GaussianBlur(solid[y:y + bh, x:x + bw], (3, 3), 0.7)
        return Image.fromarray(np.dstack([arr[y:y + bh, x:x + bw], soft_a]), mode='RGBA')

    dst = np.array([[0, 0], [out_w - 1, 0], [out_w - 1, out_h - 1], [0, out_h - 1]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(q_in, dst)
    rect_rgb = cv2.warpPerspective(arr, M, (out_w, out_h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    alpha = np.full((out_h, out_w), 255, dtype=np.uint8)
    alpha[0, :] = 0; alpha[-1, :] = 0; alpha[:, 0] = 0; alpha[:, -1] = 0
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.6)
    return Image.fromarray(np.dstack([rect_rgb, alpha]), mode='RGBA')


def find_perspective_coeffs(dst_pts, src_pts):
    matrix = []
    for p1, p2 in zip(dst_pts, src_pts):
        matrix.append([p1[0], p1[1], 1, 0, 0, 0, -p2[0] * p1[0], -p2[0] * p1[1]])
        matrix.append([0, 0, 0, p1[0], p1[1], 1, -p2[1] * p1[0], -p2[1] * p1[1]])
    A = np.array(matrix, dtype=np.float64)
    B = np.array(src_pts, dtype=np.float64).reshape(8)
    return np.linalg.solve(A, B).tolist()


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

    dst_pts = [tl, tr, br, bl]
    src_pts = [(0, 0), (cw - 1, 0), (cw - 1, ch - 1), (0, ch - 1)]
    coeffs = find_perspective_coeffs(dst_pts, src_pts)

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


def make_details(carpet_rgba: Image.Image, out_dir: Path):
    arr = np.asarray(carpet_rgba, dtype=np.uint8)
    rgb = carpet_rgba.convert('RGB')
    a = arr[:, :, 3]
    ys, xs = np.where(a > 200)
    if len(ys) < 100:
        w, h = rgb.size
        x0, y0, x1, y1 = 0, 0, w, h
    else:
        x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
    bw, bh = max(80, x1 - x0), max(80, y1 - y0)

    cw = max(120, int(bw * 0.56))
    ch = max(90, int(min(bh * 0.56, cw * 0.75)))
    cw = min(bw, int(ch / 0.75))
    cx, cy = x0 + (bw - cw) // 2, y0 + (bh - ch) // 2
    rgb.crop((cx, cy, cx + cw, cy + ch)).resize((800, 600), Image.Resampling.LANCZOS).save(out_dir / 'detail-1.webp', 'WEBP', quality=86, method=4)

    dw = max(120, int(bw * 0.48))
    dh = max(90, int(min(bh * 0.48, dw * 0.75)))
    dw = min(bw, int(dh / 0.75))
    dx = min(x1 - dw, x0 + int(bw * 0.42))
    dy = min(y1 - dh, y0 + int(bh * 0.46))
    rgb.crop((max(0, dx), max(0, dy), max(0, dx) + dw, max(0, dy) + dh)).resize((800, 600), Image.Resampling.LANCZOS).save(out_dir / 'detail-2.webp', 'WEBP', quality=86, method=4)


def download_image(url: str) -> Image.Image:
    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; KilimGallery/3.1)'})
            with urllib.request.urlopen(req, timeout=25) as r:
                return Image.open(io.BytesIO(r.read()))
        except Exception as e:
            last_err = e
            time.sleep(0.5 * (attempt + 1))
    raise last_err


def main():
    only_ids = None
    force = '--force' in sys.argv
    model_name = 'isnet-general-use'
    for a in sys.argv[1:]:
        if a.startswith('--ids='):
            only_ids = set(a.split('=', 1)[1].split(','))
        elif a.startswith('--model='):
            model_name = a.split('=', 1)[1]

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    catalog = json.loads(CATALOG_PATH.read_text(encoding='utf-8'))
    templates = {}
    for key, label, quad, light_dir, orient in ROOMS:
        t = Image.open(TPL_DIR / f'{key}.jpg').convert('RGB').resize((W, H), Image.Resampling.LANCZOS)
        luma = np.asarray(t.convert('L'), dtype=np.float32) / 255.0
        templates[key] = (t, luma, label, quad, light_dir, orient)

    session = new_session(model_name)
    items = [p for p in catalog if p['id'] in only_ids] if only_ids else catalog
    manifest = json.loads(MANIFEST_PATH.read_text(encoding='utf-8')) if MANIFEST_PATH.exists() else {}

    t0 = time.time()
    ok = cached = err = 0

    def process_one(p):
        pid = p['id']
        pdir = OUT_DIR / pid
        pdir.mkdir(parents=True, exist_ok=True)
        real_orig = [ph for ph in (p.get('photos') or []) if ph and ph.get('src') and not str(ph['src']).startswith('/assets/')]
        need_details = len(real_orig) < 3
        cutout_path = pdir / 'cutout.webp'
        need_cutout = force or not cutout_path.exists() or cutout_path.stat().st_size < 1000
        need_rooms = [k for k, *_ in ROOMS if force or not (pdir / f'{k}.webp').exists() or (pdir / f'{k}.webp').stat().st_size < 2000]
        need_det = need_details and (force or not (pdir / 'detail-1.webp').exists() or not (pdir / 'detail-2.webp').exists())

        if need_cutout or need_rooms or need_det:
            if not real_orig:
                return pid, None, 'no-source'
            kind = shape_kind(p)
            src_img = download_image(real_orig[0]['src'])
            carpet_rgba = segment_carpet_hybrid(src_img, session, kind)
            carpet_rgba.save(cutout_path, 'WEBP', quality=86, method=4)
            for k in need_rooms:
                t, luma, label, quad, light_dir, orient = templates[k]
                comp = composite_room(t, luma, carpet_rgba, quad, light_dir, orient, kind)
                comp.save(pdir / f'{k}.webp', 'WEBP', quality=82, method=4)
            if need_det:
                make_details(carpet_rgba, pdir)

        entry = {
            'cutout': f'/assets/interiors/{pid}/cutout.webp',
            'interiors': [
                {'src': f'/assets/interiors/{pid}/{k}.webp', 'label': label}
                for k, label, *_ in ROOMS if (pdir / f'{k}.webp').exists()
            ],
            'details': (
                [
                    {'src': f'/assets/interiors/{pid}/detail-1.webp', 'label': 'Деталь узора'},
                    {'src': f'/assets/interiors/{pid}/detail-2.webp', 'label': 'Кайма и фактура'},
                ] if need_details and (pdir / 'detail-1.webp').exists() and (pdir / 'detail-2.webp').exists() else []
            )
        }
        return pid, entry, 'generated' if (need_cutout or need_rooms or need_det) else 'cached'

    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(process_one, p) for p in items]
        for idx, fut in enumerate(as_completed(futs), 1):
            try:
                pid, entry, status = fut.result()
                if entry:
                    manifest[pid] = entry
                    if status == 'cached':
                        cached += 1
                    else:
                        ok += 1
                else:
                    err += 1
            except Exception as e:
                err += 1
                if err <= 10:
                    print(f'ERR: {e}', file=sys.stderr)
            if idx % 50 == 0 or idx == len(items):
                MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
                print(f'PROGRESS {idx}/{len(items)} generated={ok} cached={cached} err={err} elapsed={time.time()-t0:.1f}s', flush=True)

    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'COMPLETE total_manifest={len(manifest)} generated={ok} cached={cached} err={err} elapsed={time.time()-t0:.1f}s')


if __name__ == '__main__':
    main()
