'use strict';
// Provider-agnostic payment core: orders, payments, refunds, status history, reconciliation and analytics.
// Invariants:
//  * amounts are integer kopecks computed on the server from order items; the browser never sends a total;
//  * an order is "paid" only after the provider API confirms it (webhook or server-side status request);
//  * every provider call uses a stored Idempotence-Key, so repeats return the original operation;
//  * statuses only move forward; revenue is summed from unique succeeded payment rows, never from orders.
const crypto = require('node:crypto');
const { db, tx } = require('../db.cjs');
const { paymentConfig, METHOD_LABELS, fail } = require('./config.cjs');
const yk = require('./yookassa.cjs');
const { notify, deliver } = require('../notify.cjs');
const catalog = require('../../data/catalog.json');

const uuid = () => crypto.randomUUID();
const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const rub = c => (Number(c || 0) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₽';
const num = v => Number(v || 0);
const RANK = { creating: 0, pending: 1, waiting_for_capture: 2, succeeded: 3, canceled: 3, failed: 3 };
const ACTIVE = "('creating','pending','waiting_for_capture')";
const REFUND_HELD = "('awaiting_approval','creating','pending','succeeded')";
const CANCEL_REASONS = {
  '3d_secure_failed': 'Не пройдена проверка 3-D Secure', call_issuer: 'Банк отклонил операцию. Обратитесь в банк', card_expired: 'Истёк срок действия карты',
  fraud_suspected: 'Операция заблокирована банком', insufficient_funds: 'Недостаточно средств', invalid_card_number: 'Неверный номер карты', invalid_csc: 'Неверный код CVC/CVV',
  issuer_unavailable: 'Банк недоступен. Повторите позже', payment_method_limit_exceeded: 'Превышен лимит платежей', payment_method_restricted: 'Способ оплаты недоступен',
  expired_on_confirmation: 'Время на оплату истекло', canceled_by_merchant: 'Платёж отменён магазином', internal_timeout: 'Технический сбой. Повторите оплату', general_decline: 'Платёж отклонён'
};
const provider = cfg => yk.client(cfg);
const cfgOrThrow = () => { const c = paymentConfig(); if (!c.ready) throw fail(503, 'Оплата временно недоступна'); return c; };

async function log(c, { orderId, entity, entityId, from = null, to = null, source, actor = null, detail = null }) {
  await c.query('INSERT INTO mirazh_payment_log(id,order_id,entity,entity_id,from_status,to_status,source,actor,detail) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [uuid(), orderId, entity, entityId, from, to, source, actor, detail ? JSON.stringify(detail) : null]);
}
async function lockOrder(c, id) {
  const o = (await c.query('SELECT * FROM mirazh_orders WHERE id=$1 FOR UPDATE', [id])).rows[0];
  if (!o) throw fail(404, 'Заказ не найден');
  return o;
}

// ---------- Orders ----------
function money(v, label) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10000000) throw fail(400, `${label}: некорректная сумма`);
  return Math.round(n * 100);
}
function validateOrderInput(b, cfg) {
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 50) throw fail(400, 'Добавьте от 1 до 50 позиций');
  const items = b.items.map((it, i) => {
    const product = it.productId ? catalog.find(p => p.id === it.productId) : null;
    if (it.productId && !product) throw fail(400, `Позиция ${i + 1}: товар не найден в каталоге`);
    const name = String(it.name || product?.name || '').trim().slice(0, 128);
    const quantity = Number(it.quantity);
    if (!name) throw fail(400, `Позиция ${i + 1}: укажите название`);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) throw fail(400, `Позиция ${i + 1}: количество от 1 до 100`);
    const price = money(it.price, `Позиция ${i + 1}`);
    if (price < 100) throw fail(400, `Позиция ${i + 1}: цена не меньше 1 ₽`);
    return { productId: product?.id || null, sku: product?.sku || null, name, quantity, price, kind: 'goods' };
  });
  const delivery = b.delivery ? money(b.delivery, 'Доставка') : 0;
  if (delivery) items.push({ productId: null, sku: null, name: 'Доставка', quantity: 1, price: delivery, kind: 'delivery' });
  const amount = items.reduce((s, it) => s + it.price * it.quantity, 0);
  if (amount < 100 || amount > 1000000000) throw fail(400, 'Сумма заказа вне допустимого диапазона');
  const customer = {};
  const email = String(b.customer?.email || '').trim().toLowerCase();
  if (email) { if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/.test(email)) throw fail(400, 'Некорректный email'); customer.email = email; }
  let phone = String(b.customer?.phone || '').replace(/\D/g, '');
  if (phone) { if (phone.length === 11 && phone[0] === '8') phone = '7' + phone.slice(1); if (!/^\d{11,15}$/.test(phone)) throw fail(400, 'Телефон в формате +7XXXXXXXXXX'); customer.phone = phone; }
  if (cfg.receipts === 'yookassa' && !customer.email && !customer.phone) throw fail(400, 'Для электронного чека укажите email или телефон покупателя');
  const description = String(b.description || '').trim().slice(0, 120);
  return { items, amount, customer, description };
}
async function createOrder(user, b) {
  const cfg = paymentConfig();
  if (!cfg.pricesApproved) throw fail(409, 'Розничные цены пока не утверждены (PRICES_APPROVED)');
  const input = validateOrderInput(b, cfg);
  const id = uuid(), token = crypto.randomBytes(24).toString('base64url');
  const d = new Date(), number = `${cfg.shopSlug.slice(0, 2).toUpperCase()}-${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}-${crypto.randomInt(10000, 99999)}`;
  // Staff cannot set prices on their own: their orders wait for the owner's approval before they can be paid.
  const status = user.role === 'owner' ? 'awaiting_payment' : 'awaiting_approval';
  const ttl = Math.min(Math.max(Number(process.env.ORDER_TTL_DAYS) || 7, 1), 30);
  await tx(async c => {
    await c.query('INSERT INTO mirazh_orders(id,number,access_hash,status,amount,items,customer,description,created_by,approved_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [id, number, hash(token), status, input.amount, JSON.stringify(input.items), JSON.stringify(input.customer), input.description || `Заказ ${number}`, user.id, user.role === 'owner' ? user.id : null, new Date(Date.now() + ttl * 86400000)]);
    await log(c, { orderId: id, entity: 'order', entityId: id, to: status, source: 'crm', actor: user.id, detail: { amount: input.amount } });
    await notify(c, { key: 'order:' + id, category: 'order', severity: status === 'awaiting_approval' ? 'warning' : 'info', orderId: id,
      title: status === 'awaiting_approval' ? `Заказ ${number} ждёт вашего подтверждения` : `Создан заказ ${number}`, body: `Сумма ${rub(input.amount)}. Создал: ${user.username}.` });
  });
  await deliverSafe();
  return { id, number, status, amount: input.amount, paymentUrl: `${cfg.siteUrl}/payment.html#${id}.${token}` };
}
async function approveOrder(user, id) {
  await tx(async c => {
    const o = await lockOrder(c, id);
    if (o.status !== 'awaiting_approval') throw fail(409, 'Заказ не ожидает подтверждения');
    await c.query("UPDATE mirazh_orders SET status='awaiting_payment',approved_by=$2,updated_at=now() WHERE id=$1", [id, user.id]);
    await log(c, { orderId: id, entity: 'order', entityId: id, from: o.status, to: 'awaiting_payment', source: 'crm', actor: user.id });
  });
}
async function reissueLink(user, id) {
  const cfg = paymentConfig(), token = crypto.randomBytes(24).toString('base64url');
  await tx(async c => {
    const o = await lockOrder(c, id);
    if (['cancelled', 'refunded'].includes(o.status)) throw fail(409, 'Для этого заказа ссылка не нужна');
    await c.query('UPDATE mirazh_orders SET access_hash=$2,updated_at=now() WHERE id=$1', [id, hash(token)]);
    await log(c, { orderId: id, entity: 'order', entityId: id, source: 'crm', actor: user.id, detail: { action: 'link-reissued' } });
  });
  return { paymentUrl: `${cfg.siteUrl}/payment.html#${id}.${token}` };
}
async function cancelOrder(user, id, reason) {
  const active = (await (await db()).query(`SELECT id FROM mirazh_payments WHERE order_id=$1 AND status IN ${ACTIVE} AND provider_payment_id IS NOT NULL`, [id])).rows;
  for (const p of active) await syncPayment(p.id, 'crm').catch(() => {});
  await tx(async c => {
    const o = await lockOrder(c, id);
    if (!['awaiting_approval', 'awaiting_payment', 'pending'].includes(o.status)) throw fail(409, 'Оплаченный или закрытый заказ отменить нельзя — оформите возврат');
    if ((await c.query(`SELECT 1 FROM mirazh_payments WHERE order_id=$1 AND status IN ${ACTIVE}`, [id])).rows.length) throw fail(409, 'По заказу идёт оплата. Дождитесь её завершения');
    await c.query("UPDATE mirazh_orders SET status='cancelled',last_error=$2,updated_at=now() WHERE id=$1", [id, String(reason || 'Отменён в CRM').slice(0, 300)]);
    await log(c, { orderId: id, entity: 'order', entityId: id, from: o.status, to: 'cancelled', source: 'crm', actor: user.id, detail: { reason } });
    await notify(c, { key: 'order-cancel:' + id, category: 'order', severity: 'info', orderId: id, title: `Заказ ${o.number} отменён`, body: `Отменил: ${user.username}.` });
  });
  await deliverSafe();
}
// Recalculate order totals from payment/refund rows (the single source of truth) and notify on transitions.
async function recompute(c, orderId, source, actor) {
  const o = (await c.query('SELECT * FROM mirazh_orders WHERE id=$1', [orderId])).rows[0];
  const pays = (await c.query('SELECT status,amount FROM mirazh_payments WHERE order_id=$1', [orderId])).rows;
  const refunds = (await c.query("SELECT amount FROM mirazh_refunds WHERE order_id=$1 AND status='succeeded'", [orderId])).rows;
  const paid = pays.filter(p => p.status === 'succeeded').reduce((s, p) => s + num(p.amount), 0);
  const refunded = refunds.reduce((s, r) => s + num(r.amount), 0);
  const active = pays.some(p => RANK[p.status] < 3);
  let status = o.status;
  if (paid > 0) status = refunded >= paid ? 'refunded' : refunded > 0 ? 'partially_refunded' : 'paid';
  else if (!['cancelled', 'awaiting_approval'].includes(o.status)) status = active ? 'pending' : 'awaiting_payment';
  await c.query('UPDATE mirazh_orders SET status=$2,paid_amount=$3,refunded_amount=$4,updated_at=now() WHERE id=$1', [orderId, status, paid, refunded]);
  if (status !== o.status) {
    await log(c, { orderId, entity: 'order', entityId: orderId, from: o.status, to: status, source, actor });
    if (o.status === 'cancelled' && paid > 0) await notify(c, { key: `paid-cancelled:${orderId}`, category: 'payment', severity: 'critical', orderId, title: `Оплата по отменённому заказу ${o.number}`, body: `Получено ${rub(paid)}. Проверьте заказ и при необходимости оформите возврат.` });
  }
  if (paid > num(o.amount)) await notify(c, { key: `overpaid:${orderId}:${paid}`, category: 'payment', severity: 'critical', orderId, title: `Двойная оплата заказа ${o.number}`, body: `Оплачено ${rub(paid)} при сумме заказа ${rub(o.amount)}. Оформите возврат лишнего платежа в CRM.` });
  return { status, paid, refunded };
}

// ---------- Customer-facing ----------
async function orderByToken(c, ref, lock) {
  const [id, token] = String(ref || '').split('.');
  if (!/^[0-9a-f-]{36}$/.test(id || '') || !/^[\w-]{20,64}$/.test(token || '')) throw fail(404, 'Ссылка на оплату недействительна');
  const o = (await c.query(`SELECT * FROM mirazh_orders WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
  if (!o || !crypto.timingSafeEqual(Buffer.from(o.access_hash), Buffer.from(hash(token)))) throw fail(404, 'Ссылка на оплату недействительна');
  return o;
}
function publicView(o, payments, cfg) {
  const last = payments[0];
  return {
    number: o.number, status: o.status, amount: num(o.amount), currency: o.currency, description: o.description,
    items: o.items.map(i => ({ name: i.name, quantity: i.quantity, price: i.price })),
    expired: new Date(o.expires_at) < new Date(), test: cfg.mode === 'test', shopName: cfg.shopName,
    methods: [...cfg.methods, 'any'].map(id => ({ id, label: METHOD_LABELS[id] })),
    payment: last ? { status: last.status, method: last.method, reason: last.cancel_reason ? (CANCEL_REASONS[last.cancel_reason] || 'Платёж не прошёл') : null } : null
  };
}
async function customerStatus(ref, { refresh = false } = {}) {
  const cfg = paymentConfig(), p = await db();
  let o = await orderByToken(p, ref);
  if (refresh && cfg.ready) {
    const active = (await p.query(`SELECT id FROM mirazh_payments WHERE order_id=$1 AND status IN ('pending','waiting_for_capture') AND provider_payment_id IS NOT NULL`, [o.id])).rows;
    for (const row of active) await syncPayment(row.id, 'return').catch(() => {});
    o = await orderByToken(p, ref);
  }
  const payments = (await p.query('SELECT status,method,cancel_reason FROM mirazh_payments WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1', [o.id])).rows;
  return publicView(o, payments, cfg);
}
function paymentRequest(o, row, cfg) {
  return {
    amount: yk.money(row.amount), capture: true,
    confirmation: { type: 'redirect', return_url: `${cfg.siteUrl}/payment.html?order=${o.id}` },
    description: `${cfg.shopName}: заказ ${o.number}`.slice(0, 128),
    metadata: { order_id: o.id, payment_id: row.id, order_number: o.number, shop: cfg.shopSlug },
    ...(row.requested_method && row.requested_method !== 'any' ? { payment_method_data: { type: row.requested_method } } : {}),
    ...(cfg.receipts === 'yookassa' ? { receipt: yk.receipt(o, o.items, cfg) } : {})
  };
}
async function startPayment(ref, method = 'any') {
  const cfg = paymentConfig();
  if (!cfg.pricesApproved) throw fail(409, 'Стоимость заказа ещё не согласована. Оплата недоступна.');
  if (!cfg.ready) { await systemAlert('config', 'Оплата недоступна: проверьте настройки ЮKassa', cfg.problems.join('; ')); throw fail(503, 'Оплата временно недоступна. Мы уже получили уведомление.'); }
  if (method !== 'any' && !cfg.methods.includes(method)) throw fail(400, 'Этот способ оплаты недоступен');
  for (let attempt = 0; attempt < 2; attempt++) {
    const plan = await tx(async c => {
      const o = await orderByToken(c, ref, true);
      if (o.status === 'awaiting_approval') throw fail(409, 'Заказ ещё проверяется магазином. Оплата будет доступна после подтверждения.');
      if (o.status === 'cancelled') throw fail(409, 'Заказ отменён');
      if (num(o.paid_amount) >= num(o.amount)) throw fail(409, 'Заказ уже оплачен');
      if (new Date(o.expires_at) < new Date()) throw fail(409, 'Срок оплаты истёк. Запросите новую ссылку у магазина.');
      const active = (await c.query(`SELECT * FROM mirazh_payments WHERE order_id=$1 AND status IN ${ACTIVE} ORDER BY created_at DESC`, [o.id])).rows;
      const fresh = r => Date.now() - new Date(r.created_at).getTime() < 50 * 60000;
      const creating = active.find(r => r.status === 'creating');
      if (creating) return { o, row: creating };
      const same = active.find(r => r.confirmation_url && r.requested_method === method && fresh(r));
      if (same) return { url: same.confirmation_url };
      if (active.length && attempt === 0) return { refresh: active.map(r => r.id) };
      const row = { id: uuid(), order_id: o.id, idempotence_key: uuid(), amount: num(o.amount) - num(o.paid_amount), requested_method: method };
      await c.query("INSERT INTO mirazh_payments(id,order_id,provider,idempotence_key,amount,status,requested_method,created_by) VALUES($1,$2,'yookassa',$3,$4,'creating',$5,'customer')", [row.id, o.id, row.idempotence_key, row.amount, method]);
      await log(c, { orderId: o.id, entity: 'payment', entityId: row.id, to: 'creating', source: 'customer', detail: { method, amount: row.amount } });
      await recompute(c, o.id, 'customer');
      return { o, row };
    });
    if (plan.url) return { confirmationUrl: plan.url };
    if (plan.refresh) { for (const id of plan.refresh) await syncPayment(id, 'customer').catch(() => {}); continue; }
    return submitPayment(plan.o, plan.row, cfg);
  }
  throw fail(409, 'Повторите попытку через минуту');
}
async function submitPayment(o, row, cfg) {
  let remote;
  try { remote = await provider(cfg).createPayment(paymentRequest(o, row, cfg), row.idempotence_key); }
  catch (e) {
    if (e.status && !(e instanceof yk.ProviderError)) throw e;
    if (e.retryable) {
      await (await db()).query('UPDATE mirazh_orders SET last_error=$2 WHERE id=$1', [o.id, 'ЮKassa недоступна: ' + e.code]);
      await systemAlert('yookassa-down', 'ЮKassa не отвечает', 'Не удалось создать платёж; запрос будет повторён с тем же ключом идемпотентности.');
      throw fail(503, 'Платёжный сервис временно недоступен. Повторите через минуту — второй платёж не будет создан.');
    }
    await tx(async c => {
      await c.query("UPDATE mirazh_payments SET status='failed',error=$2,updated_at=now() WHERE id=$1 AND status='creating'", [row.id, String(e.message).slice(0, 300)]);
      await log(c, { orderId: o.id, entity: 'payment', entityId: row.id, from: 'creating', to: 'failed', source: 'api', detail: { code: e.code } });
      await c.query('UPDATE mirazh_orders SET last_error=$2 WHERE id=$1', [o.id, String(e.message).slice(0, 300)]);
      await recompute(c, o.id, 'api');
      await notify(c, { key: 'pay-error:' + row.id, category: 'payment', severity: 'warning', orderId: o.id, title: `Ошибка создания платежа по заказу ${o.number}`, body: `ЮKassa: ${e.message} (${e.code}).` });
    });
    await deliverSafe();
    throw fail(502, 'Не удалось создать платёж. Попробуйте другой способ оплаты или повторите позже.');
  }
  if (remote.test !== (cfg.mode === 'test') || yk.cents(remote.amount?.value) !== num(row.amount) || remote.metadata?.order_id !== o.id) {
    await mismatch(o, row.id, remote);
    throw fail(409, 'Платёж не прошёл проверку. Магазин уведомлён.');
  }
  await tx(async c => {
    await lockOrder(c, o.id);
    await c.query("UPDATE mirazh_payments SET provider_payment_id=$2,status='pending',confirmation_url=$3,test=$4,updated_at=now() WHERE id=$1 AND status='creating'", [row.id, remote.id, remote.confirmation?.confirmation_url || null, remote.test]);
    await log(c, { orderId: o.id, entity: 'payment', entityId: row.id, from: 'creating', to: 'pending', source: 'api', detail: { provider_payment_id: remote.id } });
    await recompute(c, o.id, 'api');
  });
  if (remote.status !== 'pending') await applyPayment(row.id, remote, 'api');
  if (!remote.confirmation?.confirmation_url) throw fail(409, remote.status === 'succeeded' ? 'Заказ уже оплачен' : 'Платёж завершён. Обновите страницу.');
  return { confirmationUrl: remote.confirmation.confirmation_url };
}
async function mismatch(o, paymentId, remote) {
  const p = await db();
  await p.query("UPDATE mirazh_payments SET status='failed',error='Ответ ЮKassa не совпал с заказом',updated_at=now() WHERE id=$1 AND status IN ('creating','pending')", [paymentId]);
  await notify(p, { key: 'mismatch:' + paymentId, category: 'payment', severity: 'critical', orderId: o.id, title: `Расхождение данных платежа по заказу ${o.number}`,
    body: `Сумма/заказ/режим ответа ЮKassa не совпали с базой (payment ${remote?.id || '—'}, test=${remote?.test}). Операция остановлена.` });
  await deliverSafe();
}

// ---------- Synchronisation ----------
async function syncPayment(paymentId, source) {
  const cfg = cfgOrThrow();
  const row = (await (await db()).query('SELECT * FROM mirazh_payments WHERE id=$1', [paymentId])).rows[0];
  if (!row || !row.provider_payment_id) return row;
  const remote = await provider(cfg).getPayment(row.provider_payment_id);
  return applyPayment(paymentId, remote, source);
}
async function applyPayment(paymentId, remote, source) {
  const cfg = paymentConfig();
  const before = (await (await db()).query('SELECT * FROM mirazh_payments WHERE id=$1', [paymentId])).rows[0];
  const o0 = (await (await db()).query('SELECT * FROM mirazh_orders WHERE id=$1', [before.order_id])).rows[0];
  if (remote.id !== before.provider_payment_id || remote.metadata?.order_id !== before.order_id || yk.cents(remote.amount?.value) !== num(before.amount) || remote.amount?.currency !== 'RUB' || remote.test !== (cfg.mode === 'test')) {
    await mismatch(o0, paymentId, remote);
    throw fail(409, 'Данные платежа не совпали');
  }
  const changed = await tx(async c => {
    const o = await lockOrder(c, before.order_id);
    const row = (await c.query('SELECT * FROM mirazh_payments WHERE id=$1 FOR UPDATE', [paymentId])).rows[0];
    const next = remote.status;
    if (!(next in RANK) || RANK[next] < RANK[row.status] || (RANK[row.status] === 3 && next !== row.status)) return null; // never move backwards
    const income = remote.income_amount ? yk.cents(remote.income_amount.value) : null;
    await c.query('UPDATE mirazh_payments SET status=$2,method=$3,income_amount=$4,fee=$5,paid_at=$6,cancel_party=$7,cancel_reason=$8,updated_at=now() WHERE id=$1',
      [paymentId, next, remote.payment_method?.type || row.method, income, income === null ? null : num(row.amount) - income, remote.captured_at || (next === 'succeeded' ? new Date() : null),
        remote.cancellation_details?.party || null, remote.cancellation_details?.reason || null]);
    if (next === row.status) return null;
    await log(c, { orderId: o.id, entity: 'payment', entityId: paymentId, from: row.status, to: next, source, detail: { provider_payment_id: remote.id, method: remote.payment_method?.type, reason: remote.cancellation_details?.reason } });
    if (next === 'succeeded') await notify(c, { key: 'paid:' + paymentId, category: 'payment', severity: 'info', orderId: o.id, title: `Оплата получена: заказ ${o.number}`, body: `${rub(row.amount)} · ${METHOD_LABELS[remote.payment_method?.type] || remote.payment_method?.type || 'ЮKassa'}${cfg.mode === 'test' ? ' · тестовый режим' : ''}.` });
    if (next === 'canceled') await notify(c, { key: 'canceled:' + paymentId, category: 'payment', severity: 'warning', orderId: o.id, title: `Оплата не прошла: заказ ${o.number}`, body: `${rub(row.amount)}. Причина: ${CANCEL_REASONS[remote.cancellation_details?.reason] || remote.cancellation_details?.reason || 'не указана'}. Покупатель может повторить оплату по той же ссылке.` });
    if (next === 'waiting_for_capture') await notify(c, { key: 'capture:' + paymentId, category: 'payment', severity: 'critical', orderId: o.id, title: `Платёж ждёт подтверждения: заказ ${o.number}`, body: 'Платёж в статусе waiting_for_capture — подтвердите или отмените его в личном кабинете ЮKassa.' });
    await recompute(c, o.id, source);
    return true;
  });
  if (changed) await deliverSafe();
  return (await (await db()).query('SELECT * FROM mirazh_payments WHERE id=$1', [paymentId])).rows[0];
}

// ---------- Webhook ----------
async function webhook(req) {
  const cfg = cfgOrThrow();
  if (cfg.webhookSecret) {
    const got = String(req.query?.key || '');
    if (Buffer.byteLength(got) !== Buffer.byteLength(cfg.webhookSecret) || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(cfg.webhookSecret))) throw fail(403, 'forbidden');
  }
  if (cfg.webhookIpCheck && !yk.trustedSource(yk.clientIp(req))) throw fail(403, 'forbidden');
  const b = req.body || {};
  const event = String(b.event || ''), objectId = String(b.object?.id || '');
  if (b.type !== 'notification' || !/^(payment|refund)\.[a-z_.]+$/.test(event) || !/^[\w-]{10,64}$/.test(objectId)) throw fail(400, 'bad notification');
  const p = await db(), key = event + ':' + objectId;
  const prev = (await p.query('SELECT result FROM mirazh_webhooks WHERE id=$1', [key])).rows[0];
  if (prev?.result === 'done' || prev?.result === 'ignored') return { duplicate: true };
  if (!prev) await p.query('INSERT INTO mirazh_webhooks(id,event,object_id,result) VALUES($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING', [key, event, objectId, 'processing']);
  try {
    let result = 'ignored';
    if (event.startsWith('payment.')) {
      const row = (await p.query('SELECT id FROM mirazh_payments WHERE provider_payment_id=$1', [objectId])).rows[0];
      if (row) { await syncPayment(row.id, 'webhook'); result = 'done'; }
    } else {
      const row = (await p.query('SELECT id FROM mirazh_refunds WHERE provider_refund_id=$1', [objectId])).rows[0];
      if (row) { await syncRefund(row.id, 'webhook'); result = 'done'; }
    }
    await p.query('UPDATE mirazh_webhooks SET result=$2 WHERE id=$1', [key, result]);
    return { ok: true, result };
  } catch (e) {
    // A non-200 answer makes YooKassa repeat the notification later; processing is idempotent.
    await p.query("UPDATE mirazh_webhooks SET result='error' WHERE id=$1", [key]);
    throw e.status && e.status < 500 && e.status !== 409 ? e : fail(503, 'retry later');
  }
}

// ---------- Refunds ----------
function refundAmount(o, b, cfg) {
  if (b.items !== undefined || cfg.receipts === 'yookassa') {
    const list = b.full ? o.items.map((it, index) => ({ index, quantity: it.quantity })) : b.items;
    if (!Array.isArray(list) || !list.length) throw fail(400, 'Выберите позиции и количество для возврата (нужно для чека возврата)');
    const items = list.map(x => {
      const it = o.items[x.index];
      if (!it || !Number.isInteger(x.quantity) || x.quantity < 1 || x.quantity > it.quantity) throw fail(400, 'Некорректная позиция возврата');
      return { ...it, quantity: x.quantity };
    });
    return { amount: items.reduce((s, it) => s + it.price * it.quantity, 0), items };
  }
  if (b.full) return { amount: null, items: null };
  const amount = money(b.amount, 'Сумма возврата');
  if (amount < 100) throw fail(400, 'Минимальная сумма возврата 1 ₽');
  return { amount, items: null };
}
async function requestRefund(user, b) {
  const cfg = paymentConfig();
  const reason = String(b.reason || '').trim().slice(0, 250);
  if (reason.length < 3) throw fail(400, 'Укажите причину возврата');
  const result = await tx(async c => {
    const o = await lockOrder(c, b.orderId);
    if (!['paid', 'partially_refunded'].includes(o.status)) throw fail(409, 'Возврат возможен только по оплаченному заказу');
    if (user.role === 'owner' && b.confirm !== o.number) throw fail(400, 'Для подтверждения введите номер заказа');
    let { amount, items } = refundAmount(o, b, cfg);
    const held = (await c.query(`SELECT COALESCE(SUM(amount),0) AS s FROM mirazh_refunds WHERE order_id=$1 AND status IN ${REFUND_HELD}`, [o.id])).rows[0].s;
    const available = num(o.paid_amount) - num(held);
    if (amount === null) amount = available;
    if (amount <= 0 || amount > available) throw fail(409, `Сумма возврата превышает доступную (${rub(available)})`);
    const pays = (await c.query("SELECT * FROM mirazh_payments WHERE order_id=$1 AND status='succeeded' ORDER BY amount DESC", [o.id])).rows;
    let payment = null;
    for (const pay of pays) {
      const used = (await c.query(`SELECT COALESCE(SUM(amount),0) AS s FROM mirazh_refunds WHERE payment_id=$1 AND status IN ${REFUND_HELD}`, [pay.id])).rows[0].s;
      if (num(pay.amount) - num(used) >= amount) { payment = pay; break; }
    }
    if (!payment) throw fail(409, 'Сумма больше остатка одного платежа. Разделите возврат на части');
    const id = uuid(), status = user.role === 'owner' ? 'creating' : 'awaiting_approval';
    await c.query('INSERT INTO mirazh_refunds(id,order_id,payment_id,idempotence_key,amount,items,status,reason,requested_by,approved_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [id, o.id, payment.id, uuid(), amount, items ? JSON.stringify(items) : null, status, reason, user.id, user.role === 'owner' ? user.id : null]);
    await log(c, { orderId: o.id, entity: 'refund', entityId: id, to: status, source: 'crm', actor: user.id, detail: { amount, reason } });
    if (status === 'awaiting_approval') await notify(c, { key: 'refund-request:' + id, category: 'refund', severity: 'warning', orderId: o.id, title: `Запрос возврата по заказу ${o.number}`, body: `${rub(amount)}. Запросил: ${user.username}. Причина: ${reason}. Нужно ваше подтверждение в CRM.` });
    return { id, status, amount };
  });
  await deliverSafe();
  if (result.status === 'creating') return executeRefund(result.id);
  return result;
}
async function approveRefund(user, b) {
  await tx(async c => {
    const r = (await c.query('SELECT * FROM mirazh_refunds WHERE id=$1', [b.refundId])).rows[0];
    if (!r) throw fail(404, 'Возврат не найден');
    const o = await lockOrder(c, r.order_id);
    const row = (await c.query('SELECT * FROM mirazh_refunds WHERE id=$1 FOR UPDATE', [r.id])).rows[0];
    if (row.status !== 'awaiting_approval') throw fail(409, 'Запрос уже обработан');
    if (b.confirm !== o.number) throw fail(400, 'Для подтверждения введите номер заказа');
    if (b.approve === false) {
      await c.query("UPDATE mirazh_refunds SET status='rejected',approved_by=$2,error=$3,updated_at=now() WHERE id=$1", [row.id, user.id, String(b.comment || 'Отклонено владельцем').slice(0, 250)]);
      await log(c, { orderId: o.id, entity: 'refund', entityId: row.id, from: row.status, to: 'rejected', source: 'crm', actor: user.id });
      return;
    }
    await c.query("UPDATE mirazh_refunds SET status='creating',approved_by=$2,updated_at=now() WHERE id=$1", [row.id, user.id]);
    await log(c, { orderId: o.id, entity: 'refund', entityId: row.id, from: row.status, to: 'creating', source: 'crm', actor: user.id });
  });
  return b.approve === false ? { status: 'rejected' } : executeRefund(b.refundId);
}
async function executeRefund(refundId) {
  const p = await db();
  const r = (await p.query('SELECT * FROM mirazh_refunds WHERE id=$1', [refundId])).rows[0];
  if (!r || r.status !== 'creating') return r;
  const pay = (await p.query('SELECT * FROM mirazh_payments WHERE id=$1', [r.payment_id])).rows[0];
  const o = (await p.query('SELECT * FROM mirazh_orders WHERE id=$1', [r.order_id])).rows[0];
  if (pay.provider === 'manual') return finishRefund(r, { id: null, status: 'succeeded' }, 'crm');
  const cfg = cfgOrThrow();
  let remote;
  try {
    remote = await provider(cfg).createRefund({
      payment_id: pay.provider_payment_id, amount: yk.money(r.amount), description: `Возврат по заказу ${o.number}`.slice(0, 250),
      ...(cfg.receipts === 'yookassa' ? { receipt: yk.receipt(o, r.items || o.items, cfg) } : {})
    }, r.idempotence_key);
  } catch (e) {
    if (e.status && !(e instanceof yk.ProviderError)) throw e;
    if (e.retryable) { await systemAlert('yookassa-down', 'ЮKassa не отвечает', 'Возврат будет отправлен повторно с тем же ключом идемпотентности.'); return { id: r.id, status: 'creating', retry: true }; }
    await tx(async c => {
      await c.query("UPDATE mirazh_refunds SET status='failed',error=$2,updated_at=now() WHERE id=$1 AND status='creating'", [r.id, String(e.message).slice(0, 300)]);
      await log(c, { orderId: o.id, entity: 'refund', entityId: r.id, from: 'creating', to: 'failed', source: 'api', detail: { code: e.code } });
      await notify(c, { key: 'refund-error:' + r.id, category: 'refund', severity: 'critical', orderId: o.id, title: `Возврат по заказу ${o.number} не выполнен`, body: `ЮKassa: ${e.message} (${e.code}).` });
    });
    await deliverSafe();
    throw fail(502, 'ЮKassa отклонила возврат: ' + e.message);
  }
  if (yk.cents(remote.amount?.value) !== num(r.amount) || remote.payment_id !== pay.provider_payment_id) { await mismatch(o, null, remote); throw fail(409, 'Ответ ЮKassa по возврату не совпал'); }
  return finishRefund(r, remote, 'api');
}
async function finishRefund(r, remote, source) {
  await tx(async c => {
    const o = await lockOrder(c, r.order_id);
    const row = (await c.query('SELECT * FROM mirazh_refunds WHERE id=$1 FOR UPDATE', [r.id])).rows[0];
    const next = remote.status;
    if (!['pending', 'succeeded', 'canceled'].includes(next) || ['succeeded', 'canceled', 'failed', 'rejected'].includes(row.status)) return;
    await c.query('UPDATE mirazh_refunds SET status=$2,provider_refund_id=COALESCE(provider_refund_id,$3),error=$4,updated_at=now() WHERE id=$1', [r.id, next, remote.id, remote.cancellation_details?.reason || null]);
    if (next === row.status) return;
    await log(c, { orderId: o.id, entity: 'refund', entityId: r.id, from: row.status, to: next, source, detail: { provider_refund_id: remote.id } });
    if (next === 'succeeded') await notify(c, { key: 'refund-ok:' + r.id, category: 'refund', severity: 'info', orderId: o.id, title: `Возврат выполнен: заказ ${o.number}`, body: `${rub(r.amount)}. Причина: ${r.reason}.` });
    if (next === 'canceled') await notify(c, { key: 'refund-cancel:' + r.id, category: 'refund', severity: 'critical', orderId: o.id, title: `Возврат отменён ЮKassa: заказ ${o.number}`, body: `${rub(r.amount)}. Причина: ${remote.cancellation_details?.reason || 'не указана'}.` });
    await recompute(c, o.id, source);
  });
  await deliverSafe();
  return (await (await db()).query('SELECT id,status,amount FROM mirazh_refunds WHERE id=$1', [r.id])).rows[0];
}
async function syncRefund(refundId, source) {
  const cfg = cfgOrThrow();
  const r = (await (await db()).query('SELECT * FROM mirazh_refunds WHERE id=$1', [refundId])).rows[0];
  if (!r?.provider_refund_id) return r;
  const remote = await provider(cfg).getRefund(r.provider_refund_id);
  if (yk.cents(remote.amount?.value) !== num(r.amount)) throw fail(409, 'Сумма возврата не совпала');
  return finishRefund(r, remote, source);
}

// ---------- Manual confirmation (cash / bank transfer outside YooKassa) ----------
async function manualConfirm(user, b) {
  const method = ['cash', 'bank_transfer'].includes(b.method) ? b.method : null;
  if (!method) throw fail(400, 'Выберите: наличные или банковский перевод');
  await tx(async c => {
    const o = await lockOrder(c, b.orderId);
    if (b.confirm !== o.number) throw fail(400, 'Для подтверждения введите номер заказа');
    if (!['awaiting_payment', 'pending'].includes(o.status)) throw fail(409, 'Заказ не ожидает оплаты');
    if ((await c.query(`SELECT 1 FROM mirazh_payments WHERE order_id=$1 AND status IN ${ACTIVE}`, [o.id])).rows.length) throw fail(409, 'Есть незавершённая онлайн-оплата. Дождитесь её результата, чтобы избежать двойной оплаты');
    const id = uuid(), amount = num(o.amount) - num(o.paid_amount);
    await c.query("INSERT INTO mirazh_payments(id,order_id,provider,idempotence_key,amount,status,method,test,created_by,paid_at,error) VALUES($1,$2,'manual',$3,$4,'succeeded',$5,false,$6,now(),$7)",
      [id, o.id, 'manual:' + o.id, amount, method, user.id, String(b.note || '').slice(0, 250) || null]);
    await log(c, { orderId: o.id, entity: 'payment', entityId: id, to: 'succeeded', source: 'crm', actor: user.id, detail: { manual: true, method, note: b.note } });
    await notify(c, { key: 'manual:' + o.id, category: 'payment', severity: 'warning', orderId: o.id, title: `Заказ ${o.number} подтверждён вручную`, body: `${rub(amount)} · ${method === 'cash' ? 'наличные' : 'банковский перевод'}. Подтвердил: ${user.username}.` });
    await recompute(c, o.id, 'crm', user.id);
  }).catch(e => { if (e.code === '23505') throw fail(409, 'Ручное подтверждение уже выполнено'); throw e; });
  await deliverSafe();
}

// ---------- CRM reads ----------
function maskCustomer(c, role) {
  if (role !== 'viewer') return c || {};
  return { email: c?.email ? c.email.replace(/^(.).*(@.*)$/, '$1***$2') : undefined, phone: c?.phone ? '***' + c.phone.slice(-2) : undefined };
}
function period(q) {
  const from = q.from ? new Date(q.from) : new Date(Date.now() - 30 * 86400000), to = q.to ? new Date(new Date(q.to).getTime() + 86399999) : new Date();
  if (isNaN(from) || isNaN(to) || from > to) throw fail(400, 'Некорректный период');
  return { from, to };
}
async function listOrders(user, q = {}) {
  const p = await db(), args = [], where = [];
  if (q.status) { args.push(q.status); where.push(`o.status=$${args.length}`); }
  if (q.q) { args.push('%' + String(q.q).toLowerCase().slice(0, 64) + '%'); where.push(`(lower(o.number) LIKE $${args.length} OR lower(o.description) LIKE $${args.length})`); }
  if (q.from || q.to) { const { from, to } = period(q); args.push(from, to); where.push(`o.created_at BETWEEN $${args.length - 1} AND $${args.length}`); }
  const rows = (await p.query(`SELECT * FROM mirazh_orders o ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.created_at DESC LIMIT 200`, args)).rows;
  return rows.map(o => ({ id: o.id, number: o.number, status: o.status, amount: num(o.amount), paid: num(o.paid_amount), refunded: num(o.refunded_amount), description: o.description, created_at: o.created_at, expires_at: o.expires_at, last_error: o.last_error }));
}
async function listPayments(user, q = {}) {
  const p = await db(), args = [], where = [];
  if (q.status) { args.push(q.status); where.push(`p.status=$${args.length}`); }
  if (q.method) { args.push(q.method); where.push(`p.method=$${args.length}`); }
  if (q.q) { args.push('%' + String(q.q).toLowerCase().slice(0, 64) + '%'); where.push(`(lower(o.number) LIKE $${args.length} OR lower(COALESCE(p.provider_payment_id,'')) LIKE $${args.length})`); }
  if (q.from || q.to) { const { from, to } = period(q); args.push(from, to); where.push(`p.created_at BETWEEN $${args.length - 1} AND $${args.length}`); }
  const rows = (await p.query(`SELECT p.*, o.number FROM mirazh_payments p JOIN mirazh_orders o ON o.id=p.order_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.created_at DESC LIMIT 300`, args)).rows;
  return rows.map(r => ({ id: r.id, order_id: r.order_id, number: r.number, provider: r.provider, provider_payment_id: r.provider_payment_id, amount: num(r.amount), status: r.status, method: r.method || r.requested_method, test: r.test, fee: r.fee === null ? null : num(r.fee), created_at: r.created_at, paid_at: r.paid_at, error: r.error, cancel_reason: r.cancel_reason }));
}
async function orderDetails(user, id) {
  const p = await db();
  const o = (await p.query('SELECT * FROM mirazh_orders WHERE id=$1', [id])).rows[0];
  if (!o) throw fail(404, 'Заказ не найден');
  const { access_hash, ...order } = o;
  return {
    order: { ...order, amount: num(o.amount), paid_amount: num(o.paid_amount), refunded_amount: num(o.refunded_amount), customer: maskCustomer(o.customer, user.role) },
    payments: (await p.query('SELECT id,provider,provider_payment_id,amount,status,method,requested_method,test,fee,income_amount,cancel_reason,error,created_at,paid_at FROM mirazh_payments WHERE order_id=$1 ORDER BY created_at', [id])).rows,
    refunds: (await p.query('SELECT id,payment_id,provider_refund_id,amount,items,status,reason,error,requested_by,approved_by,created_at,updated_at FROM mirazh_refunds WHERE order_id=$1 ORDER BY created_at', [id])).rows,
    history: (await p.query('SELECT entity,entity_id,from_status,to_status,source,actor,detail,created_at FROM mirazh_payment_log WHERE order_id=$1 ORDER BY created_at', [id])).rows
  };
}
async function refundRequests() {
  return (await (await db()).query("SELECT r.id,r.amount,r.reason,r.requested_by,r.created_at,o.number,o.id AS order_id FROM mirazh_refunds r JOIN mirazh_orders o ON o.id=r.order_id WHERE r.status='awaiting_approval' ORDER BY r.created_at")).rows;
}
async function analytics(q = {}) {
  const p = await db(), { from, to } = period(q);
  const methods = (await p.query("SELECT COALESCE(method,'unknown') AS method, provider, COUNT(*) AS n, SUM(amount) AS s, SUM(fee) AS fee, COUNT(fee) AS fee_n FROM mirazh_payments WHERE status='succeeded' AND paid_at BETWEEN $1 AND $2 GROUP BY method, provider", [from, to])).rows;
  const orders = (await p.query("SELECT COUNT(DISTINCT order_id) AS n FROM mirazh_payments WHERE status='succeeded' AND paid_at BETWEEN $1 AND $2", [from, to])).rows[0];
  const refunds = (await p.query("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS s FROM mirazh_refunds WHERE status='succeeded' AND updated_at BETWEEN $1 AND $2", [from, to])).rows[0];
  const total = (await p.query("SELECT COALESCE(SUM(amount),0) AS s FROM mirazh_payments WHERE status='succeeded'")).rows[0];
  const totalRefunds = (await p.query("SELECT COALESCE(SUM(amount),0) AS s FROM mirazh_refunds WHERE status='succeeded'")).rows[0];
  const unpaid = (await p.query("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS s FROM mirazh_orders WHERE status IN ('awaiting_approval','awaiting_payment','pending')")).rows[0];
  const failed = (await p.query("SELECT COUNT(*) AS n FROM mirazh_payments WHERE status IN ('canceled','failed') AND created_at BETWEEN $1 AND $2", [from, to])).rows[0];
  const gross = methods.reduce((s, m) => s + num(m.s), 0), count = methods.reduce((s, m) => s + num(m.n), 0);
  const feeKnown = methods.reduce((s, m) => s + num(m.fee_n), 0);
  return {
    period: { from, to }, gross, refunds: num(refunds.s), refundCount: num(refunds.n), net: gross - num(refunds.s), successCount: count, paidOrders: num(orders.n),
    averageCheck: num(orders.n) ? Math.round(gross / num(orders.n)) : 0, failedCount: num(failed.n),
    fees: methods.reduce((s, m) => s + num(m.fee), 0), feesKnownFor: feeKnown, feesComplete: feeKnown === methods.filter(m => m.provider !== 'manual').reduce((s, m) => s + num(m.n), 0),
    totalRevenue: num(total.s) - num(totalRefunds.s), unpaidCount: num(unpaid.n), unpaidAmount: num(unpaid.s),
    methods: methods.map(m => ({ method: m.method, label: METHOD_LABELS[m.method] || ({ cash: 'Наличные (вручную)', bank_transfer: 'Перевод (вручную)' })[m.method] || m.method, count: num(m.n), amount: num(m.s), fee: m.fee === null ? null : num(m.fee) }))
  };
}
// Deterministic consistency checks; the AI assistant may only describe these, never act on them.
async function anomalies() {
  const p = await db(), out = [];
  for (const o of (await p.query('SELECT id,number,amount,paid_amount,refunded_amount FROM mirazh_orders WHERE paid_amount > amount OR refunded_amount > paid_amount')).rows) out.push({ severity: 'critical', orderId: o.id, text: `Заказ ${o.number}: оплачено ${rub(o.paid_amount)}, возвращено ${rub(o.refunded_amount)} при сумме ${rub(o.amount)}` });
  for (const r of (await p.query("SELECT p.id,o.number,p.status FROM mirazh_payments p JOIN mirazh_orders o ON o.id=p.order_id WHERE p.status IN ('creating','pending','waiting_for_capture') AND p.created_at < $1", [new Date(Date.now() - 86400000)])).rows) out.push({ severity: 'warning', text: `Платёж по заказу ${r.number} более суток в статусе ${r.status}` });
  for (const r of (await p.query("SELECT r.id,o.number,r.status FROM mirazh_refunds r JOIN mirazh_orders o ON o.id=r.order_id WHERE r.status IN ('creating','pending','awaiting_approval') AND r.created_at < $1", [new Date(Date.now() - 86400000)])).rows) out.push({ severity: 'warning', text: `Возврат по заказу ${r.number} более суток в статусе ${r.status}` });
  const live = paymentConfig().mode === 'live';
  for (const r of (await p.query("SELECT o.number FROM mirazh_payments p JOIN mirazh_orders o ON o.id=p.order_id WHERE p.status='succeeded' AND p.test=$1 AND p.provider='yookassa'", [live])).rows) out.push({ severity: 'warning', text: `Заказ ${r.number}: платёж ${live ? 'тестовый в рабочем режиме' : 'боевой в тестовом режиме'}` });
  for (const o of (await p.query("SELECT o.id,o.number,o.paid_amount,COALESCE(SUM(p.amount),0) AS s FROM mirazh_orders o LEFT JOIN mirazh_payments p ON p.order_id=o.id AND p.status='succeeded' GROUP BY o.id,o.number,o.paid_amount")).rows) if (num(o.s) !== num(o.paid_amount)) out.push({ severity: 'critical', orderId: o.id, text: `Заказ ${o.number}: сумма платежей не совпадает с суммой оплаты в заказе` });
  return out;
}

// ---------- Background: reconciliation, reminders, reports ----------
async function reconcile() {
  const cfg = paymentConfig(), p = await db(), result = { payments: 0, refunds: 0, errors: 0 };
  if (!cfg.ready) return result;
  const old = new Date(Date.now() - 2 * 60000);
  for (const r of (await p.query(`SELECT * FROM mirazh_payments WHERE provider='yookassa' AND status IN ${ACTIVE} AND updated_at < $1 ORDER BY created_at LIMIT 50`, [old])).rows) {
    try {
      if (r.status === 'creating') {
        if (Date.now() - new Date(r.created_at).getTime() > 23 * 3600000) { await p.query("UPDATE mirazh_payments SET status='failed',error='Не создан за 23 часа',updated_at=now() WHERE id=$1 AND status='creating'", [r.id]); await tx(c => recompute(c, r.order_id, 'reconcile')); }
        else { const o = (await p.query('SELECT * FROM mirazh_orders WHERE id=$1', [r.order_id])).rows[0]; await submitPayment(o, r, cfg).catch(() => {}); }
      } else await syncPayment(r.id, 'reconcile');
      result.payments++;
    } catch { result.errors++; }
  }
  for (const r of (await p.query("SELECT * FROM mirazh_refunds WHERE status IN ('creating','pending') AND updated_at < $1 LIMIT 50", [old])).rows) {
    try {
      if (r.status === 'creating') {
        if (Date.now() - new Date(r.created_at).getTime() > 23 * 3600000) { await p.query("UPDATE mirazh_refunds SET status='failed',error='ЮKassa недоступна более 23 часов',updated_at=now() WHERE id=$1", [r.id]); await notify(p, { key: 'refund-stale:' + r.id, category: 'refund', severity: 'critical', orderId: r.order_id, title: 'Возврат не отправлен', body: 'ЮKassa была недоступна. Создайте возврат заново.' }); }
        else await executeRefund(r.id);
      } else await syncRefund(r.id, 'reconcile');
      result.refunds++;
    } catch { result.errors++; }
  }
  return result;
}
async function reminders() {
  const p = await db(), day = new Date().toISOString().slice(0, 10);
  const approvals = (await p.query("SELECT COUNT(*) AS n FROM mirazh_orders WHERE status='awaiting_approval'")).rows[0];
  const refunds = (await p.query("SELECT COUNT(*) AS n FROM mirazh_refunds WHERE status='awaiting_approval'")).rows[0];
  const stale = (await p.query("SELECT COUNT(*) AS n FROM mirazh_orders WHERE status IN ('awaiting_payment','pending') AND created_at < $1 AND expires_at > now()", [new Date(Date.now() - 3 * 86400000)])).rows[0];
  const parts = [];
  if (num(approvals.n)) parts.push(`заказов ждут подтверждения цены: ${num(approvals.n)}`);
  if (num(refunds.n)) parts.push(`запросов возврата: ${num(refunds.n)}`);
  if (num(stale.n)) parts.push(`заказов без оплаты более 3 дней: ${num(stale.n)}`);
  const issues = await anomalies();
  if (issues.length) parts.push(`расхождений: ${issues.length} (${issues.slice(0, 3).map(i => i.text).join('; ')})`);
  if (parts.length) await notify(p, { key: 'reminder:' + day, category: 'reminder', severity: issues.some(i => i.severity === 'critical') ? 'critical' : 'warning', title: 'Требует внимания', body: parts.join('\n') });
}
async function reports(now = new Date()) {
  const p = await db(), { preferences } = require('../notify.cjs'), prefs = await preferences(p);
  const y = new Date(now.getTime() - 86400000), iso = d => d.toISOString().slice(0, 10);
  const jobs = [];
  if (prefs.reports.daily) jobs.push(['daily', 'за вчера', iso(y), iso(y)]);
  if (prefs.reports.weekly && now.getUTCDay() === 1) jobs.push(['weekly', 'за неделю', iso(new Date(now.getTime() - 7 * 86400000)), iso(y)]);
  if (prefs.reports.monthly && now.getUTCDate() === 1) jobs.push(['monthly', 'за месяц', iso(new Date(Date.UTC(y.getUTCFullYear(), y.getUTCMonth(), 1))), iso(y)]);
  for (const [kind, label, from, to] of jobs) {
    const a = await analytics({ from, to });
    await notify(p, { key: `report:${kind}:${to}`, category: 'report', severity: 'info', title: `Отчёт по продажам ${label} (${from === to ? from : from + ' — ' + to})`,
      body: `Выручка: ${rub(a.gross)}\nВозвраты: ${rub(a.refunds)}\nЧистая выручка: ${rub(a.net)}\nУспешных платежей: ${a.successCount}, средний чек ${rub(a.averageCheck)}\nНеуспешных попыток: ${a.failedCount}\nНеоплаченных заказов: ${a.unpaidCount} на ${rub(a.unpaidAmount)}` });
  }
}
async function systemAlert(kind, title, body) {
  try { const hour = new Date().toISOString().slice(0, 13); await notify(await db(), { key: `system:${kind}:${hour}`, category: 'system', severity: 'critical', title, body }); await deliverSafe(); } catch {}
}
async function deliverSafe() { try { await deliver(await db()); } catch {} }

module.exports = {
  createOrder, approveOrder, reissueLink, cancelOrder, customerStatus, startPayment, syncPayment, webhook,
  requestRefund, approveRefund, executeRefund, syncRefund, manualConfirm, listOrders, listPayments, orderDetails, refundRequests,
  analytics, anomalies, reconcile, reminders, reports, validateOrderInput, deliverSafe, rub
};
