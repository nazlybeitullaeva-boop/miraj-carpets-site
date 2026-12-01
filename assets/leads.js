'use strict';
// Owner cabinet: requests from the storefront (basket, consultant questions, partnership).
(() => {
  const el = id => document.getElementById(id);
  const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
  const KINDS = { order: 'Заказ из корзины', consult: 'Вопрос по ковру', coop: 'Сотрудничество', waitlist: 'Ждёт поступления', ask: 'Вопрос ИИ-менеджеру', callback: '📞 Перезвонить' };
  const STATUS = { new: 'Новая', in_work: 'В работе', done: 'Завершена', canceled: 'Отменена' };
  const NEXT = { new: [['in_work', 'Взять в работу'], ['canceled', 'Отменить']], in_work: [['done', 'Завершить'], ['canceled', 'Отменить']], done: [['in_work', 'Вернуть в работу']], canceled: [['new', 'Восстановить']] };
  let api, role, filter = 'new', timer;
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
  function card(l) {
    const d = l.details || {}, box = node('article', undefined, 'lead st-' + l.status);
    box.append(node('h3', `${KINDS[l.kind] || l.kind} · ${l.number}`));
    box.append(node('div', `${new Date(l.created_at).toLocaleString('ru-RU')} · ${STATUS[l.status]}${l.handled_by ? ' · ' + l.handled_by : ''}`, 'meta'));
    const who = node('div', undefined, 'row');
    if (l.name) who.append(node('strong', l.name));
    if (l.phone) { const a = node('a', l.phone); a.href = 'tel:' + l.phone.replace(/[^+0-9]/g, ''); who.append(a); const w = node('a', 'WhatsApp'); w.href = 'https://wa.me/' + l.phone.replace(/\D/g, '').replace(/^8/, '7'); w.target = '_blank'; w.rel = 'noopener'; who.append(w); }
    if (l.email) { const a = node('a', l.email); a.href = 'mailto:' + l.email; who.append(a); }
    if (who.childNodes.length) box.append(who);
    if (d.items && d.items.length) {
      const ul = node('ul');
      for (const i of d.items) {
        const li = node('li'); const a = node('a', i.name); a.href = '/?product=' + encodeURIComponent(i.id) + '#catalog'; a.target = '_blank';
        li.append(a, document.createTextNode(` · арт. ${i.sku || '—'} · ${i.size || 'размер не выбран'} × ${i.qty} · ${i.sum ? rub(i.sum) : 'цена по запросу'}`)); ul.append(li);
      }
      box.append(ul);
    }
    const extra = [l.total ? 'Сумма по прайсу: ' + rub(l.total) : '', d.region ? 'Регион: ' + d.region : '', d.delivery ? 'Доставка: ' + ({ courier: 'курьер по Москве и области', cdek: 'СДЭК', pochta: 'Почта России', tk: 'транспортная компания' }[d.delivery] || d.delivery) : '', typeof d.payment === 'string' && d.payment ? 'Оплата: ' + ({ link: 'картой/СБП по ссылке', on_delivery: 'при получении', discuss: 'обсудить' }[d.payment] || d.payment) : '',
      d.payment && d.payment.status ? (d.payment.status === 'confirmed' ? '✓ Оплата получена' : '⏳ Клиент сообщил об оплате, проверьте поступление') + (d.payment.amount ? ': ' + rub(d.payment.amount) : '') + (d.payment.receipt ? ' · чек в чате' : '') : '',
      d.channel === 'telegram' ? 'Из Telegram' + (d.telegramUser ? ' · @' + d.telegramUser : '') : '', d.address ? 'Адрес: ' + d.address : '', d.role ? 'Направление: ' + d.role : '', d.question ? 'Вопрос покупателя: ' + d.question : '', d.reason ? 'Причина передачи: ' + ({ discount: 'скидка сверх полномочий', delivery: 'нестандартная доставка или оплата', payment: 'подтверждение оплаты', returns: 'возврат, обмен, гарантия', complaint: 'претензия или конфликт', product_data: 'нет критичных данных о товаре', custom: 'индивидуальный заказ', owner: 'покупатель просит владельца', unavailable: 'ИИ недоступен' }[d.reason] || d.reason) : '', d.learned ? '✓ Ответ сохранён в базе знаний ИИ-менеджера' : '', d.comment ? 'Комментарий: ' + d.comment : '', l.note ? 'Заметка: ' + l.note : ''].filter(Boolean);
    for (const t of extra) box.append(node('div', t, 'meta'));
    if (l.customer_id) { const h = node('button', 'История клиента'); h.type = 'button'; h.onclick = () => window.dispatchEvent(new CustomEvent('mirazh:customer', { detail: l.customer_id })); box.append(h); }
    if (role === 'owner' || role === 'editor') {
      const row = node('div', undefined, 'row'), note = node('textarea'); note.placeholder = 'Заметка (видна команде)'; note.maxLength = 1000; note.value = l.note || '';
      if (d.visitorId || d.telegramChat) {
        for (const rp of d.replies || []) box.append(node('div', `↳ Ответ (${rp.by || ''}, ${new Date(rp.at).toLocaleString('ru-RU')}): ${rp.text}`, 'meta'));
        const answer = node('textarea'); answer.placeholder = d.telegramChat ? 'Ответ клиенту — уйдёт в его Telegram от имени ИИ-менеджера' : 'Ответ клиенту — появится в чате на сайте'; answer.maxLength = 1000;
        const send = node('button', 'Ответить клиенту'); send.type = 'button';
        let learn = null;
        if (l.kind === 'ask') { const lab = node('label'); lab.style.cssText = 'display:inline-flex;gap:6px;align-items:center;font-size:13px;width:auto;margin:0 6px'; learn = document.createElement('input'); learn.type = 'checkbox'; learn.checked = true; learn.style.cssText = 'width:18px;height:18px;min-height:0;margin:0;flex:none'; lab.append(learn, document.createTextNode('Запомнить ответ в базе знаний ИИ-менеджера')); box.append(lab); }
        send.onclick = async () => { if (answer.value.trim().length < 2) return; send.disabled = true; try { const r = await api('/api/catalog', { action: 'lead-reply', id: l.id, text: answer.value, learn: !learn || learn.checked }); el('status').textContent = `Ответ отправлен ${r.where}.`; await load(); } catch (e) { el('status').textContent = e.message; send.disabled = false; } };
        box.append(answer, send);
      }
      if (l.kind === 'order' && !(d.payment && d.payment.status === 'confirmed')) {
        const paid = node('button', d.payment && d.payment.status === 'claimed' ? 'Оплата получена' : 'Отметить оплату'); paid.type = 'button';
        paid.onclick = async () => { const def = (d.payment && d.payment.amount) || l.total || ''; const v = prompt(`Сумма, которая пришла по заказу ${l.number}, ₽`, def); if (v === null) return; paid.disabled = true; try { await api('/api/catalog', { action: 'lead-paid', id: l.id, amount: Number(String(v).replace(/\D/g, '')) || undefined }); el('status').textContent = `Оплата по заказу ${l.number} записана.`; await load(); } catch (e) { el('status').textContent = e.message; paid.disabled = false; } };
        row.append(paid);
      }
      // The buyer hears about «в работе» / «завершена» in the chat where they wrote (Telegram or the site chat), unless unticked.
      const canTell = l.kind === 'order' && (d.telegramChat || d.visitorId) && (l.status === 'new' || l.status === 'in_work');
      let tell = null;
      if (canTell) { const lab = node('label'); lab.style.cssText = 'display:inline-flex;gap:6px;align-items:center;font-size:13px;white-space:nowrap;width:auto;margin:0 6px'; tell = document.createElement('input'); tell.type = 'checkbox'; tell.style.cssText = 'width:18px;height:18px;min-height:0;margin:0;flex:none'; tell.checked = true; lab.append(tell, document.createTextNode(d.telegramChat ? 'Сообщить покупателю в Telegram' : 'Сообщить покупателю в чат на сайте')); row.append(lab); }
      for (const [st, label] of NEXT[l.status] || []) {
        const b = node('button', label); b.type = 'button';
        b.onclick = async () => { b.disabled = true; try { const r = await api('/api/catalog', { action: 'lead-status', id: l.id, status: st, note: note.value, notify: !!(tell && tell.checked) && ((l.status === 'new' && st === 'in_work') || (l.status === 'in_work' && st === 'done')) }); el('status').textContent = `Заявка ${l.number}: ${STATUS[st].toLowerCase()}.` + (r.told ? ` Покупателю отправлено ${r.told}.` : ''); await load(); } catch (e) { el('status').textContent = e.message; b.disabled = false; } };
        row.append(b);
      }
      if (role === 'owner' && l.status === 'canceled') { const del = node('button', 'Удалить навсегда'); del.type = 'button'; del.className = 'secondary'; del.onclick = async () => { if (!confirm(`Удалить заявку ${l.number} без возможности восстановления?`)) return; try { await api('/api/catalog', { action: 'lead-delete', id: l.id }); await load(); } catch (e) { el('status').textContent = e.message; } }; row.append(del); }
      box.append(note, row);
    }
    return box;
  }
  async function load() {
    const d = await api('/api/catalog', { action: 'leads', status: filter });
    const c = d.counts || {};
    el('leads-new').hidden = !c.new; el('leads-new').textContent = c.new || '';
    el('leads-stats').replaceChildren(...Object.entries(STATUS).map(([k, label]) => { const b = node('div'); b.append(node('strong', String(c[k] || 0)), document.createTextNode(label)); return b; }));
    el('leads-list').replaceChildren(...(d.leads.length ? d.leads.map(card) : [node('p', 'Заявок в этом разделе нет.', 'note')]));
  }
  document.querySelectorAll('[data-lstatus]').forEach(b => b.onclick = () => {
    filter = b.dataset.lstatus; document.querySelectorAll('[data-lstatus]').forEach(x => x.setAttribute('aria-selected', String(x === b)));
    load().catch(e => { el('status').textContent = e.message; });
  });
  window.addEventListener('mirazh:notifications', () => { if (api && !el('leads').hidden) load().catch(() => {}); });
  window.addEventListener('mirazh:open', e => {
    api = e.detail.api; role = e.detail.user.role;
    if (!e.detail.database || !['owner', 'editor'].includes(role)) return;
    el('leads').hidden = false; load().catch(err => { el('status').textContent = err.message; });
    clearInterval(timer); timer = setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 60000);
  }, { once: true });
})();
