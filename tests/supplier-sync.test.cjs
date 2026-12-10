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
  assert.equal(byId['999'].stockStatus, 'Нет в наличии', 'размера нет в полном обходе — заказать нельзя');
  // нулевой остаток и размер, которого нет в списке кабинета, — это «нет в наличии»;
  // «уточняется» остаётся только там, где нет ни числа, ни признака заказа
  assert.equal(stats.confirmed, 1);
  assert.equal(stats.outOfStock, 2);
  assert.equal(stats.unverified, 1);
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

test('вход с cookie: обход разделов работает, без cookie — нет (проверка на локальном сервере)', async () => {
  const http = require('node:http');
  const PAGE = `<html><a href="/catalog/turtsiya/">Турция</a><script>var d={items:[
      {id:777,name:'AMANA 1',url:'/x/',products:{a:{id:9001,inStock:'4',name:'2x3',tree:{PROP_1:7}}}}],skuProps:{1:[{ID:1,CODE:'RAZMER',VALUES:{7:{NAME:'2x3'}}}]}};</script></html>`;
  const AUTHFORM = '<input name="USER_PASSWORD">';
  let gets = 0, withCookie = 0;
  const srv = http.createServer((req, res) => {
    if (req.method === 'POST') {
      res.writeHead(200, { 'set-cookie': 'PHPSESSID=ok; path=/', 'content-type': 'text/html; charset=utf-8' });
      return res.end(PAGE.replace('var d=', 'var d='));
    }
    gets++;
    const ok = /PHPSESSID=ok/.test(String(req.headers.cookie || ''));
    if (ok) withCookie++;
    res.writeHead(ok ? 200 : 200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(ok ? PAGE : AUTHFORM);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const res = await S.readSupplier('http://127.0.0.1:' + port, { login: 'u', password: 'p' }, { pause: 0, maxPages: 5 });
    srv.close();
    assert.equal(res.diag.needPassword, false);
    assert.equal(res.variants.length, 1, 'вариант найден на странице раздела');
    assert.equal(res.variants[0].qty, 4);
    assert.equal(res.diag.pages, 1, 'обработана одна страница раздела');
    assert.ok(withCookie >= 1, 'cookie авторизации передаётся в запросах разделов');
  } finally { try { srv.close(); } catch {} }
});

test('оборванный обход не превращает подтверждённые остатки в «уточняется»', () => {
  const make = () => [{ id: 'p1', supplier: 'kovry-opt.ru', sizes: [
    { label: '2x3 м', supplierVariantId: '101', stockStatus: 'В наличии у поставщика', stockQty: 3 }
  ] }];
  const live = new Map([['101', { qty: 3 }]]);
  // полный обход: варианта нет в выборке → честно «уточняется»
  const full = make();
  let st = S.applyToCatalog(full, { 'kovry-opt.ru': new Map() }, '2026-12-09T23:00:00Z');
  assert.equal(full[0].sizes[0].stockStatus, 'Нет в наличии');
  assert.equal(st.outOfStock, 1);
  // неполный обход: держим последнее подтверждение
  const partial = make();
  st = S.applyToCatalog(partial, { 'kovry-opt.ru': live }, '2026-12-09T23:00:00Z', { partialHosts: new Set(['kovry-opt.ru']) });
  assert.equal(partial[0].sizes[0].stockStatus, 'В наличии у поставщика');
  assert.equal(partial[0].sizes[0].stockQty, 3);
  assert.equal(st.kept, 0);
  const partial2 = make();
  st = S.applyToCatalog(partial2, { 'kovry-opt.ru': new Map() }, '2026-12-09T23:00:00Z', { partialHosts: new Set(['kovry-opt.ru']) });
  assert.equal(partial2[0].sizes[0].stockStatus, 'В наличии у поставщика', 'остаток не потерян');
  assert.equal(st.kept, 1);
});

test('сессия кабинета истекает на середине — вход повторяется, обход продолжается', async () => {
  const http = require('node:http');
  const P = (extra) => `<html><a href="/catalog/turtsiya/">Турция</a><script>var d={items:[
    {id:1,name:'A',products:{a:{id:11,inStock:'2',name:'2x3',tree:{PROP_1:7}}}}],skuProps:{1:[{ID:1,CODE:'RAZMER',VALUES:{7:{NAME:'2x3'}}}]}};</script>${extra || ''}</html>`;
  let session = 's1', n = 1, served = 0;
  const srv = http.createServer((req, res) => {
    if (req.method === 'POST') {
      session = 's' + (++n);
      res.writeHead(200, { 'set-cookie': 'PHPSESSID=' + session + '; path=/' });
      return res.end(P('<a href="/catalog/turtsiya/amana/">Amana</a>'));
    }
    served++;
    if (served === 2) session = 'expired-' + session; // сессия «протухла» после первой страницы
    const ok = String(req.headers.cookie || '').includes('PHPSESSID=' + session + ';') || String(req.headers.cookie || '').endsWith('PHPSESSID=' + session);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(ok ? P() : '<input name="USER_PASSWORD">');
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const res = await S.readSupplier('http://127.0.0.1:' + port, { login: 'u', password: 'p' }, { pause: 0, maxPages: 6 });
    assert.equal(res.diag.failures, 0, 'ни одна страница не потеряна: ' + JSON.stringify(res.diag));
    assert.ok(res.diag.pages >= 2, 'обход продолжился после повторного входа');
    assert.ok(res.variants.length >= 2);
  } finally { try { srv.close(); } catch {} }
});

test('правила наличия: ноль и «нельзя купить» — нет в наличии, нет числа и нет признака — уточняется', () => {
  const mk = () => [{ id: 'p', supplier: 'kovry-opt.ru', sizes: [
    { label: '1', supplierVariantId: 'a' }, { label: '2', supplierVariantId: 'b' },
    { label: '3', supplierVariantId: 'c' }, { label: '4', supplierVariantId: 'd' },
    { label: '5', supplierVariantId: 'e' }, { label: '6', supplierVariantId: 'f' }
  ] }];
  const live = new Map([
    ['a', { qty: 4, canBuy: true }],    // количество есть
    ['b', { qty: 0, canBuy: true }],    // ноль
    ['c', { qty: 7, canBuy: false }],   // кабинет запрещает заказ
    ['d', { qty: null, canBuy: true }], // заказать можно, число не сообщено
    ['e', { qty: null, canBuy: null }]  // ничего не известно
  ]);
  const catalog = mk();
  const st = S.applyToCatalog(catalog, { 'kovry-opt.ru': live }, '2026-12-10T00:00:00Z');
  const by = Object.fromEntries(catalog[0].sizes.map(s => [s.supplierVariantId, s]));
  assert.equal(by.a.stockStatus, 'В наличии у поставщика');
  assert.equal(by.b.stockStatus, 'Нет в наличии');
  assert.equal(by.c.stockStatus, 'Нет в наличии', 'canBuy=false — заказать нельзя');
  assert.equal(by.d.stockStatus, 'В наличии у поставщика');
  assert.equal(by.e.stockStatus, 'Наличие уточняется');
  assert.equal(by.f.stockStatus, 'Нет в наличии', 'размера нет в полном обходе — заказать нельзя');
  assert.equal(st.outOfStock, 3);
});

test('полный обход решает судьбу всех размеров: отсутствие в каталоге = нет в наличии', () => {
  const catalog = [{ id: 'p', supplier: 'carpet.msk.ru', sizes: [
    { label: '1', supplierVariantId: 'x' }, { label: '2', supplierVariantId: 'y' }
  ] }];
  const st = S.applyToCatalog(catalog, { 'carpet.msk.ru': new Map() }, '2026-12-10T00:00:00Z');
  assert.equal(catalog[0].sizes.every(s => s.stockStatus === 'Нет в наличии'), true);
  assert.equal(st.outOfStock, 2);
  assert.equal(st.unverified, 0);
});

test('JS-объект поставщика разбирается как данные, без исполнения кода', () => {
  const S2 = require('../lib/supplier-sync.cjs');
  const obj = "{ items: [ {id: 5, name: 'Amana', inStock: '3', canBuy: true, }, ], }";
  const parsed = S2.parseItems(`<script>var d = ${obj};</script>`);
  assert.equal(parsed.items[0].name, 'Amana');
  // вредоносный код не исполняется: попытка выйти за пределы данных не даёт результата
  const evil = "{ items: [ {id: 1, name: (function(){return process.env.SUPPLIER_PASSWORD})()} ] }";
  const parsedEvil = S2.parseItems(`<script>var d = ${evil};</script>`);
  assert.equal(parsedEvil, null, 'код не выполняется, блок отбрасывается');
});
