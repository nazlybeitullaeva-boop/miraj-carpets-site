'use strict';
// Telegram: the bot answers buyers (in Kemal's own chats via Telegram Business, and in the bot chat),
// takes "tell me when it is back in stock" requests and hands unanswered questions to Kemal.
// Only TELEGRAM_BOT_TOKEN is needed; the webhook secret is derived from it unless TELEGRAM_WEBHOOK_SECRET is set.
const { createHmac, timingSafeEqual } = require('node:crypto');
const ai = require('./ai.cjs');
const owner = require('./owner-agent.cjs');
const vision = require('./vision.cjs');
const pay = require('./chatpay.cjs');
const E = require('./escalation.cjs');
const { contactLine } = require('./manager.cjs');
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
  await p.query("UPDATE mirazh_leads SET details=$2,status=CASE WHEN status='new' THEN 'in_work' ELSE status END,handled_by=$3,updated_at=now() WHERE id=$1", [lead.id, JSON.stringify({ ...d, replies }), by]);
  // The conversation state follows: an L3 chat now belongs to the person, an answered L2 question returns the chat to the AI.
  const chatKey = d.chatKey || (d.visitorId ? 'web:' + d.visitorId : d.telegramChat ? 'tg:' + d.telegramChat : '');
  try { if (d.escalation || d.sub === 'ask' || d.sub === 'handoff') await E.ownerReplied(p, chatKey, lead); } catch {}
  return where;
}
// Questions the assistant handed over and nobody answered for 30 minutes: one reminder per question (runs on bot traffic, at most every 10 minutes).
// L2 and L3 thresholds are configurable (escalation.remindMinutes).
let staleCheck = 0;
async function remindStale(p, notify) {
  if (Date.now() - staleCheck < 120000) return; staleCheck = Date.now();
  const cfg = await E.config(p), minM = Math.min(cfg.remindMinutes.L2, cfg.remindMinutes.L3);
  const rows = (await p.query("SELECT id,number,details,created_at FROM mirazh_leads WHERE status='new' AND kind='consult' AND created_at < $1 AND created_at > $2 ORDER BY created_at LIMIT 20", [new Date(Date.now() - minM * 60000), new Date(Date.now() - 2 * 86400000)])).rows
    .filter(l => l.details && (l.details.sub === 'ask' || l.details.sub === 'handoff') && !(l.details.replies || []).length)
    .filter(l => Date.now() - new Date(l.created_at).getTime() >= (l.details.sub === 'handoff' ? cfg.remindMinutes.L3 : cfg.remindMinutes.L2) * 60000);
  for (const l of rows) {
    const esc = l.details.escalation;
    await notify({ key: 'ask-stale:' + l.id, category: 'lead', severity: l.details.sub === 'handoff' ? 'critical' : 'warning', title: `Покупатель ждёт ответа · ${l.number}`,
      body: `${esc ? esc.reasonText + '\n❗ ' + esc.question : 'Вопрос: ' + String(l.details.comment || '').slice(0, 300)}\nАссистент обещал вернуться с ответом. ↩️ Ответьте на это сообщение — ответ уйдёт покупателю.\nВернуть диалог ИИ: /ai ${l.number}` });
  }
}
async function sendCarpets(chatId, ids, ctx, extra = {}) {
  const site = (ctx.siteUrl || process.env.SITE_URL || 'https://uzor-doma.vercel.app').replace(/\/$/, '');
  const list = await ai.products(ctx.effectivePricing, ctx.pool), byId = new Map(list.map(x => [x.id, x]));
  const media = [];
  for (const id of ids.slice(0, 3)) {
    const p = byId.get(id), src = p && (p.photos || []).map(x => x && x.src).find(s => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(s || ''));
    if (!src) continue;
    const s0 = p.sizes.filter(s => s.retailPrice).sort((a, b) => a.retailPrice - b.retailPrice)[0];
    media.push({ type: 'photo', media: site + '/api/product?img=' + encodeURIComponent(src),
      caption: `${p.name}${s0 ? '\nот ' + Number(s0.retailPrice).toLocaleString('ru-RU') + ' ₽' + (s0.perMeter ? ' за пог. м' : ' за ' + String(s0.label).split(' · ')[0]) : ''}\n${site}/?product=${encodeURIComponent(p.id)}` });
  }
  if (media.length === 1) return call('sendPhoto', { chat_id: chatId, photo: media[0].media, caption: media[0].caption, ...extra }, ctx.fetch);
  if (media.length > 1) return call('sendMediaGroup', { chat_id: chatId, media, ...extra }, ctx.fetch);
}
const send = (chatId, text, extra = {}, fetchImpl) => call('sendMessage', { chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true, ...extra }, fetchImpl);

