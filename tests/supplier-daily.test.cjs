'use strict';
// Ежедневная синхронизация поставщиков: расписание 04:00 МСК, обнаружение изменений,
// уведомление о новых коллекциях с кнопками, добавление в каталог по подтверждению.
// Сети нет: кабинет, каталог и база — синтетические.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { newDb } = require('pg-mem');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://kilim-daily-test';

const S = require('../lib/schedule.cjs');
const C = require('../lib/supplier-changes.cjs');
const SC = require('../lib/supplier-collections.cjs');

// ---------- расписание ----------
test('полный обход планируется на 04:00 по Москве, а не «через N часов от старта»', () => {
  // 03:00 МСК (00:00 UTC) — ещё до обхода
  assert.equal(S.nextDaily('04:00', { from: new Date('2026-12-09T00:00:00Z') }).toISOString(), '2026-12-09T01:00:00.000Z');
  // ровно 04:00 МСК — уже следующий день, второй раз за сутки не запускаем
  assert.equal(S.nextDaily('04:00', { from: new Date('2026-12-09T01:00:00Z') }).toISOString(), '2026-12-10T01:00:00.000Z');
  // 15:00 МСК — ждём ночи
  assert.equal(S.nextDaily('04:00', { from: new Date('2026-12-09T12:00:00Z') }).toISOString(), '2026-12-10T01:00:00.000Z');
  // переход через год
  assert.equal(S.nextDaily('04:00', { from: new Date('2026-12-31T22:00:00Z') }).toISOString(), '2027-01-01T01:00:00.000Z');
  assert.match(S.describe(new Date('2026-12-10T01:00:00Z')), /10\.12\.2026 04:00/);
  assert.throws(() => S.nextDaily('4:00 вечера'), /ЧЧ:ММ/);
});

test('планировщик синхронизации встаёт на ежедневное расписание и не запускает обход сразу', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kilim-sync-'));
  const saved = { l: process.env.SUPPLIER_LOGIN, p: process.env.SUPPLIER_PASSWORD };
  process.env.SUPPLIER_LOGIN = 'test'; process.env.SUPPLIER_PASSWORD = 'test';
  const lines = [];
  try {
    // Прошлый обход «только что» — значит ждём 04:00, а не идём в кабинет при старте.
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', '.stock-sync-state.json'),
      JSON.stringify({ lastRun: new Date().toISOString(), engineVersion: require('../lib/supplier-sync.cjs').ENGINE }));
    const ctl = require('../lib/supplier-sync.cjs').start({ appDir: dir, log: m => lines.push(m) });
    const next = ctl.next();
    assert.ok(next instanceof Date, 'время следующего обхода известно');
    const hoursMsk = (next.getUTCHours() + 3) % 24;
    assert.equal(hoursMsk, 4, 'следующий обход — в 04:00 МСК');
    assert.ok(next.getTime() - Date.now() > 60 * 1000, 'обход не запускается в первые минуты после старта');
    assert.ok(lines.some(l => /полный обход ежедневно в 04:00 Europe\/Moscow/.test(l)), 'в журнале видно расписание');
    ctl.stop();
  } finally {
    if (saved.l) process.env.SUPPLIER_LOGIN = saved.l; else delete process.env.SUPPLIER_LOGIN;
    if (saved.p) process.env.SUPPLIER_PASSWORD = saved.p; else delete process.env.SUPPLIER_PASSWORD;
  }
});

// ---------- обнаружение изменений ----------
const CATALOG = [
  { id: 'kovry-opt-1', supplier: 'kovry-opt.ru', collection: 'AMANA', name: 'AMANA 1', sizes: [{ label: '2x3 м', supplierVariantId: '101' }] },
  { id: 'kovry-opt-2', supplier: 'kovry-opt.ru', collection: 'AMANA', name: 'AMANA 2', sizes: [{ label: '3x4 м', supplierVariantId: '102' }] }
];

