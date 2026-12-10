'use strict';
// Acceptance scenario for the client's requirements: from the supplier's new collection to its
// appearance on the site — photos, model by model, the price per m², the characteristics, the
// short summary and publication only after Kemal's explicit «да».
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://unit-test';
const test = require('node:test'), assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const memory = newDb(); const { Pool } = memory.adapters.createPg();
const pool = new Pool();
global.__mirazhTestPool = pool;
const schema = require('../lib/schema.cjs');
const intake = require('../lib/collection-intake.cjs');
const specsStore = require('../lib/collection-specs.cjs');
const P = require('../assets/pricing.js');
const defaults = require('../data/pricing.json');

const FRESH = 'NOVATA';        // exactly what the supplier's property says
const DECOY = 'LEGACYTEST';    // a name beginning with NOVATA must not become NOVATA
const photo = n => `https://kovry-opt.ru/upload/iblock/${n}/photo-${n}.jpg`;
const products = [
  { id: 'nova-1', name: 'VIERE ROMA 100', collection: FRESH, country: 'Турция', properties: { KOLLEKTSIYA: FRESH, MATERIAL: 'Полипропилен' }, photos: [{ src: photo('a') }, { src: photo('b') }], sizes: [{ label: '2x3 м · прямоугольный' }, { label: '3x4 м · прямоугольный' }] },
  { id: 'nova-2', name: 'VIERE ROMA 200', collection: FRESH, country: 'Турция', properties: { KOLLEKTSIYA: FRESH, MATERIAL: 'Полипропилен' }, photos: [{ src: photo('c') }], sizes: [{ label: '1,5x2,3 м · прямоугольный' }] },
  { id: 'nova-3', name: 'VIERE ROMA 300', collection: FRESH, country: 'Турция', properties: { KOLLEKTSIYA: FRESH }, photos: [], sizes: [{ label: '2x4 м · прямоугольный' }] },
  { id: 'decoy-1', name: `${FRESH} 999`, collection: DECOY, country: 'Турция', properties: { KOLLEKTSIYA: DECOY }, photos: [{ src: photo('d') }], sizes: [{ label: '2x3 м · прямоугольный' }] },
  { id: 'no-collection', name: `${FRESH} LOOKALIKE`, collection: '', country: 'Турция', properties: {}, photos: [{ src: photo('e') }], sizes: [{ label: '2x3 м · прямоугольный' }] }
];
const report = { importDate: '2026-12-10', newCollections: [{ name: FRESH, models: 3, photos: 2 }] };
const chatId = '999';
const texts = [];
async function say(text) { texts.push(text); return intake.handle(text, { pool, chatId, products, report }); }
const norm = v => String(v ?? '').replace(/\u00a0/g, ' ');
const allTexts = out => norm((out?.replies || []).flatMap(r => [r.text || '', ...(r.album || []).map(x => x.caption)]).join('\n'));

test.before(async () => { await pool.query(schema); });

test('the collection is the supplier property, not the first word of the name', () => {
  assert.equal(intake.supplierCollection(products[0]), FRESH);
  assert.equal(intake.supplierCollection(products[3]), DECOY, 'the name starts with NOVATA, the supplier says LEGACYTEST');
  assert.equal(intake.supplierCollection(products[4]), '', 'no property → no collection, never guessed from the name');
  assert.equal(intake.supplierCollection({ name: 'VIERE ROMA', collection: '' }), '');
  assert.ok(!(FRESH in defaults.collections) && !(DECOY in defaults.collections), 'the test collections are not priced yet');
});

test('discovery: one short note about the new collection, no prices and no identifiers', async () => {
  const sent = [];
  const out = await intake.scanAndNotify(pool, async n => sent.push(n), { products, report });
  assert.equal(out.length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, new RegExp(FRESH));
  assert.match(sent[0].body, /3 модели/);
  assert.match(sent[0].body, /покажи/);
  assert.doesNotMatch(sent[0].body + sent[0].title, /₽|закуп|опт|З-\d|nova-1/, 'no purchase prices, CRM numbers or technical ids');
  const again = await intake.scanAndNotify(pool, async n => sent.push(n), { products, report });
  assert.equal(again.length, 1, 'the same import is announced again only under its own dedupe key');
  const stored = (await pool.query("SELECT dedupe_key FROM mirazh_notifications WHERE category='report'")).rows;
  assert.equal(new Set(stored.map(r => r.dedupe_key)).size, stored.length, 'no duplicate notification rows');
});

