'use strict';
// ТЗ §5: индикатор наличия — пять состояний, доступность, никаких emoji.
const test = require('node:test');
const assert = require('node:assert');
const lamp = require('../assets/stock-lamp.js');

test('определение состояния из строки поставщика и кабинета', () => {
  const cases = [
    ['В наличии', 'in'], ['В наличии у поставщика', 'in'], ['Нет в наличии', 'out'],
    ['Распродан', 'out'], ['Под заказ', 'order'], ['Наличие уточняется', 'unknown'],
    ['Уточняется у поставщика', 'unknown'], ['Осталось мало', 'low'], ['Последний размер', 'low']
  ];
  for (const [raw, want] of cases) assert.equal(lamp.detect(raw), want, raw);
});

test('остаток: 1–3 единицы → «осталось мало», ноль → нет в наличии, отсутствие числа не выдумываем', () => {
  assert.equal(lamp.detect('В наличии', 2), 'low');
  assert.equal(lamp.detect('В наличии', 0), 'out');
  assert.equal(lamp.detect('В наличии', ''), 'in');
  assert.equal(lamp.detect('В наличии', null), 'in');
  assert.equal(lamp.detect('нет данных'), 'unknown');
});

test('пять состояний рендерятся валидной разметкой с классом состояния', () => {
  for (const k of lamp.KEYS) {
    const html = lamp.render(k);
    assert.match(html, new RegExp('sl--' + k));
    assert.match(html, /role="img"/);
    assert.match(html, /aria-label="[^"]+"/);
    assert.match(html, /<svg /);
  }
});

test('цвет — не единственный признак: у состояний разные подписи и разные формы', () => {
  assert.match(lamp.render('out'), /Нет в наличии/);
  assert.match(lamp.render('order'), /Под заказ/);
  assert.match(lamp.render('unknown'), /Наличие уточняется/);
  const order = lamp.render('order'), out = lamp.render('out'), unknown = lamp.render('unknown');
  assert.match(order, /stroke-dasharray/, 'под заказ — пунктирный абажур');
  assert.match(out, /M9.3 11.3h5.4/, 'нет в наличии — погасшая черта');
  assert.match(unknown, /<text/, 'уточняется — знак вопроса');
});

test('фактический остаток показывается только когда поставщик его дал', () => {
  assert.match(lamp.render('Осталось мало', { qty: 2 }), /Осталось 2 штуки/);
  assert.match(lamp.render('Осталось мало', { qty: 1 }), /Осталось 1 штука/);
  assert.ok(!/штук/.test(lamp.render('В наличии')));
  // нарочно нечисловой остаток: число не выдумываем
  assert.match(lamp.render('В наличии', { qty: 'много' }), /В наличии/);
});

test('никаких emoji и «свечей»: только SVG и текст', () => {
  const html = lamp.render('В наличии');
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html), 'emoji запрещены');
  assert.ok(!/свеч/i.test(html));
});

test('доступность: анимация отключается при prefers-reduced-motion, текст крупный на мобильных', () => {
  assert.match(lamp.css, /prefers-reduced-motion: reduce/);
  assert.match(lamp.css, /max-width:420px/);
  assert.match(lamp.css, /html\[data-theme="dark"\]/);
});

test('компактный и полный размеры отличаются', () => {
  assert.match(lamp.render('in', { compact: true }), /sl--compact/);
  assert.match(lamp.render('in', { full: true }), /sl--full/);
  assert.match(lamp.render('in', { full: true }), /<svg[^>]*width="30"/);
  assert.match(lamp.render('in', { compact: true }), /<svg[^>]*width="22"/);
});
