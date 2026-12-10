'use strict';
// Requests from the storefront (basket sent to the manager, "ask a consultant", partnership form).
// Every request is stored for the owner's cabinet and announced in the notification centre / Telegram.
// Prices are recalculated on the server from the catalogue and the owner's price list: the browser cannot set them.
const { randomUUID, randomInt } = require('node:crypto');
const P = require('../assets/pricing.js');
const { notify, deliver, telegramConfigured } = require('./notify.cjs');
const crm = require('./crm.cjs');
const catalog = require('../data/catalog.json');
const { REASONS } = require('./escalation.cjs');
const byId = new Map(catalog.map(p => [p.id, p]));

const KINDS = { order: 'Заказ из корзины', consult: 'Вопрос консультанту', coop: 'Сотрудничество', waitlist: 'Ждёт поступления', ask: 'Вопрос ИИ-менеджеру', callback: 'Перезвонить' };
const DELIVERY = { courier: 'курьер по Москве и области', cdek: 'СДЭК', pochta: 'Почта России', tk: 'транспортная компания' };
const PAYMENT = { link: 'картой/СБП по ссылке', on_delivery: 'при получении', discuss: 'обсудить с менеджером' };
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
  // The AI writes the size the way the buyer did («2х3», «2 x 3 м», «2.4*3.4»): match it to the catalogue label.
  const sizeKey = v => String(v || '').split(' · ')[0].toLowerCase().replace(/[х×*]/g, 'x').replace(/\./g, ',').replace(/\s|м$|m$/g, '').replace(/м$/, '');
  const asked = text(raw.size, 120);
  const size = p.sizes.find(s => s.label === asked) || (asked ? p.sizes.find(s => sizeKey(s.label) === sizeKey(asked)) || p.sizes.find(s => { const [a, b] = sizeKey(asked).split('x'); return a && b && sizeKey(s.label) === b + 'x' + a; }) : null) || null;
  const row = P.table(pricing).get(P.key(p.collection));
  const qty = Math.min(20, Math.max(1, Math.floor(Number(raw.qty) || 1)));
  const price = size && row ? P.sizePrice(size.label, row.pricePerM2) : null;
  const photo = (p.photos && p.photos[0] && p.photos[0].src) || '';
  return { id: text(raw.id, 120), name: p.name, sku: p.sku, collection: p.collection, size: size ? size.label : null, qty, price, sum: price === null ? null : price * qty, photo };
}
function validate(b, pricing, own) {
  const kind = b.kind in KINDS ? b.kind : null;
  if (!kind) throw fail(400, 'Неизвестный тип заявки');
  const name = text(b.name, 80), phone = text(b.phone, 30), email = text(b.email, 120);
  if (phone && !/^\+?[0-9 ()-]{6,30}$/.test(phone)) throw fail(400, 'Проверьте телефон');
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw fail(400, 'Проверьте email');
  const items = (Array.isArray(b.items) ? b.items.slice(0, 30) : []).map(x => line(x, pricing, own)).filter(Boolean);
  if ((kind === 'order' || kind === 'consult' || kind === 'waitlist') && !items.length) throw fail(400, 'Не выбран ковёр');
  const telegramChat = b.telegramChat && /^-?\d{1,20}$/.test(String(b.telegramChat)) ? String(b.telegramChat) : '';
  if (kind === 'waitlist' && !phone && !email && !telegramChat) throw fail(400, 'Оставьте телефон, чтобы мы сообщили о поступлении');
  if (kind === 'ask' && text(b.comment, 1000).length < 2) throw fail(400, 'Напишите вопрос');
  if (kind === 'callback' && !phone) throw fail(400, 'Укажите телефон');
  // Заказ из чата: покупатель на связи в диалоге (chatKey/visitorId/Telegram), поэтому телефон не обязателен —
  // горячего клиента не теряем, а владелец отвечает ему прямо в чате. Формы сайта по-прежнему требуют телефон.
  const chatIdentity = !!(text(b.chatKey, 40) || text(b.visitorId, 40) || text(b.telegramUser, 64) || text(b.telegramChat, 20));
  if (kind === 'order' && !name && !phone && !chatIdentity) throw fail(400, 'Укажите имя и телефон');
  if (kind === 'coop' && (!name || (!phone && !email))) throw fail(400, 'Укажите имя и контакт');
  const details = { items, region: text(b.region, 60), delivery: b.delivery in DELIVERY ? b.delivery : text(b.delivery, 40), payment: b.payment in PAYMENT ? b.payment : '', address: text(b.address, 300), comment: text(b.comment, 1000), role: text(b.role, 80), page: text(b.page, 300), channel: text(b.channel, 30), telegramChat, telegramUser: text(b.telegramUser, 64), chatKey: /^tg(-b)?:-?\d{1,20}$/.test(String(b.chatKey || '')) ? String(b.chatKey) : '', visitorId: /^[a-z0-9-]{8,40}$/.test(String(b.visitorId || '')) ? String(b.visitorId) : '', bizConn: /^[A-Za-z0-9_-]{1,80}$/.test(String(b.bizConn || '')) ? String(b.bizConn) : '' };
  // A question handed over by the ИИ-менеджер: the buyer's own words and why it needs the owner (see lib/escalation.cjs).
  if (kind === 'ask') { details.question = text(b.question, 600); details.reason = b.reason in REASONS ? b.reason : ''; }
  if (kind === 'order' && chatIdentity) details.hotLead = true;
  // Тестовая проверка (согласованный тестовый заказ): помечаем в данных и в сообщении владельцу.
  if (/(^|[\s._-])(test|тест)/i.test(String(name || '')) || /(^|[\s._-])(test|тест)/i.test(String(details.visitorId || '')) || /(^|[\s._-])(test|тест)/i.test(String(details.chatKey || '')) || /^\s*(test|тест)\b/i.test(String(details.comment || '')) || b.test === true) details.test = true;
  const known = items.filter(i => i.sum !== null);
  const total = known.length ? known.reduce((s, i) => s + i.sum, 0) : null;
  return { kind, name, phone, email, details, total };
}
// Повторная проверка наличия перед оформлением заказа: покупатель не должен оформить размер,
// который у поставщика закончился. «Уточняется» заказ не блокирует (наличие подтвердит владелец),
// «Нет в наличии» — блокирует с понятным текстом и предложением другого размера.
async function checkStock(p, items) {
  if (!items || !items.length) return { checked: false, blocked: [], unknown: [], confirmed: [], notes: [] };
  const inv = require('./inventory.cjs');
  const ids = [...new Set(items.map(i => String(i.id || '')).filter(Boolean))].slice(0, 50);
  if (!ids.length) return { checked: false, blocked: [], unknown: [], confirmed: [], notes: [] };
  let rows = [];
  try { rows = await inv.availability(p, { productIds: ids }); }
  catch { return { checked: false, unavailable: true, blocked: [], unknown: [], confirmed: [], notes: ['наличие уточним при подтверждении'] }; }
  const key = v => String(v || '').toLowerCase().replace(/\s*м\s*/g, '').replace(/[·,]/g, ' ').replace(/\s+/g, ' ').trim();
  const byProduct = new Map();
  for (const r of rows) { if (!byProduct.has(r.productId)) byProduct.set(r.productId, []); byProduct.get(r.productId).push(r); }
  const blocked = [], unknown = [], confirmed = [];
  for (const item of items) {
    const list = byProduct.get(String(item.id)) || [];
    const label = key(item.size);
    const hit = label ? list.find(r => key(r.size) === label) || list.find(r => key(r.size).startsWith(label) || label.startsWith(key(r.size))) : list[0];
    if (!hit) { unknown.push({ id: item.id, size: item.size || '', reason: 'no-data' }); continue; }
    if (hit.status === 'out') blocked.push({ id: item.id, size: item.size || hit.size, status: hit.status, label: hit.label });
    else if (hit.status === 'unknown') unknown.push({ id: item.id, size: item.size || hit.size, status: hit.status, label: hit.label });
    else confirmed.push({ id: item.id, size: item.size || hit.size, status: hit.status, label: hit.label, qty: hit.qty });
  }
  return { checked: true, blocked, unknown, confirmed, notes: [] };
}