test('full scenario: photos → models → price per m² → characteristics → summary → «да» → the site', async () => {
  let out = await say('новые коллекции');
  assert.match(allTexts(out), /Новые коллекции:/);
  assert.match(allTexts(out), new RegExp(`1\\. ${FRESH}`));
  assert.doesNotMatch(allTexts(out), new RegExp(DECOY), 'an already priced collection is not offered again');

  out = await say('покажи 1');
  const album = out.replies.find(r => r.album);
  assert.ok(album, 'the original supplier photos are shown');
  assert.deepEqual(album.album.map(x => x.url), [intake.photoUrl(photo('a')), intake.photoUrl(photo('c'))], 'original supplier photos, served through the shop proxy');
  assert.deepEqual(album.album.map(x => x.caption), ['1. VIERE ROMA 100', '2. VIERE ROMA 200'], 'numbered models, individual choice');
  assert.match(allTexts(out), /Отметьте, что берём/);

  out = await say('2');
  assert.match(allTexts(out), /Какая розничная цена за м²/, 'the price per square metre is always asked');
  assert.ok(norm(texts.at(-1)).length < 200, 'short message');

  // Publishing is impossible before the price and the characteristics.
  out = await say('публикуй');
  assert.equal((await savedPricing())[FRESH], undefined, 'never published right after the price was asked');
  out = await say('4500');
  assert.match(allTexts(out), /4 500 ₽ за м²/);
  assert.equal((await savedPricing())[FRESH], undefined, 'a price is not published on its own');
  assert.match(allTexts(out), /У поставщика: состав — Полипропилен/, 'known supplier data is offered for confirmation');
  assert.match(allTexts(out), /уточните: плотность, высота ворса/i);
  assert.match(allTexts(out), /Размеры|размеры/);

  out = await say('публикуй');
  assert.equal((await savedPricing())[FRESH], undefined, 'still nothing published: characteristics first');

  out = await say('плотность 1 200 000, ворс 12 мм');
  const summary = allTexts(out);
  assert.match(summary, /^Итог:/, 'a short final summary before publication');
  assert.match(summary, /NOVATA, Турция/);
  assert.match(summary, /3 модели, берём 1/);
  assert.match(summary, /4 500 ₽ за м², 1,5x2,3 м — 15 525 ₽/);
  assert.match(summary, /плотность 1 200 000 узл\/м²/);
  assert.match(summary, /Публикую\? «да» или «нет»/);
  assert.ok(summary.length < 400, 'the summary is short');
  assert.equal((await savedPricing())[FRESH], undefined, 'the summary alone does not publish');

  out = await say('да');
  assert.match(allTexts(out), /Опубликовано: NOVATA на сайте — 1 из 3 моделей, 4 500 ₽ за м²/);

  // The price list now has exactly one new row; nothing else changed.
  const pricing = await savedPricing();
  assert.deepEqual(pricing[FRESH], { pricePerM2: 4500, hidden: false, country: 'Турция' });
  assert.deepEqual(Object.keys(pricing), [FRESH], 'no other retail price was touched');

  // Characteristics reach the storefront (product card specs are merged over data/collections.json).
  const specs = await specsStore.all(pool);
  assert.equal(specs.collections[FRESH].material, 'Полипропилен');
  assert.equal(specs.collections[FRESH].density, '1 200 000 узл/м²');
  assert.equal(specs.collections[FRESH].pile, '12 мм');

  // Only the selected model stays visible; the rest of the collection is hidden.
  const stock = (await pool.query("SELECT value FROM mirazh_settings WHERE key='stock'")).rows[0]?.value || {};
  assert.equal(stock['nova-3']?.status, 'hidden', 'an unselected model of the same collection is hidden');
  assert.equal(stock['nova-1']?.status, 'hidden', 'only the chosen model stays on the site');
  assert.equal(stock['nova-2'], undefined, 'the selected model was not hidden');

  // What the storefront will actually render.
  const api = require('../api/catalog.js');
  const effective = await api.effectivePricing(pool);
  const visible = P.prepare(products, effective, specs).filter(p => (stock[p.baseId] || {}).status !== 'hidden');
  const shown = visible.filter(p => p.collection === FRESH);
  assert.deepEqual(shown.map(p => p.id), ['nova-2']);
  assert.equal(shown[0].sizes[0].retailPrice, 15525, 'price = area × owner price per m²');
  assert.equal(shown[0].specs.material, 'Полипропилен', 'characteristics in the card');

  // Every message to the owner is short and free of CRM numbers and technical identifiers.
  assert.doesNotMatch(texts.map(norm).join('\n'), /З-\d{6}|kovry-opt-\d|carpet\.msk-\d/, 'no CRM numbers or technical ids');
  assert.ok(texts.map(norm).every(t => t.length < 600), 'every owner message is short');

  // The session is closed: a repeated «да» publishes nothing twice.
  out = await say('да');
  assert.equal(out, null);
  assert.deepEqual(Object.keys(await savedPricing()), [FRESH]);
});

