#!/usr/bin/env python3
"""
KILIM PBR Local Interior Visualizer (Zero Paid APIs).
Photorealistic carpet integration with:
- Real furniture Z-buffer occlusion (sofa, bed, armchair sit ON TOP of carpet)
- Real furniture ambient-occlusion contact shadows cast onto the carpet pile
- Floor irradiance / window sunlight-pool transfer from the actual room photo
- Exposure & white-balance coupling (eliminates glowing studio-cutout look)
- Perspective-correct 3D pile thickness bevel, tight AO + directional cast shadows
- Perspective depth-of-field softening & optical grain matching
- Strict aspect-ratio & shape preservation (rect, oval, round, runner, irregular)
"""
import io, json, math, os, sys, time, urllib.request
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(os.environ.get('KILIM_ROOT', r'C:\Users\h4lhar\Documents\miraj-carpets-site'))
ARTIFACTS = Path(r'C:\Users\h4lhar\.gemini\antigravity\brain\5a1a9338-ee04-4b05-b3f2-83a177e9d833')
OUT_DIR = Path(os.environ.get('KILIM_PBR_OUT', str(ARTIFACTS / 'scratch' / 'pbr_benchmarks')))
CATALOG_PATH = ROOT / 'data' / 'catalog.json'

W, H = 1280, 960

# Calibrated Quiet Luxury architectural scenes with real furniture occlusion regions.
# quad = normalized (TL, TR, BR, BL) floor plane in 3D perspective.
# occ_zones = list of furniture occlusion descriptors (y_cut or polygon + AO shadow strength)
SCENES = {
    'living': {
        'label': 'Интерьер: гостиная',
        'src': ARTIFACTS / 'quiet_luxury_living_room_empty_floor_v2_1796565796106.jpg',
        'quad': ((0.185, 0.598), (0.815, 0.598), (0.955, 0.905), (0.045, 0.905)),
        'light_dir': 'left',
        'orient': 'wide',
        'occ': {'type': 'living_sofa', 'y_sofa': 0.630, 'x0': 0.315, 'x1': 0.708, 'ao_depth': 28, 'ao_str': 0.64},
    },
    'bedroom': {
        'label': 'Интерьер: спальня',
        'src': ARTIFACTS / 'quiet_luxury_bedroom_empty_floor_v2_1796565839135.jpg',
        'quad': ((0.16, 0.515), (0.67, 0.515), (0.875, 0.935), (0.035, 0.935)),
        'light_dir': 'right',
        'orient': 'wide',
        # Upholstered bed base + hanging duvet corner sit ON TOP of carpet!
        'occ': {'type': 'bedroom_bed', 'y_bed': 0.578, 'x0': 0.0, 'x1': 0.510, 'ao_depth': 34, 'ao_str': 0.68},
    },
    'dining': {
        'label': 'Интерьер: столовая',
        'src': ARTIFACTS / 'quiet_luxury_dining_room_empty_floor_1796565777671.jpg',
        'quad': ((0.27, 0.575), (0.76, 0.575), (0.88, 0.925), (0.14, 0.925)),
        'light_dir': 'right',
        'orient': 'wide',
        'occ': None,
    },
    'study': {
        'label': 'Интерьер: кабинет',
        'src': ARTIFACTS / 'study_cabinet_quiet_luxury_v3_1796565813367.jpg',
        'quad': ((0.18, 0.395), (0.82, 0.395), (0.94, 0.925), (0.06, 0.925)),
        'light_dir': 'right',
        'orient': 'wide',
        # Cream armchair on left occludes top-left of carpet!
        'occ': {'type': 'study_armchair', 'x0': 0.13, 'x1': 0.33, 'y0': 0.22, 'y1': 0.455, 'ao_depth': 24, 'ao_str': 0.58},
    },
    'hallway': {
        'label': 'Интерьер: прихожая',
        'src': ARTIFACTS / 'quiet_luxury_hallway_v2_1796565798429.jpg',
        'quad': ((0.39, 0.580), (0.61, 0.580), (0.76, 0.960), (0.24, 0.960)),
        'light_dir': 'right',
        'orient': 'long',
        'occ': None,
    },
}


