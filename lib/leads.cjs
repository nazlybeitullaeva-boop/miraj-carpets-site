'use strict';
// Requests from the storefront (basket sent to the manager, "ask a consultant", partnership form).
// Every request is stored for the owner's cabinet and announced in the notification centre / Telegram.
// Prices are recalculated on the server from the catalogue and the owner's price list: the browser cannot set them.
const { randomUUID, randomInt } = require('node:crypto');
const P = require('../assets/pricing.js');
const { notify, deliver } = require('./notify.cjs');
const catalog = require('../data/catalog.json');
const byId = new Map(catalog.map(p => [p.id, p]));

const KINDS = { order: 'Заказ из корзины', consult: 'Вопрос консультанту', coop: 'Сотрудничество' };
const STATUSES = { new: 'Новая', in_work: 'В работе', done: 'Завершена', canceled: 'Отменена' };
const fail = (status, message) => Object.assign(new Error(message), { status });
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function product(id, own) {
  id = text(id, 120);
  if (own && own[id]) return own[id];
  if (byId.has(id)) return byId.get(id);
  const base = id.replace(/-[a-z%0-9]+$/i, '');
  return byId.get(base) || null;
}
// One basket line: product id + size label from the catalogue, quantity 1–20; price from the owner's list.
function line(raw, pricing, own) {
  const p = product(raw && raw.id, own);
  if (!p) return null;
  const size = p.sizes.find(s => s.label === text(raw.size, 120)) || null;
  const row = P.table(pricing).get(P.key(p.collection));
  const qty = Math.min(20, Math.max(1, Math.floor(Number(raw.qty) || 1)));
  const price = size && row ? P.sizePrice(size.label, row.pricePerM2) : null;
  return { id: text(raw.id, 120), name: p.name, sku: p.sku, collection: p.collection, size: size ? size.label : null, qty, price, sum: price === null ? null : price * qty };
}
function validate(b, pricing, own) {
  const kind = b.kind in KINDS ? b.kind : null;
  if (!kind) throw fail(400, 'Неизвестный тип заявки');
  const name = text(b.name, 80), phone = text(b.phone, 30), email = text(b.email, 120);
  if (phone && !/^\+?[0-9 ()-]{6,30}$/.test(phone)) throw fail(400, 'Проверьте телефон');
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw fail(400, 'Проверьте email');
  const items = (Array.isArray(b.items) ? b.items.slice(0, 30) : []).map(x => line(x, pricing, own)).filter(Boolean);
  if ((kind === 'order' || kind === 'consult') && !items.length) throw fail(400, 'Не выбран ковёр');
  if (kind === 'order' && !name && !phone) throw fail(400, 'Укажите имя и телефон');
  if (kind === 'coop' && (!name || (!phone && !email))) throw fail(400, 'Укажите имя и контакт');
  const details = { items, region: text(b.region, 60), delivery: text(b.delivery, 40), address: text(b.address, 300), comment: text(b.comment, 1000), role: text(b.role, 80), page: text(b.page, 300) };
  const known = items.filter(i => i.sum !== null);
  const total = known.length ? known.reduce((s, i) => s + i.sum, 0) : null;
  return { kind, name, phone, email, details, total };
}
async function create(p, body, pricing) {
  const own = (await p.query("SELECT value FROM mirazh_settings WHERE key='manual'")).rows[0]?.value || {};
  const v = validate(body || {}, pricing, own);
  const id = randomUUID(), number = 'З-' + new Date().toISOString().slice(2, 10).replace(/-/g, '') + '-' + randomInt(1000, 9999);
  await p.query('INSERT INTO mirazh_leads(id,number,kind,name,phone,email,details,total) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [id, number, v.kind, v.name || null, v.phone || null, v.email || null, JSON.stringify(v.details), v.total]);
  const what = v.details.items.map(i => `• ${i.name}${i.size ? ', ' + i.size : ''} × ${i.qty}${i.price ? ' — ' + i.sum.toLocaleString('ru-RU') + ' ₽' : ''}`).join('\n');
  await notify(p, { key: 'lead:' + id, category: 'lead', severity: v.kind === 'consult' ? 'info' : 'warning',
    title: `${KINDS[v.kind]} ${number}`,
    body: [what, v.total ? 'Сумма по прайсу: ' + v.total.toLocaleString('ru-RU') + ' ₽' : '', v.kind === 'coop' ? 'Направление: ' + (v.details.role || '—') : '', 'Контакты и детали — в кабинете владельца.'].filter(Boolean).join('\n') });
  try { await deliver(p); } catch {}
  return { id, number, total: v.total };
}
async function list(p, { status = 'all', kind = 'all', limit = 200 } = {}) {
  const where = [], args = [];
  if (status in STATUSES) { args.push(status); where.push('status=$' + args.length); }
  if (kind in KINDS) { args.push(kind); where.push('kind=$' + args.length); }
  const rows = (await p.query(`SELECT * FROM mirazh_leads ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ${Math.min(500, Number(limit) || 200)}`, args)).rows;
  const counts = (await p.query('SELECT status, count(*)::int AS n FROM mirazh_leads GROUP BY status')).rows;
  return { leads: rows, counts: Object.fromEntries(counts.map(r => [r.status, r.n])) };
}
async function setStatus(c, user, b) {
  if (!(b.status in STATUSES)) throw fail(400, 'Неизвестный статус');
  const r = await c.query('UPDATE mirazh_leads SET status=$2, note=COALESCE($3,note), handled_by=$4, updated_at=now() WHERE id=$1 RETURNING id,number,status', [text(b.id, 64), b.status, b.note === undefined ? null : text(b.note, 1000), user.username]);
  if (!r.rows.length) throw fail(404, 'Заявка не найдена');
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,after_content) VALUES($1,$2,$3,$4,$5)', [randomUUID(), user.id, 'lead-status', r.rows[0].number, JSON.stringify({ status: b.status })]);
  return r.rows[0];
}
module.exports = { create, list, setStatus, validate, KINDS, STATUSES };
