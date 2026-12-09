#!/usr/bin/env node
'use strict';
// Ежедневная синхронизация склада в PostgreSQL на уровне варианта (товар + размер).
//
// Запуск: node scripts/sync-stock-db.cjs
// Источник: data/catalog.json — результат импорта поставщиков (scripts/import_suppliers.py).
// Гарантии: одна транзакция, блокировка от параллельного запуска, история изменений,
// события stock.changed / stock.restocked; при сбое поставщика в базу ничего не пишется,
// и карточки продолжают показывать последние подтверждённые данные.
const path = require('node:path');
const fs = require('node:fs');

async function main() {
  const { db } = require('../lib/db.cjs');
  const inv = require('../lib/inventory.cjs');
  const events = require('../lib/events.cjs');
  const file = process.env.CATALOG_FILE || path.join(__dirname, '..', 'data', 'catalog.json');
  if (!fs.existsSync(file)) { console.error('Нет файла каталога: ' + file); process.exit(2); }
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
  const variants = inv.snapshotOf(catalog, { source: 'supplier-import' });
  if (!variants.length) { console.error('Пустой каталог — синхронизация отменена'); process.exit(3); }
  const p = await db();
  await p.query(require('../lib/schema.cjs'));
  const res = await inv.applySnapshot(p, variants, {
    source: 'supplier-import',
    emit: (kind, data) => events.emit(p, kind, data)
  });
  if (res.skipped) { console.log(JSON.stringify({ event: 'stock.sync.skipped', reason: res.reason })); process.exit(0); }
  console.log(JSON.stringify({
    event: 'stock.sync.done', applied: res.applied, runId: res.runId,
    created: res.stats.created, changed: res.stats.changed, unchanged: res.stats.unchanged,
    restocked: res.stats.restocked, outOfStock: res.stats.outOfStock, qtyChanged: res.stats.qtyChanged
  }));
}

main().catch(async e => {
  const err = String((e && e.message) || e).slice(0, 300);
  console.error(JSON.stringify({ event: 'stock.sync.failed', error: err }));
  // Сбой виден владельцу в мониторинге (если жива сама база): «поставщик не ответил» ≠ «товара нет».
  try {
    const { db } = require('../lib/db.cjs');
    await require('../lib/events.cjs').emit(await db(), 'stock.failed', { error: err, source: 'sync-stock-db' });
  } catch {}
  process.exit(1);
});