// ctx: { pool, contacts, effectivePricing, stock, limit, createLead, notify, siteUrl, fetch }
async function handle(update, ctx) {
  const p = ctx.pool;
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
    if (m.from && String(m.from.id) === String(conn.userId)) { // Kemal answers himself: the chat is his until he is idle
      const cfg = await E.config(p); await ai.pause(p, chatKey, cfg.humanIdleHours);
      try { const conv = await E.load(p, chatKey, 'business'); if (conv.state === 'RESOLVED') E.transition(conv, 'REOPENED', 'owner wrote'); if (E.transition(conv, 'HUMAN_ACTIVE', 'owner wrote in the chat')) { conv.data.humanAt = new Date().toISOString(); if (conv.data.issue && conv.data.issue.escalated) conv.data.issue.ownerAnswered = true; } await E.save(p, conv); } catch {}
      return;
    }
  } else if (owner.isOwner(m.chat.id)) {
    // Owner mode: the verified chat id decides it, never the text of the message.
    if (/^\/start/.test(m.text || '')) { await send(m.chat.id, 'Здравствуйте! Это ваш ИИ бизнес-менеджер «Kilim». Сюда приходят заказы и вопросы покупателей, а ещё можно спросить меня: «отчёт за неделю», «неоплаченные заказы», «что нет в наличии», «посчитай маржу: закупка 12000, продажа 21600», «напиши пост про новые иранские ковры», «объявление для Яндекс Директа». Команды по диалогам: /ai З-… — вернуть диалог ИИ, /human З-… — веду сам, /done З-… — решено, /stats — качество ИИ-менеджера.', {}, ctx.fetch); return; }
    if (!m.text) return;
    // The owner replies to a notification «… З-261130-1234 …» (or writes «З-261130-1234: ответ»): the answer goes to that buyer.
    const quoted = String((m.reply_to_message && (m.reply_to_message.text || m.reply_to_message.caption)) || '');
    const direct = m.text.match(/^\s*(З-\d{6}-\d{4})\s*[:—-]\s*([\s\S]{2,})$/);
    const fromNote = /↩️ Ответьте на это сообщение/.test(quoted); // only replies to a question notification, never to a report
    // Commands: /ai З-… (back to the assistant), /human З-… (I take it), /done З-… (solved), /stats (quality of the AI manager).
    const cmd = m.text.match(/^\s*\/(ai|human|take|done|stats)(?:@\w+)?\s*(З-\d{6}-\d{4})?\s*$/i);
    if (cmd) {
      let msg;
      try {
        if (cmd[1].toLowerCase() === 'stats') msg = E.metricsText(await E.metrics(p, { days: 30 }));
        else {
          const number = cmd[2] || (quoted.match(/З-\d{6}-\d{4}/) || [])[0];
          if (!number) msg = 'Укажите номер заявки: /ai З-261201-1234 или ответьте командой на уведомление.';
          else { const to = { ai: 'AI_ACTIVE', human: 'HUMAN_ACTIVE', take: 'HUMAN_ACTIVE', done: 'RESOLVED' }[cmd[1].toLowerCase()]; const r = await E.setState(p, { leadNumber: number }, to, 'Владелец (Telegram)'); if (to === 'AI_ACTIVE') await ai.pause(p, r.chatKey, -1); msg = `Диалог ${number}: ${r.label.toLowerCase()}.`; }
        }
      } catch (e) { msg = 'Не получилось: ' + (e.message || 'ошибка'); }
      await send(m.chat.id, msg, {}, ctx.fetch); return;
    }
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
  // A photo of a room or of a carpet (not a receipt for an open order): see the style and colours, then pick from the catalogue.
  let seenNote = '';
  if (!text && receiptFile && m.photo) {
    const f = await readFile(receiptFile.file_id, ctx.fetch), seen = f && await vision.lookAt(f.buffer, f.mime, caption, ctx.fetch);
    if (seen && (seen.kind === 'interior' || seen.kind === 'carpet' || seen.text)) { text = vision.query(seen, caption); seenNote = seen.text ? '' : seen.note; }
    else if (seen && seen.kind === 'receipt') { await send(m.chat.id, 'Вижу чек 🙏 Напишите, пожалуйста, номер заказа или какой ковёр оплатили — передам менеджеру на проверку.', extra, ctx.fetch); return; }
  }
  if (!text) return; // stickers, files and unclear photos: the manager sees them in the chat
  const chat = await ai.loadChat(p, chatKey);
  if (ai.isPaused(chat)) return;
  // Conversation state: a person is awaited or in charge → the assistant does not answer, the message goes to the owner.
  const conv = await E.load(p, chatKey, business ? 'business' : 'bot'), cfg = await E.config(p);
  const g = E.gate(conv, cfg, text, { business });
  if (g.mode !== 'ai') {
    const fw = g.mode === 'forward' ? await E.forward(ctx, conv, text, { who, ack: !!g.ack }) : { reply: null };
    if (fw.reply) await send(m.chat.id, fw.reply, extra, ctx.fetch);
    await ai.saveChat(p, chat, [{ role: 'user', text }, ...(fw.reply ? [{ role: 'model', text: fw.reply }] : [])]);
    await E.save(p, conv); return;
  }
  try { await ctx.limit('ai-chat:' + chatKey, 20, 60); } catch { return; } // flood: stay silent
  // The model needs a few seconds: show «печатает…» in the buyer's chat right away (lasts up to 5 s, renewed while waiting).
  const typing = () => call('sendChatAction', { chat_id: m.chat.id, action: 'typing', ...extra }, ctx.fetch).catch(() => {});
  typing(); const keepTyping = setInterval(typing, 4500);
  let out;
  try { out = await ai.answer(text, chat, { ...ctx, conv, escalation: cfg, ownerLate: !!g.ownerLate, channel: business ? 'business' : 'bot' }); } finally { clearInterval(keepTyping); }
  if (!out) { await E.save(p, conv); return; }
  let reply = (g.note || '') + (seenNote ? seenNote + '\n\n' : '') + out.reply;
  if (out.handoff) {
    // L2: one structured question for the owner, the assistant stays in the chat. L3: a person takes the conversation.
    const a = out.assessment || E.assess(text, conv, cfg, {});
    const esc = await E.escalate(ctx, { conv, cfg, history: chat.history, text, a, level: out.level === 'L3' ? 'L3' : 'L2', channel: business ? 'business' : 'bot', who,
      attachments: receiptFile ? ['фото в чате Telegram'] : [], modelQuestion: out.ownerQuestion, contacts: business ? '' : contactLine(ctx.contacts || {}),
      extra: { name: who.name, telegramUser: who.telegramUser, telegramChat: String(m.chat.id), chatKey, bizConn: business ? m.business_connection_id : '', channel: 'telegram' } });
    if (out.level === 'L3') { reply = (seenNote ? seenNote + '\n\n' : '') + esc.clientText; out.products = []; }
    else if (esc.clientText) reply += '\n\n' + esc.clientText;
  }
  // The buyer agreed on a carpet in the chat: the order is created in the CRM from the conversation.
  if (out.intent === 'order' && out.order && !(await pay.orderOfChat(p, chatKey, who.telegramUser))) {
    try {
      const o = out.order;
      const lead = await ctx.createLead({ kind: 'order', name: o.name || who.name, phone: /^\+?[0-9 ()-]{6,30}$/.test(o.phone || '') ? o.phone : '', telegramUser: who.telegramUser, telegramChat: business ? '' : String(m.chat.id), chatKey, channel: 'telegram',
        region: o.city || '', delivery: o.delivery || '', address: o.address || '', items: [{ id: o.productId, size: o.size, qty: Math.max(1, Math.min(20, Math.round(Number(o.qty) || 1))) }] });
      reply += `\nЗаказ ${lead.number} оформлен${lead.total ? ', сумма ' + Number(lead.total).toLocaleString('ru-RU') + ' ₽' : ''}. Менеджер подтвердит наличие и доставку.`;
    } catch {}
  } else if (out.intent === 'paid') {
    const order = await pay.orderOfChat(p, chatKey, who.telegramUser);
    if (order) await pay.claim(p, order, { amount: out.paidAmount, receipt: false, text, notify: ctx.notify });
  }
  await send(m.chat.id, reply, extra, ctx.fetch);
  // Photos of the carpets the answer is about (up to 3), each with name, price and a link to its card.
  if (out.products && out.products.length && !out.handoff) { try { await sendCarpets(m.chat.id, out.products, ctx, extra); } catch {} }
  // A handed-over question goes to the manager, but the assistant keeps answering the buyer's other questions;
  // it goes quiet only when the manager writes in the chat himself (12 h, see above).
  await ai.saveChat(p, chat, [{ role: 'user', text }, { role: 'model', text: reply, handoff: !!out.handoff }]);
  await E.save(p, conv);
}
module.exports = { configured, verify, webhookSecret, connect, ensure, status, handle, send, call, replyToLead };
