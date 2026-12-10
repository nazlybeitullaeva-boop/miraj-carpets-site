'use strict';
// Сквозной обход: кабинет поставщика (локальный сервер) → журнал изменений → карточка новой
// коллекции с кнопками в Telegram-очереди. Сети наружу нет, данные синтетические.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { newDb } = require('pg-mem');

process.env.NODE_ENV = 'test';
process.env.STOCK_PROBE = 'off';
process.env.SUPPLIER_LOGIN = 'demo';
process.env.SUPPLIER_PASSWORD = 'demo';
process.env.TELEGRAM_BOT_TOKEN = '12345:' + 'X'.repeat(35);
process.env.TELEGRAM_CHAT_ID = '111111';

const S = require('../lib/supplier-sync.cjs');

const AUTH = '<input name="USER_PASSWORD">';
const page = () => `<html><a href="/catalog/turtsiya/">Турция</a><script>var d={items:[
  {id:1,name:'AMANA 3444A',url:'/catalog/turtsiya/amana/1/',products:{a:{id:101,inStock:'5',name:'2x3 м',tree:{PROP_1:7}}}},
  {id:9,name:'LOTUS 100',url:'/catalog/turtsiya/lotus/100/',products:{a:{id:900,inStock:'3',name:'2x3 м',tree:{PROP_1:7}},b:{id:901,inStock:'0',name:'3x4 м',tree:{PROP_1:8}}}}
],skuProps:{1:[{ID:1,CODE:'RAZMER',VALUES:{7:{NAME:'2x3 м'},8:{NAME:'3x4 м'}}}]}};</script></html>`;

test('обход находит новую коллекцию, пишет журнал и готовит карточку с кнопками', async () => {
  const srv = http.createServer((req, res) => {
    if (req.method === 'POST') { res.writeHead(200, { 'set-cookie': 'SID=ok; path=/', 'content-type': 'text/html; charset=utf-8' }); return res.end(page()); }
    const hasCookie = /SID=ok/.test(String(req.headers.cookie || ''));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(hasCookie ? page() : AUTH);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const host = 'http://127.0.0.1:' + srv.address().port;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kilim-run-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'catalog.json'), JSON.stringify([
    { id: '127-1', sku: 'A1', name: 'AMANA 3444A', collection: 'AMANA', supplier: '127.0.0.1', sourceUrl: host + '/catalog/turtsiya/amana/1/',
      sizes: [{ label: '2x3 м', retailPrice: null, stockStatus: 'В наличии у поставщика', supplierVariantId: '101' }] }
  ], null, 1));

  const { Pool } = newDb().adapters.createPg();
  const p = new Pool();
  await p.query(require('../lib/schema.cjs'));

  const saved = S.HOSTS.slice();
  S.HOSTS.length = 0; S.HOSTS.push(host);
  let report;
  try {
    report = await S.run({ appDir: dir, pool: p, apply: true });
  } finally {
    S.HOSTS.length = 0; S.HOSTS.push(...saved);
    srv.close();
  }

  assert.equal(report.ok, true);
  assert.equal(report.changes.newProducts, 1, 'новая модель LOTUS 100 найдена');
  assert.equal(report.changes.newCollections, 1, 'новая коллекция найдена');
  assert.equal(report.collectionsSent, 1, 'карточка новой коллекции ушла в очередь владельцу');
  const note = (await p.query("SELECT * FROM mirazh_notifications WHERE dedupe_key='collection:127:LOTUS'")).rows[0];
  assert.ok(note, 'уведомление сохранено под ключом дедупликации');
  assert.match(note.body, /Моделей: 1, размеров: 2/);
  const kbRaw = (await p.query("SELECT keyboard FROM mirazh_notify_buttons WHERE dedupe_key='collection:127:LOTUS'")).rows[0].keyboard;
  const kb = typeof kbRaw === 'string' ? JSON.parse(kbRaw) : kbRaw;
  assert.deepEqual(kb.inline_keyboard[0].map(b => b.callback_data), ['sc:add:127:LOTUS', 'sc:skip:127:LOTUS']);
  // журнал изменений тоже заполнен
  const logged = (await p.query('SELECT kind FROM mirazh_supplier_changes')).rows.map(r => r.kind).sort();
  assert.deepEqual(logged, ['products.new']);
  // каталог на диске: наличие по кабинету применено, новая коллекция ещё не добавлена (нужно подтверждение)
  const catalog = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'catalog.json'), 'utf8'));
  assert.equal(catalog.length, 1, 'без подтверждения владельца каталог не меняется');
  assert.equal(catalog[0].sizes[0].stockQty, 5);
});
