'use strict';
// Storefront chat: the visitor writes without leaving the site, and everything that can be done
// automatically is done here, so nothing stands between a question and an order:
// - the chat knows which carpet (and size) the visitor is looking at and answers about it without the model;
// - a phone number typed in the chat becomes a request for the owner at once (with the conversation attached);
// - when the model sees the buyer agreed on a carpet, the order is created in the CRM, or the site shows a one-tap contact form;
// - questions the ИИ-менеджер cannot answer go to the owner with the transcript; his reply comes back into this chat.
const ai = require('./ai.cjs');
const E = require('./escalation.cjs');
const { contactLine } = require('./manager.cjs');

const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
const STOCK = { in: 'в наличии', order: 'под заказ', out: 'нет в наличии' };
const BUY = /(хочу|готов[аы]?|буду|давайте|можно)\s+(заказ|купит|оформ|брать|взять|беру)|оформ(ить|ите|ляем)\s+заказ|^беру\b|^заказываю|как (заказать|купить|оформить)/;
const PRICE = /(цен|стоим|сколько|почем|наличи|есть ли|есть\?|в наличии|остал|какие размеры|размеры есть)/;

// Russian mobile/landline in any common spelling: +7 (978) 123-45-67, 89781234567, 978 123 45 67.
function findPhone(raw) {
  const m = String(raw || '').match(/(?:\+\s*)?\d[\d\s().-]{8,18}\d/);
  if (!m) return null;
  const d = m[0].replace(/\D/g, '');
  if (d.length === 10 && /^9/.test(d)) return '+7' + d;
  if (d.length === 11 && /^[78]/.test(d)) return '+7' + d.slice(1);
  return null;
}
const prettyPhone = p => p.replace(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/, '+7 $1 $2-$3-$4');

function sizeStatus(p, s, stock) {
  const st = stock[p.id] || stock[p.baseId] || {};
  return STOCK[(st.sizes || {})[s.label]] || STOCK[st.status] || String(s.stockStatus || 'уточняется').toLowerCase();
}
// "Сколько стоит / есть в наличии?" about the carpet the visitor has open: answered from the price list, no tokens.
function focusAnswer(q, p, sizeLabel, stock) {
  if (!p || q.length > 90 || !PRICE.test(q) || BUY.test(q)) return null;
  const asked = q.match(/(\d+(?:[.,]\d+)?)\s*(?:x|х|×|\*|на)\s*(\d+(?:[.,]\d+)?)/);
  let sizes = p.sizes.filter(s => s.retailPrice);
  if (asked) {
    const want = [asked[1], asked[2]].map(v => { const n = parseFloat(v.replace(',', '.')); return n >= 50 ? n / 100 : n; }); // 200x300 cm or 2x3 m; runners are up to ~30 m long
    const hit = sizes.filter(s => { const m = String(s.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/); if (!m) return false; const a = [m[1], m[2]].map(v => parseFloat(v.replace(',', '.'))); return (Math.abs(a[0] - want[0]) < 0.11 && Math.abs(a[1] - want[1]) < 0.11) || (Math.abs(a[0] - want[1]) < 0.11 && Math.abs(a[1] - want[0]) < 0.11); });
    if (!hit.length) return null; // another size: the model suggests the nearest ones
    sizes = hit;
  } else {
    const chosen = sizes.find(s => s.label === sizeLabel);
    sizes = chosen ? [chosen, ...sizes.filter(s => s !== chosen)] : sizes;
  }
  if (!sizes.length) return null;
  const line = s => `• ${String(s.label).split(' · ')[0]} — ${rub(s.retailPrice)}${s.perMeter ? ' за 1 м длины' : ''}, ${sizeStatus(p, s, stock)}`;
  const shown = sizes.slice(0, 6).map(line).join('\n');
  return `${p.name}:\n${shown}${sizes.length > 6 ? '\n…и другие размеры в карточке' : ''}\nНаличие окончательно подтверждает менеджер. Могу прислать видео этого ковра или сразу посчитать доставку — напишите ваш город 🤝`;
}
function transcript(history, text, reply) {
  const turns = [...history.slice(-8), { role: 'user', text }, ...(reply ? [{ role: 'model', text: reply }] : [])];
  return turns.map(h => (h.role === 'user' ? 'Клиент: ' : 'Менеджер: ') + String(h.text).replace(/\s+/g, ' ').slice(0, 300)).join('\n').slice(-1500);
}

