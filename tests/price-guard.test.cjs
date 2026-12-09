'use strict';
// Страж цен: покупатель не должен увидеть сумму, которой нет в каталоге.
// Это защита от главного риска ИИ-ассистента — правдоподобной выдуманной цены.
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../lib/price-guard.cjs');
const ai = require('../lib/ai.cjs');

const allowed = G.allowedPrices();

test('цена из каталога считается допустимой', () => {
  const list = require('../assets/pricing.js').prepare(require('../data/catalog.json'), require('../data/pricing.json'), require('../data/collections.json'));
  const p = list.find(x => (x.sizes || []).some(s => s.retailPrice > 5000));
  const price = p.sizes.find(s => s.retailPrice > 5000).retailPrice;
  const text = `${p.name} — ${price.toLocaleString('ru-RU')} ₽`;
  assert.deepEqual(G.inventedPrices(text, allowed), []);
});

test('выдуманная сумма ловится', () => {
  assert.deepEqual(G.inventedPrices('Ковёр 2x3 — 12 345 ₽', allowed), [12345]);
  assert.deepEqual(G.inventedPrices('Итого 1 234 567 ₽', allowed), [1234567]);
});

test('цена за погонный метр × длина дорожки допустима', () => {
  const list = require('../assets/pricing.js').prepare(require('../data/catalog.json'), require('../data/pricing.json'), require('../data/collections.json'));
  const road = list.find(x => (x.sizes || []).some(s => s.perMeter && s.retailPrice));
  const perMeter = road.sizes.find(s => s.perMeter && s.retailPrice).retailPrice;
  const total = (perMeter * 3).toLocaleString('ru-RU');
  assert.deepEqual(G.inventedPrices(`ширина 0,8 м: ${total} ₽ за 3 м`, allowed), [], 'итог = метр × длина');
});

test('скидка 10 % и постоянные суммы магазина допустимы', () => {
  const list = require('../assets/pricing.js').prepare(require('../data/catalog.json'), require('../data/pricing.json'), require('../data/collections.json'));
  const p = list.find(x => (x.sizes || []).some(s => s.retailPrice > 5000));
  const price = p.sizes.find(s => s.retailPrice > 5000).retailPrice;
  const withDiscount = Math.round(price * 0.9).toLocaleString('ru-RU');
  assert.deepEqual(G.inventedPrices(`со скидкой 10 % — ${withDiscount} ₽`, allowed), []);
  assert.deepEqual(G.inventedPrices('доставка по Москве бесплатно при заказе от 10 000 ₽, за МКАД 1 300 ₽', allowed), []);
});

test('мелкие числа, проценты и текст без ₽ не проверяются', () => {
  assert.deepEqual(G.inventedPrices('до 30 000 ₽ и 10 % скидки', allowed), [], 'круглые пороги допустимы');
  assert.deepEqual(G.inventedPrices('2x3 м, 10 % скидки, 3 дня', allowed), []);
  assert.deepEqual(G.inventedPrices('', allowed), []);
});

test('реальные офлайн-ответы не содержат выдуманных цен', () => {
  const list = require('../assets/pricing.js').prepare(require('../data/catalog.json'), require('../data/pricing.json'), require('../data/collections.json'));
  const questions = ['Ковёр 2 на 3', 'Ковёр 2 на 3 за 40000', 'Есть иранский ковёр 2 на 2?', 'а размер 1,5 на 2,25 есть?',
    'Ковёр в прихожую, дорожка, длина 3 метра', 'Сколько стоит Paris 4140 PIGEON?'];
  for (const q of questions) {
    const r = ai.offline(q, {}, list, {}, 'site', {});
    const reply = r === null ? '' : (typeof r === 'string' ? r : r.reply);
    assert.deepEqual(G.inventedPrices(reply, allowed), [], `выдуманная цена в ответе на «${q}»: ${reply}`);
  }
});
