'use strict';
// Owner cabinet notification centre: bell with unread count, list, sound and pop-up for new events,
// and notifications on this device (web push) even when the cabinet is closed.
(() => {
  const el = id => document.getElementById(id);
  const node = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const dt = s => new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  let api, seen = null, timer, audio;
  const baseTitle = document.title;

  function beep() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(880, audio.currentTime); o.frequency.setValueAtTime(1320, audio.currentTime + 0.12);
      g.gain.setValueAtTime(0.0001, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.25, audio.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.4);
      o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.42);
    } catch {}
  }
  function toast(n) {
    const t = el('bell-toast'); t.replaceChildren(node('strong', { textContent: n.title }), node('div', { textContent: String(n.body).split('\n')[0] }));
    t.hidden = false; t.onclick = () => { t.hidden = true; openItem(n); };
    clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, 8000);
  }
  async function openItem(n) {
    el('bell-panel').hidden = true;
    if (!n.read_at) { try { await api('/api/finance', { action: 'read-notification', id: n.id }); } catch {} }
    const target = n.category === 'lead' ? el('leads') : el('finance');
    if (target && !target.hidden) target.scrollIntoView({ behavior: 'smooth' });
    load();
  }
  async function load() {
    const d = await api('/api/finance?view=notifications');
    const list = d.notifications.slice(0, 40), unread = d.unread;
    el('bell-count').hidden = !unread; el('bell-count').textContent = unread > 99 ? '99+' : unread;
    document.title = (unread ? `(${unread}) ` : '') + baseTitle;
    el('bell-list').replaceChildren(...(list.length ? list.map(n => {
      const b = node('button', { type: 'button', className: 'bell-item' + (n.read_at ? '' : ' unread') });
      b.append(node('small', { textContent: `${dt(n.created_at)} · ${d.categories[n.category] || n.category}` }), node('strong', { textContent: n.title }), node('div', { textContent: String(n.body).split('\n').slice(0, 3).join(' · ') }));
      b.onclick = () => openItem(n); return b;
    }) : [node('p', { className: 'note', textContent: 'Уведомлений пока нет. Здесь появятся заявки с сайта и важные события.' })]));
    // New events since the last check: pop-up + sound (+ system notification if the tab is in the background).
    const ids = new Set(list.map(n => n.id));
    if (seen) {
      const fresh = list.filter(n => !seen.has(n.id) && !n.read_at);
      if (fresh.length) {
        beep(); toast(fresh[0]);
        if (document.hidden && 'Notification' in window && Notification.permission === 'granted' && !(await pushEnabled())) {
          try { (await navigator.serviceWorker.getRegistration())?.showNotification(fresh[0].title, { body: fresh[0].body, icon: '/assets/icon-192.png', tag: fresh[0].id }); } catch {}
        }
        window.dispatchEvent(new CustomEvent('mirazh:notifications', { detail: fresh }));
      }
    }
    seen = ids;
  }
  // Device notifications (web push). On iPhone this works after "Add to Home Screen" (iOS 16.4+).
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent), standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  async function pushEnabled() {
    try { const r = await navigator.serviceWorker?.getRegistration(); return !!(r && await r.pushManager.getSubscription()); } catch { return false; }
  }
  const b64 = s => { const p = '='.repeat((4 - s.length % 4) % 4), raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, c => c.charCodeAt(0)); };
  async function renderPush() {
    const box = el('bell-push'); box.replaceChildren();
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      box.append(node('div', { textContent: ios && !standalone ? 'Чтобы получать уведомления на iPhone: нажмите «Поделиться» → «На экран „Домой“», откройте кабинет с иконки «Kilim» и включите уведомления здесь.' : 'Этот браузер не поддерживает уведомления. Колокольчик и звук работают, пока кабинет открыт.' }));
      return;
    }
    const on = await pushEnabled();
    box.append(node('div', { textContent: on ? '🔔 Уведомления на этом устройстве включены — новые заявки придут, даже если кабинет закрыт.' : 'Получайте уведомления о новых заявках на этом телефоне или компьютере, даже когда кабинет закрыт.' }));
    const btn = node('button', { type: 'button', textContent: on ? 'Отправить проверочное уведомление' : 'Включить уведомления на этом устройстве' });
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        if (on) { await api('/api/finance', { action: 'push-test' }); el('status').textContent = 'Проверочное уведомление отправлено.'; return; }
        const { key } = await api('/api/finance?view=push-key');
        if (!key) throw Error('Уведомления на устройства ещё не настроены на сервере.');
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') throw Error('Уведомления запрещены в настройках браузера. Разрешите их для этого сайта и повторите.');
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' }); await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) });
        await api('/api/finance', { action: 'push-subscribe', subscription: sub.toJSON() });
        el('status').textContent = 'Уведомления включены. Новые заявки будут приходить на это устройство.';
        await renderPush();
      } catch (e) { el('status').textContent = e.message; } finally { btn.disabled = false; }
    };
    box.append(btn);
    if (on) {
      const off = node('button', { type: 'button', textContent: 'Выключить на этом устройстве' });
      off.onclick = async () => { const r = await navigator.serviceWorker.getRegistration(), s = r && await r.pushManager.getSubscription(); if (s) { await api('/api/finance', { action: 'push-unsubscribe', endpoint: s.endpoint }); await s.unsubscribe(); } renderPush(); };
      box.append(off);
    }
  }
  el('bell').onclick = () => { const p = el('bell-panel'); p.hidden = !p.hidden; if (!p.hidden) { renderPush(); load().catch(() => {}); } };
  el('bell-read').onclick = async () => { try { await api('/api/finance', { action: 'read-notifications' }); await load(); } catch (e) { el('status').textContent = e.message; } };
  document.addEventListener('click', e => { const p = el('bell-panel'); if (!p.hidden && !p.contains(e.target) && !el('bell').contains(e.target)) p.hidden = true; });
  window.addEventListener('mirazh:open', e => {
    api = e.detail.api;
    if (!e.detail.database) { el('bell').hidden = true; return; }
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    load().catch(() => {});
    clearInterval(timer); timer = setInterval(() => load().catch(() => {}), 30000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load().catch(() => {}); });
  }, { once: true });
})();
