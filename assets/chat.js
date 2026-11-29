// Site chat «Консультант Мираж» in the manner of Telegram: text with replies and copy, photos (gallery, camera,
// paste, drag & drop), voice messages (hold the mic to record, slide left to cancel, up to lock; a tap records
// hands-free), transcripts, typing indicator, read ticks, date separators, a photo viewer and history that survives reloads.
// Started by index.html: initMirazhChat({ visitor, escapeHtml, telegramShare, catalogAnswer, showToast }).
(function () {
  'use strict';
  const ICON = {
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.4 20.4 21.85 12.4a.5.5 0 0 0 0-.9L3.4 3.6a.5.5 0 0 0-.69.58L4.9 11 13 12l-8.1 1-2.19 6.82a.5.5 0 0 0 .69.58z"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    reply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 17 4 12l5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
    tick1: '<svg class="mc-tick" viewBox="0 0 16 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m1.5 6 3 3 6.5-7.5"/></svg>',
    tick2: '<svg class="mc-tick" viewBox="0 0 16 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m1 6 3 3 6.5-7.5M7.5 8.6l.9.9L15 2"/></svg>',
    clock: '<svg class="mc-tick" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.2 1.4"/></svg>'
  };
  const GREETING = 'Здравствуйте! Я консультант «Мираж». Подскажу по коврам, размерам, ценам, наличию и доставке. Можно написать, отправить голосовое 🎤 или фото 📷 — например, ковёр, который ищете, или вашу комнату.';
  const CHIPS = ['Подобрать ковёр', 'Сколько стоит доставка?', 'Как оплатить?', '📷 Отправить фото'];
  const STORE = 'mirazh-chat-v2', MAX_KEEP = 80, KEEP_MS = 14 * 86400000, MAX_PHOTOS = 4, MAX_REC = 120;
  const pad = n => String(n).padStart(2, '0');
  const fmtDur = s => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + pad(s % 60); };
  const hhmm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const dayLabel = t => {
    const d = new Date(t), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return 'Сегодня';
    if (d.toDateString() === y.toDateString()) return 'Вчера';
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
  };

  // ---------- media storage (IndexedDB): photos and voice messages survive a reload ----------
  const idb = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      try { const r = indexedDB.open('mirazh-chat', 1); r.onupgradeneeded = () => r.result.createObjectStore('media'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); }
    }));
    const tx = (mode, fn) => open().then(db => new Promise((res, rej) => { const t = db.transaction('media', mode), st = t.objectStore('media'), r = fn(st); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }));
    return {
      put: (k, v) => tx('readwrite', s => s.put(v, k)).catch(() => {}),
      get: k => tx('readonly', s => s.get(k)).catch(() => null),
      keys: () => tx('readonly', s => s.getAllKeys()).catch(() => []),
      del: k => tx('readwrite', s => s.delete(k)).catch(() => {})
    };
  })();
  const urls = new Map(); // media key → object URL
  async function mediaUrl(key) {
    if (urls.has(key)) return urls.get(key);
    const b = await idb.get(key); if (!(b instanceof Blob)) { urls.set(key, null); return null; }
    const u = URL.createObjectURL(b); urls.set(key, u); return u;
  }
  const blobToDataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
  async function shrinkPhoto(file) {
    const src = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
      const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
      if (!blob) throw new Error('encode');
      return { blob, w, h };
    } finally { URL.revokeObjectURL(src); }
  }

  window.initMirazhChat = function (deps) {
    const { visitor, escapeHtml, telegramShare, catalogAnswer, showToast } = deps;
    const win = document.getElementById('ai-chat-window'), fab = document.getElementById('btn-toggle-ai-chat');
    if (!win) return;
    win.className = 'hidden mc';
    win.innerHTML = `
      <div class="mc-head"><div class="mc-ava" aria-hidden="true">М</div><div class="mc-title"><b>Консультант «Мираж»</b><small id="mc-status">онлайн</small></div>
        <button type="button" class="mc-hbtn" id="ai-chat-close" aria-label="Закрыть чат">${ICON.close}</button></div>
      <div class="mc-body" id="ai-chat-messages" role="log" aria-live="polite"></div>
      <button type="button" class="mc-down" id="mc-down" hidden aria-label="Вниз">${ICON.down}<span></span></button>
      <div class="mc-foot">
        <div class="mc-reply" id="mc-reply" hidden>${ICON.reply}<div><b></b><span></span></div><button type="button" class="mc-ibtn" id="mc-reply-x" aria-label="Отменить ответ">${ICON.close}</button></div>
        <div class="mc-att" id="mc-att" hidden></div>
        <form class="mc-bar" id="ai-chat-form" autocomplete="off">
          <button type="button" class="mc-ibtn" id="mc-clip" aria-label="Прикрепить фото">${ICON.clip}</button>
          <textarea id="ai-chat-input" rows="1" placeholder="Сообщение" enterkeyhint="send" aria-label="Сообщение"></textarea>
          <button type="button" class="mc-main" id="mc-main" aria-label="Записать голосовое">${ICON.mic}</button>
        </form>
        <div class="mc-rec" id="mc-rec" hidden></div>
        <input type="file" id="mc-file" accept="image/*" multiple hidden>
      </div>
      <div class="mc-lock" id="mc-lock" hidden>${ICON.lock}${ICON.up}</div>
      <div class="mc-drop" id="mc-drop" hidden>Отпустите, чтобы отправить фото</div>
      <div class="mc-menu" id="mc-menu" hidden role="menu"></div>`;
    const viewer = document.createElement('div'); viewer.className = 'mc-viewer'; viewer.hidden = true;
    viewer.innerHTML = '<img alt="Фото из чата"><button type="button" class="x" aria-label="Закрыть">×</button><button type="button" class="p" aria-label="Назад">‹</button><button type="button" class="n" aria-label="Вперёд">›</button><div class="c"></div>';
    document.body.append(viewer);
    const $ = id => document.getElementById(id);
    const box = $('ai-chat-messages'), input = $('ai-chat-input'), main = $('mc-main'), status = $('mc-status');
    const attBox = $('mc-att'), recBox = $('mc-rec'), lockBox = $('mc-lock'), downBtn = $('mc-down'), menu = $('mc-menu'), fileIn = $('mc-file');

    // ---------- state ----------
    let msgs = [], pending = [], replyTo = null, typing = false, unseen = 0, busy = false;
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (s && Array.isArray(s.m)) msgs = s.m.filter(m => m && (m.from === 'user' || m.from === 'bot') && m.at > Date.now() - KEEP_MS);
      if (!msgs.length) { // the previous chat version kept HTML text for one day
        const old = JSON.parse(localStorage.getItem('mirazh-chat-v1') || 'null');
        if (old && old.at > Date.now() - 86400000 && Array.isArray(old.m)) msgs = old.m.filter(m => m && typeof m.text === 'string' && m.text !== '…').slice(-30).map(m => ({ id: uid(), from: m.from, html: m.text, at: old.at, status: 'read' }));
      }
    } catch {}
    msgs.forEach(m => { if (m.status === 'sending') m.status = 'error'; });
    const save = () => {
      msgs = msgs.slice(-MAX_KEEP);
      try { localStorage.setItem(STORE, JSON.stringify({ at: Date.now(), m: msgs })); } catch {}
    };
    // Drop media that no message refers to any more.
    setTimeout(async () => {
      const used = new Set(); msgs.forEach(m => { (m.photos || []).forEach(p => used.add(p.key)); if (m.voice) used.add(m.voice.key); });
      for (const k of await idb.keys()) if (!used.has(k)) idb.del(k);
    }, 4000);

    // ---------- rendering ----------
    const linkify = t => escapeHtml(t).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)»"'])/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>').replace(/\n/g, '<br>');
    const ticks = m => m.status === 'sending' ? ICON.clock : m.status === 'error' ? '<span class="err" title="Не отправлено — нажмите, чтобы повторить">!</span>' : m.status === 'read' ? ICON.tick2 : ICON.tick1;
    const meta = (m, over) => `<span class="mc-meta${over ? ' over' : ''}">${hhmm(m.at)}${m.from === 'user' ? ticks(m) : ''}</span>`;
    const waveBars = (wave, prog) => { const w = (wave && wave.length ? wave : Array(36).fill(0.25)); return w.map((v, i) => `<i class="${i / w.length < prog ? 'on' : ''}" style="height:${Math.round(4 + Math.min(1, v) * 22)}px"></i>`).join(''); };
    function bubble(m) {
      const photos = m.photos && m.photos.length, quote = m.reply ? `<div class="mc-quote"><b>${m.reply.from === 'user' ? 'Вы' : 'Консультант'}</b>${escapeHtml(m.reply.text)}</div>` : '';
      const body = m.html != null ? m.html : m.text ? linkify(m.text) : '';
      const act = m.action ? `<a class="mc-act" href="${escapeHtml(m.action.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.action.label)}</a>` : '';
      let inner = '';
      if (photos) {
        inner += `<div class="mc-grid n${Math.min(4, m.photos.length)}">${m.photos.map((p, i) => { const u = urls.get(p.key); return u ? `<img src="${u}" data-view="${m.id}:${i}" alt="Фото" loading="lazy">` : u === null ? '<div class="gone">фото недоступно</div>' : `<img data-key="${p.key}" data-view="${m.id}:${i}" alt="Фото">`; }).join('')}</div>`;
        inner += body || quote ? `<div class="mc-txt">${quote}${body}${meta(m)}</div>` : meta(m, true);
      } else if (m.voice) {
        const u = urls.get(m.voice.key);
        inner = `${quote}<div class="mc-voice"><button type="button" class="mc-play" data-play="${m.id}" ${u === null ? 'disabled title="Запись недоступна"' : ''} aria-label="Воспроизвести">${player.id === m.id && !player.a.paused ? ICON.pause : ICON.play}</button>
          <div style="flex:1;min-width:0"><div class="mc-wave" data-seek="${m.id}">${waveBars(m.voice.wave, player.id === m.id ? player.prog : 0)}</div>
          <div class="mc-vinfo"><span data-time="${m.id}">${fmtDur(player.id === m.id && player.a.currentTime ? player.a.currentTime : m.voice.dur)}</span>${player.id === m.id ? `<button type="button" class="mc-speed" data-speed>${player.rate}×</button>` : ''}${m.transcript ? `<button type="button" class="mc-trbtn" data-tr="${m.id}" title="${m.hideTr ? 'Показать текст' : 'Скрыть текст'}">${m.hideTr ? 'текст ▾' : 'текст ▴'}</button>` : ''}</div></div></div>`;
        if (m.status === 'sending' && m.transcript == null) inner += '<div class="mc-tr wait">Распознаю голосовое…</div>';
        else if (m.transcript && !m.hideTr) inner += `<div class="mc-tr">${linkify(m.transcript)}</div>`;
        if (m.text) inner += `<div class="mc-tr">${linkify(m.text)}</div>`;
        inner += meta(m);
      } else inner = quote + body + act + meta(m);
      if (photos && act) inner += `<div class="mc-txt">${act}</div>`;
      return `<div class="mc-b${photos ? ' media' : ''}" data-id="${m.id}">${inner}</div>`;
    }
    function render(stick) {
      const near = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
      const all = [{ id: 'hello', from: 'bot', text: GREETING, at: msgs.length ? msgs[0].at : Date.now() }, ...msgs];
      let html = '', day = '', prev = null;
      for (const m of all) {
        const d = dayLabel(m.at); if (d !== day) { html += `<div class="mc-day">${d}</div>`; day = d; prev = null; }
        html += `<div class="mc-row ${m.from === 'user' ? 'me' : 'bot'}${prev && prev !== m.from ? ' gap' : ''}">${bubble(m)}</div>`; prev = m.from;
      }
      if (typing) html += '<div class="mc-row bot gap"><div class="mc-b"><span class="mc-typing"><i></i><i></i><i></i></span></div></div>';
      if (!msgs.length) html += `<div class="mc-chips">${CHIPS.map(c => `<button type="button" data-chip="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}</div>`;
      box.innerHTML = html;
      status.textContent = typing ? 'печатает…' : 'онлайн'; status.classList.toggle('typing', typing);
      // Media that is not loaded yet: fetch from IndexedDB and redraw once.
      const missing = [...box.querySelectorAll('img[data-key]')].map(i => i.dataset.key);
      msgs.forEach(m => { if (m.voice && !urls.has(m.voice.key)) missing.push(m.voice.key); });
      if (missing.length) Promise.all(missing.map(mediaUrl)).then(() => render());
      if (stick || near) { box.scrollTop = box.scrollHeight; unseen = 0; }
      updateDown();
    }
    function updateDown() {
      const far = box.scrollHeight - box.scrollTop - box.clientHeight > 160;
      downBtn.hidden = !far; downBtn.querySelector('span').textContent = unseen ? String(unseen) : '';
      if (!far) unseen = 0;
    }
    box.addEventListener('scroll', updateDown, { passive: true });
    downBtn.onclick = () => { box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }); unseen = 0; };

    function push(m, stick) { m.id = m.id || uid(); m.at = m.at || Date.now(); msgs.push(m); save(); if (m.from === 'bot' && box.scrollHeight - box.scrollTop - box.clientHeight > 160) unseen++; render(stick); return m; }

    // ---------- voice playback ----------
    const player = { a: new Audio(), id: null, prog: 0, rate: 1 };
    player.a.preload = 'auto';
    const paintPlayer = () => {
      const m = msgs.find(x => x.id === player.id); if (!m) return;
      const b = box.querySelector(`[data-play="${m.id}"]`); if (b) b.innerHTML = player.a.paused ? ICON.play : ICON.pause;
      const w = box.querySelector(`[data-seek="${m.id}"]`); if (w) [...w.children].forEach((bar, i, arr) => bar.classList.toggle('on', i / arr.length < player.prog));
      const t = box.querySelector(`[data-time="${m.id}"]`); if (t) t.textContent = fmtDur(player.a.paused && !player.prog ? m.voice.dur : player.a.currentTime);
    };
    player.a.addEventListener('timeupdate', () => { const m = msgs.find(x => x.id === player.id); const d = (isFinite(player.a.duration) && player.a.duration) || (m && m.voice.dur) || 1; player.prog = Math.min(1, player.a.currentTime / d); paintPlayer(); });
    player.a.addEventListener('ended', () => {
      player.prog = 0; paintPlayer();
      const i = msgs.findIndex(x => x.id === player.id), next = msgs.slice(i + 1).find(x => x.voice); // like Telegram: the next voice message plays on
      if (next && urls.get(next.voice.key)) play(next.id);
    });
    async function play(id) {
      const m = msgs.find(x => x.id === id); if (!m || !m.voice) return;
      const u = await mediaUrl(m.voice.key); if (!u) return showToast('Запись недоступна');
      if (player.id === id) { if (player.a.paused) player.a.play().catch(() => {}); else player.a.pause(); paintPlayer(); return; }
      player.a.pause(); player.id = id; player.prog = 0; player.a.src = u; player.a.playbackRate = player.rate;
      render(); player.a.play().then(paintPlayer).catch(() => showToast('Не удалось воспроизвести запись'));
    }
    player.a.addEventListener('pause', paintPlayer); player.a.addEventListener('play', paintPlayer);

    // ---------- photo viewer ----------
    let view = null;
    function openViewer(id, i) {
      const m = msgs.find(x => x.id === id); if (!m) return;
      const list = m.photos.map(p => urls.get(p.key)).filter(Boolean); if (!list.length) return;
      view = { list, i: Math.min(i, list.length - 1) }; showView(); viewer.hidden = false;
    }
    function showView() { viewer.querySelector('img').src = view.list[view.i]; viewer.querySelector('.c').textContent = view.list.length > 1 ? `${view.i + 1} из ${view.list.length}` : ''; viewer.querySelector('.p').hidden = viewer.querySelector('.n').hidden = view.list.length < 2; }
    const step = d => { if (!view) return; view.i = (view.i + d + view.list.length) % view.list.length; showView(); };
    const closeView = () => { viewer.hidden = true; view = null; };
    viewer.querySelector('.x').onclick = closeView; viewer.querySelector('.p').onclick = () => step(-1); viewer.querySelector('.n').onclick = () => step(1);
    viewer.addEventListener('click', e => { if (e.target === viewer) closeView(); });
    let sx = null; viewer.addEventListener('touchstart', e => { sx = e.touches[0].clientX; }, { passive: true });
    viewer.addEventListener('touchend', e => { if (sx == null) return; const dx = e.changedTouches[0].clientX - sx; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); sx = null; });
    document.addEventListener('keydown', e => { if (viewer.hidden) return; if (e.key === 'Escape') { e.stopPropagation(); closeView(); } if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); }, true);

    // ---------- message menu: reply, copy (right click or long press) ----------
    let pressTimer = 0;
    function openMenu(id, x, y) {
      const m = msgs.find(t => t.id === id) || (id === 'hello' ? { id, from: 'bot', text: GREETING } : null); if (!m) return;
      const text = m.text || m.transcript || (m.html != null ? m.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '');
      menu.innerHTML = `<button type="button" data-m="reply">${ICON.reply}Ответить</button>${text ? `<button type="button" data-m="copy">${ICON.copy}Копировать</button>` : ''}${m.status === 'error' ? `<button type="button" data-m="retry">${ICON.send}Отправить ещё раз</button>` : ''}${m.from === 'user' ? `<button type="button" data-m="del">${ICON.trash}Удалить у себя</button>` : ''}`;
      menu.onclick = e => {
        const b = e.target.closest('button'); if (!b) return; menu.hidden = true;
        if (b.dataset.m === 'reply') setReply(m);
        if (b.dataset.m === 'copy') navigator.clipboard?.writeText(text).then(() => showToast('Скопировано')).catch(() => {});
        if (b.dataset.m === 'retry') retry(m);
        if (b.dataset.m === 'del') { msgs = msgs.filter(t => t.id !== m.id); save(); render(); }
      };
      menu.hidden = false;
      const r = win.getBoundingClientRect(), mw = menu.offsetWidth, mh = menu.offsetHeight;
      menu.style.left = Math.max(8, Math.min(x - r.left, r.width - mw - 8)) + 'px';
      menu.style.top = Math.max(8, Math.min(y - r.top, r.height - mh - 8)) + 'px';
    }
    document.addEventListener('pointerdown', e => { if (!menu.hidden && !menu.contains(e.target)) menu.hidden = true; }, true);
    box.addEventListener('contextmenu', e => { const b = e.target.closest('.mc-b[data-id]'); if (!b || e.target.closest('a')) return; e.preventDefault(); openMenu(b.dataset.id, e.clientX, e.clientY); });
    box.addEventListener('touchstart', e => { const b = e.target.closest('.mc-b[data-id]'); if (!b) return; const t = e.touches[0]; clearTimeout(pressTimer); pressTimer = setTimeout(() => { navigator.vibrate?.(10); openMenu(b.dataset.id, t.clientX, t.clientY); }, 480); }, { passive: true });
    ['touchend', 'touchmove', 'touchcancel'].forEach(ev => box.addEventListener(ev, () => clearTimeout(pressTimer), { passive: true }));
    // Swipe a bubble left to reply, as in Telegram.
    let sw = null;
    box.addEventListener('touchstart', e => { const b = e.target.closest('.mc-b[data-id]'); sw = b ? { b, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0 } : null; }, { passive: true });
    box.addEventListener('touchmove', e => { if (!sw) return; const dx = e.touches[0].clientX - sw.x, dy = e.touches[0].clientY - sw.y; if (Math.abs(dy) > Math.abs(dx)) { sw.b.style.transform = ''; sw = null; return; } sw.dx = Math.max(-70, Math.min(0, dx)); sw.b.style.transform = `translateX(${sw.dx}px)`; }, { passive: true });
    box.addEventListener('touchend', () => { if (!sw) return; sw.b.style.transition = 'transform .15s'; sw.b.style.transform = ''; const b = sw.b; setTimeout(() => { b.style.transition = ''; }, 160); if (sw.dx <= -55) { const m = msgs.find(t => t.id === b.dataset.id) || (b.dataset.id === 'hello' ? { from: 'bot', text: GREETING } : null); if (m) { navigator.vibrate?.(8); setReply(m); } } sw = null; });

    function setReply(m) {
      if (!m) { replyTo = null; $('mc-reply').hidden = true; return; }
      const text = m.text || m.transcript || (m.voice ? '🎤 Голосовое сообщение' : m.photos ? '📷 Фото' : (m.html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      replyTo = { from: m.from, text: text.slice(0, 140) };
      const r = $('mc-reply'); r.hidden = !replyTo;
      if (replyTo) { r.querySelector('b').textContent = replyTo.from === 'user' ? 'Ответ себе' : 'Ответ консультанту'; r.querySelector('span').textContent = replyTo.text; input.focus(); }
    }
    $('mc-reply-x').onclick = () => setReply(null);

    // ---------- clicks inside the conversation ----------
    box.addEventListener('click', e => {
      const t = e.target.closest('[data-play],[data-seek],[data-speed],[data-tr],[data-view],[data-chip],.err');
      if (!t) return;
      if (t.dataset.play) play(t.dataset.play);
      else if (t.dataset.seek) {
        if (player.id !== t.dataset.seek) return play(t.dataset.seek);
        const r = t.getBoundingClientRect(), d = (isFinite(player.a.duration) && player.a.duration) || 0;
        if (d) player.a.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * d;
      } else if (t.dataset.speed != null) { player.rate = player.rate === 1 ? 1.5 : player.rate === 1.5 ? 2 : 1; player.a.playbackRate = player.rate; t.textContent = player.rate + '×'; }
      else if (t.dataset.tr) { const m = msgs.find(x => x.id === t.dataset.tr); if (m) { m.hideTr = !m.hideTr; save(); render(); } }
      else if (t.dataset.view) { const [id, i] = t.dataset.view.split(':'); openViewer(id, Number(i)); }
      else if (t.dataset.chip) { const c = t.dataset.chip; if (c.startsWith('📷')) fileIn.click(); else send({ text: c }); }
      else if (t.classList.contains('err')) { const b = t.closest('.mc-b[data-id]'); const m = b && msgs.find(x => x.id === b.dataset.id); if (m) retry(m); }
    });

    // ---------- composer: text, attachments, main button (mic ↔ send) ----------
    const hasDraft = () => input.value.trim() || pending.length;
    function syncMain() {
      const draft = hasDraft() || !canRecord;
      main.innerHTML = draft ? ICON.send : ICON.mic;
      main.setAttribute('aria-label', draft ? 'Отправить' : 'Записать голосовое (удерживайте)');
      main.dataset.mode = draft ? 'send' : 'mic';
    }
    function grow() { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; }
    input.addEventListener('input', () => { grow(); syncMain(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
      if (e.key === 'Escape' && replyTo) { e.stopPropagation(); setReply(null); }
    });
    $('ai-chat-form').addEventListener('submit', e => { e.preventDefault(); submit(); });
    $('mc-clip').onclick = () => fileIn.click();
    fileIn.onchange = () => { addFiles([...fileIn.files]); fileIn.value = ''; };
    input.addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])].filter(x => /^image\//.test(x.type)); if (f.length) { e.preventDefault(); addFiles(f); } });
    let dragDepth = 0;
    win.addEventListener('dragenter', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); dragDepth++; $('mc-drop').hidden = false; } });
    win.addEventListener('dragover', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
    win.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('mc-drop').hidden = true; } });
    win.addEventListener('drop', e => { e.preventDefault(); dragDepth = 0; $('mc-drop').hidden = true; addFiles([...(e.dataTransfer?.files || [])]); });

    async function addFiles(files) {
      const imgs = files.filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name || ''));
      if (files.length && !imgs.length) return showToast('Можно отправлять только фото');
      const room = MAX_PHOTOS - pending.length;
      if (imgs.length > room) showToast(`Можно отправить до ${MAX_PHOTOS} фото за раз`);
      for (const f of imgs.slice(0, Math.max(0, room))) {
        const p = { id: uid(), busy: true }; pending.push(p); drawAtt();
        try { Object.assign(p, await shrinkPhoto(f), { busy: false }); p.url = URL.createObjectURL(p.blob); }
        catch { pending = pending.filter(x => x !== p); showToast('Не удалось открыть фото. Попробуйте JPEG или PNG.'); }
        drawAtt();
      }
      input.focus();
    }
    function drawAtt() {
      attBox.hidden = !pending.length;
      attBox.innerHTML = pending.map(p => `<figure>${p.busy ? '<div class="busy" style="width:100%;height:100%">…</div>' : `<img src="${p.url}" alt="">`}<button type="button" data-rm="${p.id}" aria-label="Убрать фото">×</button></figure>`).join('');
      input.placeholder = pending.length ? 'Добавьте подпись…' : 'Сообщение';
      syncMain();
    }
    attBox.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (!b) return; const p = pending.find(x => x.id === b.dataset.rm); if (p && p.url) URL.revokeObjectURL(p.url); pending = pending.filter(x => x !== p); drawAtt(); });

    function submit() {
      if (pending.some(p => p.busy)) return showToast('Фото ещё обрабатывается…');
      const text = input.value.trim();
      if (!text && !pending.length) return;
      const photos = pending.map(p => ({ blob: p.blob, w: p.w, h: p.h })); pending.forEach(p => p.url && URL.revokeObjectURL(p.url)); pending = [];
      input.value = ''; grow(); drawAtt();
      send({ text, photos });
    }

    // ---------- sending ----------
    async function send({ text = '', photos = [], voice = null }) {
      const m = { id: uid(), from: 'user', text: text.slice(0, 600), at: Date.now(), status: 'sending' };
      if (replyTo) { m.reply = replyTo; setReply(null); }
      if (photos.length) {
        m.photos = photos.map(p => ({ key: 'p-' + uid(), w: p.w, h: p.h }));
        photos.forEach((p, i) => { urls.set(m.photos[i].key, URL.createObjectURL(p.blob)); idb.put(m.photos[i].key, p.blob); });
      }
      if (voice) { m.voice = { key: 'v-' + uid(), dur: voice.dur, wave: voice.wave, mime: voice.blob.type }; urls.set(m.voice.key, URL.createObjectURL(voice.blob)); idb.put(m.voice.key, voice.blob); }
      push(m, true);
      deliver(m, { photos: photos.map(p => p.blob), voice: voice && voice.blob });
    }
    async function retry(m) {
      const photos = []; for (const p of m.photos || []) { const b = await idb.get(p.key); if (b) photos.push(b); }
      const voice = m.voice ? await idb.get(m.voice.key) : null;
      if ((m.photos && photos.length < m.photos.length) || (m.voice && !voice)) return showToast('Файлы недоступны — отправьте заново');
      m.status = 'sending'; save(); render(true); deliver(m, { photos, voice });
    }
    let queue = Promise.resolve();
    function deliver(m, media) { queue = queue.then(() => deliverNow(m, media)); }
    async function deliverNow(m, media) {
      typing = true; render(true);
      let ok = false, d = {};
      try {
        const body = { action: 'chat', visitorId: visitor, page: location.href.slice(0, 300), text: (m.reply ? `(в ответ на: «${m.reply.text.slice(0, 100)}») ` : '') + (m.text || '') };
        if (media.photos.length) body.photos = await Promise.all(media.photos.map(blobToDataUrl));
        if (media.voice) body.voice = { data: await blobToDataUrl(media.voice), duration: m.voice.dur };
        const r = await fetch('/api/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
        d = await r.json().catch(() => ({})); ok = r.ok;
        if (!ok && r.status < 500 && r.status !== 429 && r.status !== 413) m.status = 'error';
      } catch { ok = false; }
      typing = false;
      if (typeof d.transcript === 'string') m.transcript = d.transcript;
      if (ok) {
        m.status = 'read'; msgs.forEach(x => { if (x.from === 'user' && x.status === 'sent') x.status = 'read'; });
        if (d.reply) {
          const bot = { from: 'bot', text: String(d.reply) };
          if (d.handoff) {
            const q = m.text || m.transcript || (m.photos ? 'отправил(а) фото в чате на сайте' : '');
            bot.action = { href: telegramShare('Здравствуйте! Продолжаю разговор с сайта «Мираж». Мой вопрос: ' + q), label: 'Продолжить в Telegram' };
            try { localStorage.setItem('mirazh-chat-wait', String(Date.now())); } catch {}
            startPoll();
          }
          push(bot);
        } else { save(); render(); }
      } else {
        m.status = 'error';
        const offline = m.text && !m.photos && !m.voice && !d.error ? catalogAnswer(m.text) : null;
        push({ from: 'bot', text: d.error || offline || 'Не удалось отправить — проверьте интернет и нажмите «!» у сообщения, чтобы повторить.' });
      }
    }

    // ---------- voice recording ----------
    const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
    const recMime = canRecord ? ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find(t => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) || '' : '';
    let rec = null; // { mr, stream, chunks, t0, wave, timer, locked, cancelled, ctx, an, ptr: {x,y}, up }
    function recUI() {
      if (!rec) { recBox.hidden = true; lockBox.hidden = true; main.classList.remove('rec'); syncMain(); return; }
      recBox.hidden = false; main.classList.add('rec');
      const secs = (Date.now() - rec.t0) / 1000;
      if (rec.locked) {
        main.classList.remove('rec'); main.innerHTML = ICON.send; main.dataset.mode = 'rec-send'; lockBox.hidden = true;
        if (!recBox.querySelector('.del')) recBox.innerHTML = `<button type="button" class="del" aria-label="Удалить запись">${ICON.trash}</button><span class="dot"></span><span class="time"></span><span class="live"></span>`;
        recBox.querySelector('.del').onclick = () => stopRec(true);
        const live = recBox.querySelector('.live'); live.innerHTML = rec.wave.slice(-60).map(v => `<i style="height:${Math.round(3 + Math.min(1, v) * 24)}px"></i>`).join('');
      } else {
        lockBox.hidden = false;
        if (!recBox.querySelector('.hint')) recBox.innerHTML = '<span class="dot"></span><span class="time"></span><span class="hint">‹ Влево — отмена</span>';
        const off = rec.ptr ? Math.min(0, rec.ptr.dx) : 0; recBox.querySelector('.hint').style.transform = `translateX(${off / 2}px)`; recBox.querySelector('.hint').style.opacity = String(1 + off / 140);
      }
      recBox.querySelector('.time').textContent = fmtDur(secs).replace(/^(\d+:\d\d)$/, '$1') + ',' + Math.floor((secs % 1) * 10);
    }
    async function startRec(fromPointer) {
      if (rec) return;
      rec = { pending: true, locked: !fromPointer, wave: [], chunks: [], t0: Date.now(), ptr: fromPointer };
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
      catch (e) {
        rec = null; recUI();
        showToast(e && e.name === 'NotAllowedError' ? 'Разрешите доступ к микрофону в настройках браузера' : 'Микрофон недоступен');
        return;
      }
      if (!rec || rec.cancelled) { stream.getTracks().forEach(t => t.stop()); rec = null; recUI(); return; }
      // The permission prompt took the finger off the button: keep recording hands-free.
      if (rec.up) rec.locked = true;
      player.a.pause();
      const mr = new MediaRecorder(stream, recMime ? { mimeType: recMime, audioBitsPerSecond: 32000 } : undefined);
      Object.assign(rec, { mr, stream, t0: Date.now(), pending: false });
      mr.ondataavailable = e => { if (e.data && e.data.size) rec && rec.chunks.push(e.data); };
      try {
        const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC(), src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser();
        an.fftSize = 512; src.connect(an); rec.ctx = ctx; rec.an = an; rec.buf = new Uint8Array(an.fftSize);
      } catch {}
      mr.start(250);
      navigator.vibrate?.(15);
      rec.timer = setInterval(() => {
        if (!rec) return;
        let v = 0.15; if (rec.an) { rec.an.getByteTimeDomainData(rec.buf); let s = 0; for (const x of rec.buf) s += ((x - 128) / 128) ** 2; v = Math.min(1, Math.sqrt(s / rec.buf.length) * 4); }
        rec.wave.push(v); recUI();
        if ((Date.now() - rec.t0) / 1000 >= MAX_REC) { showToast('Максимум 2 минуты — отправляю'); stopRec(false); }
      }, 100);
      recUI();
    }
    function stopRec(cancel) {
      const r = rec; if (!r) return; rec = null; recUI();
      if (r.pending) { r.cancelled = true; return; }
      clearInterval(r.timer);
      const done = () => {
        r.stream.getTracks().forEach(t => t.stop()); try { r.ctx && r.ctx.close(); } catch {}
        const dur = (Date.now() - r.t0) / 1000;
        if (cancel) return;
        if (dur < 0.8) return showToast('Удерживайте микрофон, чтобы записать голосовое');
        const blob = new Blob(r.chunks, { type: (r.mr.mimeType || recMime || 'audio/webm').split(';')[0] });
        if (!blob.size) return showToast('Запись не получилась — попробуйте ещё раз');
        const n = 40, w = r.wave, wave = Array.from({ length: n }, (_, i) => { const a = w.slice(Math.floor(i * w.length / n), Math.max(Math.floor(i * w.length / n) + 1, Math.floor((i + 1) * w.length / n))); return a.length ? Math.round(Math.max(...a) * 100) / 100 : 0.1; });
        send({ voice: { blob, dur: Math.round(dur), wave }, text: '' });
      };
      if (r.mr.state === 'inactive') done(); else { r.mr.onstop = done; try { r.mr.requestData(); } catch {} r.mr.stop(); }
      if (cancel) navigator.vibrate?.([10, 40, 10]);
    }
    // Main button: send when there is a draft, otherwise press-and-hold to record.
    let press = null;
    main.addEventListener('pointerdown', e => {
      if (main.dataset.mode === 'send') return;
      if (main.dataset.mode === 'rec-send') { e.preventDefault(); stopRec(false); return; }
      e.preventDefault(); try { main.setPointerCapture(e.pointerId); } catch {}
      press = { x: e.clientX, y: e.clientY, t: Date.now(), dx: 0, dy: 0 };
      startRec(press);
    });
    main.addEventListener('pointermove', e => {
      if (!press || !rec || rec.locked) return;
      press.dx = e.clientX - press.x; press.dy = e.clientY - press.y;
      if (press.dx < -100) { press = null; stopRec(true); showToast('Запись отменена'); return; }
      if (press.dy < -70) { rec.locked = true; press = null; navigator.vibrate?.(10); }
      recUI();
    });
    const release = () => {
      if (!press) return; const p = press; press = null;
      if (!rec) return;
      if (rec.pending) { rec.up = true; return; }
      if (rec.locked) return;
      if (Date.now() - p.t < 350) { rec.locked = true; recUI(); return; } // a short tap: hands-free recording
      stopRec(false);
    };
    main.addEventListener('pointerup', release);
    main.addEventListener('pointercancel', () => { if (press && rec && !rec.pending) { rec.locked = true; recUI(); } press = null; });
    main.addEventListener('click', e => { if (main.dataset.mode === 'send') { e.preventDefault(); submit(); } });
    main.addEventListener('contextmenu', e => e.preventDefault());
    syncMain();

    // ---------- open / close, mobile full screen above the keyboard ----------
    const mobile = () => matchMedia('(max-width:639px)').matches;
    function fit() {
      const vv = window.visualViewport;
      if (vv && mobile() && !win.classList.contains('hidden')) { win.style.setProperty('--mc-vh', vv.height + 'px'); win.style.top = vv.offsetTop + 'px'; }
      else { win.style.removeProperty('--mc-vh'); win.style.top = ''; }
    }
    window.visualViewport?.addEventListener('resize', () => { fit(); if (document.activeElement === input) box.scrollTop = box.scrollHeight; });
    window.visualViewport?.addEventListener('scroll', fit);
    function setOpen(open) {
      win.classList.toggle('hidden', !open); fab && fab.classList.toggle('open', open);
      document.documentElement.style.overflow = open && mobile() ? 'hidden' : '';
      if (open) { fit(); render(true); pollOwner(); if (!mobile()) setTimeout(() => input.focus(), 50); }
      else { if (rec) stopRec(true); menu.hidden = true; player.a.pause(); }
    }
    new MutationObserver(() => { const open = !win.classList.contains('hidden'); fab && fab.classList.toggle('open', open); if (!open) { document.documentElement.style.overflow = ''; if (rec) stopRec(true); } }).observe(win, { attributes: true, attributeFilter: ['class'] });
    fab && fab.addEventListener('click', () => setOpen(win.classList.contains('hidden')));
    $('ai-chat-close').onclick = () => setOpen(false);

    // ---------- manager answers typed in the cabinet (checked while a question is waiting, up to 3 days) ----------
    let pollTimer = 0;
    async function pollOwner() {
      let since = '', waiting = 0; try { since = localStorage.getItem('mirazh-chat-seen') || ''; waiting = Number(localStorage.getItem('mirazh-chat-wait')) || 0; } catch {}
      if (!waiting || waiting < Date.now() - 3 * 86400000) return;
      try {
        const r = await fetch('/api/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' }, body: JSON.stringify({ action: 'chat-poll', visitorId: visitor, since }) });
        const d = await r.json(); if (!r.ok || !Array.isArray(d.messages) || !d.messages.length) return;
        for (const x of d.messages) push({ from: 'bot', text: String(x.text), at: Date.parse(x.at) || Date.now() });
        try { localStorage.setItem('mirazh-chat-seen', d.messages[d.messages.length - 1].at); } catch {}
        if (win.classList.contains('hidden')) { setOpen(true); showToast('Пришёл ответ на ваш вопрос'); }
      } catch {}
    }
    function startPoll() { clearInterval(pollTimer); pollTimer = setInterval(() => { if (!document.hidden) pollOwner(); }, 25000); }
    try { if ((Number(localStorage.getItem('mirazh-chat-wait')) || 0) > Date.now() - 3 * 86400000) { startPoll(); setTimeout(pollOwner, 1500); } } catch {}

    render(true);
    return { open: () => setOpen(true), close: () => setOpen(false), send };
  };
})();
