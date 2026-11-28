'use strict';
// Owner cabinet: customers and their full history before and after the purchase.
(() => {
  const el = id => document.getElementById(id);
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
  const rub = n => Number(n || 0).toLocaleString('ru-RU') + ' ₽';
  const when = s => new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  let api, t;
  async function list() {
    const d = await api('/api/catalog', { action: 'customers', q: el('cust-q').value });
    el('cust-list').replaceChildren(...(d.customers.length ? d.customers.slice(0, 50).map(c => {
      const b = node('button', undefined, 'cust-row'); b.type = 'button';
      const left = node('span'); left.append(node('strong', c.name || 'Без имени'), node('small', [c.phone, c.email].filter(Boolean).join(' · ')));
      const right = node('span'); right.style.textAlign = 'right'; right.append(node('strong', c.bought ? rub(c.spent) : 'ещё не купил'), node('small', `заявок: ${c.requests} · ${when(c.last)}`));
      b.append(left, right); b.onclick = () => open(c.id); return b;
    }) : [node('p', 'Клиентов пока нет. Они появятся, когда покупатели оставят заявку с телефоном или почтой.', 'note')]));
  }
  async function open(id) {
    const d = await api('/api/catalog', { action: 'customer', id }), c = d.customer, card = el('cust-card');
    const head = node('div'); head.className = 'lead';
    head.append(node('h3', c.name || 'Клиент без имени'), node('div', [c.phone, c.email].filter(Boolean).join(' · '), 'meta'), node('div', `Покупок: ${d.bought} на ${rub(d.spent)} · заявок: ${d.leads.length} · с нами с ${when(c.created_at)}`, 'meta'));
    const row = node('div', undefined, 'row');
    if (c.phone) { const a = node('a', 'Позвонить'); a.href = 'tel:' + c.phone.replace(/[^+0-9]/g, ''); const w = node('a', 'WhatsApp'); w.href = 'https://wa.me/' + c.phone.replace(/\D/g, '').replace(/^8/, '7'); w.target = '_blank'; row.append(a, w); }
    head.append(row);
    const tl = node('ol', undefined, 'tl'); let phase = null;
    for (const e of d.timeline) {
      if (e.phase !== phase) { phase = e.phase; tl.append(node('li', phase === 'after' ? 'После покупки' : (d.bought ? 'До покупки' : 'История'), 'phase')); }
      const li = node('li', undefined, (e.phase === 'after' ? 'after ' : '') + (e.kind === 'order' ? 'order' : ''));
      li.append(node('div', when(e.at), 'when'), node('strong', e.title), node('div', e.text || ''));
      tl.append(li);
    }
    if (!d.timeline.length) tl.append(node('li', 'Событий пока нет.'));
    const form = node('form'); const ta = node('textarea'); ta.placeholder = 'Заметка: договорились о доставке, оплатил, отзыв, повторная покупка…'; ta.maxLength = 1000; const save = node('button', 'Добавить в историю'); save.type = 'submit';
    form.append(ta, save);
    form.onsubmit = async e => { e.preventDefault(); try { await api('/api/catalog', { action: 'customer-note', customerId: c.id, text: ta.value }); el('status').textContent = 'Заметка добавлена в историю клиента.'; await open(c.id); } catch (err) { el('status').textContent = err.message; } };
    card.replaceChildren(head, tl, form);
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  el('cust-q').oninput = () => { clearTimeout(t); t = setTimeout(() => list().catch(e => { el('status').textContent = e.message; }), 250); };
  window.addEventListener('mirazh:customer', e => { el('customers').hidden = false; open(e.detail).catch(err => { el('status').textContent = err.message; }); });
  window.addEventListener('mirazh:notifications', () => { if (api && !el('customers').hidden) list().catch(() => {}); });
  window.addEventListener('mirazh:open', e => {
    api = e.detail.api;
    if (!e.detail.database || !['owner', 'editor'].includes(e.detail.user.role)) return;
    el('customers').hidden = false; list().catch(err => { el('status').textContent = err.message; });
  }, { once: true });
})();
