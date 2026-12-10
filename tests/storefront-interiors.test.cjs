// Витрина: один настоящий интерьер на ковёр, никаких шаблонных коллажей, честные счётчики.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('витрина не запрашивает старый манифест интерьеров', () => {
  assert.doesNotMatch(html, /assets\/interiors\/manifest\.json/, 'мёртвый запрос манифеста убран');
  assert.doesNotMatch(html, /KILIM_GEN_MANIFEST/, 'страница не публикует шаблонные интерьеры');
  assert.match(html, /interiorPhotos=dedup\(inside\)\.slice\(0,1\)/, 'максимум один интерьер на ковёр');
  assert.match(html, /\/интерьер\/i\.test\(ph\.label/, 'интерьер берётся только из хранилища владельца');
});

test('счётчики категорий и комнат считают только показываемые ковры', () => {
  assert.match(html, /const shown = PRODUCTS\.filter\(hasRealPhoto\)/, 'счётчики используют рендеримые ковры');
  assert.match(html, /shown\.length : shown\.filter\(p => hasPick\(p, k\)\)\.length/, '«Все ковры» совпадает с каталогом');
  assert.match(html, /PRODUCTS\.filter\(p => hasRealPhoto\(p\) && \(p\.rooms \|\| \[\]\)\.includes\(room\)\)/, 'плитки комнат — тоже');
});