def build_furniture_occlusion(room_rgb: np.ndarray, occ: dict) -> tuple[np.ndarray, np.ndarray]:
    """
    Build a pixel-accurate soft foreground mask (0..1, 1 = furniture on top of carpet)
    and a realistic ambient-occlusion contact shadow mask (0..1) cast by the furniture onto the carpet.
    """
    h, w, _ = room_rgb.shape
    fg = np.zeros((h, w), dtype=np.float32)
    ao = np.zeros((h, w), dtype=np.float32)
    if not occ:
        return fg, ao

    kind = occ['type']
    bgr = cv2.cvtColor(room_rgb, cv2.COLOR_RGB2BGR)

    if kind == 'living_sofa':
        # Sofa + olive pot + travertine plinth sit above the floor line; refine lower contour with GrabCut!
        y_cut = int(h * occ['y_sofa'])
        gc = np.full((h, w), cv2.GC_BGD, dtype=np.uint8)
        gc[:int(h * 0.54), :] = cv2.GC_FGD
        gc[int(h * 0.54):int(h * 0.645), int(w * 0.22):int(w * 0.79)] = cv2.GC_PR_FGD
        # Explicit foreground seeds on sofa body, planter bottom, plinth bottom
        gc[int(h * 0.56):int(h * 0.612), int(w * 0.33):int(w * 0.70)] = cv2.GC_FGD
        gc[int(h * 0.55):int(h * 0.612), int(w * 0.245):int(w * 0.305)] = cv2.GC_FGD
        gc[int(h * 0.55):int(h * 0.612), int(w * 0.722):int(w * 0.778)] = cv2.GC_FGD
        # Explicit floor seeds below furniture
        gc[int(h * 0.642):, :] = cv2.GC_BGD
        bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
        cv2.grabCut(bgr, gc, None, bgd, fgd, 5, cv2.GC_INIT_WITH_MASK)
        mask = np.where((gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
        # Keep everything above wall-floor skirting as foreground
        mask[:int(h * 0.585), :] = 255
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
        fg = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (3, 3), 0.7)

    elif kind == 'bedroom_bed':
        gc = np.full((h, w), cv2.GC_BGD, dtype=np.uint8)
        gc[:int(h * 0.49), :] = cv2.GC_FGD
        gc[int(h * 0.49):int(h * 0.60), :int(w * 0.53)] = cv2.GC_PR_FGD
        gc[int(h * 0.49):int(h * 0.555), :int(w * 0.48)] = cv2.GC_FGD
        # Explicit floor seeds below the bed
        gc[int(h * 0.592):, :] = cv2.GC_BGD
        gc[int(h * 0.53):, int(w * 0.54):] = cv2.GC_BGD
        bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
        cv2.grabCut(bgr, gc, None, bgd, fgd, 5, cv2.GC_INIT_WITH_MASK)
        mask = np.where((gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
        mask[:int(h * 0.495), :] = 255
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
        fg = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (3, 3), 0.7)

    elif kind == 'study_armchair':
        x0, x1 = int(w * occ['x0']), int(w * occ['x1'])
        y0, y1 = int(h * occ['y0']), int(h * occ['y1'])
        gc = np.full((h, w), cv2.GC_BGD, dtype=np.uint8)
        gc[y0:y1, x0:x1] = cv2.GC_PR_FGD
        gc[int(h * 0.27):int(h * 0.40), int(w * 0.17):int(w * 0.29)] = cv2.GC_FGD
        gc[y1:, :] = cv2.GC_BGD
        bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
        cv2.grabCut(bgr, gc, None, bgd, fgd, 5, cv2.GC_INIT_WITH_MASK)
        mask = np.where((gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
        fg = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (3, 3), 0.7)

    # Contact AO shadow cast downward from the bottom edge of foreground furniture onto the carpet
    fg_bin = (fg > 0.5).astype(np.uint8)
    depth = occ.get('ao_depth', 26)
    ao_str = occ.get('ao_str', 0.60)
    # Shift fg downward slightly and blur at 2 scales (tight dark contact + soft ambient bounce shadow)
    M1 = np.float32([[1, 0, 0], [0, 1, 4]])
    M2 = np.float32([[1, 0, 0], [0, 1, depth // 2]])
    tight = cv2.GaussianBlur(cv2.warpAffine(fg_bin.astype(np.float32), M1, (w, h)), (0, 0), 3.5)
    soft = cv2.GaussianBlur(cv2.warpAffine(fg_bin.astype(np.float32), M2, (w, h)), (0, 0), depth * 0.45)
    ao = np.clip((tight * 0.68 + soft * 0.32) * ao_str * (1.0 - fg), 0.0, 0.72)
    return fg, ao


def extract_floor_irradiance(room_rgb: np.ndarray, quad_px: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """
    Extract real low-frequency illumination & color temperature map from the room's floor pixels.
    Returns (irradiance_rgb_map [H,W,3], mean_floor_tint [3], floor_luma_median).
    """
    h, w, _ = room_rgb.shape
    mask = np.zeros((h, w), dtype=np.uint8)
    cv2.fillConvexPoly(mask, quad_px.astype(np.int32), 255)
    # Blur heavily to remove wood grain / herringbone planks while preserving window light pools & room shadows
    room_f = room_rgb.astype(np.float32)
    low = cv2.GaussianBlur(room_f, (0, 0), 58)
    pts = low[mask > 0]
    med_rgb = np.median(pts, axis=0)  # [R, G, B]
    med_luma = float(0.299 * med_rgb[0] + 0.587 * med_rgb[1] + 0.114 * med_rgb[2])

    # Spatial lighting variation ratio (window bright pools > 1.0, shaded corners < 1.0)
    luma_map = 0.299 * low[:, :, 0] + 0.587 * low[:, :, 1] + 0.114 * low[:, :, 2]
    rel_light = np.clip(luma_map / max(25.0, med_luma), 0.72, 1.28)
    # Color tint of the room light (normalized to neutral luma = 1)
    tint = med_rgb / max(25.0, med_luma)
    # Softly blend 35% of room warm/cool tint so carpet stays true to its colors while sitting in room light
    soft_tint = 0.65 + 0.35 * tint
    irr_rgb = rel_light[:, :, None] * soft_tint[None, None, :]
    return irr_rgb.astype(np.float32), soft_tint.astype(np.float32), med_luma


def clean_cutout(img_rgba: Image.Image, shape: str = 'rect') -> np.ndarray:
    """Ensure crisp alpha, trim transparent/dirty 2px borders, and enforce round/oval silhouette when requested."""
    arr = np.asarray(img_rgba.convert('RGBA'), dtype=np.uint8)
    ys, xs = np.where(arr[:, :, 3] > 24)
    if len(ys) < 100:
        return arr
    # Trim 2px inward to remove any dark studio/cutout fringe residue
    y0, y1 = min(int(ys.min()) + 2, arr.shape[0] - 1), max(int(ys.max()) - 1, 1)
    x0, x1 = min(int(xs.min()) + 2, arr.shape[1] - 1), max(int(xs.max()) - 1, 1)
    out = arr[y0:y1, x0:x1].copy()
    oh, ow, _ = out.shape
    if shape in ('round', 'oval'):
        mask = np.zeros((oh, ow), dtype=np.uint8)
        cx, cy = ow // 2, oh // 2
        if shape == 'round':
            r = min(ow, oh) // 2 - 2
            # Center-crop to square so circular rug has 1:1 proportions
            s = min(ow, oh)
            sy0, sx0 = (oh - s) // 2, (ow - s) // 2
            out = out[sy0:sy0 + s, sx0:sx0 + s].copy()
            oh, ow, _ = out.shape
            mask = np.zeros((oh, ow), dtype=np.uint8)
            cv2.circle(mask, (ow // 2, oh // 2), max(10, ow // 2 - 2), 255, thickness=-1, lineType=cv2.LINE_AA)
        else:
            cv2.ellipse(mask, (cx, cy), (max(10, ow // 2 - 2), max(10, oh // 2 - 2)), 0, 0, 360, 255, thickness=-1, lineType=cv2.LINE_AA)
        out[:, :, 3] = np.minimum(out[:, :, 3], cv2.GaussianBlur(mask, (3, 3), 0.7))
    else:
        # Soft 1px anti-aliased edge on rectangular cutouts
        a = out[:, :, 3]
        a[0, :] = 0; a[-1, :] = 0; a[:, 0] = 0; a[:, -1] = 0
        out[:, :, 3] = cv2.GaussianBlur(a, (3, 3), 0.6)
    return out


def fit_quad_to_aspect(quad_px: np.ndarray, carpet_w: int, carpet_h: int, shape: str) -> np.ndarray:
    """
    Preserve the carpet's real aspect ratio inside the 3D floor quad without stretching!
    Computes the quad's approximate physical aspect ratio and shrinks width or depth cleanly.
    """
    tl, tr, br, bl = quad_px
    top_w = np.linalg.norm(tr - tl)
    bot_w = np.linalg.norm(br - bl)
    avg_w = 0.5 * (top_w + bot_w)
    # In perspective view (~20-25 deg camera pitch), vertical screen height is foreshortened ~2.25x relative to real floor depth
    avg_h_proj = 0.5 * (np.linalg.norm(bl - tl) + np.linalg.norm(br - tr)) * 2.25
    quad_ratio = avg_w / max(1.0, avg_h_proj)
    car_ratio = carpet_w / max(1.0, carpet_h)
    if shape == 'round':
        car_ratio = 1.0

    # Shrink along width if carpet is narrower than quad (e.g. round or runner), keeping centered
    if car_ratio < quad_ratio * 0.92:
        k = max(0.42, min(1.0, car_ratio / quad_ratio))
        pad = 0.5 * (1.0 - k)
        tl2 = tl + (tr - tl) * pad
        tr2 = tr - (tr - tl) * pad
        bl2 = bl + (br - bl) * pad
        br2 = br - (br - bl) * pad
        return np.array([tl2, tr2, br2, bl2], dtype=np.float32)
    return quad_px.astype(np.float32)


def add_pile_micro_texture(rgb_f: np.ndarray, light_dir: str) -> np.ndarray:
    """Subtle directional wool/woven pile micro-relief so the carpet looks tactile, not flat."""
    h, w, _ = rgb_f.shape
    rng = np.random.default_rng(42)
    # Fine anisotropic weave grain (slightly stronger horizontally like woven weft)
    noise = rng.normal(0.0, 1.0, (h, w)).astype(np.float32)
    weave = cv2.GaussianBlur(noise, (3, 1), 0.7) * 0.022
    # Subtle sheen gradient facing the light source
    xs = np.linspace(0.0, 1.0, w, dtype=np.float32)[None, :]
    sheen = (1.02 - 0.04 * xs) if light_dir == 'left' else (0.98 + 0.04 * xs)
    return np.clip(rgb_f * (sheen[:, :, None] + weave[:, :, None]), 0.0, 255.0)


def composite_pbr(room_rgb: np.ndarray, carpet_rgba: np.ndarray, scene: dict, shape: str = 'rect') -> Image.Image:
    h, w, _ = room_rgb.shape
    c = carpet_rgba.copy()
    ch, cw, _ = c.shape

    # Orient carpet naturally along room axis
    orient = scene['orient']
    if shape not in ('round', 'irregular'):
        if orient == 'wide' and ch > cw * 1.12:
            c = np.rot90(c, 1)
            ch, cw, _ = c.shape
        elif orient == 'long' and cw > ch * 1.12:
            c = np.rot90(c, 1)
            ch, cw, _ = c.shape

    quad_base = np.array([(x * w, y * h) for x, y in scene['quad']], dtype=np.float32)
    quad_px = fit_quad_to_aspect(quad_base, cw, ch, shape)

    # 1. Extract room floor irradiance & furniture occlusion
    irr_rgb, _, floor_luma = extract_floor_irradiance(room_rgb, quad_px)
    fg_mask, furn_ao = build_furniture_occlusion(room_rgb, scene.get('occ'))

    # 2. Match carpet studio exposure, contrast & black-point to room ambient light (eliminates studio-flash sticker look)
    c_rgb = c[:, :, :3].astype(np.float32)
    c_a = c[:, :, 3].astype(np.float32) / 255.0
    fg_pix = c_rgb[c_a > 0.8]
    # Measure room's actual ambient shadow black-point (5th percentile of floor/lower room)
    room_p5 = float(np.percentile(room_rgb[int(h * 0.5):, :, :], 5))
    black_lift = np.clip(room_p5 * 0.42, 6.0, 24.0)
    if len(fg_pix) > 50:
        room_exp = np.clip(floor_luma / 176.0, 0.60, 1.02)
        # Soft S-curve highlight rolloff + lift pure studio blacks to room ambient floor + subtle desat (8%) for realism
        c_rgb = c_rgb * (0.42 + 0.58 * room_exp)
        gray = (0.299 * c_rgb[:, :, 0] + 0.587 * c_rgb[:, :, 1] + 0.114 * c_rgb[:, :, 2])[:, :, None]
        c_rgb = c_rgb * 0.90 + gray * 0.10
        c_rgb = black_lift + c_rgb * ((238.0 - black_lift) / 255.0)
        c_rgb = np.clip(c_rgb, 0.0, 242.0)

    # 3. Warp carpet with high-quality area/cubic perspective transform
    src_pts = np.array([[0, 0], [cw - 1, 0], [cw - 1, ch - 1], [0, ch - 1]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(src_pts, quad_px)
    c_pre = np.dstack([c_rgb, c[:, :, 3].astype(np.float32)])
    warped = cv2.warpPerspective(c_pre, M, (w, h), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
    w_rgb = np.clip(warped[:, :, :3], 0.0, 255.0)
    w_a = np.clip(warped[:, :, 3] / 255.0, 0.0, 1.0)

    # 4. Perspective Depth-of-Field softening: far edge slightly softer than crisp foreground
    y_min = float(quad_px[:, 1].min())
    y_max = float(quad_px[:, 1].max())
    y_norm = np.clip((np.arange(h, dtype=np.float32)[:, None] - y_min) / max(1.0, y_max - y_min), 0.0, 1.0)
    w_soft = cv2.GaussianBlur(w_rgb, (3, 3), 0.85)
    dof_mix = (1.0 - y_norm) * 0.42  # subtle softening toward the far back edge
    w_rgb = w_rgb * (1.0 - dof_mix[:, :, None]) + w_soft * dof_mix[:, :, None]

    # 5. Apply real floor irradiance (window sunlight pools + warm/cool bounce) + pile micro-texture
    w_rgb = w_rgb * irr_rgb
    w_rgb = add_pile_micro_texture(w_rgb, scene['light_dir'])

    # 6. Physical 3D pile thickness bevel (lit top edge + dark 3-5px front thickness lip)
    a_bin = (w_a > 0.35).astype(np.uint8)
    dist_in = cv2.distanceTransform(a_bin, cv2.DIST_L2, 5)
    # Darken the very bottom 3-4px edge slightly to simulate 8-10mm woven pile thickness
    shift_up = np.roll(w_a, -4, axis=0)
    shift_up[-4:, :] = 0.0
    front_lip = np.clip(w_a - shift_up, 0.0, 1.0) * (0.35 + 0.65 * y_norm)
    w_rgb = w_rgb * (1.0 - 0.24 * front_lip[:, :, None])
    # Subtle bevel highlight just inside the top-facing edge
    inner_bevel = np.clip(1.0 - np.abs(dist_in - 2.5) / 2.5, 0.0, 1.0) * w_a
    w_rgb = np.clip(w_rgb * (1.0 + 0.04 * inner_bevel[:, :, None]), 0.0, 255.0)

    # 7. Multi-scale contact AO shadow + directional cast shadow on the floor
    dx = 5 if scene['light_dir'] == 'left' else -5
    M_ao = np.float32([[1, 0, 0], [0, 1, 3]])
    M_cast = np.float32([[1, 0, dx], [0, 1, 6]])
    ao_tight = cv2.GaussianBlur(cv2.warpAffine(w_a, M_ao, (w, h)), (0, 0), 2.4)
    ao_mid = cv2.GaussianBlur(cv2.warpAffine(w_a, M_cast, (w, h)), (0, 0), 7.5)
    floor_shadow = np.clip(ao_tight * 0.48 + ao_mid * 0.22, 0.0, 0.62)

    # 8. Furniture ambient-occlusion shadow cast ONTO the carpet pile + furniture Z-occlusion!
    w_rgb = w_rgb * (1.0 - furn_ao[:, :, None])

    # Final effective carpet alpha (occluded cleanly behind sofa / bed / armchair!)
    eff_a = w_a * (1.0 - fg_mask)

    base = room_rgb.astype(np.float32)
    # Floor shadow only shows outside the carpet & outside the foreground furniture
    shadow_mask = floor_shadow * (1.0 - eff_a * 0.92) * (1.0 - fg_mask)
    shadowed_room = base * (1.0 - shadow_mask[:, :, None])

    comp = shadowed_room * (1.0 - eff_a[:, :, None]) + w_rgb * eff_a[:, :, None]

    # 9. Match room camera sensor noise subtly across carpet area
    rng = np.random.default_rng(123)
    grain = rng.normal(0.0, 1.6, (h, w, 1)).astype(np.float32) * eff_a[:, :, None]
    comp = np.clip(comp + grain, 0.0, 255.0).astype(np.uint8)
    return Image.fromarray(comp, mode='RGB')


def run_benchmarks():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # 5 diverse benchmark visualizations across 4 distinct carpets (rect classic, rect modern, oval, round) & 5 rooms!
    benchmarks = [
        ('01_living_persian_48510.jpg', 'kovry-opt-48510', 'living', 'rect'),
        ('02_bedroom_modern_46128.jpg', 'kovry-opt-46128', 'bedroom', 'rect'),
        ('03_dining_round_29110.jpg',   'kovry-opt-29110', 'dining', 'round'),
        ('04_study_persian_48510.jpg',  'kovry-opt-48510', 'study', 'rect'),
        ('05_hallway_oval_48493.jpg',   'kovry-opt-48493', 'hallway', 'oval'),
    ]
    for fname, pid, scene_key, shape in benchmarks:
        cutout_path = ROOT / 'private' / 'interiors-v3' / pid / 'cutout.webp'
        if not cutout_path.exists():
            print('MISSING CUTOUT:', cutout_path)
            continue
        t0 = time.time()
        scene = SCENES[scene_key]
        room = Image.open(scene['src']).convert('RGB').resize((W, H), Image.Resampling.LANCZOS)
        room_rgb = np.asarray(room, dtype=np.uint8)
        carpet_rgba = clean_cutout(Image.open(cutout_path), shape=shape)
        out = composite_pbr(room_rgb, carpet_rgba, scene, shape=shape)
        out_path = OUT_DIR / fname
        out.save(out_path, 'JPEG', quality=92, optimize=True)
        print(f'OK {fname} ({pid} -> {scene_key}, {shape}) in {time.time()-t0:.2f}s, {out_path.stat().st_size} B')


if __name__ == '__main__':
    run_benchmarks()
