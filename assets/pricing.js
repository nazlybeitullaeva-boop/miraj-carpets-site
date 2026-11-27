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
  function dims(label) {
    const m = String(label || '').replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*[xх×*]\s*(\d+(?:\.\d+)?)/i);
    return m ? [Number(m[1]), Number(m[2])].sort((x, y) => x - y) : null;
  }
  // Rolled runner ("0,8x25 м · дорожка"): sold cut to length, priced per running metre = width × price per m².
  function perMeter(label) {
    const d = dims(label);
    return /дорожка/i.test(String(label)) && !!d && d[1] >= 10;
  }
  const runnerWidth = label => (dims(label) || [null])[0];
  function sizePrice(label, pricePerM2) {
    if (!(pricePerM2 > 0)) return null;
    if (perMeter(label)) return Math.round(runnerWidth(label) * pricePerM2);
    const a = area(label);
    return a === null ? null : Math.round(a * pricePerM2);
  }
  const SHAPE_SLUG = { 'прямоугольный': 'rect', 'овальный': 'oval', 'круглый': 'round', 'квадратный': 'square', 'дорожка': 'runner' };
  const shapeOf = label => (String(label).split(' · ')[1] || '').trim();
  // Colour families from the supplier's colour code in the product name (e.g. "BROWN-BEIGE").
  const COLORS = [
    ['Серый', /\b(GREY|GRAY|GRI|GRİ|SILVER|ANTH?RA[CS]I?TE?|ANTRACIT|ANTRASIT|SMOKY?|SMOKE|PIGEON|COAL)\b/],
    ['Бежевый', /\b(CREAM|KREM|IVORY|BEIGE|BEJ|BEGIE|BEIG|NATURAL|BONE|V[Iİ]ZON)\b/],
    ['Коричневый', /\b(BROWN|COFFEE|KAHVE|NESCAFEE?|WALNUT|TUTUN)\b/],
    ['Терракотовый', /\b(TERRA|RUST|ORANGE|TARCIN)\b/],
    ['Синий', /\b(BLUE|NAVY|MAVI|TURQUOISE)\b/],
    ['Белый', /\b(WHITE|BEYAZ)\b/],
    ['Золотой', /\b(GOLD|GOLDEN|YELLOW)\b/],
    ['Красный', /\b(RED|BORDO|MARSELA)\b/],
    ['Зелёный', /\b(GREEN)\b/],
    ['Розовый', /\b(PINK|ROSE|PUDRA)\b/],
    ['Фиолетовый', /\b(LILAC|PURPLE|MOR)\b/],
    ['Чёрный', /\b(BLACK)\b/],
    ['Разноцветный', /\b(MULTI)\b/]
  ];
  function colors(name) {
    const text = ' ' + String(name || '').toUpperCase().replace(/[^A-ZİÇŞĞÖÜ0-9]+/g, ' ') + ' ';
    return COLORS.filter(([, re]) => re.test(text)).map(([c]) => c);
  }
  const DESIGN_LIST = ['Классический', 'Современный', 'Абстракция', 'Восточный', 'Однотонный', 'Геометрия', 'Цветочный', 'Детский'];
  const DESIGNS = [['Классический', /классич/i], ['Современный', /современ|модерн/i], ['Абстракция', /абстрак/i], ['Восточный', /восточн/i], ['Однотонный', /однотон/i], ['Геометрия', /геометр/i], ['Цветочный', /цвет(оч|ы)/i], ['Детский', /детск/i]];
  // One design per collection: the owner's choice in the cabinet, otherwise the first style in the collection description.
  function designs(text, chosen) {
    if (DESIGN_LIST.includes(chosen)) return [chosen];
    const first = String(text || '').split(/[,;/]/)[0];
    return DESIGNS.filter(([, re]) => re.test(first)).map(([d]) => d).slice(0, 1);
  }
  // Applies prices, hides collections absent from the price list and splits one supplier
  // product into separate cards per shape (oval and rectangular are separate cards for buyers).
  function prepare(products, pricing, specsSource) {
    const prices = table(pricing), out = [], specs = new Map();
    for (const [name, row] of Object.entries((specsSource && specsSource.collections) || {})) specs.set(key(name), row);
    for (const p of products) {
      const row = prices.get(key(p.collection));
      if (!row) continue;
      const groups = new Map();
      for (const s of p.sizes) {
        const shape = shapeOf(s.label);
        if (!groups.has(shape)) groups.set(shape, []);
        groups.get(shape).push({ ...s, stockStatus: String(s.stockStatus || '').replace(/ у поставщика/i, ''), retailPrice: sizePrice(s.label, row.pricePerM2), perMeter: perMeter(s.label) });
      }
      let first = true;
      for (const [shape, sizes] of groups) {
        const slug = SHAPE_SLUG[shape] || encodeURIComponent(shape || 'other');
        out.push({ ...p, category: { 'Турция': 'turkey', 'Иран': 'iran', 'Китай': 'china' }[p.country] || p.category, id: first ? p.id : `${p.id}-${slug}`, baseId: p.id, shape: shape || p.shape,
          name: groups.size > 1 && shape ? `${p.name} · ${shape}` : p.name,
          sizes, pricePerM2: row.pricePerM2, sale: !!row.sale,
          specs: specs.get(key(p.collection)) || null, colors: colors(p.name), designs: designs((specs.get(key(p.collection)) || {}).design, row.design),
          minPrice: Math.min(...sizes.map(s => s.retailPrice).filter(v => v !== null)) });
        first = false;
      }
    }
    for (const p of out) if (!Number.isFinite(p.minPrice)) p.minPrice = null;
    return out;
  }
  return { key, table, area, sizePrice, perMeter, runnerWidth, prepare, colors, designs, DESIGN_LIST };
});
