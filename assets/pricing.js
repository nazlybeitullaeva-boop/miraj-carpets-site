// Retail pricing shared by the storefront (browser) and the server (Node).
// Price of a size = area in m² × retail price per m² of its collection (owner's price list).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MirazhPricing = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const ALIASES = { BANCO: 'BANCO', NUANS: 'VALS', TUANA: 'BOYUT', PERSIA1500: 'PERSIALUX1500' };
  // Бюджетный сегмент (эконом) — список владельца, 01.12.2026. Плашка «Недорогие» на витрине и подбор «недорого» у ИИ-менеджера.
  const BUDGET = ['MONALIZA', 'FLORIDA', 'KOND', 'BIANCA', 'CROSS', 'CANNA', 'CASTOR', 'LUXEMBOURG', 'MINERVA', 'MISSHA', 'LOTUS', 'BODRUM'];
  // Премиальный сегмент — список владельца, 01.12.2026. Плашка и метка «Премиум» на витрине, подбор «премиум / элитный» у ИИ.
  const PREMIUM = ['BOSTON', 'CREANTE', 'JULIA', 'MILLENNIUM', 'MARRAKECH', 'SOHO', 'MOTION', 'OLIMPOS', 'SEVILLA', 'CROWN', 'VALENCIA', 'HARIR KERMAN', 'KASHAN LUX', 'VIVALDI',
    'CLEOPATRA', 'FARSI 1200', 'PARIS', 'PERSIA LUX 1500', 'PLATINUM', 'QUM', 'VENICE', 'VERSAILLES', 'COSAN', 'HARMONY', 'NEW PYRAMID', 'RIO VISTA', 'ROVER'];
  // "VALS(NUANS)" -> "VALS", "Ban-Co" -> "BANCO", "VERSAILLES " -> "VERSAILLES"
  function key(name) {
    const k = String(name || '').toUpperCase().replace(/\(.*?\)/g, '').replace(/[^A-Z0-9]/g, '');
    return ALIASES[k] || k;
  }
  const BUDGET_KEYS = new Set(BUDGET.map(key));
  const isBudget = name => BUDGET_KEYS.has(key(name));
  const PREMIUM_KEYS = new Set(PREMIUM.map(key));
  const isPremium = name => PREMIUM_KEYS.has(key(name));
  const segment = name => isPremium(name) ? 'premium' : isBudget(name) ? 'budget' : 'middle';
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
  // Rolled runner ("0,8x25 м · ковровая дорожка"): sold cut to length, priced per running metre = width × price per m².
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
  const SHAPE_SLUG = { 'прямоугольный': 'rect', 'овальный': 'oval', 'круглый': 'round', 'квадратный': 'square', 'дорожка': 'runner', 'ковровая дорожка': 'runner' };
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
    ['Красный', /\b(RED|BORDO|BURGUNDY|WINE|MAROON|MARSELA|CLARET|RUBY)\b/],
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
  // Styles as on altyn-kovri.ru. One style per collection: the owner's choice, otherwise from the collection description.
  const DESIGN_LIST = ['Классический', 'Неоклассика', 'Современный', 'Этника', 'Пушистики'];
  const DESIGNS = [['Неоклассика', /современная классика|неоклассик/i], ['Классический', /классич/i], ['Современный', /современ|модерн|абстрак/i], ['Этника', /восточн|этник/i], ['Пушистики', /пушист|шегги|shaggy/i]];
  function designs(text, chosen) {
    if (DESIGN_LIST.includes(chosen)) return [chosen];
    const first = String(text || '').split(/[,;/]/)[0];
    const hit = DESIGNS.find(([, re]) => re.test(first));
    return hit ? [hit[0]] : [];
  }
  // Pile as on Altyn: Безворсовый / Короткий / Длинный (from the collection's pile height).
  function pile(spec) {
    const t = String((spec && (spec.pile + ' ' + (spec.pileType || ''))) || '');
    if (/безворс/i.test(t)) return 'Безворсовый';
    if (/длинноворс|шегги/i.test(t)) return 'Длинный';
    const mm = (t.match(/\d+/g) || []).map(Number);
    return mm.length ? (Math.max(...mm) >= 15 ? 'Длинный' : 'Короткий') : null;
  }
  // Rooms as on Altyn: from the collection purpose; runners also suit a hallway.
  const ROOMS = [['Гостиная', /гостин|зал/i], ['Спальня', /спальн/i], ['Детская', /детск/i], ['Прихожая', /прихож|коридор/i], ['Кухня', /кухн/i], ['Кабинет', /кабинет|офис/i]];
  function rooms(spec, shape) {
    const out = ROOMS.filter(([, re]) => re.test(String((spec && spec.purpose) || ''))).map(([r]) => r);
    if (/дорожка/.test(shape || '') && !out.includes('Прихожая')) out.push('Прихожая');
    return out;
  }
  // Applies prices, hides collections absent from the price list and splits one supplier
  // product into separate cards per shape (oval and rectangular are separate cards for buyers).
  // Наличие показываем честно: статический остаток из старого импорта не выдаём за «в наличии».
  // «В наличии» без числа остатка считается подтверждённым только при свежей отметке проверки
  // (stockCheckedAt). Иначе — «Наличие уточняется».
  const STOCK_FRESH_HOURS = 30;
  function honestStatus(s) {
    const raw = String(s.stockStatus || '').replace(/ у поставщика/i, '').trim();
    const qty = (s.stockQty === null || s.stockQty === undefined || s.stockQty === '') ? null : Number(s.stockQty);
    const at = s.stockCheckedAt || s.checkedAt || null;
    const fresh = !!at && Number.isFinite(Date.parse(at)) && (Date.now() - Date.parse(at)) <= STOCK_FRESH_HOURS * 3600e3;
    if (!raw) return 'Наличие уточняется';
    if (qty !== null && Number.isFinite(qty)) {
      if (!fresh) return 'Наличие уточняется';
      if (qty <= 0) return 'Нет в наличии';   // число есть, но проверено давно
      return qty <= 2 ? 'Осталось мало' : 'В наличии';
    }
    if (/^(в наличии|осталось мало)$/i.test(raw)) return fresh ? raw : 'Наличие уточняется';
    return raw;
  }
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
        groups.get(shape).push({ ...s, stockStatus: honestStatus(s), retailPrice: sizePrice(s.label, row.pricePerM2), perMeter: perMeter(s.label) });
      }
      let first = true;
      for (const [shape, sizes] of groups) {
        const slug = SHAPE_SLUG[shape] || encodeURIComponent(shape || 'other');
        out.push({ ...p, category: { 'Турция': 'turkey', 'Иран': 'iran', 'Китай': 'china' }[p.country] || p.category, id: first ? p.id : `${p.id}-${slug}`, baseId: p.id, shape: shape || p.shape,
          name: groups.size > 1 && shape ? `${p.name} · ${shape}` : p.name,
          sizes, pricePerM2: row.pricePerM2, sale: !!row.sale, segment: segment(p.collection),
          specs: specs.get(key(p.collection)) || null, colors: colors(p.name), designs: designs((specs.get(key(p.collection)) || {}).design, row.design), pile: pile(specs.get(key(p.collection))), rooms: rooms(specs.get(key(p.collection)), shape),
          minPrice: Math.min(...sizes.map(s => s.retailPrice).filter(v => v !== null)) });
        first = false;
      }
    }
    for (const p of out) if (!Number.isFinite(p.minPrice)) p.minPrice = null;
    return out;
  }
  return { honestStatus, key, BUDGET, isBudget, PREMIUM, isPremium, segment, table, area, sizePrice, perMeter, runnerWidth, prepare, colors, designs, pile, rooms, DESIGN_LIST };
});
