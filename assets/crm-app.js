/* KILIM CRM — Premium Business Workspace (Quiet Luxury × Safi Cake Atelier Architecture)
   100% connected to live PostgreSQL APIs: /api/auth, /api/workspace, /api/catalog, /api/finance, /api/drafts, /api/assistant, /api/passkeys.
   Zero mock data. Preserves Developer & Owner auth, one-time links, and all existing backend functionality. */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rub = n => (n === null || n === undefined || Number.isNaN(Number(n))) ? '—' : Math.round(Number(n)).toLocaleString('ru-RU') + ' ₽';
  const kop = n => rub((Number(n) || 0) / 100);
  const fmtDate = d => d ? new Date(d).toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  const SESSION_KEY = 'mirazh-session';

  const st = {
    user: null,
    database: false,
    ownerKey: '',
    tab: 'home',
    aiTab: 'overview',
    catTab: 'active',
    ordersView: 'kanban',
    orderSearch: '',
    selectedChat: '',
    catalog: [],
    archived: [],
    pricing: {},
    stock: {},
    leads: [],
    orders: [],
    customers: [],
    chats: [],
    aiStats: null,
    aiUsage: null,
    aiConfig: null,
    aiErrors: null,
    salesRules: null,
    kb: [],
    finance: null,
    notices: [],
    unreadNotices: 0,
    integrations: null,
    feedback: [],
    drafts: {},
    publications: {},
    history: [],
    users: [],
    dirty: false
  };

  function icons() { try { if (window.lucide) window.lucide.createIcons(); } catch {} }

  function toast(msg) {
    const el = $('crm-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function openSheet(title, html) {
    $('sheet-title').textContent = title;
    $('sheet-body').innerHTML = html;
    $('crm-sheet').classList.remove('hidden');
    icons();
  }
  function closeSheet() {
    $('crm-sheet').classList.add('hidden');
    $('sheet-body').innerHTML = '';
  }
  $('sheet-close')?.addEventListener('click', closeSheet);
  $('crm-sheet')?.addEventListener('click', e => { if (e.target === $('crm-sheet')) closeSheet(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

  // Theme management
  function applyTheme(t) {
    const mode = t === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = mode;
    try { localStorage.setItem('kilim-theme', mode); } catch {}
    const lbl = mode === 'dark' ? 'Светлая' : 'Тёмная';
    if ($('rail-theme')) $('rail-theme').textContent = lbl;
    if ($('auth-theme-btn')) $('auth-theme-btn').textContent = lbl;
  }
  applyTheme(document.documentElement.dataset.theme || 'light');
  ['rail-theme', 'mob-theme', 'auth-theme-btn'].forEach(id => {
    $(id)?.addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  });

  // Session & API helper
  const getSes = () => { try { return localStorage.getItem(SESSION_KEY) || ''; } catch { return ''; } };
  const setSes = v => { try { if (v) localStorage.setItem(SESSION_KEY, v); else localStorage.removeItem(SESSION_KEY); } catch {} };

  async function api(url, body) {
    const ses = getSes();
    const headers = { 'X-Requested-With': 'Mirazh' };
    if (st.ownerKey) headers['Authorization'] = 'Bearer ' + st.ownerKey;
    if (ses) headers['X-Mirazh-Session'] = ses;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(url, {
      method: body !== undefined ? 'POST' : 'GET',
      credentials: 'same-origin',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && ses && !st.ownerKey) setSes('');
    if (!r.ok) throw new Error(d.error || 'Ошибка запроса (' + r.status + ')');
    if (d && typeof d.session === 'string') setSes(d.session);
    return d;
  }

  // ==================== AUTH & ONE-TIME LINKS ====================
  async function initAuth() {
    const params = new URLSearchParams(location.search);
    const enterTok = params.get('enter');
    const setupTok = params.get('setup');

    if (enterTok) {
      $('login-card').classList.add('hidden');
      $('setup-card').classList.remove('hidden');
      $('setup-form').classList.add('hidden');
      $('setup-info').textContent = 'Выполняем защищённый вход в CRM…';
      try {
        await api('/api/auth', { action: 'magic-login', token: enterTok });
        history.replaceState(null, '', '/owner.html');
        return bootWorkspace();
      } catch (e) {
        $('setup-card').classList.add('hidden');
        $('login-card').classList.remove('hidden');
        $('login-err').textContent = e.message;
      }
    }

    if (setupTok) {
      $('login-card').classList.add('hidden');
      $('setup-card').classList.remove('hidden');
      try {
        const d = await api('/api/auth?setup=' + encodeURIComponent(setupTok));
        if (!d.valid) {
          $('setup-info').textContent = d.error || 'Ссылка устарела или уже использована.';
          $('setup-form').classList.add('hidden');
        } else {
          const roleLbl = d.role === 'developer' ? 'Разработчик (Developer)' : 'Владелец (Owner)';
          $('setup-info').textContent = `Аккаунт: ${d.username} · ${roleLbl}`;
          $('setup-form').onsubmit = async e => {
            e.preventDefault();
            const p1 = $('setup-p1').value, p2 = $('setup-p2').value;
            if (p1.length < 12) { $('setup-err').textContent = 'Минимум 12 символов.'; return; }
            if (p1 !== p2) { $('setup-err').textContent = 'Пароли не совпадают.'; return; }
            $('setup-submit').disabled = true;
            try {
              await api('/api/auth', { action: 'setup-password', token: setupTok, newPassword: p1 });
              history.replaceState(null, '', '/owner.html');
              await bootWorkspace();
            } catch (err) {
              $('setup-err').textContent = err.message;
              $('setup-submit').disabled = false;
            }
          };
        }
      } catch {
        $('setup-info').textContent = 'Не удалось проверить ссылку.';
      }
      return;
    }

    // Check existing session
    try {
      const d = await api('/api/auth');
      st.database = !!d.database;
      if (d.user) return bootWorkspace();
    } catch {}
    icons();
  }

  $('login-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    $('login-err').textContent = '';
    $('login-submit').disabled = true;
    try {
      await api('/api/auth', { action: 'login', username: $('login-user').value.trim(), password: $('login-pass').value });
      $('login-pass').value = '';
      await bootWorkspace();
    } catch (err) {
      $('login-err').textContent = err.message;
    } finally { $('login-submit').disabled = false; }
  });

  $('key-login-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    st.ownerKey = $('login-key').value.trim();
    try { await bootWorkspace(); }
    catch (err) { st.ownerKey = ''; $('login-err').textContent = err.message; }
  });

  $('passkey-login')?.addEventListener('click', async () => {
    try {
      const o = await api('/api/passkeys', { action: 'login-options' });
      const response = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: o.options });
      await api('/api/passkeys', { action: 'login-verify', id: o.id, response });
      await bootWorkspace();
    } catch (e) { $('login-err').textContent = e.name === 'NotAllowedError' ? 'Вход отменён.' : e.message; }
  });

  $('rail-logout')?.addEventListener('click', async () => {
    try { await api('/api/auth', { action: 'logout' }); } catch {}
    setSes(''); st.ownerKey = ''; location.reload();
  });

  // ==================== BOOT & DATA LOADERS ====================
  async function bootWorkspace() {
    const auth = await api('/api/auth');
    st.database = !!auth.database;
    st.user = auth.user || (st.ownerKey ? { username: 'Владелец', role: 'owner', bootstrap: true } : null);
    if (!st.user) throw new Error('Войдите в кабинет');

    $('auth-view').classList.add('hidden');
    $('crm-shell').classList.remove('hidden');
    $('rail-username').textContent = st.user.username;
    $('rail-role').textContent = ({ owner: 'Владелец · Owner', developer: 'Разработчик · Developer', editor: 'Редактор', viewer: 'Наблюдатель' })[st.user.role] || st.user.role;

    const hashTab = location.hash.replace('#/', '').trim();
    const validTabs = ['home', 'orders', 'clients', 'chats', 'catalog', 'finance', 'analytics', 'ai', 'reviews', 'site', 'settings'];
    st.tab = validTabs.includes(hashTab) ? hashTab : 'home';

    renderNavState();
    $('crm-main').innerHTML = '<div class="stack"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>';
    icons();

    await loadCoreData();
    renderCurrent();
  }

  async function loadCoreData() {
    const safe = p => p.catch(() => null);
    const [catRes, archRes, pubRes, leadsRes, finRes, ordersRes, custRes, chatsRes, aiStatsRes, aiUsageRes, aiCfgRes, aiErrRes, intgRes, noticeRes] = await Promise.all([
      safe(fetch('/data/catalog.json').then(r => r.json())),
      safe(fetch('/data/archived-milano.json').then(r => r.ok ? r.json() : [])),
      safe(api('/api/catalog')),
      safe(api('/api/catalog', { action: 'leads', status: 'all' })),
      safe(api('/api/finance')),
      safe(api('/api/finance?view=orders')),
      safe(api('/api/catalog', { action: 'customers', q: '' })),
      safe(api('/api/catalog', { action: 'ai-chats' })),
      safe(api('/api/catalog', { action: 'ai-stats' })),
      safe(api('/api/catalog', { action: 'ai-usage' })),
      safe(api('/api/catalog', { action: 'ai-config' })),
      safe(api('/api/catalog', { action: 'ai-errors' })),
      safe(api('/api/catalog', { action: 'integrations' })),
      safe(api('/api/finance?view=notifications'))
    ]);

    if (Array.isArray(catRes)) st.catalog = catRes;
    if (Array.isArray(archRes)) st.archived = archRes;
    if (pubRes) { st.pricing = pubRes.pricing || {}; st.stock = pubRes.stock || {}; }
    if (leadsRes) st.leads = leadsRes.leads || leadsRes.rows || [];
    if (finRes) st.finance = finRes;
    if (ordersRes) st.orders = ordersRes.orders || [];
    if (custRes) st.customers = custRes.customers || [];
    if (chatsRes) st.chats = chatsRes.chats || [];
    if (aiStatsRes) st.aiStats = aiStatsRes;
    if (aiUsageRes) st.aiUsage = aiUsageRes;
    if (aiCfgRes) st.aiConfig = aiCfgRes.config || null;
    if (aiErrRes) st.aiErrors = aiErrRes;
    if (intgRes) st.integrations = intgRes;
    if (noticeRes) {
      st.notices = noticeRes.notifications || [];
      st.unreadNotices = Number(noticeRes.unread || 0);
    }

    // Update notification & new-orders badges
    const newLeads = st.leads.filter(l => l.status === 'new').length;
    const pill = $('nav-orders-pill');
    if (pill) { pill.textContent = String(newLeads); pill.classList.toggle('hidden', !newLeads); }
    ['rail-bell-badge', 'mob-bell-badge'].forEach(id => {
      const b = $(id);
      if (b) { b.textContent = String(st.unreadNotices); b.classList.toggle('hidden', !st.unreadNotices); }
    });
  }

  // ==================== NAVIGATION ====================
  function go(tab) {
    if (st.dirty && !confirm('Есть несохранённые изменения. Перейти без сохранения?')) return;
    st.dirty = false;
    st.tab = tab;
    history.replaceState(null, '', '#/' + tab);
    renderNavState();
    renderCurrent();
    window.scrollTo(0, 0);
  }
  function renderNavState() {
    document.querySelectorAll('[data-nav]').forEach(b => {
      if (b.dataset.nav === st.tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }
  document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => go(b.dataset.nav)));
  window.addEventListener('beforeunload', e => { if (st.dirty) { e.preventDefault(); e.returnValue = ''; } });

  function openMobileMenu() {
    const items = [
      ['home', 'Главная'], ['orders', 'Заказы'], ['clients', 'Клиенты'], ['chats', 'Переписки'],
      ['catalog', 'Каталог и склад'], ['waiting', 'Ожидают поступления'], ['finance', 'Финансы'], ['infra', 'Инфраструктура'], ['analytics', 'Аналитика'],
      ['ai', 'AI-ассистент'], ['reviews', 'Отзывы'], ['site', 'Управление сайтом'], ['settings', 'Настройки']
    ];
    openSheet('Разделы CRM', `<div class="grid-2" style="gap:8px">${items.map(([k, l]) => `<button class="btn ${k === st.tab ? '' : 'ghost'} full" data-mob-go="${k}">${l}</button>`).join('')}</div><div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line)" class="row-between"><a href="/" class="muted">← В магазин</a><button class="btn sm danger" id="mob-logout-btn">Выйти</button></div>`);
    document.querySelectorAll('[data-mob-go]').forEach(b => b.addEventListener('click', () => { closeSheet(); go(b.dataset.mobGo); }));
    $('mob-logout-btn')?.addEventListener('click', () => $('rail-logout')?.click());
  }
  $('mob-menu')?.addEventListener('click', openMobileMenu);
  $('mob-more-btn')?.addEventListener('click', openMobileMenu);

  // Notifications drawer
  function openNotices() {
    const rows = st.notices.slice(0, 40).map(n => `<div class="list-row"><div><b>${esc(n.title)}</b><div class="muted">${esc(n.body)}</div><small class="muted">${fmtDate(n.created_at)}</small></div>${n.read_at ? '' : '<span class="badge bad">Новое</span>'}</div>`).join('') || '<div class="empty-state"><strong>Уведомлений нет</strong><p>Новые заказы, оплаты и эскалации появятся здесь.</p></div>';
    openSheet('Уведомления', `<div class="row-between" style="margin-bottom:12px"><span class="muted">Непрочитанных: ${st.unreadNotices}</span><button class="btn sm ghost" id="mark-all-read">Отметить прочитанными</button></div>${rows}`);
    $('mark-all-read')?.addEventListener('click', async () => {
      try { await api('/api/finance', { action: 'read-notifications' }); st.unreadNotices = 0; st.notices.forEach(n => n.read_at = n.read_at || new Date().toISOString()); closeSheet(); toast('Уведомления прочитаны'); loadCoreData(); } catch (e) { toast(e.message); }
    });
  }
  $('rail-bell')?.addEventListener('click', openNotices);
  $('mob-bell')?.addEventListener('click', openNotices);

  // ==================== HELPERS FOR UNIFIED ORDERS & PHOTOS ====================
  const carpetById = id => st.catalog.find(p => p.id === id || p.sku === id) || null;
  const carpetThumb = p => {
    const ph = p && (p.photos || []).find(x => x && x.src && !x.src.includes('photo-unavailable'));
    if (!ph) return '/assets/logo-48.webp';
    return /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(ph.src) ? '/api/product?img=' + encodeURIComponent(ph.src) + '&w=160' : ph.src;
  };

  function mapLeadToKanbanStage(l) {
    const s = String(l.status || 'new');
    if (s === 'new') return l.kind === 'ask' ? 'consult' : 'new';
    if (s === 'in_work') return l.paid ? 'prep' : 'confirm';
    if (s === 'awaiting_payment') return 'payment';
    if (s === 'paid') return 'paid';
    if (s === 'shipping' || s === 'delivery') return 'delivery';
    if (s === 'done') return 'done';
    if (s === 'canceled') return 'archive';
    return 'new';
  }

  function unifiedOrders() {
    const list = [];
    for (const l of st.leads) {
      const det = l.details || {};
      const item0 = (det.items && det.items[0]) || {};
      const p = carpetById(item0.productId || item0.id || det.productId);
      list.push({
        uid: 'lead:' + l.id,
        rawId: l.id,
        source: 'lead',
        number: l.number || l.id.slice(0, 8),
        stage: mapLeadToKanbanStage(l),
        rawStatus: l.status || 'new',
        title: item0.name || det.productName || (l.kind === 'ask' ? 'Консультация / вопрос' : 'Заявка с сайта'),
        size: item0.size || det.size || '',
        total: Number(l.total || det.total || 0),
        customer: l.name || l.phone || 'Покупатель',
        phone: l.phone || '',
        channel: l.channel || 'site',
        payment: l.paid ? 'Оплачен' : 'Ожидает',
        delivery: det.delivery || det.region || 'Уточняется',
        photo: carpetThumb(p),
        createdAt: l.created_at,
        comment: l.comment || det.comment || '',
        raw: l
      });
    }
    for (const o of st.orders) {
      const stageMap = { draft: 'confirm', pending: 'payment', awaiting_payment: 'payment', paid: 'paid', succeeded: 'paid', shipped: 'delivery', delivered: 'done', done: 'done', canceled: 'archive', refunded: 'archive' };
      list.push({
        uid: 'ord:' + o.id,
        rawId: o.id,
        source: 'finance',
        number: o.number || o.id.slice(0, 8),
        stage: stageMap[o.status] || 'payment',
        rawStatus: o.status,
        title: o.description || 'Платёжный заказ №' + (o.number || ''),
        size: '',
        total: Math.round((Number(o.amount || 0)) / 100),
        customer: o.customer_phone || o.customer_email || 'Клиент',
        phone: o.customer_phone || '',
        channel: 'ЮKassa',
        payment: o.status === 'paid' || o.status === 'succeeded' ? 'Оплачен' : o.status,
        delivery: 'По заказу',
        photo: '/assets/logo-48.webp',
        createdAt: o.created_at,
        comment: o.description || '',
        raw: o
      });
    }
    return list.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  }

  // ==================== 1. HOME (OWNER DASHBOARD) ====================
  function renderHome() {
    const an = (st.finance && st.finance.analytics) || {};
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер';
    const who = st.user.username === 'kemal' ? 'Кемал' : st.user.username;
    const newOrders = st.leads.filter(l => l.status === 'new').length;
    const attention = st.leads.filter(l => l.status === 'new' || l.status === 'in_work').slice(0, 6);
    const aiTotal = st.aiStats ? (st.aiStats.total || 0) : 0;
    const aiConv = st.aiStats && st.aiStats.conversion ? st.aiStats.conversion : null;
    const convPct = aiConv && aiConv.chats ? Math.round((aiConv.orders / aiConv.chats) * 100) + '%' : '—';

    // Popular collections from real leads/views
    const colCounts = {};
    for (const l of st.leads) {
      const items = (l.details && l.details.items) || [];
      for (const it of items) {
        const name = it.name || it.collection || 'Ковёр';
        colCounts[name] = (colCounts[name] || 0) + 1;
      }
    }
    const popular = Object.entries(colCounts).sort((a, b) => b[1] - a[1]).slice(0, 5);

    // 7-day real leads/orders activity bar chart
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000);
      const iso = d.toISOString().slice(0, 10);
      const cnt = st.leads.filter(l => String(l.created_at || '').startsWith(iso)).length + st.orders.filter(o => String(o.created_at || '').startsWith(iso)).length;
      days.push({ label: d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' }), cnt });
    }
    const maxDay = Math.max(1, ...days.map(x => x.cnt));

    const intg = st.integrations || {};
    const aiLogs = (st.aiErrors && st.aiErrors.escalations || []).slice(0, 5);

    $('crm-main').innerHTML = `
      <div class="page-head">
        <div>
          <h1>${greet}, ${esc(who)}</h1>
          <p>${new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · Сводка бизнеса KILIM</p>
        </div>
        <div class="page-actions">
          <button class="btn ghost" id="home-refresh"><i data-lucide="refresh-cw" style="width:15px;height:15px"></i>Обновить</button>
          <button class="btn" data-go="orders"><i data-lucide="kanban" style="width:15px;height:15px"></i>Заказы</button>
        </div>
      </div>

      <div class="stack">
        <div class="kpi-grid">
          <button class="kpi-card" data-go="finance"><span class="kpi-ico"><i data-lucide="wallet" style="width:18px;height:18px"></i></span><div><small>Выручка (период)</small><strong>${kop(an.gross)}</strong><em>Чистая: ${kop(an.net)}</em></div></button>
          <button class="kpi-card" data-go="orders"><span class="kpi-ico"><i data-lucide="shopping-bag" style="width:18px;height:18px"></i></span><div><small>Новые заказы</small><strong>${newOrders}</strong><em>Всего заявок: ${st.leads.length}</em></div></button>
          <button class="kpi-card" data-go="clients"><span class="kpi-ico"><i data-lucide="users" style="width:18px;height:18px"></i></span><div><small>Клиенты в базе</small><strong>${st.customers.length}</strong><em>Активных диалогов: ${st.chats.length}</em></div></button>
          <button class="kpi-card" data-go="finance"><span class="kpi-ico"><i data-lucide="receipt" style="width:18px;height:18px"></i></span><div><small>Средний чек</small><strong>${an.successCount ? kop(an.averageCheck) : '—'}</strong><em>Оплат: ${an.successCount || 0}</em></div></button>
          <button class="kpi-card" data-go="ai"><span class="kpi-ico"><i data-lucide="sparkles" style="width:18px;height:18px"></i></span><div><small>Конверсия ИИ</small><strong>${convPct}</strong><em>Консультаций: ${aiTotal}</em></div></button>
        </div>

        <div class="grid-2">
          <section class="panel">
            <div class="panel-head"><h2>Требуют внимания</h2><button class="btn sm ghost" data-go="orders">Все заказы</button></div>
            ${attention.length ? attention.map(l => `<div class="list-row"><div><b>${esc(l.number || 'Заявка')} · ${esc(l.name || l.phone || 'Покупатель')}</b><div class="muted">${esc(l.comment || l.kind || '')} · ${fmtDate(l.created_at)}</div></div><span class="badge ${l.status === 'new' ? 'bad' : 'warn'}">${l.status === 'new' ? 'Новая' : 'В работе'}</span></div>`).join('') : '<div class="empty-state"><strong>Срочных обращений нет</strong><p>Все новые заявки и обращения обработаны.</p></div>'}
          </section>

          <section class="panel">
            <div class="panel-head"><h2>Динамика заявок (7 дней)</h2><button class="btn sm ghost" data-go="analytics">Аналитика</button></div>
            <div class="bar-chart">${days.map(d => `<div class="bar-col"><b>${d.cnt || ''}</b><i style="height:${Math.max(6, Math.round((d.cnt / maxDay) * 100))}%"></i><small>${d.label}</small></div>`).join('')}</div>
          </section>
        </div>

        <div class="grid-3">
          <section class="panel">
            <div class="panel-head"><h3>Популярные товары</h3></div>
            ${popular.length ? popular.map(([n, c]) => `<div class="list-row"><span>${esc(n)}</span><span class="badge gold">${c}</span></div>`).join('') : '<p class="muted">Данные накопятся по мере новых заявок и заказов.</p>'}
          </section>

          <section class="panel">
            <div class="panel-head"><h3>Действия AI-ассистента</h3><button class="btn sm ghost" data-go="ai">Центр ИИ</button></div>
            ${aiLogs.length ? aiLogs.map(x => `<div class="list-row"><div><b>${esc(x.channel || 'Чат')}</b><div class="muted">${esc(String(x.question || '').slice(0, 72))}</div></div><span class="badge warn">${esc(x.reason || x.topic || 'ИИ')}</span></div>`).join('') : '<p class="muted">Эскалаций и проблемных диалогов нет.</p>'}
          </section>

          <section class="panel">
            <div class="panel-head"><h3>Состояние интеграций</h3><button class="btn sm ghost" data-go="settings">Настройки</button></div>
            <div class="list-row"><span>PostgreSQL CRM</span><span class="badge ok">Активна</span></div>
            <div class="list-row"><span>Telegram Bot / Business</span><span class="badge ${intg.telegram && intg.telegram.connected ? 'ok' : 'warn'}">${intg.telegram && intg.telegram.connected ? 'Подключён' : 'Проверить'}</span></div>
            <div class="list-row"><span>AI-примерка (gpt-image-2)</span><span class="badge ok">Работает</span></div>
            <div class="list-row"><span>Текстовый LLM API</span><span class="badge ${intg.ai && intg.ai.configured ? 'warn' : 'bad'}">${esc((intg.ai && intg.ai.model) || 'Не настроен')}</span></div>
            <div class="list-row"><span>Каталог на витрине</span><span class="badge ok">${st.catalog.filter(p => (p.photos || []).some(x => x && x.src && !x.src.includes('photo-unavailable'))).length} моделей</span></div>
          </section>
        </div>
      </div>
    `;
    $('home-refresh')?.addEventListener('click', async () => { toast('Обновляем данные…'); await loadCoreData(); renderHome(); });
    document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
    icons();
  }

  // ==================== 2. ORDERS (9-STAGE KANBAN BOARD) ====================
  const LANES = [
    ['new', 'Новые'],
    ['consult', 'Консультация'],
    ['confirm', 'Ожидают подтверждения'],
    ['payment', 'Ожидают оплаты'],
    ['paid', 'Оплачены'],
    ['prep', 'Подготовка к отправке'],
    ['delivery', 'Доставка'],
    ['done', 'Завершены'],
    ['archive', 'Архив']
  ];

  function openOrderSheet(o) {
    const statusOpts = [
      ['new', 'Новый'], ['in_work', 'В работе / Подтверждение'], ['done', 'Завершён'], ['canceled', 'Отменён / Архив']
    ];
    openSheet(`Заказ ${o.number}`, `
      <div class="stack">
        <div class="row" style="align-items:flex-start">
          <img src="${esc(o.photo)}" alt="" style="width:84px;height:100px;object-fit:cover;border-radius:8px;background:var(--cream)">
          <div style="flex:1;min-width:0">
            <h3>${esc(o.title)}</h3>
            <p class="muted" style="margin-top:4px">${o.size ? 'Размер: ' + esc(o.size) + ' · ' : ''}Канал: ${esc(o.channel)}</p>
            <strong style="display:block;font:600 28px var(--f-display);margin-top:6px">${o.total ? rub(o.total) : 'По согласованию'}</strong>
          </div>
        </div>
        <div class="grid-2">
          <div class="panel" style="padding:12px"><small class="muted">Клиент</small><div><b>${esc(o.customer)}</b></div><div class="muted">${esc(o.phone || 'Телефон не указан')}</div></div>
          <div class="panel" style="padding:12px"><small class="muted">Оплата и доставка</small><div><span class="badge ok">${esc(o.payment)}</span></div><div class="muted" style="margin-top:4px">${esc(o.delivery)}</div></div>
        </div>
        ${o.comment ? `<div class="panel" style="padding:12px"><small class="muted">Комментарий</small><p style="margin-top:4px">${esc(o.comment)}</p></div>` : ''}
        ${o.source === 'lead' ? `
          <form id="ord-status-form" class="row">
            <select id="ord-new-status" class="input" style="flex:1">${statusOpts.map(([k, l]) => `<option value="${k}" ${o.rawStatus === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <label class="check-row"><input id="ord-notify" type="checkbox"> Уведомить клиента</label>
            <button class="btn" type="submit">Сохранить статус</button>
          </form>
        ` : ''}
      </div>
    `);
    $('ord-status-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await api('/api/catalog', { action: 'lead-status', id: o.rawId, status: $('ord-new-status').value, notify: $('ord-notify').checked });
        toast('Статус заказа обновлён');
        closeSheet();
        await loadCoreData();
        renderOrders();
      } catch (err) { toast(err.message); }
    });
  }

  function renderOrders() {
    const all = unifiedOrders();
    const q = st.orderSearch.trim().toLowerCase();
    const shown = q ? all.filter(o => `${o.number} ${o.title} ${o.customer} ${o.phone} ${o.comment}`.toLowerCase().includes(q)) : all;

    $('crm-main').innerHTML = `
      <div class="page-head">
        <div><h1>Заказы</h1><p>Визуальная доска продаж — ${all.length} записей из PostgreSQL</p></div>
        <div class="page-actions">
          <input id="ord-search" class="input" type="search" placeholder="Поиск по номеру, клиенту, ковру…" value="${esc(st.orderSearch)}" style="width:240px">
          <button class="btn ghost" id="ord-toggle-view">${st.ordersView === 'kanban' ? 'Список' : 'Kanban'}</button>
        </div>
      </div>
      ${st.ordersView === 'kanban' ? `
        <div class="kanban-board">
          ${LANES.map(([key, label]) => {
            const lane = shown.filter(o => o.stage === key);
            return `<section class="kanban-lane">
              <div class="kanban-lane-head"><h3>${label}</h3><span>${lane.length}</span></div>
              ${lane.length ? lane.slice(0, 20).map(o => `
                <button class="order-card" data-open-ord="${esc(o.uid)}">
                  <img class="order-thumb" src="${esc(o.photo)}" alt="" loading="lazy">
                  <div class="order-card-body">
                    <b>${esc(o.title)}</b>
                    <small>${esc(o.customer)}${o.size ? ' · ' + esc(o.size) : ''}</small>
                    <strong>${o.total ? rub(o.total) : 'Уточняется'}</strong>
                  </div>
                  <div class="order-card-foot">
                    <span class="badge ${o.payment === 'Оплачен' ? 'ok' : 'gold'}">${esc(o.payment)}</span>
                    <span class="badge">${esc(o.channel)}</span>
                  </div>
                </button>`).join('') : '<p class="muted" style="padding:8px 2px">Пусто</p>'}
            </section>`;
          }).join('')}
        </div>
      ` : `
        <div class="panel tbl-wrap">
          <table class="crm-tbl">
            <thead><tr><th>Номер</th><th>Товар</th><th>Клиент</th><th>Сумма</th><th>Этап</th><th>Дата</th></tr></thead>
            <tbody>${shown.map(o => `<tr class="clickable" data-open-ord="${esc(o.uid)}"><td><b>${esc(o.number)}</b></td><td>${esc(o.title)}</td><td>${esc(o.customer)}</td><td><b>${o.total ? rub(o.total) : '—'}</b></td><td><span class="badge">${esc(LANES.find(x => x[0] === o.stage)?.[1] || o.stage)}</span></td><td class="muted">${fmtDate(o.createdAt)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Заказов нет</td></tr>'}</tbody>
          </table>
        </div>
      `}
    `;
    $('ord-search')?.addEventListener('input', e => { st.orderSearch = e.target.value; renderOrders(); });
    $('ord-toggle-view')?.addEventListener('click', () => { st.ordersView = st.ordersView === 'kanban' ? 'list' : 'kanban'; renderOrders(); });
    document.querySelectorAll('[data-open-ord]').forEach(el => el.addEventListener('click', () => {
      const o = all.find(x => x.uid === el.dataset.openOrd);
      if (o) openOrderSheet(o);
    }));
    icons();
  }

  // ==================== 3. CLIENTS ====================
  function renderClients() {
    $('crm-main').innerHTML = `
      <div class="page-head">
        <div><h1>Клиенты</h1><p>Единая клиентская база PostgreSQL · ${st.customers.length} контактов</p></div>
        <div class="page-actions"><input id="cli-search" class="input" type="search" placeholder="Имя, телефон или email…" style="width:240px"></div>
      </div>
      <div class="panel tbl-wrap">
        <table class="crm-tbl">
          <thead><tr><th>Клиент</th><th>Телефон / Контакт</th><th>Заявок</th><th>Последняя активность</th></tr></thead>
          <tbody id="cli-tbody"></tbody>
        </table>
      </div>
    `;
    const draw = q => {
      const low = (q || '').toLowerCase();
      const rows = st.customers.filter(c => `${c.name || ''} ${c.phone || ''} ${c.email || ''}`.toLowerCase().includes(low));
      $('cli-tbody').innerHTML = rows.length ? rows.map(c => `<tr class="clickable" data-cid="${esc(c.id)}"><td><b>${esc(c.name || 'Покупатель')}</b></td><td>${esc(c.phone || c.email || '—')}</td><td><span class="badge gold">${c.leads_count || c.orders || 0}</span></td><td class="muted">${fmtDate(c.updated_at || c.created_at)}</td></tr>`).join('') : '<tr><td colspan="4" class="muted">Клиенты не найдены</td></tr>';
      document.querySelectorAll('[data-cid]').forEach(tr => tr.addEventListener('click', async () => {
        try {
          const d = await api('/api/catalog', { action: 'customer', id: tr.dataset.cid });
          const c = d.customer || {};
          const evs = (d.events || d.timeline || []).slice(0, 25);
          openSheet(c.name || c.phone || 'Карточка клиента', `
            <div class="stack">
              <div class="grid-2">
                <div class="panel" style="padding:12px"><small class="muted">Контакты</small><div><b>${esc(c.name || '—')}</b></div><div>${esc(c.phone || '—')}</div><div class="muted">${esc(c.email || '')}</div></div>
                <div class="panel" style="padding:12px"><small class="muted">Заметки</small><form id="cli-note-form" class="row" style="margin-top:6px"><input id="cli-note-txt" class="input" placeholder="Персональные условия / заметка…" style="flex:1"><button class="btn sm" type="submit">Сохранить</button></form></div>
              </div>
              <div><h3>История событий и заказов</h3>${evs.length ? evs.map(e => `<div class="list-row"><div><b>${esc(e.title || e.kind || 'Событие')}</b><div class="muted">${esc(e.text || e.detail || '')}</div></div><small class="muted">${fmtDate(e.at || e.created_at)}</small></div>`).join('') : '<p class="muted" style="margin-top:8px">Событий пока нет.</p>'}</div>
            </div>
          `);
          $('cli-note-form')?.addEventListener('submit', async ev => {
            ev.preventDefault();
            const txt = $('cli-note-txt').value.trim();
            if (!txt) return;
            await api('/api/catalog', { action: 'customer-note', customerId: c.id, text: txt });
            toast('Заметка сохранена'); closeSheet();
          });
        } catch (err) { toast(err.message); }
      }));
    };
    draw('');
    $('cli-search')?.addEventListener('input', e => draw(e.target.value));
    icons();
  }

  // ==================== 4. CHATS (3-COLUMN INBOX + MANUAL TAKEOVER) ====================
  function renderChats() {
    if (!st.selectedChat && st.chats.length) st.selectedChat = st.chats[0].chatKey;
    $('crm-main').innerHTML = `
      <div class="page-head">
        <div><h1>Переписки</h1><p>Единый центр диалогов: Сайт, Telegram и Telegram Business</p></div>
        <div class="page-actions"><button class="btn ghost" id="ch-refresh"><i data-lucide="refresh-cw" style="width:15px;height:15px"></i>Обновить</button></div>
      </div>
      <div class="inbox-grid">
        <section class="panel" style="padding:12px">
          <div class="panel-head" style="margin-bottom:10px"><h3>Диалоги (${st.chats.length})</h3></div>
          <div class="chat-list" id="ch-list">
            ${st.chats.length ? st.chats.map(c => {
              const paused = c.pausedUntil && Number(c.pausedUntil) > Date.now();
              return `<button class="chat-item ${c.chatKey === st.selectedChat ? 'on' : ''}" data-open-chat="${esc(c.chatKey)}">
                <div class="row-between"><b>${esc(c.channel)}</b>${paused ? '<span class="badge bad">Вручную</span>' : '<span class="badge ok">ИИ</span>'}</div>
                <div class="muted" style="margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.lastText || '…')}</div>
                <small class="muted">${c.msgCount} сообщ. · ${fmtDate(c.lastAt)}</small>
              </button>`;
            }).join('') : '<div class="empty-state"><strong>Диалогов пока нет</strong><p>Новые обращения из чата сайта и Telegram появятся здесь.</p></div>'}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><div id="ch-head"><h3>Выберите диалог</h3></div><div class="row" id="ch-takeover-btns"></div></div>
          <div class="chat-messages" id="ch-msgs"><p class="muted">История переписки появится здесь.</p></div>
          <form id="ch-reply-form" class="row" style="margin-top:12px">
            <input id="ch-reply-input" class="input" placeholder="Ответить покупателю вручную…" maxlength="2000" style="flex:1">
            <button class="btn" type="submit">Отправить</button>
          </form>
        </section>

        <section class="panel inbox-right" id="ch-side">
          <h3>Сведения о клиенте</h3>
          <p class="muted" style="margin-top:8px">Выберите диалог, чтобы увидеть предпочтения, показанные товары и состояние ИИ.</p>
        </section>
      </div>
    `;

    async function loadChat(ck) {
      if (!ck) return;
      st.selectedChat = ck;
      document.querySelectorAll('[data-open-chat]').forEach(b => b.classList.toggle('on', b.dataset.openChat === ck));
      $('ch-msgs').innerHTML = '<div class="skeleton"></div>';
      try {
        const d = await api('/api/catalog', { action: 'ai-chat-history', chatKey: ck });
        const paused = d.state && d.state.pausedUntil && Number(d.state.pausedUntil) > Date.now();
        $('ch-head').innerHTML = `<h3>${esc(ck)}</h3><span class="badge ${paused ? 'bad' : 'ok'}">${paused ? 'Ручное управление (ИИ на паузе)' : 'AI-ассистент активен'}</span>`;
        $('ch-takeover-btns').innerHTML = paused
          ? '<button class="btn sm soft" id="ch-resume-btn" type="button">Вернуть ИИ</button>'
          : '<button class="btn sm danger" id="ch-pause-btn" type="button">Перехватить</button>';
        $('ch-msgs').innerHTML = (d.messages || []).map(m => `<div class="chat-bubble ${esc(m.role)}"><small>${esc(m.role)} · ${fmtDate(m.created_at)}</small>${esc(m.text)}</div>`).join('') || '<p class="muted">Сообщений нет.</p>';
        $('ch-msgs').scrollTop = $('ch-msgs').scrollHeight;

        const prefs = (d.state && d.state.prefs) || {};
        const shown = (d.state && d.state.shown) || [];
        $('ch-side').innerHTML = `
          <h3>Контекст клиента</h3>
          <div class="list-row"><span class="muted">Комната</span><b>${esc(prefs.room || '—')}</b></div>
          <div class="list-row"><span class="muted">Размер</span><b>${esc(prefs.size || '—')}</b></div>
          <div class="list-row"><span class="muted">Бюджет</span><b>${prefs.budget ? rub(prefs.budget) : '—'}</b></div>
          <div class="list-row"><span class="muted">Цвет / стиль</span><b>${esc([prefs.color, prefs.style].filter(Boolean).join(', ') || '—')}</b></div>
          <div style="margin-top:12px"><small class="muted">Показанные модели (${shown.length})</small><div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${shown.slice(0, 8).map(id => `<span class="badge">${esc(id)}</span>`).join('') || '<span class="muted">—</span>'}</div></div>
        `;
        $('ch-pause-btn')?.addEventListener('click', async () => { await api('/api/catalog', { action: 'ai-chat-takeover', chatKey: ck, mode: 'pause' }); toast('Диалог перехвачен вручную'); loadChat(ck); });
        $('ch-resume-btn')?.addEventListener('click', async () => { await api('/api/catalog', { action: 'ai-chat-takeover', chatKey: ck, mode: 'resume' }); toast('Управление возвращено ИИ'); loadChat(ck); });
      } catch (e) { $('ch-msgs').innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
    }

    document.querySelectorAll('[data-open-chat]').forEach(b => b.addEventListener('click', () => loadChat(b.dataset.openChat)));
    $('ch-reply-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      const txt = $('ch-reply-input').value.trim();
      if (!st.selectedChat || !txt) return;
      try {
        await api('/api/catalog', { action: 'ai-chat-takeover', chatKey: st.selectedChat, mode: 'pause', text: txt });
        $('ch-reply-input').value = '';
        toast('Сообщение отправлено');
        loadChat(st.selectedChat);
      } catch (err) { toast(err.message); }
    });
    $('ch-refresh')?.addEventListener('click', async () => { await loadCoreData(); renderChats(); });
    if (st.selectedChat) loadChat(st.selectedChat);
    icons();
  }

  // ==================== 5. CATALOG & WAREHOUSE ====================
  function renderCatalog() {
    const withPhoto = st.catalog.filter(p => (p.photos || []).some(x => x && x.src && !x.src.includes('photo-unavailable')));
    const noPhoto = st.catalog.filter(p => !(p.photos || []).some(x => x && x.src && !x.src.includes('photo-unavailable')));
    const list = st.catTab === 'active' ? withPhoto : st.catTab === 'nophoto' ? noPhoto : st.archived;

    $('crm-main').innerHTML = `
      <div class="page-head">
        <div><h1>Каталог и склад</h1><p>Синхронизация с витриной и AI-ассистентом в реальном времени</p></div>
        <div class="page-actions"><input id="cat-q" class="input" type="search" placeholder="Коллекция, артикул, название…" style="width:240px"></div>
      </div>
      <div class="seg-tabs" role="tablist">
        <button role="tab" aria-selected="${st.catTab === 'active'}" data-ctab="active">На витрине (${withPhoto.length})</button>
        <button role="tab" aria-selected="${st.catTab === 'nophoto'}" data-ctab="nophoto">Без фото / скрыты (${noPhoto.length})</button>
        <button role="tab" aria-selected="${st.catTab === 'archived'}" data-ctab="archived">Архив MILANO (${st.archived.length})</button>
        <button role="tab" aria-selected="${st.catTab === 'prices'}" data-ctab="prices">Цены за м²</button>
      </div>
      <div class="panel tbl-wrap" id="cat-content"></div>
    `;
    document.querySelectorAll('[data-ctab]').forEach(b => b.addEventListener('click', () => { st.catTab = b.dataset.ctab; renderCatalog(); }));

    if (st.catTab === 'prices') {
      const cols = Object.entries((st.pricing && st.pricing.collections) || {}).sort((a, b) => a[0].localeCompare(b[0]));
      $('cat-content').innerHTML = `
        <table class="crm-tbl">
          <thead><tr><th>Коллекция</th><th>Страна</th><th>Цена за м²</th><th></th></tr></thead>
          <tbody>${cols.map(([k, v]) => `<tr><td><b>${esc(k)}</b></td><td>${esc(v.country || '—')}</td><td><input class="input" type="number" min="100" value="${Number(v.pricePerM2 || 0)}" data-price-col="${esc(k)}" style="width:130px"></td><td><button class="btn sm ghost" data-save-price="${esc(k)}">Сохранить</button></td></tr>`).join('')}</tbody>
        </table>`;
      document.querySelectorAll('[data-save-price]').forEach(btn => btn.addEventListener('click', async () => {
        const col = btn.dataset.savePrice;
        const val = Number(document.querySelector(`[data-price-col="${CSS.escape(col)}"]`).value);
        const cur = (st.pricing.collections && st.pricing.collections[col]) || {};
        try {
          await api('/api/catalog', { name: col, value: { ...cur, pricePerM2: val } });
          toast(`Цена ${col} обновлена (${rub(val)}/м²)`);
        } catch (err) { toast(err.message); }
      }));
      return;
    }

    const draw = q => {
      const low = (q || '').toLowerCase();
      const rows = list.filter(p => `${p.name} ${p.collection} ${p.sku} ${p.country}`.toLowerCase().includes(low)).slice(0, 60);
      $('cat-content').innerHTML = `
        <table class="crm-tbl">
          <thead><tr><th>Фото</th><th>Модель / Артикул</th><th>Коллекция</th><th>Размеров</th><th>Статус</th></tr></thead>
          <tbody>${rows.map(p => {
            const ov = st.stock[p.id] || {};
            const hidden = ov.hidden === true;
            return `<tr>
              <td><img class="cat-thumb" src="${esc(carpetThumb(p))}" alt="" loading="lazy"></td>
              <td><b>${esc(p.name)}</b><div class="muted">${esc(p.sku || p.id)} · ${esc(p.country || '')}</div></td>
              <td>${esc(p.collection || '—')}</td>
              <td>${(p.sizes || []).length}</td>
              <td><button class="btn sm ${hidden ? 'danger' : 'ghost'}" data-toggle-hide="${esc(p.id)}">${hidden ? 'Скрыт' : 'На витрине'}</button></td>
            </tr>`;
          }).join('') || '<tr><td colspan="5" class="muted">Ничего не найдено</td></tr>'}</tbody>
        </table>`;
      document.querySelectorAll('[data-toggle-hide]').forEach(btn => btn.addEventListener('click', async () => {
        const id = btn.dataset.toggleHide;
        const cur = st.stock[id] || {};
        try {
          await api('/api/catalog', { action: 'stock-set', productId: id, hidden: !cur.hidden });
          st.stock[id] = { ...cur, hidden: !cur.hidden };
          toast(st.stock[id].hidden ? 'Товар скрыт с витрины' : 'Товар возвращён на витрину');
          draw($('cat-q')?.value || '');
        } catch (err) { toast(err.message); }
      }));
    };
    draw('');
    $('cat-q')?.addEventListener('input', e => draw(e.target.value));
    icons();
  }

  // ==================== 6. FINANCE ====================
  function renderFinance() {
    const an = (st.finance && st.finance.analytics) || {};
    const anomalies = (st.finance && st.finance.anomalies) || [];
    $('crm-main').innerHTML = `
      <div class="page-head">
        <div><h1>Финансы</h1><p>Реальные платежи, выручка, возвраты и операционные расходы</p></div>
        <div class="page-actions">
          <a class="btn ghost" href="/api/finance?view=export" target="_blank">Скачать CSV</a>
          <a class="btn soft" href="/owner-calculator.html" target="_blank">Калькулятор маржи</a>
        </div>
      </div>
      <div class="stack">
        <div class="kpi-grid">
          <div class="kpi-card"><span class="kpi-ico"><i data-lucide="banknote" style="width:18px;height:18px"></i></span><div><small>Валовая выручка</small><strong>${kop(an.gross)}</strong></div></div>
          <div class="kpi-card"><span class="kpi-ico"><i data-lucide="rotate-ccw" style="width:18px;height:18px"></i></span><div><small>Возвраты</small><strong>${kop(an.refunds)}</strong></div></div>
          <div class="kpi-card"><span class="kpi-ico"><i data-lucide="trending-up" style="width:18px;height:18px"></i></span><div><small>Чистая выручка</small><strong>${kop(an.net)}</strong></div></div>
          <div class="kpi-card"><span class="kpi-ico"><i data-lucide="clock" style="width:18px;height:18px"></i></span><div><small>Ожидают оплаты</small><strong>${kop(an.unpaidAmount)}</strong><em>Заказов: ${an.unpaidCount || 0}</em></div></div>
        </div>
        <div class="grid-2">
          <section class="panel">
            <div class="panel-head"><h3>Операционная инфраструктура</h3></div>
            <div class="list-row"><span>VPS (150.241.85.47 · Ubuntu / PostgreSQL / Nginx)</span><span class="badge ok">Активен</span></div>
            <div class="list-row"><span>Домен и SSL (kilim.site)</span><span class="badge ok">До 06.03.2027</span></div>
            <div class="list-row"><span>API-токены ИИ (месяц)</span><b>${Number((st.aiUsage && st.aiUsage.reportedTokens) || 0).toLocaleString('ru-RU')}</b></div>
          </section>
          <section class="panel">
            <div class="panel-head"><h3>Контроль расхождений</h3></div>
            ${anomalies.length ? anomalies.map(a => `<div class="list-row"><span>${esc(a.text)}</span><span class="badge bad">Проверить</span></div>`).join('') : '<div class="empty-state"><strong>Расхождений нет</strong><p>Сверка платежей и заказов в порядке.</p></div>'}
          </section>
        </div>
      </div>
    `;
    icons();
  }

  // ==================== 7. ANALYTICS ====================
  function renderAnalytics() {
    const topics = (st.aiStats && st.aiStats.topics) || {};
    const topicRows = Object.entries(topics).sort((a, b) => b[1] - a[1]);
    const channels = {};
    for (const c of st.chats) channels[c.channel] = (channels[c.channel] || 0) + 1;
    for (const l of st.leads) { const ch = l.channel || 'site'; channels[ch] = (channels[ch] || 0) + 1; }

    $('crm-main').innerHTML = `
      <div class="page-head"><div><h1>Аналитика</h1><p>Реальные показатели продаж, источников клиентов и эффективности ИИ</p></div></div>
      <div class="grid-2">
        <section class="panel">
          <div class="panel-head"><h3>Источники обращений</h3></div>
          ${Object.entries(channels).length ? Object.entries(channels).map(([k, v]) => `<div class="list-row"><span>${esc(k)}</span><span class="badge gold">${v}</span></div>`).join('') : '<p class="muted">Нет данных за период.</p>'}
        </section>
        <section class="panel">
          <div class="panel-head"><h3>Темы консультаций ИИ</h3></div>
          ${topicRows.length ? topicRows.slice(0, 10).map(([k, v]) => `<div class="list-row"><span>${esc(k)}</span><span class="badge">${v}</span></div>`).join('') : '<p class="muted">Нет зафиксированных тем за 30 дней.</p>'}
        </section>
      </div>
    `;
    icons();
  }

  // ==================== 8. AI CENTER (9 TABS — SAFI CAKE AICENTER.TSX) ====================
  async function renderAi() {
    const tabs = [
      ['overview', 'Обзор'], ['dialogs', 'Диалоги'], ['providers', 'Провайдеры'],
      ['models', 'Модели'], ['kb', 'База знаний'], ['rules', 'Правила продаж'],
      ['automation', 'Автоматизация'], ['costs', 'Расходы'], ['errors', 'Журнал ошибок']
    ];
    $('crm-main').innerHTML = `
      <div class="page-head">
        <div><h1>Центр управления ИИ</h1><p>Мониторинг API, диалоги, база знаний, правила продаж и журнал ошибок</p></div>
        <div class="page-actions"><button class="btn ghost" id="ai-check-live">Проверить API сейчас</button></div>
      </div>
      <div class="seg-tabs" role="tablist">
        ${tabs.map(([k, l]) => `<button role="tab" aria-selected="${st.aiTab === k}" data-aitab="${k}">${l}</button>`).join('')}
      </div>
      <div id="ai-pane" class="stack"></div>
    `;
    document.querySelectorAll('[data-aitab]').forEach(b => b.addEventListener('click', () => { st.aiTab = b.dataset.aitab; renderAi(); }));
    $('ai-check-live')?.addEventListener('click', async () => {
      toast('Проверяем подключение к LLM…');
      try { const r = await api('/api/catalog', { action: 'ai-check' }); toast(r.ok ? `API работает (${r.model})` : (r.error || 'API недоступен')); }
      catch (e) { toast(e.message); }
    });

    const pane = $('ai-pane');
    const u = st.aiUsage || {};
    const cfg = st.aiConfig || { enabled: true, primaryModel: 'gemini-3.8-flash', fallbackModel: 'gemini-3.1-pro', dailyLimit: 400 };
    const errs = (st.aiErrors && st.aiErrors.errors) || [];
    const escs = (st.aiErrors && st.aiErrors.escalations) || [];

    if (st.aiTab === 'overview') {
      const s = st.aiStats || {};
      pane.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card"><span class="kpi-ico"><i data-lucide="message-circle" style="width:18px;height:18px"></i></span><div><small>Консультаций (30 дн)</small><strong>${s.total || 0}</strong></div></div>
          <div class="kpi-card"><span class="kpi-ico"><i data-lucide="user-check" style="width:18px;height:18px"></i></span><div><small>Эскалаций владельцу</small><strong>${s.handoffs || 0}</strong></div></div>
          <div class="kpi-card"><span class="kpi-ico"><i data-lucide="cpu" style="width:18px;height:18px"></i></span><div><small>Вызовов API (${esc(u.month || '')})</small><strong>${u.calls || 0}</strong><em>Ошибок: ${u.errors || 0}</em></div></div>
          <div class="kpi-card"><span class="kpi-ico"><i data-lucide="coins" style="width:18px;height:18px"></i></span><div><small>Токены (месяц)</small><strong>${Number(u.reportedTokens || 0).toLocaleString('ru-RU')}</strong></div></div>
        </div>
        <div class="panel">
          <div class="list-row"><span>Статус ассистента</span><span class="badge ${cfg.enabled ? 'ok' : 'bad'}">${cfg.enabled ? 'Включён' : 'Отключён'}</span></div>
          <div class="list-row"><span>Активная / резервная модели</span><b>${esc(cfg.primaryModel)} / ${esc(cfg.fallbackModel)}</b></div>
          <div class="list-row"><span>AI-примерка (Image API)</span><span class="badge ok">gpt-image-2 · активна</span></div>
        </div>`;
    } else if (st.aiTab === 'dialogs') {
      pane.innerHTML = `<div class="panel"><p class="muted" style="margin-bottom:12px">Все диалоги с ручным перехватом доступны в разделе «Переписки».</p><button class="btn" id="go-chats-btn">Открыть 3-колоночный центр переписок</button></div>`;
      $('go-chats-btn')?.addEventListener('click', () => go('chats'));
    } else if (st.aiTab === 'providers' || st.aiTab === 'models') {
      pane.innerHTML = `
        <form id="ai-cfg-form" class="panel stack">
          <h3>Настройки моделей и лимитов</h3>
          <label class="check-row"><input id="f-ai-en" type="checkbox" ${cfg.enabled ? 'checked' : ''}> AI-ассистент включён на сайте и в Telegram</label>
          <div class="grid-3">
            <label class="field"><span>Основная модель</span><input id="f-ai-m1" class="input" value="${esc(cfg.primaryModel)}"></label>
            <label class="field"><span>Резервная модель</span><input id="f-ai-m2" class="input" value="${esc(cfg.fallbackModel)}"></label>
            <label class="field"><span>Дневной лимит</span><input id="f-ai-lim" class="input" type="number" value="${cfg.dailyLimit}"></label>
          </div>
          <div><button class="btn" type="submit">Сохранить конфигурацию</button></div>
        </form>`;
      $('ai-cfg-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        try {
          const r = await api('/api/catalog', { action: 'ai-config', config: { enabled: $('f-ai-en').checked, primaryModel: $('f-ai-m1').value.trim(), fallbackModel: $('f-ai-m2').value.trim(), dailyLimit: Number($('f-ai-lim').value) || 400 } });
          st.aiConfig = r.config; toast('Конфигурация ИИ сохранена');
        } catch (err) { toast(err.message); }
      });
    } else if (st.aiTab === 'kb') {
      pane.innerHTML = '<div class="skeleton"></div>';
      try {
        const d = await api('/api/catalog', { action: 'ai-kb' });
        st.kb = d.items || d.rows || [];
        pane.innerHTML = `
          <form id="kb-add-form" class="panel stack">
            <h3>Добавить факт в базу знаний</h3>
            <div class="grid-2"><label class="field"><span>Вопрос покупателя</span><input id="kb-q" class="input" required></label><label class="field"><span>Ключевые слова</span><input id="kb-kw" class="input"></label></div>
            <label class="field"><span>Подтверждённый ответ</span><textarea id="kb-a" class="input" required></textarea></label>
            <div><button class="btn" type="submit">Сохранить в базу знаний</button></div>
          </form>
          <div class="panel">${st.kb.length ? st.kb.map(k => `<div class="list-row"><div><b>${esc(k.question)}</b><div class="muted">${esc(k.answer)}</div></div><button class="btn sm danger" data-del-kb="${esc(k.id)}">Удалить</button></div>`).join('') : '<p class="muted">Записей в базе знаний пока нет.</p>'}</div>`;
        $('kb-add-form')?.addEventListener('submit', async e => {
          e.preventDefault();
          await api('/api/catalog', { action: 'ai-kb-save', section: 'shop', question: $('kb-q').value, keywords: $('kb-kw').value, answer: $('kb-a').value, active: true });
          toast('Факт сохранён'); renderAi();
        });
        document.querySelectorAll('[data-del-kb]').forEach(b => b.addEventListener('click', async () => {
          if (!confirm('Удалить запись из базы знаний?')) return;
          await api('/api/catalog', { action: 'ai-kb-delete', id: b.dataset.delKb });
          toast('Удалено'); renderAi();
        }));
      } catch (e) { pane.innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
    } else if (st.aiTab === 'rules') {
      pane.innerHTML = '<div class="skeleton"></div>';
      try {
        const d = await api('/api/catalog', { action: 'sales-rules' });
        const r = d.rules || {};
        const disc = r.discount || { enabled: r.discountEnabled, percent: r.percent, conditions: r.conditions };
        const dl = r.delay || { enabled: true, normalMinSec: 8, normalMaxSec: 12, selectionMinSec: 120, selectionMaxSec: 180 };
        pane.innerHTML = `
          <form id="sr-form" class="panel stack">
            <h3>Правила продаж и темп ответов AI-менеджера</h3>
            <div class="grid-2">
              <label class="field"><span>Вариантов в первом подборе</span><select id="sr-pick" class="input">${[2, 3, 4, 5, 6].map(n => `<option value="${n}" ${Number(r.pickCount || 3) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
              <label class="field"><span>Макс. скидка по правилам, %</span><input id="sr-pct" class="input" type="number" min="0" max="50" value="${Number(disc.percent ?? 10)}"></label>
            </div>
            <label class="check-row"><input id="sr-disc" type="checkbox" ${disc.enabled !== false ? 'checked' : ''}> Разрешить скидку по правилам магазина</label>
            <label class="field"><span>Условия скидки</span><input id="sr-cond" class="input" value="${esc(disc.conditions || '')}"></label>
            <hr style="border:none;border-top:1px solid var(--border);margin:4px 0">
            <label class="check-row"><input id="sr-dl-on" type="checkbox" ${dl.enabled !== false ? 'checked' : ''}> Интеллектуальная задержка ответов в Telegram (естественный темп)</label>
            <div class="grid-2">
              <label class="field"><span>Обычный ответ: от (сек)</span><input id="sr-dl-nmin" class="input" type="number" min="0" max="60" value="${Number(dl.normalMinSec ?? 8)}"></label>
              <label class="field"><span>Обычный ответ: до (сек)</span><input id="sr-dl-nmax" class="input" type="number" min="0" max="90" value="${Number(dl.normalMaxSec ?? 12)}"></label>
              <label class="field"><span>Персональный подбор: от (сек)</span><input id="sr-dl-smin" class="input" type="number" min="0" max="600" value="${Number(dl.selectionMinSec ?? 120)}"></label>
              <label class="field"><span>Персональный подбор: до (сек)</span><input id="sr-dl-smax" class="input" type="number" min="0" max="900" value="${Number(dl.selectionMaxSec ?? 180)}"></label>
            </div>
            <label class="field"><span>Доп. указания ассистенту</span><textarea id="sr-notes" class="input">${esc(r.notes || '')}</textarea></label>
            <div><button class="btn" type="submit">Сохранить правила</button></div>
          </form>`;
        $('sr-form')?.addEventListener('submit', async e => {
          e.preventDefault();
          await api('/api/catalog', {
            action: 'sales-rules',
            rules: {
              ...r,
              pickCount: Number($('sr-pick').value),
              discount: { enabled: $('sr-disc').checked, percent: Number($('sr-pct').value), conditions: $('sr-cond').value },
              delay: {
                enabled: $('sr-dl-on').checked,
                normalMinSec: Number($('sr-dl-nmin').value),
                normalMaxSec: Number($('sr-dl-nmax').value),
                selectionMinSec: Number($('sr-dl-smin').value),
                selectionMaxSec: Number($('sr-dl-smax').value)
              },
              notes: $('sr-notes').value
            }
          });
          toast('Правила продаж и задержки сохранены');
        });
      } catch (e) { pane.innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
    } else if (st.aiTab === 'automation') {
      pane.innerHTML = `
        <div class="panel">
          <div class="list-row"><span>Автосоздание карточек клиентов из переписок</span><span class="badge ok">Включено</span></div>
          <div class="list-row"><span>Уведомления владельцу в Telegram о новых заказах</span><span class="badge ok">Включено</span></div>
          <div class="list-row"><span>Ежедневный автобэкап PostgreSQL (03:15, 14 дней)</span><span class="badge ok">Включено</span></div>
          <div class="list-row"><span>Синхронизация цен и наличия CRM → ИИ</span><span class="badge ok">В реальном времени</span></div>
        </div>`;
    } else if (st.aiTab === 'costs') {
      pane.innerHTML = `
        <div class="panel">
          <div class="list-row"><span>Период</span><b>${esc(u.month || 'Текущий месяц')}</b></div>
          <div class="list-row"><span>Всего вызовов LLM</span><b>${u.calls || 0}</b></div>
          <div class="list-row"><span>Израсходовано токенов</span><b>${Number(u.reportedTokens || 0).toLocaleString('ru-RU')}</b></div>
          <div class="list-row"><span>Кешированные токены</span><b>${Number(u.cachedTokens || 0).toLocaleString('ru-RU')}</b></div>
          <div class="list-row"><span>Месячный бюджет токенов</span><b>${Number(u.budget || 0).toLocaleString('ru-RU')}</b></div>
        </div>`;
    } else if (st.aiTab === 'errors') {
      pane.innerHTML = `
        <div class="grid-2">
          <div class="panel"><h3>Ошибки API (503 / 429 / таймауты)</h3>${errs.length ? errs.slice(0, 20).map(e => `<div class="list-row"><div><b>${esc(e.model)}</b><div class="muted">${fmtDate(e.created_at)} · ${e.elapsed_ms || 0} мс</div></div><span class="badge bad">${esc(e.status)}</span></div>`).join('') : '<p class="muted" style="margin-top:8px">Ошибок API не зафиксировано.</p>'}</div>
          <div class="panel"><h3>Эскалации и неудовлетворённые запросы</h3>${escs.length ? escs.slice(0, 20).map(e => `<div class="list-row"><div><b>${esc(e.channel || '')}</b><div class="muted">${esc(e.question || '')}</div></div><span class="badge warn">${esc(e.reason || e.topic || 'Эскалация')}</span></div>`).join('') : '<p class="muted" style="margin-top:8px">Нет эскалаций.</p>'}</div>
        </div>`;
    }
    icons();
  }

  // ==================== 9. REVIEWS ====================
  // «Ожидают поступления»: подписки покупателей на возврат товара в наличие
  async function renderWaiting() {
    $('crm-main').innerHTML = `<div class="page-head"><div><h1>Ожидают поступления</h1><p>Покупатели, которые просили сообщить, когда ковёр появится</p></div></div><div id="wait-box" class="panel"><div class="skeleton"></div></div>`;
    try {
      const d = await api('/api/catalog', { action: 'restock-list' });
      const rows = d.waiting || [];
      $('wait-box').innerHTML = rows.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Товар</th><th>Размер</th><th>Контакт</th><th>Статус</th><th>Ждёт с</th><th></th></tr></thead><tbody>${rows.map(w => `
        <tr>
          <td><b>${esc(w.productId)}</b>${w.name ? '<div class="muted">' + esc(w.name) + '</div>' : ''}</td>
          <td>${esc(w.size || 'любой')}</td>
          <td>${w.contactType === 'telegram' ? 'Telegram' + (w.telegramChat ? ' · ' + esc(w.telegramChat) : '') : esc(w.phone || '')}</td>
          <td><span class="badge ${w.state === 'active' ? 'good' : ''}">${w.state === 'active' ? 'Подтверждена' : 'Ждёт подтверждения'}</span></td>
          <td>${fmtDate(w.createdAt)}</td>
          <td><button class="btn sm ghost" data-wait-cancel="${esc(w.id)}">Снять</button></td>
        </tr>`).join('')}</tbody></table></div>`
        : '<div class="empty-state"><strong>Никто не ждёт поступления</strong><p>Подписки с сайта («сообщите, когда появится») появятся здесь.</p></div>';
      document.querySelectorAll('[data-wait-cancel]').forEach(b => b.addEventListener('click', async () => {
        try { await api('/api/catalog', { action: 'restock-cancel', id: b.dataset.waitCancel }); toast('Подписка снята'); renderWaiting(); } catch (e) { toast(e.message); }
      }));
    } catch (e) { $('wait-box').innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
    icons();
  }

  // «Инфраструктура и расходы»: сервер, домен, пакеты ИИ, напоминания о продлении
  async function renderInfra() {
    $('crm-main').innerHTML = `<div class="page-head"><div><h1>Инфраструктура и расходы</h1><p>Что продлевать, когда и за сколько</p></div></div><div id="infra-box" class="panel"><div class="skeleton"></div></div>`;
    const days = v => { if (!v) return null; const a = Date.parse(v); if (!Number.isFinite(a)) return null; return Math.round((a - Date.now()) / 86400000); };
    try {
      const d = await api('/api/catalog', { action: 'infra-list' });
      const items = d.items || [], exp = d.expenses || {};
      const row = it => {
        const left = days(it.paidUntil);
        const soon = left !== null && left <= 7, over = left !== null && left < 0;
        return `<tr>
          <td><b>${esc(it.name)}</b><div class="muted">${esc(it.provider || '')}</div></td>
          <td>${esc(it.kindLabel)}</td>
          <td>${it.amount === null ? '<span class="muted">уточнить</span>' : esc(it.amount.toLocaleString('ru-RU') + ' ₽')}<div class="muted">${esc(it.periodLabel)}</div></td>
          <td>${it.paidUntil ? fmtDate(it.paidUntil) : '<span class="muted">—</span>'}${left === null ? '' : ` <span class="badge ${over ? 'bad' : soon ? 'warn' : 'good'}">${over ? 'просрочено' : left + ' дн.'}</span>`}</td>
          <td>${esc(it.responsible || '—')}</td>
          <td><div class="row">
            ${it.accountUrl ? `<a class="btn sm ghost" href="${esc(it.accountUrl)}" target="_blank" rel="noopener">Оплатить</a>` : ''}
            <button class="btn sm soft" data-infra-paid="${esc(it.id)}">Оплачено</button>
            <button class="btn sm ghost" data-infra-later="${esc(it.id)}">Позже</button>
          </div></td></tr>`;
      };
      $('infra-box').innerHTML = `
        <div class="grid-3" style="gap:12px;margin-bottom:14px">
          <div class="card"><div class="muted">В месяц</div><h2>${esc((exp.monthly || 0).toLocaleString('ru-RU'))} ₽</h2></div>
          <div class="card"><div class="muted">В год</div><h2>${esc((exp.yearly || 0).toLocaleString('ru-RU'))} ₽</h2></div>
          <div class="card"><div class="muted">Средний расход в месяц</div><h2>${esc((exp.monthlyAverage || 0).toLocaleString('ru-RU'))} ₽</h2></div>
        </div>
        ${d.sync ? `<p class="muted">Последняя синхронизация склада: ${fmtDate(d.sync.startedAt)} · ${esc(d.sync.status)}${d.sync.stats && d.sync.stats.changed !== undefined ? ' · изменений: ' + d.sync.stats.changed : ''}</p>` : ''}
        <div id="mon-box" class="card" style="margin-bottom:14px"><div class="muted">Состояние системы</div><div class="skeleton" style="height:18px"></div></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Платёж</th><th>Тип</th><th>Стоимость</th><th>Оплачено до</th><th>Ответственный</th><th></th></tr></thead><tbody>${items.map(row).join('')}</tbody></table></div>
        <p class="muted" style="margin-top:12px">Напоминания приходят в Telegram: за 30, 7, 3, 1 день и в день оплаты. Кнопка «Оплачено» продлевает дату по периоду. Автосписаний нет.</p>`;
      // Компактный мониторинг: склад, продления, токены, сбои за 3 дня — без лишних экранов.
      try {
        const m = await api('/api/catalog', { action: 'monitoring' });
        const st = (m.stock && m.stock.byStatus) || {};
        const run = m.stock && m.stock.lastRun;
        const parts = [
          run ? `склад: ${run.status === 'ok' ? 'синхронизирован' : 'сбой синхронизации'} ${fmtDate(run.at)}` : 'склад: синхронизаций ещё не было',
          `вариантов: ${(st.in || 0) + (st.low || 0) + (st.out || 0) + (st.order || 0) + (st.unknown || 0)} (в наличии ${st.in || 0}, мало ${st.low || 0}, нет ${st.out || 0}, уточняется ${st.unknown || 0})`,
          m.renewals && m.renewals.dueSoon.length ? 'продлить: ' + m.renewals.dueSoon.map(x => `${esc(x.name)} (${x.daysLeft} дн.)`).join(', ') : 'продлений в ближайшие 7 дней нет',
          m.tokens && m.tokens.remainingPercent !== null ? `токены: ~${m.tokens.remainingPercent}% остатка (наша оценка)` : 'токены: лимит не задан',
          m.incidents && m.incidents.length ? `сбоев за 3 дня: ${m.incidents.length}` : 'сбоев за 3 дня нет'
        ];
        const box = $('mon-box');
        if (box) box.innerHTML = '<div class="muted">Состояние системы</div>' + parts.map(x => `<div class="list-row" style="padding:6px 0"><span style="font-size:13px">${x}</span></div>`).join('');
      } catch {}
      document.querySelectorAll('[data-infra-paid]').forEach(b => b.addEventListener('click', async () => {
        try { const r = await api('/api/catalog', { action: 'infra-paid', id: b.dataset.infraPaid }); toast('Оплата отмечена, следующая дата: ' + fmtDate(r.paidUntil)); renderInfra(); } catch (e) { toast(e.message); }
      }));
      document.querySelectorAll('[data-infra-later]').forEach(b => b.addEventListener('click', async () => {
        try { await api('/api/catalog', { action: 'infra-snooze', id: b.dataset.infraLater, days: 1 }); toast('Напомню завтра'); } catch (e) { toast(e.message); }
      }));
    } catch (e) { $('infra-box').innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
    icons();
  }

  async function renderReviews() {
    $('crm-main').innerHTML = `<div class="page-head"><div><h1>Отзывы покупателей</h1><p>Модерация и публикация отзывов на витрине</p></div></div><div id="rev-box" class="panel"><div class="skeleton"></div></div>`;
    try {
      const d = await api('/api/catalog', { action: 'feedback-list' });
      const rows = d.feedback || [];
      $('rev-box').innerHTML = rows.length ? rows.map(r => `
        <div class="list-row">
          <div><b>${esc(r.author || 'Покупатель')} · ${'★'.repeat(Number(r.rating || 5))}</b><div class="muted">${esc(r.text || '')}</div><small class="muted">${fmtDate(r.created_at)} · ${esc(r.status || '')}</small></div>
          <div class="row">
            ${r.status !== 'published' ? `<button class="btn sm soft" data-rev-act="approve" data-rev-id="${esc(r.id)}">Опубликовать</button>` : ''}
            <button class="btn sm danger" data-rev-act="reject" data-rev-id="${esc(r.id)}">Скрыть</button>
          </div>
        </div>`).join('') : '<div class="empty-state"><strong>Очередь отзывов пуста</strong><p>Новые отзывы покупателей с сайта появятся здесь для проверки.</p></div>';
      document.querySelectorAll('[data-rev-act]').forEach(b => b.addEventListener('click', async () => {
        await api('/api/catalog', { action: 'feedback-moderate', id: b.dataset.revId, decision: b.dataset.revAct });
        toast('Статус отзыва обновлён'); renderReviews();
      }));
    } catch (e) { $('rev-box').innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`; }
    icons();
  }

  // ==================== 10. SITE MANAGEMENT ====================
  async function renderSite() {
    $('crm-main').innerHTML = `
      <div class="page-head">
        <div><h1>Управление сайтом</h1><p>SEO, витрина, Telegram-бот и редактор карточек</p></div>
        <div class="page-actions"><a class="btn ghost" href="/" target="_blank">Открыть витрину ↗</a><button class="btn soft" id="site-tg-conn">Переподключить Telegram</button></div>
      </div>
      <div class="grid-2">
        <section class="panel">
          <h3>Витрина и SEO</h3>
          <div class="list-row"><span>Главная страница</span><a href="https://kilim.site/" target="_blank">kilim.site ↗</a></div>
          <div class="list-row"><span>Sitemap XML</span><a href="https://kilim.site/sitemap.xml" target="_blank">/sitemap.xml ↗</a></div>
          <div class="list-row"><span>Robots.txt</span><a href="https://kilim.site/robots.txt" target="_blank">/robots.txt ↗</a></div>
          <div class="list-row"><span>LLMs.txt (GEO)</span><a href="https://kilim.site/llms.txt" target="_blank">/llms.txt ↗</a></div>
        </section>
        <section class="panel">
          <h3>Быстрый редактор SEO карточки</h3>
          <label class="field"><span>Выберите товар</span><select id="site-prod" class="input">${st.catalog.slice(0, 120).map(p => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.sku)}</option>`).join('')}</select></label>
          <label class="field"><span>SEO-заголовок</span><input id="site-seo-t" class="input" placeholder="Оставьте пустым для авто-генерации"></label>
          <label class="field"><span>Описание</span><textarea id="site-desc" class="input"></textarea></label>
          <button class="btn" id="site-save-draft" type="button">Сохранить черновик</button>
        </section>
      </div>
    `;
    $('site-tg-conn')?.addEventListener('click', async () => {
      try { await api('/api/catalog', { action: 'telegram-connect' }); toast('Telegram-бот переподключён'); } catch (e) { toast(e.message); }
    });
    $('site-save-draft')?.addEventListener('click', async () => {
      try {
        await api('/api/drafts', { action: 'save', productId: $('site-prod').value, revision: 0, content: { title: '', seoTitle: $('site-seo-t').value, description: $('site-desc').value, seoDescription: '' } });
        toast('Черновик сохранён в PostgreSQL');
      } catch (e) { toast(e.message); }
    });
    icons();
  }

  // ==================== 11. SETTINGS & SECURITY ====================
  async function renderSettings() {
    $('crm-main').innerHTML = `<div class="page-head"><div><h1>Настройки и безопасность</h1><p>Аккаунты Developer и Owner, одноразовые ссылки доступа, Face ID и смена пароля</p></div></div><div id="set-body" class="stack"><div class="skeleton"></div></div>`;
    let users = [];
    try { const u = await api('/api/auth', { action: 'users' }); users = u.users || []; } catch {}
    $('set-body').innerHTML = `
      <div class="grid-2">
        <section class="panel">
          <div class="panel-head"><h3>Аккаунты CRM</h3><button class="btn sm soft" id="set-passkey">Добавить Face ID</button></div>
          ${users.map(u => `
            <div class="list-row">
              <div><b>${esc(u.username)}</b> <span class="badge ${u.active ? 'ok' : 'bad'}">${u.active ? 'Активен' : 'Отключён'}</span><div class="muted">Роль: ${esc(u.role)}</div></div>
              <button class="btn sm ghost" data-setup-link="${esc(u.id)}">Ссылка доступа</button>
            </div>`).join('')}
        </section>
        <section class="panel">
          <h3>Смена пароля</h3>
          <form id="set-pw-form" style="margin-top:12px">
            <label class="field"><span>Текущий пароль</span><input id="pw-cur" class="input" type="password" required></label>
            <label class="field"><span>Новый пароль (от 12 символов)</span><input id="pw-new" class="input" type="password" minlength="12" required></label>
            <button class="btn" type="submit">Обновить пароль</button>
          </form>
        </section>
      </div>
    `;
    document.querySelectorAll('[data-setup-link]').forEach(b => b.addEventListener('click', async () => {
      try {
        const d = await api('/api/auth', { action: 'create-setup-link', id: b.dataset.setupLink });
        openSheet('Одноразовая ссылка активации', `<p class="muted" style="margin-bottom:10px">Действует 48 часов, одноразовая. Передайте по защищённому каналу:</p><input class="input" value="${esc(d.url)}" readonly onclick="this.select()">`);
      } catch (e) { toast(e.message); }
    }));
    $('set-passkey')?.addEventListener('click', async () => {
      try {
        const o = await api('/api/passkeys', { action: 'register-options' });
        const response = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: o.options });
        await api('/api/passkeys', { action: 'register-verify', id: o.id, response });
        toast('Ключ Face ID добавлен');
      } catch (e) { toast(e.message); }
    });
    $('set-pw-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await api('/api/auth', { action: 'change-password', currentPassword: $('pw-cur').value, newPassword: $('pw-new').value });
        e.target.reset(); toast('Пароль обновлён');
      } catch (err) { toast(err.message); }
    });
    icons();
  }

  function renderCurrent() {
    const map = { home: renderHome, orders: renderOrders, clients: renderClients, chats: renderChats, catalog: renderCatalog, waiting: renderWaiting, finance: renderFinance, infra: renderInfra, analytics: renderAnalytics, ai: renderAi, reviews: renderReviews, site: renderSite, settings: renderSettings };
    (map[st.tab] || renderHome)();
  }

  initAuth();
})();
