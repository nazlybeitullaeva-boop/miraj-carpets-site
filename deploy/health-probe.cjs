'use strict';
// Проверка живого наличия при выкладке: берём настоящий идентификатор варианта из каталога,
// спрашиваем базу через публичный эндпоинт. Пустой ответ — предупреждение (остатки мог не обойти
// ни один кабинет), недоступная база — ошибка.
// Использование: node deploy/health-probe.cjs <data/catalog.json> <port>
const fs = require('node:fs');

const catalogPath = process.argv[2];
const port = process.argv[3] || '3000';
let ids = [];
try {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  outer: for (const product of catalog) {
    for (const size of product.sizes || []) {
      const variant = String(size.supplierVariantId || '').trim();
      if (variant) {
        ids.push(product.id + '::' + size.label);
        if (ids.length >= 3) break outer;
      }
    }
  }
} catch (e) {
  console.log(JSON.stringify({ probe: 'catalog-unreadable', error: String(e.message).slice(0, 80), ids: [] }));
  process.exit(0);
}
if (!ids.length) { console.log(JSON.stringify({ probe: 'no-variant-ids', ids: [] })); process.exit(0); }

fetch('http://127.0.0.1:' + port + '/api/catalog', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-requested-with': 'Mirazh' },
  body: JSON.stringify({ action: 'stock-db', ids })
})
  .then(r => r.json())
  .then(body => {
    const variants = Array.isArray(body.variants) ? body.variants : [];
    console.log(JSON.stringify({
      probe: 'ok',
      source: body.source,
      asked: ids.length,
      found: variants.length,
      sample: variants[0] ? { id: variants[0].variantId, qty: variants[0].qty, label: variants[0].label } : null
    }));
  })
  .catch(e => { console.log(JSON.stringify({ probe: 'request-failed', error: String(e.message).slice(0, 80) })); });
