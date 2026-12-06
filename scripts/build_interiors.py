#!/usr/bin/env python3
"""
High-precision local CV carpet segmentation, perspective rectification, and 5-room interior compositing.
Uses OpenCV (GrabCut + contour quad rectification + elliptical/contour masking) + Pillow/NumPy.
Zero paid APIs. Completely removes laminate, wood floor, furniture & studio backgrounds.
Also saves cutout.webp (transparent RGBA rectified carpet for Virtual Try-On) & detail crops for <3-photo cards.
"""
import io, json, math, os, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(os.environ.get('KILIM_ROOT', '/opt/kilim'))
CATALOG_PATH = ROOT / 'data' / 'catalog.json'
OUT_DIR = ROOT / 'assets' / 'interiors'
TPL_DIR = OUT_DIR / 'templates'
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
    """Order 4 points as [TL, TR, BR, BL]."""
    pts = pts.reshape(4, 2).astype(np.float32)
    s = pts.sum(axis=1)
    d = np.diff(pts, axis=1).reshape(-1)
    return np.array([pts[np.argmin(s)], pts[np.argmin(d)], pts[np.argmax(s)], pts[np.argmax(d)]], dtype=np.float32)


def detect_shape_hint(p: dict) -> str:
    labels = ' '.join(str(s.get('label', '')) for s in (p.get('sizes') or [])).lower()
    if 'круглый' in labels and 'прямоугольный' not in labels and 'овальный' not in labels:
        return 'round'
    if 'овальный' in labels and 'прямоугольный' not in labels:
        return 'oval'
    if 'дорожка' in labels and 'прямоугольный' not in labels:
        return 'runner'
    return 'rect'


