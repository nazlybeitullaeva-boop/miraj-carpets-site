'use strict';
// §9 Hot buyer handover: the AI consults and verifies the item, price and stock, but never
// collects requisites, name, address, floor or intercom itself — a ready-to-pay client goes
// to Kemal personally. The buyer gets ONE exact confirmation line, and only after the lead
// and the owner notification are persisted (the outbox retries delivery on failure —
// «no promise without confirmed send»).
// What the client ALREADY said (name/phone/city/delivery from the model's order draft or the
// caller's context) is forwarded — nothing new is ever asked.
// §8: the owner alert is compact — «Покупатель готов к оплате», the rug facts, the original
// photo and two URL buttons (Связаться / Посмотреть). URL buttons need no callback_query,
// so a buyer can never forge an admin action (§12).

const REPLY = 'Оплату и доставку с вами лично согласует Кемал: @Kemal_Mark_X. Информацию о выбранном ковре я уже передала ему.';
const FALLBACK = 'Передала ваш запрос владельцу — он свяжется с вами по оплате и доставке.';

function normPhone(raw) {
  const m = String(raw || '').match(/(?:\+\s*)?\d[\d\s().-]{8,18}\d/);
  if (!m) return '';
  const d = m[0].replace(/\D/g, '');
  if (d.length === 10 && /^9/.test(d)) return '+7' + d;
  if (d.length === 11 && /^[78]/.test(d)) return '+7' + d.slice(1);
  return '';
}
function buyerChatOf(chatKey) {
  // Only a plain buyer chat gets its id on the lead; business chats keep '' like the old order path.
  const m = /^tg:(-?\d{1,20})$/.exec(String(chatKey || ''));
  return m ? m[1] : '';
}
// The compact §8 alert facts (also reused by the rules-based site paths).
function payload(ctx, { channel = '', state = {}, product = null, sizeLabel = '', phone = '' } = {}) {
  const site = String(ctx.siteUrl || process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
  const size = product && sizeLabel ? product.sizes.find(s => s.label === sizeLabel) : null;
  const price = size && size.retailPrice ? size.retailPrice : null;
  const availability = product && size ? require('./ai.cjs').status(product, size, ctx.stock || {}) : 'уточняется';
  const photoSrc = product && (product.photos || []).map(x => x && x.src).find(s => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(s || ''));
  const photo = photoSrc ? site + '/api/product?img=' + encodeURIComponent(photoSrc) : '';
  const productUrl = product ? site + '/?product=' + encodeURIComponent(product.id) : site + '/';
  const tel = normPhone(phone);
  const cityRaw = (state.prefs && state.prefs.city) || (state.customerFacts && state.customerFacts.city) || '';
  return {
    client: channel === 'telegram' || channel === 'business' ? 'Telegram' : channel === 'site' ? 'Сайт (чат)' : 'Чат',
    rug: product ? product.name : '—',
    size: sizeLabel ? String(sizeLabel).split(' · ')[0] : '—',
    cost: price ? price.toLocaleString('ru-RU') + ' ₽' : 'по запросу',
    availability,
    city: String(cityRaw).replace(/^город\s+/i, '').trim() || 'не указан',
    photo, productUrl,
    contactUrl: tel ? 'tel:' + tel.replace(/[^\d+]/g, '') : site + '/owner.html#leads'
  };
}
// The full leads.create body: known facts only, plus the §8 hot alert.
function leadBody(ctx, { chatKey = '', channel = '', state = {}, product = null, sizeLabel = '', qty = 1, draft = null, comment = '' } = {}) {
  const client = ctx.client || {};
  const phone = normPhone((draft && draft.phone) || client.phone || '');
  const name = String((draft && draft.name) || client.name || '').slice(0, 80);
  const city = String((draft && draft.city) || (state.prefs && state.prefs.city) || '').slice(0, 60);
  const label = sizeLabel || (draft && draft.size) || (state.focus && product && state.focus.id === product.id ? state.focus.size : '') || '';
  const hot = payload(ctx, { channel, state, product, sizeLabel: label, phone });
  return {
    kind: 'order',
    name,
    phone,
    region: city,
    delivery: draft && draft.delivery ? draft.delivery : '',
    telegramUser: client.telegramUser || '',
    telegramChat: buyerChatOf(chatKey),
    chatKey: /^tg(-b)?:-?\d{1,20}$/.test(chatKey) ? chatKey : '',
    visitorId: /^web:/.test(chatKey) ? chatKey.slice(4) : '',
    channel: channel || 'site',
    items: product ? [{ id: product.id, size: label || undefined, qty: Math.max(1, Math.min(20, Math.round(Number(qty) || 1))) }] : [],
    comment: comment || 'Горячий покупатель: оплату и доставку согласует владелец лично. Этап: ' + (state.stage || '—'),
    hot
  };
}
// Returns { number, delivered, reused }. Throws when the lead was not saved — the caller must
// then NOT promise «я уже передала» (no promise without confirmed send).
// An already-open hot order for the same buyer («creates once») is reused, never duplicated.
async function handover(ctx, opts = {}) {
  if (!ctx || typeof ctx.createLead !== 'function') throw new Error('createLead missing');
  const body = leadBody(ctx, opts);
  const chatKey = body.chatKey || '', visitorId = body.visitorId || '';
  if ((chatKey || visitorId) && ctx.pool) {
    try {
      const open = (await ctx.pool.query(
        "SELECT number FROM mirazh_leads WHERE kind='order' AND status IN ('new','in_work') AND created_at > now() - interval '2 days' AND (details->>'chatKey'=$1 OR details->>'visitorId'=$2) LIMIT 1",
        [chatKey || '-', visitorId || '-'])).rows[0];
      if (open) return { number: open.number, delivered: null, reused: true };
    } catch {}
  }
  const lead = await ctx.createLead(body);
  if (!lead || !lead.number) throw new Error('lead-not-saved');
  return { number: lead.number, delivered: lead.telegramDelivered, reused: false };
}

module.exports = { handover, leadBody, payload, REPLY, FALLBACK, normPhone };
