'use strict';
// Interior visualisations for the chat (Telegram and the site): the image model gets the REAL supplier photo of a
// catalogue carpet and puts exactly that carpet into a room — a living room, a bedroom, a style the buyer asked for,
// or the buyer's own room photo. Same model and keys as the owner's interior photos (lib/interiors.cjs):
// GEMINI_API_KEY (GEMINI_IMAGE_MODEL, default gemini-2.5-flash-image) or Vercel AI Gateway.
// Every result is labelled as a visualisation: it is not a photo of the product.
const interiors = require('./interiors.cjs');
const room = require('./room-preview.cjs');
const metrics = require('./metrics.cjs');

const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const available = (oidc = '') => interiors.configured(oidc);

// Buyer's words → one of the prepared scenes (or a free scene for anything else).
function roomKey(text) {
  const t = String(text || '').toLowerCase();
  if (/спальн|bedroom/.test(t)) return 'bedroom';
  if (/гостин|зал\b|living/.test(t)) return 'living';
  if (/столов|кухн|обеден|dining/.test(t)) return 'dining';
  if (/прихож|коридор|hall/.test(t)) return 'hallway';
  if (/детск|kids/.test(t)) return 'kids';
  if (/кабинет|офис|office/.test(t)) return 'office';
  return '';
}
const ROOM_RU = { living: 'гостиная', bedroom: 'спальня', dining: 'столовая', hallway: 'прихожая', kids: 'детская', office: 'кабинет' };
const STYLE_EN = [[/скандинав/, 'Scandinavian'], [/лофт|индастри/, 'industrial loft'], [/неоклассик/, 'neoclassical'], [/классик|классич/, 'classic, elegant'], [/минимал/, 'minimalist'],
  [/современ|модерн/, 'modern contemporary'], [/восточн|ориентал/, 'oriental'], [/бохо/, 'boho'], [/прованс/, 'Provence'], [/хай.?тек/, 'high-tech'], [/japandi|джапанди/, 'Japandi'],
  [/светл/, 'light, airy, white and beige tones'], [/темн|тёмн/, 'dark, moody tones'], [/уютн/, 'cosy, warm']];
// Only letters, digits and a few separators of the buyer's style words reach the prompt.
const cleanStyle = s => String(s || '').replace(/[^\p{L}\p{N} ,.-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
function styleHint(style) {
  const s = cleanStyle(style).toLowerCase(); if (!s) return '';
  const en = STYLE_EN.filter(([re]) => re.test(s)).map(([, v]) => v);
  return en.length ? en.join(', ') : s; // the image model understands Russian too
}
const SCENE = { ...Object.fromEntries(Object.entries(interiors.ROOMS).map(([k, v]) => [k, v.scene])), office: 'a home office with a desk, a chair and bookshelves' };
function prompt(p, key, style, variant = 0) {
  const base = interiors.prompt(SCENE[key] && interiors.ROOMS[key] ? key : 'living', p);
  const scene = SCENE[key] || SCENE.living;
  const st = styleHint(style);
  return base.replace(interiors.ROOMS[interiors.ROOMS[key] ? key : 'living'].scene, scene) +
    (st ? ` Interior style: ${st}.` : '') + (variant ? ` Variation ${variant + 1}: use a different furniture arrangement and camera angle than usual.` : '');
}
// One image: { product, room?, style?, roomPhoto? ({mime,data}), size?, variant? } → { buffer (JPEG), caption, room, style }.
async function render(task, { fetch: fetchImpl = fetch, oidc = '', pool } = {}) {
  if (!available(oidc)) throw fail(503, 'Генерация изображений не подключена', 'unavailable');
  if (pool && !(await metrics.allowImage(pool))) throw fail(429, 'Дневной лимит визуализаций исчерпан', 'limit');
  const p = task.product;
  if (!p) throw fail(404, 'Ковёр не найден', 'product');
  const t0 = Date.now();
  try {
    const carpet = await interiors.sourcePhoto(p, fetchImpl);
    const key = task.roomPhoto ? '' : (roomKey(task.room) || interiors.roomsFor(p)[0]);
    const text = task.roomPhoto ? room.prompt(p, room.cleanSize(task.size) || room.cleanSize(p.sizes[0] && p.sizes[0].label)) + (task.style ? `\n- Interior style hint for decor only (keep the room as is): ${styleHint(task.style)}.` : '')
      : prompt(p, key, task.style, task.variant || 0);
    const img = await interiors.imageModel(task.roomPhoto ? [task.roomPhoto, carpet] : carpet, text, fetchImpl, oidc);
    if (!img || !/^image\/(jpeg|png|webp)$/.test(img.mime || '')) throw fail(502, 'Модель не вернула изображение', 'empty');
    let buffer = Buffer.from(img.data, 'base64');
    try { buffer = await require('sharp')(buffer).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toBuffer(); } catch {}
    const where = task.roomPhoto ? 'в вашей комнате' : (ROOM_RU[key] || 'интерьер') + (task.style ? ', ' + cleanStyle(task.style) : '');
    if (pool) await metrics.many(pool, { 'images:ok': 1, 'images:ms': Date.now() - t0 });
    return { buffer, mime: 'image/jpeg', room: task.roomPhoto ? 'комната клиента' : ROOM_RU[key] || '', style: cleanStyle(task.style),
      caption: `Интерьерная визуализация (создана ИИ, это не фото товара): ${p.name} — ${where}.\nРеальные фото и видео ковра пришлём по запросу.` };
  } catch (e) {
    if (pool) await metrics.add(pool, 'images:error');
    console.error('visualize', p && p.id, e && e.message);
    throw e.code ? e : fail(e.status || 502, e.message || 'Ошибка генерации', 'model');
  }
}
module.exports = { available, render, roomKey, styleHint, cleanStyle, prompt, ROOM_RU };
