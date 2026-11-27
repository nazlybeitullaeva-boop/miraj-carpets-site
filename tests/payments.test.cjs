// End-to-end payment tests against an in-memory PostgreSQL and a simulated YooKassa test shop.
// No real network calls and no real charges are made.
const test = require('node:test'), assert = require('node:assert/strict'); const { newDb } = require('pg-mem');
Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: 'postgres://unit-test', OWNER_API_TOKEN: 'unit-owner', PRICES_APPROVED: 'true', PAYMENT_MODE: 'test',
  YOOKASSA_SHOP_ID: '123456', YOOKASSA_SECRET_KEY: 'test_secret', YOOKASSA_METHODS: 'bank_card,sbp', TELEGRAM_BOT_TOKEN: 'tg', TELEGRAM_CHAT_ID: '1', CRON_SECRET: 'cron-secret', RECEIPTS_MODE: 'off' });
delete process.env.VERCEL; delete process.env.TRUST_PROXY;
// pg-mem returns stale rows from secondary indexes after ROLLBACK; real PostgreSQL keeps them (they only speed up lookups).
const schemaPath = require.resolve('../lib/schema.cjs');
require.cache[schemaPath] = { id: schemaPath, filename: schemaPath, loaded: true, exports: require(schemaPath).replace(/^CREATE INDEX IF NOT EXISTS mirazh_(payments|refunds|payment_log)_order.*$/gm, '') };
global.__mirazhTestPool = new (newDb().adapters.createPg().Pool)();
const origin = 'https://uzor-doma.vercel.app';

// ---- Simulated YooKassa API ----
const yk = { payments: new Map(), byKey: new Map(), refunds: new Map(), refundKeys: new Map(), requests: [], telegram: [], down: 0, override: null, n: 0 };
global.fetch = async (url, init = {}) => {
  const u = new URL(url), body = init.body ? JSON.parse(init.body) : null, key = init.headers?.['Idempotence-Key'];
  const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
  if (u.host === 'api.telegram.org') { yk.telegram.push(body.text); return reply(200, { ok: true }); }
  yk.requests.push({ method: init.method, path: u.pathname, body, key });
  if (yk.down > 0) { yk.down--; throw new TypeError('fetch failed'); }
  assert.match(init.headers.Authorization, /^Basic /);
  if (init.method === 'POST' && u.pathname === '/v3/payments') {
    if (yk.byKey.has(key)) return reply(200, yk.payments.get(yk.byKey.get(key)));
    const id = '2f' + String(++yk.n).padStart(10, '0') + '-000f-5000-9000-1b68e7b15f3f';
    const p = { id, status: 'pending', paid: false, amount: body.amount, metadata: body.metadata, test: true, recipient: { account_id: '123456' }, payment_method: body.payment_method_data ? { type: body.payment_method_data.type } : undefined, confirmation: { type: 'redirect', confirmation_url: 'https://yoomoney.ru/checkout/payments/v2/contract?orderId=' + id }, _request: body };
    if (yk.override) Object.assign(p, yk.override);
    yk.payments.set(id, p); yk.byKey.set(key, id); return reply(200, p);
  }
  if (init.method === 'GET' && u.pathname.startsWith('/v3/payments/')) { const p = yk.payments.get(decodeURIComponent(u.pathname.split('/').pop())); return p ? reply(200, p) : reply(404, { code: 'not_found', description: 'not found' }); }
  if (init.method === 'POST' && u.pathname === '/v3/refunds') {
    if (yk.refundKeys.has(key)) return reply(200, yk.refunds.get(yk.refundKeys.get(key)));
    const id = 'rf' + String(++yk.n).padStart(10, '0') + '-0015-5000-8000-1b68e7b15f3f';
    const r = { id, payment_id: body.payment_id, status: 'succeeded', amount: body.amount, _request: body };
    yk.refunds.set(id, r); yk.refundKeys.set(key, id); return reply(200, r);
  }
  if (init.method === 'GET' && u.pathname.startsWith('/v3/refunds/')) return reply(200, yk.refunds.get(u.pathname.split('/').pop()));
  return reply(404, {});
};
const succeed = (id, method = 'bank_card') => Object.assign(yk.payments.get(id), { status: 'succeeded', paid: true, payment_method: { type: method }, captured_at: new Date().toISOString(), income_amount: { value: (Number(yk.payments.get(id).amount.value) * 0.965).toFixed(2), currency: 'RUB' } });

