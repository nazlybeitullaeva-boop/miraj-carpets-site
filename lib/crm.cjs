'use strict';
// Customer history for the owner: what a buyer looked at, put in the cart and asked before buying,
// the purchase itself and everything after it (status changes, owner's notes). Also the buyer's own order page.
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const catalog = require('../data/catalog.json');
const byId = new Map(catalog.map(p => [p.id, p]));

const EVENT_KINDS = { view: 'Смотрел ковёр', cart: 'Добавил в корзину', fav: 'Добавил в избранное', consult: 'Спросил консультанта', search: 'Искал', order: 'Оформил заявку', coop: 'Заявка на сотрудничество', status: 'Статус заявки', note: 'Заметка владельца' };
const STATUS_TEXT = { new: 'Новая', in_work: 'В работе', done: 'Завершена (покупка)', canceled: 'Отменена' };
// What the buyer sees on their order page: plain words, not the owner's CRM statuses.
const BUYER_STATUS = { new: 'Принят, ждёт подтверждения менеджера', in_work: 'Подтверждён, готовим заказ', done: 'Выполнен', canceled: 'Отменён' };
const fail = (status, message) => Object.assign(new Error(message), { status });
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const phoneKey = v => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 10 ? (d.length === 11 && d[0] === '8' ? '7' + d.slice(1) : d) : ''; };
const visitorOk = v => /^[a-z0-9-]{8,40}$/.test(String(v || ''));
const productName = id => { const p = byId.get(id) || byId.get(String(id).replace(/-[a-z%0-9]+$/i, '')); return p ? p.name : id; };
const digest = t => createHash('sha256').update(String(t)).digest('hex');

