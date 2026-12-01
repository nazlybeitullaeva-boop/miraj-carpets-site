'use strict';
// Owner cabinet: the ИИ-менеджер's sales rules — discounts, bargaining, number of options, delivery terms and free-form
// instructions. Saved in the database (mirazh_settings 'sales-rules'); the manager uses them from the next message.
(() => {
  const el = id => document.getElementById(id);
  let api, canEdit = false;
  function fill(r) {
    const f = el('sr-form');
    f.pickCount.value = String(r.pickCount);
    f.discountEnabled.checked = !!r.discount.enabled;
    f.percent.value = r.discount.percent;
    f.conditions.value = r.discount.conditions || '';
    f.bargain.value = r.bargain;
    f.delivery.value = r.delivery || '';
    f.notes.value = r.notes || '';
    for (const x of f.elements) if (x.name) x.disabled = !canEdit;
    el('sr-save').hidden = !canEdit;
  }
  async function load() { const d = await api('/api/catalog', { action: 'sales-rules' }); fill(d.rules); }
  window.addEventListener('mirazh:open', e => {
    api = e.detail.api;
    if (!e.detail.database || e.detail.user.role === 'viewer') return;
    canEdit = e.detail.user.role === 'owner';
    el('sales-rules').hidden = false;
    load().catch(err => { el('sr-status').textContent = err.message; });
    el('sr-form').onsubmit = async ev => {
      ev.preventDefault(); const f = ev.target, out = el('sr-status');
      const rules = { pickCount: Number(f.pickCount.value), discount: { enabled: f.discountEnabled.checked, percent: Number(f.percent.value), conditions: f.conditions.value }, bargain: f.bargain.value, delivery: f.delivery.value, notes: f.notes.value };
      out.textContent = 'Сохраняю…';
      try { const d = await api('/api/catalog', { action: 'sales-rules', rules }); fill(d.rules); out.textContent = 'Сохранено. ИИ-менеджер применяет правила со следующего сообщения покупателя.'; }
      catch (err) { out.textContent = err.message; }
    };
  }, { once: true });
})();