async function call(handler, { body, headers = {}, method = 'POST', query = {} } = {}) {
  let status = 200, data, raw; const out = {};
  const res = { setHeader(k, v) { out[k] = v; }, status(c) { status = c; return this; }, json(v) { data = v; return this; }, send(v) { raw = v; return this; } };
  await handler({ method, body, query, headers: { origin, 'x-requested-with': 'Mirazh', ...headers }, socket: { remoteAddress: headers['x-test-ip'] || '127.0.0.1' } }, res);
  return { status, data, raw, headers: out };
}
const payment = require('../api/payment'), finance = require('../api/finance'), auth = require('../api/auth');
const owner = { authorization: 'Bearer unit-owner' };
const hook = (event, id, ip = '185.71.76.10') => call(payment, { query: { hook: 'yookassa' }, headers: { 'x-test-ip': ip }, body: { type: 'notification', event, object: { id, status: 'succeeded' } } });
const pay = (ref, method = 'bank_card') => call(payment, { body: { action: 'pay', ref, method } });
const status = (ref, refresh = true) => call(payment, { body: { action: 'status', ref, refresh } });
const lastPaymentId = () => [...yk.payments.keys()].pop();
const ref = url => url.split('#')[1];
let ownerCookie, editorCookie, viewerCookie;
async function newOrder(headers = owner, extra = {}) {
  const r = await call(finance, { headers, body: { action: 'create-order', items: [{ name: 'Ковёр 2×3', quantity: 1, price: 25000 }, { name: 'Подушка', quantity: 2, price: 1500.5 }], delivery: 990, customer: { email: 'buyer@example.com', phone: '8 (900) 000-00-00' }, ...extra } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data;
}

test('accounts for roles', async () => {
  for (const [username, role] of [['owner', 'owner'], ['editor', 'editor'], ['viewer', 'viewer']]) {
    let r = await call(auth, { headers: owner, body: { action: 'create-user', username, password: 'Strong password ' + role, role } }); assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call(auth, { body: { action: 'login', username, password: 'Strong password ' + role } }); assert.equal(r.status, 200);
    const c = r.headers['Set-Cookie'].split(';')[0]; if (role === 'owner') ownerCookie = c; else if (role === 'editor') editorCookie = c; else viewerCookie = c;
  }
});

test('successful payment: server total, double click, return is not proof, webhook verified via API, duplicate webhook', async () => {
  const o = await newOrder({ cookie: ownerCookie });
  assert.equal(o.amount, 2500000 + 300100 + 99000);
  let r = await status(ref(o.paymentUrl)); assert.equal(r.data.amount, o.amount); assert.deepEqual(r.data.methods.map(m => m.id), ['bank_card', 'sbp', 'any']); assert.equal(r.data.test, true);
  r = await call(payment, { body: { action: 'pay', ref: ref(o.paymentUrl), method: 'bank_card', amount: 1, price: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.confirmationUrl, /^https:\/\/yoomoney\.ru\//);
  const sent = yk.requests.at(-1); assert.equal(sent.body.amount.value, '28991.00'); assert.equal(sent.body.payment_method_data.type, 'bank_card'); assert.equal(sent.body.capture, true); assert.ok(sent.key);
  const again = await pay(ref(o.paymentUrl)); assert.equal(again.data.confirmationUrl, r.data.confirmationUrl);
  assert.equal(yk.payments.size, 1, 'repeat click must not create a second payment');
  r = await status(ref(o.paymentUrl)); assert.equal(r.data.status, 'pending', 'returning to the site does not mark the order paid');
  r = await hook('payment.succeeded', lastPaymentId(), '8.8.8.8'); assert.equal(r.status, 403, 'untrusted source refused');
  r = await hook('payment.succeeded', lastPaymentId()); assert.equal(r.status, 200); r = await status(ref(o.paymentUrl), false); assert.equal(r.data.status, 'pending', 'forged webhook body is ignored: API still says pending');
  succeed(lastPaymentId());
  await global.__mirazhTestPool.query("DELETE FROM mirazh_webhooks"); // allow re-delivery of the same event in this scenario
  r = await hook('payment.succeeded', lastPaymentId()); assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await status(ref(o.paymentUrl), false); assert.equal(r.data.status, 'paid');
  r = await hook('payment.succeeded', lastPaymentId()); assert.equal(r.data.duplicate, true);
  r = await pay(ref(o.paymentUrl)); assert.equal(r.status, 409, 'paid order cannot be paid again');
  r = await call(finance, { method: 'GET', headers: { cookie: ownerCookie } }); assert.equal(r.data.analytics.gross, o.amount); assert.equal(r.data.analytics.successCount, 1);
  assert.equal(r.data.analytics.fees, o.amount - Math.round(Number(yk.payments.get(lastPaymentId()).income_amount.value) * 100), 'fee = amount − income_amount from YooKassa'); assert.equal(r.data.analytics.feesComplete, true);
  assert.ok(yk.telegram.some(t => t.includes('Оплата получена')));
  assert.ok(yk.telegram.every(t => !t.includes('buyer@example.com') && !t.includes('79000000000')), 'no personal data in Telegram');
});

test('failed payment, retry with another method, cancellation reason shown', async () => {
  const o = await newOrder();
  let r = await pay(ref(o.paymentUrl)); const first = lastPaymentId();
  Object.assign(yk.payments.get(first), { status: 'canceled', cancellation_details: { party: 'payment_network', reason: 'insufficient_funds' } });
  r = await hook('payment.canceled', first); assert.equal(r.status, 200);
  r = await status(ref(o.paymentUrl), false); assert.equal(r.data.status, 'awaiting_payment'); assert.equal(r.data.payment.reason, 'Недостаточно средств');
  r = await pay(ref(o.paymentUrl), 'sbp'); assert.equal(r.status, 200); const second = lastPaymentId(); assert.notEqual(second, first);
  assert.notEqual(yk.requests.filter(x => x.path === '/v3/payments' && x.method === 'POST').at(-1).key, yk.requests.filter(x => x.path === '/v3/payments' && x.method === 'POST').at(-2).key);
  succeed(second, 'sbp'); r = await status(ref(o.paymentUrl)); assert.equal(r.data.status, 'paid');
  r = await call(finance, { method: 'GET', headers: { cookie: ownerCookie } }); assert.ok(r.data.analytics.methods.some(m => m.method === 'sbp' && m.count === 1));
});

test('network failure keeps the same Idempotence-Key and never duplicates the payment', async () => {
  const o = await newOrder(); const before = yk.payments.size;
  yk.down = 3; let r = await pay(ref(o.paymentUrl)); assert.equal(r.status, 503);
  r = await pay(ref(o.paymentUrl)); assert.equal(r.status, 200, JSON.stringify(r.data));
  const keys = yk.requests.filter(x => x.path === '/v3/payments' && x.method === 'POST').slice(-4).map(x => x.key);
  assert.equal(new Set(keys).size, 1); assert.equal(yk.payments.size, before + 1);
});

test('tampered provider response (amount or mode) is rejected and reported', async () => {
  const o = await newOrder();
  yk.override = { amount: { value: '1.00', currency: 'RUB' } }; let r = await pay(ref(o.paymentUrl)); yk.override = null;
  assert.equal(r.status, 409); r = await status(ref(o.paymentUrl), false); assert.notEqual(r.data.status, 'paid');
  const o2 = await newOrder(); yk.override = { test: false }; r = await pay(ref(o2.paymentUrl)); yk.override = null; assert.equal(r.status, 409);
  r = await call(finance, { method: 'GET', headers: { cookie: ownerCookie }, query: { view: 'notifications' } });
  assert.ok(r.data.notifications.some(n => n.severity === 'critical' && n.title.startsWith('Расхождение')));
  r = await call(payment, { body: { action: 'pay', ref: o.paymentUrl.split('#')[1].slice(0, -2) + 'xx' } }); assert.equal(r.status, 404, 'wrong link token');
});

test('refunds: staff request, owner approval with password, partial, over-refund, full, idempotent', async () => {
  const o = await newOrder(); const pr = await pay(ref(o.paymentUrl)); assert.equal(pr.status, 200, JSON.stringify(pr.data)); succeed(lastPaymentId()); const st = await status(ref(o.paymentUrl)); assert.equal(st.data.status, 'paid', JSON.stringify(st.data));
  let r = await call(finance, { headers: { cookie: editorCookie }, body: { action: 'refund', orderId: o.id, amount: 1000, reason: 'Брак' } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'awaiting_approval'); const reqId = r.data.id;
  assert.equal(yk.refunds.size, 0, 'staff refund does not move money');
  r = await call(finance, { headers: { cookie: editorCookie }, body: { action: 'approve-refund', refundId: reqId, confirm: o.number, password: 'x' } }); assert.equal(r.status, 403);
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'approve-refund', refundId: reqId, confirm: o.number, password: 'wrong' } }); assert.equal(r.status, 401);
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'approve-refund', refundId: reqId, confirm: 'WRONG', password: 'Strong password owner' } }); assert.equal(r.status, 400);
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'approve-refund', refundId: reqId, confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'succeeded');
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'approve-refund', refundId: reqId, confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 409, 'approval is processed once');
  r = await call(finance, { method: 'GET', headers: { cookie: ownerCookie }, query: { view: 'order', id: o.id } }); assert.equal(r.data.order.status, 'partially_refunded'); assert.equal(r.data.order.refunded_amount, 100000);
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'refund', orderId: o.id, amount: 1000000, reason: 'Ошибка', confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 409, 'over-refund refused');
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'refund', orderId: o.id, full: true, reason: 'Отказ от заказа', confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call(finance, { method: 'GET', headers: { cookie: ownerCookie }, query: { view: 'order', id: o.id } }); assert.equal(r.data.order.status, 'refunded'); assert.equal(r.data.order.refunded_amount, o.amount);
  assert.ok(r.data.history.some(h => h.entity === 'refund' && h.to_status === 'succeeded'));
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'refund', orderId: o.id, amount: 1, reason: 'Ещё', confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 409);
  const refundCalls = yk.requests.filter(x => x.path === '/v3/refunds'); assert.equal(new Set(refundCalls.map(x => x.key)).size, refundCalls.length);
  r = await hook('refund.succeeded', [...yk.refunds.keys()][0]); assert.equal(r.status, 200, 'repeat refund webhook is harmless');
  r = await call(finance, { method: 'GET', headers: { cookie: ownerCookie }, query: { view: 'order', id: o.id } }); assert.equal(r.data.order.refunded_amount, o.amount, 'no double refund accounting');
});

