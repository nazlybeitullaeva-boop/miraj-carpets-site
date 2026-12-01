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