def segment_and_rectify(pil_img: Image.Image, shape_hint: str) -> Image.Image:
    """
    1. Segment carpet from laminate/wood/studio background using GrabCut + morphological cleanup.
    2. For rectangular/runner carpets shot in perspective: fit true 4-corner quadrilateral of the
       segmented carpet and perspective-rectify (de-warp) to a clean top-down flat carpet with ZERO background.
    3. For oval/round carpets: keep exact smooth contour alpha mask (zero laminate/white box).
    """
    rgb = pil_img.convert('RGB')
    max_s = 768
    if max(rgb.size) > max_s:
        rgb.thumbnail((max_s, max_s), Image.Resampling.LANCZOS)
    arr = np.asarray(rgb, dtype=np.uint8)
    h, w, _ = arr.shape
    bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)

    # Fast check: uniform white studio background (common for oval/round/flat carpets)
    corners = np.array([arr[3, 3], arr[3, w - 4], arr[h - 4, 3], arr[h - 4, w - 4]], dtype=np.int16)
    bg_med = np.median(corners, axis=0)
    corner_spread = np.max(np.abs(corners - bg_med))

    mask = None
    if np.min(bg_med) > 228 and corner_spread < 18:
        # Clean studio white flood-fill mask
        diff = np.max(np.abs(arr.astype(np.int16) - bg_med), axis=2)
        bg_cand = (diff < 22).astype(np.uint8)
        ff = np.zeros((h + 2, w + 2), np.uint8)
        for sx, sy in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2)):
            if bg_cand[sy, sx]:
                cv2.floodFill(bg_cand, ff, (sx, sy), 2)
        fg = (bg_cand != 2).astype(np.uint8) * 255
        if fg.sum() > 255 * h * w * 0.12:
            mask = fg

    if mask is None:
        # OpenCV GrabCut initialized with definite background along outer border strips + definite foreground in center
        gc_mask = np.full((h, w), cv2.GC_PR_FGD, dtype=np.uint8)
        # Outer border pixels are almost always laminate/floor/walls (top-left/top-right corners especially)
        b_top = max(4, int(h * 0.03))
        b_side = max(4, int(w * 0.03))
        gc_mask[:b_top, :] = cv2.GC_PR_BGD
        gc_mask[:, :b_side] = cv2.GC_PR_BGD
        gc_mask[:, w - b_side:] = cv2.GC_PR_BGD
        # Definite background in the 2 top corners (and bottom corners for oval/round carpets!)
        cw_c, ch_c = max(8, int(w * 0.07)), max(8, int(h * 0.07))
        gc_mask[:ch_c, :cw_c] = cv2.GC_BGD
        gc_mask[:ch_c, w - cw_c:] = cv2.GC_BGD
        if shape_hint in ('oval', 'round'):
            ocw, och = max(12, int(w * 0.12)), max(12, int(h * 0.12))
            gc_mask[:och, :ocw] = cv2.GC_BGD
            gc_mask[:och, w - ocw:] = cv2.GC_BGD
            gc_mask[h - och:, :ocw] = cv2.GC_BGD
            gc_mask[h - och:, w - ocw:] = cv2.GC_BGD
            gc_mask[h - b_top:, :] = cv2.GC_PR_BGD
        # Definite foreground in the center of the carpet
        gc_mask[int(h * 0.25):int(h * 0.78), int(w * 0.28):int(w * 0.72)] = cv2.GC_FGD

        bgd_model = np.zeros((1, 65), np.float64)
        fgd_model = np.zeros((1, 65), np.float64)
        try:
            cv2.grabCut(bgr, gc_mask, None, bgd_model, fgd_model, 4, cv2.GC_INIT_WITH_MASK)
            fg = np.where((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
        except Exception:
            fg = np.full((h, w), 255, dtype=np.uint8)

        # Keep largest connected component (the carpet) and fill internal holes
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
        if num_labels > 1:
            best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
            fg = np.where(labels == best, 255, 0).astype(np.uint8)
        # Close small gaps & fill interior holes
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, kernel)
        cnts, _ = cv2.findContours(fg, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if cnts:
            main_cnt = max(cnts, key=cv2.contourArea)
            fg = np.zeros((h, w), dtype=np.uint8)
            cv2.drawContours(fg, [main_cnt], -1, 255, thickness=cv2.FILLED)
        mask = fg

    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return rgb.convert('RGBA')
    cnt = max(cnts, key=cv2.contourArea)
    area = cv2.contourArea(cnt)
    if area < h * w * 0.12:
        return rgb.convert('RGBA')

    # Measure circularity / ovality vs quadrilateral
    peri = cv2.arcLength(cnt, True)
    hull = cv2.convexHull(cnt)
    hull_area = cv2.contourArea(hull)
    x, y, bw, bh = cv2.boundingRect(hull)

    # Check if oval or round (either from catalog shape OR from high elliptical fit)
    is_curved = shape_hint in ('oval', 'round')
    if not is_curved and len(hull) >= 5:
        ell_area = math.pi * (bw * 0.5) * (bh * 0.5)
        rect_area = bw * bh
        # If contour fills an ellipse much closer than its bounding box, it's oval/round
        if abs(hull_area - ell_area) < abs(hull_area - rect_area) * 0.45 and hull_area / max(1, rect_area) < 0.83:
            is_curved = True

    if is_curved:
        # Intersect with fitted ellipse to guarantee zero corner laminate artifacts on oval/round carpets
        if len(cnt) >= 5:
            (ecx, ecy), (ea, eb), eang = cv2.fitEllipse(cnt)
            ell = ((ecx, ecy), (ea * 0.96, eb * 0.96), eang)
            ell_mask = np.zeros((h, w), dtype=np.uint8)
            cv2.ellipse(ell_mask, ell, 255, thickness=cv2.FILLED)
            mask = cv2.bitwise_and(mask, ell_mask)
            ys, xs = np.where(mask > 0)
            if len(ys) > 100:
                y, x = int(ys.min()), int(xs.min())
                bh, bw = int(ys.max()) - y + 1, int(xs.max()) - x + 1
        eroded = cv2.erode(mask, np.ones((3, 3), np.uint8), iterations=1)
        soft = cv2.GaussianBlur(eroded, (5, 5), 1.0)
        crop_rgb = arr[y:y + bh, x:x + bw]
        crop_a = soft[y:y + bh, x:x + bw]
        rgba = np.dstack([crop_rgb, crop_a])
        return Image.fromarray(rgba, mode='RGBA')

    # Rectangular / square / runner carpet:
    # Find the 4 true perspective corners of the carpet hull and rectify to a clean flat rectangle!
    quad = None
    for eps_mult in (0.02, 0.03, 0.04, 0.055, 0.07):
        approx = cv2.approxPolyDP(hull, eps_mult * cv2.arcLength(hull, True), True)
        if len(approx) == 4:
            quad = order_quad(approx)
            break

    if quad is None:
        # Fallback: compute extreme corners along the hull (TL, TR, BR, BL)
        pts = hull.reshape(-1, 2).astype(np.float32)
        s = pts.sum(axis=1)
        d = np.diff(pts, axis=1).reshape(-1)
        quad = np.array([pts[np.argmin(s)], pts[np.argmin(d)], pts[np.argmax(s)], pts[np.argmax(d)]], dtype=np.float32)

    # Slightly inset quad by 1.5% toward center to guarantee zero residual laminate edge pixels
    center = quad.mean(axis=0)
    quad_in = center + (quad - center) * 0.982

    top_w = float(np.linalg.norm(quad_in[1] - quad_in[0]))
    bot_w = float(np.linalg.norm(quad_in[2] - quad_in[3]))
    left_h = float(np.linalg.norm(quad_in[3] - quad_in[0]))
    right_h = float(np.linalg.norm(quad_in[2] - quad_in[1]))
    out_w = max(120, int(round(max(top_w, bot_w))))
    out_h = max(120, int(round(max(left_h, right_h))))
    # Guard against degenerate perspective quads
    if min(top_w, bot_w, left_h, right_h) < 40 or out_w / max(1, out_h) > 5 or out_h / max(1, out_w) > 5:
        crop_rgb = arr[y:y + bh, x:x + bw]
        crop_a = cv2.GaussianBlur(mask[y:y + bh, x:x + bw], (3, 3), 0.7)
        return Image.fromarray(np.dstack([crop_rgb, crop_a]), mode='RGBA')

    dst = np.array([[0, 0], [out_w - 1, 0], [out_w - 1, out_h - 1], [0, out_h - 1]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(quad_in, dst)
    rectified = cv2.warpPerspective(arr, M, (out_w, out_h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    # Soft 1px alpha feather on outer rim for seamless floor integration
    alpha = np.full((out_h, out_w), 255, dtype=np.uint8)
    alpha[0, :] = 0; alpha[-1, :] = 0; alpha[:, 0] = 0; alpha[:, -1] = 0
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.6)
    return Image.fromarray(np.dstack([rectified, alpha]), mode='RGBA')


def find_perspective_coeffs(dst_pts, src_pts):
    matrix = []
    for p1, p2 in zip(dst_pts, src_pts):
        matrix.append([p1[0], p1[1], 1, 0, 0, 0, -p2[0] * p1[0], -p2[0] * p1[1]])
        matrix.append([0, 0, 0, p1[0], p1[1], 1, -p2[1] * p1[0], -p2[1] * p1[1]])
    A = np.array(matrix, dtype=np.float64)
    B = np.array(src_pts, dtype=np.float64).reshape(8)
    return np.linalg.solve(A, B).tolist()


def composite_room(tpl_rgb: Image.Image, tpl_luma: np.ndarray, carpet_rgba: Image.Image, quad_norm, light_dir: str, orient: str) -> Image.Image:
    c = carpet_rgba
    cw, ch = c.size
    if orient == 'wide' and ch > cw * 1.15:
        c = c.transpose(Image.Transpose.ROTATE_90)
        cw, ch = c.size
    elif orient == 'long' and cw > ch * 1.15:
        c = c.transpose(Image.Transpose.ROTATE_90)
        cw, ch = c.size

    tl, tr, br, bl = [(x * W, y * H) for x, y in quad_norm]
    aspect = cw / max(1, ch)
    if orient == 'wide' and aspect < 1.15:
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
    dir_grad = (1.035 - 0.075 * xs) if light_dir == 'left' else (0.960 + 0.075 * xs)
    depth_grad = 0.965 + 0.045 * ys
    floor_cue = np.clip(0.88 + 0.14 * tpl_luma, 0.93, 1.07)
    shade = np.clip(dir_grad * depth_grad * floor_cue, 0.88, 1.09)[:, :, None]
    lit_rgb = np.clip(w_arr[:, :, :3] * shade, 0, 255)

    shadow_blur = warped.getchannel('A').filter(ImageFilter.GaussianBlur(5))
    sh_dx = 3 if light_dir == 'left' else -3
    sh_dy = 4
    shadow_mask = Image.new('L', (W, H), 0)
    shadow_mask.paste(shadow_blur, (sh_dx, sh_dy))
    sh_arr = np.asarray(shadow_mask, dtype=np.float32)[:, :, None] / 255.0 * 0.34

    base = np.asarray(tpl_rgb, dtype=np.float32)
    shadowed = base * (1.0 - sh_arr * (1.0 - alpha * 0.85))
    out = shadowed * (1.0 - alpha) + lit_rgb * alpha
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode='RGB')


def make_details(carpet_rgba: Image.Image, out_dir: Path):
    rgb = carpet_rgba.convert('RGB')
    w, h = rgb.size
    cw = max(140, int(w * 0.62))
    ch = max(105, int(min(h * 0.62, cw * 0.75)))
    cw = min(w, int(ch / 0.75))
    x0, y0 = (w - cw) // 2, (h - ch) // 2
    rgb.crop((x0, y0, x0 + cw, y0 + ch)).resize((800, 600), Image.Resampling.LANCZOS).save(out_dir / 'detail-1.webp', 'WEBP', quality=85, method=4)

    bw = max(140, int(w * 0.55))
    bh = max(105, int(min(h * 0.55, bw * 0.75)))
    bw = min(w, int(bh / 0.75))
    rgb.crop((w - bw, h - bh, w, h)).resize((800, 600), Image.Resampling.LANCZOS).save(out_dir / 'detail-2.webp', 'WEBP', quality=85, method=4)


def download_image(url: str) -> Image.Image:
    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; KilimGallery/2.0)'})
            with urllib.request.urlopen(req, timeout=20) as r:
                return Image.open(io.BytesIO(r.read()))
        except Exception as e:
            last_err = e
            time.sleep(0.5 * (attempt + 1))
    raise last_err


def main():
    only_ids = None
    force = '--force' in sys.argv
    for a in sys.argv[1:]:
        if a.startswith('--ids='):
            only_ids = set(a.split('=', 1)[1].split(','))

    catalog = json.loads(CATALOG_PATH.read_text(encoding='utf-8'))
    templates = {}
    for key, label, quad, light_dir, orient in ROOMS:
        t = Image.open(TPL_DIR / f'{key}.jpg').convert('RGB').resize((W, H), Image.Resampling.LANCZOS)
        luma = np.asarray(t.convert('L'), dtype=np.float32) / 255.0
        templates[key] = (t, luma, label, quad, light_dir, orient)

    items = [p for p in catalog if p['id'] in only_ids] if only_ids else catalog
    manifest = json.loads(MANIFEST_PATH.read_text(encoding='utf-8')) if MANIFEST_PATH.exists() else {}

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
            src_img = download_image(real_orig[0]['src'])
            carpet_rgba = segment_and_rectify(src_img, detect_shape_hint(p))
            carpet_rgba.save(cutout_path, 'WEBP', quality=86, method=4)
            for k in need_rooms:
                t, luma, label, quad, light_dir, orient = templates[k]
                comp = composite_room(t, luma, carpet_rgba, quad, light_dir, orient)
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

    t0 = time.time()
    ok = cached = err = 0
    with ThreadPoolExecutor(max_workers=3) as ex:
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
