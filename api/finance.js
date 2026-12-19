// CRM finance API: orders, payments, refunds with owner approval, analytics, exports, notifications, scheduled jobs.
const crypto = require('node:crypto');
const core = require('../lib/payments/core.cjs');
const a = require('../lib/auth.cjs');
const { db, configured } = require('../lib/db.cjs');
const { paymentConfig } = require('../lib/payments/config.cjs');
const notifyLib = require('../lib/notify.cjs');

const READ = ['owner', 'editor', 'viewer'], STAFF = ['owner', 'editor'], OWNER = ['owner'];
// Critical money actions require re-entering the password (the bootstrap owner key is itself re-sent with every request).
async function reauth(user, password) {
  if (user.bootstrap) return;
  const row = (await (await db()).query('SELECT password_hash FROM mirazh_users WHERE id=$1', [user.id])).rows[0];
  if (!await a.passwordMatches(password, row?.password_hash)) throw a.fail(401, 'Подтвердите действие текущим паролем');
}
async function audit(user, action, detail) {
  await (await db()).query('INSERT INTO mirazh_audit(id,actor,action,after_content) VALUES($1,$2,$3,$4)', [crypto.randomUUID(), user.id, action, JSON.stringify(detail || null)]);
}
function cronAllowed(req) {
  const want = process.env.CRON_SECRET, got = String(req.headers?.authorization || '').replace(/^Bearer /, '');
  return !!want && Buffer.byteLength(got) === Buffer.byteLength(want) && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
// §1/§13: the daily new-collection check (vercel cron 15 1 * * * — right after the 04:00 MSK supplier sync).
async function runCollections() {
  const p = await db();
  // RAW catalog: a brand-new collection has no price yet and is invisible to the priced ai.products.
  const list = require('../data/catalog.json');
  return require('../lib/new-collections.cjs').run(p, list, { notify: notifyLib.notify, siteUrl: process.env.SITE_URL || '' });
}
async function runJobs() {
  const reconcile = await core.reconcile();
  await core.reminders(); await core.reports();
  let backInStock = null;
  try { if (configured()) backInStock = await require('./catalog.js').backInStock(await db()); } catch {}
  // After the daily supplier import: one short Telegram note about genuinely new collections.
  let newCollections = null;
  try { if (configured()) newCollections = await require('../lib/collection-intake.cjs').scanAndNotify(await db(), notifyLib.notify); } catch {}
  await core.deliverSafe();
  return { ok: true, reconcile, backInStock, newCollections };
}
const csv = v => { const s = v === null || v === undefined ? '' : String(v); return /[",;\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"' : s; };

async function aiSummary(user, q) {
  const data = await core.analytics(q), issues = await core.anomalies();
  const facts = { period: data.period, gross: data.gross / 100, refunds: data.refunds / 100, net: data.net / 100, successCount: data.successCount, averageCheck: data.averageCheck / 100, failedCount: data.failedCount, unpaidCount: data.unpaidCount, unpaidAmount: data.unpaidAmount / 100, fees: data.feesComplete ? data.fees / 100 : null, methods: data.methods.map(m => ({ label: m.label, count: m.count, amount: m.amount / 100 })), issues: issues.map(i => i.text) };
  let text = null, source = 'rules';
  const G = require('../lib/gemini.cjs'), model = G.textModel();
  if (model) {
    try {
      const r = await G.post(model, { systemInstruction: { parts: [{ text: require('../lib/manager.cjs').financeSystem() }] }, contents: [{ role: 'user', parts: [{ text: JSON.stringify(facts) }] }], generationConfig: G.config(model, { maxOutputTokens: 900 }) }, fetch, 25000);
      const d = await r.json(); const c = d.candidates?.[0];
      if (r.ok && c?.finishReason === 'STOP') { text = c.content.parts.map(p => p.text || '').join('').slice(0, 6000); source = 'gemini'; }
    } catch {}
  }
  if (!text) text = `Выручка ${core.rub(data.gross)}, возвраты ${core.rub(data.refunds)}, чистая ${core.rub(data.net)}. Успешных платежей ${data.successCount}, средний чек ${core.rub(data.averageCheck)}, неуспешных попыток ${data.failedCount}. Неоплаченных заказов ${data.unpaidCount} на ${core.rub(data.unpaidAmount)}.` + (issues.length ? '\nРасхождения:\n' + issues.map(i => '• ' + i.text).join('\n') : '\nРасхождений не найдено.');
  await audit(user, 'ai-finance-summary', { source, period: data.period });
  return { text, source, readOnly: true };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if(process.env.CRM_ENABLED==='0')throw a.fail(410,'CRM отключена');
    const q = req.query || {};
    if (req.method === 'GET' && q.cron === '1') { if (!cronAllowed(req)) throw a.fail(401, 'unauthorized'); return res.json(await runJobs()); }
    if (req.method === 'GET' && q.cron === 'collections') { if (!cronAllowed(req)) throw a.fail(401, 'unauthorized'); return res.json(await runCollections()); }
    if (!['GET', 'POST'].includes(req.method)) throw a.fail(405, 'Метод не поддерживается');
    a.safeRequest(req);
    const user = await a.actor(req), b = req.body || {};
    if (req.method === 'GET') {
      a.permit(user, READ);
      if (q.view === 'orders') return res.json({ orders: await core.listOrders(user, q) });
      if (q.view === 'payments') return res.json({ payments: await core.listPayments(user, q) });
      if (q.view === 'order') return res.json(await core.orderDetails(user, String(q.id || '')));
      if (q.view === 'push-key') return res.json({ key: process.env.VAPID_PUBLIC_KEY || null });
      if (q.view === 'notifications') {
        const p = await db(), args = [];
        let where = '';
        if (q.category) { args.push(q.category); where = 'WHERE category=$1'; }
        const rows = (await p.query(`SELECT id,category,severity,title,body,order_id,read_at,telegram_status,created_at FROM mirazh_notifications ${where} ORDER BY created_at DESC LIMIT 200`, args)).rows;
        const unread = (await p.query('SELECT COUNT(*) AS n FROM mirazh_notifications WHERE read_at IS NULL')).rows[0];
        return res.json({ notifications: rows, unread: Number(unread.n), categories: notifyLib.CATEGORIES, preferences: await notifyLib.preferences(p), telegram: notifyLib.telegramConfigured() });
      }
      if (q.view === 'export') {
        a.permit(user, OWNER);
        const rows = await core.listPayments(user, { from: q.from, to: q.to });
        const lines = [['Дата', 'Заказ', 'Платёж ЮKassa', 'Провайдер', 'Способ', 'Статус', 'Сумма', 'Комиссия', 'Тест'].join(';'), ...rows.map(r => [r.paid_at || r.created_at, r.number, r.provider_payment_id, r.provider, r.method, r.status, (r.amount / 100).toFixed(2), r.fee === null ? '' : (r.fee / 100).toFixed(2), r.test ? 'да' : 'нет'].map(v => csv(v instanceof Date ? v.toISOString() : v)).join(';'))];
        await audit(user, 'finance-export', { from: q.from, to: q.to, rows: rows.length });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="payments.csv"');
        if (res.send) return res.send('﻿' + lines.join('\n'));
        return res.end('﻿' + lines.join('\n'));
      }
      const cfg = paymentConfig();
      return res.json({ analytics: await core.analytics(q), anomalies: await core.anomalies(), refundRequests: await core.refundRequests(), role: user.role,
        config: { mode: cfg.mode, ready: cfg.ready, problems: user.role === 'owner' ? cfg.problems : [], receipts: cfg.receipts, methods: cfg.methods, pricesApproved: cfg.pricesApproved, telegram: notifyLib.telegramConfigured() } });
    }
    switch (b.action) {
      case 'create-order': a.permit(user, STAFF); return res.json(await core.createOrder(user, b));
      case 'reissue-link': a.permit(user, STAFF); return res.json(await core.reissueLink(user, b.orderId));
      case 'sync-payment': a.permit(user, STAFF); return res.json({ payment: await core.syncPayment(b.paymentId, 'crm') });
      case 'refund':
        a.permit(user, STAFF); if (user.role === 'owner') await reauth(user, b.password);
        return res.json(await core.requestRefund(user, b));
      case 'approve-order': a.permit(user, OWNER); await reauth(user, b.password); await core.approveOrder(user, b.orderId); return res.json({ ok: true });
      case 'cancel-order': a.permit(user, OWNER); await core.cancelOrder(user, b.orderId, b.reason); return res.json({ ok: true });
      case 'approve-refund': a.permit(user, OWNER); await reauth(user, b.password); return res.json(await core.approveRefund(user, b));
      case 'retry-refund': a.permit(user, OWNER); return res.json(await core.executeRefund(b.refundId));
      case 'manual-confirm': a.permit(user, OWNER); await reauth(user, b.password); await core.manualConfirm(user, b); return res.json({ ok: true });
      case 'read-notification': a.permit(user, READ); await (await db()).query('UPDATE mirazh_notifications SET read_at=now() WHERE id=$1 AND read_at IS NULL', [String(b.id || '')]); return res.json({ ok: true });
      case 'push-subscribe': {
        a.permit(user, READ); const s = b.subscription || {};
        if (!/^https:\/\/[^\s]{10,800}$/.test(String(s.endpoint || '')) || !s.keys || typeof s.keys.p256dh !== 'string' || typeof s.keys.auth !== 'string') throw a.fail(400, 'Некорректная подписка');
        await (await db()).query('INSERT INTO mirazh_push_subs(endpoint,keys,user_id) VALUES($1,$2,$3) ON CONFLICT (endpoint) DO UPDATE SET keys=EXCLUDED.keys,user_id=EXCLUDED.user_id', [s.endpoint, JSON.stringify({ p256dh: s.keys.p256dh, auth: s.keys.auth }), user.id]);
        return res.json({ ok: true });
      }
      case 'push-unsubscribe': a.permit(user, READ); await (await db()).query('DELETE FROM mirazh_push_subs WHERE endpoint=$1', [String(b.endpoint || '')]); return res.json({ ok: true });
      case 'push-test': { a.permit(user, READ); const p = await db(); await notifyLib.notify(p, { category: 'system', title: 'Проверка уведомлений', body: 'Уведомления на этом устройстве работают.' }); await notifyLib.deliverPush(p); return res.json({ ok: true }); }
      case 'read-notifications': a.permit(user, READ); await (await db()).query('UPDATE mirazh_notifications SET read_at=now() WHERE read_at IS NULL'); return res.json({ ok: true });
      case 'save-notification-settings': {
        a.permit(user, OWNER); const value = notifyLib.validatePreferences(b.preferences);
        await (await db()).query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('notifications',$1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()", [JSON.stringify(value), user.id]);
        await audit(user, 'notification-settings', value); return res.json({ preferences: value });
      }
      case 'run-jobs': a.permit(user, OWNER); return res.json(await runJobs());
      case 'ai-summary': a.permit(user, ['owner', 'viewer']); return res.json(await aiSummary(user, b));
      default: throw a.fail(400, 'Неизвестное действие');
    }
  } catch (e) { return a.respondError(res, e); }
};