test('existing collections: price and visibility change only after confirmation', async () => {
  const before = await savedPricing();
  let out = await say('цена MONALIZA 2600');
  assert.match(allTexts(out), /MONALIZA: 2 300 ₽ → 2 600 ₽ за м²\. Подтвердить\? «да»/);
  assert.equal((await savedPricing()).MONALIZA, undefined, 'nothing changes before «да»');
  out = await say('да');
  assert.match(allTexts(out), /MONALIZA: 2 600 ₽ за м²/);
  assert.equal((await savedPricing()).MONALIZA.pricePerM2, 2600);
  const effective = await require('../api/catalog.js').effectivePricing(pool);
  assert.deepEqual(effective.collections.MONALIZA, { country: 'Турция', pricePerM2: 2600 }, 'the price list keeps the collection country');
  assert.deepEqual((await savedPricing())[FRESH], before[FRESH], 'the new collection was not touched');

  out = await say('скрой MONALIZA');
  assert.match(allTexts(out), /скрыть с сайта\? «да»/);
  assert.equal((await savedPricing()).MONALIZA.hidden, undefined);
  await say('да');
  assert.equal((await savedPricing()).MONALIZA.hidden, true);
  await say('верни MONALIZA');
  await say('да');
  assert.equal((await savedPricing()).MONALIZA.hidden, false);
});

test('a stale summary cannot publish, and an explicit refusal changes nothing', async () => {
  await pool.query("INSERT INTO mirazh_settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", ['intake:' + chatId, JSON.stringify({
    step: 'review', at: Date.now(), collection: 'STALETEST', country: 'Турция', pricePerM2: 5000, summaryAt: Date.now() - 13 * 3600 * 1000,
    models: [{ id: 'stale-1', name: 'STALETEST 1', sizes: ['2x3'] }], selected: ['stale-1'], specs: { material: 'Шерсть', density: '500 000 узл/м²', pile: '10 мм' }, known: { sizes: '2x3' }
  })]);
  let out = await say('да');
  assert.match(allTexts(out), /Сначала итог/, 'a day-old summary cannot act as consent');
  assert.equal((await savedPricing()).STALETEST, undefined);
  out = await say('отмена');
  assert.match(allTexts(out), /Отменил/);
  out = await say('да');
  assert.equal(out, null, 'the cancelled session is gone');
});

test('parsers: price, model numbers and characteristics are strict', () => {
  assert.equal(intake.parsePrice('4 500 ₽/м²'), 4500);
  assert.equal(intake.parsePrice('4500'), 4500);
  assert.equal(intake.parsePrice('99'), null);
  assert.equal(intake.parsePrice('2x3'), null);
  assert.equal(intake.parsePrice('дорого'), null);
  assert.deepEqual(intake.parseSelection('2, 5', 8), [2, 5]);
  assert.deepEqual(intake.parseSelection('1-3', 8), [1, 2, 3]);
  assert.deepEqual(intake.parseSelection('все', 4), [1, 2, 3, 4]);
  assert.deepEqual(intake.parseSelection('12', 4), []);
  const specs = intake.parseSpecs('состав: полипропилен, плотность 1 000 000, ворс 12,5 мм, размеры 2х3, 3х4').values;
  assert.equal(specs.material, 'полипропилен');
  assert.equal(specs.density, '1 000 000 узл/м²');
  assert.equal(specs.pile, '12,5 мм');
  assert.equal(specs.sizes, '2x3 · 3x4');
  assert.deepEqual(intake.parseSpecs('просто текст').values, {});
});

async function savedPricing() {
  return (await pool.query("SELECT value FROM mirazh_settings WHERE key='pricing'")).rows[0]?.value || {};
}
