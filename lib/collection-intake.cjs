'use strict';
// New collections in Telegram: Kemal sees the supplier's original photos, picks individual models,
// names the retail price per m², answers the remaining questions about the carpet, reads a short
// summary and only then confirms the publication. Nothing here changes retail prices on its own:
// every price is typed by Kemal, every publication waits for his explicit «да».
//
// Ground rules (client requirements):
// • the collection comes from the supplier's own property (KOLLEKTSIYA), never from the first word of a name;
// • purchase (wholesale) prices are never shown and never used as retail prices;
// • no publication straight after the price: first the characteristics, then the summary, then consent;
// • messages are short and free of CRM numbers and technical identifiers.
const { randomUUID } = require('node:crypto');
const catalogData = require('../data/catalog.json');
const importReport = require('../data/import-report.json');
const defaults = require('../data/pricing.json');
const P = require('../assets/pricing.js');
const specsStore = require('./collection-specs.cjs');

const PAGE = 8;                       // photos per Telegram album (max 10 in one sendMediaGroup)
const SESSION_TTL = 24 * 3600 * 1000; // an unfinished intake is forgotten after a day
const CONSENT_TTL = 12 * 3600 * 1000; // «да» counts only while the summary is fresh
const CONFIRM_TTL = 15 * 60 * 1000;   // price / visibility confirmations live 15 minutes
const REQUIRED = ['material', 'density', 'pile', 'sizes'];
const OPTIONAL = ['purpose', 'production', 'pileType', 'base', 'fringe'];
const LABEL = { material: 'состав', density: 'плотность', pile: 'высота ворса', sizes: 'размеры', purpose: 'назначение', production: 'производство', pileType: 'тип ворса', base: 'основа', fringe: 'бахрома' };
const CONFIRM_WORDS = /^(?:да|верно|все верно|всё верно|подтверждаю|подтвердить|точно|ага|ок|окей|правильно)[.!]?$/i;
const YES = /^(?:да|публикуй|публиковать|опубликуй|подтверждаю|подтвердить|выпускай)[.!]?$/i;
const NO = /^(?:нет|не надо|не публикуй|отмена|отменить|стоп)[.!]?$/i;
const clean = v => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const plain = v => clean(v).slice(0, 80);
const rub = n => Number(n || 0).toLocaleString('ru-RU') + ' ₽';
const modelsWord = n => { const a = Math.abs(Number(n) || 0) % 100, b = a % 10; if (a > 10 && a < 20) return 'моделей'; if (b === 1) return 'модель'; if (b >= 2 && b <= 4) return 'модели'; return 'моделей'; };
const sessionKey = chatId => 'intake:' + chatId;

// ---- Reliable supplier data ----
// The collection is the supplier's property only. A product name never decides the collection:
// «VIERE ROMA» may well be a MILANO model, and products without the property stay unassigned.
function supplierCollection(product) {
  const props = (product && product.properties) || {};
  const fromProperty = typeof props.KOLLEKTSIYA === 'string' ? props.KOLLEKTSIYA : '';
  if (fromProperty.trim()) return fromProperty.trim();
  const own = String((product && product.collection) || '').trim();
  return own; // catalog.json keeps the same supplier property; an empty value stays empty
}
function supplierFacts(products) {
  const facts = {}, materials = [], sizes = [];
  for (const p of products) {
    const props = p.properties || {};
    const material = clean(props.MATERIAL || p.material || p.properties?.MATERIAL || '');
    if (material && !/^уточняется$/i.test(material) && !materials.includes(material)) materials.push(material);
    for (const code of ['PLOTNOST', 'VYSOTA_VORSA', 'BAZA', 'PROIZVODSTVO']) {
      const value = clean(props[code]);
      const field = { PLOTNOST: 'density', VYSOTA_VORSA: 'pile', BAZA: 'base', PROIZVODSTVO: 'production' }[code];
      if (value && !/^уточняется$/i.test(value) && !facts[field]) facts[field] = plain(value);
    }
    for (const s of p.sizes || []) {
      const label = (typeof s === 'string' ? s : String(s.label || '')).split(' · ')[0].replace(/\s*[мm]$/i, '').trim();
      if (label && label !== 'Размер уточняется' && !sizes.includes(label)) sizes.push(label);
    }
  }
  if (materials.length) facts.material = plain(materials.join(', '));
  if (sizes.length) facts.sizes = sizes.slice(0, 10).join(' · ');
  return facts;
}
function photoOf(product) { return ((product && product.photos) || []).map(x => x && x.src).find(src => /^https:\/\/[^\s]+$/.test(src || '')) || ''; }

