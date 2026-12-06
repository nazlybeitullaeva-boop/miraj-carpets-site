/* KILIM CRM — One-Time Setup Links, Dark/Light Theme, and AI Control Center */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // 1. Light / Dark Theme Toggle
  function applyTheme(t) {
    document.documentElement.dataset.theme = t === 'dark' ? 'dark' : 'light';
    try { localStorage.setItem('kilim-theme', document.documentElement.dataset.theme); } catch {}
    const btn = $('crm-theme-toggle');
    if (btn) btn.textContent = document.documentElement.dataset.theme === 'dark' ? 'Светлая тема' : 'Тёмная тема';
  }
  const savedTheme = (() => { try { return localStorage.getItem('kilim-theme'); } catch { return null; } })();
  applyTheme(savedTheme || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  $('crm-theme-toggle')?.addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

  async function api(path, body) {
    const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' };
    try {
      const k = sessionStorage.getItem('mirazh-owner-key');
      if (k) headers['x-mirazh-key'] = k;
      const ses = localStorage.getItem('mirazh-session');
      if (ses) headers['X-Mirazh-Session'] = ses;
    } catch {}
    const r = await fetch(path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      headers,
      body: body ? JSON.stringify(body) : undefined
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Ошибка запроса (' + r.status + ')');
    if (d && typeof d.session === 'string') { try { localStorage.setItem('mirazh-session', d.session); } catch {} }
    return d;
  }

  // 2A. Instant 1-Click Magic Sign-In (?enter=<token>)
  const enterToken = new URLSearchParams(location.search).get('enter');
  if (enterToken) {
    if ($('login')) $('login').hidden = true;
    if ($('status')) $('status').textContent = 'Выполняем защищённый вход в CRM…';
    api('/api/auth', { action: 'magic-login', token: enterToken })
      .then(() => { history.replaceState(null, '', '/owner.html'); location.reload(); })
      .catch(err => {
        if ($('login')) $('login').hidden = false;
        if ($('status')) $('status').textContent = err.message || 'Ссылка входа недействительна или уже использована.';
      });
  }

  // 2B. One-Time Password Setup Flow (?setup=<token>)
  const setupToken = new URLSearchParams(location.search).get('setup');
  if (setupToken) {
    const box = $('setup-box'), loginBox = $('login');
    if (box && loginBox) {
      loginBox.hidden = true;
      box.hidden = false;
      fetch('/api/auth?setup=' + encodeURIComponent(setupToken), { headers: { 'X-Requested-With': 'Mirazh' } })
        .then(r => r.json())
        .then(d => {
          if (!d.valid) {
            $('setup-info').textContent = d.error || 'Ссылка активации недействительна или истекла.';
            $('setup-form').hidden = true;
            return;
          }
          const roleLabel = d.role === 'developer' ? 'Разработчик (Developer)' : 'Владелец (Owner)';
          $('setup-info').textContent = 'Аккаунт: ' + d.username + ' · ' + roleLabel + '. Задайте личный пароль (от 12 символов).';
        })
        .catch(() => { $('setup-info').textContent = 'Не удалось проверить ссылку активации.'; });

      $('setup-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        const p1 = $('setup-p1').value, p2 = $('setup-p2').value;
        if (p1.length < 12) { $('setup-err').textContent = 'Пароль должен быть не короче 12 символов.'; return; }
        if (p1 !== p2) { $('setup-err').textContent = 'Пароли не совпадают.'; return; }
        $('setup-err').textContent = '';
        const btn = $('setup-submit');
        if (btn) btn.disabled = true;
        try {
          await api('/api/auth', { action: 'setup-password', token: setupToken, newPassword: p1 });
          history.replaceState(null, '', '/owner.html');
          location.reload();
        } catch (err) {
          $('setup-err').textContent = err.message || 'Не удалось установить пароль.';
          if (btn) btn.disabled = false;
        }
      });
    }
  }

  // 3. AI Control Center (Live Dialogs, Manual Takeover, Config, Token Usage & Errors)
  let selectedChat = '';

  async function loadAiConfig() {
    try {
      const { config } = await api('/api/catalog', { action: 'ai-config' });
      if ($('aic-enabled')) $('aic-enabled').checked = config.enabled !== false;
      if ($('aic-primary')) $('aic-primary').value = config.primaryModel || 'gemini-3.8-flash';
      if ($('aic-fallback')) $('aic-fallback').value = config.fallbackModel || 'gemini-3.1-pro';
      if ($('aic-limit')) $('aic-limit').value = String(config.dailyLimit || 400);
    } catch {}
  }

  async function loadAiChats() {
    const list = $('aic-chats');
    if (!list) return;
    try {
      const { chats } = await api('/api/catalog', { action: 'ai-chats' });
      if (!chats || !chats.length) { list.innerHTML = '<p class="note">Диалогов пока нет.</p>'; return; }
      list.innerHTML = chats.map(c => {
        const paused = c.pausedUntil && Number(c.pausedUntil) > Date.now();
        return `<button type="button" class="ai-chat-item ${c.chatKey === selectedChat ? 'on' : ''}" data-ck="${esc(c.chatKey)}">
          <div><strong>${esc(c.channel)}</strong> <small>${esc(c.chatKey)}</small>${paused ? '<span class="ai-badge paused">Вручную</span>' : ''}</div>
          <div class="note" style="margin-top:4px">${esc(c.lastText || '…')}</div>
          <small class="note">${c.msgCount} сообщ. · ${c.lastAt ? new Date(c.lastAt).toLocaleString('ru-RU') : ''}</small>
        </button>`;
      }).join('');
      list.querySelectorAll('[data-ck]').forEach(b => b.addEventListener('click', () => openChat(b.dataset.ck)));
    } catch (e) {
      list.innerHTML = '<p class="error">' + esc(e.message) + '</p>';
    }
  }

  async function openChat(ck) {
    selectedChat = ck;
    document.querySelectorAll('.ai-chat-item').forEach(b => b.classList.toggle('on', b.dataset.ck === ck));
    const log = $('aic-log'), head = $('aic-chat-head');
    if (!log) return;
    log.innerHTML = '<p class="note">Загрузка истории…</p>';
    try {
      const d = await api('/api/catalog', { action: 'ai-chat-history', chatKey: ck });
      const paused = d.state && d.state.pausedUntil && Number(d.state.pausedUntil) > Date.now();
      if (head) head.innerHTML = `<strong>${esc(ck)}</strong>${paused ? '<span class="ai-badge paused">ИИ на паузе (ручное управление)</span>' : '<span class="ai-badge">ИИ активен</span>'}`;
      log.innerHTML = (d.messages || []).map(m => `<div class="ai-msg ${esc(m.role)}"><small class="note">${esc(m.role)} · ${m.created_at ? new Date(m.created_at).toLocaleTimeString('ru-RU') : ''}</small><div>${esc(m.text)}</div></div>`).join('') || '<p class="note">Сообщений нет.</p>';
      log.scrollTop = log.scrollHeight;
      $('aic-takeover-controls')?.removeAttribute('hidden');
    } catch (e) {
      log.innerHTML = '<p class="error">' + esc(e.message) + '</p>';
    }
  }

  async function loadAiErrors() {
    const box = $('aic-errors');
    if (!box) return;
    try {
      const d = await api('/api/catalog', { action: 'ai-errors' });
      const u = d.usage || {};
      const errHtml = (d.errors || []).slice(0, 15).map(e => `<li>${new Date(e.created_at).toLocaleString('ru-RU')} · <b>${esc(e.model)}</b> · ${esc(e.status)} (${e.elapsed_ms || 0} мс)</li>`).join('') || '<li>Ошибок API не зафиксировано</li>';
      const escHtml = (d.escalations || []).slice(0, 15).map(e => `<li>${new Date(e.created_at).toLocaleString('ru-RU')} · <b>${esc(e.channel || '')}</b> [${esc(e.reason || e.topic || '')}]: ${esc(e.question || '')}</li>`).join('') || '<li>Нет неудовлетворённых запросов</li>';
      box.innerHTML = `<div class="stats" style="margin-bottom:12px">
        <div><span class="note">Вызовы (${esc(u.month || '')})</span><strong>${u.calls || 0}</strong></div>
        <div><span class="note">Токены</span><strong>${Number(u.reportedTokens || 0).toLocaleString('ru-RU')}</strong></div>
        <div><span class="note">Кеш-токены</span><strong>${Number(u.cachedTokens || 0).toLocaleString('ru-RU')}</strong></div>
        <div><span class="note">Ошибки API</span><strong>${u.errors || 0}</strong></div>
      </div>
      <div class="grid"><div><h4>Журнал ошибок API</h4><ul>${errHtml}</ul></div><div><h4>Эскалации и сложные запросы</h4><ul>${escHtml}</ul></div></div>`;
    } catch {}
  }

  $('aic-config-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/api/catalog', {
        action: 'ai-config',
        config: {
          enabled: $('aic-enabled').checked,
          primaryModel: $('aic-primary').value.trim(),
          fallbackModel: $('aic-fallback').value.trim(),
          dailyLimit: Number($('aic-limit').value) || 400
        }
      });
      if ($('aic-config-status')) $('aic-config-status').textContent = 'Настройки ИИ сохранены и применены.';
    } catch (err) {
      if ($('aic-config-status')) $('aic-config-status').textContent = err.message;
    }
  });

  $('aic-pause')?.addEventListener('click', async () => {
    if (!selectedChat) return;
    await api('/api/catalog', { action: 'ai-chat-takeover', chatKey: selectedChat, mode: 'pause' });
    openChat(selectedChat); loadAiChats();
  });
  $('aic-resume')?.addEventListener('click', async () => {
    if (!selectedChat) return;
    await api('/api/catalog', { action: 'ai-chat-takeover', chatKey: selectedChat, mode: 'resume' });
    openChat(selectedChat); loadAiChats();
  });
  $('aic-send-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const inp = $('aic-reply-text');
    const txt = (inp?.value || '').trim();
    if (!selectedChat || !txt) return;
    await api('/api/catalog', { action: 'ai-chat-takeover', chatKey: selectedChat, mode: 'pause', text: txt });
    inp.value = '';
    openChat(selectedChat); loadAiChats();
  });
  $('aic-refresh')?.addEventListener('click', () => { loadAiConfig(); loadAiChats(); loadAiErrors(); });

  // 4. Auto-load AI Control Center once workspace becomes visible (user authenticated)
  const ws = $('workspace');
  if (ws) {
    let loaded = false;
    const maybeLoad = () => {
      if (!ws.hidden && !loaded) {
        loaded = true;
        $('ai-control')?.removeAttribute('hidden');
        loadAiConfig(); loadAiChats(); loadAiErrors();
      }
    };
    new MutationObserver(maybeLoad).observe(ws, { attributes: true, attributeFilter: ['hidden'] });
    maybeLoad();
  }
})();
