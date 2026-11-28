'use strict';
// CRM finance section: analytics, orders and payment links, payments, refunds with owner approval, notifications.
// All DOM text is set via textContent; amounts arrive from the server in kopecks.
(() => {
  const el = id => document.getElementById(id);
  const rub = c => c === null || c === undefined ? '—' : (Number(c) / 100).toLocaleString('ru-RU', { style: 'currency', currency: 'RUB' });
  const dt = v => v ? new Date(v).toLocaleString('ru-RU') : '—';
  const ORDER = { awaiting_approval: 'Ждёт подтверждения владельца', awaiting_payment: 'Не оплачен', pending: 'Ожидает оплаты', paid: 'Оплачен', partially_refunded: 'Частичный возврат', refunded: 'Возвращён', cancelled: 'Отменён' };
  const PAY = { creating: 'Создаётся', pending: 'Ожидает', waiting_for_capture: 'Ждёт подтверждения', succeeded: 'Оплачен', canceled: 'Отменён', failed: 'Ошибка' };
  const REFUND = { awaiting_approval: 'Ждёт владельца', creating: 'Отправляется', pending: 'В обработке', succeeded: 'Выполнен', canceled: 'Отменён ЮKassa', rejected: 'Отклонён', failed: 'Ошибка' };
  const METHOD = { bank_card: 'Карта', sbp: 'СБП', yoo_money: 'ЮMoney', sberbank: 'SberPay', tinkoff_bank: 'T-Pay', sber_loan: 'Кредит Сбера', cash: 'Наличные', bank_transfer: 'Перевод', any: 'Любой' };
  let api, user, summary, token = '';
  const say = t => { el('status').textContent = t; };
  const node = (tag, text, attrs = {}) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; Object.assign(n, attrs); return n; };
  function table(head, rows, onClick) {
    const t = node('table'), h = node('tr');
    head.forEach(x => h.append(node('th', x))); t.append(h);
    rows.forEach(r => { const tr = node('tr'); r.cells.forEach(c => tr.append(node('td', c))); if (onClick) { tr.className = 'click'; tr.tabIndex = 0; tr.onclick = () => onClick(r); tr.onkeydown = e => { if (e.key === 'Enter') onClick(r); }; } t.append(tr); });
    return rows.length ? t : node('p', 'Ничего не найдено.', { className: 'note' });
  }
  const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
  // Confirmation dialog for money operations: order number + password re-entry.
  function confirmDialog({ title, text, number, password }) {
    return new Promise(resolve => {
      const d = el('fin-dialog'); el('fin-dialog-title').textContent = title; el('fin-dialog-text').textContent = text || '';
      el('fin-dialog-number-wrap').hidden = !number; el('fin-dialog-pass-wrap').hidden = !password || user.bootstrap;
      el('fin-dialog-number').value = ''; el('fin-dialog-pass').value = '';
      d.onclose = () => { const ok = d.returnValue === 'ok'; const out = ok ? { confirm: el('fin-dialog-number').value.trim(), password: el('fin-dialog-pass').value } : null; el('fin-dialog-pass').value = ''; resolve(out); };
      d.showModal();
    });
  }
  const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { say(e.message); } };

  // ---- Summary ----
  async function loadSummary() {
    summary = await api('/api/finance?' + qs({ from: el('fin-from').value, to: el('fin-to').value }));
    const a = summary.analytics, c = summary.config;
    el('fin-mode').textContent = `Режим: ${c.mode === 'live' ? 'рабочий' : 'тестовый'} · ЮKassa: ${c.ready ? 'подключена' : 'не готова'} · чеки: ${{ off: 'не формируются', yookassa: 'через ЮKassa', external: 'внешняя касса' }[c.receipts]} · Telegram: ${c.telegram ? 'подключён' : 'не подключён'}` + (c.problems.length ? '\nНастроить: ' + c.problems.join('; ') : '') + (c.pricesApproved ? '' : '\nЦены не утверждены (PRICES_APPROVED) — создание заказов закрыто.');
    el('fin-mode').style.whiteSpace = 'pre-wrap';
    el('fin-stats').replaceChildren(...[['Выручка за период', rub(a.gross)], ['Чистая (минус возвраты)', rub(a.net)], ['Возвраты', rub(a.refunds)], ['Успешных платежей', a.successCount], ['Средний чек', rub(a.averageCheck)], ['Неуспешных попыток', a.failedCount], ['Неоплаченные заказы', `${a.unpaidCount} · ${rub(a.unpaidAmount)}`], ['Комиссии ЮKassa', a.feesKnownFor ? rub(a.fees) + (a.feesComplete ? '' : ' (неполные данные)') : 'нет данных'], ['Выручка за всё время', rub(a.totalRevenue)]]
      .map(([l, v]) => { const d = node('div'); d.append(node('strong', String(v)), document.createTextNode(l)); return d; }));
    el('fin-methods').replaceChildren(node('h3', 'Способы оплаты'), table(['Способ', 'Платежей', 'Сумма', 'Комиссия'], a.methods.map(m => ({ cells: [m.label, m.count, rub(m.amount), rub(m.fee)] }))));
    el('fin-anomalies').replaceChildren(...(summary.anomalies.length ? summary.anomalies.map(x => node('p', x.text, { className: 'sev-' + x.severity })) : [node('p', 'Расхождений не найдено.', { className: 'note' })]));
    const reqs = summary.refundRequests;
    el('fin-requests').replaceChildren(...(reqs.length ? reqs.map(r => {
      const p = node('p', `Возврат ${rub(r.amount)} по заказу ${r.number} · ${r.reason} · ${dt(r.created_at)} `, { className: 'sev-warning' });
      if (user.role === 'owner') for (const [label, approve] of [['Одобрить', true], ['Отклонить', false]]) {
        const b = node('button', label, { type: 'button' }); if (!approve) b.className = 'secondary';
        b.onclick = guard(async () => { const c = await confirmDialog({ title: `${label} возврат ${rub(r.amount)}?`, text: `Заказ ${r.number}. ${approve ? 'Деньги будут возвращены покупателю через ЮKassa.' : ''}`, number: true, password: true }); if (!c) return; const d = await api('/api/finance', { action: 'approve-refund', refundId: r.id, approve, ...c }); say(approve ? `Возврат: ${REFUND[d.status] || d.status}.` : 'Запрос отклонён.'); await loadSummary(); });
        p.append(b);
      }
      return p;
    }) : [node('p', 'Нет запросов.', { className: 'note' })]));
    await loadNotices(true);
  }
  el('fin-load').onclick = guard(loadSummary);
  el('fin-export').onclick = guard(async () => {
    const r = await fetch('/api/finance?' + qs({ view: 'export', from: el('fin-from').value, to: el('fin-to').value }), { credentials: 'same-origin', headers: { 'X-Requested-With': 'Mirazh', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...((() => { try { const s = (localStorage.getItem('mirazh-session')||sessionStorage.getItem('mirazh-session')); return s ? { 'X-Mirazh-Session': s } : {}; } catch { return {}; } })()) } });
    if (!r.ok) throw Error((await r.json()).error); const url = URL.createObjectURL(await r.blob()); const a = node('a', '', { href: url, download: 'payments.csv' }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  el('fin-ai').onclick = guard(async () => { el('fin-ai').disabled = true; try { const d = await api('/api/finance', { action: 'ai-summary', from: el('fin-from').value, to: el('fin-to').value }); el('fin-ai-text').hidden = false; el('fin-ai-text').textContent = (d.source === 'gemini' ? 'Gemini (только анализ, без действий):\n' : 'Автоматическая сводка:\n') + d.text; } finally { el('fin-ai').disabled = false; } });
  el('fin-jobs').onclick = guard(async () => { const d = await api('/api/finance', { action: 'run-jobs' }); say(`Сверка выполнена: платежей ${d.reconcile.payments}, возвратов ${d.reconcile.refunds}, ошибок ${d.reconcile.errors}.`); await loadSummary(); });

  // ---- Orders ----
  function itemRow() {
    const row = node('div', undefined, { className: 'item-row' });
    for (const [label, name, type, extra] of [['Позиция', 'name', 'text', { maxLength: 128, required: true }], ['Кол-во', 'quantity', 'number', { min: 1, max: 100, value: 1, required: true }], ['Цена, ₽', 'price', 'number', { min: 1, step: '0.01', required: true }]]) {
      const l = node('label', label); l.append(Object.assign(node('input'), { name, type, ...extra })); row.append(l);
    }
    const del = node('button', '×', { type: 'button', className: 'secondary', title: 'Удалить позицию' }); del.onclick = () => { if (el('order-items').children.length > 1) row.remove(); }; row.append(del);
    el('order-items').append(row);
  }
  el('order-add-item').onclick = itemRow;
  el('order-form').onsubmit = guard(async e => {
    e.preventDefault(); const f = new FormData(e.target);
    const items = [...el('order-items').children].map(r => ({ name: r.querySelector('[name=name]').value, quantity: Number(r.querySelector('[name=quantity]').value), price: Number(r.querySelector('[name=price]').value) }));
    const d = await api('/api/finance', { action: 'create-order', items, delivery: Number(f.get('delivery')) || 0, description: f.get('description'), customer: { email: f.get('email'), phone: f.get('phone') } });
    showLink(d.paymentUrl, d.status === 'awaiting_approval' ? `Заказ ${d.number} на ${rub(d.amount)} создан и ждёт подтверждения владельца. Ссылка заработает после подтверждения:` : `Заказ ${d.number} на ${rub(d.amount)} создан. Отправьте покупателю ссылку (она показывается один раз):`);
    e.target.reset(); el('order-items').replaceChildren(); itemRow(); await loadOrders();
  });
  function showLink(url, text) {
    const p = el('order-link'); p.hidden = false; p.replaceChildren(node('span', text + ' '), node('code', url), document.createElement('br'));
    const b = node('button', 'Скопировать ссылку', { type: 'button' }); b.onclick = guard(async () => { await navigator.clipboard.writeText(url); say('Ссылка скопирована.'); }); p.append(b);
    el('order-create').open = true;
  }
  async function loadOrders() {
    const d = await api('/api/finance?' + qs({ view: 'orders', q: el('orders-q').value.trim(), status: el('orders-status').value }));
    el('orders-list').replaceChildren(table(['Заказ', 'Создан', 'Сумма', 'Оплачено', 'Возвращено', 'Статус'], d.orders.map(o => ({ id: o.id, cells: [o.number, dt(o.created_at), rub(o.amount), rub(o.paid), rub(o.refunded), ORDER[o.status] + (o.last_error && o.status !== 'paid' ? ' · ' + o.last_error : '')] })), r => openOrder(r.id).catch(e => say(e.message))));
  }
  el('orders-load').onclick = guard(loadOrders);
  async function openOrder(id) {
    const d = await api('/api/finance?' + qs({ view: 'order', id })), o = d.order, box = el('order-detail'), receipts = summary?.config.receipts === 'yookassa';
    box.hidden = false; box.replaceChildren(node('h3', `Заказ ${o.number} · ${ORDER[o.status]}`),
      node('p', `Сумма ${rub(o.amount)} · оплачено ${rub(o.paid_amount)} · возвращено ${rub(o.refunded_amount)} · срок оплаты до ${dt(o.expires_at)}`, { className: 'note' }),
      node('p', `Покупатель: ${[o.customer.email, o.customer.phone].filter(Boolean).join(', ') || 'контакты не указаны'}`, { className: 'note' }),
      table(['Позиция', 'Кол-во', 'Цена', 'Сумма'], o.items.map(i => ({ cells: [i.name, i.quantity, rub(i.price), rub(i.price * i.quantity)] }))),
      node('h4', 'Платежи'), table(['Создан', 'ID ЮKassa', 'Способ', 'Сумма', 'Комиссия', 'Статус'], d.payments.map(p => ({ id: p.id, status: p.status, cells: [dt(p.created_at), p.provider === 'manual' ? 'вручную' : p.provider_payment_id || '—', METHOD[p.method || p.requested_method] || p.method || '—', rub(p.amount), rub(p.fee), PAY[p.status] + (p.test ? ' · тест' : '') + (p.error ? ' · ' + p.error : '')] })), user.role !== 'viewer' ? r => { if (['pending', 'waiting_for_capture'].includes(r.status)) guard(async () => { await api('/api/finance', { action: 'sync-payment', paymentId: r.id }); await openOrder(id); say('Статус запрошен в ЮKassa.'); })(); } : null),
      node('h4', 'Возвраты'), table(['Создан', 'Сумма', 'Причина', 'Статус'], d.refunds.map(r => ({ cells: [dt(r.created_at), rub(r.amount), r.reason, REFUND[r.status] + (r.error ? ' · ' + r.error : '')], ...r })), user.role === 'owner' ? r => { if (r.status === 'creating') guard(async () => { const x = await api('/api/finance', { action: 'retry-refund', refundId: r.id }); say('Возврат: ' + (REFUND[x.status] || x.status)); await openOrder(id); })(); } : null),
      node('h4', 'История операций'), node('ol', undefined));
    box.querySelector('ol').append(...d.history.map(h => node('li', `${dt(h.created_at)} — ${({ order: 'заказ', payment: 'платёж', refund: 'возврат' })[h.entity]}: ${h.from_status || '∅'} → ${h.to_status || (h.detail?.action || '')} · ${h.source}`)));
    const actions = node('div', undefined, { className: 'actions' }), btn = (label, fn, cls) => { const b = node('button', label, { type: 'button' }); if (cls) b.className = cls; b.onclick = guard(fn); actions.append(b); };
    const reload = async msg => { say(msg); await openOrder(id); await loadOrders(); };
    if (user.role === 'owner' && o.status === 'awaiting_approval') btn('Подтвердить цену и открыть оплату', async () => { const c = await confirmDialog({ title: `Подтвердить заказ ${o.number} на ${rub(o.amount)}?`, text: 'Проверьте позиции и цены.', password: true }); if (c) { await api('/api/finance', { action: 'approve-order', orderId: id, password: c.password }); await reload('Заказ подтверждён.'); } });
    if (user.role !== 'viewer' && !['cancelled', 'refunded'].includes(o.status)) btn('Новая ссылка на оплату', async () => { const x = await api('/api/finance', { action: 'reissue-link', orderId: id }); showLink(x.paymentUrl, 'Новая ссылка (старая больше не работает):'); });
    if (user.role === 'owner' && ['awaiting_payment', 'pending'].includes(o.status)) btn('Подтвердить оплату вручную', async () => { const method = confirm('Оплата наличными? (Отмена — банковский перевод)') ? 'cash' : 'bank_transfer'; const c = await confirmDialog({ title: `Отметить заказ ${o.number} оплаченным (${METHOD[method]})?`, text: 'Используйте только если деньги фактически получены вне ЮKassa.', number: true, password: true }); if (c) { await api('/api/finance', { action: 'manual-confirm', orderId: id, method, ...c }); await reload('Оплата подтверждена вручную.'); } }, 'secondary');
    if (user.role === 'owner' && ['awaiting_approval', 'awaiting_payment', 'pending'].includes(o.status)) btn('Отменить заказ', async () => { if (!confirm(`Отменить заказ ${o.number}?`)) return; await api('/api/finance', { action: 'cancel-order', orderId: id }); await reload('Заказ отменён.'); }, 'secondary');
    box.append(actions);
    if (user.role !== 'viewer' && ['paid', 'partially_refunded'].includes(o.status)) {
      const f = node('form'); f.append(node('h4', user.role === 'owner' ? 'Возврат' : 'Запросить возврат (подтверждает владелец)'));
      if (receipts) o.items.forEach((it, i) => { const l = node('label', `${it.name} — вернуть шт. (из ${it.quantity})`); l.append(Object.assign(node('input'), { type: 'number', min: 0, max: it.quantity, value: 0, name: 'q' + i })); f.append(l); });
      else { const l = node('label', 'Сумма возврата, ₽ (пусто — весь остаток)'); l.append(Object.assign(node('input'), { type: 'number', min: 1, step: '0.01', name: 'amount' })); f.append(l); }
      const l = node('label', 'Причина'); l.append(Object.assign(node('input'), { name: 'reason', required: true, minLength: 3, maxLength: 250 })); f.append(l, node('button', user.role === 'owner' ? 'Оформить возврат' : 'Отправить запрос'));
      f.onsubmit = guard(async e => {
        e.preventDefault(); const fd = new FormData(f), body = { action: 'refund', orderId: id, reason: fd.get('reason') };
        if (receipts) { body.items = o.items.map((it, i) => ({ index: i, quantity: Number(fd.get('q' + i)) })).filter(x => x.quantity > 0); if (!body.items.length) throw Error('Укажите количество для возврата'); }
        else if (fd.get('amount')) body.amount = Number(fd.get('amount')); else body.full = true;
        if (user.role === 'owner') { const c = await confirmDialog({ title: 'Подтвердите возврат денег покупателю', text: `Заказ ${o.number}. ${body.amount ? rub(Math.round(body.amount * 100)) : 'Сумма по выбранным позициям / весь остаток'}.`, number: true, password: true }); if (!c) return; Object.assign(body, c); }
        const x = await api('/api/finance', body); await reload(x.status === 'awaiting_approval' ? 'Запрос отправлен владельцу.' : 'Возврат: ' + (REFUND[x.status] || x.status) + (x.retry ? '. ЮKassa недоступна — повтор будет выполнен автоматически.' : ''));
      });
      box.append(f);
    }
    box.scrollIntoView({ behavior: 'smooth' });
  }

  // ---- Payments ----
  el('pay-load').onclick = guard(async () => {
    const d = await api('/api/finance?' + qs({ view: 'payments', q: el('pay-q').value.trim(), status: el('pay-status').value, method: el('pay-method').value, from: el('pay-from').value, to: el('pay-to').value }));
    el('pay-list').replaceChildren(table(['Дата', 'Заказ', 'Способ', 'Сумма', 'Комиссия', 'Статус'], d.payments.map(p => ({ order: p.order_id, cells: [dt(p.paid_at || p.created_at), p.number, METHOD[p.method] || p.method || '—', rub(p.amount), rub(p.fee), PAY[p.status] + (p.test ? ' · тест' : '')] })), r => { show('orders'); openOrder(r.order).catch(e => say(e.message)); }));
  });

  // ---- Notifications ----
  let prefsLoaded = false;
  async function loadNotices(badgeOnly) {
    const d = await api('/api/finance?' + qs({ view: 'notifications', category: badgeOnly ? '' : el('notice-cat').value }));
    el('fin-unread').hidden = !d.unread; el('fin-unread').textContent = d.unread; document.querySelector('[data-tab=notices]').textContent = 'Уведомления' + (d.unread ? ` (${d.unread})` : '');
    if (el('notice-cat').options.length === 1) for (const [k, v] of Object.entries(d.categories)) el('notice-cat').append(new Option(v, k));
    if (badgeOnly) return;
    el('notice-list').replaceChildren(...(d.notifications.length ? d.notifications.map(n => { const p = node('div', undefined, { className: 'sev-' + n.severity + (n.read_at ? '' : ' unread') }); p.append(node('p', `${dt(n.created_at)} · ${d.categories[n.category] || n.category} · ${n.title}`), node('p', n.body, { className: 'note' })); p.lastChild.style.whiteSpace = 'pre-wrap'; return p; }) : [node('p', 'Уведомлений нет.', { className: 'note' })]));
    if (!prefsLoaded && user.role === 'owner') {
      prefsLoaded = true; const f = el('notice-form'), pr = d.preferences;
      el('tg-state').textContent = d.telegram ? 'Бот Telegram подключён на сервере.' : 'Telegram не подключён: задайте TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID на сервере.';
      f.telegram.checked = pr.telegram; f.minSeverity.value = pr.minSeverity; f.daily.checked = pr.reports.daily; f.weekly.checked = pr.reports.weekly; f.monthly.checked = pr.reports.monthly;
      el('notice-cats').replaceChildren(node('legend', 'Категории'), ...Object.entries(d.categories).map(([k, v]) => { const l = node('label'); l.append(Object.assign(node('input'), { type: 'checkbox', name: 'cat-' + k, checked: pr.categories[k] !== false, style: 'width:auto' }), document.createTextNode(' ' + v)); return l; }));
    }
  }
  el('notice-load').onclick = guard(() => loadNotices(false)); el('notice-cat').onchange = guard(() => loadNotices(false));
  el('notice-read').onclick = guard(async () => { await api('/api/finance', { action: 'read-notifications' }); await loadNotices(false); });
  el('notice-form').onsubmit = guard(async e => {
    e.preventDefault(); const f = e.target;
    await api('/api/finance', { action: 'save-notification-settings', preferences: { telegram: f.telegram.checked, minSeverity: f.minSeverity.value, categories: Object.fromEntries([...f.querySelectorAll('[name^=cat-]')].map(i => [i.name.slice(4), i.checked])), reports: { daily: f.daily.checked, weekly: f.weekly.checked, monthly: f.monthly.checked } } });
    say('Настройки уведомлений сохранены.');
  });

  // ---- Tabs & start ----
  function show(tab) { document.querySelectorAll('#finance [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab))); document.querySelectorAll('#finance [data-pane]').forEach(p => { p.hidden = p.dataset.pane !== tab; }); }
  document.querySelectorAll('#finance [data-tab]').forEach(b => { b.onclick = guard(async () => { show(b.dataset.tab); if (b.dataset.tab === 'orders') await loadOrders(); if (b.dataset.tab === 'payments') el('pay-load').click(); if (b.dataset.tab === 'notices') await loadNotices(false); }); });
  window.addEventListener('mirazh:open', e => {
    ({ api, user } = e.detail); token = e.detail.token || ''; if (!e.detail.database) return;
    el('finance').hidden = false;
    document.querySelectorAll('#finance [data-owner]').forEach(n => { n.hidden = user.role !== 'owner'; });
    document.querySelectorAll('#finance [data-staff]').forEach(n => { n.hidden = user.role === 'viewer'; });
    el('fin-ai').hidden = user.role === 'editor';
    for (const [k, v] of Object.entries(ORDER)) el('orders-status').append(new Option(v, k));
    const to = new Date(), from = new Date(Date.now() - 29 * 86400000); el('fin-to').value = to.toISOString().slice(0, 10); el('fin-from').value = from.toISOString().slice(0, 10);
    itemRow(); guard(loadSummary)(); setInterval(() => loadNotices(true).catch(() => {}), 60000);
  }, { once: true });
})();
