'use strict';
// Барьер перед заказом: если база знает, что размер закончился, заявка не создаётся.
const test = require('node:test');
const assert = require('node:assert/strict');
const gate = require('../lib/stock-gate.cjs');

const catalog = [{ id: 'kovry-opt-1', supplier: 'kovry-opt.ru', sizes: [{ label: '2x3 м', supplierVariantId: 'v1' }, { label: '3x4 м', supplierVariantId: 'v2' }] }];
const row = (status, qty) => ({ variant_id: 'kovry-opt-1::2x3 м', product_id: 'kovry-opt-1', size_label: '2x3 м', status, qty, checked_at: new Date().toISOString(), source: 'supplier-sync', retail_price: null });
const pool = (rows) => ({ query: async () => ({ rows }) });

test('закончившийся размер не даёт оформить заказ', async () => {
  const r = await gate.checkOrder({ pool: pool([row('out', 0)]), items: [{ id: 'kovry-opt-1', size: '2x3 м' }], catalog });
  assert.equal(r.ok, false);
  assert.equal(r.blocked[0].size, '2x3 м');
  assert.equal(r.checked, 'db');
});

test('подтверждённый остаток пропускает заказ', async () => {
  const r = await gate.checkOrder({ pool: pool([row('in', 4)]), items: [{ id: 'kovry-opt-1', size: '2x3 м' }], catalog });
  assert.equal(r.ok, true);
});

test('неизвестный размер и недоступный поставщик не блокируют продажу', async () => {
  const r = await gate.checkOrder({ pool: pool([{ ...row('unknown', null), status: 'unknown' }]), items: [{ id: 'kovry-opt-1', size: '3x4 м' }], catalog });
  assert.equal(r.ok, true, 'без доступов поставщика заявка сохраняется, а не теряется');
});
