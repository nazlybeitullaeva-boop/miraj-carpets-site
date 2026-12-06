'use strict';
// «Примерить в моей комнате»: the buyer uploads a photo of their room, the image model returns the same room with
// the chosen carpet on the floor. Uses the same image model as the owner's interior photos (lib/interiors.cjs):
// GEMINI_API_KEY, or Vercel AI Gateway. The buyer's photo is passed to the model and is not stored on the site.
const interiors = require('./interiors.cjs');
const fail = (status, message) => Object.assign(new Error(message), { status });
const MAX_ROOM_BYTES = 2800000; // base64 plus JSON must fit the standalone server's 4 MB request limit

// The button is shown only when the model is reachable for sure: a Gemini key, a Gateway key, or the owner turned
// the Gateway on explicitly (ROOM_PREVIEW=gateway: on Vercel it works without a key once a card is on the account).
const enabled = () => interiors.configured() || process.env.ROOM_PREVIEW === 'gateway';
const int = (v, d) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; };
const limits = () => ({ perIp: int(process.env.ROOM_PREVIEW_LIMIT_PER_IP, 3), total: int(process.env.ROOM_PREVIEW_LIMIT_TOTAL, 60) });

function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
function parseRoomImage(dataUrl) {
  if (typeof dataUrl !== 'string') throw fail(400, 'Загрузите фото комнаты');
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw fail(400, 'Поддерживаются фото JPEG, PNG или WebP');
  if (m[2].length > Math.ceil(MAX_ROOM_BYTES / 3) * 4) throw fail(413, 'Фото слишком большое. Выберите снимок поменьше.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.toString('base64') !== m[2]) throw fail(400, 'Повреждённое фото. Выберите другой файл.');
  const mime = sniff(buf);
  if (!mime) throw fail(400, 'Файл не похож на фотографию. Выберите другое фото.');
  if (mime !== m[1]) throw fail(400, 'Формат фото не совпадает с содержимым файла.');
  return { mime, data: m[2] };
}
async function validateImage(image) {
  try {
    await require('sharp')(Buffer.from(image.data, 'base64'), { limitInputPixels: 40000000 }).rotate().resize(1, 1).toBuffer();
  } catch { throw fail(400, 'Не удалось открыть фото. Выберите исправный JPEG, PNG или WebP.'); }
}
function product(productId) {
  const id = typeof productId === 'string' ? productId : '';
  const p = interiors.byId.get(id) || interiors.byId.get(id.replace(/-(rect|oval|round|square|runner)$/, ''));
  if (!p) throw fail(404, 'Для этого ковра примерка пока недоступна');
  if (!(p.photos || []).some(x => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(x?.src || ''))) throw fail(409, 'У ковра нет фото поставщика для примерки');
  return p;
}
const PLACEMENTS = {
  auto: 'Choose the most natural interior-designer placement for this room: in a living room anchor the seating group with the front legs of the sofa or armchairs resting on the carpet edge; in a bedroom extend under the lower two-thirds of the bed; in a dining room center under the table and chairs; in an open space align centrally with the main floor axis.',
  under_furniture: 'Tuck the carpet deeper under the primary furniture (sofa, bed, or armchairs) so the front legs sit roughly 25–40 cm onto the carpet, tightly anchoring the furniture zone — while STILL strictly preserving its true physical dimensions and never enlarging the carpet to reach furniture.',
  center: 'Place the carpet centered in the open floor area with balanced visible floor margins around it, aligned cleanly with the room walls and floorboards.',
  rotate: 'Rotate the carpet 90 degrees horizontally so its longer side runs perpendicular to the default orientation, staying strictly aligned with the room floor perspective and preserving its exact aspect ratio.',
  closer: 'Shift the carpet slightly closer toward the foreground / camera in the open floor space while keeping natural perspective, exact physical scale, and alignment with the furniture.'
};
const cleanPlacement = v => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(PLACEMENTS, v) ? v : 'auto');

