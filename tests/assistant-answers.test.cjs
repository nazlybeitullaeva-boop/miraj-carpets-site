'use strict';
// Качество ответов ассистента без модели (офлайн-режим): покупатель должен получать
// полезный ответ по существу, а не техническую отписку. Эти тесты фиксируют разбор
// реальных слабых мест, найденных при прогоне диалогов (scripts/assistant-smoke.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../lib/ai.cjs');
const P = require('../assets/pricing.js');

const list = P.prepare(require('../data/catalog.json'), require('../data/pricing.json'), require('../data/collections.json'))
  .filter(x => x.minPrice);
const ask = (q, opts = {}) => {
  const r = ai.offline(q, {}, list, {}, 'site', opts);
  return r === null ? null : (typeof r === 'string' ? r : r.reply);
};

test('бюджет «за 40000» понимается как цена, а не превращается в поиск по слову 40000', () => {
  const pq = ai.parseQuery('Ковёр 2 на 3 за 40000');
  assert.equal(pq.budget, 40000);
  assert.deepEqual(pq.sz, [2, 3]);
  assert.ok(!pq.words.includes('40000'), 'число-бюджет не должно попадать в поисковые слова');
  const reply = ask('Ковёр 2 на 3 за 40000');
  assert.match(reply, /₽/, 'должны быть варианты с ценами, а не «ничего не нашлось»');
  assert.doesNotMatch(reply, /ничего не нашлось/i);
});

test('нет нужной формы в названном размере — говорим прямо и показываем, что есть', () => {
  const reply = ask('прямоугольный 2 на 2');
  assert.match(reply, /Прямоугольного 2x2 м нет/);
  assert.match(reply, /₽/, 'в ответе есть варианты с ценами');
  assert.doesNotMatch(reply, /Обновите страницу|уточните вопрос/i);
});

test('«спасибо, понятно» получает вежливый ответ, а не «уточните вопрос»', () => {
  for (const q of ['спасибо', 'Спасибо, понятно', 'Спасибо большое!', 'Всё ясно', 'ок, спасибо за помощь']) {
    assert.match(String(ai.rules(q, {}, list, {})), /Пожалуйста/, q);
  }
});

test('площадь комнаты даёт рекомендацию размера при любом регистре', () => {
  for (const q of ['Гостиная 20 м²', 'гостиная 20 метров', 'Какой размер нужен для гостиной 18 метров?']) {
    const advice = ai.expertAnswer(q) || '';
    assert.match(advice, /2x3 или 2,4x3,4/, q);
  }
});

test('дорожка под названную длину считается за погонный метр без выдуманных цен', () => {
  const reply = ask('Ковёр в прихожую, дорожка, длина 3 метра');
  assert.match(reply, /за 1 м/);
  assert.match(reply, /за 3 м/);
  const perMeter = 2880; // 0,8x25 м·дорожка в каталоге — цена за 1 м
  assert.match(reply, new RegExp((perMeter * 3).toLocaleString('ru-RU').replace(/\u00a0/g, '\\s')), 'итог = цена за метр × длина');
});

test('передача владельцу объясняет покупателю, что дальше — по причине обращения', () => {
  assert.match(ai.handoffIntro('discount'), /скидк/i);
  assert.match(ai.handoffIntro('delivery'), /доставк/i);
  assert.match(ai.handoffIntro('returns'), /возврат/i);
  assert.match(ai.handoffIntro(''), /владел/i, 'без причины — общая формулировка');
  const text = ai.handoffText('Цена 45 000 ₽. Уточню и вернусь.', 'З-100', null, 'discount');
  assert.match(text, /45 000/);
  assert.match(text, /З-100/);
  assert.match(text, /скидк/i, 'покупатель видит, что вопрос у владельца');
  assert.doesNotMatch(text, /вернусь/);
});

test('ответы офлайна не содержат технических отписок и служебных слов', () => {
  const questions = ['Есть ковёр 2 на 3?', 'Доставка в Крым?', 'Можно вернуть ковёр?', 'Ковёр под заказ 6 на 10 бывает?',
    'Сколько стоит Paris 4140 PIGEON?', 'У меня кошка, ковёр нужен немаркий', 'Есть ли рассрочка?', 'Привет'];
  for (const q of questions) {
    const reply = ask(q) || '';
    assert.doesNotMatch(reply, /Обновите страницу|Сервис временно недоступен|повторите позже/i, q);
    assert.doesNotMatch(reply, /\bhandoff\b|промпт|api[- ]?key|TypeError/i, q);
  }
});
