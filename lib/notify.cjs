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
async function notify(p, { key, category, severity = 'info', title, body, orderId = null, keyboard = null, photo = null }) {
  const dedupe = String(key || randomUUID()).slice(0, 200);
  await p.query('INSERT INTO mirazh_notifications(id,dedupe_key,category,severity,title,body,order_id,photo) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (dedupe_key) DO NOTHING',
    [randomUUID(), dedupe, category, severity, String(title).slice(0, 200), String(body).slice(0, 3500), orderId, photo ? String(photo).slice(0, 500) : null]);
  // Кнопки решения (Оплатить / Оплачено / Напомнить позже) — отдельной таблицей, чтобы не менять схему уведомлений.
  if (keyboard) await p.query('INSERT INTO mirazh_notify_buttons(dedupe_key,keyboard) VALUES($1,$2) ON CONFLICT (dedupe_key) DO UPDATE SET keyboard=EXCLUDED.keyboard',
    [dedupe, JSON.stringify(keyboard)]).catch(() => {});
}
// Куда отправлять владельцу. Основной адрес — TELEGRAM_CHAT_ID, но он может быть устаревшим
// (Telegram отвечает «chat not found»). Тогда берём OWNER_TELEGRAM_IDS и id владельца из уже подключённого
// Telegram Business — так уведомления доходят без правки секретов вручную.
const listIds = v => String(v || '').split(/[\s,;]+/).map(x => x.trim()).filter(x => /^-?\d{1,20}$/.test(x));
function ownerChatIds(env = process.env) {
  const devs = listIds(env.DEVELOPER_TELEGRAM_IDS);
  const out = [];
  for (const id of [...listIds(env.TELEGRAM_CHAT_ID), ...listIds(env.OWNER_TELEGRAM_IDS)]) {
    if (!devs.includes(id) && !out.includes(id)) out.push(id);
  }
  return out;
}
function ownerChatId(env = process.env) { return ownerChatIds(env)[0] || ''; }
function telegramConfigured(env = process.env) { return !!(env.TELEGRAM_BOT_TOKEN && ownerChatIds(env).length); }

