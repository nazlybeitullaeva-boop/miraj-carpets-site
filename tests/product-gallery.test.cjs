// Карточка товара (SSR): только настоящие фото этого ковра и максимум один реальный интерьер.
// Старый манифест с пятью шаблонными «комнатами» не должен попадать на страницу.
const test = require('node:test'), assert = require('node:assert/strict');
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

test('карточка: шаблонных интерьеров нет, показывается сам ковёр', async () => {
  const p = catalog.find(x => (x.photos || []).some(ph => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(ph.src)));
  assert.ok(p, 'в каталоге есть товар с настоящим фото поставщика');
  const { body, status } = await render(p.id);
  assert.equal(status, 200);
  assert.doesNotMatch(body, /assets\/interiors\//, 'ни одна шаблонная картинка не упоминается');
  assert.doesNotMatch(body, /5 интерьерных ракурсов/, 'карточка не обещает пять интерьеров');
  assert.equal((body.match(/Интерьер/g) || []).length, 0, 'без сгенерированного фото владельца интерьеров нет');
  assert.match(body, /src="\/api\/product\?img=/, 'фото поставщика идёт через авторизованный прокси');
  assert.doesNotMatch(body, /<img[^>]+src="https:\/\/kovry-opt\.ru/, 'анонимных ссылок на кабинет поставщика нет');
});

test('карточка: несуществующий товар — чистый 404', async () => {
  const { body, status } = await render('does-not-exist');
  assert.equal(status, 404);
  assert.match(body, /Ковёр не найден/);
});
