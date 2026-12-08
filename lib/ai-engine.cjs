'use strict';
// Modular KILIM AI Intelligence Engine:
// - Semantic Entity & Negation Parser (separates furniture/room/carpet dimensions, colours, materials, count, references)
// - Independent Per-Room Purchase Contexts (Гостиная vs Спальня without cross-contamination)
// - Strict Invariant Validator (0 budget violations, 0 forbidden colour/material violations, exact requested count)
// - Server-Side Expert Engines (furniture dimension calculator, product comparison, pros/cons, price/m², 5-material comparison, packaging/delivery)

const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';

const FURNITURE_DIM_RE = /(?:диван\S*|стол(?:ик)?\S*|кроват\S*|шкаф\S*|кресл\S*|тумб\S*|комод\S*|стеллаж\S*)\s*(?:шириной\s*|длиной\s*|размером\s*|около\s*)?(\d+(?:[.,]\d+)?)\s*(?:(?:x|х|×|\*|\/|на)\s*(\d+(?:[.,]\d+)?))?\s*(см|м\b)?/gi;

const COUNT_WORDS = [
  [/(?:^|[\s,(])(?:выбер\S*|посоветуй\S*|остав\S*|нужен|хочу)\s+(?:один|одну|1)(?=[\s.,!?]|$)|(?:^|[\s,(])один\s+(?:\S+\s+){0,2}(?:оптимальн|лучш|подходящ|ков[её]р|вариант)/i, 1],
  [/(?:^|[\s,(])(?:два|две|2)\s+(?:\S+\s+){0,2}(?:вариант|ковр|модел|товар)/i, 2],
  [/(?:^|[\s,(])(?:три|3)\s+(?:\S+\s+){0,2}(?:вариант|ковр|модел|товар)/i, 3],
  [/(?:^|[\s,(])(?:четыре|4)\s+(?:\S+\s+){0,2}(?:вариант|ковр|модел|товар)/i, 4],
  [/(?:^|[\s,(])(?:пять|5)\s+(?:\S+\s+){0,2}(?:вариант|ковр|модел|товар)/i, 5]
];

const MATERIAL_KEYS = [
  ['шерсть', /шерст/i, 'Шерсть: натуральная, тёплая, упругая и долговечная. Минусы: дороже, может давать лёгкий пух в первые месяцы, требует бережной чистки, не всегда подходит при аллергии на шерсть.'],
  ['акрил', /акрил/i, 'Акрил: мягкий и тёплый как шерсть, гипоаллергенный, не боится моли, хорошо держит рельеф. Минусы: может немного электризоваться, требует регулярного пылесоса.'],
  ['вискоза', /вискоз/i, 'Вискоза: красивый шёлковый перелив и тонкая прорисовка узора. Минусы: боится обильной влаги и трения — лучше для спальни и спокойной гостиной, не для кухни или активных питомцев.'],
  ['бамбуковый шёлк', /бамбук|шёлк|шелк/i, 'Бамбуковый/эвкалиптовый шёлк: благородный блеск, очень приятный тактильно, гипоаллергенный. Минусы: чувствителен к влаге и агрессивной химии, нужна деликатная чистка.'],
  ['полиэстер', /полиэст|полиэстр|микрополиэст/i, 'Полиэстер (и микрополиэстер): мягкий, стойкий к пятнам и выцветанию, легко чистится, гипоаллергенный — отличный выбор для дома с кошкой или детьми. Минусы: чуть быстрее приминается под очень тяжёлой мебелью, чем плотная шерсть.'],
  ['полипропилен', /полипроп|полироп|хит-?сет|heat/i, 'Полипропилен (хит-сет): самый практичный и доступный, не впитывает влагу и грязь, легко убирается, гипоаллергенный, отлично подходит для питомцев и детей. Минусы: менее «шёлковый» на ощупь, чем вискоза или акрил.'],
  ['хлопок', /хлоп/i, 'Хлопок: натуральный, дышащий, лёгкий, безворсовые хлопковые модели просто чистить. Минусы: тоньше ворсовых ковров, слабее удерживает тепло на холодном полу.']
];

const COLOR_MAP = [
  ['Бежевый', /беж\S*|крем\S*|айвори|песоч\S*|молочн\S*/i],
  ['Серый', /сер\S*|графит\S*|серебр\S*|дымч\S*/i],
  ['Белый', /бел\S*|снежн\S*/i],
  ['Синий', /син\S*|голуб\S*|бирюз\S*|индиго/i],
  ['Зелёный', /зелен\S*|зелён\S*|изумруд\S*|оливк\S*|хаки/i],
  ['Коричневый', /коричнев\S*|шоколад\S*|терракот\S*|орех\S*/i],
  ['Красный', /красн\S*|бордо\S*|винн\S*|бургунд\S*|вишн\S*|гранат\S*|рубин\S*|марсал\S*/i],
  ['Чёрный', /черн\S*|чёрн\S*|антрацит\S*/i]
];

const ORD_RE = [
  [1, /(?:^|[\s,(])(?:перв(?:ый|ого|ому|ом|ая|ую|ое)|№?\s*1(?:\b|[.,)]))(?![\s×xх*\/]\d)/i],
  [2, /(?:^|[\s,(])(?:втор(?:ой|ого|ому|ом|ая|ую|ое)|№?\s*2(?:\b|[.,)]))(?![\s×xх*\/]\d)/i],
  [3, /(?:^|[\s,(])(?:трет(?:ий|ьего|ьему|ьем|ья|ью|ье)|№?\s*3(?:\b|[.,)]))(?![\s×xх*\/]\d)/i],
  [4, /(?:^|[\s,(])(?:четверт(?:ый|ого|ому|ом)|четвёрт(?:ый|ого|ому|ом)|№?\s*4(?:\b|[.,)]))(?![\s×xх*\/]\d)/i],
  [5, /(?:^|[\s,(])(?:пят(?:ый|ого|ому|ом)|№?\s*5(?:\b|[.,)]))(?![\s×xх*\/]\d)/i],
  [6, /(?:^|[\s,(])(?:шест(?:ой|ого|ому|ом)|№?\s*6(?:\b|[.,)]))(?![\s×xх*\/]\d)/i]
];

function extractNegations(text) {
  const q = String(text || '').toLowerCase().replace(/ё/g, 'е');
  const avoidColors = new Set();
  const doubtColors = new Set();
  const avoidMaterials = new Set();
  // Capture explicit negations even with intervening words ("синий цвет мне не нравится", "без бежевого и серого", "шерсть не рассматриваю")
  const negClauses = [
    ...(q.match(/(?:без|не|кроме|исключ\S*|только не)\s+[^.!?;,]{2,60}/g) || []),
    ...(q.match(/[^.!?;,]{2,65}\s+(?:(?:мне\s+)?не\s+(?:нрав\S*|хочу|надо|нуж\S*|рассматрив\S*|предлага\S*|подход\S*)|точно\s+не)/g) || [])
  ];
  for (const cl of negClauses) {
    for (const [name, re] of COLOR_MAP) if (re.test(cl)) avoidColors.add(name);
    for (const [name, re] of MATERIAL_KEYS) if (re.test(cl)) avoidMaterials.add(name);
  }
  // Capture doubts ("боюсь, что синий ковёр будет слишком выделяться", "сомневаюсь насчёт синего")
  const doubtClauses = q.match(/(?:боюсь|сомневаюсь|смущает|переживаю|кажется)[^.!?;]{2,80}/g) || [];
  for (const cl of doubtClauses) {
    for (const [name, re] of COLOR_MAP) if (re.test(cl) && !avoidColors.has(name)) doubtColors.add(name);
  }
  const avoidSolid = /не\s+однотон|без\s+однотон/.test(q);
  const warmPalette = /(?:тепл\S*\s+(?:благородн\S*\s+)?оттен|благородн\S*\s+оттен|тепл\S*\s+тон|тепл\S*\s+цвет|уютн\S*\s+тепл|кремов|бежев\S*\s+или\s+песоч)/i.test(q);
  return { avoidColors: [...avoidColors], doubtColors: [...doubtColors], avoidMaterials: [...avoidMaterials], avoidSolid, warmPalette };
}

function extractFurniture(text) {
  const q = String(text || '').toLowerCase();
  const items = [];
  let m;
  const re = new RegExp(FURNITURE_DIM_RE.source, 'gi');
  while ((m = re.exec(q)) !== null) {
    const raw = m[0];
    const kind = /диван/.test(raw) ? 'sofa' : /кроват/.test(raw) ? 'bed' : /стол/.test(raw) ? 'table' : 'furniture';
    let a = parseFloat(m[1].replace(',', '.'));
    let b = m[2] ? parseFloat(m[2].replace(',', '.')) : null;
    const unit = m[3] || (a > 20 ? 'см' : 'м');
    if (unit === 'см' || a > 20) a = +(a / 100).toFixed(2);
    if (b !== null && (unit === 'см' || b > 20)) b = +(b / 100).toFixed(2);
    items.push({ kind, a, b, raw });
  }
  return items;
}

function extractRequestedCount(text) {
  for (const [re, n] of COUNT_WORDS) if (re.test(text)) return n;
  return null;
}

function extractReferences(text, batchLen) {
  const refs = [];
  for (const [idx, re] of ORD_RE) {
    if (re.test(text)) refs.push(idx);
  }
  if (batchLen && /(?:^|[\s,(])последн(?:ий|его|ему|ем|яя|юю|ее)(?=[\s.,!?)]|$)/i.test(text)) {
    refs.push(batchLen);
  }
  return [...new Set(refs)].filter(n => !batchLen || n <= batchLen);
}

function stripFurnitureAndNegations(text) {
  return String(text || '')
    .replace(FURNITURE_DIM_RE, ' ')
    .replace(/(?:без|кроме|исключ\S*|только не)\s+(?:[а-яё-]+(?:\s+и\s+[а-яё-]+)?)/gi, ' ')
    .replace(/[а-яё-]+\s+(?:точно\s+)?не\s+(?:хочу|рассматрив\S*|надо|нуж\S*)/gi, ' ');
}

// Independent per-room purchase context manager (scoped strictly to the active purchaseSessionId!)
function syncRoomContext(state, currentRoom, newCriteria = {}) {
  if (!state.contexts) state.contexts = {};
  const sid = state.purchaseSessionId || 'default';
  const prevRoom = state.activeRoom || state.prefs?.room || '';
  if (prevRoom && currentRoom && prevRoom !== currentRoom) {
    // Save outgoing room context cleanly under active purchaseSessionId
    state.contexts[prevRoom] = {
      sessionId: sid,
      prefs: JSON.parse(JSON.stringify(state.prefs || {})),
      batch: [...(state.batch || [])],
      focus: state.focus ? { ...state.focus } : null,
      avoidMaterials: [...(state.avoidMaterials || [])]
    };
    const saved = state.contexts[currentRoom];
    if (saved && (!saved.sessionId || saved.sessionId === sid)) {
      // Restore previously saved context ONLY if it belongs to the SAME purchaseSessionId!
      state.prefs = JSON.parse(JSON.stringify(saved.prefs || { room: currentRoom }));
      state.batch = [...(saved.batch || [])];
      state.focus = saved.focus ? { ...saved.focus } : null;
      state.avoidMaterials = [...(saved.avoidMaterials || [])];
      state.activeRoom = currentRoom;
      return { switched: true, from: prevRoom, to: currentRoom, restored: true };
    }
    // Fresh room context — do NOT leak old room's budget/size/exclusions!
    state.prefs = { room: currentRoom };
    state.batch = [];
    state.focus = null;
    state.avoidMaterials = [];
    state.activeRoom = currentRoom;
    return { switched: true, from: prevRoom, to: currentRoom, restored: false };
  }
  if (currentRoom) state.activeRoom = currentRoom;
  return { switched: false };
}

// Strict invariant validator — NEVER leaks over-budget, forbidden colour, or forbidden material carpets!
function validateCandidates(items, { budget, avoidColors = [], avoidMaterials = [], limit = 6, shape = '' } = {}) {
  const avC = new Set(avoidColors.map(x => String(x).toLowerCase()));
  const avM = avoidMaterials.map(m => MATERIAL_KEYS.find(([k]) => k === m)?.[1] || new RegExp(m, 'i'));
  const out = [];
  for (const p of items) {
    // 1. Check forbidden colours against both p.colors AND product name (e.g. BEIGE / CREAM / GREY in SKU name)
    if (avC.size) {
      const hayC = `${(p.colors || []).join(' ')} ${p.name || ''}`.toLowerCase();
      let badColor = false;
      for (const [cname, cre] of COLOR_MAP) {
        if (avC.has(cname.toLowerCase())) {
          const en = { 'Бежевый': /beige|cream|ivory|sand|vizon/i, 'Серый': /grey|gray|silver|anthracite/i, 'Белый': /white|ecru/i, 'Синий': /blue|navy|turq/i, 'Зелёный': /green|emerald|olive/i, 'Коричневый': /brown|choco|terra/i, 'Красный': /red|bordo|burgundy/i, 'Чёрный': /black/i }[cname];
          if (cre.test(hayC) || (en && en.test(hayC))) { badColor = true; break; }
        }
      }
      if (badColor) continue;
    }
    // 2. Check forbidden materials
    if (avM.length) {
      const mat = String((p.specs && p.specs.material) || p.material || '').toLowerCase();
      if (avM.some(re => re.test(mat))) continue;
    }
    // 3. Enforce strict budget on sizes
    if (budget) {
      const validSizes = (p.sizes || []).filter(s => s.retailPrice && (shape === 'дорожка' || !s.perMeter) && s.retailPrice <= budget);
      if (!validSizes.length) continue;
      out.push({ ...p, sizes: validSizes });
    } else {
      out.push(p);
    }
    if (out.length >= limit) break;
  }
  return out;
}

// Expert deterministic handlers for multi-part & analytical queries
function recommendByFurniture(furniture) {
  if (!furniture.length) return null;
  const sofa = furniture.find(f => f.kind === 'sofa');
  const bed = furniture.find(f => f.kind === 'bed');
  const table = furniture.find(f => f.kind === 'table');
  const lines = [];
  if (sofa) {
    const recW = sofa.a >= 2.6 ? '2,4×3,4 м или 2,5×3,5 м (минимум 2×3 м)' : sofa.a >= 2.0 ? '2×3 м или 2,4×3,4 м' : '1,6×2,3 м или 2×3 м';
    lines.push(`Для дивана шириной ${Math.round(sofa.a * 100)} см оптимальный ковёр — **${recW}**: края ковра должны выходить за пределы дивана на 20–30 см с каждой стороны, а передние ножки дивана — стоять на ковре.`);
  }
  if (table && table.b) {
    lines.push(`Журнальный столик ${Math.round(table.a * 100)}×${Math.round(table.b * 100)} см полностью встанет в центре ковра с комфортным запасом вокруг.`);
  }
  if (bed) {
    const recB = bed.a >= 1.8 ? '2,4×3,4 м или 2,5×3,5 м (под нижние 2/3 кровати) либо два прикроватных 0,8×1,5 м' : '2×3 м под кровать или прикроватные 0,8×1,5 м';
    lines.push(`Для кровати ${Math.round(bed.a * 100)}×${Math.round((bed.b || 2) * 100)} см подойдёт размер **${recB}**, чтобы при вставании ноги сразу попадали на мягкий ворс.`);
  }
  return lines.join('\n');
}

function compareProductsText(items, stockFn) {
  if (items.length < 2) return null;
  const lines = ['Сравнение выбранных моделей:'];
  items.forEach((p, idx) => {
    const sp = p.specs || {};
    const s0 = p.sizes.find(s => s.retailPrice) || p.sizes[0];
    const mat = sp.material || p.material || 'уточняется';
    const pile = sp.pile || p.pileHeight || 'уточняется';
    const dens = sp.density || p.density || 'уточняется';
    const priceStr = s0 && s0.retailPrice ? `${rub(s0.retailPrice)} за ${String(s0.label).split(' · ')[0]}` : 'по запросу';
    lines.push(`${idx + 1}) ${p.name} (${p.country}, ${p.collection}) — ${priceStr}; материал: ${mat}; ворс: ${pile}; плотность: ${dens}${p.pricePerM2 ? `; цена за м²: ${rub(p.pricePerM2)}` : ''}.`);
  });
  return lines.join('\n');
}

function prosConsText(items) {
  if (!items.length) return null;
  const lines = ['Честные плюсы и нюансы этих моделей:'];
  items.slice(0, 3).forEach((p, i) => {
    const sp = p.specs || {};
    const mat = String(sp.material || p.material || '').toLowerCase();
    const mm = parseFloat(String(sp.pile || p.pileHeight || '').replace(',', '.')) || null;
    const pros = [], cons = [];
    if (/полиэст|полипроп|хит-?сет/.test(mat)) { pros.push('простая чистка, устойчивость к пятнам и когтям'); cons.push('синтетическое волокно, со временем может приминаться под тяжёлыми ножками'); }
    else if (/вискоз|шёлк|шелк|бамбук/.test(mat)) { pros.push('благородный блеск и мягкость'); cons.push('боится обильной влаги и активных когтей питомцев'); }
    else if (/акрил/.test(mat)) { pros.push('мягкий и тёплый как шерсть, гипоаллергенный'); cons.push('требует регулярной уборки пылесосом без турбощётки'); }
    else if (/шерст/.test(mat)) { pros.push('натуральная, тёплая, долго держит форму'); cons.push('дороже синтетики, возможен лёгкий пух в первые месяцы'); }
    else { pros.push('сбалансированное фабричное плетение'); cons.push('точный состав стоит уточнить по ярлыку перед влажной чисткой'); }
    if (mm !== null && mm <= 8) pros.push(`короткий ворс ${mm} мм — удобно для робота-пылесоса`);
    else if (mm !== null && mm >= 12) cons.push(`высокий ворс ${mm} мм — сложнее вычищать шерсть животных`);
    lines.push(`${i + 1}) ${p.name}: + ${pros.join(', ')}; нюансы: ${cons.join(', ')}.`);
  });
  return lines.join('\n');
}

function pricePerM2Text(items) {
  if (!items.length) return null;
  const lines = ['Расчёт цены за квадратный метр:'];
  items.slice(0, 4).forEach((p, i) => {
    const s0 = p.sizes.find(s => s.retailPrice && !s.perMeter) || p.sizes[0];
    const m = s0 && String(s0.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/);
    const area = m ? +(parseFloat(m[1].replace(',', '.')) * parseFloat(m[2].replace(',', '.'))).toFixed(2) : null;
    const m2 = p.pricePerM2 || (area && s0?.retailPrice ? Math.round(s0.retailPrice / area) : null);
    lines.push(`${i + 1}) ${p.name}: ${m2 ? rub(m2) + '/м²' : 'уточняется'}${area && s0?.retailPrice ? ` (размер ${String(s0.label).split(' · ')[0]} = ${area} м² → ${rub(s0.retailPrice)})` : ''}.`);
  });
  return lines.join('\n');
}

function compareMaterialsText(text) {
  const q = String(text || '').toLowerCase();
  const matched = MATERIAL_KEYS.filter(([, re]) => re.test(q));
  if (matched.length < 2) return null;
  return 'Сравнение материалов:\n' + matched.map(([, , desc]) => '• ' + desc).join('\n');
}

const PACKAGING_TEXT = 'Ковры отправляем в плотной защитной плёнке и влагостойкой упаковке, свёрнутыми в рулон. При получении в СДЭК или у курьера вы проверяете целостность упаковки и ковра. Если возникнет повреждение при перевозке, фиксируйте акт при получении и сразу напишите нам — разберём ситуацию напрямую с владельцем.';

// Hybrid Recommendation Engine (Stage B strict full-catalog filtering + Stage C/D adaptive weighted + diversity-aware ranking)
const EN_COLOR_RE = {
  'Бежевый': /beige|cream|ivory|sand|vizon|ecru|latte|camel|gold|taupe/i,
  'Серый': /grey|gray|silver|anthracite|smoke|ash/i,
  'Белый': /white|snow/i,
  'Синий': /blue|navy|turq|indigo|denim|cobalt|sky|azure/i,
  'Зелёный': /green|emerald|olive|sage|mint|khaki/i,
  'Коричневый': /brown|choco|coffee|terra|mocha|walnut|bronze|rust/i,
  'Красный': /red|bordo|burgundy|wine|ruby|brick|claret|maroon/i,
  'Чёрный': /black|onyx/i
};
const WARM_RE = /беж|крем|молоч|песоч|коричн|шоколад|терракот|золот|кофе|орех|beige|cream|ivory|sand|vizon|gold|coffee|brown|camel|taupe|latte|terra/i;

function rankCandidates(fullCatalog, profile = {}) {
  const {
    budget = null,
    size = null, // [w, l]
    shape = '',
    wantColors = [],
    avoidColors = [],
    doubtColors = [],
    avoidMaterials = [],
    warmPalette = false,
    petsOrKids = false,
    design = '',
    country = '',
    room = '',
    preferredMaterial = '',
    stock = {},
    rejected = [],
    shown = [],
    excludeShown = false,
    limit = 12,
    sizeHitFn = null
  } = profile;

  const rejSet = new Set(rejected || []);
  const shownSet = new Set(shown || []);
  const avC = new Set((avoidColors || []).map(x => String(x).toLowerCase()));
  const dbC = new Set((doubtColors || []).map(x => String(x).toLowerCase()));
  const avM = (avoidMaterials || []).map(m => MATERIAL_KEYS.find(([k]) => k === m)?.[1] || new RegExp(m, 'i'));
  const wantC = new Set((wantColors || []).map(x => String(x).toLowerCase()));

  const hasColor = (p, cname) => {
    const hay = `${(p.colors || []).join(' ')} ${p.name || ''}`.toLowerCase();
    const row = COLOR_MAP.find(([n]) => n.toLowerCase() === cname.toLowerCase());
    const en = EN_COLOR_RE[row ? row[0] : cname];
    return Boolean((row && row[1].test(hay)) || (en && en.test(hay)));
  };

  const matchSize = (s, tol = 0.12) => {
    if (!size) return true;
    if (sizeHitFn) return sizeHitFn(s, size, tol);
    const m = String(s.label || '').replace(/,/g, '.').match(/^(\d+(?:\.\d+)?)\s*[xх×]\s*(\d+(?:\.\d+)?)/i);
    if (!m) return false;
    const a = Number(m[1]), b = Number(m[2]);
    return (Math.abs(a - size[0]) <= tol && Math.abs(b - size[1]) <= tol) || (Math.abs(a - size[1]) <= tol && Math.abs(b - size[0]) <= tol);
  };

  const scored = [];
  for (const p of fullCatalog) {
    if (rejSet.has(p.id) || (p.baseId && rejSet.has(p.baseId))) continue;
    if (excludeShown && (shownSet.has(p.id) || (p.baseId && shownSet.has(p.baseId)))) continue;
    const st = stock[p.id] || stock[p.baseId];
    if (st && (st.status === 'hidden' || st.status === 'out')) continue;
    if (country && p.country !== country) continue;
    // Must have a real photo
    const hasPhoto = (p.photos || []).some(ph => ph && ph.src && !ph.src.includes('photo-unavailable'));
    if (!hasPhoto) continue;
    // Strict forbidden colors (checks both RU colors and EN SKU name!)
    let badColor = false;
    for (const c of avC) if (hasColor(p, c)) { badColor = true; break; }
    if (badColor) continue;
    // Strict forbidden materials
    const mat = String((p.specs && p.specs.material) || p.material || '').toLowerCase();
    if (avM.some(re => re.test(mat))) continue;

    // Stage B: Variant-level filtering (available + budget + shape + size)
    const availSizes = (p.sizes || []).filter(s => {
      if (!s || !s.retailPrice) return false;
      if (shape !== 'дорожка' && s.perMeter) return false;
      const sSt = (st && st.sizes && st.sizes[s.label]) || s.stockStatus || 'В наличии';
      if (/нет в наличии|out/i.test(String(sSt))) return false;
      if (budget && s.retailPrice > budget) return false;
      if (shape && !new RegExp(shape, 'i').test(String(s.label))) return false;
      return true;
    });
    if (!availSizes.length) continue;

    let bestSize = null;
    let exactSize = false;
    const isNonRect = s => /кругл|овальн|дорожк|-oval$|-round$/i.test(`${p.id} ${p.name} ${p.shape || ''} ${s.label}`);
    if (size) {
      const exacts = availSizes.filter(s => matchSize(s, 0.12) && (shape || !isNonRect(s)));
      if (exacts.length) {
        bestSize = exacts.sort((a, b) => b.retailPrice - a.retailPrice)[0];
        exactSize = true;
      } else {
        const reqArea = size[0] * size[1];
        const near = availSizes.filter(s => {
          if (!matchSize(s, 0.45) || (!shape && isNonRect(s))) return false;
          const dm = String(s.label || '').replace(/,/g, '.').match(/^(\d+(?:\.\d+)?)\s*[xх×]\s*(\d+(?:\.\d+)?)/i);
          if (!dm) return false;
          const ratio = (Number(dm[1]) * Number(dm[2])) / reqArea;
          return ratio >= 0.65 && ratio <= 1.55; // never substitute a substantially smaller carpet as equivalent
        });
        if (!near.length) continue; // strict size discipline: do not return 1x3 or 2x2 round for 2x3!
        bestSize = near.sort((a, b) => b.retailPrice - a.retailPrice)[0];
      }
    } else {
      const poolSizes = shape ? availSizes : availSizes.filter(s => !isNonRect(s));
      const useSizes = poolSizes.length ? poolSizes : availSizes;
      bestSize = useSizes.sort((a, b) => a.retailPrice - b.retailPrice)[0];
    }

    // Stage C & D: Adaptive weighted scoring
    const wInterior = warmPalette ? 0.35 : 0.30;
    const wPractice = petsOrKids ? 0.35 : 0.25;
    const wAesthetic = 0.20;
    const wQuality = 0.15;
    const wValue = 0.10;

    const hay = `${p.name || ''} ${(p.colors || []).join(' ')} ${(p.designs || []).join(' ')} ${p.collection || ''}`.toLowerCase();
    const sp = p.specs || {};
    const pileMm = parseFloat(String(sp.pile || p.pileHeight || '').replace(',', '.')) || null;
    const densityNum = parseInt(String(sp.density || '').replace(/\s+/g, ''), 10) || 0;

    let sInterior = 0.5;
    if (warmPalette) sInterior = WARM_RE.test(hay) ? 1.0 : 0.15;
    if (wantC.size) {
      let hit = false;
      for (const c of wantC) if (hasColor(p, c)) { hit = true; break; }
      sInterior = hit ? Math.min(1, sInterior + 0.45) : Math.max(0.1, sInterior - 0.3);
    }
    // Deprioritize doubted colors ("боюсь, что синий будет слишком выделяться")
    for (const c of dbC) if (hasColor(p, c)) sInterior = Math.max(0.05, sInterior - 0.55);

    let sPractice = 0.5;
    if (/полиэст|полипроп|хит-?сет|акрил/i.test(mat)) sPractice += 0.3;
    if (/вискоз/i.test(mat) && petsOrKids) sPractice -= 0.45;
    if (pileMm !== null) {
      if (pileMm <= 10) sPractice += 0.25;
      else if (pileMm > 15 && petsOrKids) sPractice -= 0.3;
    }
    sPractice = Math.max(0, Math.min(1, sPractice));

    let sAesthetic = 0.5;
    if (design && new RegExp(design, 'i').test(hay)) sAesthetic += 0.35;
    if (room && /гостин|спальн/i.test(room) && /современ|классич|абстракт|рельеф/i.test(hay)) sAesthetic += 0.15;
    sAesthetic = Math.min(1, sAesthetic);

    let sQuality = 0.4;
    if (densityNum >= 1000000) sQuality += 0.35;
    else if (densityNum >= 500000) sQuality += 0.2;
    if (sp.base && /хлоп/i.test(sp.base)) sQuality += 0.15;
    if (sp.pile) sQuality += 0.1;
    if (preferredMaterial && mat.includes(String(preferredMaterial).toLowerCase())) sQuality += 0.2;
    sQuality = Math.min(1, sQuality);

    let sValue = 0.6;
    if (budget && bestSize.retailPrice) {
      const ratio = bestSize.retailPrice / budget;
      sValue = ratio >= 0.6 && ratio <= 1.0 ? 0.95 : ratio < 0.6 ? 0.75 : 0.4;
    }

    let total = wInterior * sInterior + wPractice * sPractice + wAesthetic * sAesthetic + wQuality * sQuality + wValue * sValue;
    if (exactSize) total += 0.25;
    if (shownSet.has(p.id)) total -= 0.35; // diversity-aware penalty for previously shown models

    // Concise unique 2–5 word benefits (no size duplication, never calling approximate size "exact")
    const reasons = [];
    if (warmPalette && WARM_RE.test(hay)) reasons.push('тёплая благородная палитра');
    if (petsOrKids && pileMm && pileMm <= 10) reasons.push('проще чистить от шерсти');
    if (densityNum >= 1000000) reasons.push('высокая плотность узора');
    if (sp.pileType && /рельеф/i.test(sp.pileType)) reasons.push('выразительный рельефный узор');
    if (sp.base && /хлоп/i.test(sp.base)) reasons.push('натуральная хлопковая основа');
    if (/классич/i.test(hay)) reasons.push('классический орнамент');
    else if (/современ|абстракт/i.test(hay)) reasons.push('современный спокойный рисунок');
    if (!reasons.length) reasons.push('универсальный оттенок для интерьера');

    scored.push({ product: { ...p, sizes: [bestSize, ...availSizes.filter(s => s !== bestSize)] }, bestSize, exactSize, score: +total.toFixed(4), reasons });
  }

  scored.sort((a, b) => b.score - a.score);
  // Diversity-aware top selection: prefer distinct collections first so recommendations never feel repetitive
  const picked = [];
  const usedCols = new Set();
  for (const row of scored) {
    const col = String(row.product.collection || row.product.id).toLowerCase();
    if (!usedCols.has(col)) {
      usedCols.add(col);
      picked.push(row);
      if (picked.length >= limit) break;
    }
  }
  if (picked.length < limit) {
    const pickedIds = new Set(picked.map(r => r.product.id));
    for (const row of scored) {
      if (!pickedIds.has(row.product.id)) {
        picked.push(row);
        if (picked.length >= limit) break;
      }
    }
  }
  return picked;
}

module.exports = {
  extractNegations,
  extractFurniture,
  extractRequestedCount,
  extractReferences,
  stripFurnitureAndNegations,
  syncRoomContext,
  validateCandidates,
  rankCandidates,
  recommendByFurniture,
  compareProductsText,
  prosConsText,
  pricePerM2Text,
  compareMaterialsText,
  PACKAGING_TEXT
};
