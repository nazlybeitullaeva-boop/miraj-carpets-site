'use strict';
// Owner cabinet: stock status per carpet and size, the owner's own carpets, the owner's photos.
(() => {
  const el = id => document.getElementById(id);
  const node = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const OPTIONS = [['', 'Как у поставщика'], ['in', 'В наличии'], ['order', 'Под заказ'], ['out', 'Нет в наличии']];
  let api, catalog = [], data = { stock: {}, manual: [], photos: {}, videos: {}, pricing: { collections: {} } }, current = null;
  const say = t => { el('status').textContent = t; };
  const all = () => [...data.manual.map(p => ({ ...p, own: true })), ...catalog];

  async function reload() {
    const d = await api('/api/catalog');
    data = { stock: d.stock || {}, manual: d.manual || [], photos: d.photos || {}, videos: d.videos || {}, pricing: d.pricing || { collections: {} } };
    renderOwn(); if (current) open(current.id);
  }
  function select(value, withHidden) {
    const s = node('select');
    for (const [v, t] of OPTIONS.concat(withHidden ? [['hidden', 'Скрыть с сайта']] : [])) s.add(new Option(t, v));
    s.value = value || ''; return s;
  }
  function search() {
    const q = el('stock-q').value.trim().toLowerCase(), box = el('stock-results');
    box.replaceChildren();
    if (q.length < 2) return;
    const found = all().filter(p => `${p.name} ${p.sku} ${p.collection}`.toLowerCase().includes(q)).slice(0, 20);
    if (!found.length) { box.append(node('p', { className: 'note', textContent: 'Ничего не найдено.' })); return; }
    for (const p of found) {
      const st = data.stock[p.id] && data.stock[p.id].status;
      const b = node('button', { type: 'button', textContent: `${p.name} · ${p.sku}${p.own ? ' · свой товар' : ''}${st ? ' · ' + (OPTIONS.find(o => o[0] === st)?.[1] || 'скрыт') : ''}` });
      b.style.cssText = 'display:block;width:100%;text-align:left;margin:4px 0';
      b.onclick = () => open(p.id); box.append(b);
    }
  }
  function open(id) {
    const p = all().find(x => x.id === id); if (!p) return;
    current = p; const o = data.stock[id] || {}, box = el('stock-editor');
    const productSel = select(o.status, true);
    const rows = p.sizes.map(s => {
      const sel = select((o.sizes || {})[s.label]);
      return { label: s.label, sel, tr: node('tr', {}, node('td', { textContent: s.label.replace(' · ', ', ') }), node('td', { className: 'note', textContent: String(s.stockStatus || '').replace(' у поставщика', '') }), node('td', {}, sel)) };
    });
    const save = node('button', { type: 'button', textContent: 'Сохранить наличие' });
    save.onclick = async () => {
      save.disabled = true;
      try {
        const sizes = Object.fromEntries(rows.filter(r => r.sel.value).map(r => [r.label, r.sel.value]));
        await api('/api/catalog', { action: 'stock-set', id, status: productSel.value || undefined, sizes });
        say(`Наличие «${p.name}» сохранено. На сайте обновится сразу.`); await reload();
      } catch (e) { say(e.message); } finally { save.disabled = false; }
    };
    const photos = (data.photos[id] || []).map(ph => {
      const del = node('button', { type: 'button', textContent: 'Удалить' });
      del.onclick = async () => { if (!confirm('Удалить это фото с сайта?')) return; try { await api('/api/catalog', { action: 'photo-delete', id: ph.id }); say('Фото удалено.'); await reload(); } catch (e) { say(e.message); } };
      const img = node('img', { src: '/api/catalog?photo=' + encodeURIComponent(ph.id), alt: ph.label, loading: 'lazy' });
      img.style.cssText = 'width:120px;height:90px;object-fit:cover;border-radius:8px;display:block';
      return node('div', { className: 'photo-tile' }, img, node('div', { className: 'note', textContent: ph.label }), del);
    });
    const file = node('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true });
    const label = node('input', { placeholder: 'Подпись, например «В интерьере»', maxLength: 80 });
    const upload = node('button', { type: 'button', textContent: 'Загрузить фото' });
    upload.onclick = async () => {
      if (!file.files.length) { say('Выберите фото.'); return; }
      upload.disabled = true;
      try {
        for (const f of file.files) { say('Загружаю ' + f.name + '…'); await api('/api/catalog', { action: 'photo-add', productId: id, label: label.value, data: await shrink(f) }); }
        say('Фото добавлены. Они показываются в карточке первыми.'); await reload();
      } catch (e) { say(e.message); } finally { upload.disabled = false; }
    };
    // Videos: the ИИ-менеджер sends them when a buyer asks for a video of this carpet.
    const videos = (data.videos[id] || []).map(url => {
      const del = node('button', { type: 'button', textContent: 'Удалить' });
      del.onclick = async () => { try { await api('/api/catalog', { action: 'video-set', id, url, remove: true }); say('Видео удалено.'); await reload(); open(id); } catch (e) { say(e.message); } };
      return node('div', { className: 'actions' }, node('a', { href: url, target: '_blank', rel: 'noopener', textContent: url }), del);
    });
    const videoUrl = node('input', { placeholder: 'https://… (ссылка на .mp4, YouTube или RuTube)', maxLength: 500 });
    const videoAdd = node('button', { type: 'button', textContent: 'Добавить видео' });
    videoAdd.onclick = async () => { try { await api('/api/catalog', { action: 'video-set', id, url: videoUrl.value.trim() }); say('Видео добавлено — ИИ-менеджер пришлёт его покупателю по запросу.'); await reload(); open(id); } catch (e) { say(e.message); } };
    const head = node('div', { className: 'actions' }, node('strong', { textContent: p.name }), node('span', { className: 'note', textContent: ' весь товар: ' }), productSel);
    const extra = [];
    if (p.own) {
      const del = node('button', { type: 'button', textContent: 'Удалить свой товар' });
      del.onclick = async () => { if (!confirm('Удалить товар «' + p.name + '» с сайта вместе с его фото?')) return; try { await api('/api/catalog', { action: 'own-delete', id }); current = null; el('stock-editor').replaceChildren(); say('Товар удалён.'); await reload(); } catch (e) { say(e.message); } };
      extra.push(del);
    }
    // AI interiors (like altyn-kovri.ru): the real photo of this carpet placed into rooms.
    const ROOMS = { living: 'гостиная', bedroom: 'спальня', dining: 'столовая', hallway: 'прихожая', kids: 'детская' };
    const roomSel = node('select', {}, ...Object.entries(ROOMS).map(([v, t]) => node('option', { value: v, textContent: t })));
    const gen = node('button', { type: 'button', textContent: 'Сделать фото в интерьере (ИИ)' });
    gen.onclick = async () => {
      gen.disabled = true; say('Нейросеть ставит ковёр в интерьер, это 10–30 секунд…');
      try { const r = await api('/api/catalog', { action: 'interior-generate', productId: id, room: roomSel.value, again: true }); say(`Готово: «${r.label}». Проверьте, что рисунок совпадает с ковром; если нет — удалите фото.`); await reload(); open(id); }
      catch (e) { say(e.message); } finally { gen.disabled = false; }
    };
    box.replaceChildren(head,
      node('div', { className: 'table' }, node('table', {}, node('thead', {}, node('tr', {}, ...['Размер', 'У поставщика', 'На сайте'].map(t => node('th', { textContent: t })))), node('tbody', {}, ...rows.map(r => r.tr)))),
      node('div', { className: 'actions' }, save, ...extra),
      node('h3', { textContent: 'Свои фото товара' }),
      node('p', { className: 'note', textContent: 'Например, фото в интерьере из другой нейросети. Рисунок и цвет ковра на фото должны совпадать с настоящими. До 12 фото, каждое до 2,5 МБ (большие уменьшаются автоматически).' }),
      node('div', { className: 'photo-grid' }, ...photos),
      node('div', { className: 'actions' }, file, label, upload),
      node('h3', { textContent: 'Видео товара' }),
      node('p', { className: 'note', textContent: 'ИИ-менеджер отправляет видео, когда покупатель просит. Если видео нет, вопрос придёт вам. Подпишите свои фото «Фактура» или «Ворс» — их он пришлёт как фото фактуры.' }),
      ...videos, node('div', { className: 'actions' }, videoUrl, videoAdd),
      node('h3', { textContent: 'Фото в интерьере (ИИ)' }),
      node('p', { className: 'note', textContent: 'Как у Алтына: нейросеть берёт настоящее фото этого ковра и ставит его в комнату. На сайте такое фото идёт вторым и подписано «визуализация». Удалите фото, если рисунок ковра искажён.' }),
      node('div', { className: 'actions' }, roomSel, gen));
  }
  // Resize in the browser so uploads stay small: longest side up to 1800 px, JPEG.
  function shrink(f) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(f);
      img.onload = () => {
        const k = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        let q = 0.86, out = c.toDataURL('image/jpeg', q);
        while (out.length > 3400000 && q > 0.4) { q -= 0.12; out = c.toDataURL('image/jpeg', q); }
        resolve(out);
      };
      img.onerror = () => reject(Error('Не удалось прочитать фото ' + f.name));
      img.src = url;
    });
  }
  function renderOwn() {
    const sel = el('own-collection'), keep = sel.value;
    sel.replaceChildren(...Object.entries(data.pricing.collections).filter(([, r]) => !r.hidden).sort((a, b) => a[0].localeCompare(b[0])).map(([n, r]) => new Option(`${n} · ${r.country || ''} · ${r.pricePerM2} ₽/м²`, n)));
    if (keep) sel.value = keep;
    el('own-list').replaceChildren(...data.manual.map(p => { const b = node('button', { type: 'button', textContent: `${p.name} · ${p.collection}` }); b.onclick = () => open(p.id); return b; }));
  }
  el('stock-q').oninput = search;
  el('own-form').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target), col = data.pricing.collections[f.get('collection')] || {};
    try {
      const r = await api('/api/catalog', { action: 'own-save', collection: f.get('collection'), country: col.country, name: f.get('name'), sku: f.get('sku'), sizes: f.get('sizes'), shape: f.get('shape'), status: f.get('status'), material: f.get('material') });
      e.target.reset(); say('Товар добавлен на сайт. Цена считается по прайсу коллекции. Добавьте ему фото ниже.'); await reload(); open(r.result.id);
    } catch (err) { say(err.message); }
  };
  // Batch: one interior for every carpet that has a supplier photo and no interior yet; runs while the page is open.
  let batchStop = false;
  async function batch(btn, stopBtn) {
    const list = catalog.filter(p => !p.own && (p.photos || []).some(x => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(x.src || '')) && !(data.photos[p.id] || []).some(ph => /интерьер/i.test(ph.label || '')));
    if (!list.length) { say('У всех ковров с фото уже есть интерьер.'); return; }
    if (!confirm(`Сделать по одному фото в интерьере для ${list.length} ковров? Это займёт время и тратит лимит Gemini (примерно ${list.length} изображений). Страницу не закрывайте; можно остановить в любой момент.`)) return;
    batchStop = false; btn.disabled = true; stopBtn.hidden = false; let ok = 0, bad = 0;
    for (const [i, p] of list.entries()) {
      if (batchStop) break;
      say(`Интерьеры: ${i + 1} из ${list.length} — ${p.name}… (готово ${ok}, ошибок ${bad})`);
      try { await api('/api/catalog', { action: 'interior-generate', productId: p.id }); ok++; }
      catch (e) { bad++; if (/GEMINI_API_KEY|ключ|лимит|429/.test(e.message)) { say(e.message); break; } }
    }
    say(`Интерьеры: готово ${ok}, ошибок ${bad}.${batchStop ? ' Остановлено.' : ''}`); btn.disabled = false; stopBtn.hidden = true; await reload();
  }
  el('interiors-all').onclick = () => batch(el('interiors-all'), el('interiors-stop'));
  el('interiors-stop').onclick = () => { batchStop = true; };
  window.addEventListener('mirazh:open', async e => {
    api = e.detail.api;
    if (!e.detail.database || !['owner', 'editor'].includes(e.detail.user.role)) return;
    el('stock').hidden = false;
    try { const r = await fetch('/data/catalog.json'); catalog = await r.json(); await reload(); search(); } catch (err) { say(err.message); }
  }, { once: true });
})();
