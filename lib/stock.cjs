'use strict';
// Owner control over the storefront: stock status per product and size, the owner's own products
// (collections the supplier does not list) and the owner's photos (e.g. interior shots made elsewhere).
const { randomUUID } = require('node:crypto');
const catalog = require('../data/catalog.json');
const byId = new Map(catalog.map(p => [p.id, p]));

const STATUS = { in: 'В наличии', order: 'Под заказ', out: 'Нет в наличии' };
const SHAPES = ['прямоугольный', 'овальный', 'круглый', 'квадратный', 'ковровая дорожка'];
const fail = (status, message) => Object.assign(new Error(message), { status });
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

async function setting(p, key) {
  return (await p.query('SELECT value FROM mirazh_settings WHERE key=$1', [key])).rows[0]?.value || null;
}
async function save(c, user, key, value, action, target, before) {
  await c.query('INSERT INTO mirazh_settings(key,value,updated_by) VALUES($1,$2,$3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()', [key, JSON.stringify(value), user.id]);
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)', [randomUUID(), user.id, action, target, JSON.stringify(before ?? null), JSON.stringify(value && value[target] !== undefined ? value[target] : null)]);
}
// Public data the storefront merges into the catalogue.
async function publicData(p) {
  const [stock, manual, videos] = await Promise.all([setting(p, 'stock'), setting(p, 'manual'), setting(p, 'videos')]);
  const rows = (await p.query('SELECT id,product_id,label,interior_size,position FROM mirazh_photos ORDER BY product_id,position,created_at')).rows;
  const photos = {};
  for (const r of rows.filter(r => !/интерьер|ai-визуализац/i.test(r.label || '') || (r.label === 'Интерьер: проверено' && r.interior_size))) {
    (photos[r.product_id] = photos[r.product_id] || []).push({ id: r.id, label: r.label || 'Фото', ...(r.interior_size ? { interiorSize: r.interior_size } : {}) });
  }
  return { stock: stock || {}, manual: Object.values(manual || {}), photos, videos: videos || {} };
}
// Product videos (links): the ИИ-менеджер sends them when a buyer asks for a video. {id, url} adds, {id, url, remove: true} removes.
async function setVideo(c, user, b) {
  const id = text(b.id, 120), manual = (await setting(c, 'manual')) || {};
  if (!knownProduct(id, manual)) throw fail(404, 'Товар не найден');
  const url = text(b.url, 500);
  if (!/^https:\/\/[^\s"'<>]+$/.test(url)) throw fail(400, 'Нужна ссылка на видео, начинается с https://');
  const all = (await setting(c, 'videos')) || {}, before = all[id] || null;
  const list = (all[id] || []).filter(u => u !== url);
  if (!b.remove) { if (list.length >= 5) throw fail(400, 'У товара уже 5 видео — удалите лишнее'); list.push(url); }
  if (list.length) all[id] = list; else delete all[id];
  await save(c, user, 'videos', all, 'video', id, before);
  return all[id] || [];
}
const knownProduct = (id, manual) => byId.has(id) || byId.has(String(id).replace(/-[a-z%0-9]+$/i, '')) || !!(manual && manual[id]);

// {id, status: auto|in|order|out|hidden, sizes: {label: auto|in|order|out}}
async function setStock(c, user, b) {
  const id = text(b.id, 120), manual = (await setting(c, 'manual')) || {};
  if (!knownProduct(id, manual)) throw fail(404, 'Товар не найден');
  const all = (await setting(c, 'stock')) || {}, before = all[id] || null, entry = {};
  if (b.status in STATUS || b.status === 'hidden') entry.status = b.status;
  const sizes = {};
  for (const [label, st] of Object.entries(b.sizes || {}).slice(0, 60)) if (st in STATUS) sizes[text(label, 120)] = st;
  if (Object.keys(sizes).length) entry.sizes = sizes;
  if (Object.keys(entry).length) all[id] = entry; else delete all[id];
  await save(c, user, 'stock', all, 'stock', id, before);
  return entry;
}
// The owner's own product, priced by the collection's price per m² like any other.
async function saveManual(c, user, b) {
  const all = (await setting(c, 'manual')) || {};
  const id = b.id && all[b.id] ? b.id : 'own-' + randomUUID().slice(0, 8);
  const collection = text(b.collection, 40).toUpperCase(), name = text(b.name, 140);
  if (!/^[A-Z0-9 ()\-]{2,40}$/.test(collection)) throw fail(400, 'Укажите коллекцию латиницей, как в прайсе');
  if (name.length < 2) throw fail(400, 'Укажите название ковра');
  const shape = SHAPES.includes(b.shape) ? b.shape : 'прямоугольный';
  const sizes = String(b.sizes || '').split(/[;,\n]+/).map(s => s.trim().replace(/\s*м$/i, '').replace(/\./g, ',').replace(/[хХ×*]/g, 'x')).filter(s => /^\d+(,\d+)?x\d+(,\d+)?$/.test(s)).slice(0, 30);
  if (!sizes.length) throw fail(400, 'Укажите размеры, например: 2x3, 3x4');
  const country = ['Турция', 'Иран', 'Китай'].includes(b.country) ? b.country : 'Турция';
  const before = all[id] || null;
  all[id] = { id, sku: text(b.sku, 60) || id, name, collection, country, category: { 'Турция': 'turkey', 'Иран': 'iran', 'Китай': 'china' }[country],
    material: text(b.material, 120) || 'Уточняется', properties: {}, supplier: 'owner', photos: [], missingPhotos: [], own: true,
    sizes: sizes.map(s => ({ label: s + ' м · ' + shape, retailPrice: null, stockStatus: STATUS[b.status] || STATUS.order })) };
  await save(c, user, 'manual', all, 'own-product', id, before);
  return all[id];
}
async function deleteManual(c, user, b) {
  const all = (await setting(c, 'manual')) || {}, id = text(b.id, 120);
  if (!all[id]) throw fail(404, 'Товар не найден');
  const before = all[id]; delete all[id];
  await save(c, user, 'manual', all, 'own-product-delete', id, before);
  await c.query('DELETE FROM mirazh_photos WHERE product_id=$1', [id]);
}
// Photo uploaded from the cabinet: JPEG/PNG/WebP, already resized in the browser, up to ~2.5 MB.
async function addPhoto(c, user, b) {
  const productId = text(b.productId, 120), manual = (await setting(c, 'manual')) || {};
  if (!knownProduct(productId, manual)) throw fail(404, 'Товар не найден');
  const m = String(b.data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw fail(400, 'Загрузите фото в формате JPG, PNG или WebP');
  if (m[2].length > 3500000) throw fail(413, 'Фото слишком большое: до 2,5 МБ');
  const count = (await c.query('SELECT count(*)::int AS n FROM mirazh_photos WHERE product_id=$1', [productId])).rows[0].n;
  if (count >= 12) throw fail(409, 'У товара уже 12 своих фото');
  const label = text(b.label, 80) || 'Фото';
  if (/интерьер|ai-визуализац/i.test(label) && label !== 'Интерьер: проверено') {
    throw fail(400, 'Для публикации интерьерного фото сначала сверьте его с оригиналом и укажите подпись «Интерьер: проверено»');
  }
  let interiorSize = null;
  if (label === 'Интерьер: проверено') {
    const size = text(b.interiorSize, 120);
    const product = byId.get(productId) || manual[productId];
    if (!/^\d+(?:[,.]\d+)?x\d+(?:[,.]\d+)?\s+м · /.test(size) || !product.sizes.some(variant => variant.label === size)) {
      throw fail(400, 'Укажите точный размер и форму ковра на интерьерной фотографии');
    }
    interiorSize = size;
    const existing = await c.query('SELECT id FROM mirazh_photos WHERE product_id=$1 AND label=$2 LIMIT 1', [productId, label]);
    if (existing.rows.length) throw fail(409, 'У этого ковра уже есть проверенное фото в интерьере');
  }
  const id = randomUUID();
  try {
    await c.query('INSERT INTO mirazh_photos(id,product_id,label,mime,data,position,created_by,interior_size) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [id, productId, label, m[1], m[2], count, user.id, interiorSize]);
  } catch (error) {
    if (error.code === '23505' && error.constraint === 'mirazh_one_verified_interior') {
      throw fail(409, 'У этого ковра уже есть проверенное фото в интерьере');
    }
    throw error;
  }
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id) VALUES($1,$2,$3,$4)', [randomUUID(), user.id, 'photo-add', productId]);
  return { id };
}
async function deletePhoto(c, user, b) {
  const r = await c.query('DELETE FROM mirazh_photos WHERE id=$1 RETURNING product_id', [text(b.id, 64)]);
  if (!r.rows.length) throw fail(404, 'Фото не найдено');
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id) VALUES($1,$2,$3,$4)', [randomUUID(), user.id, 'photo-delete', r.rows[0].product_id]);
}
async function photo(p, id) {
  return (await p.query('SELECT mime,data FROM mirazh_photos WHERE id=$1', [text(id, 64)])).rows[0] || null;
}
module.exports = { publicData, setVideo, setStock, saveManual, deleteManual, addPhoto, deletePhoto, photo, STATUS };
