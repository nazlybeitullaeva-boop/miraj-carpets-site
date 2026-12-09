'use strict';
// ТЗ §13–15: распознавание скриншотов, тип изображения, объединение текста и фото в один запрос.
// Здесь проверяется «сухая» логика без обращения к модели (сеть в тестах не нужна).
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../lib/vision.cjs');

test('тип вложения: скриншот карточки, фото ковра, интерьер, чек', () => {
  assert.equal(V.typeOf({ kind: 'carpet', text: 'Paris 4140 PIGEON', size: '2x3' }), 'screenshot', 'скриншот с артикулом — это карточка товара');
  assert.equal(V.typeOf({ kind: 'interior', screenshot: true, size: '2x3' }), 'screenshot', 'модель пометила скриншот — верим флагу');
  assert.equal(V.typeOf({ kind: 'carpet' }), 'carpet', 'фото ковра без текста — не скриншот');
  assert.equal(V.typeOf({ kind: 'interior' }), 'interior');
  assert.equal(V.typeOf({ kind: 'receipt' }), 'receipt');
  assert.equal(V.typeOf({}), 'other');
});

test('скриншот с артикулом: поиск идёт по модели и размеру, подпись покупателя сохраняется', () => {
  const q = V.query({ kind: 'carpet', text: 'Paris 4140 PIGEON', size: '1,5x2,25', colors: [] }, 'этот нравится, но дорого');
  assert.match(q, /Paris 4140 PIGEON/);
  assert.match(q, /1,5x2,25/);
  assert.match(q, /цена и наличие/);
  assert.match(q, /дорого/, 'текст покупателя не теряется — фото и текст идут одним запросом');
});

test('скриншот без артикула: ищем по размеру и цвету, модель не выдумываем', () => {
  const q = V.query({ kind: 'carpet', screenshot: true, text: '', size: '2x3', colors: ['бежевый'] });
  assert.match(q, /2x3/);
  assert.match(q, /бежевый/);
  assert.doesNotMatch(q, /Paris|AMIRAL/, 'конкретная модель не придумывается');
});

test('фото комнаты: подбор под интерьер, размер и стиль учитываются', () => {
  const q = V.query({ kind: 'interior', room: 'гостиная', style: 'современный', colors: ['серый'], screenshot: false });
  assert.match(q, /в гостиную/);
  assert.match(q, /современный/);
  assert.match(q, /серый/);
  assert.match(q, /под интерьер/);
});

test('капчa подписи не раздувает запрос', () => {
  const long = 'а'.repeat(900);
  const q = V.query({ kind: 'carpet', text: 'AMIRAL 23408', colors: [] }, long);
  assert.ok(q.length < 600, 'запрос остаётся коротким: ' + q.length);
});
