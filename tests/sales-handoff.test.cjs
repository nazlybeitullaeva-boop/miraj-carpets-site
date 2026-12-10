'use strict';
// Готовность к покупке → заявка в CRM → карточка владельцу → контакт покупателю.
const test = require('node:test');
const assert = require('node:assert');
const H = require('../lib/sales-handoff.cjs');

test('готовность к покупке распознаётся по смыслу, а не только по «беру»', () => {
  const hot = ['Беру', 'Мне подходит', 'Хочу заказать', 'Как оплатить?', 'Куда переводить деньги?',
    'Как оформим доставку?', 'Когда сможете привезти?', 'Давайте оформлять', 'Пришлите реквизиты', 'Можно уже оплатить?',
    'Готов купить, оформляйте', 'Беру этот, как оплатить?'];
  for (const t of hot) assert.equal(H.readiness(t).hot, true, 'не распознано: ' + t);
  // Общие вопросы об условиях без выбранного ковра — ещё консультация, заказ не создаём.
  const general = ['Сколько стоит доставка в Казань?', 'Какие способы оплаты у вас есть?', 'А вы доставляете в Крым?'];
  for (const t of general) assert.equal(H.readiness(t).hot, false, 'ложная готовность: ' + t);
  assert.equal(H.readiness('Добрый день, ищу ковёр 2х3').hot, false);
});

test('карточка владельцу содержит все поля сделки', () => {
  const card = H.ownerCard({
    lead: { number: 'З-261210-1234', total: 24000, stockNote: '' },
    items: [{ id: 'kovry-opt-48492', name: 'AMANA 5407A', sku: '5407A', size: '2x3 м', qty: 1, price: 24000 }],
    buyer: { name: 'Ильдар', phone: '+7 978 000-11-22', telegram: 'ildar_k', city: 'Казань', payment: 'при получении', story: 'искал 2х3 → выбрал AMANA' },
    siteUrl: 'https://kilim.site'
  });
  for (const part of ['🔥 ГОТОВЫЙ К ПОКУПКЕ КЛИЕНТ', 'Имя клиента: Ильдар', 'Telegram / телефон: @ildar_k · +7 978 000-11-22',
    'Выбранный ковёр: AMANA 5407A', 'Артикул: 5407A', 'Размер: 2x3 м', 'Стоимость: ' + (24000).toLocaleString('ru-RU') + ' ₽', 'Количество и наличие: 1 шт.',
    'Город доставки: Казань', 'Предпочтительный способ оплаты: при получении', 'Краткое содержание переговоров:',
    'Ссылка на товар: https://kilim.site/?product=kovry-opt-48492', 'Номер заявки CRM: З-261210-1234']) {
    assert.ok(card.includes(part), 'нет поля: ' + part);
  }
});

test('покупатель получает официальный контакт владельца, а не свой собственный', () => {
  assert.equal(H.ownerContact({ ownerTelegram: 'Kemal_Mark_X' }), '@Kemal_Mark_X');
  assert.equal(H.ownerContact({ telegram: '@Kemal_Mark_X' }), '@Kemal_Mark_X');
  assert.equal(H.ownerContact({ ownerTelegram: 'x' }), '', 'подозрительно короткий ник не подставляем');
  const t = H.buyerText({ number: 'З-261210-1234', contact: '@Kemal_Mark_X' });
  assert.match(t, /передала ваш заказ Кемалу/);
  assert.match(t, /@Kemal_Mark_X/);
  assert.match(H.buyerText({ number: 'З-1', contact: '@Kemal_Mark_X', pending: true }), /Наличие этого размера ещё подтверждаем/);
  assert.match(H.buyerText({ number: 'З-1', contact: '@Kemal_Mark_X', reused: true }), /уже в работе/);
});

test('передача не подтверждается, пока сервер не создал заявку', async () => {
  // Нет уведомления — нет слов «передала»: текст покупателю строится по факту создания заявки.
  const r = await H.notifyOwner({}, { lead: { number: 'З-1' }, items: [], buyer: {}, siteUrl: 'https://kilim.site' });
  assert.equal(r.sent, false);
  assert.equal(r.reason, 'telegram-not-configured');
  // Кнопка к диалогу собирается только при известном ключе чата.
  assert.equal(H.keyboard({ siteUrl: 'https://kilim.site' }), null);
  const kb = H.keyboard({ siteUrl: 'https://kilim.site', visitorId: 'visitor-abc123' });
  assert.match(kb.inline_keyboard[0][0].url, /owner\.html#chat=web%3Avisitor-abc123/);
});

test('адреса владельца: если основной не найден, уведомление уходит на резервный', async () => {
  const old = { ...process.env };
  process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'D'.repeat(35);
  process.env.TELEGRAM_CHAT_ID = '111111';
  process.env.OWNER_TELEGRAM_IDS = '222222';
  delete process.env.DEVELOPER_TELEGRAM_IDS;
  const N = require('../lib/notify.cjs');
  const tried = [];
  const fetchImpl = async (url, o) => {
    const chat = JSON.parse(o.body).chat_id; tried.push(chat);
    return chat === '111111'
      ? { ok: false, status: 400, json: async () => ({ description: 'Bad Request: chat not found' }) }
      : { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const r = await N.sendOwnerTelegram('тест', { fetchImpl, targets: ['111111', '222222'] });
    assert.equal(r.ok, true, 'резервный адрес принял сообщение');
    assert.deepEqual(tried, ['111111', '222222']);
    // Пауза в покупательский чат никогда не отправляется.
    const blocked = await N.sendOwnerTelegram('тест', { fetchImpl, excludeChatId: '111111', targets: ['111111'] });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'owner-chat-equals-buyer-chat');
  } finally { for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k]; Object.assign(process.env, old); }
});

