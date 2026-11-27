'use strict';
// Owner cabinet: retail price per m² for each collection, hide/sale flags. Changes apply to the storefront at once.
(() => {
  const el = id => document.getElementById(id);
  const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
  let api;
  async function load() {
    const d = await api('/api/catalog');
    const rows = Object.entries(d.pricing.collections).sort((a, b) => (a[1].country || '').localeCompare(b[1].country || '') || a[0].localeCompare(b[0]));
    const q = el('prices-q').value.trim().toUpperCase();
    const body = el('prices-body'); body.replaceChildren();
    for (const [name, r] of rows) {
      if (q && !name.includes(q)) continue;
      const tr = document.createElement('tr');
      const cells = [name, r.country || '—'].map(t => { const td = document.createElement('td'); td.textContent = t; return td; });
      const priceTd = document.createElement('td'), price = Object.assign(document.createElement('input'), { type: 'number', min: 100, step: 50, value: r.pricePerM2 });
      price.style.maxWidth = '130px'; priceTd.append(price);
      const ex = document.createElement('td'); ex.className = 'note'; ex.textContent = '2×3 м = ' + rub(Math.round(6 * r.pricePerM2));
      price.oninput = () => { ex.textContent = '2×3 м = ' + rub(Math.round(6 * Number(price.value || 0))); };
      const flags = document.createElement('td');
      const sale = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!r.sale }), hide = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!r.hidden });
      sale.style.width = hide.style.width = 'auto';
      const design = document.createElement('select'); design.style.maxWidth = '150px';
      design.append(new Option('Дизайн: из описания', ''), ...['Классический', 'Современный', 'Абстракция', 'Восточный', 'Однотонный', 'Геометрия', 'Цветочный', 'Детский'].map(d => new Option(d, d)));
      design.value = r.design || '';
      flags.append(sale, ' распродажа ', hide, ' скрыть ', design);
      const act = document.createElement('td'), save = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Сохранить' });
      save.onclick = async () => {
        if (Number(price.value) !== r.pricePerM2 && !confirm(`Изменить цену ${name}: ${rub(r.pricePerM2)} → ${rub(price.value)} за м²? Цены на сайте пересчитаются сразу.`)) return;
        save.disabled = true;
        try { await api('/api/catalog', { collection: name, country: r.country, pricePerM2: Number(price.value), sale: sale.checked, hidden: hide.checked, design: design.value || undefined }); el('status').textContent = `Цена ${name} сохранена. Сайт обновлён.`; await load(); }
        catch (e) { el('status').textContent = e.message; } finally { save.disabled = false; }
      };
      act.append(save);
      tr.append(...cells, priceTd, ex, flags, act); body.append(tr);
    }
  }
  el('prices-q').oninput = () => load().catch(e => { el('status').textContent = e.message; });
  el('price-add').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try { await api('/api/catalog', { collection: f.get('collection'), country: f.get('country'), pricePerM2: Number(f.get('price')) }); e.target.reset(); el('status').textContent = 'Коллекция добавлена в прайс. Товары этой коллекции появятся на сайте, если они есть у поставщика.'; await load(); }
    catch (err) { el('status').textContent = err.message; }
  };
  window.addEventListener('mirazh:open', e => {
    api = e.detail.api;
    if (!e.detail.database || e.detail.user.role !== 'owner') return;
    el('prices').hidden = false; load().catch(err => { el('status').textContent = err.message; });
  }, { once: true });
})();
