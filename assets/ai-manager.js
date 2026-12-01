'use strict';
// Owner cabinet: how independently the ИИ-менеджер works (lib/ai-log.cjs) and its knowledge base (lib/knowledge.cjs).
(() => {
  const el = id => document.getElementById(id);
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
  let api, role, sections = {}, entries = [];
  const tile = (value, label, warn) => { const b = node('div'); const s = node('strong', value); if (warn) s.style.color = '#8d1c30'; b.append(s, document.createTextNode(label)); return b; };
  const pct = v => v === null || v === undefined ? '—' : v + '%';
  function block(title, rows) {
    const d = node('details'); d.open = true; d.append(node('summary', title));
    if (!rows.length) d.append(node('p', 'Пока нет данных.', 'note')); else { const ul = node('ul'); rows.forEach(r => ul.append(r)); d.append(ul); }
    return d;
  }
  async function stats() {
    const s = await api('/api/catalog', { action: 'ai-stats', from: el('aim-from').value || undefined, to: el('aim-to').value || undefined });
    el('aim-stats').replaceChildren(
      tile(pct(s.standardRate), `стандартных консультаций без владельца (цель ${s.target}%)`, s.standardRate !== null && s.standardRate < s.target),
      tile(pct(s.autonomyRate), 'всех обращений обработано самостоятельно'),
      tile(String(s.handoffs), 'передано владельцу'),
      tile(String(s.total), 'ответов менеджера'),
      tile(pct(s.conversionRate), `консультаций → заказ (${s.converted} из ${s.conversations})`),
      tile(String(s.kbUsed), 'ответов из базы знаний'));
    const reasons = Object.entries(s.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => node('li', `${s.reasonLabels[k] || k}: ${n}`));
    const rejected = Object.values(s.rejected).reduce((a, b) => a + b, 0);
    const topics = Object.entries(s.topics).sort((a, b) => b[1] - a[1]).map(([k, n]) => node('li', `${s.topicLabels[k] || k}: ${n}`));
    const rep = s.repeated.map(x => node('li', `«${x.example}» — ×${x.count}${x.handoffs ? `, передано ${x.handoffs}` : ''}`));
    const gaps = s.gaps.map(x => { const li = node('li', `«${x.example}» — ×${x.count} `); const b = node('button', 'Добавить ответ'); b.type = 'button'; b.onclick = () => fill({ question: x.example }); li.append(b); return li; });
    el('aim-details').replaceChildren(
      block('Причины передачи владельцу', reasons),
      block('Пробелы в базе знаний (менеджеру не хватило подтверждённых данных)', gaps),
      block('Повторяющиеся вопросы покупателей', rep),
      block('Темы обращений', topics),
      node('p', rejected ? `Система отклонила ${rejected} попыток передать владельцу обычный вопрос — менеджер ответил сам.` : '', 'note'));
  }
  function fill(e = {}) {
    el('aim-id').value = e.id || ''; el('aim-section').value = e.section || 'other'; el('aim-question').value = e.question || ''; el('aim-answer').value = e.answer || '';
    el('aim-keywords').value = e.keywords || ''; el('aim-product').value = e.product_id || ''; el('aim-active').checked = e.active !== false;
    el('aim-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); el('aim-answer').focus();
  }
  function card(e) {
    const box = node('article', undefined, 'lead');
    box.append(node('h3', `${sections[e.section] || e.section} · ${e.question}`));
    box.append(node('div', `${e.active ? 'Используется' : 'Отключено'} · ${e.source === 'owner-reply' ? 'из ответа покупателю' + (e.lead_number ? ' ' + e.lead_number : '') : 'добавлено вручную'} · использовано ${e.uses || 0} раз · ${new Date(e.updated_at).toLocaleString('ru-RU')}${e.product_id ? ' · товар ' + e.product_id : ''}`, 'meta'));
    box.append(node('p', e.answer));
    const row = node('div', undefined, 'row');
    const edit = node('button', 'Изменить'); edit.type = 'button'; edit.onclick = () => fill(e); row.append(edit);
    const tog = node('button', e.active ? 'Отключить' : 'Включить'); tog.type = 'button'; tog.className = 'secondary';
    tog.onclick = async () => { try { await api('/api/catalog', { action: 'ai-kb-save', id: e.id, section: e.section, question: e.question, answer: e.answer, keywords: e.keywords, productId: e.product_id, active: !e.active }); await kb(); } catch (err) { el('status').textContent = err.message; } };
    row.append(tog);
    if (role === 'owner') { const del = node('button', 'Удалить'); del.type = 'button'; del.className = 'secondary'; del.onclick = async () => { if (!confirm('Удалить запись из базы знаний?')) return; try { await api('/api/catalog', { action: 'ai-kb-delete', id: e.id }); await kb(); } catch (err) { el('status').textContent = err.message; } }; row.append(del); }
    box.append(row); return box;
  }
  function render() {
    const f = el('aim-filter').value, q = el('aim-q').value.trim().toLowerCase();
    const list = entries.filter(e => (!f || e.section === f) && (!q || (e.question + ' ' + e.answer).toLowerCase().includes(q)));
    el('aim-list').replaceChildren(...(list.length ? list.map(card) : [node('p', 'Записей пока нет. Они появятся, когда вы ответите на вопрос, переданный менеджером, или добавите их здесь.', 'note')]));
  }
  async function kb() {
    const d = await api('/api/catalog', { action: 'ai-kb' });
    if (!Object.keys(sections).length) {
      sections = d.sections;
      for (const sel of [el('aim-section'), el('aim-filter')]) for (const [k, v] of Object.entries(sections)) { const o = node('option', v); o.value = k; sel.append(o); }
      el('aim-section').value = 'other';
    }
    entries = d.entries; render();
  }
  el('aim-form').onsubmit = async ev => {
    ev.preventDefault();
    try {
      await api('/api/catalog', { action: 'ai-kb-save', id: el('aim-id').value || undefined, section: el('aim-section').value, question: el('aim-question').value, answer: el('aim-answer').value, keywords: el('aim-keywords').value, productId: el('aim-product').value || undefined, active: el('aim-active').checked });
      el('status').textContent = 'Запись базы знаний сохранена.'; fill({}); await kb(); stats().catch(() => {});
    } catch (err) { el('status').textContent = err.message; }
  };
  el('aim-reset').onclick = () => fill({});
  el('aim-filter').onchange = render; el('aim-q').oninput = render;
  el('aim-load').onclick = () => stats().catch(err => { el('status').textContent = err.message; });
  window.addEventListener('mirazh:open', e => {
    api = e.detail.api; role = e.detail.user.role;
    if (!e.detail.database || !['owner', 'editor'].includes(role)) return;
    el('ai-manager').hidden = false;
    stats().catch(err => { el('status').textContent = err.message; }); kb().catch(err => { el('status').textContent = err.message; });
  }, { once: true });
})();
