'use strict';
// The same scenario through the real Telegram webhook: only Kemal's verified chat can manage the
// assortment, buyers never see the owner's commands, photos go through the shop proxy.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://unit-test';
const test = require('node:test'), assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const memory = newDb(); const { Pool } = memory.adapters.createPg();
const pool = new Pool();
global.__mirazhTestPool = pool;
const P = require('../assets/pricing.js');

// The import runs before this test in CI: use two deterministic supplier-shaped models
// and a matching arrival report, rather than assuming today's live collection is new.
const collection = 'CI TEST COLLECTION';
const catalog = require('../data/catalog.json');
const report = require('../data/import-report.json');
const priced = new Set(Object.keys(require('../data/pricing.json').collections).map(P.key));
assert.ok(!priced.has(P.key(collection)), 'fixture collection must have no retail price');
assert.ok(!catalog.some(p => P.key(p.collection) === P.key(collection)), 'fixture collection must not collide with supplier data');
const models = [1, 2].map(n => ({
  id: 'ci-fixture-model-' + n, sku: 'CI-FIXTURE-' + n, name: collection + ' ' + n,
  collection, country: 'Иран', properties: { KOLLEKTSIYA: collection },
  supplier: 'kovry-opt.ru',
  photos: [{ src: 'https://kovry-opt.ru/upload/ci-fixture-' + n + '.jpg' }],
  sizes: [{ label: '2x3 м · прямоугольный' }]
}));
catalog.push(...models);
report.newCollections = [{ name: collection, models: 2, photos: 2 }];

const origin = 'https://kilim.site';
async function request(handler, body, headers = {}, method = 'POST', query) {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await handler({ method, body, query, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': headers.ip || '10.0.0.1', ...headers } }, res);
  return { status, data };
}

test.before(async () => { await require('../lib/db.cjs').db(); });

test('owner manages a whole collection in Telegram; the buyer can not', async () => {
  assert.ok(collection, 'the real catalog has a collection without a price');
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '123456:' + 'A'.repeat(35), TELEGRAM_CHAT_ID: '999' });
  const realFetch = global.fetch, calls = [];
  global.fetch = async (url, opts = {}) => {
    const method = String(url).split('/').pop();
    calls.push({ method, body: JSON.parse(opts.body || '{}') });
    return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const api = require('../api/catalog.js'), tg = require('../lib/telegram.cjs');
  const hook = update => request(api, update, { 'x-telegram-bot-api-secret-token': tg.webhookSecret() }, 'POST', { hook: 'telegram' });
  const owner = text => hook({ message: { chat: { id: 999, type: 'private' }, from: { id: 999 }, text } });
  const lastText = () => String([...calls].reverse().find(c => c.method === 'sendMessage' && String(c.body.chat_id) === '999')?.body.text || '').replace(/\u00a0/g, ' ');
  try {
    await owner('новые коллекции');
    assert.match(lastText(), new RegExp(collection), 'the unpriced collection is listed');

    calls.length = 0;
    await owner(`покажи ${collection}`);
    const album = calls.find(c => c.method === 'sendMediaGroup' || c.method === 'sendPhoto');
    assert.ok(album, 'the original photos are sent as an album');
    const media = album.method === 'sendMediaGroup' ? album.body.media : [{ media: album.body.photo, caption: album.body.caption }];
    assert.ok(media.length >= 2);
    for (const item of media) {
      assert.match(item.media, /^https:\/\/kilim\.site\/api\/product\?img=https%3A%2F%2F/, 'supplier photos go through the shop proxy');
      assert.match(item.caption, /^\d+\. /, 'each model is numbered');
    }
    assert.match(lastText(), /Отметьте, что берём/);

    calls.length = 0;
    await owner('1');
    assert.match(lastText(), /Какая розничная цена за м²/);
    assert.equal((await settings('pricing'))[collection], undefined);

    calls.length = 0;
    await owner('4500');
    assert.match(lastText(), /4 500 ₽ за м²/);
    assert.equal((await settings('pricing'))[collection], undefined, 'not published right after the price');

    calls.length = 0;
    await owner('состав полипропилен, плотность 1 000 000, ворс 10 мм');
    assert.match(lastText(), /Итог:/);
    assert.match(lastText(), /Публикую\? «да» или «нет»/);
    assert.equal((await settings('pricing'))[collection], undefined, 'the summary alone publishes nothing');

    calls.length = 0;
    await owner('да');
    assert.match(lastText(), /Опубликовано/);
    assert.equal((await settings('pricing'))[collection]?.pricePerM2, 4500);

    // Buyers can never reach the owner's assortment mode: their message goes to the consultant channel.
    calls.length = 0;
    await hook({ message: { chat: { id: 55, type: 'private' }, from: { id: 55, first_name: 'Анна' }, text: 'новые коллекции' } });
    assert.equal(calls.filter(c => String(c.body.chat_id) === '55' && c.method !== 'sendMessage').length, 0, 'no photos to a buyer');
    assert.doesNotMatch(calls.filter(c => String(c.body.chat_id) === '55').map(c => c.body.text || '').join('\n'), /Новые коллекции|Опубликовано/);
  } finally {
    global.fetch = realFetch;
    for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID']) delete process.env[k];
  }
});

async function settings(key) {
  return (await pool.query('SELECT value FROM mirazh_settings WHERE key=$1', [key])).rows[0]?.value || {};
}
