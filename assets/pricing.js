// Retail pricing shared by the storefront (browser) and the server (Node).
// Price of a size = area in m² × retail price per m² of its collection (owner's price list).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MirazhPricing = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const ALIASES = { BANCO: 'BANCO', NUANS: 'VALS', TUANA: 'BOYUT', PERSIA1500: 'PERSIALUX1500' };
  // "VALS(NUANS)" -> "VALS", "Ban-Co" -> "BANCO", "VERSAILLES " -> "VERSAILLES"
  function key(name) {
    const k = String(name || '').toUpperCase().replace(/\(.*?\)/g, '').replace(/[^A-Z0-9]/g, '');
    return ALIASES[k] || k;
  }
  function table(pricing) {
    const map = new Map();
    for (const [name, row] of Object.entries((pricing && pricing.collections) || {})) {
      if (row && !row.hidden && Number(row.pricePerM2) > 0) map.set(key(name), { name, ...row, pricePerM2: Number(row.pricePerM2) });
    }
    return map;
  }
  // "2,5x4 м · прямоугольный" -> 10 ; returns null when the label has no dimensions.
  function area(label) {
    const m = String(label || '').replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*[xх×*]\s*(\d+(?:\.\d+)?)/i);
    if (!m) return null;
    const a = Math.round(Number(m[1]) * Number(m[2]) * 10000) / 10000;
    return a > 0 && a < 200 ? a : null;
  }
  function sizePrice(label, pricePerM2) {
    const a = area(label);
    return a === null || !(pricePerM2 > 0) ? null : Math.round(a * pricePerM2);
  }
  const SHAPE_SLUG = { 'прямоугольный': 'rect', 'овальный': 'oval', 'круглый': 'round', 'квадратный': 'square', 'дорожка': 'runner' };
  const shapeOf = label => (String(label).split(' · ')[1] || '').trim();
  // Applies prices, hides collections absent from the price list and splits one supplier
  // product into separate cards per shape (oval and rectangular are separate cards for buyers).
  function prepare(products, pricing) {
    const prices = table(pricing), out = [];
    for (const p of products) {
      const row = prices.get(key(p.collection));
      if (!row) continue;
      const groups = new Map();
      for (const s of p.sizes) {
        const shape = shapeOf(s.label);
        if (!groups.has(shape)) groups.set(shape, []);
        groups.get(shape).push({ ...s, retailPrice: sizePrice(s.label, row.pricePerM2) });
      }
      let first = true;
      for (const [shape, sizes] of groups) {
        const slug = SHAPE_SLUG[shape] || encodeURIComponent(shape || 'other');
        out.push({ ...p, id: first ? p.id : `${p.id}-${slug}`, baseId: p.id, shape: shape || p.shape,
          name: groups.size > 1 && shape ? `${p.name} · ${shape}` : p.name,
          sizes, pricePerM2: row.pricePerM2, sale: !!row.sale,
          minPrice: Math.min(...sizes.map(s => s.retailPrice).filter(v => v !== null)) });
        first = false;
      }
    }
    for (const p of out) if (!Number.isFinite(p.minPrice)) p.minPrice = null;
    return out;
  }
  return { key, table, area, sizePrice, prepare };
});