// ---- Shop data ----
async function setting(p, key) { return (await p.query('SELECT value FROM mirazh_settings WHERE key=$1', [key])).rows[0]?.value || null; }
async function pricingRows(p) {
  const out = JSON.parse(JSON.stringify(defaults.collections || {}));
  const saved = await setting(p, 'pricing').catch(() => null);
  for (const [name, v] of Object.entries(saved || {})) {
    const key = Object.keys(out).find(n => P.key(n) === P.key(name)) || name;
    out[key] = { ...(out[key] || { country: v.country || '' }), ...v };
  }
  return out;
}
async function findProduct(p, products, collection) {
  const key = P.key(collection);
  return products.filter(x => P.key(supplierCollection(x)) === key).map(x => ({
    id: x.id, name: plain(x.name), collection: supplierCollection(x), country: clean(x.country), photo: photoOf(x),
    properties: x.properties || {},
    sizes: (x.sizes || []).map(s => String(s.label || '').split(' · ')[0].trim()).filter(s => s && s !== 'Размер уточняется')
  }));
}
function reportedNew(report) {
  const list = report && Array.isArray(report.newCollections) ? report.newCollections : null;
  if (!list) return null; // an old report: no reliable "new" mark, do not invent one
  return list.map(x => (typeof x === 'string' ? { name: x } : x || {})).map(x => ({ name: clean(x.name), models: Number(x.models) || 0, photos: Number(x.photos) || 0 })).filter(x => x.name);
}
// Collections the supplier has but the price list does not: they are invisible on the site until Kemal prices them.
async function newCollections(p, { products = catalogData, report = importReport } = {}) {
  const rows = await pricingRows(p), priced = new Set(Object.keys(rows).map(P.key));
  const marked = reportedNew(report), mark = new Map((marked || []).map(x => [P.key(x.name), x]));
  const groups = new Map();
  for (const product of products) {
    const name = supplierCollection(product);
    if (!name || priced.has(P.key(name))) continue;
    const key = P.key(name), g = groups.get(key) || { name, key, country: clean(product.country), models: [], photos: 0, isNew: false };
    g.models.push(product); if (photoOf(product)) g.photos++;
    groups.set(key, g);
  }
  for (const g of groups.values()) if (mark.has(g.key)) { g.isNew = true; g.reportedModels = mark.get(g.key).models; }
  // Genuinely new arrivals first (from the supplier's last import), then the rest without a price.
  return [...groups.values()].sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.models.length - a.models.length || a.name.localeCompare(b.name));
}
// One short notification per genuinely new collection per import: no prices, no identifiers.
async function scanAndNotify(p, notify, { report = importReport, products = catalogData } = {}) {
  if (typeof notify !== 'function') return [];
  const marked = reportedNew(report);
  if (!marked || !marked.length) return [];
  const groups = await newCollections(p, { products, report });
  const known = new Set(groups.map(g => g.key));
  const day = clean(report.importDate || '') || 'latest';
  const out = [];
  // A collection already decided via the owner's buttons (lib/new-collections.cjs) is never re-announced.
  let decided = {};
  try { decided = (await setting(p, 'collections-decisions')) || {}; } catch {}
  for (const item of marked.slice(0, 3)) {
    const key = P.key(item.name), g = groups.find(x => x.key === key);
    if (!g || !known.has(key)) continue; // already priced: nothing to announce
    if (decided[g.name] || decided[Object.keys(decided).find(n => P.key(n) === key) || '']) continue; // §13: decided — silent
    await notify({ key: 'intake-new:' + key + ':' + day, category: 'report', severity: 'info', title: `Новая коллекция ${g.name}`,
      body: `${g.models.length} ${modelsWord(g.models.length)}${g.country ? ' · ' + g.country : ''}. Напишите «покажи ${g.name}» — пришлю фото.` });
    out.push({ collection: g.name, models: g.models.length });
  }
  return out;
}

