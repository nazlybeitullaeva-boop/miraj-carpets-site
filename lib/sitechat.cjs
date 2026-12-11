'use strict';
// Storefront chat: the visitor writes without leaving the site, and everything that can be done
// automatically is done here, so nothing stands between a question and an order:
// - the chat knows which carpet (and size) the visitor is looking at and answers about it without the model;
// - a phone number typed in the chat becomes a request for the owner at once (with the conversation attached);
// - when the model sees the buyer agreed on a carpet, the order is created in the CRM, or the site shows a one-tap contact form;
// - questions the ИИ-менеджер cannot answer go to the owner with the transcript; his reply comes back into this chat.
const ai = require('./ai.cjs');
const S = require('./sales.cjs');
const L = require('./ai-log.cjs');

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
  return `${p.name}:\n${shown}${sizes.length > 6 ? '\n…и другие размеры в карточке' : ''}\nНаличие — по данным склада на сегодня. Могу прислать видео этого ковра или сразу посчитать доставку — напишите ваш город 🤝`;
}
function transcript(history, text, reply) {
  const turns = [...history.slice(-8), { role: 'user', text }, ...(reply ? [{ role: 'model', text: reply }] : [])];
  return turns.map(h => (h.role === 'user' ? 'Клиент: ' : 'Менеджер: ') + String(h.text).replace(/\s+/g, ' ').slice(0, 300)).join('\n').slice(-1500);
}

