'use strict';
const fs = require('node:fs');
const { isFresh, statusOf } = require('./inventory.cjs');
const file = require.resolve('../data/catalog.json');
let previous, data;

// The supplier job replaces the file atomically. Reuse the parsed snapshot until that happens.
function current() {
  const stat = fs.statSync(file);
  const version = [stat.ino, stat.mtimeMs, stat.size].join(':');
  if (version !== previous) {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
    previous = version;
  }
  return data;
}

function availability(size) {
  const checkedAt = size.stockCheckedAt || size.checkedAt;
  if (!isFresh(checkedAt)) return undefined;
  const status = statusOf({ checkedAt, qty: size.stockQty ?? null, supplierStatus: size.stockStatus });
  if (status === 'out') return 'https://schema.org/OutOfStock';
  if (status === 'in' || status === 'low') return 'https://schema.org/InStock';
}
module.exports = { current, availability };
