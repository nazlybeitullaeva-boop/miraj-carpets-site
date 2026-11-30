// Консультант «Мираж» on the storefront. Goal: nothing between a question and an order.
// - knows the carpet (and size) that is open and attaches it to every question;
// - one-tap answers (chips), carpet cards with «Открыть» / «Заказать» inside the chat;
// - «Хочу заказать» or a phone number in the message → a request for the manager at once (server side);
// - an inline name+phone form instead of sending people to another page; Telegram, WhatsApp and a call one tap away
//   with the carpet already written into the message;
// - the manager's answer from the cabinet comes back into this chat (polling), with an unread badge;
// Uses globals of the main page script: PRODUCTS, state, VISITOR, CONTACTS, escapeHtml, fmtPrice, sendLead,
// telegramShare, whatsappLink, productInquiry, catalogAnswer, openProductModal, showToast.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const KEY = 'mirazh-chat-v2';
  const win = $('ai-chat-window'), box = $('ai-chat-messages'), form = $('ai-chat-form'), input = $('ai-chat-input');
  if (!win || !box || !form || !input) return;
  const fab = $('btn-toggle-ai-chat');
  let msgs = [], focus = null, busy = false, unread = 0, pollTimer = 0;

  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.at > Date.now() - 3 * 86400000 && Array.isArray(s.m)) msgs = s.m.filter(m => m && typeof m.text === 'string' && (m.from === 'user' || m.from === 'bot' || m.from === 'owner')).slice(-40).map(m => ({ ...m, at: Number(m.at) || s.at })); } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), m: msgs.filter(m => !m.typing).slice(-40) })); } catch {} };
  const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };
  const mobile = () => window.matchMedia('(max-width: 639px)').matches;

  const product = id => (typeof PRODUCTS !== 'undefined' ? PRODUCTS : []).find(p => p.id === id) || null;
  const sizeIdxOf = (p, label) => { const i = p.sizes.findIndex(s => s.label === label); return i < 0 ? 0 : i; };
  function openCard() {
    const m = $('product-modal');
    if (!m || m.classList.contains('hidden') || !state.activeProductId) return null;
    return product(state.activeProductId) ? { id: state.activeProductId, sizeIdx: state.activeSizeIdx || 0 } : null;
  }
  const focusLabel = f => { const p = f && product(f.id); return p ? (p.sizes[f.sizeIdx] || p.sizes[0] || {}).label || '' : ''; };
  const short = l => String(l || '').split(' · ')[0];

  // Text the buyer sends to Telegram / WhatsApp: the carpet, size and price, or the last question.
  function handoffText() {
    const p = focus && product(focus.id);
    if (p) return productInquiry(p, focus.sizeIdx);
    const last = [...msgs].reverse().find(m => m.from === 'user');
    return 'Здравствуйте! Пишу с сайта «Мираж».' + (last ? ' Мой вопрос: ' + last.text : '');
  }
  function transcript() {
    return msgs.filter(m => !m.typing && !m.form).slice(-8).map(m => (m.from === 'user' ? 'Клиент: ' : 'Консультант: ') + String(m.text).replace(/\s+/g, ' ').slice(0, 300)).join('\n');
  }
  // Bot and manager replies get light formatting: paragraphs on blank lines, «• » lists, «> » quotes,
  // **bold** and links as small labelled buttons instead of long addresses. Buyer's own text stays plain.
  function linkLabel(u) {
    const own = u.startsWith(location.origin) || /uzor-doma\.vercel\.app/.test(u);
    if (own) return [true, /[?&]product=/.test(u) ? 'Смотреть ковёр' : /#catalog/.test(u) ? 'Открыть каталог' : /\/order/.test(u) ? 'Страница заказа' : /\/payment/.test(u) ? 'Оплата' : 'Открыть на сайте'];
    return [false, /t\.me\//.test(u) ? 'Telegram' : /wa\.me|whatsapp/.test(u) ? 'WhatsApp' : u.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]];
  }
  function inline(t) {
    return escapeHtml(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(https?:\/\/[^\s<]+?)([.,!?;:)»]*)(?=\s|<|$)/g, (m, u, tail) => {
      const [own, label] = linkLabel(u);
      return `<a href="${u}" ${own ? '' : 'target="_blank" rel="noopener noreferrer"'} class="mc-link">${label} ›</a>${tail}`;
    });
  }
  function rich(t) {
    return String(t).replace(/\r/g, '').trim().split(/\n\s*\n/).map(block => {
      let html = '', list = null, quote = null;
      const flush = () => { if (list) html += `<ul class="mc-ul">${list.join('')}</ul>`; if (quote) html += `<blockquote class="mc-q">${quote.join('<br>')}</blockquote>`; list = quote = null; };
      block.split('\n').forEach(line => {
        const li = line.match(/^\s*(?:[•·▪-]|\d+[.)])\s+(.*)/), q = line.match(/^\s*>\s?(.*)/);
        if (li) { if (quote) flush(); (list = list || []).push(`<li>${inline(li[1])}</li>`); }
        else if (q) { if (list) flush(); (quote = quote || []).push(inline(q[1])); }
        else { flush(); html += (html && !/<\/(ul|blockquote)>$/.test(html) ? '<br>' : '') + inline(line); }
      });
      flush();
      return `<p class="mc-p">${html}</p>`;
    }).join('');
  }
  function text(t) {
    return escapeHtml(t).replace(/(https?:\/\/[^\s<]+)/g, u => {
      const own = u.startsWith(location.origin) || /uzor-doma\.vercel\.app/.test(u);
      return `<a href="${u}" ${own ? '' : 'target="_blank" rel="noopener noreferrer"'} class="mc-link">${own ? 'открыть на сайте' : u}</a>`;
    }).replace(/\n/g, '<br>');
  }
  function card(id) {
    const p = product(id); if (!p) return '';
    const idx = focus && focus.id === id ? focus.sizeIdx : Math.max(0, p.sizes.findIndex(s => s.retailPrice));
    const s = p.sizes[idx] || p.sizes[0] || {};
    const src = (p.photos && p.photos[0] && p.photos[0].src) || '/assets/photo-unavailable.svg';
    return `<div class="mc-card"><img src="${escapeHtml(src)}" alt="" loading="lazy"><div class="mc-card-body"><div class="mc-card-name">${escapeHtml(p.name)}</div>
      <div class="mc-card-meta">${escapeHtml(short(s.label))} · ${escapeHtml(fmtPrice(s.retailPrice))}${s.perMeter ? ' за пог. м' : ''}</div>
      <div class="mc-card-btns"><button type="button" data-mc-open="${escapeHtml(id)}" data-mc-size="${idx}">Открыть</button><button type="button" class="mc-primary" data-mc-order="${escapeHtml(id)}" data-mc-size="${idx}">Заказать</button></div></div></div>`;
  }
  function contactForm(m, i) {
    if (m.done) return `<div class="mc-done">${rich(m.done)}</div>`;
    const p = m.productId && product(m.productId);
    return `<form class="mc-form" data-mc-form="${i}">
      <div class="mc-form-title">${p ? 'Заказ: ' + escapeHtml(p.name) + (m.size ? ', ' + escapeHtml(short(m.size)) : '') : 'Менеджер свяжется с вами'}</div>
      <input name="name" autocomplete="name" placeholder="Имя" maxlength="80">
      <input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="Телефон *" required maxlength="30">
      <div class="mc-pref" role="radiogroup" aria-label="Как удобнее связаться">${['Позвонить', 'WhatsApp', 'Telegram'].map((v, k) => `<label><input type="radio" name="pref" value="${v}" ${k ? '' : 'checked'}><span>${v}</span></label>`).join('')}</div>
      <button class="mc-primary mc-wide" type="submit">Отправить менеджеру</button>
      <div class="mc-note">Без предоплаты на сайте: менеджер подтвердит наличие, цену и доставку.</div>
      <div class="mc-err" hidden></div></form>`;
  }
  function chips() {
    const userSpoke = msgs.some(m => m.from === 'user');
    const p = focus && product(focus.id);
    if (busy) return [];
    if (p) return [['Есть в наличии?', 'Есть в наличии ' + short(focusLabel(focus)) + '?'], ['Хочу заказать', '#order'], ['Пришлите видео ковра', 'Пришлите, пожалуйста, видео этого ковра'], ['Сколько доставка?', 'Сколько стоит доставка?'], ['Другие размеры', 'Какие размеры есть и сколько стоят?']];
    if (!userSpoke) return [['Подобрать ковёр', 'Помогите подобрать ковёр'], ['Доставка и оплата', 'Как доставка и оплата?'], ['Посмотреть вживую', 'Где можно посмотреть вживую?'], ['Связаться с менеджером', '#call']];
    return [['Хочу заказать', '#order'], ['Позвать менеджера', '#call'], ['Доставка и оплата', 'Как доставка и оплата?']];
  }
  // Telegram-like details: time in every bubble, read ticks on the buyer's messages, a date line between days.
  const hhmm = t => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  function dayLabel(t) {
    const d = new Date(t), n = new Date(), y = new Date(Date.now() - 86400000), same = (a, b) => a.toDateString() === b.toDateString();
    return same(d, n) ? 'Сегодня' : same(d, y) ? 'Вчера' : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  }
  const TICK1 = '<svg class="mc-ticks" viewBox="0 0 16 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 6l3 3 6.5-7.5"/></svg>';
  const TICK2 = '<svg class="mc-ticks read" viewBox="0 0 16 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1 6l3 3 6.5-7.5M7 8.2l.8.8 6.5-7.5"/></svg>';
  const stamp = (m, i) => `<span class="mc-time">${m.at ? hhmm(m.at) : ''}${m.from === 'user' ? (msgs.slice(i + 1).some(x => x.from !== 'user' && !x.typing) ? TICK2 : TICK1) : ''}</span>`;
  const nearBottom = () => box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  let stick = true;
  function render() {
    for (const m of msgs) if (!m.at) m.at = Date.now();
    stick = stick || nearBottom();
    const st = $('mc-status'); if (st) { st.classList.toggle('typing', busy); st.innerHTML = busy ? 'печатает<b><i></i><i></i><i></i></b>' : 'онлайн'; }
    const p = focus && product(focus.id);
    $('mc-focus').innerHTML = p ? `<img src="${escapeHtml((p.photos[0] || {}).src || '')}" alt=""><div><div class="mc-focus-k">Вопрос про ковёр</div><div class="mc-focus-n">${escapeHtml(p.name)} · ${escapeHtml(short(focusLabel(focus)))}</div></div><button type="button" id="mc-focus-x" aria-label="Убрать ковёр из вопроса">×</button>` : '';
    $('mc-focus').hidden = !p;
    const hello = p ? `Здравствуйте! Подскажу по ковру «${p.name}»: цена, наличие, доставка, видео. Спрашивайте или нажмите кнопку ниже 👇` : 'Здравствуйте! Я консультант «Мираж» 🤝 Подскажу цену и наличие любого размера, помогу подобрать ковёр (например: «бежевый 2×3 до 20 тысяч»), расскажу про доставку. Можно просто оставить телефон — менеджер свяжется.';
    const side = m => (m.from === 'user' ? 'u' : 'b');
    const first = msgs.find(m => m.at);
    let html = `<div class="mc-day">${dayLabel(first ? first.at : Date.now())}</div>`, lastDay = new Date(first ? first.at : Date.now()).toDateString();
    const helloTail = !msgs.length || side(msgs[0]) !== 'b' || msgs[0].form;
    html += `<div class="mc-row${helloTail ? ' mc-tail' : ''}"><div class="mc-msg mc-bot">${rich(hello)}<span class="mc-time">${hhmm(first ? first.at : Date.now())}</span></div></div>`;
    msgs.forEach((m, i) => {
      const day = new Date(m.at).toDateString();
      if (day !== lastDay) { html += `<div class="mc-day">${dayLabel(m.at)}</div>`; lastDay = day; }
      const prev = i ? msgs[i - 1] : { from: 'bot' }, next = msgs[i + 1];
      const gap = side(prev) !== side(m) ? ' mc-gap' : '';
      const tail = !next || side(next) !== side(m) || next.form || (m.products || []).length ? ' mc-tail' : '';
      if (m.typing) { html += `<div class="mc-row mc-tail${gap}"><div class="mc-msg mc-bot mc-typing"><i></i><i></i><i></i></div></div>`; return; }
      if (m.form) { html += `<div class="mc-row mc-gap">${contactForm(m, i)}</div>`; return; }
      const who = m.from === 'user' ? 'mc-user' : 'mc-bot';
      html += `<div class="mc-row${m.from === 'user' ? ' mc-right' : ''}${gap}${tail}"><div class="mc-msg ${who}">${m.from === 'owner' ? '<div class="mc-from">Менеджер</div>' : ''}${m.from === 'user' ? text(m.text) : rich(m.text)}${stamp(m, i)}${m.orderUrl ? `<a class="mc-btn" href="${escapeHtml(m.orderUrl)}">Страница заказа</a>` : ''}${m.tg ? `<a class="mc-btn mc-tg" href="${escapeHtml(telegramShare(handoffText()))}" target="_blank" rel="noopener noreferrer">Продолжить в Telegram</a>` : ''}</div></div>${(m.products || []).map(card).join('')}`;
    });
    box.innerHTML = html;
    $('mc-chips').innerHTML = chips().map(([l, v]) => `<button type="button" data-mc-chip="${escapeHtml(v)}">${escapeHtml(l)}</button>`).join('');
    // Channels in the header always carry the carpet / the question.
    const tg = $('mc-tg'), wa = $('mc-wa'), call = $('mc-call');
    tg.href = telegramShare(handoffText());
    wa.hidden = !CONTACTS.phone; if (CONTACTS.phone) wa.href = whatsappLink(handoffText());
    call.hidden = !CONTACTS.phone; if (CONTACTS.phone) call.href = 'tel:' + String(CONTACTS.phone).replace(/[^\d+]/g, '');
    $('mc-send').disabled = busy || !input.value.trim();
    if (stick) box.scrollTop = box.scrollHeight;
    stick = false; $('mc-down').classList.toggle('show', !nearBottom());
    save();
  }
  function badge() { const b = $('mc-badge'); if (!b) return; b.textContent = unread; b.hidden = !unread; }

  function open(opts = {}) {
    const f = opts.focus || openCard();
    if (f) focus = f;
    win.classList.remove('hidden'); win.classList.add('mc-open'); fab.classList.add('open');
    if (mobile()) document.documentElement.classList.add('mc-lock');
    unread = 0; badge(); ls('mirazh-chat-opened', '1');
    if (opts.order) addForm();
    stick = true; render(); poll();
    if (!mobile()) setTimeout(() => input.focus(), 50);
  }
  function close() { fab.classList.remove('open'); win.classList.add('hidden'); win.classList.remove('mc-open'); document.documentElement.classList.remove('mc-lock'); }
  window.openConsultant = open;

  function addForm() {
    if (msgs.some(m => m.form && !m.done)) return;
    const p = focus && product(focus.id);
    msgs.push({ from: 'bot', form: true, text: '', productId: p ? p.id : '', size: p ? focusLabel(focus) : '' });
  }
  function startPoll() { ls('mirazh-chat-wait', String(Date.now())); clearInterval(pollTimer); pollTimer = setInterval(() => { if (!document.hidden) poll(); }, 20000); }
  async function poll() {
    const waiting = Number(ls('mirazh-chat-wait')) || 0;
    if (!waiting || waiting < Date.now() - 3 * 86400000) return;
    try {
      const r = await fetch('/api/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' }, body: JSON.stringify({ action: 'chat-poll', visitorId: VISITOR, since: ls('mirazh-chat-seen') || '' }) });
      const d = await r.json(); if (!r.ok || !Array.isArray(d.messages) || !d.messages.length) return;
      for (const m of d.messages) msgs.push({ from: 'owner', text: String(m.text) });
      ls('mirazh-chat-seen', d.messages[d.messages.length - 1].at);
      if (win.classList.contains('hidden')) { unread += d.messages.length; badge(); showToast('Менеджер ответил в чате'); }
      render();
    } catch {}
  }

  async function send(q) {
    q = String(q || '').trim().slice(0, 600);
    if (!q || busy) return;
    if (q === '#order') { msgs.push({ from: 'user', text: 'Хочу заказать' }); addForm(); render(); return; }
    if (q === '#call') { msgs.push({ from: 'user', text: 'Свяжитесь со мной' }); addForm(); render(); return; }
    stick = true; msgs.push({ from: 'user', text: q }); msgs.push({ from: 'bot', typing: true, text: '' });
    busy = true; input.value = ''; grow(); render();
    const f = focus && product(focus.id);
    let ok = false, d = {};
    try {
      const r = await fetch('/api/catalog', { method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' },
        body: JSON.stringify({ action: 'chat', text: q, visitorId: VISITOR, page: location.href.slice(0, 300), productId: f ? f.id : '', size: f ? focusLabel(focus) : '' }) });
      d = await r.json().catch(() => ({})); ok = r.ok;
    } catch {}
    msgs = msgs.filter(m => !m.typing); busy = false;
    if (ok && d.reply === null) { render(); return; }
    if (ok) {
      const m = { from: 'bot', text: String(d.reply || ''), products: Array.isArray(d.products) ? d.products.filter(id => product(id)).slice(0, 4) : [] };
      if (d.lead) { m.orderUrl = d.lead.token ? location.origin + '/order.html#' + d.lead.token : ''; if (m.orderUrl) ls('mirazh-last-order', m.orderUrl); startPoll(); }
      if (d.handoff) { m.tg = true; startPoll(); }
      msgs.push(m);
      if (d.askContact) { if (m.products[0] && (!focus || focus.id !== m.products[0])) focus = { id: m.products[0], sizeIdx: 0 }; addForm(); }
    } else {
      // Server or AI unavailable: still answer, and keep the way to the manager open.
      const phone = (q.match(/(?:\+\s*)?\d[\d\s().-]{8,18}\d/) || [''])[0];
      if (phone.replace(/\D/g, '').length >= 10) {
        const lead = await sendLead({ kind: 'callback', phone, items: f ? [{ id: f.id, size: focusLabel(focus), qty: 1 }] : [], comment: 'Из чата на сайте:\n' + transcript() });
        msgs.push({ from: 'bot', text: lead.number ? `Спасибо! Номер записан, заявка ${lead.number} у менеджера — он свяжется с вами.` : 'Не получилось записать номер — напишите, пожалуйста, в Telegram или WhatsApp (кнопки вверху).', tg: !lead.number });
      } else msgs.push({ from: 'bot', text: d.error && !/временно/.test(d.error) ? d.error : catalogAnswer(q), tg: true });
    }
    render();
  }
  async function submitForm(el) {
    const i = Number(el.dataset.mcForm), m = msgs[i]; if (!m) return;
    const v = n => (el.elements[n] && el.elements[n].value || '').trim();
    const err = el.querySelector('.mc-err'), btn = el.querySelector('button[type=submit]');
    if (v('phone').replace(/\D/g, '').length < 10) { err.textContent = 'Укажите телефон, например +7 978 123-45-67'; err.hidden = false; return; }
    btn.disabled = true; btn.textContent = 'Отправляем…';
    const items = m.productId ? [{ id: m.productId, size: m.size, qty: 1 }] : [];
    const d = await sendLead({ kind: items.length ? 'order' : 'callback', name: v('name'), phone: v('phone'), items, channel: 'site-chat',
      comment: `Из чата на сайте. Удобнее связаться: ${v('pref') || 'Позвонить'}\n${transcript()}` });
    if (!d.number) { btn.disabled = false; btn.textContent = 'Отправить менеджеру'; err.textContent = d.error || 'Не получилось отправить. Напишите нам в Telegram или WhatsApp.'; err.hidden = false; return; }
    const url = d.token ? location.origin + '/order.html#' + d.token : '';
    if (url) ls('mirazh-last-order', url);
    m.done = `Готово! Заявка ${d.number} у менеджера. ${v('pref') === 'Позвонить' ? 'Он позвонит' : 'Он напишет в ' + v('pref')} в ближайшее рабочее время и подтвердит наличие и доставку.`;
    msgs.push({ from: 'bot', text: 'Пока ждёте — можно задать здесь любой вопрос. Ответ менеджера тоже придёт сюда.', orderUrl: url });
    startPoll(); render();
  }

  new MutationObserver(() => {
    // The chat follows the carpet that is open now.
    const f = openCard(); if (f && !win.classList.contains('hidden') && (!focus || focus.id !== f.id || focus.sizeIdx !== f.sizeIdx)) { focus = f; render(); }
  }).observe($('product-modal') || document.body, { attributes: true, attributeFilter: ['class'], subtree: false });

  const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; $('mc-send').disabled = busy || !input.value.trim(); };
  input.addEventListener('input', grow);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); } });
  form.addEventListener('submit', e => { e.preventDefault(); send(input.value); });
  fab.addEventListener('click', () => (win.classList.contains('hidden') ? open() : close()));
  $('ai-chat-close').addEventListener('click', close);
  $('mc-back').addEventListener('click', close);
  box.addEventListener('scroll', () => $('mc-down').classList.toggle('show', !nearBottom()), { passive: true });
  $('mc-down').addEventListener('click', () => box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }));
  win.addEventListener('click', e => {
    if (e.target.closest('[data-open-callback]')) { close(); return; } // the page's own callback form opens
    const t = e.target.closest('[data-mc-chip],[data-mc-open],[data-mc-order],#mc-focus-x'); if (!t) return;
    if (t.id === 'mc-focus-x') { focus = null; render(); return; }
    if (t.dataset.mcChip) return send(t.dataset.mcChip);
    const id = t.dataset.mcOpen || t.dataset.mcOrder, idx = Number(t.dataset.mcSize) || 0;
    if (t.dataset.mcOpen) { if (mobile()) close(); openProductModal(id, idx); return; }
    focus = { id, sizeIdx: idx }; msgs.push({ from: 'user', text: 'Хочу заказать' }); addForm(); render();
  });
  win.addEventListener('submit', e => { const f = e.target.closest('[data-mc-form]'); if (f) { e.preventDefault(); submitForm(f); } });
  try { if ((Number(ls('mirazh-chat-wait')) || 0) > Date.now() - 3 * 86400000) { startPoll(); setTimeout(poll, 1500); } } catch {}
  render();
})();