// Anonymous activity on the storefront (no personal data): kept per browser and attached to the customer once they leave contacts.
async function track(p, b) {
  if (!visitorOk(b.visitorId) || !(b.kind in { view: 1, cart: 1, fav: 1, consult: 1, search: 1 })) throw fail(400, 'Некорректное событие');
  const productId = b.productId ? text(b.productId, 120) : null;
  if (productId && !byId.has(productId) && !byId.has(productId.replace(/-[a-z%0-9]+$/i, '')) && !/^own-/.test(productId)) throw fail(400, 'Неизвестный товар');
  const link = (await p.query('SELECT customer_id FROM mirazh_visitor_customers WHERE visitor_id=$1', [b.visitorId])).rows[0];
  await p.query('INSERT INTO mirazh_events(id,visitor_id,customer_id,kind,product_id,data) VALUES($1,$2,$3,$4,$5,$6)',
    [randomUUID(), b.visitorId, link ? link.customer_id : null, b.kind, productId, JSON.stringify({ size: text(b.size, 80) || undefined, q: text(b.q, 80) || undefined })]);
}
// Finds or creates the customer behind a request (by phone, then email) and links the browser's earlier activity.
async function linkLead(p, lead, visitorId) {
  const pk = phoneKey(lead.phone), email = String(lead.email || '').toLowerCase();
  if (!pk && !email) return null;
  let c = pk ? (await p.query('SELECT * FROM mirazh_customers WHERE phone_key=$1', [pk])).rows[0] : null;
  if (!c && email) c = (await p.query('SELECT * FROM mirazh_customers WHERE email=$1', [email])).rows[0];
  if (!c) {
    const id = randomUUID();
    await p.query('INSERT INTO mirazh_customers(id,phone_key,phone,email,name) VALUES($1,$2,$3,$4,$5)', [id, pk || null, lead.phone || null, email || null, lead.name || null]);
    c = { id };
  } else {
    await p.query('UPDATE mirazh_customers SET name=COALESCE($2,name), phone=COALESCE($3,phone), phone_key=COALESCE(phone_key,$4), email=COALESCE(email,$5), updated_at=now() WHERE id=$1', [c.id, lead.name || null, lead.phone || null, pk || null, email || null]);
  }
  await p.query('INSERT INTO mirazh_customer_leads(lead_id,customer_id) VALUES($1,$2) ON CONFLICT (lead_id) DO NOTHING', [lead.id, c.id]);
  if (visitorOk(visitorId)) {
    await p.query('INSERT INTO mirazh_visitor_customers(visitor_id,customer_id) VALUES($1,$2) ON CONFLICT (visitor_id) DO UPDATE SET customer_id=EXCLUDED.customer_id', [visitorId, c.id]);
    await p.query('UPDATE mirazh_events SET customer_id=$1 WHERE visitor_id=$2 AND customer_id IS NULL', [c.id, visitorId]);
  }
  return c.id;
}
// Buyer's private link to their order: number, carpets, sum, status history, manager contacts.
async function issueOrderToken(p, leadId) {
  const token = randomBytes(18).toString('base64url');
  await p.query('INSERT INTO mirazh_lead_tokens(lead_id,token_hash) VALUES($1,$2)', [leadId, digest(token)]);
  return token;
}
async function orderByToken(p, token) {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(String(token || ''))) throw fail(404, 'Заказ не найден');
  const t = (await p.query('SELECT lead_id FROM mirazh_lead_tokens WHERE token_hash=$1', [digest(token)])).rows[0];
  if (!t) throw fail(404, 'Заказ не найден');
  const l = (await p.query('SELECT id,number,kind,status,name,details,total,created_at,updated_at FROM mirazh_leads WHERE id=$1', [t.lead_id])).rows[0];
  if (!l) throw fail(404, 'Заказ не найден');
  const history = (await p.query("SELECT data,created_at FROM mirazh_events WHERE kind='status' AND product_id=$1 ORDER BY created_at", [l.id])).rows
    .map(e => ({ status: e.data.status, text: BUYER_STATUS[e.data.status] || e.data.status, at: e.created_at }));
  return { number: l.number, kind: l.kind, status: l.status, statusText: BUYER_STATUS[l.status], name: l.name, total: l.total, createdAt: l.created_at,
    items: (l.details.items || []).map(i => ({ name: i.name, size: i.size, qty: i.qty, price: i.price, sum: i.sum, id: i.id })), delivery: { region: l.details.region, method: l.details.delivery, address: l.details.address },
    history: [{ status: 'new', text: 'Заказ принят', at: l.created_at }, ...history] };
}
async function statusEvent(c, lead, status, note, user) {
  const link = (await c.query('SELECT customer_id FROM mirazh_customer_leads WHERE lead_id=$1', [lead.id])).rows[0];
  await c.query('INSERT INTO mirazh_events(id,visitor_id,customer_id,kind,product_id,data) VALUES($1,$2,$3,$4,$5,$6)',
    [randomUUID(), null, link ? link.customer_id : null, 'status', lead.id, JSON.stringify({ status, number: lead.number, note: note || undefined, by: user.username })]);
}
async function customers(p, { q = '' } = {}) {
  const rows = (await p.query('SELECT * FROM mirazh_customers ORDER BY updated_at DESC LIMIT 500')).rows;
  const links = (await p.query('SELECT cl.customer_id, l.status, l.total, l.created_at FROM mirazh_customer_leads cl JOIN mirazh_leads l ON l.id=cl.lead_id')).rows;
  const stats = {};
  for (const r of links) {
    const s = stats[r.customer_id] = stats[r.customer_id] || { requests: 0, bought: 0, spent: 0, last: null };
    s.requests++; if (r.status === 'done') { s.bought++; s.spent += Number(r.total || 0); }
    if (!s.last || new Date(r.created_at) > new Date(s.last)) s.last = r.created_at;
  }
  const needle = String(q).toLowerCase().trim();
  return rows.map(c => ({ ...c, ...(stats[c.id] || { requests: 0, bought: 0, spent: 0, last: c.updated_at }) }))
    .filter(c => !needle || `${c.name || ''} ${c.phone || ''} ${c.email || ''}`.toLowerCase().includes(needle));
}
async function history(p, customerId) {
  const c = (await p.query('SELECT * FROM mirazh_customers WHERE id=$1', [text(customerId, 64)])).rows[0];
  if (!c) throw fail(404, 'Клиент не найден');
  const leads = (await p.query('SELECT l.* FROM mirazh_customer_leads cl JOIN mirazh_leads l ON l.id=cl.lead_id WHERE cl.customer_id=$1 ORDER BY l.created_at', [c.id])).rows;
  const events = (await p.query('SELECT * FROM mirazh_events WHERE customer_id=$1 ORDER BY created_at LIMIT 1000', [c.id])).rows;
  const firstPurchase = leads.filter(l => l.status === 'done').map(l => new Date(l.updated_at)).sort((a, b) => a - b)[0] || null;
  const timeline = [
    ...events.map(e => ({ at: e.created_at, kind: e.kind, title: EVENT_KINDS[e.kind] || e.kind,
      text: e.kind === 'status' ? `${e.data.number}: ${STATUS_TEXT[e.data.status] || e.data.status}${e.data.note ? ' — ' + e.data.note : ''}${e.data.by ? ' (' + e.data.by + ')' : ''}`
        : e.kind === 'note' ? e.data.text : e.kind === 'search' ? (e.data.q || '') : [productName(e.product_id), e.data.size].filter(Boolean).join(', '), productId: e.product_id })),
    ...leads.map(l => ({ at: l.created_at, kind: l.kind === 'coop' ? 'coop' : 'order', title: (l.kind === 'consult' ? 'Вопрос консультанту ' : l.kind === 'coop' ? 'Сотрудничество ' : 'Заявка ') + l.number,
      text: (l.details.items || []).map(i => `${i.name}${i.size ? ', ' + i.size : ''} × ${i.qty}${i.sum ? ' — ' + Number(i.sum).toLocaleString('ru-RU') + ' ₽' : ''}`).join('; ') + (l.total ? ` · итого ${Number(l.total).toLocaleString('ru-RU')} ₽` : ''), status: l.status }))
  ].sort((a, b) => new Date(a.at) - new Date(b.at)).map(e => ({ ...e, phase: firstPurchase && new Date(e.at) > firstPurchase ? 'after' : 'before' }));
  return { customer: c, leads, timeline, bought: leads.filter(l => l.status === 'done').length, spent: leads.filter(l => l.status === 'done').reduce((s, l) => s + Number(l.total || 0), 0) };
}
async function addNote(c, user, b) {
  const cust = (await c.query('SELECT id FROM mirazh_customers WHERE id=$1', [text(b.customerId, 64)])).rows[0];
  if (!cust) throw fail(404, 'Клиент не найден');
  const t = text(b.text, 1000); if (t.length < 2) throw fail(400, 'Напишите заметку');
  await c.query('INSERT INTO mirazh_events(id,visitor_id,customer_id,kind,product_id,data) VALUES($1,$2,$3,$4,$5,$6)', [randomUUID(), null, cust.id, 'note', null, JSON.stringify({ text: t, by: user.username })]);
  await c.query('UPDATE mirazh_customers SET updated_at=now() WHERE id=$1', [cust.id]);
}
// «Хиты продаж»: what buyers looked at, saved, asked about and put in the cart over 60 days (cached 30 min).
let hitsCache = null;
async function hits(p) {
  if (hitsCache && hitsCache.at > Date.now() - 1800000) return hitsCache.list;
  const rows = (await p.query("SELECT product_id, kind, count(*)::int AS n FROM mirazh_events WHERE product_id IS NOT NULL AND kind IN ('view','fav','cart','consult') AND created_at > now() - interval '60 days' GROUP BY product_id, kind")).rows;
  const score = {}, w = { view: 1, fav: 3, cart: 4, consult: 3 };
  for (const r of rows) { const id = byId.has(r.product_id) ? r.product_id : String(r.product_id).replace(/-[a-z%0-9]+$/i, ''); score[id] = (score[id] || 0) + w[r.kind] * r.n; }
  const list = Object.entries(score).filter(([, v]) => v >= 4).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([id]) => id);
  hitsCache = { at: Date.now(), list: list.length >= 6 ? list : [] };
  return hitsCache.list;
}
module.exports = { hits, track, linkLead, issueOrderToken, orderByToken, statusEvent, customers, history, addNote, phoneKey, EVENT_KINDS, STATUS_TEXT };