// ---- Session ----
async function loadSession(p, chatId) {
  const v = await setting(p, sessionKey(chatId)).catch(() => null);
  if (!v || !v.step) return null;
  if (Date.now() - Number(v.at || 0) > SESSION_TTL) { await clearSession(p, chatId); return null; }
  return v;
}
async function saveSession(p, chatId, session) {
  session.at = Date.now();
  await p.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES($1,$2,'telegram') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()", [sessionKey(chatId), JSON.stringify(session)]);
  return session;
}
async function clearSession(p, chatId) { await p.query('DELETE FROM mirazh_settings WHERE key=$1', [sessionKey(chatId)]); }
async function withTx(p, fn) {
  if (!p || typeof p.connect !== 'function') return fn(p);
  const c = await p.connect();
  try { await c.query('BEGIN'); const out = await fn(c); await c.query('COMMIT'); return out; }
  catch (e) { try { await c.query('ROLLBACK'); } catch {} throw e; }
  finally { if (c.release) c.release(); }
}

// ---- Replies ----
const say = text => ({ text });
const album = (items, text) => ({ album: items, text });

// ---- Parsers (pure, unit-tested) ----
function parsePrice(input) {
  const text = clean(input).replace(/\u00a0/g, ' ');
  const match = text.match(/(\d[\d\s]{2,9})(?:[.,](\d{1,2}))?/);
  if (!match) return null;
  const value = Math.round(Number(match[1].replace(/\s/g, '') + (match[2] ? '.' + match[2] : '')));
  if (!Number.isFinite(value) || value < 100 || value > 1000000) return null;
  return value;
}
function parseSelection(input, total) {
  const text = clean(input).toLowerCase();
  if (/^(?:все|всё|все модели|все ковры)(?![а-яё])/.test(text)) return Array.from({ length: total }, (_, i) => i + 1);
  const picked = new Set();
  for (const part of text.replace(/[№#]/g, ' ').match(/\d+(?:\s*[-–—]\s*\d+)?/g) || []) {
    const range = part.split(/\s*[-–—]\s*/).map(Number);
    if (range.length === 2 && range[0] <= range[1]) { for (let n = range[0]; n <= Math.min(range[1], total); n++) if (n >= 1) picked.add(n); }
    else if (range[0] >= 1 && range[0] <= total) picked.add(range[0]);
  }
  return [...picked].sort((a, b) => a - b);
}
const FIELD_PATTERNS = [
  ['material', /^(?:состав|материал)\s*[:—-]?\s*(.+)$/],
  ['density', /^(?:плотность|плотн[а-яё]*)\s*[:—-]?\s*(.+)$/],
  ['pile', /^(?:высота\s+ворса|ворс|высота)\s*[:—-]?\s*(.+)$/],
  ['sizes', /^(?:размеры|размер)\s*[:—-]?\s*(.+)$/],
  ['purpose', /^(?:назначение|комнат[а-яё]*)\s*[:—-]?\s*(.+)$/],
  ['production', /^(?:производство|изготовление)\s*[:—-]?\s*(.+)$/],
  ['pileType', /^(?:тип\s+ворса|вид\s+ворса)\s*[:—-]?\s*(.+)$/],
  ['base', /^основа\s*[:—-]?\s*(.+)$/],
  ['fringe', /^бахрома\s*[:—-]?\s*(.+)$/]
];
const SKIP_ALIASES = { 'состав': 'material', 'материал': 'material', 'плотность': 'density', 'ворс': 'pile', 'высота ворса': 'pile', 'высота': 'pile',
  'размеры': 'sizes', 'размер': 'sizes', 'назначение': 'purpose', 'комнаты': 'purpose', 'производство': 'production', 'тип ворса': 'pileType', 'основа': 'base', 'бахрома': 'fringe' };
// «плотность 1 000 000, состав полипропилен, ворс 12 мм, размеры 2x3 и 3x4»
function parseSpecs(input) {
  const out = {}, invalid = [];
  // «2х3, 3х4» is one answer about sizes, not two chunks; a decimal comma («2,5х3,5») is not a separator
  const decimal = clean(input).replace(/(\d),(\d)/g, '$1.$2');
  const prepared = decimal.replace(/(\d+(?:\.\d+)?\s*[xх×*]\s*\d+(?:\.\d+)?)\s*,\s*(?=\d+(?:\.\d+)?\s*[xх×*]\s*\d+)/g, '$1 и ');
  const chunks = prepared.replace(/[\n;]+/g, ',').split(',').map(x => x.trim()).filter(Boolean);
  for (const chunk of chunks) {
    const lower = chunk.toLowerCase().replace(/ё/g, 'е');
    const field = FIELD_PATTERNS.find(([, re]) => re.test(lower));
    if (!field) continue;
    const tail = lower.match(field[1])[1];
    const value = plain(chunk.slice(chunk.length - tail.length).replace(/^[\s:—-]+/, ''));
    const valid = validateField(field[0], value);
    if (valid) out[field[0]] = valid; else invalid.push(field[0]);
  }
  return { values: out, invalid };
}
function validateField(field, value) {
  const v = plain(value).replace(/(\d)\.(\d)/g, '$1,$2');
  if (!v) return null;
  if (field === 'density') { if (!/\d{4,}/.test(v.replace(/\s/g, ''))) return null; return /узл|точк/i.test(v) ? v : v + ' узл/м²'; }
  if (field === 'pile') { const m = v.match(/(\d+(?:[.,]\d+)?)/); if (!m) return null; return /мм/.test(v) ? v : m[1].replace('.', ',') + ' мм'; }
  if (field === 'sizes') {
    const sizes = (v.match(/\d+(?:[.,]\d+)?\s*[xх×*]\s*\d+(?:[.,]\d+)?/g) || []).map(x => x.replace(/\s/g, '').replace(/[х×*]/g, 'x'));
    if (!sizes.length) return null;
    return [...new Set(sizes)].slice(0, 12).join(' · ');
  }
  if (field === 'material') return v.length >= 2 ? v : null;
  return v.length >= 2 ? v : null;
}
function parseSkip(input) {
  const text = clean(input).toLowerCase().replace(/ё/g, 'е');
  const m = text.match(/^пропустить\s+(.+)$/);
  if (!m) return null;
  return SKIP_ALIASES[m[1].trim()] || null;
}
function knownLabel(value) { return plain(value).replace(/^уточняется$/i, ''); }

// ---- Messages (short: no CRM numbers, no technical ids) ----
// New arrivals from the latest supplier import come first; the rest are simply waiting for a price.
function displayGroups(groups) {
  const fresh = groups.filter(g => g.isNew);
  return fresh.length ? fresh : groups;
}
function listText(groups) {
  const shown = displayGroups(groups);
  if (!shown.length) return 'Новых коллекций нет — у всех есть цена.';
  const head = shown.some(g => g.isNew) ? 'Новые коллекции:' : 'Без цены (на сайт не попали):';
  const lines = shown.slice(0, 6).map((g, i) => `${i + 1}. ${g.name}${g.country ? ', ' + g.country : ''} · ${g.models.length} ${modelsWord(g.models.length)}`);
  return `${head}\n${lines.join('\n')}${shown.length > 6 ? `\n…и ещё ${shown.length - 6}` : ''}\nНапишите «покажи 1» — пришлю фото.`;
}
function photosText(session) {
  const total = session.models.length, pages = Math.max(1, Math.ceil(total / PAGE)), page = Math.min(session.page || 0, pages - 1);
  const tail = total > PAGE ? ` Фото ${page + 1} из ${pages}: «ещё».` : '';
  const noPhoto = session.models.filter(m => !m.photo).length;
  return `${session.collection}: ${total} ${modelsWord(total)}. Отметьте, что берём, — «2, 5» или «все».${tail}${noPhoto ? ` Без фото: ${noPhoto}.` : ''}`;
}
// Suppliers serve photos only to a logged-in wholesale account: Telegram gets them through the shop's proxy.
const SUPPLIER_HOSTS = /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//i;
function photoUrl(src, siteUrl) {
  const site = String(siteUrl || process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
  return SUPPLIER_HOSTS.test(src || '') ? site + '/api/product?img=' + encodeURIComponent(src) : src;
}
function modelsAlbum(session, siteUrl) {
  const start = Math.min(session.page || 0, Math.max(0, Math.ceil(session.models.length / PAGE) - 1)) * PAGE;
  return session.models.slice(start, start + PAGE).map((m, i) => ({ url: photoUrl(m.photo, siteUrl), caption: `${start + i + 1}. ${m.name}` })).filter(x => x.url);
}
function effectiveSpecs(session) {
  const out = {};
  for (const [k, v] of Object.entries(session.known || {})) if (knownLabel(v)) out[k] = v;
  for (const [k, v] of Object.entries(session.specs || {})) if (knownLabel(v)) out[k] = v;
  return out;
}
function missingFields(session) {
  const have = effectiveSpecs(session);
  const answered = field => !!(session.specs && Object.prototype.hasOwnProperty.call(session.specs, field));
  return REQUIRED.filter(f => !(have[f] || answered(f)));
}
function specsPrompt(session) {
  const known = Object.entries(session.known || {}).filter(([, v]) => knownLabel(v));
  const missing = missingFields(session);
  const lines = [`${rub(session.pricePerM2)} за м².`];
  if (known.length) lines.push('У поставщика: ' + known.map(([k, v]) => `${LABEL[k] || k} — ${v}`).join(', ') + '.');
  if (missing.length) {
    const need = missing.map(f => LABEL[f] || f).join(', ');
    lines.push((known.length ? 'Верно? Тогда уточните: ' : 'Уточните: ') + need + '.');
    lines.push(missing.length > 1 ? 'Можно одним сообщением: «плотность 1 000 000, ворс 12 мм».' : `Напишите ${LABEL[missing[0]] || missing[0]}.`);
  } else lines.push('Всё верно? «верно» — покажу итог.');
  return lines.join('\n');
}
function summaryText(session) {
  const specs = effectiveSpecs(session), selected = session.selected.length, total = session.models.length;
  const lines = ['Итог:', `${session.collection}${session.country ? ', ' + session.country : ''}`];
  lines.push(`${total} ${modelsWord(total)}, берём ${selected}`);
  lines.push(`${rub(session.pricePerM2)} за м²${examplePrice(session)}`);
  const facts = [specs.material, specs.pile && 'ворс ' + specs.pile, specs.density && 'плотность ' + specs.density].filter(Boolean);
  if (facts.length) lines.push(facts.join(', '));
  if (specs.sizes) lines.push('Размеры: ' + specs.sizes);
  const extra = OPTIONAL.filter(f => specs[f]).map(f => `${LABEL[f]} — ${specs[f]}`);
  if (extra.length) lines.push(plain(extra.slice(0, 3).join(', ')));
  lines.push('Публикую? «да» или «нет».');
  return lines.join('\n');
}
function examplePrice(session) {
  const chosen = session.models.filter(m => session.selected.includes(m.id));
  let best = null;
  for (const m of chosen) for (const label of m.sizes) {
    const price = P.sizePrice(label, session.pricePerM2);
    if (price && (!best || price < best.price)) best = { label, price };
  }
  return best ? `, ${best.label} — ${rub(best.price)}` : '';
}

// ---- Publishing ----
async function writePricing(c, name, patch, user, action) {
  const row = (await c.query("SELECT value FROM mirazh_settings WHERE key='pricing' FOR UPDATE")).rows[0];
  const all = { ...(row?.value || {}) };
  const existing = Object.keys(all).find(k => P.key(k) === P.key(name));
  const key = existing || clean(name).toUpperCase();
  const before = all[key] || null;
  all[key] = { ...(before || {}), ...patch };
  await c.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('pricing',$1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()", [JSON.stringify(all), user.id]);
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)', [randomUUID(), user.id, action, key, JSON.stringify(before), JSON.stringify(all[key])]);
  return { key, before, after: all[key] };
}
// Selected models stay visible, the rest of the collection is hidden — «отдельные модели», not only the whole collection.
async function hideUnselected(c, session, user) {
  const row = (await c.query("SELECT value FROM mirazh_settings WHERE key='stock' FOR UPDATE")).rows[0];
  const all = { ...(row?.value || {}) }, before = JSON.stringify(all);
  let changed = 0;
  for (const m of session.models) {
    const chosen = session.selected.includes(m.id);
    const entry = all[m.id] || {};
    if (chosen) {
      if (entry.status === 'hidden' && entry.by === 'intake') { const next = { ...entry }; delete next.status; delete next.by; if (Object.keys(next).length) all[m.id] = next; else delete all[m.id]; changed++; }
    } else if (entry.status !== 'hidden') { all[m.id] = { ...entry, status: 'hidden', by: 'intake' }; changed++; }
  }
  if (!changed) return 0;
  await c.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('stock',$1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()", [JSON.stringify(all), user.id]);
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)', [randomUUID(), user.id, 'stock', session.collection, before, JSON.stringify(all)]);
  return changed;
}
// Publication: only after the summary and an explicit «да»; never right after the price.
async function publish(p, session, user) {
  if (session.step !== 'review' || !session.summaryAt || Date.now() - Number(session.summaryAt) > CONSENT_TTL) {
    return { error: 'Сначала итог: напишите «итог» — покажу сводку. Без него не публикую.' };
  }
  if (!(Number(session.pricePerM2) >= 100)) return { error: 'Не хватает цены за м². Напишите цену числом.' };
  const missing = missingFields(session);
  if (missing.length) return { error: 'Не хватает: ' + missing.map(f => LABEL[f] || f).join(', ') + '.' };
  const rows = await pricingRows(p);
  const existing = Object.keys(rows).find(k => P.key(k) === P.key(session.collection));
  if (existing && !(Number(rows[existing].pricePerM2) === Number(session.pricePerM2))) {
    return { error: `${existing} уже есть на сайте с ценой ${rub(rows[existing].pricePerM2)}. Цену меняйте командой «цена ${existing} ${session.pricePerM2}».` };
  }
  const specs = effectiveSpecs(session), result = await withTx(p, async c => {
    const priced = existing ? { key: existing } : await writePricing(c, session.collection, { pricePerM2: Number(session.pricePerM2), hidden: false, ...(session.country ? { country: session.country } : {}) }, user, 'collection-publish');
    await specsStore.save(c, session.collection, specs, user);
    const hidden = await hideUnselected(c, session, user);
    await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,after_content) VALUES($1,$2,$3,$4,$5)', [randomUUID(), user.id, 'collection-publish-summary', priced.key,
      JSON.stringify({ models: session.models.length, selected: session.selected.length, hidden, pricePerM2: Number(session.pricePerM2), specs })]);
    return { hidden };
  });
  return { ok: true, hidden: result.hidden, specs };
}