async function create(p, body, pricing) {
  const own = (await p.query("SELECT value FROM mirazh_settings WHERE key='manual'")).rows[0]?.value || {};
  const v = validate(body || {}, pricing, own);
  // Перепроверяем наличие в момент заявки, а не только на витрине.
  let stock = { checked: false, blocked: [], unknown: [], confirmed: [], notes: [] };
  const norm = x => ({ checked: !!(x && x.checked), blocked: (x && x.blocked) || [], unknown: (x && x.unknown) || [], confirmed: (x && x.confirmed) || [], notes: (x && x.notes) || [] });
  if (v.kind === 'order' || v.kind === 'waitlist') {
    stock = norm(await checkStock(p, v.details.items));
    if (stock.blocked && stock.blocked.length) {
      const first = stock.blocked[0];
      throw fail(409, `Размер ${first.size} закончился у поставщика. Выберите другой размер — подскажем, что есть, или сообщим, когда появится.`);
    }
    if (stock.blocked.length) { /* ниже уже выброшено исключение */ }
    if (stock.unknown.length || body.stockPending) {
      // Наличие подтвердить не удалось: заявку не теряем, но и не обещаем товар.
      v.details.stockNote = 'ожидает подтверждения наличия';
      v.details.stockPending = true;
    }
    if (stock.confirmed.length) v.details.stock = stock.confirmed.map(x => ({ size: x.size, status: x.label, qty: x.qty }));
  }
  // Reuse an unresolved request for the same buyer and reason, including a rephrased follow-up.
  if (v.kind === 'ask' && (v.details.chatKey || v.details.visitorId)) {
    const existing = (await p.query("SELECT id,number,details FROM mirazh_leads WHERE kind='consult' AND details->>'sub'='ask' AND status IN ('new','in_work') AND (details->>'chatKey'=$1 OR details->>'visitorId'=$2) AND details->>'reason'=$3 ORDER BY created_at DESC LIMIT 15", [v.details.chatKey || '-', v.details.visitorId || '-', v.details.reason || ''])).rows.find(row=>!(row.details.replies || []).length);
    if (existing) return {id:existing.id,number:existing.number,reused:true};
  }
  const id = randomUUID(), number = 'З-' + new Date().toISOString().slice(2, 10).replace(/-/g, '') + '-' + randomInt(1000, 9999);
  // The table allows order/consult/coop: waiting lists and AI questions are stored as consult with a subtype.
  const stored = v.kind === 'waitlist' || v.kind === 'ask' || v.kind === 'callback' ? 'consult' : v.kind;
  if (stored !== v.kind) v.details.sub = v.kind;
  await p.query('INSERT INTO mirazh_leads(id,number,kind,name,phone,email,details,total) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [id, number, stored, v.name || null, v.phone || null, v.email || null, JSON.stringify(v.details), v.total]);
  // Customer history: link this request and the browser's earlier activity to the customer (by phone/email).
  let customerId = null;
  try { customerId = await crm.linkLead(p, { id, name: v.name, phone: v.phone, email: v.email }, body.visitorId); } catch {}
  const token = v.kind === 'order' ? await crm.issueOrderToken(p, id) : null;
  // The owner (Kemal) gets who, what and for how much — on his own devices only.
  const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
  const what = v.details.items.map(i => `• ${i.name}${i.size ? ', ' + i.size : ''} × ${i.qty}${i.price ? ' — ' + rub(i.sum) : ''}`).join('\n');
  const who = [v.name, v.phone, v.email].filter(Boolean).join(', ');
  const H = require('./sales-handoff.cjs');
  const siteUrl = (process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
  const baseBody = [who ? 'Покупатель: ' + who : v.details.channel === 'telegram' ? 'Покупатель из Telegram' : 'Покупатель не оставил контактов (написал в мессенджер)', what,
      v.details.stockNote ? 'Наличие: ' + v.details.stockNote : '', v.total ? 'Сумма по прайсу: ' + rub(v.total) : '', (v.details.delivery || v.details.address) && v.kind === 'order' ? 'Доставка: ' + [v.details.region, DELIVERY[v.details.delivery] || v.details.delivery, v.details.address].filter(Boolean).join(', ') : '', v.details.payment ? 'Оплата: ' + PAYMENT[v.details.payment] : '', v.details.comment ? (v.kind === 'ask' ? 'Вопрос: ' : 'Комментарий: ') + v.details.comment : '', v.details.telegramUser ? 'Telegram: @' + v.details.telegramUser : '', v.kind === 'coop' ? 'Направление: ' + (v.details.role || '—') : '',
      v.kind === 'ask' && v.details.reason ? 'Причина передачи: ' + REASONS[v.details.reason] : '',
      (v.kind === 'ask' || v.kind === 'consult') && (v.details.telegramChat || v.details.visitorId) ? '↩️ Ответьте на это сообщение — ответ уйдёт покупателю в его чат.' + (v.kind === 'ask' ? ' Ответ сохранится в базе знаний ИИ-менеджера, и на такой же вопрос он ответит сам (не сохранять — начните с «лично:»).' : '') : ''].filter(Boolean);
  // Заказ — это готовый к покупке клиент. К привычным деталям добавляем то, что нужно для сделки:
  // артикул, ссылку на товар и статус наличия. Плюс кнопка «Открыть диалог» (одно сообщение, без дублей).
  if (v.kind === 'order') {
    const it = v.details.items[0] || {};
    // Если телефона и ника нет — владелец должен понимать, где отвечать покупателю.
    if (!v.phone && !v.details.telegramUser) baseBody.splice(1, 0, 'Контакт: покупатель в чате — ответьте в этом диалоге' + (v.details.chatKey || v.details.visitorId ? ' (кнопка «Открыть диалог»)' : ''));
    baseBody.unshift('🔥 ГОТОВЫЙ К ПОКУПКЕ КЛИЕНТ', '');
    if (v.details.test) baseBody.unshift('🧪 TEST · тестовая проверка передачи, заказ не настоящий', '');
    if (it.photo) baseBody.push('Фото: ' + it.photo);
    if (it.sku) baseBody.push('Артикул: ' + it.sku);
    baseBody.push('Наличие: ' + (v.details.stockNote || (v.details.stock && v.details.stock[0] && v.details.stock[0].status) || 'подтвердим при связи'));
    if (it.id) baseBody.push('Ссылка на товар: ' + siteUrl + '/?product=' + encodeURIComponent(it.id));
    // Как связаться с покупателем без CRM: в Telegram по нику, иначе ответом на это сообщение (пересылка в его чат).
    if (v.details.telegramUser) baseBody.push('Написать в Telegram: https://t.me/' + String(v.details.telegramUser).replace(/^@/, ''));
    if (v.details.chatKey || v.details.visitorId) baseBody.push('↩️ Ответьте на это сообщение — ответ уйдёт покупателю ' + (v.details.telegramChat ? 'в Telegram' : 'в чат на сайте') + '.');
    baseBody.push('Номер заявки CRM: ' + number);
  }
  const hotKeyboard = v.kind === 'order' ? H.keyboard({ siteUrl, chatKey: v.details.chatKey, visitorId: v.details.visitorId }) : null;
  await notify(p, { key: 'lead:' + id, category: 'lead', severity: v.kind === 'consult' ? 'info' : 'warning',
    title: `${v.details.test ? '🧪 TEST · ' : ''}${KINDS[v.kind]} ${number}${v.total && v.kind === 'order' ? ' · ' + rub(v.total) : ''}`,
    keyboard: hotKeyboard,
    photo: v.kind === 'order' ? ((v.details.items[0] || {}).photo || null) : null,
    body: baseBody.join('\n') });
  // Owner alert goes to TELEGRAM_CHAT_ID only (never to the buyer's chat). The caller learns whether it actually arrived.
  let telegramDelivered = null;
  try {
    const sent = await deliver(p, { excludeChatId: v.details.telegramChat || '', dedupeKey: 'lead:' + id });
    if (telegramConfigured()) telegramDelivered = sent > 0;
    await deliver(p, { excludeChatId: v.details.telegramChat || '' }); // retry older queued alerts
  } catch { if (telegramConfigured()) telegramDelivered = false; }
  console.log(JSON.stringify({ event: 'kilim.lead', kind: v.kind, number, total: v.total || null, items: v.details.items.length, test: !!v.details.test, telegramDelivered, channel: v.details.channel || null }));
  return { id, number, total: v.total, token, customerId, telegramDelivered, stock: stock.checked ? { confirmed: stock.confirmed.length, unknown: stock.unknown.length } : { checked: false } };
}
async function list(p, { status = 'all', kind = 'all', limit = 200 } = {}) {
  const where = [], args = [];
  if (status in STATUSES) { args.push(status); where.push('status=$' + args.length); }
  if (kind in KINDS) { args.push(kind); where.push('kind=$' + args.length); }
  const rows = (await p.query(`SELECT * FROM mirazh_leads ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ${Math.min(500, Number(limit) || 200)}`, args)).rows;
  const links = new Map((await p.query('SELECT lead_id, customer_id FROM mirazh_customer_leads')).rows.map(r => [r.lead_id, r.customer_id]));
  for (const r of rows) { r.customer_id = links.get(r.id) || null; if (r.details && r.details.sub) r.kind = r.details.sub; }
  const counts = (await p.query('SELECT status, count(*)::int AS n FROM mirazh_leads GROUP BY status')).rows;
  return { leads: rows, counts: Object.fromEntries(counts.map(r => [r.status, r.n])) };
}
async function setStatus(c, user, b) {
  if (!(b.status in STATUSES)) throw fail(400, 'Неизвестный статус');
  const r = await c.query('UPDATE mirazh_leads SET status=$2, note=COALESCE($3,note), handled_by=$4, updated_at=now() WHERE id=$1 RETURNING id,number,status', [text(b.id, 64), b.status, b.note === undefined ? null : text(b.note, 1000), user.username]);
  if (!r.rows.length) throw fail(404, 'Заявка не найдена');
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,after_content) VALUES($1,$2,$3,$4,$5)', [randomUUID(), user.id, 'lead-status', r.rows[0].number, JSON.stringify({ status: b.status })]);
  await crm.statusEvent(c, r.rows[0], b.status, b.note ? text(b.note, 300) : '', user);
  return r.rows[0];
}
// Status messages for the buyer (orders only). The manager's internal note is never sent.
const BUYER_TEXT = {
  in_work: n => `Здравствуйте! Ваш заказ ${n} принят в работу. Подтвердим наличие и доставку и перед отправкой пришлём видео вашего ковра.`,
  done: n => `Заказ ${n} завершён. Спасибо, что выбрали «Kilim»! Будем очень благодарны за отзыв с фото ковра в интерьере.`
};
async function tellBuyer(p, row, telegram, by) {
  const make = BUYER_TEXT[row && row.status]; if (!make) return '';
  const lead = (await p.query('SELECT * FROM mirazh_leads WHERE id=$1', [row.id])).rows[0];
  if (!lead || lead.kind !== 'order') return '';
  try { return await telegram.replyToLead(p, lead, make(row.number), by); } // same path as a manager's reply: Telegram or the site chat, kept in the reply history
  catch (e) { if (e && e.status === 409) return ''; throw e; }                // no chat for this order: nothing to send
}
module.exports = { checkStock, create, list, setStatus, tellBuyer, validate, KINDS, STATUSES, DELIVERY, PAYMENT };
