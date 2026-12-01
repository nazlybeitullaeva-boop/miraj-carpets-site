'use strict';
// Telegram: the bot answers buyers (in Kemal's own chats via Telegram Business, and in the bot chat),
// takes "tell me when it is back in stock" requests and hands unanswered questions to Kemal.
// Only TELEGRAM_BOT_TOKEN is needed; the webhook secret is derived from it unless TELEGRAM_WEBHOOK_SECRET is set.
const { createHmac, timingSafeEqual } = require('node:crypto');
const ai = require('./ai.cjs');
const owner = require('./owner-agent.cjs');
const vision = require('./vision.cjs');
const pay = require('./chatpay.cjs');
const memory = require('./memory.cjs');
const visualize = require('./visualize.cjs');
const M = require('./manager.cjs');
// Downloads a file the buyer sent (receipt), up to 4 MB.
async function readFile(fileId, fetchImpl = fetch) {
  const f = await call('getFile', { file_id: fileId }, fetchImpl);
  if (!f.ok || !f.result || !f.result.file_path || f.result.file_size > 4 * 1024 * 1024) return null;
  try { const r = await fetchImpl(`https://api.telegram.org/file/bot${token()}/${f.result.file_path}`, { signal: AbortSignal.timeout(15000) }); if (!r.ok) return null; const mime = /\.(oga|ogg|opus)$/i.test(f.result.file_path) ? 'audio/ogg' : /\.mp3$/i.test(f.result.file_path) ? 'audio/mpeg' : /\.(m4a|mp4)$/i.test(f.result.file_path) ? 'audio/mp4' : /\.wav$/i.test(f.result.file_path) ? 'audio/wav' : /\.pdf$/i.test(f.result.file_path) ? 'application/pdf' : /\.png$/i.test(f.result.file_path) ? 'image/png' : 'image/jpeg'; return { buffer: Buffer.from(await r.arrayBuffer()), mime }; } catch { return null; }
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
async function replyToLead(p, lead, raw, by) {
  const text = String(raw || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000);
  if (text.length < 2) throw Object.assign(new Error('Напишите ответ'), { status: 400 });
  const d = lead.details || {}; let where;
  if (d.telegramChat && configured()) { const r = await send(d.telegramChat, text, d.bizConn ? { business_connection_id: d.bizConn } : {}); if (!r.ok) throw Object.assign(new Error('Telegram не доставил ответ'), { status: 502 }); where = 'в Telegram'; if (d.chatKey) await ai.ownerReply(p, d.chatKey, text); }
  else if (d.visitorId) { await ai.ownerReply(p, 'web:' + d.visitorId, text); where = 'в чат на сайте'; }
  else throw Object.assign(new Error('У этой заявки нет чата — ответьте по телефону или в мессенджере'), { status: 409 });
  const replies = [...(d.replies || []), { text, at: new Date().toISOString(), by }].slice(-20);
  const memKey = d.chatKey || (d.visitorId ? 'web:' + d.visitorId : '');
  if (memKey) await memory.update(p, memKey, mm => { memory.resolvePending(mm, lead.number, text); return mm; });
  await p.query("UPDATE mirazh_leads SET details=$2,status=CASE WHEN status='new' THEN 'in_work' ELSE status END,handled_by=$3,updated_at=now() WHERE id=$1", [lead.id, JSON.stringify({ ...d, replies }), by]);
  return where;
}
// Questions the assistant handed over and nobody answered for 30 minutes: one reminder per question (runs on bot traffic, at most every 10 minutes).
let staleCheck = 0;
async function remindStale(p, notify) {
  if (Date.now() - staleCheck < 600000) return; staleCheck = Date.now();
  const rows = (await p.query("SELECT id,number,details,created_at FROM mirazh_leads WHERE status='new' AND kind='consult' AND created_at < $1 AND created_at > $2 ORDER BY created_at LIMIT 20", [new Date(Date.now() - 30 * 60000), new Date(Date.now() - 2 * 86400000)])).rows
    .filter(l => l.details && l.details.sub === 'ask' && !(l.details.replies || []).length);
  for (const l of rows) await notify({ key: 'ask-stale:' + l.id, category: 'lead', severity: 'warning', title: `Покупатель ждёт ответа · ${l.number}`, body: `Вопрос: ${String(l.details.comment || '').slice(0, 300)}\nАссистент обещал вернуться с ответом. ↩️ Ответьте на это сообщение — ответ уйдёт покупателю.` });
}
async function sendCarpets(chatId, ids, ctx, extra = {}) {
  const site = (ctx.siteUrl || process.env.SITE_URL || 'https://uzor-doma.vercel.app').replace(/\/$/, '');
  const list = await ai.products(ctx.effectivePricing, ctx.pool), byId = new Map(list.map(x => [x.id, x]));
  const media = [];
  for (const id of ids.slice(0, 3)) {
    const p = byId.get(id), src = p && (p.photos || []).map(x => x && x.src).find(s => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(s || ''));
    if (!src) continue;
    const s0 = p.sizes.filter(s => s.retailPrice).sort((a, b) => a.retailPrice - b.retailPrice)[0];
    media.push({ id, type: 'photo', media: site + '/api/product?img=' + encodeURIComponent(src),
      caption: `${p.name}${s0 ? '\nот ' + Number(s0.retailPrice).toLocaleString('ru-RU') + ' ₽' + (s0.perMeter ? ' за пог. м' : ' за ' + String(s0.label).split(' · ')[0]) : ''}\n${site}/?product=${encodeURIComponent(p.id)}` });
  }
  // Returns the ids of the carpets whose photos reached the buyer (they are remembered as M… in the memory).
  let r = null;
  if (media.length === 1) r = await call('sendPhoto', { chat_id: chatId, photo: media[0].media, caption: media[0].caption, ...extra }, ctx.fetch);
  if (media.length > 1) r = await call('sendMediaGroup', { chat_id: chatId, media: media.map(({ id: _id, ...x }) => x), ...extra }, ctx.fetch);
  return r && r.ok ? media.map(x => x.id) : [];
}
const send = (chatId, text, extra = {}, fetchImpl) => call('sendMessage', { chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true, ...extra }, fetchImpl);

// ctx: { pool, contacts, effectivePricing, stock, limit, createLead, notify, siteUrl, fetch }
async function handle(update, ctx) {
  const p = ctx.pool, started = Date.now();
  // Telegram re-sends an update it thinks was not delivered (slow answer, restart): each update is handled once.
  if (update.update_id != null) {
    try { if (!(await p.query('INSERT INTO mirazh_tg_updates(update_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING update_id', [String(update.update_id)])).rows.length) return; } catch {}
  }
  try { await remindStale(p, ctx.notify); } catch {}
  if (update.business_connection) {
    const c = update.business_connection, all = (await setting(p, 'tg-business')) || {};
    const canReply = c.rights ? !!c.rights.can_reply : c.can_reply !== false;
    all[c.id] = { userId: c.user && c.user.id, enabled: c.is_enabled !== false, canReply };
    await saveSetting(p, 'tg-business', all);
    await ctx.notify({ key: 'tg-business:' + c.id + ':' + (c.is_enabled !== false), category: 'system', severity: 'info',
      title: c.is_enabled !== false ? 'ИИ-менеджер подключён к Telegram Business' : 'ИИ-менеджер отключён от Telegram Business',
      body: c.is_enabled !== false ? (canReply ? 'Бот отвечает клиентам в ваших личных чатах. Когда вы пишете клиенту сами, бот молчит в этом чате 12 часов.' : 'Дайте боту право отвечать на сообщения в настройках Telegram Business → Чат-боты.') : 'Бот больше не отвечает в ваших чатах.' });
    return;
  }
  const m = update.business_message || update.message;
  if (!m || !m.chat || m.chat.type !== 'private') return;
  const business = !!update.business_message;
  const extra = business ? { business_connection_id: m.business_connection_id } : {};
  const chatKey = (business ? 'tg-b:' : 'tg:') + m.chat.id;
  if (business) {
    const conn = ((await setting(p, 'tg-business')) || {})[m.business_connection_id];
    if (!conn || !conn.enabled || conn.canReply === false) return;
    if (m.from && String(m.from.id) === String(conn.userId)) { // Kemal answers himself: the bot is quiet 12 h and remembers what he said
      await ai.pause(p, chatKey, 12);
      if (m.text) { try { const c = await ai.loadChat(p, chatKey); await ai.saveChat(p, c, [{ role: 'model', text: m.text, owner: true, at: new Date().toISOString() }]); } catch {} }
      return;
    }
  } else if (owner.isOwner(m.chat.id)) {
    // Owner mode: the verified chat id decides it, never the text of the message.
    if (/^\/start/.test(m.text || '')) { await send(m.chat.id, 'Здравствуйте! Это ваш ИИ бизнес-менеджер «Kilim». Сюда приходят заказы и вопросы покупателей, а ещё можно спросить меня: «отчёт за неделю», «неоплаченные заказы», «что нет в наличии», «посчитай маржу: закупка 12000, продажа 21600», «напиши пост про новые иранские ковры», «объявление для Яндекс Директа».', {}, ctx.fetch); return; }
    if (!m.text) return;
    // The owner replies to a notification «… З-261130-1234 …» (or writes «З-261130-1234: ответ»): the answer goes to that buyer.
    const quoted = String((m.reply_to_message && (m.reply_to_message.text || m.reply_to_message.caption)) || '');
    const direct = m.text.match(/^\s*(З-\d{6}-\d{4})\s*[:—-]\s*([\s\S]{2,})$/);
    const fromNote = /↩️ Ответьте на это сообщение/.test(quoted); // only replies to a question notification, never to a report
    const num = (fromNote && (quoted.match(/З-\d{6}-\d{4}/) || [])[0]) || (direct && direct[1]);
    if (num && (fromNote || direct)) {
      const lead = (await p.query('SELECT * FROM mirazh_leads WHERE number=$1', [num])).rows[0];
      let msg;
      try { msg = lead ? 'Отправил покупателю ' + (await replyToLead(p, lead, direct && !fromNote ? direct[2] : m.text, 'Владелец (Telegram)')) + '.' : 'Не нашёл заявку ' + num + '.'; }
      catch (e) { msg = 'Не отправилось: ' + (e.message || 'ошибка'); }
      await send(m.chat.id, msg, {}, ctx.fetch); return;
    }
    const typingO = () => call('sendChatAction', { chat_id: m.chat.id, action: 'typing' }, ctx.fetch).catch(() => {});
    typingO(); const keepO = setInterval(typingO, 4500);
    try { await send(m.chat.id, await owner.handle(m, { ...ctx, chatId: String(m.chat.id) }), {}, ctx.fetch); } finally { clearInterval(keepO); }
    return;
  }
  if (m.from && m.from.is_bot) return;
  let text = String(m.text || '');
  const who = { name: [m.from && m.from.first_name, m.from && m.from.last_name].filter(Boolean).join(' ').slice(0, 80), telegramUser: (m.from && m.from.username) || '' };
  // Voice message → text, then the same path as a typed message.
  const voice = m.voice || m.audio || (m.video_note ? null : null);
  if (!text && voice) {
    const f = await readFile(voice.file_id, ctx.fetch), heard = f && await vision.transcribe(f.buffer, f.mime, ctx.fetch);
    if (!heard) { await send(m.chat.id, 'Не получилось разобрать голосовое сообщение 🙏 Напишите, пожалуйста, текстом — артикул, размер или что ищете.', extra, ctx.fetch); return; }
    text = heard;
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
  if (!business && /^\/start/.test(text)) { await send(m.chat.id, 'Здравствуйте! Я менеджер-консультант магазина ковров «Kilim». Напишите артикул, размер или что ищете — подскажу цену, наличие и доставку.', {}, ctx.fetch); return; }
  // An order made on the site and sent here: the chat now belongs to it.
  if (text) { try { await pay.linkByNumber(p, text, chatKey, who); } catch {} }
  // Payment: "оплатил/перевёл…" or a receipt photo/file in a chat with an open order goes straight to the CRM.
  const receiptFile = (m.photo && m.photo.length && m.photo[m.photo.length - 1]) || (m.document && /^(image\/|application\/pdf)/.test(m.document.mime_type || '') ? m.document : null);
  const caption = String(m.caption || '');
  if (receiptFile || pay.PAID_WORDS.test(text) || pay.PAID_WORDS.test(caption)) {
    const order = await pay.orderOfChat(p, chatKey, who.telegramUser);
    if (order && !(order.details.payment && order.details.payment.status === 'confirmed')) {
      let amount = Number(((text + ' ' + caption).match(/(\d[\d\s]{2,8})\s*(?:₽|р\b|руб)/i) || [])[1]?.replace(/\s/g, '')) || null, receipt = !!receiptFile;
      if (receiptFile && !amount) { const r = await readFile(receiptFile.file_id, ctx.fetch); if (r) { const seen = await pay.readReceipt(r.buffer, r.mime, ctx.fetch); if (seen && seen.amount) amount = seen.amount; } }
      await pay.claim(p, order, { amount, receipt, text: text || caption, notify: ctx.notify });
      await send(m.chat.id, `Спасибо! Оплату по заказу ${order.number}${amount ? ' на ' + Number(amount).toLocaleString('ru-RU') + ' ₽' : ''} записали — проверим поступление и подтвердим здесь.`, extra, ctx.fetch);
      return;
    }
  }
  // A photo of a room, of a carpet or a screenshot: the model looks at it itself, in the context of the conversation.
  // The photo is remembered with its Telegram file id, so «на том фото», «эти ковры» work the next day too.
  const photo = (m.photo && m.photo.length && m.photo[m.photo.length - 1]) || (m.document && /^image\//.test(m.document.mime_type || '') ? m.document : null);
  if (!text && caption) text = caption;
  if (!text && !photo) return; // stickers and files: the manager sees them in the chat
  const chat0 = await ai.loadChat(p, chatKey);
  if (chat0.legacy) await ai.saveChat(p, chat0, []); // a chat from before the memory: its history moves into the messages first
  let mediaId = null;
  if (photo) await memory.update(p, chatKey, mm => { mediaId = memory.addMedia(mm, { kind: 'client', by: 'client', fileId: photo.file_id, desc: caption ? 'подпись: ' + caption.slice(0, 200) : '' }).id; return mm; });
  // The buyer's message is stored before the answer: nothing is lost if the model fails, the server restarts or
  // two messages arrive at the same moment.
  const mySeq = memory.nextSeq();
  await memory.append(p, chatKey, [{ role: 'user', text: (photo ? '[фото] ' : '') + (text || ''), seq: mySeq, media: mediaId ? [mediaId] : [] }]);
  if (ai.isPaused(chat0)) return;
  try { await ctx.limit('ai-chat:' + chatKey, 20, 60); } catch { return; } // flood: stay silent
  // The model needs a few seconds: show «печатает…» in the buyer's chat right away (lasts up to 5 s, renewed while waiting).
  const typing = () => call('sendChatAction', { chat_id: m.chat.id, action: 'typing', ...extra }, ctx.fetch).catch(() => {});
  typing(); const keepTyping = setInterval(typing, 4500);
  let out, chat, mem;
  try {
    // Several messages in a row (or an album of photos): wait a moment; the newest message answers all of them.
    const wait = debounceMs();
    if (wait) {
      await new Promise(r => setTimeout(r, wait));
      if ((await p.query("SELECT 1 FROM mirazh_ai_messages WHERE chat_key=$1 AND role='user' AND seq > $2 LIMIT 1", [chatKey, mySeq])).rows.length) return;
    }
    chat = await ai.loadChat(p, chatKey); mem = await memory.get(p, chatKey);
    // Photos of the messages not answered yet go to the model (up to 4).
    const unanswered = []; for (let i = chat.history.length - 1; i >= 0 && chat.history[i].role === 'user'; i--) unanswered.unshift(chat.history[i]);
    const images = [];
    for (const id of unanswered.flatMap(h => h.media || []).slice(-4)) {
      const e = (mem.media || []).find(x => x.id === id), f = e && e.fileId ? await readFile(e.fileId, ctx.fetch) : null;
      if (f && /^image\//.test(f.mime)) images.push({ mime: f.mime, data: f.buffer.toString('base64'), id, fileId: e.fileId });
    }
    out = await ai.answer(text, chat, { ...ctx, channel: business ? 'business' : 'bot', userSaved: true, images, canSendImages: true, loadMedia: loadMedia(ctx.fetch) });
  } finally { clearInterval(keepTyping); }
  if (!out) return;
  let reply = out.reply, lead = null;
  // A handed-over question becomes a real request with a number; the buyer is told the number, not a vague «уточню».
  if (out.handoff) {
    const open = (mem.pending || []).find(x => x.status === 'open');
    try {
      await ctx.limit('ai-handoff:' + chatKey, 3, 60);
      lead = await ctx.createLead({ kind: 'ask', name: who.name, telegramUser: who.telegramUser, telegramChat: String(m.chat.id), chatKey, bizConn: business ? m.business_connection_id : '', channel: 'telegram', comment: text.slice(0, 1000) });
      await memory.update(p, chatKey, mm => { memory.addPending(mm, { lead: lead.number, question: text, reason: out.handoffReason || 'other' }); return mm; });
    } catch {}
    const note = ai.handoffNote(lead, open && open.lead);
    reply += note ? '\n\n' + note : '\n\nПередать вопрос автоматически не получилось — напишите, пожалуйста, менеджеру напрямую' + (M.contactLine(ctx.contacts || {}) ? ': ' + M.contactLine(ctx.contacts || {}) : '') + '.';
  }
  // The buyer agreed on a carpet in the chat: the order is created in the CRM from the conversation.
  if (out.intent === 'order' && out.order && !(await pay.orderOfChat(p, chatKey, who.telegramUser))) {
    try {
      const o = out.order;
      const order = await ctx.createLead({ kind: 'order', name: o.name || who.name, phone: /^\+?[0-9 ()-]{6,30}$/.test(o.phone || '') ? o.phone : '', telegramUser: who.telegramUser, telegramChat: business ? '' : String(m.chat.id), chatKey, channel: 'telegram',
        region: o.city || '', delivery: o.delivery || '', address: o.address || '', items: [{ id: o.productId, size: o.size, qty: Math.max(1, Math.min(20, Math.round(Number(o.qty) || 1))) }] });
      reply += `\nЗаказ ${order.number} оформлен${order.total ? ', сумма ' + Number(order.total).toLocaleString('ru-RU') + ' ₽' : ''}. Менеджер подтвердит наличие и доставку.`;
    } catch {}
  } else if (out.intent === 'paid') {
    const order = await pay.orderOfChat(p, chatKey, who.telegramUser);
    if (order) await pay.claim(p, order, { amount: out.paidAmount, receipt: false, text, notify: ctx.notify });
  }
  await send(m.chat.id, reply, extra, ctx.fetch);
  // Photos of the carpets the answer is about (up to 3), each with name, price and a link to its card — remembered as M….
  let sentIds = [];
  if (out.products && out.products.length && !out.handoff && !(out.visuals || []).length) { try { sentIds = await sendCarpets(m.chat.id, out.products, ctx, extra); } catch {} }
  let mediaIds = [];
  if (sentIds.length) await memory.update(p, chatKey, mm => { mediaIds = sentIds.map(id => memory.addMedia(mm, { kind: 'product', by: 'assistant', productId: id }).id); return mm; });
  await ai.saveChat(p, chat, [{ role: 'model', text: reply, handoff: !!out.handoff, products: out.handoff ? [] : (out.products || []), media: mediaIds, lead: lead ? lead.number : undefined }]);
  if ((out.visuals || []).length) await deliverVisuals(m.chat.id, out.visuals, { ...ctx, chat, chatKey, extra, started });
}
// Generated interiors: made one by one within the time the platform gives a request (~60 s), sent as photos with the
// «визуализация» label, remembered (M…). What did not fit stays an unfinished task («ещё» — and it is made next).
// A failure is said plainly, with the reason, and the real photos of the carpet are sent instead.
async function deliverVisuals(chatId, tasks, ctx) {
  const p = ctx.pool, deadline = ctx.started + (Number(process.env.AI_VISUAL_BUDGET_MS) || 50000), done = [], failed = [], left = [];
  for (const t of tasks) {
    if (done.length && Date.now() > deadline - 22000) { left.push(t); continue; } // one image takes 10–30 s
    call('sendChatAction', { chat_id: chatId, action: 'upload_photo', ...ctx.extra }, ctx.fetch).catch(() => {});
    let roomPhoto = null;
    if (t.roomMedia && t.roomMedia.fileId) { const f = await readFile(t.roomMedia.fileId, ctx.fetch); roomPhoto = f && { mime: f.mime, data: f.buffer.toString('base64') }; }
    try {
      const img = await visualize.render({ ...t, roomPhoto }, { fetch: ctx.fetch, oidc: ctx.oidc || '', pool: p });
      const r = await sendPhotoFile(chatId, img.buffer, img.caption, ctx.extra, ctx.fetch);
      if (!r || !r.ok) throw Object.assign(new Error('Telegram не принял изображение'), { code: 'telegram' });
      const ph = r.result && r.result.photo; done.push({ t, img, fileId: ph && ph.length ? ph[ph.length - 1].file_id : '' });
    } catch (e) { failed.push({ t, e }); if (['unavailable', 'limit'].includes(e.code)) { left.push(...tasks.slice(tasks.indexOf(t) + 1)); break; } }
  }
  const name = t => t.product ? t.product.name : t.productId;
  let ids = [];
  await memory.update(p, ctx.chatKey, mm => {
    ids = done.map(d => memory.addMedia(mm, { kind: 'generated', by: 'assistant', productId: d.t.productId, fileId: d.fileId, room: d.img.room, style: d.img.style }).id);
    const keep = (mm.tasks || []).filter(x => !tasks.some(t => t.productId === x.productId));
    mm.tasks = [...keep, ...left.map(t => ({ type: 'interior', productId: t.productId, room: t.room, style: t.style, at: new Date().toISOString() }))];
    return mm;
  });
  const lines = [];
  if (failed.length) {
    const why = failed[0].e && failed[0].e.code === 'unavailable' ? 'генерация изображений сейчас не подключена' : failed[0].e && failed[0].e.code === 'limit' ? 'на сегодня исчерпан лимит визуализаций' : 'сервис генерации изображений вернул ошибку';
    lines.push(done.length ? `Ещё ${failed.length} ${failed.length > 1 ? 'варианта' : 'вариант'} сделать не получилось: ${why}.` : `Сделать визуализацию не получилось: ${why}. Это техническая проблема с нашей стороны — я сообщил о ней. Пока пришлю реальные фото ковра.`);
    if (ctx.notify && !done.length) { try { await ctx.notify({ key: 'ai-image-error:' + new Date().toISOString().slice(0, 13), category: 'system', severity: 'warning', title: 'ИИ-менеджер: не работает генерация интерьеров', body: `Причина: ${why}${failed[0].e && failed[0].e.message ? ' (' + String(failed[0].e.message).slice(0, 200) + ')' : ''}. Проверьте GEMINI_API_KEY / GEMINI_IMAGE_MODEL или Vercel AI Gateway.` }); } catch {} }
  }
  if (left.length && done.length) lines.push(`Сделал ${done.length} из ${done.length + left.length}. Напишите «ещё» — пришлю остальные (${[...new Set(left.map(name))].join(', ')}).`);
  if (lines.length) await send(chatId, lines.join('\n'), ctx.extra, ctx.fetch);
  if (failed.length && !done.length) { try { await sendCarpets(chatId, [...new Set(failed.map(f => f.t.productId))], ctx, ctx.extra); } catch {} }
  const turns = [];
  if (done.length) turns.push({ role: 'model', text: '[отправлены интерьерные визуализации: ' + done.map(d => `${name(d.t)} — ${d.img.room || 'интерьер'}${d.img.style ? ', ' + d.img.style : ''}`).join('; ') + ']', media: ids, products: [...new Set(done.map(d => d.t.productId))] });
  if (lines.length) turns.push({ role: 'model', text: lines.join('\n') });
  if (turns.length) await ai.saveChat(p, ctx.chat, turns);
  return { done: done.length, failed: failed.length, left: left.length };
}
async function sendPhotoFile(chatId, buffer, caption, extra = {}, fetchImpl = fetch) {
  const f = new FormData(); f.append('chat_id', String(chatId));
  for (const [k, v] of Object.entries(extra || {})) f.append(k, String(v));
  f.append('caption', String(caption || '').slice(0, 1000));
  f.append('photo', new Blob([buffer], { type: 'image/jpeg' }), 'interior.jpg');
  try { const r = await fetchImpl(`https://api.telegram.org/bot${token()}/sendPhoto`, { method: 'POST', body: f, signal: AbortSignal.timeout(20000) }); return await r.json(); } catch { return { ok: false }; }
}
const loadMedia = fetchImpl => async e => { const f = e && e.fileId ? await readFile(e.fileId, fetchImpl) : null; return f && /^image\//.test(f.mime) ? { mime: f.mime, data: f.buffer.toString('base64') } : null; };
const debounceMs = () => { const v = Number(process.env.AI_DEBOUNCE_MS); return Number.isFinite(v) && v >= 0 ? Math.min(v, 5000) : process.env.NODE_ENV === 'test' ? 0 : 1800; };
module.exports = { configured, verify, webhookSecret, connect, ensure, status, handle, send, call, replyToLead, deliverVisuals, sendPhotoFile };