test('roles: staff orders need owner approval, viewer is read-only with masked contacts', async () => {
  const o = await newOrder({ cookie: editorCookie }); assert.equal(o.status, 'awaiting_approval');
  let r = await pay(ref(o.paymentUrl)); assert.equal(r.status, 409, 'price set by staff cannot be paid before approval');
  r = await call(finance, { headers: { cookie: editorCookie }, body: { action: 'approve-order', orderId: o.id, password: 'Strong password editor' } }); assert.equal(r.status, 403);
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'approve-order', orderId: o.id, password: 'Strong password owner' } }); assert.equal(r.status, 200);
  r = await pay(ref(o.paymentUrl)); assert.equal(r.status, 200);
  r = await call(finance, { headers: { cookie: viewerCookie }, body: { action: 'create-order', items: [{ name: 'x', quantity: 1, price: 10 }] } }); assert.equal(r.status, 403);
  r = await call(finance, { method: 'GET', headers: { cookie: viewerCookie }, query: { view: 'order', id: o.id } }); assert.equal(r.data.order.customer.email, 'b***@example.com'); assert.ok(!('access_hash' in r.data.order));
  r = await call(finance, { method: 'GET', headers: { cookie: viewerCookie }, query: { view: 'export' } }); assert.equal(r.status, 403);
  r = await call(finance, { method: 'GET', headers: { cookie: editorCookie } }); assert.deepEqual(r.data.config.problems, []);
  r = await call(finance, { headers: { cookie: ownerCookie, origin: 'https://evil.example' }, body: { action: 'run-jobs' } }); assert.equal(r.status, 403, 'CSRF protection');
});

