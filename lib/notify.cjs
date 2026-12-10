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
// photo/replyMarkup (§8: compact owner alert with the product photo and action buttons) are optional and additive.
async function notify(p, { key, category, severity = 'info', title, body, orderId = null, photo = null, replyMarkup = null }) {
  await p.query('INSERT INTO mirazh_notifications(id,dedupe_key,category,severity,title,body,order_id,photo,reply_markup) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (dedupe_key) DO NOTHING',
    [randomUUID(), String(key || randomUUID()).slice(0, 200), category, severity, String(title).slice(0, 200), String(body).slice(0, 3500), orderId, photo ? String(photo).slice(0, 600) : null, replyMarkup || null]);
}
function ownerChatId(env = process.env) {
  const id = String(env.TELEGRAM_CHAT_ID || '').trim();
  return /^-?\d{1,20}$/.test(id) ? id : '';
}
function telegramConfigured(env = process.env) { return !!(env.TELEGRAM_BOT_TOKEN && ownerChatId(env)); }
// Web push to the owner's devices (phone/computer) that enabled notifications in the cabinet.
function pushConfigured(env = process.env) { return !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY); }
async function deliverPush(p, { sender } = {}) {
  if (!pushConfigured() && !sender) return 0;
  const subs = (await p.query('SELECT endpoint,keys FROM mirazh_push_subs')).rows;
  if (!subs.length) return 0;
  const rows = (await p.query("SELECT n.id,n.category,n.title,n.body FROM mirazh_notifications n LEFT JOIN mirazh_push_sent s ON s.notification_id=n.id WHERE s.notification_id IS NULL AND n.created_at > $1 ORDER BY n.created_at LIMIT 10", [new Date(Date.now() - 86400000)])).rows;
  let send = sender;
  if (!send) { const wp = require('web-push'); wp.setVapidDetails(process.env.VAPID_SUBJECT || 'https://kilim.site', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY); send = (sub, payload) => wp.sendNotification(sub, payload, { TTL: 86400 }); }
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
// Sends one message to the OWNER chat (TELEGRAM_CHAT_ID) with one retry on temporary errors.
// Never sends an owner alert into the buyer's own chat, even if the configuration is wrong.
// photo + replyMarkup (§8) turn it into a photo message with inline buttons (URL buttons: no callback forging).
async function sendOwnerTelegram(text, { fetchImpl = globalThis.fetch, excludeChatId = '', photo = '', replyMarkup = null } = {}) {
  const target = ownerChatId();
  if (!target || !process.env.TELEGRAM_BOT_TOKEN) return { ok: false, reason: 'not-configured' };
  if (excludeChatId && String(excludeChatId).trim() === target) {
    console.warn(JSON.stringify({ event: 'kilim.notify.blocked', reason: 'owner-chat-equals-buyer-chat' }));
    return { ok: false, reason: 'owner-chat-equals-buyer-chat' };
  }
  const payload = photo
    ? { chat_id: target, photo: String(photo).slice(0, 600), caption: String(text).slice(0, 1000), ...(replyMarkup ? { reply_markup: replyMarkup } : {}) }
    : { chat_id: target, text: String(text).slice(0, 4000), disable_web_page_preview: true, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) };
  const method = photo ? 'sendPhoto' : 'sendMessage';
  let reason = 'network';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
        method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (r && r.ok) return { ok: true, reason: null };
      reason = 'http-' + ((r && r.status) || 'error');
      if (r && r.status >= 400 && r.status < 500 && r.status !== 429) break; // permanent: wrong chat id or token
    } catch (e) { reason = e && e.name === 'TimeoutError' ? 'timeout' : 'network'; }
    if (attempt === 0 && process.env.NODE_ENV !== 'test') await new Promise(res => setTimeout(res, 600));
  }
  return { ok: false, reason };
}
async function deliver(p, { fetchImpl = globalThis.fetch, limit = 20, excludeChatId = '', dedupeKey = '' } = {}) {
  try { await deliverPush(p); } catch {}
  const prefs = await preferences(p);
  const rows = dedupeKey
    ? (await p.query("SELECT * FROM mirazh_notifications WHERE dedupe_key=$1 AND telegram_status IN ('queued','failed') AND telegram_attempts < 5", [dedupeKey])).rows
    : (await p.query("SELECT * FROM mirazh_notifications WHERE telegram_status IN ('queued','failed') AND telegram_attempts < 5 ORDER BY created_at LIMIT " + Number(limit))).rows;
  let sent = 0;
  for (const n of rows) {
    const wanted = telegramConfigured() && prefs.telegram && prefs.categories[n.category] !== false && SEVERITY[n.severity] >= SEVERITY[prefs.minSeverity];
    // Claim the row so parallel invocations never send the same message twice.
    const claimed = await p.query("UPDATE mirazh_notifications SET telegram_status=$2, telegram_attempts=telegram_attempts+1 WHERE id=$1 AND telegram_status=$3 RETURNING id", [n.id, wanted ? 'sending' : 'skipped', n.telegram_status]);
    if (!wanted || !claimed.rows.length) continue;
    const icon = { info: 'ℹ️', warning: '⚠️', critical: '🚨' }[n.severity] || '';
    const res = await sendOwnerTelegram(`${icon} ${n.title}\n${n.body}`, { fetchImpl, excludeChatId, photo: n.photo || '', replyMarkup: n.reply_markup || null });
    await p.query('UPDATE mirazh_notifications SET telegram_status=$2 WHERE id=$1', [n.id, res.ok ? 'sent' : 'failed']);
    if (!res.ok) console.warn(JSON.stringify({ event: 'kilim.notify.telegram_failed', category: n.category, reason: res.reason }));
    else sent++;
  }
  return sent;
}
module.exports = { notify, deliver, deliverPush, pushConfigured, preferences, validatePreferences, telegramConfigured, ownerChatId, sendOwnerTelegram, CATEGORIES, SEVERITY };
