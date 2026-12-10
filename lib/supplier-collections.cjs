'use strict';
// Новые коллекции у поставщика: уведомление Кемалу в Telegram с кнопками, добавление в каталог
// после подтверждения и цена за м² ответом на сообщение.
//
// Правила:
//  • новая коллекция определяется один раз (primary key = кабинет + название), повторный обход её не дублирует;
//  • «Добавить» пишет модели в data/catalog.json и остатки в базу — без выдуманных цен и фотографий;
//  • цена за м² не придумывается: коллекция попадает на витрину только после того, как владелец её назовёт;
//  • «Не добавлять» — коллекция запоминается как отклонённая и больше не предлагается.

const fs = require('node:fs');
const path = require('node:path');
const { COUNTRY_CATEGORY } = require('./supplier-changes.cjs');
const { reloadJson } = require('./data-reload.cjs');

const DEFAULT_DIR = path.resolve(__dirname, '..');

function categoryOf(country) {
  return COUNTRY_CATEGORY[String(country || '').trim()] || 'other';
}

// Одна модель поставщика → запись каталога. Поля, которых поставщик не отдал, помечаем «Уточняется»:
// на витрине это честный текст, а не выдуманная характеристика.
function catalogEntryOf(sample, { host, collection, country }) {
  const label = String(collection || '').trim();
  const sizes = (sample.sizes || [])
    .filter(s => s && s.label)
    .slice(0, 40)
    .map(s => ({
      label: String(s.label),
      retailPrice: null,
      stockStatus: s.stockStatus || (Number(s.qty) > 0 ? 'В наличии у поставщика' : 'Наличие уточняется'),
      ...(Number.isFinite(Number(s.qty)) && s.qty !== null && s.qty !== '' ? { stockQty: Number(s.qty) } : {}),
      supplierVariantId: String(s.supplierVariantId || '')
    }));
  return {
    id: String(sample.id),
    sku: String(sample.sku || '').replace(/^_+|_+$/g, '') || String(sample.id).split('-').pop(),
    name: String(sample.name || label).trim(),
    collection: label,
    category: categoryOf(country),
    country: String(country || '').trim() || 'Уточняется',
    properties: { KOLLEKTSIYA: label, ...(country ? { STRANA: String(country) } : {}) },
    supplier: host,
    sourceUrl: String(sample.sourceUrl || ''),
    shape: 'См. выбранный размер',
    color: 'См. фото',
    material: 'Уточняется',
    density: 'Уточняется',
    pileHeight: 'Уточняется',
    weight: 'Уточняется',
    photos: [],
    interiorSrc: null,
    missingPhotos: ['Фото уточняются у поставщика'],
    sizes,
    reviews: []
  };
}

function mergeCatalog(catalog, entries) {
  const have = new Set((catalog || []).map(p => String(p.id)));
  const added = [];
  for (const e of entries || []) {
    if (!e || have.has(String(e.id))) continue;
    if (!(e.sizes || []).length) continue; // модель без размеров заказать нельзя — не добавляем
    have.add(String(e.id));
    added.push(e);
  }
  return { added, skipped: (entries || []).length - added.length };
}

function mergePricing(pricing, { collection, country, pricePerM2 }) {
  const next = JSON.parse(JSON.stringify(pricing || {}));
  next.collections = next.collections || {};
  next.collections[String(collection)] = {
    country: String(country || 'Турция'),
    pricePerM2: Math.round(Number(pricePerM2))
  };
  return next;
}

function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
  // Работающий сервис продолжает держать каталог в памяти — обновляем его на месте,
  // чтобы новые модели и цены появились без перезапуска.
  try { reloadJson(file); } catch { /* в тестах файла может не быть в require-кэше */ }
}

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

// Сообщение владельцу: что нашли, сколько моделей и кнопки решения.
function collectionCard(row) {
  const lines = [
    'Поставщик: ' + row.host,
    'Моделей: ' + Number(row.models || 0) + ', размеров: ' + Number(row.sizes || 0),
  ];
  if (row.country) lines.push('Страна: ' + row.country);
  const samples = (row.samples || []).slice(0, 3).map(s => '• ' + String(s.name || s.id)).filter(Boolean);
  if (samples.length) lines.push('Например:', ...samples);
  if (Number(row.models || 0) > samples.length) lines.push('…и ещё ' + (Number(row.models) - samples.length) + '.');
  lines.push('', 'Добавить эту коллекцию в каталог? Цену за м² спрошу сразу после подтверждения.');
  return lines.join('\n');
}

function collectionKeyboard(id) {
  return {
    inline_keyboard: [[
      { text: '✅ Добавить в каталог', callback_data: 'sc:add:' + id },
      { text: '🚫 Не добавлять', callback_data: 'sc:skip:' + id }
    ]]
  };
}

