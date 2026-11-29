'use strict';
// Payment by transfer in the chat, recorded without the buyer filling anything in:
// the AI manager links the chat to the buyer's order (made in the chat or on the site — the site's message carries
// the order number), and when the buyer says they paid or sends a receipt, the payment is written to the order
// in the CRM as «оплата заявлена» and Kemal is notified. One tap in the cabinet confirms it (the bank is not connected,
// so the money itself is checked by a person).
const crm = require('./crm.cjs');
const fail = (status, message) => Object.assign(new Error(message), { status });
const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
const PAID_WORDS = /(оплатил|оплатила|оплачено|перев[её]л|перевела|перевод отправ|отправил[аи]? (деньги|оплату)|скинул[аи]?|закинул[аи]?|вот чек|чек об оплате|оплата прошла)/i;

async function update(p, lead, patch, status, note) {
  const details = { ...(lead.details || {}), ...patch };
  await p.query('UPDATE mirazh_leads SET details=$2, status=COALESCE($3,status), note=COALESCE($4,note), updated_at=now() WHERE id=$1', [lead.id, JSON.stringify(details), status || null, note || null]);
  return { ...lead, details, status: status || lead.status };
}
// The latest open order of this chat: linked by chat, or by the Telegram username.
async function orderOfChat(p, chatKey, telegramUser) {
  const rows = (await p.query("SELECT * FROM mirazh_leads WHERE kind='order' AND status IN ('new','in_work') ORDER BY created_at DESC LIMIT 300")).rows;
  return rows.find(l => l.details && l.details.chatKey === chatKey) || (telegramUser ? rows.find(l => l.details && l.details.telegramUser === telegramUser) : null) || null;
}
// "Здравствуйте! Хочу заказать (заявка З-…)" from the site: the chat now belongs to that order.
async function linkByNumber(p, text, chatKey, who) {
  const m = String(text || '').match(/З-\d{6}-\d{4}/);
  if (!m) return null;
  const lead = (await p.query("SELECT * FROM mirazh_leads WHERE number=$1 AND kind='order'", [m[0]])).rows[0];
  if (!lead || (lead.details && lead.details.chatKey && lead.details.chatKey !== chatKey)) return null;
  return update(p, lead, { chatKey, telegramUser: (who && who.telegramUser) || lead.details.telegramUser || '' });
}
// Buyer says they paid / sends a receipt.
async function claim(p, lead, { amount, receipt, text, notify }) {
  const payment = { status: 'claimed', amount: amount || null, receipt: !!receipt, at: new Date().toISOString(), text: String(text || '').slice(0, 300) };
  const updated = await update(p, lead, { payment }, lead.status === 'new' ? 'in_work' : null, null);
  await crm.statusEvent(p, updated, 'in_work', 'Клиент сообщил об оплате' + (amount ? ' ' + rub(amount) : '') + (receipt ? ', прислал чек' : ''), { username: 'ИИ-менеджер' });
  if (notify) await notify({ key: 'paid:' + lead.id + ':' + payment.at, category: 'lead', severity: 'warning', title: `Оплата по заказу ${lead.number}`,
    body: `Клиент сообщил, что оплатил${amount ? ' ' + rub(amount) : ''}${lead.total ? ' (сумма заказа ' + rub(lead.total) + ')' : ''}.${receipt ? ' Прислал чек в чат.' : ''}\nПроверьте поступление и нажмите «Оплата получена» в заявке.` });
  return updated;
}
// Owner confirms the money arrived (or records a payment received elsewhere, e.g. in WhatsApp).
async function confirm(c, user, b) {
  const lead = (await c.query("SELECT * FROM mirazh_leads WHERE id=$1 AND kind='order'", [String(b.id || '').slice(0, 64)])).rows[0];
  if (!lead) throw fail(404, 'Заказ не найден');
  const amount = Number(b.amount) > 0 ? Math.round(Number(b.amount)) : (lead.details.payment && lead.details.payment.amount) || lead.total || null;
  const payment = { ...(lead.details.payment || {}), status: 'confirmed', amount, confirmedAt: new Date().toISOString(), confirmedBy: user.username };
  const updated = await update(c, lead, { payment }, 'done', null);
  await crm.statusEvent(c, updated, 'done', 'Оплата получена' + (amount ? ' ' + rub(amount) : ''), user);
  return { id: lead.id, number: lead.number, status: 'done', payment };
}
// Optional: read the amount from a receipt photo (Gemini). Returns {receipt, amount} or null.
async function readReceipt(buffer, mime, fetchImpl = fetch) {
  const key = process.env.GEMINI_API_KEY, model = process.env.GEMINI_CHAT_MODEL || process.env.GEMINI_MODEL;
  if (!key || !/^[a-zA-Z0-9._-]+$/.test(model || '') || buffer.length > 4 * 1024 * 1024) return null;
  try {
    const r = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data: buffer.toString('base64') } }, { text: 'Это чек или скриншот банковского перевода? Ответь JSON {"receipt":true|false,"amount":число рублей или null}.' }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 60, responseMimeType: 'application/json' } }) });
    if (!r.ok) return null;
    const d = await r.json(), t = (d.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('');
    const o = JSON.parse(t); return { receipt: o.receipt === true, amount: Number(o.amount) > 0 ? Math.round(Number(o.amount)) : null };
  } catch { return null; }
}
module.exports = { orderOfChat, linkByNumber, claim, confirm, readReceipt, PAID_WORDS };