// ---- Steps ----
function replies(...list) { return { replies: list.filter(Boolean) }; }
async function startShow(p, chatId, name, ctx) {
  const products = ctx.products || catalogData;
  const models = await findProduct(p, products, name);
  if (!models.length) return replies(say(`Не нашёл коллекцию «${name}». Список новых: «новые коллекции».`));
  const rows = await pricingRows(p);
  const existing = Object.keys(rows).find(k => P.key(k) === P.key(name));
  if (existing) {
    const session = { step: 'view', collection: existing, country: clean(models[0].country), models, selected: models.map(m => m.id), page: 0 };
    return replies(album(modelsAlbum(session, ctx.siteUrl), `${existing}: ${models.length} ${modelsWord(models.length)}. Цена ${rub(rows[existing].pricePerM2)} за м². Изменить: «цена ${existing} ${rows[existing].pricePerM2}».`));
  }
  const session = await saveSession(p, chatId, { step: 'models', collection: models[0].collection || clean(name).toUpperCase(), country: clean(models[0].country), models, selected: [], page: 0, known: supplierFacts(models) });
  const items = modelsAlbum(session, ctx.siteUrl);
  return replies(items.length ? album(items, photosText(session)) : say(photosText(session)));
}
async function showPage(p, chatId, session, page, siteUrl) {
  session.page = page;
  await saveSession(p, chatId, session);
  const items = modelsAlbum(session, siteUrl);
  return replies(items.length ? album(items, photosText(session)) : say(photosText(session)));
}
async function stepPrice(p, chatId, session, text) {
  const price = parsePrice(text);
  if (!price) return replies(say('Не понял цену. Напишите число: например, 4500. Это розничная цена за м².'));
  session.pricePerM2 = price; session.step = 'specs';
  await saveSession(p, chatId, session);
  return replies(say(specsPrompt(session)));
}
async function stepSpecs(p, chatId, session, text) {
  const confirmed = CONFIRM_WORDS.test(clean(text));
  if (confirmed) session.confirmedKnown = true;
  else {
    const skipped = parseSkip(text);
    if (skipped) session.specs = { ...(session.specs || {}), [skipped]: 'Уточняется' };
    else {
      const { values, invalid } = parseSpecs(text);
      if (!Object.keys(values).length) return replies(say('Не разобрал. Пример: «состав полипропилен, плотность 1 000 000, ворс 12 мм».'));
      session.specs = { ...(session.specs || {}), ...values };
      if (invalid.length) return replies(say(`Не понял: ${invalid.map(f => LABEL[f] || f).join(', ')}. Напишите иначе.`));
    }
  }
  const missing = missingFields(session);
  if (missing.length) {
    await saveSession(p, chatId, session);
    const need = missing.map(f => LABEL[f] || f).join(', ');
    return replies(say(`${confirmed ? 'Хорошо' : 'Записал'}. Осталось: ${need}. Если данных нет — «пропустить ${LABEL[missing[0]] || missing[0]}».`));
  }
  session.step = 'review'; session.summaryAt = Date.now();
  await saveSession(p, chatId, session);
  return replies(say(summaryText(session)));
}
async function complete(p, chatId, session, user) {
  const out = await publish(p, session, user);
  if (out.error) { await saveSession(p, chatId, session); return replies(say(out.error)); }
  session.step = 'published';
  await clearSession(p, chatId);
  return replies(say(`Опубликовано: ${session.collection} на сайте — ${session.selected.length} из ${session.models.length} моделей, ${rub(session.pricePerM2)} за м².`));
}
async function confirmPending(p, chatId, session, user) {
  const pending = session.pending || {};
  const out = await withTx(p, async c => {
    if (pending.kind === 'price') return writePricing(c, pending.collection, { pricePerM2: Number(pending.value) }, user, 'pricing');
    if (pending.kind === 'hide' || pending.kind === 'show') return writePricing(c, pending.collection, { hidden: pending.kind === 'hide' }, user, 'pricing');
    return null;
  });
  await clearSession(p, chatId);
  if (!out) return replies(say('Нечего подтверждать.'));
  if (pending.kind === 'price') return replies(say(`${out.key}: ${rub(pending.value)} за м². На сайте обновилось.`));
  return replies(say(`${out.key} ${pending.kind === 'hide' ? 'скрыта' : 'снова на сайте'}.`));
}

