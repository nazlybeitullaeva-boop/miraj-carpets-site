'use strict';
// Central notification service: in-app notification centre (database) + Telegram.
// Messages never contain customer contacts, card data or keys: only order numbers, amounts and statuses.
const { randomUUID } = require('node:crypto');
const SEVERITY = { info: 0, warning: 1, critical: 2 };
const CATEGORIES = { lead: 'Заявки с сайта', order: 'Заказы', payment: 'Оплаты', refund: 'Возвраты', report: 'Отчёты', system: 'Ошибки сервисов', ai: 'ИИ-менеджер', reminder: 'Напоминания' };
const DEFAULTS = { telegram: true, minSeverity: 'info', categories: Object.fromEntries(Object.keys(CATEGORIES).map(k => [k, true])), reports: { daily: true, weekly: true, monthly: true } };

async function preferences(p) {
  const r = await p.query("SELECT value FROM mirazh_settings WHERE key='notifications'");
  const v = r.rows[0]?.value || {};
  return { ...DEFAULTS, ...v, categories: { ...DEFAULTS.categories, ...(v.categories || {}) }, reports: { ...DEFAULTS.reports, ...(v.reports || {}) } };
}
function validatePreferences(v) {
  if (!v || typeof v !== 'object') throw Object.assign(Error('Некорректные настройки'), { status: 400 });
  return {
    telegram: v.telegram === true, minSeverity: v.minSeverity in SEVERITY ? v.minSeverity : 'info',
    categories: Object.fromEntries(Object.keys(CATEGORIES).map(k => [k, v.categories?.[k] !== false])),
    reports: { daily: v.reports?.daily === true, weekly: v.reports?.weekly === true, monthly: v.reports?.monthly === true }
  };
}
// Works inside a transaction: the row is the durable outbox; delivery happens after commit.
async function notify(p, { key, category, severity = 'info', title, body, orderId = null }) {
  await p.query('INSERT INTO mirazh_notifications(id,dedupe_key,category,severity,title,body,order_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (dedupe_key) DO NOTHING',
    [randomUUID(), String(key || randomUUID()).slice(0, 200), category, severity, String(title).slice(0, 200), String(body).slice(0, 3500), orderId]);
}
function telegramConfigured(env = process.env) { return !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID); }
// Web push to the owner's devices (phone/computer) that enabled notifications in the cabinet.
function pushConfigured(env = process.env) { return !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY); }
async function deliverPush(p, { sender } = {}) {
  if (!pushConfigured() && !sender) return 0;
  const subs = (await p.query('SELECT endpoint,keys FROM mirazh_push_subs')).rows;
  if (!subs.length) return 0;
  const rows = (await p.query("SELECT n.id,n.category,n.title,n.body FROM mirazh_notifications n LEFT JOIN mirazh_push_sent s ON s.notification_id=n.id WHERE s.notification_id IS NULL AND n.created_at > $1 ORDER BY n.created_at LIMIT 10", [new Date(Date.now() - 86400000)])).rows;
  let send = sender;
  if (!send) { const wp = require('web-push'); wp.setVapidDetails(process.env.VAPID_SUBJECT || 'https://uzor-doma.vercel.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY); send = (sub, payload) => wp.sendNotification(sub, payload, { TTL: 86400 }); }
  let sent = 0;
  for (const n of rows) {
    const claimed = await p.query('INSERT INTO mirazh_push_sent(notification_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING notification_id', [n.id]);
    if (!claimed.rows.length) continue;
    const payload = JSON.stringify({ title: n.title, body: String(n.body).slice(0, 300), url: n.category === 'lead' ? '/owner.html#leads' : '/owner.html', tag: n.id });
    for (const s of subs) {
      try { await send({ endpoint: s.endpoint, keys: s.keys }, payload); sent++; }
      catch (e) { if (e && (e.statusCode === 404 || e.statusCode === 410)) await p.query('DELETE FROM mirazh_push_subs WHERE endpoint=$1', [s.endpoint]); }
    }
  }
  return sent;
}
async function deliver(p, { fetchImpl = globalThis.fetch, limit = 20 } = {}) {
  try { await deliverPush(p); } catch {}
  const prefs = await preferences(p);
  const rows = (await p.query("SELECT * FROM mirazh_notifications WHERE telegram_status IN ('queued','failed') AND telegram_attempts < 5 ORDER BY created_at LIMIT " + Number(limit))).rows;
  let sent = 0;
  for (const n of rows) {
    const wanted = telegramConfigured() && prefs.telegram && prefs.categories[n.category] !== false && SEVERITY[n.severity] >= SEVERITY[prefs.minSeverity];
    // Claim the row so parallel invocations never send the same message twice.
    const claimed = await p.query("UPDATE mirazh_notifications SET telegram_status=$2, telegram_attempts=telegram_attempts+1 WHERE id=$1 AND telegram_status=$3 RETURNING id", [n.id, wanted ? 'sending' : 'skipped', n.telegram_status]);
    if (!wanted || !claimed.rows.length) continue;
    let ok = false;
    try {
      const icon = { info: 'ℹ️', warning: '⚠️', critical: '🚨' }[n.severity] || '';
      const r = await fetchImpl(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: `${icon} ${n.title}\n${n.body}`.slice(0, 4000), disable_web_page_preview: true })
      });
      ok = r.ok;
    } catch {}
    await p.query('UPDATE mirazh_notifications SET telegram_status=$2 WHERE id=$1', [n.id, ok ? 'sent' : 'failed']);
    if (ok) sent++;
  }
  return sent;
}
module.exports = { notify, deliver, deliverPush, pushConfigured, preferences, validatePreferences, telegramConfigured, CATEGORIES, SEVERITY };