test('покупателю не говорят «передала», если уведомление владельцу не ушло', () => {
  const t = H.buyerText({ number: 'З-1', contact: '@Kemal_Mark_X', notified: false });
  assert.doesNotMatch(t, /передала ваш заказ/);
  assert.match(t, /может прийти с задержкой/, 'обещание без подтверждённой доставки не даём');
  assert.match(t, /@Kemal_Mark_X/);
});

test('Telegram-first: фото ковра, личная ссылка Кемала и способ ответить покупателю', () => {
  const H2 = require('../lib/sales-handoff.cjs');
  const contacts = { ownerTelegram: 'Kemal_Mark_X' };
  assert.equal(H2.ownerHandle(contacts), '@Kemal_Mark_X — https://t.me/Kemal_Mark_X');
  const toBuyer = H2.buyerText({ number: 'З-1', contact: H2.ownerHandle(contacts) });
  assert.match(toBuyer, /https:\/\/t\.me\/Kemal_Mark_X/, 'покупатель получает личную ссылку');
  const card = H2.ownerCard({ lead: { number: 'З-2', total: 21600 }, items: [{ id: 'x', name: 'AMANA', sku: 'A1', size: '2x3 м', qty: 2, price: 10800, photo: 'https://p/x.jpg' }], buyer: { name: 'Ильдар', telegram: 'ildar_k', city: 'Казань' }, siteUrl: 'https://kilim.site' });
  assert.match(card, /Количество и наличие: 2 шт\./);
  assert.match(card, /Фото: https:\/\/p\/x\.jpg/);
});

test('уведомление с фото уходит фотографией с подписью-карточкой', async () => {
  const N = require('../lib/notify.cjs');
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url: String(url), body: JSON.parse(o.body) }); return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 4242 } }) }; };
  const r = await N.sendPhotoToChat('777', 'https://p/x.jpg', '🔥 КАРТОЧКА', { fetchImpl, keyboard: { inline_keyboard: [] } });
  assert.equal(r.ok, true);
  assert.equal(r.captionSent, true);
  assert.match(calls[0].url, /sendPhoto/);
  assert.equal(calls[0].body.photo, 'https://p/x.jpg');
  assert.equal(calls[0].body.caption, '🔥 КАРТОЧКА');
  assert.ok(calls[0].body.reply_markup, 'кнопка идёт вместе с фото');
});

test('после передачи ассистент не просит адрес, этаж, домофон и телефон', () => {
  const H3 = require('../lib/sales-handoff.cjs');
  const reply = 'Есть в наличии, 21 600 ₽.\nУкажите, пожалуйста, город, точный адрес, этаж, домофон, имя и телефон получателя.\nДоставка по Москве бесплатная от 10 000 ₽.';
  const clean = H3.stripIntake(reply);
  assert.doesNotMatch(clean, /этаж|домофон|телефон получателя/i);
  assert.match(clean, /21 600 ₽/, 'полезная часть ответа сохраняется');
  assert.match(clean, /Доставка по Москве/, 'условия остаются');
});

test('после передачи город и стоимость доставки не запрашиваются', () => {
  const H4 = require('../lib/sales-handoff.cjs');
  const clean = H4.stripIntake('Могу сразу посчитать доставку — напишите ваш город 🤝');
  assert.doesNotMatch(clean, /город/i);
});

test('после передачи не остаётся списка «пришлите город, этаж, телефон»', () => {
  const H5 = require('../lib/sales-handoff.cjs');
  const reply = 'AMANA 5408A, 2x3 м — 21 600 ₽.\nДля оформления пришлите:\n• Город и точный адрес.\n• Этаж и домофон, если доставка курьером.\n• Имя и телефон получателя.\nРеквизиты пришлют после подтверждения.';
  const clean = H5.stripIntake(reply);
  assert.doesNotMatch(clean, /адрес|этаж|домофон|телефон|Для оформления/i);
  assert.match(clean, /21 600 ₽/);
  assert.match(clean, /Реквизиты пришлют/);
});