// ---- Commands ----
function resolveShowArg(arg, groups) {
  const text = clean(arg);
  const num = /^\d{1,2}$/.test(text) ? Number(text) : 0;
  if (num && groups[num - 1]) return groups[num - 1].name;
  return text;
}
async function handle(text, ctx = {}) {
  const p = ctx.pool, chatId = String(ctx.chatId || '');
  const raw = clean(text);
  if (!p || !raw || !chatId || raw.length > 2000) return null;
  const lower = raw.toLowerCase().replace(/ё/g, 'е');
  const user = ctx.user || { id: 'telegram:' + chatId, username: 'Владелец (Telegram)' };
  const products = ctx.products || catalogData, report = ctx.report || importReport;
  let session = await loadSession(p, chatId);
  // A price/visibility confirmation is short-lived and only «да» applies it.
  if (session && session.step === 'confirm') {
    if (Date.now() - Number(session.pendingAt || 0) > CONFIRM_TTL) { await clearSession(p, chatId); session = null; }
    else if (YES.test(lower)) return confirmPending(p, chatId, session, user);
    else if (NO.test(lower)) { await clearSession(p, chatId); return replies(say('Отменил, ничего не менял.')); }
  }
  if (/^(?:новые коллекции|новинки|что нового|какие новые коллекции)(?![а-яё])/.test(lower)) return replies(say(listText(await newCollections(p, { products, report }))));
  if (/^(?:ассортимент|весь ассортимент|ассортимент сайта)(?![а-яё])/.test(lower)) {
    const rows = await pricingRows(p), groups = await newCollections(p, { products, report });
    const shown = Object.values(rows).filter(r => r && !r.hidden && Number(r.pricePerM2) > 0).length;
    const hidden = Object.values(rows).filter(r => r && r.hidden).length;
    return replies(say(`Ассортимент: ${Object.keys(rows).length} коллекций с ценой (${shown} на сайте, ${hidden} скрыто), ${groups.length} без цены.\nЦена: «цена VIERE 4800». Скрыть: «скрой VIERE». Вернуть: «верни VIERE».`));
  }
  const hide = lower.match(/^(?:скрой|спрячь)\s+(.+)$/);
  const restore = lower.match(/^(?:верни|открой|покажи на сайте)\s+(.+)$/);
  if (hide || restore) {
    const rows = await pricingRows(p), wanted = clean((hide || restore)[1]);
    const name = Object.keys(rows).find(k => P.key(k) === P.key(wanted));
    if (!name) return replies(say(`Коллекции «${wanted}» нет в прайсе. Новые: «новые коллекции».`));
    await saveSession(p, chatId, { step: 'confirm', collection: name, pending: { kind: hide ? 'hide' : 'show', collection: name }, pendingAt: Date.now() });
    return replies(say(`${name} ${hide ? 'скрыть с сайта' : 'вернуть на сайт'}? «да».`));
  }
  const show = lower.match(/^(?:покажи|фото|фотографии|покажи фото)\s*(.*)$/);
  if (show) {
    const groups = displayGroups(await newCollections(p, { products, report }));
    const asked = (show[1] || '').trim();
    if (!asked && !groups.length && !session) return replies(say('Новых коллекций нет.'));
    const arg = resolveShowArg(asked || (session && session.collection) || groups[0]?.name || '', groups);
    if (!arg) return replies(say('Новых коллекций нет.'));
    return startShow(p, chatId, arg, ctx);
  }
  const priceCmd = lower.match(/^(?:цена|стоимость|поставь цену)\s+(.+?)\s+(\d[\d\s]{2,9})$/);
  if (priceCmd) {
    const rows = await pricingRows(p);
    const name = Object.keys(rows).find(k => P.key(k) === P.key(priceCmd[1])) || clean(priceCmd[1]).toUpperCase();
    const value = parsePrice(priceCmd[2]);
    if (!value) return replies(say('Цена — число от 100 до 1 000 000 ₽ за м².'));
    const current = rows[name] && rows[name].pricePerM2;
    if (!rows[name]) {
      // A new collection: set the target price and go through the characteristics and the summary.
      const fresh = await loadSession(p, chatId);
      if (!fresh || P.key(fresh.collection) !== P.key(name) || !(fresh.selected || []).length) return startShow(p, chatId, name, ctx);
      fresh.pricePerM2 = value; fresh.step = 'specs';
      await saveSession(p, chatId, fresh);
      return replies(say(specsPrompt(fresh)));
    }
    const next = await saveSession(p, chatId, { step: 'confirm', collection: name, pending: { kind: 'price', collection: name, value }, pendingAt: Date.now() });
    return replies(say(`${name}: ${current ? rub(current) : '—'} → ${rub(value)} за м². Подтвердить? «да».`));
  }
  if (/^(?:итог|сводка|покажи итог)$/.test(lower) && session) {
    if (session.step !== 'review') return replies(say('Итог появится после цены и характеристик.'));
    session.summaryAt = Date.now(); await saveSession(p, chatId, session);
    return replies(say(summaryText(session)));
  }
  if (!session) return null;
  if (NO.test(lower) && session.step !== 'published') { await clearSession(p, chatId); return replies(say('Отменил, ничего не публикую.')); }
  if (session.step === 'models') {
    if (/^(?:еще|ещё|дальше|следующие)$/.test(lower)) return showPage(p, chatId, session, (session.page || 0) + 1, ctx.siteUrl);
    const picked = parseSelection(raw, session.models.length);
    if (!picked.length) return replies(say('Напишите номера моделей: «2, 5» — или «все».'));
    session.selected = picked.map(n => session.models[n - 1].id);
    session.step = 'price';
    await saveSession(p, chatId, session);
    return replies(say(`Выбрано ${picked.length} из ${session.models.length}.\nКакая розничная цена за м² для ${session.collection}?`));
  }
  if (session.step === 'price') return stepPrice(p, chatId, session, raw);
  if (session.step === 'specs') return stepSpecs(p, chatId, session, raw);
  if (session.step === 'review') {
    if (YES.test(lower)) return complete(p, chatId, session, user);
    return replies(say('Публикую только после «да». Если что-то поправить — напишите, что именно.'));
  }
  return null;
}
module.exports = {
  handle, scanAndNotify, newCollections, publish, supplierCollection, supplierFacts,
  parsePrice, parseSelection, parseSpecs, validateField, pricingRows, listText, summaryText, specsPrompt,
  LABEL, REQUIRED, OPTIONAL, PAGE, displayGroups, photoUrl
};
