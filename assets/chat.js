// Site chat «Менеджер Kilim» (the one ИИ-менеджер, lib/manager.cjs) in the manner of Telegram: text with replies and copy, photos (gallery, camera,
// paste, drag & drop), voice messages (hold the mic to record, slide left to cancel, up to lock; a tap records
// hands-free), transcripts, typing indicator, read ticks, date separators, a photo viewer and history that survives reloads.
// It also knows the carpet that is open (and attaches it to every question), shows carpet cards with «Открыть» /
// «Заказать», a name+phone form right in the chat, Telegram / WhatsApp / call one tap away with the carpet in the message,
// and the manager's answers from the cabinet (with an unread badge). Global: openConsultant({ focus:{id,sizeIdx}, order }).
// Started by index.html: initMirazhChat({ visitor, escapeHtml, telegramShare, catalogAnswer, showToast }); the page's
// globals PRODUCTS, state, CONTACTS, fmtPrice, sendLead, whatsappLink, productInquiry, openProductModal are read lazily.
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
  const STORE = 'mirazh-chat-v3', MAX_KEEP = 80, KEEP_MS = 14 * 86400000, MAX_PHOTOS = 4, MAX_REC = 120;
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
    // Page globals (top-level declarations of the main script), read when needed.
    /* global PRODUCTS, state, CONTACTS, fmtPrice, sendLead, whatsappLink, productInquiry, openProductModal */
    const GLOBALS = {
      PRODUCTS: () => typeof PRODUCTS !== 'undefined' ? PRODUCTS : undefined, state: () => typeof state !== 'undefined' ? state : undefined,
      CONTACTS: () => typeof CONTACTS !== 'undefined' ? CONTACTS : undefined, fmtPrice: () => typeof fmtPrice !== 'undefined' ? fmtPrice : undefined,
      sendLead: () => typeof sendLead !== 'undefined' ? sendLead : undefined, whatsappLink: () => typeof whatsappLink !== 'undefined' ? whatsappLink : undefined,
      productInquiry: () => typeof productInquiry !== 'undefined' ? productInquiry : undefined, openProductModal: () => typeof openProductModal !== 'undefined' ? openProductModal : undefined
    };
    const G = name => GLOBALS[name]();
    const product = id => (G('PRODUCTS') || []).find(p => p.id === id) || null;
    const short = l => String(l || '').split(' · ')[0];
    const fmt = n => (G('fmtPrice') || (v => v ? Number(v).toLocaleString('ru-RU') + ' ₽' : 'Цена по запросу'))(n);
    let focus = null; // { id, sizeIdx } — the carpet the question is about
    const focusLabel = f => { const p = f && product(f.id); return p ? (p.sizes[f.sizeIdx] || p.sizes[0] || {}).label || '' : ''; };
    function openCard() {
      const m = document.getElementById('product-modal'), st = G('state');
      if (!m || m.classList.contains('hidden') || !st || !st.activeProductId) return null;
      return product(st.activeProductId) ? { id: st.activeProductId, sizeIdx: st.activeSizeIdx || 0 } : null;
    }
    const greeting = () => { const p = focus && product(focus.id); return p ? `Здравствуйте! Подскажу по ковру «${p.name}»: цена, наличие, доставка, видео. Спрашивайте текстом, голосом 🎤 или пришлите фото 📷` : 'Здравствуйте! Я консультант «Kilim». Подскажу цену и наличие любого размера, помогу подобрать ковёр (например: «бежевый 2×3 до 20 тысяч»), расскажу про доставку. Можно написать, отправить голосовое 🎤 или фото 📷 — ковёр, который ищете, или вашу комнату. Или просто оставьте телефон — свяжемся с вами.'; };
    // Text for Telegram / WhatsApp: the carpet, size and price, or the last question.
    function handoffText() {
      const p = focus && product(focus.id), inq = G('productInquiry');
      if (p && inq) return inq(p, focus.sizeIdx);
      const last = [...msgs].reverse().find(m => m.from === 'user' && (m.text || m.transcript));
      return 'Здравствуйте! Пишу с сайта «Kilim».' + (last ? ' Мой вопрос: ' + (last.text || last.transcript) : '');
    }
    const transcriptText = () => msgs.filter(m => !m.form).slice(-8).map(m => (m.from === 'user' ? 'Клиент: ' : 'Менеджер: ') + (m.photos ? '[фото] ' : '') + (m.voice ? '🎤 ' : '') + String(m.text || m.transcript || '').replace(/\s+/g, ' ').slice(0, 300)).join('\n');
    function chipList() {
      const p = focus && product(focus.id);
      if (p) return [['Есть в наличии?', 'Есть в наличии ' + short(focusLabel(focus)) + '?'], ['Хочу заказать', '#order'], ['Пришлите видео ковра', 'Пришлите, пожалуйста, видео этого ковра'], ['Сколько доставка?', 'Сколько стоит доставка?'], ['Другие размеры', 'Какие размеры есть и сколько стоят?']];
      if (!msgs.some(m => m.from === 'user')) return [['Подобрать ковёр', 'Помогите подобрать ковёр'], ['📷 Фото ковра или комнаты', '#photo'], ['Размер под комнату', 'У меня комната 3 на 4 — какой ковёр подойдёт?'], ['Связаться с менеджером', '#call']];
      return [['Хочу заказать', '#order'], ['Связаться с менеджером', '#call'], ['📷 Фото', '#photo'], ['Доставка и оплата', 'Как доставка и оплата?']];
    }
    const win = document.getElementById('ai-chat-window'), fab = document.getElementById('btn-toggle-ai-chat');
    if (!win) return;
    win.className = 'hidden mc';
    win.innerHTML = `
      <div class="mc-head"><div class="mc-ava" aria-hidden="true"><img src="/assets/logo-96.webp?v=4" alt="" width="38" height="38"></div><div class="mc-title"><b>Менеджер «Kilim»</b><small id="mc-status">онлайн</small></div>
        <button type="button" class="mc-hbtn" id="ai-chat-close" aria-label="Закрыть чат">${ICON.close}</button></div>
      <div class="mc-channels"><a id="mc-tg" target="_blank" rel="noopener noreferrer">Telegram</a><a id="mc-wa" target="_blank" rel="noopener noreferrer" hidden>WhatsApp</a><a id="mc-call" hidden>Позвонить</a><button type="button" data-open-callback>Связаться с менеджером</button></div>
      <div class="mc-focus" id="mc-focus" hidden></div>
      <div class="mc-body" id="ai-chat-messages" role="log" aria-live="polite"></div>
      <button type="button" class="mc-down" id="mc-down" hidden aria-label="Вниз">${ICON.down}<span></span></button>
      <div class="mc-foot">
        <div class="mc-chipbar" id="mc-chips"></div>
        <div class="mc-reply" id="mc-reply" hidden>${ICON.reply}<div><b></b><span></span></div><button type="button" class="mc-ibtn" id="mc-reply-x" aria-label="Отменить ответ">${ICON.close}</button></div>
        <div class="mc-att" id="mc-att" hidden></div>
        <form class="mc-bar" id="ai-chat-form" autocomplete="off">
          <button type="button" class="mc-ibtn" id="mc-clip" aria-label="Прикрепить фото">${ICON.clip}</button>
          <textarea id="ai-chat-input" rows="1" placeholder="Сообщение или телефон" enterkeyhint="send" aria-label="Сообщение"></textarea>
          <button type="button" class="mc-main" id="mc-main" aria-label="Записать голосовое">${ICON.mic}</button>
        </form>
        <div class="mc-rec" id="mc-rec" hidden></div>
        <div class="mc-heard" id="mc-heard" hidden></div>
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
      if (!msgs.length) { // the previous chat (plain messages, «owner» = the manager's answers)
        const v2 = JSON.parse(localStorage.getItem('mirazh-chat-v2') || 'null');
        if (v2 && v2.at > Date.now() - 3 * 86400000 && Array.isArray(v2.m)) msgs = v2.m.filter(m => m && typeof m.text === 'string' && m.text && !m.typing && !m.form && ['user', 'bot', 'owner'].includes(m.from)).slice(-40).map(m => ({ id: uid(), from: m.from === 'owner' ? 'bot' : m.from, owner: m.from === 'owner' || undefined, text: m.text, at: v2.at, status: 'read', products: m.products, numbered: m.numbered, media: m.media, orderUrl: m.orderUrl }));
      }
      if (!msgs.length) { // the first chat version kept HTML text for one day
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
    // Manager replies get light formatting: paragraphs on blank lines, «•»/«1.» lists, «> » quotes, **bold**,
    // and links as small labelled buttons instead of long addresses. The buyer's own text stays plain (linkify).
    const linkLabel = u => {
      if (u.startsWith(location.origin) || /uzor-doma\.vercel\.app/.test(u)) return [true, /[?&]product=/.test(u) ? 'Смотреть ковёр' : /#catalog/.test(u) ? 'Открыть каталог' : /\/order/.test(u) ? 'Страница заказа' : /\/payment/.test(u) ? 'Оплата' : 'Открыть на сайте'];
      return [false, /t\.me\//.test(u) ? 'Telegram' : /wa\.me|whatsapp/.test(u) ? 'WhatsApp' : u.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]];
    };
    const inline = t => escapeHtml(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(https?:\/\/[^\s<]+?)([.,!?;:)»]*)(?=\s|<|$)/g, (m, u, tail) => {
      const [own, label] = linkLabel(u);
      return `<a href="${u}" ${own ? '' : 'target="_blank" rel="noopener noreferrer"'} class="mc-lnk">${label} ›</a>${tail}`;
    });
    const rich = t => String(t).replace(/\r/g, '').trim().split(/\n\s*\n/).map(block => {
      let html = '', list = null, quote = null, ol = false;
      const flush = () => { if (list) html += ol ? `<ol class="mc-ul mc-ol">${list.join('')}</ol>` : `<ul class="mc-ul">${list.join('')}</ul>`; if (quote) html += `<blockquote class="mc-q">${quote.join('<br>')}</blockquote>`; list = quote = null; };
      block.split('\n').forEach(line => {
        const li = line.match(/^\s*([•·▪-]|\d+[.)])\s+(.*)/), q = line.match(/^\s*>\s?(.*)/);
        if (li) { if (quote) flush(); if (!list) ol = /\d/.test(li[1]); (list = list || []).push(`<li>${inline(li[2])}</li>`); }
        else if (q) { if (list) flush(); (quote = quote || []).push(inline(q[1])); }
        else { flush(); html += (html && !/<\/(ul|ol|blockquote)>$/.test(html) ? '<br>' : '') + inline(line); }
      });
      flush();
      return `<p class="mc-p">${html}</p>`;
    }).join('');
    const linkify = t => escapeHtml(t).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)»"'])/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>').replace(/\n/g, '<br>');
    const ticks = m => m.status === 'sending' ? ICON.clock : m.status === 'error' ? '<span class="err" title="Не отправлено — нажмите, чтобы повторить">!</span>' : m.status === 'read' ? ICON.tick2 : ICON.tick1;
    const meta = (m, over) => `<span class="mc-meta${over ? ' over' : ''}">${hhmm(m.at)}${m.from === 'user' ? ticks(m) : ''}</span>`;
    const waveBars = (wave, prog) => { const w = (wave && wave.length ? wave : Array(36).fill(0.25)); return w.map((v, i) => `<i class="${i / w.length < prog ? 'on' : ''}" style="height:${Math.round(4 + Math.min(1, v) * 22)}px"></i>`).join(''); };
    function bubble(m) {
      const photos = m.photos && m.photos.length, quote = m.reply ? `<div class="mc-quote"><b>${m.reply.from === 'user' ? 'Вы' : 'Менеджер'}</b>${escapeHtml(m.reply.text)}</div>` : '';
      const body = m.html != null ? m.html : m.text ? (m.from === 'user' ? linkify(m.text) : rich(m.text)) : '';
      const act = (m.tg ? `<a class="mc-act" href="${escapeHtml(telegramShare(handoffText()))}" target="_blank" rel="noopener noreferrer">Продолжить в Telegram</a>` : '') +
        (m.action ? `<a class="mc-act" href="${escapeHtml(m.action.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.action.label)}</a>` : '') +
        (m.orderUrl ? `<a class="mc-act dark" href="${escapeHtml(m.orderUrl)}">Страница заказа</a>` : '');
      const from = m.owner ? '<div class="mc-from">Владелец</div>' : '';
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
      } else inner = from + quote + body + act + meta(m);
      if (photos && act) inner += `<div class="mc-txt">${act}</div>`;
      return `<div class="mc-b${photos ? ' media' : ''}" data-id="${m.id}">${inner}</div>`;
    }
    // Photos and videos the manager sends about one carpet (main photo, texture, interiors marked «визуализация»).
    function mediaRow(list) {
      const items = (list || []).filter(x => x && typeof x.url === 'string' && /^(\/api\/|https:\/\/)/.test(x.url)).slice(0, 6);
      if (!items.length) return '';
      return `<div class="mc-row bot"><div class="mc-media">${items.map(x => x.type === 'photo'
        ? `<a href="${escapeHtml(x.url)}" target="_blank" rel="noopener"><img src="${escapeHtml(x.url)}" alt="${escapeHtml(x.caption || '')}" loading="lazy"><span>${escapeHtml(x.caption || '')}</span></a>`
        : `<a class="mc-video" href="${escapeHtml(x.url)}" target="_blank" rel="noopener">▶ ${escapeHtml(x.caption || 'Видео')}</a>`).join('')}</div></div>`;
    }
    function card(id, i, numbered, picks) {
      const p = product(id); if (!p) return '';
      // Размер, названный в ответе менеджера (picks), важнее «первого с ценой»:
      // иначе в тексте «2x3 м — 19 800 ₽», а в карточке «3x4 м — 39 600 ₽».
      const named = picks && typeof picks === 'object' ? picks[id] : null;
      const namedIdx = named ? p.sizes.findIndex(s => String(s.label) === String(named)) : -1;
      const idx = namedIdx >= 0 ? namedIdx : focus && focus.id === id ? focus.sizeIdx : Math.max(0, p.sizes.findIndex(s => s.retailPrice));
      const s = p.sizes[idx] || p.sizes[0] || {}, src = (p.photos && p.photos[0] && p.photos[0].src) || '/assets/photo-unavailable.svg';
      return `<div class="mc-row bot"><div class="mc-card"><img src="${escapeHtml(src)}" alt="" loading="lazy"><div class="mc-card-body"><div class="mc-card-name">${numbered ? (i + 1) + '. ' : ''}${escapeHtml(p.name)}</div>
        <div class="mc-card-meta">${escapeHtml(short(s.label))} · ${escapeHtml(fmt(s.retailPrice))}${s.perMeter ? ' за 1 м длины' : ''}</div>
        <div class="mc-card-btns"><button type="button" data-mc-open="${escapeHtml(id)}" data-mc-size="${idx}">Открыть</button><button type="button" class="mc-primary" data-mc-order="${escapeHtml(id)}" data-mc-size="${idx}">Заказать</button></div></div></div></div>`;
    }
    function contactForm(m) {
      if (m.done) return `<div class="mc-done">${rich(m.done)}</div>`;
      const p = m.productId && product(m.productId);
      return `<form class="mc-form" data-mc-form="${m.id}">
        <div class="mc-form-title">${p ? 'Заказ: ' + escapeHtml(p.name) + (m.size ? ', ' + escapeHtml(short(m.size)) : '') : 'Владелец магазина свяжется с вами'}</div>
        <input name="name" autocomplete="name" placeholder="Имя" maxlength="80">
        <input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="Телефон *" required maxlength="30">
        <div class="mc-pref" role="radiogroup" aria-label="Как удобнее связаться">${['Позвонить', 'WhatsApp', 'Telegram'].map((v, k) => `<label><input type="radio" name="pref" value="${v}" ${k ? '' : 'checked'}><span>${v}</span></label>`).join('')}</div>
        <button class="mc-primary mc-wide" type="submit">Отправить менеджеру</button>
        <div class="mc-note">Без предоплаты на сайте: владелец подтвердит наличие, итоговую цену и доставку.</div>
        <div class="mc-err" hidden></div></form>`;
    }
    function renderTop() {
      const p = focus && product(focus.id), fb = $('mc-focus');
      fb.innerHTML = p ? `<img src="${escapeHtml(((p.photos || [])[0] || {}).src || '')}" alt=""><div><div class="mc-focus-k">Вопрос про ковёр</div><div class="mc-focus-n">${escapeHtml(p.name)} · ${escapeHtml(short(focusLabel(focus)))}</div></div><button type="button" id="mc-focus-x" aria-label="Убрать ковёр из вопроса">×</button>` : '';
      fb.hidden = !p;
      const C = G('CONTACTS') || {}, wl = G('whatsappLink'), tg = $('mc-tg'), wa = $('mc-wa'), call = $('mc-call');
      tg.href = telegramShare(handoffText());
      wa.hidden = !C.phone || !wl; if (!wa.hidden) wa.href = wl(handoffText());
      call.hidden = !C.phone; if (C.phone) call.href = 'tel:' + String(C.phone).replace(/[^\d+]/g, '');
      const busyNow = typing || !!rec || pending.length;
      $('mc-chips').innerHTML = busyNow ? '' : chipList().map(([l, v]) => `<button type="button" data-chip="${escapeHtml(v)}">${escapeHtml(l)}</button>`).join('');
    }
    function render(stick) {
      const near = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
      const all = [{ id: 'hello', from: 'bot', text: greeting(), at: msgs.length ? msgs[0].at : Date.now() }, ...msgs];
      let html = '', day = '', prev = null;
      for (const m of all) {
        const d = dayLabel(m.at); if (d !== day) { html += `<div class="mc-day">${d}</div>`; day = d; prev = null; }
        if (m.form) { html += `<div class="mc-row bot gap">${contactForm(m)}</div>`; prev = 'form'; continue; }
        html += `<div class="mc-row ${m.from === 'user' ? 'me' : 'bot'}${prev && prev !== m.from ? ' gap' : ''}">${bubble(m)}</div>` + mediaRow(m.media) + (m.products || []).map((id, i) => card(id, i, m.numbered, m.picks)).join(''); prev = m.from;
      }
      if (typing) html += '<div class="mc-row bot gap"><div class="mc-b"><span class="mc-typing"><i></i><i></i><i></i></span></div></div>';
      box.innerHTML = html; renderTop();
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
      const m = msgs.find(t => t.id === id) || (id === 'hello' ? { id, from: 'bot', text: greeting() } : null); if (!m) return;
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
    box.addEventListener('touchend', () => { if (!sw) return; sw.b.style.transition = 'transform .15s'; sw.b.style.transform = ''; const b = sw.b; setTimeout(() => { b.style.transition = ''; }, 160); if (sw.dx <= -55) { const m = msgs.find(t => t.id === b.dataset.id) || (b.dataset.id === 'hello' ? { from: 'bot', text: greeting() } : null); if (m) { navigator.vibrate?.(8); setReply(m); } } sw = null; });

    function setReply(m) {
      if (!m) { replyTo = null; $('mc-reply').hidden = true; return; }
      const text = m.text || m.transcript || (m.voice ? '🎤 Голосовое сообщение' : m.photos ? '📷 Фото' : (m.html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      replyTo = { from: m.from, text: text.slice(0, 140) };
      const r = $('mc-reply'); r.hidden = !replyTo;
      if (replyTo) { r.querySelector('b').textContent = replyTo.from === 'user' ? 'Ответ себе' : 'Ответ менеджеру'; r.querySelector('span').textContent = replyTo.text; input.focus(); }
    }
    $('mc-reply-x').onclick = () => setReply(null);

    // ---------- order / callback form inside the chat ----------
    function addForm() {
      if (!msgs.some(m => m.form && !m.done)) { const p = focus && product(focus.id); msgs.push({ id: uid(), from: 'bot', form: true, at: Date.now(), productId: p ? p.id : '', size: p ? focusLabel(focus) : '' }); save(); }
      render(true);
      setTimeout(() => { const i = box.querySelector('.mc-form:last-of-type input[name=name]') || box.querySelector('.mc-form input'); if (i && !mobile()) i.focus(); }, 50);
    }
    async function submitForm(el) {
      const m = msgs.find(x => x.id === el.dataset.mcForm); if (!m) return;
      const v = n => (el.elements[n] && el.elements[n].value || '').trim();
      const err = el.querySelector('.mc-err'), btn = el.querySelector('button[type=submit]'), sl = G('sendLead');
      if (v('phone').replace(/\D/g, '').length < 10) { err.textContent = 'Укажите телефон, например +7 978 123-45-67'; err.hidden = false; return; }
      if (!sl) { err.textContent = 'Обновите страницу и попробуйте ещё раз.'; err.hidden = false; return; }
      btn.disabled = true; btn.textContent = 'Отправляем…';
      const items = m.productId ? [{ id: m.productId, size: m.size, qty: 1 }] : [];
      const d = await sl({ kind: items.length ? 'order' : 'callback', name: v('name'), phone: v('phone'), items, channel: 'site-chat', comment: `Из чата на сайте. Удобнее связаться: ${v('pref') || 'Позвонить'}\n${transcriptText()}` });
      if (!d.number) { btn.disabled = false; btn.textContent = 'Отправить менеджеру'; err.textContent = d.error || 'Не получилось отправить. Напишите нам в Telegram или WhatsApp.'; err.hidden = false; return; }
      const url = d.token ? location.origin + '/order.html#' + d.token : '';
      if (url) try { localStorage.setItem('mirazh-last-order', url); } catch {}
      m.done = `Готово! Заявка ${d.number} передана владельцу магазина. ${v('pref') === 'Позвонить' ? 'Он позвонит' : 'Он напишет в ' + v('pref')} в ближайшее рабочее время и подтвердит наличие и доставку.`;
      push({ from: 'bot', text: 'Пока ждёте — можно задать здесь любой вопрос, отправить фото или голосовое. Ответ владельца тоже придёт сюда.', orderUrl: url }, true);
      startPoll();
    }
    win.addEventListener('submit', e => { const f = e.target.closest('[data-mc-form]'); if (f) { e.preventDefault(); e.stopPropagation(); submitForm(f); } }, true);
    function chip(v) {
      if (v === '#photo') return fileIn.click();
      if (v === '#order' || v === '#call') { push({ from: 'user', text: v === '#order' ? 'Хочу заказать' : 'Свяжитесь со мной', status: 'read' }); return addForm(); }
      send({ text: v });
    }
    win.addEventListener('click', e => {
      if (e.target.closest('[data-open-callback]')) { setOpen(false); return; } // the page's own callback form opens
      const t = e.target.closest('[data-chip],[data-mc-open],[data-mc-order],#mc-focus-x'); if (!t) return;
      if (t.id === 'mc-focus-x') { focus = null; render(); return; }
      if (t.dataset.chip) return chip(t.dataset.chip);
      const id = t.dataset.mcOpen || t.dataset.mcOrder, idx = Number(t.dataset.mcSize) || 0;
      if (t.dataset.mcOpen) { const op = G('openProductModal'); if (mobile()) setOpen(false); if (op) op(id, idx); return; }
      focus = { id, sizeIdx: idx }; push({ from: 'user', text: 'Хочу заказать', status: 'read' }); addForm();
    });

    // ---------- clicks inside the conversation ----------
    box.addEventListener('click', e => {
      const t = e.target.closest('[data-play],[data-seek],[data-speed],[data-tr],[data-view],.err');
      if (!t) return;
      if (t.dataset.play) play(t.dataset.play);
      else if (t.dataset.seek) {
        if (player.id !== t.dataset.seek) return play(t.dataset.seek);
        const r = t.getBoundingClientRect(), d = (isFinite(player.a.duration) && player.a.duration) || 0;
        if (d) player.a.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * d;
      } else if (t.dataset.speed != null) { player.rate = player.rate === 1 ? 1.5 : player.rate === 1.5 ? 2 : 1; player.a.playbackRate = player.rate; t.textContent = player.rate + '×'; }
      else if (t.dataset.tr) { const m = msgs.find(x => x.id === t.dataset.tr); if (m) { m.hideTr = !m.hideTr; save(); render(); } }
      else if (t.dataset.view) { const [id, i] = t.dataset.view.split(':'); openViewer(id, Number(i)); }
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
      input.placeholder = pending.length ? 'Добавьте подпись…' : 'Сообщение или телефон';
      renderTop();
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
      const f = focus && product(focus.id); if (f) m.focus = { id: f.id, size: focusLabel(focus) };
      if (replyTo) { m.reply = replyTo; setReply(null); }
      if (photos.length) {
        m.photos = photos.map(p => ({ key: 'p-' + uid(), w: p.w, h: p.h }));
        photos.forEach((p, i) => { urls.set(m.photos[i].key, URL.createObjectURL(p.blob)); idb.put(m.photos[i].key, p.blob); });
      }
      if (voice) { m.voice = { key: 'v-' + uid(), dur: voice.dur, wave: voice.wave, mime: voice.blob.type, heard: (voice.heard || '').slice(0, 600) }; urls.set(m.voice.key, URL.createObjectURL(voice.blob)); idb.put(m.voice.key, voice.blob); }
      push(m, true);
      deliver(m, { photos: photos.map(p => p.blob), voice: voice && voice.blob });
    }
    async function retry(m) {
      const photos = []; for (const p of m.photos || []) { const b = await idb.get(p.key); if (b) photos.push(b); }
      const voice = m.voice ? await idb.get(m.voice.key) : null;
      if ((m.photos && photos.length < m.photos.length) || (m.voice && !voice)) return showToast('Файлы недоступны — отправьте заново');
      m.status = 'sending'; save(); render(true); deliver(m, { photos, voice });
    }
    let queue = Promise.resolve(), outgoingBurst = [], debounceTimer, batchStarted = 0;
    function flush() {
      clearTimeout(debounceTimer);
      const batch = outgoingBurst;
      outgoingBurst = [];
      if (batch.length) queue = queue.catch(() => {}).then(() => deliverNow(batch));
    }
    function deliver(m, media) {
      // Replies, media and changed product cards each carry individual context.
      const last = outgoingBurst.at(-1)?.message;
      const isolated = media.photos.length || media.voice || m.reply || m.status === 'error';
      if (isolated || (last && (last.focus?.id !== m.focus?.id || last.focus?.size !== m.focus?.size))) flush();
      if (!outgoingBurst.length) batchStarted = Date.now();
      outgoingBurst.push({message:m, media});
      if (isolated || outgoingBurst.length === 6) { flush(); return; }
      clearTimeout(debounceTimer);
      const quiet = m.text.length < 45 ? 1250 : m.text.length < 140 ? 900 : 550;
      debounceTimer = setTimeout(flush, Math.min(quiet, Math.max(0, 2500 - (Date.now() - batchStarted))));
    }
    async function deliverNow(batch) {
      const {message:m,media} = batch.at(-1);
      typing = true; render(true);
      let ok = false, d = {};
      try {
        const body = { action: 'chat', visitorId: visitor, page: location.href.slice(0, 300), productId: m.focus ? m.focus.id : '', size: m.focus ? m.focus.size : '', text: m.text || '', quote: m.reply?.text?.slice(0,800) };
        if (batch.length > 1) body.fragments = batch.map(({message})=>message.text);
        if (media.photos.length) body.photos = await Promise.all(media.photos.map(blobToDataUrl));
        if (media.voice) body.voice = { data: await blobToDataUrl(media.voice), duration: m.voice.dur, text: m.voice.heard || '' };
        const r = await fetch('/api/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
        d = await r.json().catch(() => ({})); ok = r.ok;
        if (!ok && r.status < 500 && r.status !== 429 && r.status !== 413) m.status = 'error';
      } catch { ok = false; }
      typing = false;
      if (typeof d.transcript === 'string') m.transcript = d.transcript;
      if (ok) {
        batch.forEach(({message})=>{message.status='read';}); msgs.forEach(x => { if (x.from === 'user' && x.status === 'sent') x.status = 'read'; });
        if (d.reply) {
          const bot = { from: 'bot', text: String(d.reply), products: Array.isArray(d.products) ? d.products.filter(id => product(id)).slice(0, 6) : [], numbered: !!d.selection, media: Array.isArray(d.media) ? d.media.slice(0, 6) : undefined, picks: Array.isArray(d.picks) ? Object.fromEntries(d.picks.filter(x => x && x.id).map(x => [x.id, x.size])) : undefined };
          if (d.lead) { bot.orderUrl = d.lead.token ? location.origin + '/order.html#' + d.lead.token : ''; if (bot.orderUrl) try { localStorage.setItem('mirazh-last-order', bot.orderUrl); } catch {} startPoll(); }
          if (d.handoff) startPoll();
          push(bot);
          if (d.askContact) { if (bot.products[0] && (!focus || focus.id !== bot.products[0])) focus = { id: bot.products[0], sizeIdx: 0 }; addForm(); }
        } else { save(); render(); }
      } else {
        batch.forEach(({message})=>{message.status='error';});
        // Server or AI unavailable: a phone number still reaches the manager, and the way to Telegram stays open.
        const messageText = batch.map(({message})=>message.text).join('\n');
        const phone = ((messageText || '').match(/(?:\+\s*)?\d[\d\s().-]{8,18}\d/) || [''])[0], sl = G('sendLead');
        if (!m.photos && !m.voice && phone.replace(/\D/g, '').length >= 10 && sl) {
          const lead = await sl({ kind: 'callback', phone, items: m.focus ? [{ id: m.focus.id, size: m.focus.size, qty: 1 }] : [], comment: 'Из чата на сайте:\n' + transcriptText() });
          if (lead.number) m.status = 'read';
          push({ from: 'bot', text: lead.number ? `Спасибо! Номер записан, заявка ${lead.number} передана владельцу магазина — он свяжется с вами.` : 'Не получилось записать номер — напишите, пожалуйста, в Telegram или WhatsApp (кнопки вверху).', tg: !lead.number });
        } else {
          const offline = m.text && !m.photos && !m.voice && !d.error ? catalogAnswer(messageText) : null;
          push({ from: 'bot', text: d.error || offline || 'Не удалось отправить — проверьте интернет и нажмите «!» у сообщения, чтобы повторить.', tg: !d.error });
        }
      }
    }

    // ---------- voice recording ----------
    const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
    const recMime = canRecord ? ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find(t => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) || '' : '';
    let rec = null; // { mr, stream, chunks, t0, wave, timer, locked, cancelled, ctx, an, ptr: {x,y}, up, sr, heard }
    // Speech → text right in the browser (Safari on iPhone, Chrome): the shop's AI key may not accept audio,
    // so the words the buyer said travel with the recording. Without support the server and the manager take over.
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const heardText = r => r && r.heard ? (r.heard.done + ' ' + r.heard.final + ' ' + r.heard.interim).replace(/\s+/g, ' ').trim() : '';
    function startSR(r) {
      if (!SR) return;
      try {
        const sr = new SR(); sr.lang = 'ru-RU'; sr.continuous = true; sr.interimResults = true; sr.maxAlternatives = 1;
        r.sr = sr; r.heard = r.heard || { done: '', final: '', interim: '' };
        sr.onresult = e => { let fin = '', int = ''; for (let i = 0; i < e.results.length; i++) { const x = e.results[i]; if (x.isFinal) fin += x[0].transcript + ' '; else int += x[0].transcript + ' '; } r.heard.final = fin; r.heard.interim = int; };
        sr.onerror = e => { if (e && /not-allowed|service-not-allowed|audio-capture|network/.test(e.error)) r.srOff = true; };
        sr.onend = () => {
          r.heard.done += ' ' + r.heard.final + (r.stopped ? ' ' + r.heard.interim : ''); r.heard.final = ''; if (r.stopped) r.heard.interim = '';
          if (r.stopped || r.srOff) { r.srDone = true; if (r.srWait) r.srWait(); return; }
          try { sr.start(); } catch { r.srDone = true; } // the browser stops after a pause: keep listening while recording
        };
        sr.start();
      } catch { r.sr = null; }
    }
    function stopSR(r, cancel) {
      if (!r || !r.sr) return Promise.resolve('');
      r.stopped = true;
      return new Promise(res => {
        const finish = () => res(cancel ? '' : heardText(r));
        if (r.srDone) return finish();
        r.srWait = finish; setTimeout(finish, 1500); // the last words arrive a moment after the stop
        try { cancel ? r.sr.abort() : r.sr.stop(); } catch { finish(); }
      });
    }
    function recUI() {
      if (!rec) { recBox.hidden = true; lockBox.hidden = true; $('mc-heard').hidden = true; main.classList.remove('rec'); syncMain(); renderTop(); return; }
      if (recBox.hidden) renderTop();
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
      const h = heardText(rec), hb = $('mc-heard'); hb.hidden = !h; if (h) hb.textContent = '🎤 ' + h.slice(-160);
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
      startSR(rec);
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
      const heardP = stopSR(r, cancel);
      const done = async () => {
        r.stream.getTracks().forEach(t => t.stop()); try { r.ctx && r.ctx.close(); } catch {}
        const dur = (Date.now() - r.t0) / 1000;
        if (cancel) return;
        if (dur < 0.8) return showToast('Удерживайте микрофон, чтобы записать голосовое');
        const blob = new Blob(r.chunks, { type: (r.mr.mimeType || recMime || 'audio/webm').split(';')[0] });
        if (!blob.size) return showToast('Запись не получилась — попробуйте ещё раз');
        const n = 40, w = r.wave, wave = Array.from({ length: n }, (_, i) => { const a = w.slice(Math.floor(i * w.length / n), Math.max(Math.floor(i * w.length / n) + 1, Math.floor((i + 1) * w.length / n))); return a.length ? Math.round(Math.max(...a) * 100) / 100 : 0.1; });
        send({ voice: { blob, dur: Math.round(dur), wave, heard: await heardP }, text: '' });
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
    let unread = 0;
    const badge = () => { const b = $('mc-badge'); if (b) { b.textContent = unread; b.hidden = !unread; } };
    function setOpen(open, opts = {}) {
      if (open) { const f = opts.focus || openCard(); if (f) focus = f; }
      win.classList.toggle('hidden', !open); fab && fab.classList.toggle('open', open);
      document.documentElement.style.overflow = open && mobile() ? 'hidden' : '';
      if (open) { unread = 0; badge(); fit(); if (opts.order) addForm(); render(true); pollOwner(); if (!mobile() && !opts.order) setTimeout(() => input.focus(), 50); }
      else { if (rec) stopRec(true); menu.hidden = true; player.a.pause(); }
    }
    new MutationObserver(() => { const open = !win.classList.contains('hidden'); fab && fab.classList.toggle('open', open); if (!open) { document.documentElement.style.overflow = ''; if (rec) stopRec(true); } }).observe(win, { attributes: true, attributeFilter: ['class'] });
    fab && fab.addEventListener('click', () => setOpen(win.classList.contains('hidden')));
    window.openConsultant = opts => setOpen(true, opts || {});
    // The chat follows the carpet that is open now.
    const pm = document.getElementById('product-modal');
    if (pm) new MutationObserver(() => { const f = openCard(); if (f && !win.classList.contains('hidden') && (!focus || focus.id !== f.id || focus.sizeIdx !== f.sizeIdx)) { focus = f; render(); } }).observe(pm, { attributes: true, attributeFilter: ['class'] });
    $('ai-chat-close').onclick = () => setOpen(false);

    // ---------- manager answers typed in the cabinet (checked while a question is waiting, up to 30 days) ----------
    let pollTimer = 0;
    async function pollOwner() {
      let since = '', waiting = 0; try { since = localStorage.getItem('mirazh-chat-seen') || ''; waiting = Number(localStorage.getItem('mirazh-chat-wait')) || 0; } catch {}
      if (!waiting || waiting < Date.now() - 30 * 86400000) return;
      try {
        const r = await fetch('/api/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' }, body: JSON.stringify({ action: 'chat-poll', visitorId: visitor, since }) });
        const d = await r.json(); if (!r.ok || !Array.isArray(d.messages) || !d.messages.length) return;
        for (const x of d.messages) push({ from: 'bot', owner: true, text: String(x.text), at: Date.parse(x.at) || Date.now() });
        try { localStorage.setItem('mirazh-chat-seen', d.messages[d.messages.length - 1].at); } catch {}
        if (win.classList.contains('hidden')) { unread += d.messages.length; badge(); showToast('Владелец ответил в чате'); }
      } catch {}
    }
    function startPoll(resume) { if (!resume) try { localStorage.setItem('mirazh-chat-wait', String(Date.now())); } catch {} clearInterval(pollTimer); pollTimer = setInterval(() => { if (!document.hidden) pollOwner(); }, 25000); }
    try { if ((Number(localStorage.getItem('mirazh-chat-wait')) || 0) > Date.now() - 30 * 86400000) { startPoll(true); setTimeout(pollOwner, 1500); } } catch {}

    render(true);
    return { open: () => setOpen(true), close: () => setOpen(false), send };
  };
})();
