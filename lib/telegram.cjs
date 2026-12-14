'use strict';
// Telegram: the bot answers buyers (in Kemal's own chats via Telegram Business, and in the bot chat),
// takes "tell me when it is back in stock" requests and hands unanswered questions to Kemal.
// Only TELEGRAM_BOT_TOKEN is needed; the webhook secret is derived from it unless TELEGRAM_WEBHOOK_SECRET is set.
const { createHmac, timingSafeEqual } = require('node:crypto');
const ai = require('./ai.cjs');
const owner = require('./owner-agent.cjs');
const vision = require('./vision.cjs');
const pay = require('./chatpay.cjs');
const K = require('./knowledge.cjs');
const L = require('./ai-log.cjs');
const inbox = require('./telegram-inbox.cjs');
const interior = require('./telegram-interior.cjs');
const sales = require('./sales.cjs');
const { sniff: sniffImage } = require('./room-preview.cjs');
const media = require('./media-delivery.cjs');
// Downloads a file the buyer sent (receipt), up to 4 MB.
async function readFile(fileId, fetchImpl = fetch) {
  const f = await call('getFile', { file_id: fileId }, fetchImpl);
  if (!f.ok || !f.result || !/^[A-Za-z0-9_/-]+\.[A-Za-z0-9]+$/.test(f.result.file_path || '') || f.result.file_size > 4 * 1024 * 1024) return null;
  try { const r = await fetchImpl(`https://api.telegram.org/file/bot${token()}/${f.result.file_path}`, { signal: AbortSignal.timeout(15000) }); if (!r.ok) return null; const mime = /\.(oga|ogg|opus)$/i.test(f.result.file_path) ? 'audio/ogg' : /\.mp3$/i.test(f.result.file_path) ? 'audio/mpeg' : /\.(m4a|mp4)$/i.test(f.result.file_path) ? 'audio/mp4' : /\.wav$/i.test(f.result.file_path) ? 'audio/wav' : /\.pdf$/i.test(f.result.file_path) ? 'application/pdf' : /\.png$/i.test(f.result.file_path) ? 'image/png' : 'image/jpeg'; const buffer=Buffer.from(await r.arrayBuffer()); return buffer.length<=4*1024*1024 ? {buffer,mime} : null; } catch { return null; }
}

