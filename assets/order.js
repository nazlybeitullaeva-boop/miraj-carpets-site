'use strict';
// Buyer's private order page: loads the order by the token in the link.
(async () => {
  const root = document.getElementById('root'), token = location.hash.slice(1);
  const rub = n => n ? Number(n).toLocaleString('ru-RU') + ' ₽' : 'по запросу';
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  try {
    const r = await fetch('/api/catalog?order=' + encodeURIComponent(token)); const d = await r.json();
    if (!r.ok) throw Error(d.error || 'Заказ не найден');
    const o = d.order, c = d.contacts || {};
    const head = el('div', 'card'); head.append(el('h1', '', 'Заказ ' + o.number), el('div', 'muted', 'Оформлен ' + new Date(o.createdAt).toLocaleString('ru-RU') + (o.name ? ' · ' + o.name : '')), el('span', 'status', o.statusText || o.status));
    const items = el('div', 'card'); items.append(el('div', 'muted', 'Ковры'));
    for (const i of o.items) {
      const row = el('div', 'item'), left = el('div'); const a = el('a', '', i.name); a.href = '/?product=' + encodeURIComponent(i.id) + '#catalog';
      left.append(a, el('div', 'muted', [i.size, '× ' + i.qty].filter(Boolean).join(' '))); row.append(left, el('div', 'sum', rub(i.sum))); items.append(row);
    }
    const tot = el('div', 'total'); tot.append(el('span', '', 'Итого по прайсу'), el('span', '', rub(o.total))); items.append(tot);
    items.append(el('div', 'muted', 'Окончательную сумму, наличие и доставку подтверждает владелец магазина.'));
    const hist = el('div', 'card'); hist.append(el('div', 'muted', 'История заказа')); const ol = el('ol', 'steps');
    for (const h of o.history) { const li = el('li'); li.append(el('strong', '', h.text), el('div', 'muted', new Date(h.at).toLocaleString('ru-RU'))); ol.append(li); }
    hist.append(ol);
    const help = el('div', 'card'); help.append(el('div', 'muted', 'Вопросы по заказу'));
    const msg = `Здравствуйте! Вопрос по заказу ${o.number}: ${location.href}`, btns = el('div', 'btns');
    if (c.phone) { const w = el('a', 'wa', 'WhatsApp'); w.href = 'https://wa.me/' + c.phone.replace(/\D/g, '').replace(/^8/, '7') + '?text=' + encodeURIComponent(msg); w.target = '_blank'; btns.append(w); }
    const t = el('a', 'tg', 'Telegram'); t.onclick = () => navigator.clipboard?.writeText(msg).catch(() => {}); t.href = c.chat ? c.chat + '?text=' + encodeURIComponent(msg) : 'https://t.me/share/url?url=' + encodeURIComponent(location.href) + '&text=' + encodeURIComponent(msg); t.target = '_blank'; btns.append(t);
    help.append(btns);
    root.replaceChildren(head, items, hist, help);
  } catch (e) { root.replaceChildren(el('div', 'card err', e.message + '. Проверьте ссылку или напишите менеджеру.')); }
})();
