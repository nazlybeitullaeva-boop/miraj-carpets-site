'use strict';
// Owner cabinet: what is connected (Telegram bot and Business, AI consultant, YooKassa, contacts) and what is left to add.
(() => {
  const el = id => document.getElementById(id);
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
  let api;
  function row(ok, title, text) {
    const r = node('div', undefined, 'intg-row ' + (ok ? 'ok' : 'todo'));
    r.append(node('strong', (ok ? '✓ ' : '○ ') + title), node('div', text, 'note'));
    return r;
  }
  async function load() {
    const d = await api('/api/catalog', { action: 'integrations' }), t = d.telegram || {}, box = el('intg-list');
    const rows = [
      row(!!(d.contacts.phone), 'Телефон и WhatsApp', d.contacts.phone ? `${d.contacts.phone} — кнопки WhatsApp на сайте ведут на этот номер.` : 'Добавьте MANAGER_PHONE в настройках Vercel.'),
      row(!!(d.contacts.manager || d.contacts.managerPhone), 'ИИ-менеджер в Telegram', d.contacts.manager ? `@${d.contacts.manager} — кнопки Telegram и вопросы с сайта уходят ему.` : d.contacts.managerPhone ? `+${d.contacts.managerPhone} — кнопки Telegram открывают чат по номеру, готовое сообщение копируется. Имя пользователя (AI_MANAGER_TELEGRAM) надёжнее: с ним текст вставляется сам.` : 'Добавьте AI_MANAGER_TELEGRAM (имя бизнес-аккаунта ИИ-менеджера) или AI_MANAGER_PHONE (его номер). Пока сообщения идут на MANAGER_TELEGRAM.'),
      row(!!(d.contacts.telegram), 'Telegram консультанта', d.contacts.telegram ? `@${d.contacts.telegram} — готовые сообщения с заказом открываются в этом чате.` : 'Добавьте MANAGER_TELEGRAM.'),
      row(!!t.token, 'Telegram-бот', t.token ? (t.webhook ? `Бот @${t.username || '…'} подключён к сайту.${t.lastError ? ' Последняя ошибка Telegram: ' + t.lastError : ''}` : 'Токен добавлен — нажмите «Подключить бота».') : 'Создайте бота в @BotFather и добавьте TELEGRAM_BOT_TOKEN в Vercel.'),
      row(!!d.ownerChat, 'Уведомления в Telegram', d.ownerChat ? 'Заказы и вопросы приходят вам в Telegram.' : 'Добавьте TELEGRAM_CHAT_ID (ваш chat id), чтобы заказы приходили в Telegram.'),
      row(t.business > 0 && t.businessCanReply, 'Telegram Business (ваши личные чаты)', t.business > 0 ? (t.businessCanReply ? 'ИИ отвечает клиентам в ваших чатах. Если вы пишете клиенту сами — бот молчит в этом чате 12 часов.' : 'Разрешите боту отвечать: Настройки → Telegram Business → Чат-боты.') : 'Telegram → Настройки → Telegram для бизнеса → Чат-боты → выберите бота и разрешите отвечать. Нужен Telegram Premium.'),
      row(d.ai.configured, 'ИИ-менеджер: чат, тексты карточек, анализ', d.ai.configured ? `Работает (модель ${d.ai.model}, не больше ${d.ai.dailyLimit} обращений к ИИ в день). Вопросы без ответа уходят вам.` : 'Сейчас отвечает по правилам и передаёт остальное вам. Чтобы включить ИИ, добавьте в Vercel один ключ GEMINI_API_KEY (aistudio.google.com → Get API key) и нажмите Redeploy.'),
      row(d.interiors && d.interiors.configured, 'Фото в интерьере (ИИ)', d.interiors && d.interiors.configured ? 'Работает: раздел «Наличие» → «Фото в интерьере».' : 'Добавьте GEMINI_API_KEY — заработает генерация фото ковров в интерьере.'),
      row(true, 'Оплата', 'На сайте оплаты нет: реквизиты присылает менеджер в переписке, ИИ-менеджер сам записывает оплату в заказ (кнопка «Оплата получена» для подтверждения).'),
      false && row(d.payments.ready, 'ЮKassa (онлайн-оплата)', d.payments.ready ? `Подключена, режим: ${d.payments.mode === 'live' ? (d.payments.live ? 'боевой' : 'боевой, но выключен (LIVE_PAYMENTS_ENABLED)') : 'тестовый'}.` : ((d.payments.problems || []).join('; ') || 'Добавьте ключи ЮKassa') + '. Ключи берутся в личном кабинете ЮKassa → Интеграция → Ключи API.'),
      row(d.supplier, 'Кабинет поставщика', d.supplier ? 'Фото и наличие kovry-opt.ru подключены.' : 'Добавьте SUPPLIER_LOGIN и SUPPLIER_PASSWORD.')
    ];
    box.replaceChildren(...rows.filter(Boolean));
    el('intg-connect').hidden = !t.token;
  }
  el('intg-connect').onclick = async () => {
    const b = el('intg-connect'); b.disabled = true;
    try { const r = await api('/api/catalog', { action: 'telegram-connect' }); el('status').textContent = `Бот @${r.username} подключён. Теперь подключите его в Telegram Business.`; await load(); }
    catch (e) { el('status').textContent = e.message; }
    b.disabled = false;
  };
  el('intg-ai-check').onclick = async () => {
    const b = el('intg-ai-check'), out = el('intg-ai-status'); b.disabled = true; out.textContent = 'Проверяю…';
    try { const r = await api('/api/catalog', { action: 'ai-check' }); out.textContent = r.ok ? `✓ ИИ работает (модель ${r.model}${r.via ? ", " + r.via.replace(/^\(|\)$/g, "") : ""}). Консультант на сайте и в Telegram отвечает с помощью ИИ.` : r.error; }
    catch (e) { out.textContent = e.message; }
    b.disabled = false;
  };
  window.addEventListener('mirazh:open', e => {
    api = e.detail.api;
    if (!e.detail.database || e.detail.user.role !== 'owner') return;
    el('integrations').hidden = false; load().catch(err => { el('intg-list').textContent = err.message; });
  }, { once: true });
})();
