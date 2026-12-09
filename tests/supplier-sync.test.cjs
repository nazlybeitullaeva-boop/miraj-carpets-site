'use strict';
// Разбор каталога поставщика и запись подтверждённых остатков — на синтетическом примере
// (это НЕ данные поставщика: проверяем только логику, сеть не используется).
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/supplier-sync.cjs');

const HTML = `<html><body><a href="/catalog/turtsiya/">Турция</a>
<script>
  let x = { items: [
    { id: 48492, name: 'AMANA 3444A', url: '/catalog/turtsiya/amana/a/', products: {
        'v1': { id: 101, inStock: '3', name: '2x3', tree: { PROP_1: 7, PROP_2: 9 } },
        'v2': { id: 102, inStock: '0', name: '3x4', tree: { PROP_1: 8, PROP_2: 9 } },
        'v3': { id: 103, inStock: '',  name: '2x4', tree: { PROP_1: 9, PROP_2: 9 } }
    } }
  ], skuProps: { 1: [ {ID: 1, CODE: 'RAZMER', VALUES: {7: {NAME: '2x3'}, 8: {NAME: '3x4'}, 9: {NAME: '2x4'}}} ],
                  2: [ {ID: 2, CODE: 'FORMA', VALUES: {9: {NAME: 'прямоугольный'}}} ] },
     pagination: { totalRecords: 250 } };
</script></body></html>`;

test('разбор страницы поставщика: находятся все варианты и количество', () => {
  const parsed = S.parseItems(HTML);
  assert.ok(parsed && parsed.items.length === 1, 'items найдены');
  const variants = S.variantsOf(parsed.items[0], parsed.skuProps, 'kovry-opt');
  assert.equal(variants.length, 3);
  assert.deepEqual(variants.map(v => v.qty), [3, 0, null], 'нет числа — null, а не 0');
  assert.equal(variants[0].size, '2x3');
  assert.equal(variants[0].productId, 'kovry-opt-48492');
});

test('блок кода с вложенными объектами вырезается целиком', () => {
  const block = S.extractBlock('x = { items: [ {a:{b:1}} ], skuProps: {} };', 'items');
  assert.equal(block.replace(/\s+/g, ''), '[{a:{b:1}}]');
});

test('подтверждённые остатки попадают в каталог, остальные — «Наличие уточняется»', () => {
  const catalog = [{ id: 'p1', supplier: 'kovry-opt.ru', sizes: [
    { label: '2x3 м', supplierVariantId: '101', stockStatus: 'В наличии у поставщика' },
    { label: '3x4 м', supplierVariantId: '102', stockStatus: 'В наличии у поставщика' },
    { label: '2x4 м', supplierVariantId: '103', stockStatus: 'В наличии у поставщика' },
    { label: '5x5 м', supplierVariantId: '999', stockStatus: 'В наличии у поставщика' }
  ] }];
  const live = new Map([['101', { qty: 3 }], ['102', { qty: 0 }], ['103', { qty: null }]]);
  const stats = S.applyToCatalog(catalog, { 'kovry-opt.ru': live }, '2026-12-09T22:00:00Z');
  const byId = Object.fromEntries(catalog[0].sizes.map(s => [s.supplierVariantId, s]));
  assert.equal(byId['101'].stockStatus, 'В наличии у поставщика');
  assert.equal(byId['101'].stockQty, 3);
  assert.equal(byId['102'].stockStatus, 'Нет в наличии');
  assert.equal(byId['103'].stockStatus, 'Наличие уточняется');
  assert.equal(byId['999'].stockStatus, 'Наличие уточняется');
  assert.equal(stats.confirmed, 2);
  assert.equal(stats.unverified, 2);
  assert.equal(byId['101'].stockCheckedAt, '2026-12-09T22:00:00Z');
});

test('без доступов синхронизация не запускается и ничего не портит', async () => {
  const saved = { login: process.env.SUPPLIER_LOGIN, pass: process.env.SUPPLIER_PASSWORD };
  delete process.env.SUPPLIER_LOGIN; delete process.env.SUPPLIER_PASSWORD;
  assert.equal(S.credentials(), null);
  const r = await S.run({});
  assert.equal(r.ok, false);
  assert.equal(r.skipped, 'нет SUPPLIER_LOGIN/SUPPLIER_PASSWORD');
  if (saved.login) process.env.SUPPLIER_LOGIN = saved.login;
  if (saved.pass) process.env.SUPPLIER_PASSWORD = saved.pass;
});
