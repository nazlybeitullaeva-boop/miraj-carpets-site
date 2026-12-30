'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../lib/supplier-sync.cjs');
const {availability,current} = require('../lib/current-catalog.cjs');
const inv = require('../lib/inventory.cjs');
test('supplier variants: ambiguous counts, blocked orders and decimal separator',()=>{
  const products = [{id:1,inStock:'нет данных'}, {id:2,inStock:'2,0 шт',canBuy:'false'}, {id:3,inStock:-1}];
  const rows = sync.variantsOf({products},{},'test');
  assert.deepEqual(rows.map(v=>v.qty),[null,2,0]);
  assert.equal(rows[1].canBuy,false);
});
test('failed card lookup clears old quantity without claiming a sellout',()=>{
  const size={supplierVariantId:'v',stockQty:4};
  const stats=sync.applyToCatalog([{supplier:'s',sizes:[size]}],{s:new Map()},new Date().toISOString(),{doubt:new Set(['v'])});
  assert.equal(stats.unverified,1);
  assert.equal(size.stockQty,undefined);
  assert.equal(availability(size),undefined);
});
test('every mapped size uses its own supplier ID including ZENITH 31444B',()=>{
  const catalog=structuredClone(current());
  const live={}, at=new Date().toISOString();
  let i=0;
  for(const p of catalog) for(const s of p.sizes){
    if (!s.supplierVariantId || !p.supplier) continue;
    const map=live[p.supplier] ||= new Map();
    map.set(String(s.supplierVariantId),{qty:i++%5});
  }
  sync.applyToCatalog(catalog,live,at);
  for(const p of catalog) for(const s of p.sizes){
    if (!s.supplierVariantId || !p.supplier) continue;
    const qty=live[p.supplier].get(String(s.supplierVariantId)).qty;
    assert.equal(s.stockQty,qty);
    assert.equal(availability(s),'https://schema.org/'+(qty?'InStock':'OutOfStock'));
  }
  assert.ok(catalog.some(p=>p.name.includes('ZENITH 31444B') && p.sizes.length));
});
test('partial snapshots retain original timestamps and expire',()=>{
  const size={label:'2x3',stockStatus:'В наличии у поставщика',stockCheckedAt:'2020-01-01T00:00:00Z',stockQty:5};
  assert.equal(inv.variantOf({id:'p'},size).checkedAt,size.stockCheckedAt);
  assert.equal(availability(size),undefined);
  assert.equal(availability({...size,stockQty:null,stockCheckedAt:new Date().toISOString()}),'https://schema.org/InStock');
});

test('new dimensions retain shape and do not duplicate on the next pass',()=>{
  const sku={1:[{ID:1,CODE:'RAZMER',VALUES:{7:{NAME:'1,5x1,5'}}},
                {ID:2,CODE:'FORMA',VALUES:{9:{NAME:'OV'}}}]};
  const [v]=sync.variantsOf({id:42,products:[{id:7,tree:{PROP_1:7,PROP_2:9},inStock:'3'}]},sku,'test');
  const p={id:'test-42',supplier:'test.ru',sizes:[]};
  const live={'test.ru':new Map([['7',v]])};
  for(let i=0;i<2;i++) sync.applyToCatalog([p],live,new Date().toISOString());
  assert.equal(p.sizes.length,1);
  assert.equal(p.sizes[0].label,'1,5x1,5 м · круглый');
  assert.equal(p.sizes[0].stockQty,3);
});