// ctx: the same context the Telegram bot gets (pool, createLead, limit, effectivePricing, stock, contacts, …)
async function handle(ctx, { visitor, text, productId, size, page, images = [], label = '' }) {
  const p = ctx.pool, key = 'web:' + visitor;
  const chat = await ai.loadChat(p, key);
  const list = await ai.products(ctx.effectivePricing, p), stock = ctx.stock || {};
  const focus = productId ? list.find(x => x.id === productId) || null : null;
  const focusSize = focus && focus.sizes.some(s => s.label === size) ? size : focus && focus.sizes[0] ? focus.sizes[0].label : '';
  const raw = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 600), q = ai.norm(raw);
  const items = focus ? [{ id: focus.id, size: focusSize, qty: 1 }] : [];
  const out = { reply: null, handoff: false, products: [], askContact: false, lead: null };
  const said = label + raw; // what is kept in the history: «[фото ×2] …», «🎤 …»
  if (!raw && !images.length) return null;
  // Conversation state: while a person is awaited or in charge, the assistant does not answer — the message goes to the owner.
  const conv = await E.load(p, key, 'site'), cfg = await E.config(p);
  const done = async r => { await E.save(p, conv); return r; };
  const g = E.gate(conv, cfg, raw);
  if (g.mode !== 'ai') {
    const fw = await E.forward(ctx, conv, said, { ack: !!g.ack });
    await ai.saveChat(p, chat, [{ role: 'user', text: said }, ...(fw.reply ? [{ role: 'model', text: fw.reply }] : [])]);
    return done({ ...out, reply: fw.reply, handoff: true, human: conv.state });
  }
  // Answers made here without the model are still counted (question, attempt, resolution).
  const track = (reply, source) => { const a = E.assess(raw, conv, cfg, {}); E.commitUser(conv, raw, a, cfg); E.answered(conv, { reply, source }, cfg); };

  // 1. A phone number in the message: the owner gets a request right away, with what was discussed.
  const phone = findPhone(raw);
  if (phone) {
    try {
      await ctx.limit('chat-lead:' + visitor, 3, 60);
      const wantsOrder = BUY.test(q) && items.length;
      const lead = await ctx.createLead({ kind: wantsOrder ? 'order' : 'callback', phone, items, channel: 'site-chat', visitorId: visitor, page,
        comment: 'Из чата на сайте:\n' + transcript(chat.history, said) });
      out.lead = { number: lead.number, token: lead.token || null };
      out.reply = `Спасибо! Записал номер ${prettyPhone(phone)}. Заявка ${lead.number} уже у менеджера — он свяжется с вами в ближайшее рабочее время.${items.length ? ` Ковёр: ${focus.name}, ${String(focusSize).split(' · ')[0]}.` : ''} Если есть ещё вопросы — пишите здесь.`;
    } catch (e) {
      out.reply = e && e.status === 429 ? 'Номер уже передан менеджеру — он свяжется с вами. Пишите здесь, если появятся вопросы.' : 'Не получилось записать номер. Напишите, пожалуйста, менеджеру в Telegram или WhatsApp — кнопки вверху чата.';
    }
    track(out.reply, 'site-rules'); E.action(conv, 'Телефон передан менеджеру: заявка ' + (out.lead ? out.lead.number : '—'));
    await ai.saveChat(p, chat, [{ role: 'user', text: said }, { role: 'model', text: out.reply }]);
    return done(out);
  }

  // 2. "Хочу заказать" without contacts: no model needed — the site shows a one-tap contact form.
  if (!images.length && BUY.test(q) && q.length <= 80) {
    out.askContact = true;
    out.products = focus ? [focus.id] : [];
    out.reply = focus
      ? `Отлично! Оформим ${focus.name}, ${String(focusSize).split(' · ')[0]}. Оставьте имя и телефон — менеджер подтвердит наличие, доставку и пришлёт видео ковра перед отправкой.`
      : 'С радостью оформим! Оставьте имя и телефон — менеджер свяжется и поможет с выбором, доставкой и оплатой. Или напишите артикул/размер ковра здесь.';
    track(out.reply, 'site-rules');
    await ai.saveChat(p, chat, [{ role: 'user', text: said }, { role: 'model', text: out.reply }]);
    return done(out);
  }

  // 3. Price / stock of the carpet that is open on the screen.
  const quick = images.length ? null : focusAnswer(q, focus, focusSize, stock);
  if (quick) {
    out.reply = quick; out.products = [focus.id];
    track(quick, 'site-rules');
    await ai.saveChat(p, chat, [{ role: 'user', text: said }, { role: 'model', text: quick }]);
    return done(out);
  }

  // 4. Everything else: the consultant (rules → cache → model), told which carpet is on the screen.
  const res = await ai.answer(raw, chat, { ...ctx, conv, escalation: cfg, ownerLate: !!g.ownerLate, channel: 'site', images, focus: focus ? { product: focus, size: focusSize } : null });
  if (!res) return done(null);
  if (g.note) res.reply = g.note + res.reply;
  out.reply = res.reply; out.handoff = res.handoff; out.products = (res.products || []).slice(0, 4);
  if (res.intent === 'order' && res.order) {
    const o = res.order, oPhone = findPhone(o.phone || '');
    const orderItems = o.productId && list.some(x => x.id === o.productId) ? [{ id: o.productId, size: o.size, qty: Math.max(1, Math.min(20, Math.round(Number(o.qty) || 1))) }] : items;
    const open = oPhone && orderItems.length ? (await p.query("SELECT number FROM mirazh_leads WHERE kind='order' AND status IN ('new','in_work') AND details->>'visitorId'=$1 AND created_at > now() - interval '2 days' LIMIT 1", [visitor])).rows[0] : null;
    if (oPhone && orderItems.length && !open) {
      try {
        await ctx.limit('chat-lead:' + visitor, 3, 60);
        const lead = await ctx.createLead({ kind: 'order', name: o.name || '', phone: oPhone, region: o.city || '', delivery: o.delivery || '', address: o.address || '', items: orderItems, channel: 'site-chat', visitorId: visitor, page, comment: 'Из чата на сайте:\n' + transcript(chat.history, said, res.reply) });
        out.lead = { number: lead.number, token: lead.token || null };
        out.reply += `\nЗаказ ${lead.number} оформлен${lead.total ? ', сумма ' + rub(lead.total) : ''}. Менеджер подтвердит наличие и доставку.`;
      } catch {}
    } else if (!open) {
      out.askContact = true;
      if (o.productId && !out.products.includes(o.productId)) out.products.unshift(o.productId);
    }
  }
  if (res.handoff && !out.lead) {
    // L2: one concrete question for the owner, the assistant keeps the conversation. L3: the conversation goes to a person.
    const a = res.assessment || E.assess(raw, conv, cfg, {});
    const esc = await E.escalate(ctx, { conv, cfg, history: chat.history, text: said, a, level: res.level === 'L3' ? 'L3' : 'L2', channel: 'site', items,
      attachments: images.length ? [`фото ×${images.length} (переслано в Telegram)`] : [], who: { phone: ai.knownFacts(chat.history, q).phone ? 'телефон в переписке' : '' }, modelQuestion: res.ownerQuestion,
      contacts: contactLine(ctx.contacts || {}), extra: { channel: 'site', visitorId: visitor, page, comment: transcript(chat.history, said) } });
    if (res.level === 'L3') out.reply = esc.clientText;
    else if (esc.clientText) out.reply += '\n\n' + esc.clientText;
    out.escalation = { level: esc.level, delivered: esc.delivered, number: esc.lead ? esc.lead.number : null };
    if (res.level === 'L3') out.products = [];
  }
  await ai.saveChat(p, chat, [{ role: 'user', text: said }, { role: 'model', text: out.reply, handoff: !!res.handoff && !out.lead }]);
  return done(out);
}
module.exports = { handle, findPhone, focusAnswer, transcript, BUY };