// ctx: the same context the Telegram bot gets (pool, createLead, limit, effectivePricing, stock, contacts, …)
async function handle(ctx, { visitor, text, fragments = [], quote = '', productId, size, page, images = [], label = '' }) {
  const p = ctx.pool, key = 'web:' + visitor;
  const chat = await ai.loadChat(p, key);
  // Одна точка выхода для всех ранних возвратов: если клиент уже передан Кемалу,
  // ответ не должен просить данные и повторять условия заказа.
  const done = (o) => {
    if (chat && chat.state && chat.state.handedOff) {
      o.askContact = false;
      const Hd = require('./sales-handoff.cjs');
      const clean = Hd.stripIntake(o.reply || '');
      o.reply = clean || 'Оплату и доставку с вами согласует Кемал: ' + Hd.ownerLink(ctx.contacts);
    }
    return o;
  };
  const list = await ai.products(ctx.effectivePricing, p), stock = ctx.stock || {};
  const focus = productId ? list.find(x => x.id === productId) || null : null;
  const focusSize = focus && focus.sizes.some(s => s.label === size) ? size : focus && focus.sizes[0] ? focus.sizes[0].label : '';
  const semantic = require('./semantic-consult.cjs').enabled();
  const raw = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, semantic ? 12000 : fragments.length > 1 ? 4000 : 600), q = ai.norm(raw);
  const items = focus ? [{ id: focus.id, size: focusSize, qty: 1 }] : [];
  const out = { reply: null, handoff: false, products: [], askContact: false, lead: null };
  const said = label + raw; // what is kept in the history: «[фото ×2] …», «🎤 …»
  if (!raw && !images.length) return null;
  if (ai.isPaused(chat)) { await ai.saveChat(p, chat, [{role:'user',text:said}]); return done(out); }
  const wantsHuman = require('./escalation.cjs').detect(q)?.reason === 'owner';

  // 1. A phone number in the message: the owner gets a request right away, with what was discussed.
  const phone = findPhone(raw);
  if (phone && !wantsHuman && !semantic) {
    try {
      await ctx.limit('chat-lead:' + visitor, 3, 60);
      const wantsOrder = BUY.test(q) && items.length;
      const lead = await ctx.createLead({ kind: wantsOrder ? 'order' : 'callback', phone, items, channel: 'site-chat', visitorId: visitor, page,
        comment: 'Из чата на сайте:\n' + transcript(chat.history, said) });
      out.lead = { number: lead.number, token: lead.token || null };
      if (wantsOrder) chat.state.stage = 'checkout';
      await L.log(p, { chatKey: key, channel: 'site', kind: wantsOrder ? 'order' : 'contact', source: 'rules', question: raw });
      out.reply = `Спасибо! Записал номер ${prettyPhone(phone)}. Заявка ${lead.number} сохранена${lead.telegramDelivered ? ' и отправлена владельцу магазина' : ' для владельца магазина'} — он свяжется с вами в рабочее время.${items.length ? ` Ковёр: ${focus.name}, ${String(focusSize).split(' · ')[0]}.` : ''} Если есть ещё вопросы — пишите здесь.`;
    } catch (e) {
      out.reply = e && e.status === 429 ? 'Номер уже записан — владелец магазина свяжется с вами. Пишите здесь, если появятся вопросы.' : 'Не получилось записать номер. Напишите, пожалуйста, нам в Telegram или WhatsApp — кнопки вверху чата.';
    }
    await ai.saveChat(p, chat, [{ role: 'user', text: said }, { role: 'model', text: out.reply }]);
    return done(out);
  }

  // 2. "Хочу заказать" without contacts: ONLY when a specific carpet is in focus and buyer is NOT still choosing/negotiating/banning order.
  if (!semantic && !wantsHuman && !images.length && BUY.test(q) && q.length <= 80 &&
      !/не знаю|подобрать|помогите|скидк|владельц|не оформл/.test(q) &&
      (focus || /оформить заказ/i.test(q))) {
    out.askContact = true;
    out.products = focus ? [focus.id] : [];
    if (focus) chat.state.focus = { id: focus.id, size: focusSize };
    if (focus || chat.state.batch.length) S.advance(chat.state, 'intent');
    await L.log(p, { chatKey: key, channel: 'site', source: 'rules', topic: 'order', question: raw });
    out.reply = focus
      ? `Отлично! Оформим ${focus.name}, ${String(focusSize).split(' · ')[0]}.`
      : 'С радостью оформим! Напишите артикул или размер ковра здесь.';
    // Telegram-first: если ковёр и размер уже выбраны — не просим имя и телефон, а сразу передаём Кемалу.
    // Он сам согласует оплату, адрес и доставку, покупатель получает его личную ссылку.
    const fSize = (chat.state.focus && chat.state.focus.size) || focusSize || '';
    const fProd = focus && fSize && focus.sizes.some(x => x.label === fSize) ? focus : null;
    if (fProd) {
      try {
        await ctx.limit('chat-lead:' + visitor, 3, 60);
        const H0 = require('./sales-handoff.cjs');
        const lead = await ctx.createLead({ kind: 'order', name: '', items: [{ id: fProd.id, size: fSize, qty: 1 }], channel: 'site-chat', visitorId: visitor, page,
          comment: 'Готовность к покупке (заказ из чата на сайте):\n' + transcript(chat.history, said, out.reply) });
        out.lead = { number: lead.number, token: lead.token || null };
        chat.state.stage = 'checkout';
        chat.state.handedOff = { number: lead.number, at: new Date().toISOString() };
        out.askContact = false;
        await L.log(p, { chatKey: key, channel: 'site', kind: 'order', source: 'rules', question: raw });
        out.reply = H0.stripIntake(out.reply) + '\n' + H0.buyerText({ number: lead.number, contact: H0.ownerHandle(ctx.contacts), pending: !!(lead.stock && lead.stock.unknown), notified: lead.telegramDelivered });
      } catch (e) {
        out.askContact = false;
        // Размера не оказалось у поставщика в момент оформления — говорим честно, заявку не создаём.
        if (e && e.stockBlocked) out.reply = String(e.message || 'Этого размера сейчас нет у поставщика.');
      }
    } else {
      out.askContact = true;
    }
    await ai.saveChat(p, chat, [{ role: 'user', text: said }, { role: 'model', text: out.reply }]);
    return done(out);
  }

  // 3. Price / stock of the carpet that is open on the screen.
  const quick = semantic || images.length || wantsHuman ? null : focusAnswer(q, focus, focusSize, stock);
  if (quick) {
    out.reply = quick; out.products = [focus.id];
    chat.state.focus = { id: focus.id, size: focusSize }; S.advance(chat.state, 'interest');
    await L.log(p, { chatKey: key, channel: 'site', source: 'rules', topic: 'price', question: raw });
    await ai.saveChat(p, chat, [{ role: 'user', text: said }, { role: 'model', text: quick }]);
    return done(out);
  }

  // 4. Everything else: the consultant (rules → cache → model), told which carpet is on the screen.
  for (const fragment of semantic ? [] : fragments) {
    const normalized = ai.norm(fragment);
    chat.state.prefs = S.mergePrefs(chat.state.prefs, ai.parseQuery(normalized), normalized, ai.COLORS);
  }
  const res = await ai.answer(raw, chat, { ...ctx, channel: 'site', client: phone ? { phone } : null, images, quote, fragments, combined:fragments.length>1, focus: focus ? { product: focus, size: focusSize } : null });
  if (!res) return null;
  out.reply = res.reply; out.handoff = res.handoff; out.products = (res.products || []).slice(0, 6);
  // Размер каждой предложенной модели: карточка в чате открывает тот же размер, что назван в ответе.
  // Явные размеры из подобранной подборки важнее; иначе берём размер, который ассистент уже назвал клиенту.
  if (Array.isArray(res.picks) && res.picks.length) out.picks = res.picks.slice(0, 6);
  else if (out.products.length && chat.state && chat.state.quoted) {
    const was = chat.state.quoted;
    const picks = out.products.filter(id => was[id] && was[id].size).map(id => ({ id, size: String(was[id].size), price: was[id].price }));
    if (picks.length) out.picks = picks;
  }
  if (res.selection) out.selection = true; // numbered cards: «2» in the answer points at the second card
  if (res.media && res.media.length) out.media = res.media.map(m => ({ type: m.type, url: m.url.replace(/^https?:\/\/[^/]+(?=\/api\/)/, ''), caption: m.caption }));
  if (res.intent === 'order' && res.order && res.order.leadNumber) {
    // Заявка уже создана инструментом ИИ — только показываем номер покупателю.
    out.lead = { number: res.order.leadNumber, token: null };
    if (!/Заказ /.test(out.reply)) out.reply += `\nЗаказ ${res.order.leadNumber} оформлен. Владелец подтвердит наличие и доставку.`;
  } else if (res.intent === 'order' && res.order) {
    const o = res.order, oPhone = findPhone(o.phone || '');
    const orderItems = o.productId && list.some(x => x.id === o.productId) ? [{ id: o.productId, size: o.size, qty: Math.max(1, Math.min(20, Math.round(Number(o.qty) || 1))) }] : items;
    // Ковёр выбран и размер назван, но телефона ещё нет: это готовый к покупке клиент в открытом диалоге.
    // Заявку создаём без телефона (покупатель на связи в чате), чтобы он не повторял выбор владельцу.
    const picked = orderItems[0] && orderItems[0].id && orderItems[0].size;
    const open = orderItems.length ? (await p.query("SELECT number FROM mirazh_leads WHERE kind='order' AND status IN ('new','in_work') AND details->>'visitorId'=$1 AND created_at > now() - interval '2 days' LIMIT 1", [visitor])).rows[0] : null;
    if (picked && !oPhone && !open) {
      try {
        await ctx.limit('chat-lead:' + visitor, 3, 60);
        const H = require('./sales-handoff.cjs');
        const lead = await ctx.createLead({ kind: 'order', name: o.name || '', region: o.city || '', delivery: o.delivery || '', address: o.address || '',
          items: orderItems, channel: 'site-chat', visitorId: visitor, page, comment: 'Готовность к покупке из чата на сайте:\n' + transcript(chat.history, said, res.reply) });
        out.lead = { number: lead.number, token: lead.token || null };
        chat.state.stage = 'checkout';
        await L.log(p, { chatKey: key, channel: 'site', kind: 'order', source: 'ai', question: raw });
        // Клиент передан: оплату, адрес и доставку согласует Кемал. Больше ничего не собираем —
        // из ответа модели убираем просьбы прислать адрес, этаж, домофон и телефон.
        out.reply = H.stripIntake(out.reply) + '\n' + H.buyerText({ number: lead.number, contact: H.ownerHandle(ctx.contacts), pending: !!(lead.stock && lead.stock.unknown), notified: lead.telegramDelivered });
        chat.state.handedOff = { number: lead.number, at: new Date().toISOString() };
        out.askContact = false;
      } catch { out.askContact = false; }
    } else if (oPhone && orderItems.length && !open) {
      try {
        await ctx.limit('chat-lead:' + visitor, 3, 60);
        const lead = await ctx.createLead({ kind: 'order', name: o.name || '', phone: oPhone, region: o.city || '', delivery: o.delivery || '', address: o.address || '', items: orderItems, channel: 'site-chat', visitorId: visitor, page, comment: 'Из чата на сайте:\n' + transcript(chat.history, said, res.reply) });
        out.lead = { number: lead.number, token: lead.token || null };
        chat.state.stage = 'checkout';
        await L.log(p, { chatKey: key, channel: 'site', kind: 'order', source: 'ai', question: raw });
        const H2 = require('./sales-handoff.cjs');
        out.reply += '\n' + H2.receiptText({ number: lead.number, total: lead.total, contact: H2.ownerHandle(ctx.contacts), pending: !!(lead.stock && lead.stock.unknown) });
      } catch {}
    } else if (!open) {
      out.askContact = true;
      if (o.productId && !out.products.includes(o.productId)) out.products.unshift(o.productId);
    }
  }
  // Смысловая готовность к покупке: покупатель спрашивает про оплату/доставку или говорит «беру»,
  // а конкретный ковёр и размер уже выбраны в этом диалоге. Тогда заявка уходит владельцу сразу.
  const bargaining = /скидк|торг|дешевл|снизить цен|discount/i.test(raw);
  // Торг по выбранному ковру: окончательный заказ не создаём, но покупателя не теряем —
  // владелец получает запрос на согласование цены и отвечает в этом же чате.
  if (bargaining && !out.lead && !res.handoff && !require('./escalation.cjs').noOrderRequested(raw)) {
    const f = chat.state.focus;
    const fp = f && f.id ? list.find(x => x.id === f.id) : null;
    if (fp && f.size && fp.sizes.some(x => x.label === f.size)) {
      try {
        await ctx.limit('chat-discount:' + visitor, 3, 60);
        const H = require('./sales-handoff.cjs');
        const brief = S.handoffBrief({ question: raw, reason: 'индивидуальная скидка / торг', state: chat.state, product: fp, size: fp.sizes.find(x => x.label === f.size) || null, history: chat.history, client: ctx.client || null, channel: 'site', intent: 'discount' });
        const lead = await ctx.createLead({ kind: 'ask', reason: 'discount', question: raw.slice(0, 600), items: [{ id: fp.id, size: f.size, qty: 1 }],
          channel: 'site-chat', visitorId: visitor, page, comment: brief || ('Согласование цены по выбранному ковру:\n' + transcript(chat.history, said, res.reply)) });
        out.reply += '\n' + H.discountText({ contact: H.ownerHandle(ctx.contacts), number: lead.number });
        await L.log(p, { chatKey: key, channel: 'site', kind: 'discount', source: 'ai', question: raw });
      } catch (e) { if (process.env.KILIM_DEBUG) console.error("discount-handoff", e && e.stack); }
    }
  }
  if (!out.lead && !res.handoff && !bargaining && !require('./escalation.cjs').noOrderRequested(raw)) {
    const H = require('./sales-handoff.cjs');
    const sig = H.readiness(raw);
    const f = chat.state.focus;
    const fProduct = f && f.id ? list.find(x => x.id === f.id) : null;
    // Дубль не создаём: если по этому покупателю уже есть открытая заявка, просто продолжаем диалог.
    const openHot = sig.hot ? (await p.query("SELECT number FROM mirazh_leads WHERE kind='order' AND status IN ('new','in_work') AND details->>'visitorId'=$1 AND created_at > now() - interval '2 days' LIMIT 1", [visitor])).rows[0] : null;
    if (sig.hot && !openHot && fProduct && f.size && fProduct.sizes.some(x => x.label === f.size)) {
      try {
        await ctx.limit('chat-lead:' + visitor, 3, 60);
        const lead = await ctx.createLead({ kind: 'order', name: '', items: [{ id: fProduct.id, size: f.size, qty: 1 }], channel: 'site-chat', visitorId: visitor, page,
          comment: 'Готовность к покупке (' + sig.signal + ') из чата на сайте:\n' + transcript(chat.history, said, res.reply) });
        out.lead = { number: lead.number, token: lead.token || null };
        chat.state.stage = 'checkout';
        await L.log(p, { chatKey: key, channel: 'site', kind: 'order', source: 'ai', question: raw });
        out.reply = H.stripIntake(out.reply) + '\n' + H.buyerText({ number: lead.number, contact: H.ownerHandle(ctx.contacts), pending: !!(lead.stock && lead.stock.unknown), notified: lead.telegramDelivered });
      } catch (e) {
        // Заявка не создана. Если причина — наличие у поставщика, покупатель узнаёт об этом сразу.
        if (e && e.stockBlocked) out.reply = String(e.message || 'Этого размера сейчас нет у поставщика.');
      }
    }
  }
  if (res.handoff && !out.lead) {
    try {
      await ctx.limit('chat-handoff:' + visitor, 3, 60);
      const f = chat.state.focus;
      const lead = await ctx.createLead({ kind: 'ask', channel: 'site', visitorId: visitor, page, items: items.length ? items : f ? [{ id: f.id, size: f.size || undefined, qty: 1 }] : [], question: raw, reason: res.reason || '', comment: res.brief || transcript(chat.history, said) });
      out.reply = ai.handoffText(out.reply, lead.number, lead.telegramDelivered, res.reason || '');
    } catch {
      out.handoff = false;
      out.reply = 'Не удалось сохранить обращение менеджеру из-за технической ошибки. Передача не состоялась. Вы можете повторить запрос здесь.';
    }
  }
  if (chat.state && chat.state.handedOff) {
    // Клиент уже передан Кемалу: ничего не собираем и не повторяем условия заказа.
    out.askContact = false;
    const Hh = require('./sales-handoff.cjs');
    const cleaned = Hh.stripIntake(out.reply || '');
    out.reply = cleaned || 'Оплату и доставку с вами согласует Кемал: ' + Hh.ownerLink(ctx.contacts);
  }
  await ai.saveChat(p, chat, [{ role: 'user', text: said }, { role: 'model', text: out.reply, handoff: out.handoff && !out.lead, products: out.products, media: out.media || [] }]);
  return done(out);
}
module.exports = { handle, findPhone, focusAnswer, transcript, BUY };