test('новые модели, исчезнувшие товары и новые коллекции определяются по ленте кабинета', () => {
  const feed = { 'kovry-opt.ru': { products: [
    { supplierId: '1', name: 'AMANA 3444A', sizes: [{ label: '2x3 м' }] },
    { supplierId: '9', name: 'LOTUS 100', country: 'Турция', sizes: [{ label: '2x3 м' }, { label: '3x4 м' }] },
    { supplierId: '10', name: 'LOTUS 101', country: 'Турция', sizes: [{ label: '2x3 м' }] }
  ] } };
  const d = C.detect({ catalog: CATALOG, feed, completeHosts: new Set(['kovry-opt.ru']) });
  assert.deepEqual(d.newProducts.map(x => x.id), ['kovry-opt-9', 'kovry-opt-10']);
  assert.deepEqual(d.goneProducts.map(x => x.id), ['kovry-opt-2']);
  assert.equal(d.collections.length, 1);
  assert.equal(d.collections[0].id, 'kovry-opt:LOTUS');
  assert.equal(d.collections[0].models.length, 2);
  assert.equal(d.collections[0].sizes, 3);
});

test('оборванный обход не объявляет товары исчезнувшими, пустая лента — тоже', () => {
  const feed = { 'kovry-opt.ru': { products: [{ supplierId: '1', name: 'AMANA 3444A', sizes: [] }] } };
  const partial = C.detect({ catalog: CATALOG, feed, completeHosts: new Set() });
  assert.equal(partial.goneProducts.length, 0, 'при неполном обходе «исчезло» не пишем');
  const empty = C.detect({ catalog: CATALOG, feed: { 'kovry-opt.ru': { products: [] } }, completeHosts: new Set(['kovry-opt.ru']) });
  assert.equal(empty.goneProducts.length, 0, 'пустая лента — это сбой, а не распродажа');
});

test('название коллекции: из свойства товара, иначе из названия модели', () => {
  assert.equal(C.collectionOf({ name: 'AMANA 3444A YELLOW-CREAM' }), 'AMANA');
  assert.equal(C.collectionOf({ name: 'иранский ковёр', properties: { KOLLEKTSIYA: 'FARSI 1200' } }), 'FARSI 1200');
});

// ---------- база: журнал и дедупликация ----------
async function memPool() {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const p = new Pool();
  await p.query(require('../lib/schema.cjs'));
  return p;
}

test('журнал изменений и новые коллекции не дублируются при повторном обходе в тот же день', async () => {
  const p = await memPool();
  const data = { newProducts: [{ id: 'kovry-opt-9', name: 'LOTUS 100' }], goneProducts: [], collections: [{ id: 'kovry-opt:LOTUS', host: 'kovry-opt.ru', title: 'LOTUS', country: 'Турция', models: [{ id: 'kovry-opt-9', name: 'LOTUS 100' }], sizes: 1 }] };
  const first = await C.record(p, { report: { priceChanges: 2 }, detected: data });
  assert.equal(first.logged, 2, 'две записи: новые модели и цены');
  assert.equal(first.collections.length, 1, 'первое упоминание коллекции — повод для уведомления');
  const second = await C.record(p, { report: { priceChanges: 2 }, detected: data });
  assert.equal(second.logged, 2, 'строки того же дня обновляются, а не дублируются');
  assert.equal(second.collections.length, 0, 'второй раз коллекцию не предлагаем');
  assert.equal((await p.query('SELECT count(*)::int AS n FROM mirazh_supplier_changes')).rows[0].n, 2);
  assert.equal((await p.query('SELECT count(*)::int AS n FROM mirazh_supplier_collections')).rows[0].n, 1);
});

