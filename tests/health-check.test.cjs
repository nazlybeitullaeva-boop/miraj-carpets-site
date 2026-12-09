'use strict';
// Серверная проверка работоспособности обращается к наличию без Origin (это не браузер).
// Чтение наличия разрешено без Origin, изменение данных — нет.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://health-check-test';
const { newDb } = require('pg-mem');
global.__mirazhTestPool = new (newDb().adapters.createPg().Pool)();

const call = async (body, headers = {}) => {
  let status = 200, data;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await require('../api/catalog.js')({ method: 'POST', body, headers: { 'x-requested-with': 'Mirazh', 'x-forwarded-for': '10.9.9.9', ...headers }, socket: { remoteAddress: '10.9.9.9' } }, res);
  return { status, data };
};

test('проверка наличия без Origin: 200 и source', async () => {
  const r = await call({ action: 'stock-db', ids: ['kovry-opt-48492'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(['db', 'unavailable'].includes(r.data.source));
});

test('действия, меняющие данные, без Origin по-прежнему отклоняются', async () => {
  const r = await call({ action: 'lead', kind: 'order', name: 'Тест', phone: '+7 911 000 00 00', items: [] });
  assert.equal(r.status, 403);
});

test('с чужим Origin — отказ', async () => {
  const r = await call({ action: 'stock-db', ids: ['kovry-opt-48492'] }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});