test('manual confirmation is blocked while an online payment is pending', async () => {
  const o = await newOrder(); await pay(ref(o.paymentUrl));
  let r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'manual-confirm', orderId: o.id, method: 'cash', confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 409);
  Object.assign(yk.payments.get(lastPaymentId()), { status: 'canceled', cancellation_details: { party: 'yoo_money', reason: 'expired_on_confirmation' } });
  await status(ref(o.paymentUrl));
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'manual-confirm', orderId: o.id, method: 'cash', confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'manual-confirm', orderId: o.id, method: 'cash', confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 409);
});

test('analytics never double counts and anomalies are clean; scheduled jobs require secret; CSV is injection-safe', async () => {
  let r = await call(finance, { method: 'GET', headers: { cookie: ownerCookie } });
  const rows = (await global.__mirazhTestPool.query("SELECT SUM(amount) AS s FROM mirazh_payments WHERE status='succeeded'")).rows[0];
  const refunds = (await global.__mirazhTestPool.query("SELECT SUM(amount) AS s FROM mirazh_refunds WHERE status='succeeded'")).rows[0];
  assert.equal(r.data.analytics.gross, Number(rows.s)); assert.equal(r.data.analytics.net, Number(rows.s) - Number(refunds.s));
  assert.deepEqual(r.data.anomalies.filter(x => x.severity === 'critical'), []);
  r = await call(finance, { method: 'GET', query: { cron: '1' }, headers: { authorization: 'Bearer wrong' } }); assert.equal(r.status, 401);
  r = await call(finance, { method: 'GET', query: { cron: '1' }, headers: { authorization: 'Bearer cron-secret' } }); assert.equal(r.status, 200, JSON.stringify(r.data));
  await newOrder({ cookie: ownerCookie }, { description: '=HYPERLINK("http://x")' });
  r = await call(finance, { method: 'GET', headers: { cookie: ownerCookie }, query: { view: 'export' } }); assert.equal(r.status, 200); assert.match(r.raw, /^﻿Дата;Заказ/);
  r = await call(finance, { headers: { cookie: viewerCookie }, body: { action: 'ai-summary' } }); assert.equal(r.status, 200); assert.equal(r.data.readOnly, true); assert.match(r.data.text, /Выручка/);
});