// ---------- уведомление с кнопками ----------
test('Кемалу уходит карточка коллекции с кнопками «Добавить» и «Не добавлять»', async () => {
  const p = await memPool();
  const rows = [{ id: 'kovry-opt:LOTUS', host: 'kovry-opt.ru', title: 'LOTUS', country: 'Турция', models: 2, sizes: 3, samples: [{ id: 'kovry-opt-9', name: 'LOTUS 100' }] }];
  const N = require('../lib/notify.cjs');
  const out = await SC.notifyNew(p, { rows, notify: payload => N.notify(p, payload) });
  assert.deepEqual(out.sent, ['kovry-opt:LOTUS']);
  const note = (await p.query('SELECT * FROM mirazh_notifications')).rows[0];
  assert.match(note.title, /Новая коллекция у поставщика: LOTUS/);
  assert.match(note.body, /Моделей: 2, размеров: 3/);
  const raw = (await p.query('SELECT keyboard FROM mirazh_notify_buttons WHERE dedupe_key=$1', ['collection:kovry-opt:LOTUS'])).rows[0].keyboard;
  const kb = typeof raw === 'string' ? JSON.parse(raw) : raw;
  assert.deepEqual(kb.inline_keyboard[0].map(b => b.callback_data), ['sc:add:kovry-opt:LOTUS', 'sc:skip:kovry-opt:LOTUS']);
});

// ---------- решения владельца ----------
function workDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kilim-cat-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'catalog.json'), JSON.stringify([CATALOG[0]], null, 1));
  fs.writeFileSync(path.join(dir, 'data', 'pricing.json'), JSON.stringify({ collections: { AMANA: { country: 'Турция', pricePerM2: 2300 } } }, null, 1));
  return dir;
}
const ROW = {
  id: 'kovry-opt:LOTUS', host: 'kovry-opt.ru', title: 'LOTUS', country: 'Турция', models: 1, sizes: 2,
  samples: [{ id: 'kovry-opt-9', name: 'LOTUS 100', sku: 'L100', sourceUrl: 'https://kovry-opt.ru/catalog/turtsiya/lotus/100/', sizes: [{ label: '2x3 м', supplierVariantId: '900', qty: 4 }, { label: '3x4 м', supplierVariantId: '901', qty: 0 }] }]
};

test('«Добавить» пишет модели в каталог и остатки в базу, цену просит отдельно', async () => {
  const p = await memPool();
  await p.query("INSERT INTO mirazh_supplier_collections(id,host,title,country,models,sizes,samples,state) VALUES($1,$2,$3,$4,$5,$6,$7,'new')",
    [ROW.id, ROW.host, ROW.title, ROW.country, ROW.models, ROW.sizes, JSON.stringify(ROW.samples)]);
  const dir = workDir();
  const out = await SC.decide(p, { id: ROW.id, action: 'add', appDir: dir });
  assert.equal(out.ok, true);
  assert.equal(out.added, 1);
  assert.equal(out.sizes, 2);
  const catalog = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'catalog.json'), 'utf8'));
  assert.equal(catalog.length, 2);
  const added = catalog[1];
  assert.equal(added.id, 'kovry-opt-9');
  assert.equal(added.collection, 'LOTUS');
  assert.equal(added.country, 'Турция');
  assert.equal(added.category, 'turkey');
  assert.deepEqual(added.sizes.map(s => s.supplierVariantId), ['900', '901']);
  assert.equal(added.sizes[0].stockQty, 4);
  // склад видит новые размеры сразу
  assert.equal((await p.query("SELECT count(*)::int AS n FROM mirazh_stock_variants WHERE product_id='kovry-opt-9'")).rows[0].n, 2);
  // цена не выдумана: в прайсе коллекции пока нет
  const pricing = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'pricing.json'), 'utf8'));
  assert.equal(pricing.collections.LOTUS, undefined);
  const state = (await p.query('SELECT state FROM mirazh_supplier_collections WHERE id=$1', [ROW.id])).rows[0].state;
  assert.equal(state, 'approved');
  // повторное нажатие кнопки ничего не дублирует
  const again = await SC.decide(p, { id: ROW.id, action: 'add', appDir: dir });
  assert.equal(again.already, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'data', 'catalog.json'), 'utf8')).length, 2);
});

