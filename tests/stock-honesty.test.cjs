'use strict';
// Честность наличия: статический остаток из старого импорта не должен выглядеть как «в наличии».
// Требования: без подтверждённого числа или свежей отметки проверки — «Наличие уточняется»;
// закончившийся у поставщика размер нельзя оформить в заказ.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://stock-honesty-test';
const { newDb } = require('pg-mem');
const memory = newDb();
const { Pool } = memory.adapters.createPg();
global.__mirazhTestPool = new Pool();

const INV = require('../lib/inventory.cjs');
const P = require('../assets/pricing.js');
const db = () => require('../lib/db.cjs').db();

const hoursAgo = h => new Date(Date.now() - h * 3600e3).toISOString();

test('«в наличии» без числа остатка и без отметки — это «Уточняется»', () => {
  const status = INV.variantOf(
    { id: 'p1', supplier: 'kovry-opt.ru' },
    { label: '2x3 м', stockStatus: 'В наличии у поставщика', retailPrice: 10000 }
  ).status;
  assert.equal(status, 'unknown', 'старая статическая отметка — не подтверждение');
});

test('«в наличии» с числом и свежей отметкой — подтверждённое наличие, со старой — «Уточняется»', () => {
  const fresh = INV.variantOf({ id: 'p2' }, { label: '2x3 м', stockStatus: 'В наличии', stockQty: 7, stockCheckedAt: hoursAgo(1) });
  assert.equal(fresh.status, 'in');
  const old = INV.variantOf({ id: 'p2' }, { label: '2x3 м', stockStatus: 'В наличии', stockQty: 7, stockCheckedAt: hoursAgo(72) });
  assert.equal(old.status, 'unknown', 'число проверено давно — показываем «уточняется»');
  const low = INV.variantOf({ id: 'p2' }, { label: '2x3 м', stockStatus: 'В наличии', stockQty: 1, stockCheckedAt: hoursAgo(1) });
  assert.equal(low.status, 'low');
});

test('«нет в наличии» от поставщика не превращается в наличие', () => {
  const out = INV.variantOf({ id: 'p3' }, { label: '2x3 м', stockStatus: 'Нет в наличии', stockQty: 0 });
  assert.equal(out.status, 'out');
  const zero = INV.variantOf({ id: 'p3' }, { label: '2x3 м', stockStatus: 'В наличии', stockQty: 0, stockCheckedAt: hoursAgo(1) });
  assert.equal(zero.status, 'out');
});

test('витрина показывает «Наличие уточняется» вместо непроверенного «В наличии»', () => {
  const list = P.prepare(require('../data/catalog.json'), require('../data/pricing.json'), require('../data/collections.json'));
  const statuses = new Set();
  for (const p of list) for (const s of p.sizes) statuses.add(s.stockStatus);
  for (const p of list) for(const s of p.sizes) if (/^(В наличии|Осталось мало)/.test(s.stockStatus)) assert.ok(INV.isFresh(s.stockCheckedAt || s.checkedAt), 'только свежий остаток');
});

test('availability: старое подтверждение отдаётся как «Уточняется» с прежним статусом', async () => {
  const p = await db();
  await p.query(`INSERT INTO mirazh_stock_variants(variant_id,product_id,size_label,supplier,qty,supplier_status,status,source,checked_at)
    VALUES('v-old','p-old','2x3 м','kovry-opt.ru',5,'in','in','supplier',$1)`, [new Date(Date.now() - 72 * 3600e3).toISOString()]);
  const rows = await INV.availability(p, { productIds: ['p-old'] });
  assert.equal(rows[0].status, 'unknown');
  assert.equal(rows[0].label, 'Уточняется');
  assert.equal(rows[0].lastStatus, 'in', 'прежний статус виден в CRM');
  assert.equal(rows[0].stale, true);
});

test('заказ на закончившийся размер блокируется, «уточняется» — нет', async () => {
  const p = await db();
  const leads = require('../lib/leads.cjs');
  await p.query(`INSERT INTO mirazh_stock_variants(variant_id,product_id,size_label,supplier,qty,supplier_status,status,source,checked_at)
    VALUES('v-out','kovry-opt-9','2x3 м','kovry-opt.ru',0,'out','out','supplier',now())`);
  const blocked = await leads.checkStock(p, [{ id: 'kovry-opt-9', size: '2x3 м', qty: 1 }]);
  assert.equal(blocked.checked, true);
  assert.equal(blocked.blocked.length, 1, 'нулевой остаток блокирует заказ');

  const unknown = await leads.checkStock(p, [{ id: 'kovry-opt-unknown', size: '2x3 м', qty: 1 }]);
  assert.equal(unknown.blocked.length, 0);
  assert.equal(unknown.confirmed.length + unknown.unknown.length, 1, 'нет данных → заявка создаётся с пометкой');
});

test('API не даёт оформить заказ на размер, которого нет', async () => {
  const api = require('../api/catalog.js');
  const p = await db();
  await p.query(`INSERT INTO mirazh_stock_variants(variant_id,product_id,size_label,supplier,qty,supplier_status,status,source,checked_at)
    VALUES('v-out2','kovry-opt-48492','0,8x1,5 м','kovry-opt.ru',0,'out','out','supplier',now())`);
  let status = 200, data;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await api({ method: 'POST', body: { action: 'lead', kind: 'order', name: 'Тест', phone: '+7 911 000 11 22', items: [{ id: 'kovry-opt-48492', size: '0,8x1,5 м', qty: 1 }] },
    query: undefined, headers: { origin: 'https://kilim.site', 'x-requested-with': 'Mirazh', 'x-forwarded-for': '10.7.7.7' } }, res);
  assert.equal(status, 409, `ожидали 409, получили ${status}: ${JSON.stringify(data)}`);
  assert.match(String(data.error), /закончился у поставщика/);
  const cnt = (await p.query('SELECT count(*)::int AS n FROM mirazh_leads')).rows[0].n;
  assert.equal(cnt, 0, 'заявка не создаётся');
});