test('receipts (54-FZ) are sent only with explicit tax settings; refunds then need items', async () => {
  const { paymentConfig } = require('../lib/payments/config.cjs');
  assert.equal(paymentConfig({ ...process.env, RECEIPTS_MODE: 'yookassa' }).ready, false, 'no invented VAT code');
  Object.assign(process.env, { RECEIPTS_MODE: 'yookassa', YOOKASSA_VAT_CODE: '1', YOOKASSA_RECEIPT_PAYMENT_MODE: 'full_prepayment' });
  try {
    const o = await newOrder(); await pay(ref(o.paymentUrl));
    const receipt = yk.requests.at(-1).body.receipt; assert.equal(receipt.customer.email, 'buyer@example.com'); assert.equal(receipt.items.length, 3);
    assert.equal(receipt.items[2].payment_subject, 'service'); assert.equal(receipt.items[0].vat_code, 1);
    succeed(lastPaymentId()); await status(ref(o.paymentUrl));
    let r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'refund', orderId: o.id, amount: 100, reason: 'Брак', confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 400);
    r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'refund', orderId: o.id, items: [{ index: 1, quantity: 1 }], reason: 'Возврат подушки', confirm: o.number, password: 'Strong password owner' } }); assert.equal(r.status, 200, JSON.stringify(r.data));
    const refund = yk.requests.filter(x => x.path === '/v3/refunds').at(-1).body; assert.equal(refund.amount.value, '1500.50'); assert.equal(refund.receipt.items[0].quantity, '1');
    r = await call(finance, { headers: { cookie: ownerCookie }, body: { action: 'create-order', items: [{ name: 'x', quantity: 1, price: 10 }] } }); assert.equal(r.status, 400, 'receipt needs customer contact');
  } finally { Object.assign(process.env, { RECEIPTS_MODE: 'off' }); }
});

test('live mode requires explicit owner permission, live key and receipts', () => {
  const { paymentConfig } = require('../lib/payments/config.cjs');
  assert.equal(paymentConfig({ ...process.env, PAYMENT_MODE: 'live' }).ready, false);
  assert.equal(paymentConfig({ ...process.env, PAYMENT_MODE: 'live', YOOKASSA_SECRET_KEY: 'live_x', LIVE_PAYMENTS_ENABLED: 'true', RECEIPTS_MODE: 'off' }).ready, false);
  assert.equal(paymentConfig({ ...process.env, PAYMENT_MODE: 'live', YOOKASSA_SECRET_KEY: 'live_x', LIVE_PAYMENTS_ENABLED: 'true', RECEIPTS_MODE: 'external' }).ready, true);
  assert.equal(paymentConfig({ ...process.env, YOOKASSA_SECRET_KEY: 'live_x' }).ready, false, 'test mode refuses live key');
  const { trustedSource } = require('../lib/payments/yookassa.cjs');
  for (const ip of ['185.71.76.1', '185.71.77.31', '77.75.153.127', '77.75.156.11', '77.75.156.35', '77.75.154.200', '::ffff:185.71.76.5', '2a02:5180:0:1::1']) assert.ok(trustedSource(ip), ip);
  for (const ip of ['185.71.76.32', '77.75.153.128', '77.75.156.12', '10.0.0.1', '', '2a02:5181::1']) assert.ok(!trustedSource(ip), ip);
});