test('«Не добавлять» запоминается и каталог не трогает', async () => {
  const p = await memPool();
  await p.query("INSERT INTO mirazh_supplier_collections(id,host,title,state) VALUES($1,$2,$3,'new')", [ROW.id, ROW.host, ROW.title]);
  const dir = workDir();
  const out = await SC.decide(p, { id: ROW.id, action: 'skip', appDir: dir });
  assert.equal(out.ok, true);
  assert.equal((await p.query('SELECT state FROM mirazh_supplier_collections WHERE id=$1', [ROW.id])).rows[0].state, 'ignored');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'data', 'catalog.json'), 'utf8')).length, 1);
});

test('цена за м² из ответа владельца попадает в прайс, и коллекция становится priced', async () => {
  const p = await memPool();
  await p.query("INSERT INTO mirazh_supplier_collections(id,host,title,country,state) VALUES($1,$2,$3,$4,'new')", [ROW.id, ROW.host, ROW.title, ROW.country]);
  const dir = workDir();
  await SC.decide(p, { id: ROW.id, action: 'add', appDir: dir });
  const waiting = await SC.awaitingPrice(p);
  assert.equal(waiting.length, 1, 'коллекция ждёт цену');
  assert.equal(SC.parsePrice('2 500 ₽/м²'), 2500);
  assert.equal(SC.parsePrice('2500'), 2500);
  assert.equal(SC.parsePrice('сколько стоит?'), null);
  const out = await SC.setPrice(p, { id: waiting[0].id, pricePerM2: 2500, appDir: dir });
  assert.equal(out.ok, true);
  const pricing = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'pricing.json'), 'utf8'));
  assert.deepEqual(pricing.collections.LOTUS, { country: 'Турция', pricePerM2: 2500 });
  assert.equal((await p.query('SELECT state FROM mirazh_supplier_collections WHERE id=$1', [ROW.id])).rows[0].state, 'priced');
  assert.equal((await SC.awaitingPrice(p)).length, 0);
});

test('обновление каталога в памяти: новые модели видны без перезапуска', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kilim-reload-'));
  const file = path.join(dir, 'catalog.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 'a' }]));
  const { reloadJson } = require('../lib/data-reload.cjs');
  const live = require(file);           // тот же объект, что держат модули сервиса
  fs.writeFileSync(file, JSON.stringify([{ id: 'a' }, { id: 'b' }]));
  const same = reloadJson(file);
  assert.equal(same, live, 'объект обновлён на месте, ссылки не меняются');
  assert.deepEqual(live.map(x => x.id), ['a', 'b']);
});

// ---------- наличие в момент заказа ----------
test('перед оформлением заказа наличие проверяется сразу, а не по расписанию', async () => {
  // Минимальная песочница вокруг контекста заказа: каталог с одним размером, база говорит «закончился».
  const gate = require('../lib/stock-gate.cjs');
  const catalog = [{ id: 'kovry-opt-1', supplier: 'kovry-opt.ru', sizes: [{ label: '2x3 м', supplierVariantId: 'v1' }] }];
  const p = { query: async () => ({ rows: [{ variant_id: 'kovry-opt-1::2x3 м', product_id: 'kovry-opt-1', size_label: '2x3 м', status: 'out', qty: 0, checked_at: new Date().toISOString(), source: 'supplier-sync', retail_price: null }] }) };
  const r = await gate.checkOrder({ pool: p, items: [{ id: 'kovry-opt-1', size: '2x3 м', qty: 1 }], catalog });
  assert.equal(r.ok, false);
  assert.equal(r.checked, 'db', 'проверка идёт по свежим данным, а не после ночного обхода');
});
