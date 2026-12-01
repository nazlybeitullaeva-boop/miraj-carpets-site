const test = require('node:test'), assert = require('node:assert/strict');
const P = require('../assets/pricing.js'), ai = require('../lib/ai.cjs');
const catalog = require('../data/catalog.json'), pricing = require('../data/pricing.json'), specs = require('../data/collections.json');

test('budget segment is the owner list of 12 collections', () => {
  assert.deepEqual(P.BUDGET, ['MONALIZA', 'FLORIDA', 'KOND', 'BIANCA', 'CROSS', 'CANNA', 'CASTOR', 'LUXEMBOURG', 'MINERVA', 'MISSHA', 'LOTUS', 'BODRUM']);
  assert.ok(P.isBudget('Monaliza ') && P.isBudget('MISSHA') && !P.isBudget('CRISTAL') && !P.isBudget('CROWN'));
  const list = P.prepare(catalog, pricing, specs);
  assert.ok(list.some(p => p.budget) && list.every(p => p.budget === P.isBudget(p.collection)));
});

test('«недорого» picks only budget collections; «дешевле» is not a cheap search', () => {
  assert.equal(ai.parseQuery('нужен недорогой ковёр в детскую').cheap, true);
  assert.equal(ai.parseQuery('что-нибудь бюджетное 2 на 3').cheap, true);
  assert.equal(ai.parseQuery('а дешевле можно?').cheap, false);
  const list = P.prepare(catalog, pricing, specs);
  const found = ai.relevant(list, 'недорогой ковер 2 на 3', {}, 5);
  assert.ok(found.length > 0 && found.every(p => p.budget), found.map(p => p.collection).join());
});

test('premium segment is the owner list of 27 collections; «премиум» picks only them', () => {
  assert.equal(P.PREMIUM.length, 27);
  assert.ok(P.isPremium('Paris') && P.isPremium('Qum') && P.isPremium('PERSIA LUX 1500') && P.isPremium('SEVILLA') && !P.isPremium('HISTORIA') && !P.isPremium('MONALIZA'));
  assert.ok(!P.BUDGET.some(P.isPremium));
  assert.equal(ai.parseQuery('покажите премиум ковры в гостиную').premium, true);
  assert.equal(ai.parseQuery('почему так дорого?').premium, false);
  assert.equal(ai.parseQuery('недорогой, не люкс').premium, false);
  const list = P.prepare(catalog, pricing, specs);
  assert.ok(list.some(p => p.premium) && list.every(p => p.premium === P.isPremium(p.collection)));
  const found = ai.relevant(list, 'элитный ковер 2 на 3', {}, 5);
  assert.ok(found.length > 0 && found.every(p => p.premium), found.map(p => p.collection).join());
});
