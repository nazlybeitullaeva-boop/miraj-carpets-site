'use strict';
// Страж цен: ассистент вправе называть покупателю только те суммы, которые есть в каталоге
// (или прямо выводятся из них: скидка 10 %, цена за погонный метр × длина дорожки)
// плюс несколько констант из правил магазина. Всё остальное — выдумка, её нужно ловить в тестах.
//
// Используется в scripts/assistant-smoke.cjs и tests/price-guard.test.cjs.
const P = require('../assets/pricing.js');

const CATALOG = () => P.prepare(require('../data/catalog.json'), require('../data/pricing.json'), require('../data/collections.json'));
const SHOP_CONSTANTS = [10000, 1300, 2000, 1500, 3000, 10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 90, 100];

function allowedPrices(list = CATALOG()) {
  const set = new Set();
  const add = n => { if (Number.isFinite(n) && n > 0) set.add(Math.round(n)); };
  for (const p of list) {
    for (const sz of (p.sizes || [])) {
      if (!sz.retailPrice) continue;
      add(sz.retailPrice);
      add(sz.retailPrice * 0.9);                                    // скидка 10 % по правилам магазина
      if (sz.perMeter) for (let len = 1; len <= 25; len++) add(sz.retailPrice * len);   // дорожка: метр × длина
    }
  }
  for (const n of SHOP_CONSTANTS) add(n);                           // порог бесплатной доставки, курьер, СДЭК, проценты
  return set;
}

// Суммы от 1000 ₽ в тексте, которых нет среди разрешённых.
function inventedPrices(reply, allowed = allowedPrices()) {
  const out = [];
  for (const m of String(reply == null ? '' : reply).matchAll(/(\d{1,3}(?:[ \u00a0]\d{3})+|\d{4,})\s*₽/g)) {
    const n = Number(m[1].replace(/[\s\u00a0]/g, ''));
    if (Number.isFinite(n) && n >= 1000 && !allowed.has(Math.round(n))) out.push(n);
  }
  return out;
}

module.exports = { allowedPrices, inventedPrices, SHOP_CONSTANTS };