const token = () => process.env.TELEGRAM_BOT_TOKEN || '';
const configured = () => /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token());
function webhookSecret() {
  const own = process.env.TELEGRAM_WEBHOOK_SECRET || '';
  return /^[A-Za-z0-9_-]{16,256}$/.test(own) ? own : createHmac('sha256', token()).update('mirazh-telegram-webhook').digest('hex').slice(0, 48);
}
function verify(req) {
  if (!configured()) return false;
  const got = String(req.headers['x-telegram-bot-api-secret-token'] || ''), want = webhookSecret();
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
async function call(method, body, fetchImpl = fetch) {
  try {
    const r = await fetchImpl(`https://api.telegram.org/bot${token()}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    return await r.json();
  } catch { return { ok: false }; }
}
async function setting(p, key) { return (await p.query('SELECT value FROM mirazh_settings WHERE key=$1', [key])).rows[0]?.value || null; }
async function saveSetting(p, key, value) {
  await p.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES($1,$2,'telegram') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()", [key, JSON.stringify(value)]);
}
// Owner action from the cabinet: point the bot at this site and remember its username for the storefront.
async function connect(p, siteUrl, fetchImpl) {
  if (!configured()) throw Object.assign(new Error('Добавьте TELEGRAM_BOT_TOKEN в настройки Vercel и переразверните сайт'), { status: 409 });
  const me = await call('getMe', {}, fetchImpl);
  if (!me.ok) throw Object.assign(new Error('Telegram не принял токен бота — проверьте TELEGRAM_BOT_TOKEN'), { status: 409 });
  const hook = await call('setWebhook', { url: siteUrl + '/api/telegram-webhook', secret_token: webhookSecret(), allowed_updates: ['message', 'business_connection', 'business_message'], drop_pending_updates: true, max_connections: 10 }, fetchImpl);
  if (!hook.ok) throw Object.assign(new Error('Не удалось подключить webhook: ' + (hook.description || 'ошибка Telegram')), { status: 502 });
  await saveSetting(p, 'tg-bot', { username: me.result.username, id: me.result.id, connectedAt: new Date().toISOString() });
  return { username: me.result.username };
}
// Self-connect: once TELEGRAM_BOT_TOKEN is in Vercel, the first storefront visit points the bot at this site
// (no button to press). Re-runs when the token changes (another bot); errors are retried on a later visit.
let ensured = '';
async function ensure(p, siteUrl, fetchImpl) {
  if (!configured()) return null;
  const botId = token().split(':')[0];
  if (ensured === botId) return null;
  const saved = await setting(p, 'tg-bot');
  let out = null;
  if (!(saved && String(saved.id) === botId)) { try { out = await connect(p, siteUrl, fetchImpl); } catch { return null; } }
  await syncProfile(p, fetchImpl).catch(() => false); ensured = botId; // a failed rename retries on the next cold start
  return out;
}
// Bot name and descriptions follow the shop's brand: set once per brand (renamed shop → bot renamed on the next visit).
const BRAND = process.env.SHOP_NAME || 'Kilim';
const PROFILE = { name: BRAND + ' — ковры',
  short_description: BRAND + ' — ковры из Ирана, Турции и Китая. Цены, наличие и доставка по Москве и России.',
  description: 'Здравствуйте! Это ' + BRAND + ' — галерея ковров. Напишите артикул, размер или пришлите фото — подскажем цену, наличие и доставку.' };
async function syncProfile(p, fetchImpl) {
  const key = JSON.stringify(PROFILE);
  if ((await setting(p, 'tg-profile')) === key) return true;
  const res = await Promise.all([call('setMyName', { name: PROFILE.name }, fetchImpl), call('setMyShortDescription', { short_description: PROFILE.short_description }, fetchImpl), call('setMyDescription', { description: PROFILE.description }, fetchImpl)]);
  if (!res.every(r => r && r.ok)) return false;
  await saveSetting(p, 'tg-profile', key);
  return true;
}
async function status(p, fetchImpl) {
  if (!configured()) return { token: false };
  const [info, bot, biz] = await Promise.all([call('getWebhookInfo', {}, fetchImpl), setting(p, 'tg-bot'), setting(p, 'tg-business')]);
  const conns = Object.values(biz || {});
  return { token: true, username: bot && bot.username, webhook: !!(info.ok && /\/api\/telegram-webhook$/.test(info.result.url || '')), lastError: info.ok ? info.result.last_error_message || null : null,
    business: conns.filter(c => c.enabled).length, businessCanReply: conns.some(c => c.enabled && c.canReply) };
}
// The manager's answer to a buyer's request — Telegram chat (also Business) or the site chat; the same path as the cabinet.
// learn: the answer to a handed-over buyer question is saved to the knowledge base (lib/knowledge.cjs),
// so the manager answers the same question himself next time. Personal replies (orders, phones, «перезвоню») are not saved.
async function replyToLead(p, lead, raw, by, { learn = true } = {}) {
  const text = String(raw || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000);
  if (text.length < 2) throw Object.assign(new Error('Напишите ответ'), { status: 400 });
  const d = lead.details || {}; let where;
  if (d.telegramChat && configured()) { const r = await send(d.telegramChat, text, d.bizConn ? { business_connection_id: d.bizConn } : {}); if (!r.ok) throw Object.assign(new Error('Telegram не доставил ответ'), { status: 502 }); where = 'в Telegram'; if (d.chatKey) await ai.ownerReply(p, d.chatKey, text); }
  else if (d.visitorId) { await ai.ownerReply(p, 'web:' + d.visitorId, text); where = 'в чат на сайте'; }
  else throw Object.assign(new Error('У этой заявки нет чата — ответьте по телефону или в мессенджере'), { status: 409 });
  const replies = [...(d.replies || []), { text, at: new Date().toISOString(), by }].slice(-20);
  let learned = null;
  if (learn && d.sub === 'ask') learned = await K.learn(p, { question: d.question || (String(d.comment || '').match(/Клиент: ([^\n]+)\s*$/) || [])[1] || d.comment, answer: text, productId: ((d.items || [])[0] || {}).id || null, by, leadNumber: lead.number });
  await p.query("UPDATE mirazh_leads SET details=$2,status=CASE WHEN status='new' THEN 'in_work' ELSE status END,handled_by=$3,updated_at=now() WHERE id=$1", [lead.id, JSON.stringify({ ...d, replies, ...(learned ? { learned: learned.id } : {}) }), by]);
  return learned ? where + ' (ответ сохранён в базе знаний ИИ-менеджера)' : where;
}
// Questions the assistant handed over and nobody answered for 30 minutes: one reminder per question (runs on bot traffic, at most every 10 minutes).
let staleCheck = 0;
async function remindStale(p, notify) {
  if (Date.now() - staleCheck < 600000) return; staleCheck = Date.now();
  const rows = (await p.query("SELECT id,number,details,created_at FROM mirazh_leads WHERE status='new' AND kind='consult' AND created_at < $1 AND created_at > $2 ORDER BY created_at LIMIT 20", [new Date(Date.now() - 30 * 60000), new Date(Date.now() - 2 * 86400000)])).rows
    .filter(l => l.details && l.details.sub === 'ask' && !(l.details.replies || []).length);
  for (const l of rows) await notify({ key: 'ask-stale:' + l.id, category: 'lead', severity: 'warning', title: `Покупатель ждёт ответа · ${l.number}`, body: `Вопрос: ${String(l.details.comment || '').slice(0, 300)}\nАссистент обещал вернуться с ответом. ↩️ Ответьте на это сообщение — ответ уйдёт покупателю.` });
}
// Multipart-загрузка файла в Telegram: используется, когда Telegram не смог скачать фото по ссылке.
// Секреты поставщика сюда не попадают — файл уже скачан сервером через свой /api/product?img=…
async function callUpload(method, body, files = {}, fetchImpl = fetch) {
  try {
    const fd = new FormData();
    for (const [k, v] of Object.entries(body || {})) {
      if (v === undefined || v === null) continue;
      fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    for (const [k, f] of Object.entries(files)) fd.append(k, new Blob([f.buffer], { type: f.mime }), f.filename || k);
    const r = await fetchImpl(`https://api.telegram.org/bot${token()}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) });
    return await r.json();
  } catch { return { ok: false }; }
}
// Хосты, с которых серверу разрешено самостоятельно скачивать картинку (защита от SSRF, ТЗ §29).
function siteHosts(ctx) {
  const list = [];
  for (const raw of [ctx && ctx.siteUrl, process.env.SITE_URL, 'https://kilim.site']) {
    try { const h = new URL(String(raw)).hostname; if (h && !list.includes(h)) list.push(h); } catch {}
  }
  return list;
}
const mediaLogger = e => { try { console.warn(JSON.stringify(e)); } catch {} };
function mediaApi(ctx) {
  const fetchImpl = (ctx && ctx.fetch) || fetch;
  return { fetch: fetchImpl, send: (m, b) => call(m, b, fetchImpl), upload: (m, b, files) => callUpload(m, b, files, fetchImpl) };
}
// Фото подборки (до 6) — с номером и моделью, без длинных описаний: «2» в ответе указывает на второе фото.
// Вне подборки: до 3 фото с ценой «от». Отправка идёт через media-delivery: проверяется каждый результат,
// при отказе Telegram скачать ссылку файл загружается сервером (multipart), при 429/5xx — повтор.
async function sendCarpets(chatId, ids, ctx, extra = {}, numbered = false) {
  const site = (ctx.siteUrl || process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
  const list = await ai.products(ctx.effectivePricing, ctx.pool), byId = new Map(list.map(x => [x.id, x]));
  const items = [];
  for (const id of ids.slice(0, numbered ? 6 : 3)) {
    const p = byId.get(id);
    if (!p) continue;
    const src = (p.photos || []).map(x => x && x.src).find(s => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(s || ''));
    const own = ((ctx.photos || {})[id] || (ctx.photos || {})[p.baseId] || []).find(ph => ph && ph.id);
    const url = src ? site + '/api/product?img=' + encodeURIComponent(src) : own ? site + '/api/catalog?photo=' + encodeURIComponent(own.id) : '';
    if (!url) continue;
    const s0 = p.sizes.filter(s => s.retailPrice).sort((a, b) => a.retailPrice - b.retailPrice)[0];
    items.push({ type: 'photo', url,
      caption: numbered ? `${items.length + 1}. ${p.name}` : `${p.name}${s0 ? '\nот ' + Number(s0.retailPrice).toLocaleString('ru-RU') + ' ₽' + (s0.perMeter ? ' за пог. м' : ' за ' + String(s0.label).split(' · ')[0]) : ''}\n${site}/?product=${encodeURIComponent(p.id)}` });
  }
  if (!items.length) return { ok: true, sent: 0, total: 0, failed: [], messageIds: [], via: 'none' };
  return media.deliver(mediaApi(ctx), { chatId, items, extra, siteUrl: site, sites: siteHosts(ctx), logger: mediaLogger });
}
// Вложения выбранного ковра (lib/sales.cjs): главное фото отдельно, доп. фото альбомом, видео — видео,
// прочие ссылки — сообщением. Результат честный: что дошло, с какими message_id, что и почему нет.
async function sendMedia(chatId, items, ctx, extra = {}) {
  const site = (ctx.siteUrl || process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
  const mapped = items.map(m => ({ type: m.type, url: m.url, caption: m.caption }));
  return media.deliver(mediaApi(ctx), { chatId, items: mapped, extra, siteUrl: site, sites: siteHosts(ctx), logger: mediaLogger });
}
const send = (chatId, text, extra = {}, fetchImpl) => call('sendMessage', { chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true, ...extra }, fetchImpl);

// ctx: { pool, contacts, effectivePricing, stock, limit, createLead, notify, siteUrl, fetch }
async function handle(update, ctx) {
  const p = ctx.pool;
  try { await remindStale(p, ctx.notify); } catch {}
  // Кнопки решений владельца: «Оплачено», «Напомнить позже», «Токены оплачены».
  // Обрабатываются кодом (без LLM), работают после перезапуска: состояние — в PostgreSQL.
  if (update.callback_query) {
    const q = update.callback_query, chatId = q.message && q.message.chat && q.message.chat.id;
    if (!owner.isOwner(chatId)) return;
    const data = String(q.data || '');
    const answer = async text => { try { await ctx.fetch('https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/answerCallbackQuery', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ callback_query_id: q.id, text: String(text).slice(0, 190) }) }); } catch {} };
    const say = async text => { try { await send(chatId, text, {}, ctx.fetch); } catch {} };
    const inf = require('./infra.cjs');
    let m;
    if ((m = data.match(/^infra:paid:([A-Za-z0-9-]{1,60})$/))) {
      const out = await inf.markPaid(p, { id: m[1], actor: 'owner-telegram' });
      await say('Отметил оплату. Следующая дата продления: ' + (out.paidUntil ? new Date(out.paidUntil).toLocaleDateString('ru-RU') : '—') + (out.amount ? '\nСумма: ' + Number(out.amount).toLocaleString('ru-RU') + ' ₽' : ''));
      await answer('Оплачено');
      return;
    }
    if ((m = data.match(/^infra:later:([A-Za-z0-9-]{1,60})$/))) {
      await inf.snooze(p, { id: m[1], days: 1, actor: 'owner-telegram' });
      await say('Хорошо, напомню завтра утром.');
      await answer('Напомню позже');
      return;
    }
    if ((m = data.match(/^tokens:paid:(\d{4}-\d{2})$/))) {
      await p.query("INSERT INTO mirazh_ai_thresholds(id,period,threshold) VALUES($1,$2,0) ON CONFLICT (period,threshold) DO NOTHING", [require('node:crypto').randomUUID(), m[1]]);
      await say('Отметил, что пакет токенов пополнен. Пороги расхода снова активны.');
      await answer('Записал');
      return;
    }
    // Новая коллекция у поставщика: «Добавить в каталог» / «Не добавлять».
    if ((m = data.match(/^sc:(add|skip):(.{1,140})$/))) {
      const SC = require('./supplier-collections.cjs');
      const out = await SC.decide(p, { id: m[2], action: m[1], actor: 'owner-telegram' }).catch(() => ({ ok: false }));
      if (!out || !out.ok) { await answer('Коллекция не найдена'); await say('Не нашёл эту коллекцию в списке новых. Возможно, она уже обработана.'); return; }
      if (out.action === 'skip') {
        await answer('Пропущено');
        await say('Хорошо, коллекцию «' + out.title + '» не добавляю. Больше не предложу.');
        return;
      }
      const lines = [];
      if (out.already) lines.push('Коллекция «' + out.title + '» уже в каталоге.');
      else if (out.added) lines.push('Добавил «' + out.title + '»: моделей — ' + out.added + ', размеров — ' + out.sizes + '.');
      else lines.push('По коллекции «' + out.title + '» новых моделей не нашлось — возможно, они уже в каталоге.');
      if (!out.already && out.added) lines.push('Осталось указать цену за м² — ответьте числом на это сообщение, например: 2500');
      if (!out.already && out.added) lines.push('Цена нужна, чтобы коллекция появилась на витрине: без неё карточки скрыты.');
      await say(lines.join('\n'));
      await answer(out.added ? 'Добавлено' : 'Уже в каталоге');
      return;
    }
    await answer('Кнопка устарела');
    return;
  }
  if (update.business_connection) {
    const c = update.business_connection, all = (await setting(p, 'tg-business')) || {};
    const canReply = c.rights ? !!c.rights.can_reply : c.can_reply !== false;
    all[c.id] = { userId: c.user && c.user.id, enabled: c.is_enabled !== false, canReply };
    await saveSetting(p, 'tg-business', all);
    await ctx.notify({ key: 'tg-business:' + c.id + ':' + (c.is_enabled !== false), category: 'system', severity: 'info',
      title: c.is_enabled !== false ? 'ИИ-менеджер подключён к Telegram Business' : 'ИИ-менеджер отключён от Telegram Business',
      body: c.is_enabled !== false ? (canReply ? (ctx.customerAssistant === false ? 'Подключение сохранено. Вы отвечаете покупателям самостоятельно.' : 'Бот отвечает клиентам в ваших личных чатах. Когда вы пишете клиенту сами, бот молчит в этом чате 12 часов.') : 'Дайте боту право отвечать на сообщения в настройках Telegram Business → Чат-боты.') : 'Бот больше не отвечает в ваших чатах.' });
    return;
  }
  const m = update.business_message || update.message;
  if (!m || !m.chat || m.chat.type !== 'private') return;
  const business = !!update.business_message;
  const extra = business ? { business_connection_id: m.business_connection_id } : {};
  const chatKey = (business ? 'tg-b:' : 'tg:') + m.chat.id;
  if (business) {
    const conn = ((await setting(p, 'tg-business')) || {})[m.business_connection_id];
    if (ctx.customerAssistant === false || !conn || !conn.enabled || conn.canReply === false) return;
    if (m.from && String(m.from.id) === String(conn.userId)) { await ai.pause(p, chatKey); return; } // Кемал ответил сам — ИИ молчит до явного возврата
  } else if (owner.isOwner(m.chat.id)) {
    // Owner mode: the verified chat id decides it, never the text of the message.
    if (/^\/start/.test(m.text || '')) { await send(m.chat.id, 'Здравствуйте! Это ваш ИИ бизнес-менеджер «Kilim». Сюда приходят заказы и вопросы покупателей, а ещё можно спросить меня: «отчёт за неделю», «неоплаченные заказы», «что нет в наличии», «посчитай маржу: закупка 12000, продажа 21600», «напиши пост про новые иранские ковры», «объявление для Яндекс Директа». Управление SEO-агентом: /seo status.', {}, ctx.fetch); return; }
    if (/^\/seo(?:\s|$)/i.test(m.text || '')) {
      const seoAgent = require('./seo-agent.cjs');
      const reply = await seoAgent.handleOwnerCommand(p, m.text, { effectivePricing: pool => require('../api/catalog.js').effectivePricing(pool), fetchImpl: ctx.fetch, env: process.env });
      await send(m.chat.id, reply, {}, ctx.fetch); return;
    }
    if (!m.text) return;
    // The owner replies to a notification «… З-261130-1234 …» (or writes «З-261130-1234: ответ»): the answer goes to that buyer.
    const quoted = String((m.reply_to_message && (m.reply_to_message.text || m.reply_to_message.caption)) || '');
    const direct = m.text.match(/^\s*(З-\d{6}-\d{4})\s*[:—-]\s*([\s\S]{2,})$/);
    const fromNote = /↩️ Ответьте на это сообщение/.test(quoted); // only replies to a question notification, never to a report
    const num = (fromNote && (quoted.match(/З-\d{6}-\d{4}/) || [])[0]) || (direct && direct[1]);
    if (num && (fromNote || direct)) {
      const lead = (await p.query('SELECT * FROM mirazh_leads WHERE number=$1', [num])).rows[0];
      let msg;
      const body = direct && !fromNote ? direct[2] : m.text, privateReply = /^\s*лично\s*[:—-]\s*/i.test(body);
      try { msg = lead ? 'Отправил покупателю ' + (await replyToLead(p, lead, body.replace(/^\s*лично\s*[:—-]\s*/i, ''), 'Владелец (Telegram)', { learn: !privateReply })) + '.' : 'Не нашёл заявку ' + num + '.'; }
      catch (e) { msg = 'Не отправилось: ' + (e.message || 'ошибка'); }
      await send(m.chat.id, msg, {}, ctx.fetch); return;
    }
    // Владелец ответил числом на карточку новой коллекции — это цена за м².
    // Срабатывает только когда такая коллекция действительно ждёт цену и в сообщении одно число.
    if (/^\s*(?:цена\s*)?\d{3,6}\s*(?:₽|руб\.?|р\.?)?\s*(?:(?:за|\/)?\s*м(?:2|²))?\s*$/i.test(m.text || '')) {
      const SC = require('./supplier-collections.cjs');
      const waiting = await SC.awaitingPrice(p).catch(() => []);
      const price = waiting.length ? SC.parsePrice(m.text) : null;
      if (price) {
        const out = await SC.setPrice(p, { id: waiting[0].id, pricePerM2: price }).catch(() => ({ ok: false }));
        if (out && out.ok) {
          await send(m.chat.id, 'Записал цену ' + out.price + ' ₽/м² для коллекции «' + out.title + '». Коллекция появится на витрине вместе с обновлением каталога, остатки уже в базе.', {}, ctx.fetch);
          return;
        }
      }
    }
    const typingO = () => call('sendChatAction', { chat_id: m.chat.id, action: 'typing' }, ctx.fetch).catch(() => {});
    typingO(); const keepO = setInterval(typingO, 4500);
    try { await send(m.chat.id, await owner.handle(m, { ...ctx, chatId: String(m.chat.id) }), {}, ctx.fetch); } finally { clearInterval(keepO); }
    return;
  }
  if (m.from && m.from.is_bot) return;
  // Подписка «сообщить, когда появится»: покупатель нажал Start по одноразовой ссылке r_<code>.
  {
    const startMatch = String(m.text || '').match(/^\/start(?:@\w+)?\s+(\S+)/);
    const code = startMatch ? require('./restock.cjs').parseStartPayload(startMatch[1]) : null;
    if (code) {
      const out = await require('./restock.cjs').confirm(p, code, m.chat.id);
      await send(m.chat.id, out.ok
        ? 'Готово: сообщим здесь, как только товар появится. Обещаем писать только по делу.'
        : 'Ссылка уже использована. Найдите нужный ковёр на сайте и подпишитесь заново.', {}, ctx.fetch);
      return;
    }
  }
  if (!(m.text || m.caption || m.voice || m.audio || m.photo?.length || m.document)) return;
  if (ctx.customerAssistant === false) {
    await send(m.chat.id, 'По подбору ковра, наличию и заказу напишите консультанту: ' + ctx.contacts.chat, {}, ctx.fetch);
    return;
  }
  const aiQueue = require('./ai-queue.cjs');
  const salesMod = require('./sales.cjs');
  const salesRules = await salesMod.loadRules(p);
  const rawTxt = String(m.text || m.caption || '').trim();
  const chatPre = await ai.loadChat(p, chatKey).catch(() => ({ state: salesMod.fresh() }));
  const preNorm = ai.norm(rawTxt);
  const prePq = ai.parseQuery(preNorm);
  const prePrefs = salesMod.mergePrefs(chatPre.state?.prefs || {}, prePq, preNorm, ai.COLORS);
  const isExpertPre = !prePq.sz && !prePq.budget && /(?:как\s+(?:определить|понять|проверить|отличить|ухаживать|чистить)|на\s+что\s+(?:обратить|обращать|смотреть)|в\s+чем\s+(?:разница|отличие)|чем\s+отлич|качеств\S*\s+ков|действительно\s+качественн|стоит\s+ли|правда\s+ли)/i.test(preNorm);
  const readyForSelection = !isExpertPre && salesMod.readyToPick(prePrefs, chatPre.state || salesMod.fresh(), preNorm);
  const kind = readyForSelection && aiQueue.isSelectionIntent(rawTxt) ? 'selection' : 'normal';
  const delaySec = (!/^\/start/.test(rawTxt) && process.env.AI_DELAY_WORKER !== 'off')
    ? aiQueue.computeDelaySec(kind, salesRules)
    : 0;
  if (delaySec > 0) {
    const qRes = await aiQueue.enqueueOrMerge(p, {
      chatKey,
      channel: business ? 'business' : 'telegram',
      kind,
      messageObj: m,
      delaySec,
      payload: { chatId: m.chat.id, business, extra }
    });
    if (qRes.ackNeeded) {
      const chatForAck = await ai.loadChat(p, chatKey).catch(() => ({ state: {} }));
      const ackText = aiQueue.buildSelectionAck(rawTxt, chatForAck.state);
      await send(m.chat.id, ackText, extra, ctx.fetch).catch(() => {});
      await aiQueue.markAckSent(p, qRes.id).catch(() => {});
      if (chatForAck.state && Array.isArray(chatForAck.state.usedAcks)) {
        await require('./sales.cjs').saveState(p, chatKey, chatForAck.state).catch(() => {});
      }
    }
    return;
  }
  await inbox.enqueue(p, chatKey, update, m);
  await inbox.drain(p, chatKey, messages => handleBuyer(messages, m.chat.id, chatKey, business, extra, ctx));
}

async function handleBuyer(messages, chatId, chatKey, business, extra, ctx) {
  const p = ctx.pool, m = messages.at(-1);
  const started = Date.now();
  const upstream = ctx.fetch || fetch;
  ctx = {...ctx, fetch:(url, options={})=>{
    const remaining = Math.max(1, (String(url).endsWith('/sendMessage') || String(url).endsWith('/sendPhoto') ? 54000 : 45000) - (Date.now()-started));
    const deadline = AbortSignal.timeout(remaining);
    return upstream(url,{...options,signal:options.signal?AbortSignal.any([options.signal,deadline]):deadline});
  }};
  // In the same burst, the latest explicit constraint wins in the structured profile.
  const textParts = messages.map(message=>String(message.text || message.caption || '').trim()).filter(Boolean);
  const semantic = require('./semantic-consult.cjs').enabled();
  const textLimit = semantic ? 12000 : 4000;
  const attachments = messages.map(message=>message.photo?.at(-1) || (message.document && /^(image\/|application\/pdf)/.test(message.document.mime_type || '') ? message.document : null)).filter(file=>file?.file_id).slice(-4);
  let text = textParts.join('\n').slice(-textLimit);
  const who = { name: [m.from && m.from.first_name, m.from && m.from.last_name].filter(Boolean).join(' ').slice(0, 80), telegramUser: (m.from && m.from.username) || '' };
  // Voice message → text, then the same path as a typed message.
  const voice = messages.findLast(message=>message.voice||message.audio);
  if (voice) {
    const f = await readFile((voice.voice||voice.audio).file_id, ctx.fetch), heard = f && await vision.transcribe(f.buffer, f.mime, ctx.fetch);
    if (!heard && !text) { await send(m.chat.id, 'Не получилось разобрать голосовое сообщение. Напишите, пожалуйста, текстом — артикул, размер или что ищете.', extra, ctx.fetch); return; }
    if (heard) { textParts.push(heard); text = textParts.join('\n').slice(-textLimit); }
  }
  // "Tell me when it is back": t.me/<bot>?start=w_<productId>
  const w = !business && text.match(/^\/start w_([A-Za-z0-9-]{2,60})(?:__(\d{1,2}))?$/);
  if (w) {
    try {
      const lead = await ctx.createLead({ kind: 'waitlist', name: who.name, telegramChat: String(m.chat.id), telegramUser: who.telegramUser, channel: 'telegram', items: [{ id: w[1], size: w[2] ? (((await ai.products(ctx.effectivePricing, p)).find(x => x.id === w[1]) || { sizes: [] }).sizes[Number(w[2])] || {}).label : undefined, qty: 1 }] });
      await send(m.chat.id, `Готово! Как только ковёр появится в наличии, я напишу вам сюда (заявка ${lead.number}). Вопросы можно задать прямо здесь.`, {}, ctx.fetch);
    } catch { await send(m.chat.id, 'Не нашёл этот ковёр. Откройте его на сайте ещё раз или напишите артикул.', {}, ctx.fetch); }
    return;
  }
  if (!business && /^\/start/.test(text)) { await send(m.chat.id, 'Здравствуйте! Я AI-консультант магазина «Kilim». Для какой комнаты выбираете ковёр?', {}, ctx.fetch); return; }
  const chat = await ai.loadChat(p, chatKey);
  const userTurn = {role:'user',text:text || '[фото]',telegramFiles:attachments.map(file=>file.file_id)};
  if (ai.isPaused(chat)) {
    await ai.saveChat(p,chat,[userTurn]);
    return;
  }
  try { await ctx.limit('ai-chat:' + chatKey, 60, 60); } catch {
    console.warn(JSON.stringify({ event: 'kilim.tg.rate_limited', business }));
    await send(m.chat.id, 'Слишком много сообщений подряд — подождите минуту, и я сразу отвечу.', extra, ctx.fetch).catch(() => {});
    return;
  }
  if (text) await pay.linkByNumber(p,text,chatKey,who);
  for (const fragment of semantic ? [] : textParts) {
    const q = ai.norm(fragment);
    chat.state.prefs = sales.mergePrefs(chat.state.prefs,ai.parseQuery(q),q,ai.COLORS);
  }
  const previewCue = /(?:^|\s)(?:пример(?:ь|ьте|ить|ка|ку)|сгенер\S*|визуализац\S*)(?:\s|$)|как (?:он|она|этот ков[её]р) будет смотр|покаж\S* .{0,35}в (?:моем интерьер|моей комнат)/.test(ai.norm(text));
  if (previewCue && chat.state.roomPhoto && !attachments.length && await tryPreview(chatId,text,chat,extra,ctx,userTurn)) return;
  if (chat.state.roomPhoto && Date.now()-Date.parse(chat.state.roomPhoto.seenAt)<=7*86400000) {
    const reference = text.match(/(?:ширина|шириной|длина|длиной)\s+(дивана|кровати|зоны|прохода)\s*[:—-]?\s*(\d{1,3}(?:[.,]\d{1,2})?)\s*(см|метр\S*|м)(?=\s|[.,!]|$)/i);
    if (reference) chat.state.roomPhoto.reference = `${reference[1]}: ${reference[2]} ${reference[3]}`;
  }
  const files = await Promise.all(attachments.map(async item=>({item,file:await readFile(item.file_id,ctx.fetch)})));
  const photos = files.flatMap(({item,file})=>{
    const mime=file && sniffImage(file.buffer);
    return mime?[{fileId:item.file_id,mime,data:file.buffer.toString('base64')}]:[];
  });
  const scene = photos.length ? await interior.plan(photos,text,chat,ctx).catch(()=>null) : null;
  const replyToPreview = chat.state.roomPhoto?.awaitingChoice && /^(?:№\s*)?[1-5][.! ]*$|^(?:перв|втор|трет|четверт|пят)\S*(?: вариант| ков[её]р)?[.! ]*$/i.test(text.trim());
  const wantsPreview = previewCue || replyToPreview || scene?.kind==='interior' && scene.action==='tryon';
  if (scene?.kind==='interior' && photos[scene.photoIndex]) {
    const {amount,photoIndex,...facts}=scene;
    chat.state.roomPhoto={fileId:photos[photoIndex].fileId,seenAt:new Date().toISOString(),facts};
  }
  if (wantsPreview && chat.state.roomPhoto && (!photos.length || scene?.kind==='interior')) {
    if (await tryPreview(chatId,text,chat,extra,ctx,userTurn)) return;
  }
  // An open order is not evidence that an arbitrary photo shows a receipt.
  const paymentText = pay.PAID_WORDS.test(text);
  if (paymentText || scene?.kind==='receipt') {
    const order = await pay.orderOfChat(p,chatKey,'');
    if (order && order.details.payment?.status!=='confirmed') {
      const amount=Number(text.match(/(\d[\d\s]{2,8})\s*(?:₽|руб)/i)?.[1]?.replace(/\s/g,'')) || scene?.amount || null;
      await pay.claim(p,order,{amount,receipt:scene?.kind==='receipt' || !!files.find(({file})=>file?.mime==='application/pdf'),text,notify:ctx.notify});
      const reply='Оплату по заказу '+order.number+(amount?' на '+amount.toLocaleString('ru-RU')+' ₽':'')+' записали. Поступление средств проверит владелец.';
      await sendBuyer(chatId,reply,extra,ctx.fetch);
      await ai.saveChat(p,chat,[userTurn,{role:'model',text:reply}]);
      return;
    }
  }
  if (scene?.kind==='receipt') {
    const reply='Вижу документ об оплате. Укажите номер заказа, к которому он относится.';
    await sendBuyer(chatId,reply,extra,ctx.fetch);
    await ai.saveChat(p,chat,[userTurn,{role:'model',text:reply}]);
    return;
  }
  if (scene?.action==='recommend' && ['interior','carpet'].includes(scene.kind)) {
    const options = interior.recommendations(await ai.products(ctx.effectivePricing,p),scene,chat.state.prefs,chat.state,ctx);
    chat.state.batch=options.map(({product})=>product.id);
    chat.state.shown=[...new Set([...chat.state.shown,...chat.state.batch])];
    chat.state.stage='selection';
    const cards=options.map(({product,size,photo,reason},i)=>({...photo,caption:
      `${i+1}. ${product.name} · ${size.label.split(' · ')[0]}; ${size.retailPrice.toLocaleString('ru-RU')} ₽ · ${ai.status(product,size,ctx.stock)}\n${reason}.\n${ctx.siteUrl}/?product=${encodeURIComponent(product.id)}`}));
    const answer=stripPromise(scene.answer);
    const knownScale=chat.state.prefs.size || chat.state.roomPhoto?.reference;
    const scale=knownScale || scene.kind!=='interior' ? '' : ' Чтобы точнее подобрать размер, подскажите ширину дивана или свободной зоны.';
    const reply=[answer,cards.length?'Показываю варианты из каталога.'+scale:'Точного совпадения с вашими пожеланиями не нашёл. Что можно изменить: оттенок, размер или бюджет?'].filter(Boolean).join('\n\n');
    if (cards.length) {
      const delivered=await sendMedia(chatId,cards,ctx,extra);
      if (!delivered) {
        const failed='Telegram не принял фотографии. Вот варианты со ссылками:\n'+cards.map(card=>card.caption).join('\n\n');
        await send(chatId,failed,extra,ctx.fetch);
      }
    }
    await sendBuyer(chatId,reply,extra,ctx.fetch);
    await ai.saveChat(p,chat,[userTurn,{role:'model',text:reply,products:chat.state.batch}]);
    return;
  }
  if (scene?.action==='answer' && scene.answer && !wantsPreview) {
    const reply=stripPromise(scene.answer);
    if (reply) {
      await sendBuyer(chatId,reply,extra,ctx.fetch);
      await ai.saveChat(p,chat,[userTurn,{role:'model',text:reply}]);
      return;
    }
  }
  if (!text && attachments.length) {
    const reply='Не удалось разобрать фото. Пришлите его как изображение или опишите цвет и стиль комнаты.';
    await sendBuyer(chatId,reply,extra,ctx.fetch);
    await ai.saveChat(p,chat,[userTurn,{role:'model',text:reply}]);
    return;
  }
  if (!text) return;
  // The model needs a few seconds: show «печатает…» in the buyer's chat right away (lasts up to 5 s, renewed while waiting).
  const typing = () => call('sendChatAction', { chat_id: m.chat.id, action: 'typing', ...extra }, ctx.fetch).catch(() => {});
  typing(); const keepTyping = setInterval(typing, 4500);
  let out;
  try { out = await ai.answer(text, chat, { ...ctx, channel: business ? 'business' : 'bot', client: who, images:photos, combined:textParts.length>1, fragments:textParts,
      quote:messages.findLast(message=>message.reply_to_message?.text || message.reply_to_message?.caption)?.reply_to_message?.text ||
        messages.findLast(message=>message.reply_to_message?.caption)?.reply_to_message?.caption }); } finally { clearInterval(keepTyping); }
  if (!out) return;
  let reply = out.reply;
  // The buyer agreed on a carpet in the chat: the order is created in the CRM ONLY if buyer did NOT say «не оформляйте».
  const E = require('./escalation.cjs');
  const Handoff = require('./sales-handoff.cjs');
  // Контакт владельца покупателю. Себе (если пишет сам Кемал) его не показываем.
  const ownerIsBuyer = String(who.telegramUser || '').toLowerCase() === String((ctx.contacts && ctx.contacts.ownerTelegram) || '').toLowerCase();
  const ownerContact = ownerIsBuyer ? '' : Handoff.ownerHandle(ctx.contacts);
  if (out.intent === 'order' && out.order && out.order.leadNumber && !E.noOrderRequested(text)) {
    chat.state.stage = 'checkout';
    if (!/Заказ /.test(reply)) reply += `\n` + Handoff.receiptText({ number: out.order.leadNumber, contact: ownerContact });
  } else if (out.intent === 'order' && out.order && !E.noOrderRequested(text) && !(await pay.orderOfChat(p, chatKey, who.telegramUser))) {
    chat.state.stage = 'checkout';
    try {
      const o = out.order;
      const lead = await ctx.createLead({ kind: 'order', name: o.name || who.name, phone: /^\+?[0-9 ()-]{6,30}$/.test(o.phone || '') ? o.phone : '', telegramUser: who.telegramUser, telegramChat: business ? '' : String(m.chat.id), chatKey, channel: 'telegram',
        region: o.city || '', delivery: o.delivery || '', address: o.address || '', items: [{ id: o.productId, size: o.size, qty: Math.max(1, Math.min(20, Math.round(Number(o.qty) || 1))) }] });
      await L.log(p, { chatKey, channel: 'telegram', kind: 'order', source: 'ai', question: text });
      reply += `\n` + Handoff.receiptText({ number: lead.number, total: lead.total, contact: ownerContact, pending: !!(lead.stock && lead.stock.unknown) });
    } catch (e) {
      console.warn(JSON.stringify({ event: 'kilim.tg.order_error', msg: String(e?.message || 'err').slice(0, 80) }));
      reply += '\nНе удалось автоматически создать заказ — укажите, пожалуйста, телефон и адрес доставки ещё раз.';
    }
  } else if (out.intent === 'paid') {
    const order = await pay.orderOfChat(p, chatKey, who.telegramUser);
    if (order) { await pay.claim(p, order, { amount: out.paidAmount, receipt: false, text, notify: ctx.notify }); chat.state.stage = 'done'; }
  }
  // Смысловая готовность к покупке в Telegram: выбран конкретный ковёр с размером, покупатель спрашивает про
  // оплату/доставку или говорит «беру». Заявка уходит Кемалу сразу — без ожидания, пока покупатель сам догадается
  // назвать телефон. Дубль не создаём: открытый заказ по этому чату уже есть → просто продолжаем.
  // Торг и скидка — сначала решение владельца: заказ в этот момент не оформляем, иначе сделка
  // уйдёт в CRM по старой цене (проверено тестом «Беру, а скидку сделаете?»).
  const bargaining = /скидк|торг|дешевл|снизить цен|discount/i.test(text);
  if (bargaining && !out.handoff && !E.noOrderRequested(text) && !(out.intent === 'order' && out.order)) {
    const f = chat.state && chat.state.focus;
    const fp = f && f.id ? (await ai.products(ctx.effectivePricing, p)).find(x => x.id === f.id) : null;
    if (fp && f.size && fp.sizes.some(x => x.label === f.size)) {
      try {
        await ctx.limit('tg-discount:' + chatKey, 3, 60);
        const brief = require('./sales.cjs').handoffBrief({ question: text, reason: 'индивидуальная скидка / торг', state: chat.state, product: fp, size: fp.sizes.find(x => x.label === f.size) || null, history: chat.history, client: who, channel: 'telegram', intent: 'discount' });
        const lead = await ctx.createLead({ kind: 'ask', reason: 'discount', question: String(text).slice(0, 600), items: [{ id: fp.id, size: f.size, qty: 1 }],
          name: who.name, telegramUser: who.telegramUser, telegramChat: business ? '' : String(m.chat.id), chatKey, bizConn: business ? m.business_connection_id : '', channel: 'telegram',
          comment: brief || ('Согласование цены по выбранному ковру: ' + String(text).slice(0, 400)) });
        reply += '\n' + Handoff.discountText({ contact: ownerContact, number: lead.number });
        await L.log(p, { chatKey, channel: 'telegram', kind: 'discount', source: 'ai', question: text });
      } catch { /* без обещаний */ }
    }
  }
  if (!E.noOrderRequested(text) && !bargaining && !(out.intent === 'order' && out.order)) {
    const sig = Handoff.readiness(text);
    const f = chat.state && chat.state.focus;
    const openOrder = await pay.orderOfChat(p, chatKey, who.telegramUser).catch(() => null);
    if (sig.hot && f && f.id && f.size && !openOrder) {
      const prod = (await ai.products(ctx.effectivePricing, p)).find(x => x.id === f.id);
      if (prod && prod.sizes.some(x => x.label === f.size)) {
        try {
          await ctx.limit('tg-hot:' + chatKey, 3, 60);
          const lead = await ctx.createLead({ kind: 'order', name: who.name, telegramUser: who.telegramUser, telegramChat: business ? '' : String(m.chat.id), chatKey, bizConn: business ? m.business_connection_id : '', channel: 'telegram',
            items: [{ id: prod.id, size: f.size, qty: 1 }], comment: 'Готовность к покупке (' + sig.signal + ') из Telegram: ' + String(text).slice(0, 400) });
          chat.state.stage = 'checkout';
          await L.log(p, { chatKey, channel: 'telegram', kind: 'order', source: 'ai', question: text });
          reply = Handoff.stripIntake(reply) + '\n' + Handoff.buyerText({ number: lead.number, contact: ownerContact, pending: !!(lead.stock && lead.stock.unknown), notified: lead.telegramDelivered });
        } catch { /* не смогли создать заявку — обещаний в ответе нет */ }
      }
    }
  }
  if (out.handoff) {
    // The owner gets a structured qualified-client card (BUG-08: never creates an order when handoff is for price/owner approval).
    const focus = chat.state && chat.state.focus;
    try { await ctx.limit('ai-handoff:' + chatKey, 3, 60); const lead = await ctx.createLead({ kind: 'ask', name: who.name, telegramUser: who.telegramUser, telegramChat: String(m.chat.id), chatKey, bizConn: business ? m.business_connection_id : '', channel: 'telegram', items: focus ? [{ id: focus.id, size: focus.size || undefined, qty: 1 }] : [], question: text.slice(0, 600), reason: out.reason || '', comment: (out.brief || text).slice(0, 2200) });
      reply = ai.handoffText(reply, lead.number, lead.telegramDelivered, out.reason || "");
    } catch {
      out.handoff = false;
      reply = 'Не удалось сохранить обращение владельцу из-за технической ошибки. Передача не состоялась. Вы можете повторить запрос здесь.';
    }
  }
  // Attachments first, then the text: the card of a chosen carpet comes right under its main photo,
  // and «какой номер ближе?» comes right under the numbered photos of a selection.
  // ТЗ §11: намерение и результат разделены. Текст покупателю строится по фактическому результату отправки:
  // если фото не дошли, «Отправил фото» превращается в точную ссылку на карточку и честное объяснение.
  const siteUrl = (ctx.siteUrl || process.env.SITE_URL || 'https://kilim.site');
  const failedDelivery = (total, why) => ({ ok: false, sent: 0, total, failed: [{ reason: why }], messageIds: [], via: 'none' });
  let delivered = null;
  if (out.media && out.media.length) {
    try { delivered = await sendMedia(m.chat.id, out.media, ctx, extra); }
    catch (e) { delivered = failedDelivery(out.media.length, 'exception'); mediaLogger({ event: 'kilim.tg.media_exception', error: String(e && e.message).slice(0, 120) }); }
  } else if (out.selection && out.products && out.products.length) {
    try { delivered = await sendCarpets(m.chat.id, out.products, ctx, extra, true); }
    catch (e) { delivered = failedDelivery(Math.min(out.products.length, 6), 'exception'); }
  }
  const finalReply = delivered ? media.truthfulReply(reply, delivered, { siteUrl, products: out.products || [] }) : reply;
  const sent = await send(m.chat.id, finalReply, extra, ctx.fetch);
  if (!sent.ok) throw Object.assign(new Error('telegram-delivery-failed'),{retryable:true});
  // BUG-06: Only send extra carpet photos when explicitly requested (out.sendPhotos === true); never auto-blast photos on text questions.
  if (!out.media && !out.selection && !out.card && out.sendPhotos === true && out.products && out.products.length && !out.handoff) {
    try {
      const extraResult = await sendCarpets(m.chat.id, out.products, ctx, extra);
      if (extraResult && !extraResult.ok) await send(m.chat.id, media.truthfulReply('', extraResult, { siteUrl, products: out.products || [] }), extra, ctx.fetch);
    } catch {}
  }
  // A handed-over question goes to the manager, but the assistant keeps answering the buyer's other questions;
  // it goes quiet only when the manager writes in the chat himself (12 h, see above).
  await ai.saveChat(p, chat, [userTurn, { role: 'model', text: finalReply, handoff: !!out.handoff, products: out.products || [], media: out.media || [] }]);

}
async function sendBuyer(chatId, text, extra, fetchImpl) {
  const result = await send(chatId,text,extra,fetchImpl);
  if (!result.ok) throw Object.assign(new Error('telegram-delivery-failed'),{retryable:true});
}

function stripPromise(message) {
  return require('./escalation.cjs').stripDeferrals(message);
}

async function tryPreview(chatId,text,chat,extra,ctx,userTurn) {
  const room=chat.state.roomPhoto;
  if (Date.now()-Date.parse(room.seenAt)>7*86400000) {
    chat.state.roomPhoto=null;
    return false;
  }
  const products=await ai.products(ctx.effectivePricing,ctx.pool);
  const byId=new Map(products.filter(p=>(ctx.stock[p.id]||ctx.stock[p.baseId])?.status!=='hidden').map(p=>[p.id,p]));
  const q=ai.norm(text);
  const product=sales.pickRef(q,chat.state,byId,ai.parseQuery(q)) ||
    byId.get(chat.state.focus?.id) || (chat.state.batch.length===1 ? byId.get(chat.state.batch[0]) : null);
  let reply;
  if (!product) {
    room.awaitingChoice=true;
    reply='Какой ковёр примерить? Напишите его номер из подборки или артикул.';
  } else {
    room.awaitingChoice=false;
    try {
      await ctx.limit('visual:'+chat.key,3,1440);
      await ctx.limit('visual-total',30,1440);
      const file=await readFile(room.fileId,ctx.fetch);
      const mime=file && sniffImage(file.buffer);
      if (!mime) throw new Error('room-unavailable');
      const jpeg=await interior.renderPreview(product,chat.state.focus?.id===product.id?chat.state.focus.size:'',{mime,data:file.buffer.toString('base64')},ctx,room.reference);
      const form=new FormData();
      form.append('chat_id',String(chatId));
      for (const [k,v] of Object.entries(extra)) form.append(k,String(v));
      const caption=product.name+' · предварительная визуализация. Оттенок и пропорции могут немного отличаться.';
      form.append('caption',caption);
      form.append('photo',new Blob([jpeg],{type:'image/jpeg'}),'kilim-preview.jpg');
      const response=await (ctx.fetch||fetch)(`https://api.telegram.org/bot${token()}/sendPhoto`,{method:'POST',body:form,signal:AbortSignal.timeout(8000)});
      if (!(await response.json()).ok) throw new Error('telegram-upload');
      chat.state.focus={id:product.id,size:chat.state.focus?.id===product.id?chat.state.focus.size:''};
      await ai.saveChat(ctx.pool,chat,[userTurn,{role:'model',text:caption,products:[product.id]}]);
      return true;
    } catch (e) {
      reply=e.status===429?'Лимит примерок исчерпан. Могу помочь подобрать ковёр по цвету и размеру.'
        : e.message==='room-unavailable'?'Фото комнаты больше недоступно. Пришлите его ещё раз, и я смогу использовать этот снимок для примерки.'
        : 'Сейчас не удалось сделать примерку. Могу подсказать по сочетанию с интерьером или показать фото ковра.';
    }
  }
  await sendBuyer(chatId,reply,extra,ctx.fetch);
  await ai.saveChat(ctx.pool,chat,[userTurn,{role:'model',text:reply}]);
  return true;
}
async function processDelayQueue(pool, ctx) {
  const aiQueue = require('./ai-queue.cjs');
  const due = await aiQueue.claimDue(pool, 5);
  for (const job of due) {
    try {
      const chat = await ai.loadChat(pool, job.chat_key);
      if (ai.isPaused(chat)) {
        await aiQueue.markCancelled(pool, job.id, 'owner_takeover');
        continue;
      }
      const pl = job.payload || {};
      const msgs = Array.isArray(job.messages) ? job.messages : [];
      if (!msgs.length || !pl.chatId) { await aiQueue.markCancelled(pool, job.id, 'empty'); continue; }
      await handleBuyer(msgs, pl.chatId, job.chat_key, Boolean(pl.business), pl.extra || {}, { ...ctx, pool });
      await aiQueue.markDone(pool, job.id);
    } catch (e) {
      console.error('delay-queue job failed', job.id, e.message);
      await aiQueue.markCancelled(pool, job.id, 'error:' + String(e.message || '').slice(0, 80)).catch(() => {});
    }
  }
  return due.length;
}
module.exports = { configured, verify, webhookSecret, connect, ensure, status, handle, processDelayQueue, send, call, replyToLead, sendMedia, sendCarpets };