// The size comes from the storefront as text ("2x3", "1,6x2,3"); only digits and separators get into the prompt.
const cleanSize = s => { const m = /^\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*[xх×]\s*(\d{1,2}(?:[.,]\d{1,2})?)/i.exec(String(s || '')); return m ? `${m[1]}x${m[2]}`.replace(/,/g, '.') : ''; };

function parseDims(sizeLabel) {
  const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(String(sizeLabel || ''));
  if (!m) return null;
  const a = parseFloat(m[1]), b = parseFloat(m[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  const short = Math.min(a, b), long = Math.max(a, b);
  return {
    short, long,
    shortCm: Math.round(short * 100),
    longCm: Math.round(long * 100),
    area: short * long,
    ratio: long / short
  };
}

function detectShape(rawSize, p, dims) {
  const src = `${rawSize || ''} ${(p && p.shape) || ''}`;
  if (/овал|oval/i.test(src)) return 'oval';
  if (/круг|round/i.test(src)) return 'round';
  if (/дорожк|runner/i.test(src)) return 'runner';
  if (/квадрат|square/i.test(src) || (dims && dims.ratio <= 1.08)) return 'square';
  return 'rectangular';
}

const CAL_REFS = {
  sofa: 'sofa width/length',
  bed: 'bed width',
  table: 'table length',
  floor: 'visible open floor span',
  door: 'doorway width'
};
function cleanCalibration(cal) {
  if (!cal || typeof cal !== 'object') return null;
  const ref = typeof cal.ref === 'string' && Object.prototype.hasOwnProperty.call(CAL_REFS, cal.ref) ? cal.ref : '';
  const cm = Math.round(Number(cal.cm));
  if (!ref || !Number.isFinite(cm) || cm < 40 || cm > 800) return null;
  return { ref, cm, m: cm / 100 };
}

function scaleInstruction(dims, shape, cal = null) {
  const shapeNotes = {
    oval: 'TRUE ELLIPTICAL OVAL silhouette with smooth rounded ends — NEVER turn it into a rectangle.',
    round: 'TRUE CIRCULAR silhouette with equal diameter in all directions (foreshortened naturally by floor perspective) — NEVER turn it into a rectangle or elongated oval.',
    runner: 'LONG NARROW RUNNER silhouette with straight parallel long edges.',
    square: 'TRUE SQUARE silhouette with equal sides (1 : 1).',
    rectangular: 'CRISP RECTANGULAR silhouette with straight parallel edges.'
  };
  const calNote = cal
    ? ` USER-MEASURED CALIBRATION RULER: The buyer measured the visible ${CAL_REFS[cal.ref]} in Image 1 as EXACTLY ${cal.cm} cm (${cal.m.toFixed(2)} m). Use this exact measurement as your primary scale ruler${dims ? ` (carpet short side = ${Math.round((dims.short / cal.m) * 100)}% and long side = ${Math.round((dims.long / cal.m) * 100)}% of this measured ${CAL_REFS[cal.ref]})` : ''}.`
    : '';
  if (!dims) {
    return `- STRICT SCALE & SHAPE (${shape}): ${shapeNotes[shape] || shapeNotes.rectangular}${calNote} Scale the carpet realistically using visible room and furniture landmarks in Image 1 (doorways ~0.85 m, 3-seat sofas ~2.2 m, beds ~1.6–2.0 m, baseboards ~10 cm). Preserve the exact aspect ratio and shape of Image 2 — never stretch, compress, or deform the carpet.`;
  }
  const sofaPct = Math.round((dims.long / 2.2) * 100);
  const ratioStr = `1 : ${dims.ratio.toFixed(2)}`;
  const shapeRule = `Exact shape: ${shape.toUpperCase()} — ${shapeNotes[shape] || shapeNotes.rectangular} Exact outer aspect ratio MUST be ${dims.shortCm}:${dims.longCm} (${ratioStr}) — NEVER stretch, widen, squash, crop, or distort the carpet into a different proportion.${calNote}`;
  if (dims.area <= 1.5 || dims.short <= 0.9) {
    return `- CRITICAL SMALL-RUG SCALE (${dims.short}x${dims.long} m = ${dims.shortCm}×${dims.longCm} cm, area ${dims.area.toFixed(2)} m²): THIS IS A SMALL, COMPACT ACCENT / BEDSIDE RUG — NOT a room-sized carpet! ${shapeRule} Compared to visible room landmarks (standard doorway ~85 cm wide, 3-seat sofa ~220 cm long, queen bed ~160–180 cm wide), this rug is ONLY ${dims.shortCm} cm wide (roughly one doorway or one sofa cushion depth) and ${dims.longCm} cm long (only ~${sofaPct}% of a 3-seat sofa). DO NOT enlarge it to fill the room or widen it into a squarish rug — leave MOST of the room floor completely bare and visible around this small rug.`;
  }
  if (dims.area <= 2.8) {
    return `- CRITICAL COMPACT-RUG SCALE (${dims.short}x${dims.long} m = ${dims.shortCm}×${dims.longCm} cm, area ${dims.area.toFixed(2)} m²): THIS IS A COMPACT SMALL-TO-MEDIUM RUG. ${shapeRule} Calibrate strictly against room landmarks (standard 3-seat sofa ~220 cm long, doorway ~85 cm wide, bed ~160–200 cm wide): its ${dims.longCm} cm length is roughly ~${sofaPct}% of a 3-seat sofa, covering only a modest area of floor with wide bare floor margins clearly visible around it.`;
  }
  if (dims.area <= 6.5) {
    return `- STRICT MEDIUM-RUG SCALE (${dims.short}x${dims.long} m = ${dims.shortCm}×${dims.longCm} cm, area ${dims.area.toFixed(2)} m²): ${shapeRule} Calibrate accurately against visible room landmarks (standard 3-seat sofa ~220 cm long, bed ~160–200 cm wide, doorway ~85 cm, baseboards ~10 cm): its ${dims.longCm} cm length is ~${sofaPct}% of a 2.2 m sofa, leaving balanced bare floor margins along the walls.`;
  }
  return `- STRICT LARGE-RUG SCALE (${dims.short}x${dims.long} m = ${dims.shortCm}×${dims.longCm} cm, area ${dims.area.toFixed(2)} m²): ${shapeRule} Calibrate accurately against visible room landmarks (3-seat sofa ~220 cm, bed ~160–200 cm, doorway ~85 cm): this large statement rug generously anchors the main furniture zone while leaving clean bare floor borders near the walls.`;
}

function prompt(p, sizeLabel, placement = 'auto', rawSize = '', calibration = null) {
  const placeKey = cleanPlacement(placement);
  const dims = parseDims(sizeLabel);
  const shape = detectShape(rawSize, p, dims);
  const cal = cleanCalibration(calibration);
  const placementText = (placeKey === 'auto' && dims && (dims.area <= 1.5 || dims.short <= 0.9))
    ? `Because this is a small ${dims.shortCm}×${dims.longCm} cm rug, place it naturally where a small rug belongs (e.g. centered directly in front of the sofa/coffee table, alongside one side of the bed, or in the open foreground floor) WITHOUT enlarging or stretching it to reach distant furniture.`
    : PLACEMENTS[placeKey];
  return [
    'Image 1 is a real photograph of the customer\'s room. Image 2 is the studio product photo of the exact carpet to place on the floor.',
    'Edit Image 1 into an indistinguishable, editorial-grade interior photograph with this exact carpet lying naturally on the floor:',
    '- Keep the room identical: walls, windows, curtains, furniture, decor, floor material outside the carpet, camera angle, lens distortion, and framing must not change. Do not add, remove, or redesign any furniture or decor.',
    '- Reproduce the carpet faithfully: keep the exact pattern, medallion/motif symmetry, border proportions, colors, weave style, and fringe (if present) from Image 2 without simplifying or inventing details.',
    scaleInstruction(dims, shape, cal),
    `- INTELLIGENT PLACEMENT: ${placementText}`,
    '- FURNITURE OCCLUSION & CONTACT SHADOWS: Any furniture legs, sofa bases, coffee table legs, chair legs, bed frames, lamp bases, or planters overlapping the carpet area MUST rest cleanly ON TOP of the carpet, casting crisp dark ambient-occlusion contact shadows into the pile and slightly indenting the fibers.',
    '- PHOTOREALISM, LIGHTING & TEXTURE: Align the carpet strictly with the floor perspective vanishing lines. Render authentic woven pile thickness (~8–12 mm raised edge with a soft contact shadow onto the floor), realistic textile fiber micro-texture, natural directional light falloff, subtle daylight/lamp sheen, and exact white balance, color temperature, grain, and sharpness matching Image 1. No text, no watermarks, no borders.'
  ].join('\n');
}
const { createHash } = require('node:crypto');
const RESULT_CACHE = new Map();
function cacheKey(productId, sizeLabel, base64Data, placement = 'auto', shape = 'rectangular', cal = null) {
  const calKey = cal ? `${cal.ref}:${cal.cm}` : '';
  return createHash('sha256').update(`${productId}|${sizeLabel}|${cleanPlacement(placement)}|${shape}|${calKey}|`).update(base64Data).digest('hex');
}
async function generate({ productId, size, image, placement, calibration }, fetchImpl = fetch, oidc = '') {
  if (!enabled()) throw fail(503, 'Примерка в комнате скоро будет доступна.');
  const p = product(productId);
  const room = parseRoomImage(image);
  await validateImage(room);
  const rawSize = typeof size === 'string' && size.trim() ? size : String((p.sizes[0] && p.sizes[0].label) || '');
  const sizeLabel = cleanSize(size) || cleanSize(p.sizes[0] && p.sizes[0].label);
  const placeKey = cleanPlacement(placement);
  const shape = detectShape(rawSize, p, parseDims(sizeLabel));
  const cal = cleanCalibration(calibration);
  const useCache = process.env.NODE_ENV !== 'test' && fetchImpl === fetch;
  const ck = useCache ? cacheKey(p.id, sizeLabel, room.data, placeKey, shape, cal) : '';
  const hit = useCache ? RESULT_CACHE.get(ck) : null;
  if (hit && hit.exp > Date.now()) return hit.dataUrl;
  // Both sequential network calls must finish within the timeout budget.
  const deadline = AbortSignal.timeout(85000);
  const boundedFetch = (url, options = {}) => fetchImpl(url, { ...options, signal: options.signal ? AbortSignal.any([deadline, options.signal]) : deadline });
  const carpet = await interiors.sourcePhoto(p, boundedFetch);
  const img = await interiors.imageModel([room, carpet], prompt(p, sizeLabel, placeKey, rawSize, cal), boundedFetch, oidc);
  if (!img || typeof img.data !== 'string' || img.data.length > 20000000 || !/^image\/(jpeg|png|webp)$/.test(img.mime || '') || sniff(Buffer.from(img.data, 'base64')) !== img.mime) throw fail(502, 'Нейросеть не смогла обработать это фото. Попробуйте другой снимок комнаты.');
  // Sent back as high-quality JPEG, longest side up to 2048 px: crisp fibers without exceeding response limits.
  try {
    const jpeg = await require('sharp')(Buffer.from(img.data, 'base64'), { limitInputPixels: 40000000 }).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    const dataUrl = 'data:image/jpeg;base64,' + jpeg.toString('base64');
    if (useCache) {
      if (RESULT_CACHE.size >= 200) RESULT_CACHE.delete(RESULT_CACHE.keys().next().value);
      RESULT_CACHE.set(ck, { dataUrl, exp: Date.now() + 86400000 });
    }
    return dataUrl;
  } catch { throw fail(502, 'Нейросеть вернула повреждённое изображение. Повторите попытку.'); }
}
module.exports = { prompt, enabled, limits, parseRoomImage, validateImage, product, generate, sniff, cleanSize, cleanPlacement, cleanCalibration, parseDims, detectShape, PLACEMENTS, CAL_REFS, MAX_ROOM_BYTES };