// Уведомление по свежим коллекциям. Ключ дедупликации = коллекция, поэтому повторный обход
// (или перезапуск сервиса) не пришлёт Кемалу то же сообщение второй раз.
async function notifyNew(p, { rows = [], notify, siteUrl = 'https://kilim.site' } = {}) {
  const sent = [];
  if (!p || !notify) return { sent };
  for (const row of rows) {
    try {
      await notify({
        key: 'collection:' + row.id,
        category: 'stock',
        severity: 'info',
        title: 'Новая коллекция у поставщика: ' + String(row.title).toUpperCase(),
        body: collectionCard(row) + '\n\n' + siteUrl.replace(/\/$/, ''),
        keyboard: collectionKeyboard(row.id)
      });
      await p.query('UPDATE mirazh_supplier_collections SET notified_at=now(), updated_at=now() WHERE id=$1', [row.id]).catch(() => {});
      sent.push(row.id);
    } catch { /* уведомление не должно ломать обход */ }
  }
  return { sent };
}

async function rowById(p, id) {
  const rows = (await p.query('SELECT * FROM mirazh_supplier_collections WHERE id=$1', [String(id)])).rows;
  return rows[0] || null;
}

// Решение владельца. add → модели в каталог + остатки в базу; skip → коллекция отклонена.
async function decide(p, { id, action, actor = 'owner-telegram', appDir = DEFAULT_DIR } = {}) {
  const row = await rowById(p, id);
  if (!row) return { ok: false, reason: 'not-found' };
  if (action === 'skip') {
    await p.query("UPDATE mirazh_supplier_collections SET state='ignored', decided_at=now(), decided_by=$2, updated_at=now() WHERE id=$1", [row.id, String(actor).slice(0, 60)]);
    return { ok: true, action: 'skip', title: row.title };
  }
  if (action !== 'add') return { ok: false, reason: 'unknown-action' };
  if (row.state === 'approved' || row.state === 'priced') {
    return { ok: true, already: true, action: 'add', title: row.title, added: 0, state: row.state, pricePerM2: row.price_per_m2 || null };
  }
  const samples = Array.isArray(row.samples) ? row.samples : [];
  const entries = samples.map(s => catalogEntryOf(s, { host: row.host, collection: row.title, country: row.country }));
  const file = path.join(appDir, 'data', 'catalog.json');
  const catalog = readJson(file);
  const { added, skipped } = mergeCatalog(catalog, entries);
  if (added.length) writeJson(file, [...catalog, ...added]);
  // Остатки новых моделей сразу попадают в базу: ассистент, CRM и склад видят их без ожидания витрины.
  let variants = 0;
  try {
    if (added.length && p) {
      const inv = require('./inventory.cjs');
      const events = require('./events.cjs');
      const snapshot = inv.snapshotOf(added, { source: 'catalog-add' });
      const res = await inv.applySnapshot(p, snapshot, { source: 'catalog-add', emit: (k, d) => events.emit(p, k, d) });
      variants = res.skipped ? 0 : res.applied || 0;
    }
  } catch { /* склад догонит на следующем обходе */ }
  await p.query("UPDATE mirazh_supplier_collections SET state='approved', decided_at=now(), decided_by=$2, models=$3, sizes=$4, updated_at=now() WHERE id=$1",
    [row.id, String(actor).slice(0, 60), added.length, added.reduce((n, e) => n + e.sizes.length, 0)]);
  return {
    ok: true, action: 'add', title: row.title, host: row.host,
    added: added.length, skipped, variants,
    sizes: added.reduce((n, e) => n + e.sizes.length, 0)
  };
}

const PRICE = /(\d{3,6})(?:\s*(?:₽|руб|р\.?|за\s*м2|за\s*м²|\/\s*м2|\/\s*м²))?/i;

// Цена за м² из ответа владельца: «2500», «2 500 ₽/м²», «цена 2500».
function parsePrice(text) {
  const m = PRICE.exec(String(text || '').replace(/\s(?=\d{3}\b)/g, ''));
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n >= 100 && n <= 200000 ? n : null;
}

// Коллекции, которые уже добавлены, но ждут цену: по ним владелец может ответить числом.
async function awaitingPrice(p, { days = 14 } = {}) {
  const rows = (await p.query(
    "SELECT * FROM mirazh_supplier_collections WHERE state='approved' AND price_per_m2 IS NULL AND decided_at > now() - ($1 || ' days')::interval ORDER BY decided_at DESC LIMIT 5",
    [String(Math.max(1, Number(days) || 14))]
  )).rows;
  return rows;
}

// Владелец назвал цену: пишем в прайс (data/pricing.json) — после этого коллекция видна на витрине.
async function setPrice(p, { id, pricePerM2, appDir = DEFAULT_DIR, actor = 'owner-telegram' } = {}) {
  const row = await rowById(p, id);
  if (!row) return { ok: false, reason: 'not-found' };
  const price = Math.round(Number(pricePerM2));
  if (!Number.isFinite(price) || price < 100 || price > 200000) return { ok: false, reason: 'bad-price' };
  const file = path.join(appDir, 'data', 'pricing.json');
  const pricing = readJson(file);
  writeJson(file, mergePricing(pricing, { collection: row.title, country: row.country, pricePerM2: price }));
  await p.query("UPDATE mirazh_supplier_collections SET state='priced', price_per_m2=$2, decided_by=$3, updated_at=now() WHERE id=$1",
    [row.id, price, String(actor).slice(0, 60)]);
  return { ok: true, title: row.title, price, country: row.country };
}

module.exports = {
  catalogEntryOf, mergeCatalog, mergePricing, collectionCard, collectionKeyboard,
  notifyNew, decide, setPrice, awaitingPrice, parsePrice, readJson, writeJson
};