// id владельца, сохранённые ботом: подключение Telegram Business и «/start» владельца.
async function ownerChatsFromDb(p) {
  if (!p) return [];
  try {
    const rows = (await p.query("SELECT key,value FROM mirazh_settings WHERE key IN ('tg-business','tg-owner')")).rows;
    const out = [];
    for (const r of rows) {
      const v = r.value || {};
      const push = x => { const id = String(x || ''); if (/^-?\d{1,20}$/.test(id) && !out.includes(id)) out.push(id); };
      if (r.key === 'tg-business') for (const c of Object.values(v)) push(c && c.userId);
      else for (const [k, x] of Object.entries(v)) { if (/^-?\d{1,20}$/.test(k)) push(k); else push(x && x.id); }
    }
    return out;
  } catch { return []; }
}
// Фото отправляем по тем же адресам, что и текст: если основной адрес недоступен — следующий.
async function sendPhotoToTargets(photo, caption, { fetchImpl = globalThis.fetch, targets = null, excludeChatId = '', keyboard = null } = {}) {
  const list = (targets && targets.length ? targets : ownerChatIds()).filter(id => !(excludeChatId && String(excludeChatId).trim() === id));
  let last = { ok: false, reason: 'not-configured' };
  for (const target of list) {
    const r = await sendPhotoToChat(target, photo, caption, { fetchImpl, keyboard });
    if (r.ok) { preferredChat = target; return r; }
    last = r;
    if (!/http-(400|403)/.test(String(r.reason))) break;
  }
  return last;
}
// Адреса получателя по порядку. Удачно сработавший адрес запоминается, чтобы не перебирать каждый раз.
let preferredChat = '';
async function ownerTargets(p, env = process.env) {
  const list = ownerChatIds(env);
  for (const id of await ownerChatsFromDb(p)) if (!list.includes(id)) list.push(id);
  if (preferredChat && list.includes(preferredChat)) return [preferredChat, ...list.filter(x => x !== preferredChat)];
  return list;
}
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
async function sendOwnerTelegram(text, { fetchImpl = globalThis.fetch, excludeChatId = '', keyboard = null, preview = false, targets = null } = {}) {
  const all = targets && targets.length ? targets : ownerChatIds();
  // Никогда не пишем в чат покупателя: если единственный адрес совпал с его чатом — отправки нет.
  const list = all.filter(id => !(excludeChatId && String(excludeChatId).trim() === id));
  if (all.length && !list.length) {
    console.warn(JSON.stringify({ event: 'kilim.notify.blocked', reason: 'owner-chat-equals-buyer-chat' }));
    return { ok: false, reason: 'owner-chat-equals-buyer-chat' };
  }
  if (!list.length || !process.env.TELEGRAM_BOT_TOKEN) return { ok: false, reason: 'not-configured' };
  let last = { ok: false, reason: 'network' };
  for (const target of list) {
    const r = await sendToChat(target, text, { fetchImpl, keyboard, preview });
    if (r.ok) { preferredChat = target; return r; }
    last = r;
    // 400/403 «chat not found»/«bot was blocked» — этот адрес не годится, пробуем следующий.
    if (!/http-(400|403)/.test(String(r.reason))) break;
  }
  return last;
}
function notConfiguredReason(excludeChatId) {
  if (excludeChatId && ownerChatIds().length && ownerChatIds().every(id => id === String(excludeChatId).trim())) {
    console.warn(JSON.stringify({ event: 'kilim.notify.blocked', reason: 'owner-chat-equals-buyer-chat' }));
    return 'owner-chat-equals-buyer-chat';
  }
  return 'not-configured';
}
// Фото ковра владельцу: подпись-карточка, если помещается в лимит Telegram (1024), иначе фото + карточка текстом.
async function sendPhotoToChat(target, photo, caption, { fetchImpl = globalThis.fetch, keyboard = null } = {}) {
  const ok = async (method, payload) => {
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
        method: 'POST', signal: AbortSignal.timeout(12000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: target, ...payload }) });
      if (r && r.ok) { let id = null; try { const j = await r.json(); id = (j && j.result && j.result.message_id) || null; } catch {} return { ok: true, messageId: id }; }
      let detail = ''; try { const j = await r.json(); detail = String((j && j.description) || '').slice(0, 160); } catch {}
      return { ok: false, reason: 'http-' + ((r && r.status) || 'error') + (detail ? ' ' + detail : '') };
    } catch (e) { return { ok: false, reason: e && e.name === 'TimeoutError' ? 'timeout' : 'network' }; }
  };
  const short = String(caption || '').length <= 1000;
  const rest = { ...(short ? { caption: String(caption).slice(0, 1024) } : {}), ...(keyboard ? { reply_markup: keyboard } : {}) };
  // Telegram не всегда сам забирает картинку по ссылке («failed to get HTTP URL content»).
  // Поэтому сначала скачиваем файл и грузим его как multipart, а ссылку оставляем как второй заход.
  let r = { ok: false, reason: 'network' };
  if (/^https?:\/\//i.test(String(photo))) {
    try {
      const img = await fetchImpl(String(photo), { signal: AbortSignal.timeout(15000) });
      if (img && img.ok) {
        const buf = Buffer.from(await img.arrayBuffer());
        if (buf.length && buf.length <= 9 * 1024 * 1024) {
          try {
            const form = new FormData();
            form.append('chat_id', String(target));
            for (const [k, v] of Object.entries(rest)) form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
            form.append('photo', new Blob([buf], { type: (img.headers && img.headers.get('content-type')) || 'image/jpeg' }), 'carpet.jpg');
            const up = await fetchImpl(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
            if (up && up.ok) {
              let id = null; try { const j = await up.json(); id = (j && j.result && j.result.message_id) || null; } catch {}
              return { ok: true, captionSent: short, messageId: id, uploaded: true };
            }
          } catch { /* загрузка не удалась — ниже пробуем ссылкой */ }
        }
      }
    } catch { /* скачать файл не удалось — пробуем ссылкой */ }
  }
  r = await ok('sendPhoto', { photo: String(photo), ...rest });
  if (!r.ok) return r;
  return { ok: true, captionSent: short, messageId: r.messageId || null };
}
async function sendToChat(target, text, { fetchImpl = globalThis.fetch, keyboard = null, preview = false } = {}) {
  let reason = 'network';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: target, text: String(text).slice(0, 4000), disable_web_page_preview: !preview, ...(keyboard ? { reply_markup: keyboard } : {}) })
      });
      if (r && r.ok) {
        let messageId = null;
        try { const j = await r.json(); messageId = (j && j.result && j.result.message_id) || null; } catch { /* тело без JSON */ }
        return { ok: true, reason: null, messageId };
      }
      const status = (r && r.status) || 0;
      // Текст ошибки Telegram («chat not found», «button URL invalid»…) — без него причина не видна.
      let detail = '';
      try { const j = await r.json(); detail = String((j && j.description) || '').slice(0, 160); } catch { /* тело не JSON */ }
      reason = 'http-' + (status || 'error') + (detail ? ' ' + detail : '');
      // Богатый вариант (кнопка/превью) может не приниматься — пробуем простой текст: сообщение важнее кнопки.
      if (status === 400 && (keyboard || preview)) {
        const plain = await sendToChat(target, text, { fetchImpl, keyboard: null, preview: false });
        if (plain.ok) return { ok: true, reason: null, degraded: detail || 'plain-fallback' };
      }
      if (status >= 400 && status < 500 && status !== 429) break; // permanent: wrong chat id or token
    } catch (e) { reason = e && e.name === 'TimeoutError' ? 'timeout' : 'network'; }
    if (attempt === 0 && process.env.NODE_ENV !== 'test') await new Promise(res => setTimeout(res, 600));
  }
  return { ok: false, reason };
}
async function deliver(p, { fetchImpl = globalThis.fetch, limit = 20, excludeChatId = '', dedupeKey = '' } = {}) {
  try { await deliverPush(p); } catch {}
  const prefs = await preferences(p);
  const targets = await ownerTargets(p);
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
    const buttons = (await p.query('SELECT keyboard FROM mirazh_notify_buttons WHERE dedupe_key=$1', [n.dedupe_key]).catch(() => ({ rows: [] }))).rows[0];
    // В карточке готового клиента есть ссылка на фото ковра — превью помогает владельцу узнать товар сразу.
    const preview = /(^|\n)Фото: https?:\/\//.test(String(n.body || ''));
    let res, photoSent = false;
    const full = `${icon} ${n.title}\n${n.body}`;
    if (n.photo) {
      const photoRes = await sendPhotoToTargets(n.photo, full, { fetchImpl, targets, excludeChatId, keyboard: buttons ? buttons.keyboard : null });
      if (photoRes.ok) {
        photoSent = true;
        res = photoRes.captionSent ? { ok: true, messageId: photoRes.messageId || null } : await sendOwnerTelegram(full, { fetchImpl, excludeChatId, keyboard: buttons ? buttons.keyboard : null, preview: false, targets });
      } else {
        // Фото не отдалось — карточка всё равно уходит текстом, но в журнале видно, что фото не было.
        console.warn(JSON.stringify({ event: 'kilim.notify.photo_failed', reason: photoRes.reason }));
        res = await sendOwnerTelegram(full, { fetchImpl, excludeChatId, keyboard: buttons ? buttons.keyboard : null, preview, targets });
      }
    } else {
      res = await sendOwnerTelegram(full, { fetchImpl, excludeChatId, keyboard: buttons ? buttons.keyboard : null, preview, targets });
    }
    await p.query('UPDATE mirazh_notifications SET telegram_status=$2 WHERE id=$1', [n.id, res.ok ? 'sent' : 'failed']);
    if (res.ok) { sent++; console.log(JSON.stringify({ event: 'kilim.notify.sent', category: n.category, photoSent, photo: !!n.photo, messageId: res.messageId || null })); }
    else console.warn(JSON.stringify({ event: 'kilim.notify.telegram_failed', category: n.category, reason: res.reason }));
  }
  return sent;
}
module.exports = { sendPhotoToTargets, sendPhotoToChat, notify, deliver, deliverPush, pushConfigured, preferences, validatePreferences, telegramConfigured, ownerChatId, ownerChatIds, ownerTargets, sendOwnerTelegram, CATEGORIES, SEVERITY };
