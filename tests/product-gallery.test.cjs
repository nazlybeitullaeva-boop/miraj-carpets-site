// Product cards (SSR): only real photos of THIS carpet plus at most one real owner interior.
// The legacy 5-template "interior" manifest must never be served again.
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path');
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL; delete process.env.POSTGRES_URL;
process.env.SUPPLIER_LOGIN = 'unit-login'; process.env.SUPPLIER_PASSWORD = 'unit-password';
const product = require('../api/product.js');
const catalog = require('../data/catalog.json');

function render(id) {
  let body = '', status = 200;
  const res = { setHeader() {}, get statusCode() { return status; }, set statusCode(v) { status = v; }, end(v) { if (v) body += v; } };
  return product({ method: 'GET', query: { id }, headers: {} }, res).then(() => ({ body, status }));
}

test('product card: template interiors are gone, only this carpet is shown', async () => {
  const p = catalog.find(x => (x.photos || []).some(ph => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(ph.src)));
  assert.ok(p, 'catalog has a product with a real supplier photo');
  const { body, status } = await render(p.id);
  assert.equal(status, 200);
  assert.doesNotMatch(body, /assets\/interiors\//, 'no template collage is referenced');
  assert.doesNotMatch(body, /5 интерьерных ракурсов/, 'the card does not promise five interiors');
  const interiors = (body.match(/Интерьер/g) || []).length;
  assert.equal(interiors, 0, 'without a generated owner photo the card shows none');
  assert.match(body, /src="\/api\/product\?img=/, 'supplier originals go through the authenticated image proxy');
  assert.doesNotMatch(body, /<img[^>]+src="https:\/\/kovry-opt\.ru/, 'no anonymous wholesaler URLs in the gallery');
});

test('product card: a missing product is a clean 404, not an interior page', async () => {
  const { body, status } = await render('does-not-exist');
  assert.equal(status, 404);
  assert.match(body, /Ковёр не найден/);
});
