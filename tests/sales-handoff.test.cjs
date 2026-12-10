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
