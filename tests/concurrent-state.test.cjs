'use strict';
// ТЗ §31/П1: два запроса одного покупателя могут обрабатываться параллельно (двойной клик, сайт + Telegram).
// Раньше состояние чата сохранялось «последний записавший прав» — одна из реплик молча терялась.
// Теперь у строки есть версия: сохраняем только если никто не записал между чтением и записью,
// иначе состояния объединяются. Тесты фиксируют именно потерю обновлений.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://concurrency-test';
const { newDb } = require('pg-mem');
const memory = newDb();
const { Pool } = memory.adapters.createPg();
global.__mirazhTestPool = new Pool();

const S = require('../lib/sales.cjs');

const db = () => require('../lib/db.cjs').db();

test('параллельные сохранения не теряют правки друг друга', async () => {
  const p = await db();
  const key = 'chat-parallel-1';

  const first = await S.loadState(p, key);
  first.prefs.size = [2, 3];
  first.stage = 'needs';
  await S.saveState(p, key, first);

  // Два «одновременных» запроса читают одно состояние
  const a = await S.loadState(p, key);
  const b = await S.loadState(p, key);
  assert.equal(a._version, b._version, 'оба запроса прочитали одну версию');

  a.prefs.colors = ['Бежевый'];
  a.shown = ['id-1'];
  b.prefs.budget = 30000;
  b.shown = ['id-2'];
  b.stage = 'interest';

  await S.saveState(p, key, a);   // первая запись проходит
  await S.saveState(p, key, b);   // вторая видит конфликт версий и объединяется

  const final = await S.loadState(p, key);
  assert.deepEqual(final.prefs.size, [2, 3], 'размер из прошлой реплики сохранён');
  assert.deepEqual(final.prefs.colors, ['Бежевый'], 'цвет из первого запроса не потерян');
  assert.equal(final.prefs.budget, 30000, 'бюджет из второго запроса не потерян');
  assert.deepEqual(final.shown, ['id-1', 'id-2'], 'показанные модели объединены');
  assert.equal(final.stage, 'interest', 'этап воронки только растёт');
});

test('версия растёт при каждом сохранении', async () => {
  const p = await db();
  const key = 'chat-parallel-2';
  const s0 = await S.loadState(p, key);
  await S.saveState(p, key, s0);                       // создаёт строку с версией 1
  const s1 = await S.loadState(p, key);
  assert.ok(Number.isInteger(s1._version), 'после первого сохранения версия есть');
  await S.saveState(p, key, s1);
  const s2 = await S.loadState(p, key);
  assert.ok(s2._version > s1._version, `версия должна расти: ${s1._version} → ${s2._version}`);
});

test('сессия покупки не подменяется при слиянии, фокус и «лайк» не теряются', async () => {
  const p = await db();
  const key = 'chat-parallel-3';
  const base = await S.loadState(p, key);
  base.focus = null;
  await S.saveState(p, key, base);

  const a = await S.loadState(p, key);
  const b = await S.loadState(p, key);
  a.focus = { id: 'kovry-opt-1', size: '2x3' };
  b.likedId = 'kovry-opt-2';
  b.prefs.budget = 20000;
  await S.saveState(p, key, a);
  await S.saveState(p, key, b);

  const final = await S.loadState(p, key);
  assert.equal(final.focus && final.focus.id, 'kovry-opt-1', 'выбранный ковёр сохранён');
  assert.equal(final.likedId, 'kovry-opt-2', '«нравится» сохранён');
  assert.equal(final.purchaseSessionId, base.purchaseSessionId, 'сессия покупки не меняется при слиянии');
});

test('слияние состояний: правила без базы данных', () => {
  const latest = { stage: 'interest', prefs: { size: [2, 3] }, shown: ['a'], focusedRoom: 'Гостиная', purchaseSessionId: 'ps-1', asked: 2 };
  const mine = { stage: 'needs', prefs: { colors: ['Бежевый'] }, shown: ['b'], likedId: 'x', purchaseSessionId: 'ps-2', asked: 5 };
  const m = S.mergeStates(latest, mine);
  assert.equal(m.stage, 'interest', 'этап не откатывается');
  assert.deepEqual(m.prefs, { size: [2, 3], colors: ['Бежевый'] }, 'настройки объединяются');
  assert.deepEqual(m.shown, ['a', 'b']);
  assert.equal(m.likedId, 'x');
  assert.equal(m.purchaseSessionId, 'ps-1', 'сессия берётся из актуального состояния');
  assert.equal(m.asked, 5);
});

test('сохранение работы со строкой без версии (старая база) не падает', async () => {
  const p = await db();
  const key = 'chat-parallel-legacy';
  await p.query('INSERT INTO mirazh_ai_state(chat_key,state,version) VALUES($1,$2,0)', [key, JSON.stringify({ stage: 'needs', prefs: { size: [2, 2] } })]);
  const s = await S.loadState(p, key);
  s.prefs.budget = 25000;
  await S.saveState(p, key, s);
  const final = await S.loadState(p, key);
  assert.deepEqual(final.prefs.size, [2, 2]);
  assert.equal(final.prefs.budget, 25000);
});
