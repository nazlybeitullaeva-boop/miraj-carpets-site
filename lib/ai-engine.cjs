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
  ['Бежевый', /беж\S*|крем\S*|айвори|песоч\S*|молочн\S*|слонов\S*|шампан\S*/i],
  ['Серый', /сер\S*|графит\S*|серебр\S*|дымч\S*|антрацит\S*|стальн\S*/i],
  ['Белый', /бел\S*|снежн\S*|экрю/i],
  ['Синий', /син\S*|голуб\S*|бирюз\S*|индиго|нави|лазур\S*|сапфир\S*/i],
  ['Зелёный', /зелен\S*|зелён\S*|изумруд\S*|оливк\S*|хаки|мятн\S*|фисташ\S*|малахит\S*/i],
  ['Коричневый', /коричнев\S*|шоколад\S*|кофейн\S*|орех\S*|мокко|каштан\S*/i],
  ['Терракотовый', /терракот\S*|кирпич\S*|ржав\S*|оранжев\S*|медн\S*/i],
  ['Золотой', /золот\S*|желт\S*|жёлт\S*|горчич\S*|янтар\S*/i],
  ['Красный', /красн\S*|бордо\S*|винн\S*|бургунд\S*|вишн\S*|гранат\S*|рубин\S*|марсал\S*|ал(?:ый|ого|ому|ым|ая|ое|ые)/i],
  ['Розовый', /розов\S*|пудров\S*|пыльн\S*\s+роз|малинов\S*/i],
  ['Фиолетовый', /фиолет\S*|сирен\S*|лилов\S*|лавандов\S*|сливов\S*|баклажан\S*/i],
  ['Чёрный', /черн\S*|чёрн\S*|(?:^|[^а-яё])угольн\S*/i],
  ['Разноцветный', /разноцвет\S*|мультиколор|пестр\S*|пёстр\S*/i]
];

// Specific shade definitions (distinguished from broad color categories; never treat every RED as wine/burgundy!)
const SHADE_SPECS = [
  { id: 'wine_bordo', category: 'Красный', label: 'винный/бордовый', ruRe: /винн\S*|бордо\S*|бургунд\S*|гранат\S*|марсал\S*|вишн\S*|рубин\S*/i, enRe: /\b(BORDO|BURGUNDY|WINE|MAROON|MARSELA|CLARET|RUBY)\b/i },
  { id: 'red', category: 'Красный', label: 'красный', ruRe: /красн\S*|ал(?:ый|ого|ому|ым|ая|ое|ые)/i, enRe: /\bRED\b/i },
  { id: 'terracotta', category: 'Терракотовый', label: 'терракотовый', ruRe: /терракот\S*|кирпич\S*|ржав\S*/i, enRe: /\b(TERRA|RUST|TARCIN)\b/i },
  { id: 'cream_ivory', category: 'Бежевый', label: 'кремовый/айвори', ruRe: /крем\S*|айвори|молочн\S*|слонов\S*/i, enRe: /\b(CREAM|KREM|IVORY|BONE|ECRU)\b/i },
  { id: 'beige_sand', category: 'Бежевый', label: 'бежевый/песочный', ruRe: /беж\S*|песоч\S*/i, enRe: /\b(BEIGE|BEJ|BEGIE|BEIG|SAND|V[Iİ]ZON|NATURAL|CAMEL|TAUPE)\b/i },
  { id: 'navy_deep_blue', category: 'Синий', label: 'тёмно-синий/нави', ruRe: /темно[-\s]*син\S*|тёмно[-\s]*син\S*|нави|индиго|сапфир\S*/i, enRe: /\b(NAVY|INDIGO|COBALT)\b/i },
  { id: 'blue_turq', category: 'Синий', label: 'синий/бирюзовый', ruRe: /син\S*|голуб\S*|бирюз\S*/i, enRe: /\b(BLUE|MAVI|TURQUOISE|TURQ|SKY|AZURE)\b/i },
  { id: 'emerald_green', category: 'Зелёный', label: 'изумрудный/зелёный', ruRe: /изумруд\S*|малахит\S*|зелен\S*|зелён\S*|оливк\S*|хаки/i, enRe: /\b(GREEN|EMERALD|OLIVE|SAGE|MINT|KHAKI)\b/i },
  { id: 'graphite_grey', category: 'Серый', label: 'графитовый/антрацит', ruRe: /графит\S*|антрацит\S*|темно[-\s]*сер\S*|тёмно[-\s]*сер\S*/i, enRe: /\b(ANTH?RA[CS]I?TE?|ANTRACIT|ANTRASIT|COAL|SMOKY?|SMOKE)\b/i },
  { id: 'grey_silver', category: 'Серый', label: 'серый/серебристый', ruRe: /сер\S*|серебр\S*/i, enRe: /\b(GREY|GRAY|GRI|GRİ|SILVER|PIGEON|ASH)\b/i },
  { id: 'chocolate_brown', category: 'Коричневый', label: 'шоколадный/коричневый', ruRe: /шоколад\S*|коричнев\S*|кофейн\S*|орех\S*|мокко/i, enRe: /\b(BROWN|COFFEE|KAHVE|NESCAFEE?|WALNUT|CHOCO|MOCHA|TUTUN)\b/i },
  { id: 'gold', category: 'Золотой', label: 'золотой', ruRe: /золот\S*|горчич\S*|желт\S*|жёлт\S*/i, enRe: /\b(GOLD|GOLDEN|YELLOW)\b/i },
  { id: 'pink_pudra', category: 'Розовый', label: 'розовый/пудровый', ruRe: /розов\S*|пудров\S*|пыльн\S*\s+роз/i, enRe: /\b(PINK|ROSE|PUDRA)\b/i },
  { id: 'purple_lilac', category: 'Фиолетовый', label: 'фиолетовый/лиловый', ruRe: /фиолет\S*|сирен\S*|лилов\S*|лавандов\S*|сливов\S*/i, enRe: /\b(LILAC|PURPLE|MOR)\b/i },
  { id: 'black', category: 'Чёрный', label: 'чёрный', ruRe: /черн\S*|чёрн\S*|угольн\S*/i, enRe: /\b(BLACK|ONYX)\b/i },
  { id: 'white', category: 'Белый', label: 'белый', ruRe: /бел\S*|снежн\S*/i, enRe: /\b(WHITE|BEYAZ|SNOW)\b/i },
  { id: 'multi', category: 'Разноцветный', label: 'разноцветный', ruRe: /разноцвет\S*|мультиколор|пестр\S*|пёстр\S*/i, enRe: /\bMULTI\b/i }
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
  const hasExplicitSaturatedColor = /красн\S*|бордо\S*|винн\S*|бургунд\S*|вишн\S*|гранат\S*|рубин\S*|марсал\S*|син\S*|голуб\S*|бирюз\S*|зелен\S*|изумруд\S*|фиолет\S*|черн\S*|розов\S*|терракот\S*|\b(red|bordo|burgundy|wine|maroon|marsela|blue|navy|green|purple|black|terra)\b/i.test(q);
  // Never substitute a specific saturated shade (e.g. wine/burgundy/red) with generic warmPalette!
  const warmPalette = !hasExplicitSaturatedColor && /(?:тепл\S*\s+(?:благородн\S*\s+)?оттен|благородн\S*\s+оттен|тепл\S*\s+тон|тепл\S*\s+цвет|уютн\S*\s+тепл|кремов|бежев\S*\s+или\s+песоч)/i.test(q);
  return { avoidColors: [...avoidColors], doubtColors: [...doubtColors], avoidMaterials: [...avoidMaterials], avoidSolid, warmPalette };
}

// Extract specific aesthetic preferences (shades, medallion, ornament type, saturation, size/shape flexibility, delegated choice)
function extractAestheticPrefs(text, avoidColors = []) {
  const raw = String(text || '');
  const q = raw.toLowerCase().replace(/ё/g, 'е');
  const avSet = new Set((avoidColors || []).map(x => String(x).toLowerCase()));
  const specificShades = [];
  for (const sh of SHADE_SPECS) {
    if (avSet.has(sh.category.toLowerCase())) continue;
    if (sh.ruRe.test(q) || sh.enRe.test(raw)) {
      if (!specificShades.includes(sh.id)) specificShades.push(sh.id);
    }
  }
  const wantMedallion = /медальон|центральн\S*\s+(?:узор|орнамент|рисун|композиц)/i.test(q);
  const ornamentType = wantMedallion || /классик|классич|восточн|персидск|орнамент|вензел|арабеск/i.test(q)
    ? 'classic'
    : /однотон|без\s+рисунк|без\s+узор|гладк\S*\s+однотон/i.test(q) && !/не\s+однотон|без\s+однотон/.test(q)
      ? 'solid'
      : /современ|модерн|абстрак|геометр|минимал|лофт|скандинав/i.test(q)
        ? 'modern'
        : '';
  const wantSaturation = /насыщенн\S*|глубок\S*\s+(?:оттен|цвет|тон|винн|бордо|красн|син|зелен)|ярк\S*|выразительн\S*|винн\S*|бордо\S*|гранат\S*|рубин\S*|марсал\S*|красн\S*|изумруд\S*|темно[-\s]*син/i.test(q)
    ? 'rich'
    : /спокойн\S*|нейтральн\S*|пастельн\S*|приглушен\S*|светл\S*\s+(?:оттен|тон|цвет|гамм)/i.test(q)
      ? 'neutral'
      : '';
  const allowSizeFlex = /(?:размер\S*\s+(?:можно|готов[аы]?)\s+(?:измен|помен|друг|сдвин|увелич|уменьш|подкоррект|рассмотр)|можно\s+(?:и\s+)?друг\S*\s+размер|размер\s+(?:не\s+принципиал|не\s+важен|неважен|любой|можно\s+менять|не\s+критич)|готов[аы]?\s+(?:менять|изменить|рассмотреть\s+другой)\s+размер|по\s+размеру\s+(?:можно|готов|не\s+принципиал|гибк)|рассмотрю\s+(?:и\s+)?другие\s+размеры)/i.test(q);
  const allowShapeFlex = /(?:форм\S*\s+(?:можно|не\s+принципиал|не\s+важн|любая|не\s+критич)|можно\s+(?:и\s+)?(?:овальн|кругл|прямоуг)|готов[аы]?\s+(?:на\s+)?овальн)/i.test(q);
  const delegatedChoice = /(?:любой[,\s]+(?:максимально\s+|наиболее\s+)?близк|максимально\s+близк\S*\s+к\s+моим|на\s+ваш\s+вкус|выберите\s+сами|подберите\s+(?:сами|любой|наиболее\s+близк|самый\s+близк|максимально\s+близк)|бери(?:те)?\s+ближайш|покажите\s+(?:самые\s+)?ближайш)/i.test(q);
  return { specificShades, wantMedallion, ornamentType, wantSaturation, allowSizeFlex, allowShapeFlex, delegatedChoice };
}

// Semantic session-boundary classifier: distinguishes new purchase, continuation, and ambiguous re-entry
function classifySessionIntent(q, { state = {}, chat = {}, pqNow = {}, sig = () => false, now = Date.now() } = {}) {
  const s = String(q || '').toLowerCase().replace(/ё/g, 'е').trim();
  const hasGreeting = /(?:^|\s)(?:здравствуйте|привет|добрый\s+(?:день|вечер|утро)|доброго\s+времени|салам|ассалям)/i.test(s);
  const explicitReturning = /(?:уже\s+(?:вам\s+)?писал|ранее|продолжим|продолжить|предыдущ\S*|прошл\S*\s+(?:подбор|раз|вариант|покупк)|вернул[а-я]*|снова|в\s+прошлый\s+раз|пару\s+дней\s+назад|тот\s+(?:ковер|вариант)|остановились)/i.test(s);
  const isCheckoutMsg = /(?:оформ(?:ить|ите|ляем)\s+заказ|(?:^|\s)(?:беру|возьму|заказываю)(?:\s|$)|готов[аы]?\s+(?:заказ|оформ))/i.test(s);
  const hasContinuationCue = explicitReturning || isCheckoutMsg || sig('more') || sig('detail') || sig('media') ||
    /(?:^|\s)(?:а\s+)?(?:подешевле|дешевле|поменьше|побольше|посветлее|потемнее|первый|второй|третий|четвертый|последний|№\s*\d|вариант\s*\d)/i.test(s);

  // Semantic new-purchase intent: NOT restricted to single-word gaps in regex!
  const isParamOnlyUncertainty = /(?:не\s+знаю|не\s+определил\S*|затрудняюсь)[^.!?]{0,25}(?:размер|цвет|материал|бюджет|форм|стил)/i.test(s);
  const hasBuyOrHelpVerb = /(?:^|\s)(?:хочу|хотел[аи]?|нуж(?:ен|на|но|ны)|ищу|ищем|присматриваю|выбираю|планирую|помогите|поможете|подскажите|посоветуйте|подберите)/i.test(s);
  const hasCarpetOrChoiceNoun = /(?:ковер|ковры|ковра|коврик|выбор\S*|покупк\S*|интерьер\S*)/i.test(s);
  const hasUncertainStart = !isParamOnlyUncertainty && /(?:не\s+представляю|не\s+знаю[\s,]+какой|не\s+разбираюсь|не\s+(?:могу\s+)?определи\S*|никак\s+не\s+(?:могу\s+)?определи\S*|не\s+решил\S*|затрудняюсь|с\s+чего\s+начать|растерял\S*)/i.test(s);
  const newPurchaseIntent = (hasBuyOrHelpVerb && hasCarpetOrChoiceNoun) || hasUncertainStart;

  const history = Array.isArray(chat.history) ? chat.history : [];
  const lastHistTs = [...history].reverse().map(h => Date.parse(h && h.at)).find(ts => Number.isFinite(ts)) || 0;
  const stateTs = state.at ? Date.parse(state.at) : 0;
  const lastInteractionTs = Math.max(lastHistTs, Number.isFinite(stateTs) ? stateTs : 0);
  const idleMs = lastInteractionTs > 0 ? Math.max(0, now - lastInteractionTs) : 0;
  const longPause = idleMs > 30 * 60000;

  const hasSavedPrefs = Boolean(state.prefs && Object.keys(state.prefs).some(k => {
    const v = state.prefs[k];
    return Array.isArray(v) ? v.length > 0 : Boolean(v);
  }));
  const hasSelectionOrFocus = Boolean((state.batch && state.batch.length) || state.focus || state.likedId || (state.stage && state.stage !== 'start' && state.stage !== 'needs'));
  const hasPriorSession = Boolean(hasSelectionOrFocus || hasSavedPrefs);
  const hasConcreteParams = Boolean(pqNow.sz || pqNow.budget || (pqNow.words && pqNow.words.length) || (pqNow.colors && pqNow.colors.length) || pqNow.design || pqNow.country || pqNow.shape);

  if (hasContinuationCue) {
    return { kind: 'continue', returning: explicitReturning, newPurchaseIntent, hasPriorSession, longPause, idleMs };
  }
  // Clear new purchase start: opening greeting or long pause or prior completed/selection session + general buying/uncertainty intent without continuation cues
  if (!hasConcreteParams && newPurchaseIntent && (hasGreeting || longPause || hasSelectionOrFocus)) {
    return { kind: 'new', returning: false, newPurchaseIntent: true, hasPriorSession, longPause, idleMs };
  }
  // Ambiguous re-entry after a pause with prior session: e.g. "Здравствуйте, поможете?" without explicit new vs continue
  if (hasPriorSession && hasGreeting && longPause && !hasConcreteParams && !newPurchaseIntent) {
    return { kind: 'ambiguous', returning: false, newPurchaseIntent: false, hasPriorSession, longPause, idleMs };
  }
  return { kind: 'continue', returning: false, newPurchaseIntent, hasPriorSession, longPause, idleMs };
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
  if (!batchLen) return []; // nothing shown yet: digits in «2 на 3» are a size, not option numbers
  // A spelled size («2 на 3», «2x3») is never an option reference — strip it before matching ordinals.
  const clean = String(text || '').replace(/\d+(?:[.,]\d+)?\s*(?:на|×|x|х|\*)\s*\d+(?:[.,]\d+)?/gi, ' ');
  const refs = [];
  for (const [idx, re] of ORD_RE) {
    if (re.test(clean)) refs.push(idx);
  }
  if (/(?:^|[\s,(])последн(?:ий|его|ему|ем|яя|юю|ее)(?=[\s.,!?)]|$)/i.test(clean)) {
    refs.push(batchLen);
  }
  return [...new Set(refs)].filter(n => n <= batchLen);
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
          const en = EN_COLOR_RE[cname];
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
// Synchronized with ALL 13 storefront color categories in assets/pricing.js!
const EN_COLOR_RE = {
  'Бежевый': /\b(beige|bej|begie|beig|cream|krem|ivory|sand|v[iİ]zon|ecru|latte|camel|taupe|natural|bone)\b/i,
  'Серый': /\b(grey|gray|gr[iİ]|silver|anth?ra[cs]i?te?|antracit|antrasit|smoky?|smoke|ash|pigeon|coal)\b/i,
  'Белый': /\b(white|beyaz|snow)\b/i,
  'Синий': /\b(blue|navy|mavi|turquoise|turq|indigo|denim|cobalt|sky|azure)\b/i,
  'Зелёный': /\b(green|emerald|olive|sage|mint|khaki)\b/i,
  'Коричневый': /\b(brown|choco|coffee|kahve|nescafee?|mocha|walnut|bronze|tutun)\b/i,
  'Терракотовый': /\b(terra|rust|orange|tarcin)\b/i,
  'Золотой': /\b(gold|golden|yellow)\b/i,
  'Красный': /\b(red|bordo|burgundy|wine|ruby|claret|maroon|marsela)\b/i,
  'Розовый': /\b(pink|rose|pudra)\b/i,
  'Фиолетовый': /\b(lilac|purple|mor)\b/i,
  'Чёрный': /\b(black|onyx)\b/i,
  'Разноцветный': /\b(multi)\b/i
};
const WARM_RE = /беж|крем|молоч|песоч|коричн|шоколад|терракот|золот|кофе|орех|beige|cream|ivory|sand|vizon|gold|coffee|brown|camel|taupe|latte|terra/i;
const RICH_COLOR_CATS = new Set(['Красный', 'Синий', 'Зелёный', 'Терракотовый', 'Фиолетовый', 'Чёрный', 'Разноцветный']);
const NEUTRAL_COLOR_CATS = new Set(['Бежевый', 'Белый', 'Серый']);

// Parse real color/shade metadata from p.colors and ordered English/Turkish tokens in p.name (never invents missing attributes!)
function parseProductColors(p) {
  const nameUpper = String(p.name || '').toUpperCase().replace(/[^A-ZİÇŞĞÖÜ0-9]+/g, ' ');
  const tokens = nameUpper.split(/\s+/).filter(Boolean);
  const orderedCats = [];
  const shades = [];
  for (const tok of tokens) {
    for (const [cat, re] of Object.entries(EN_COLOR_RE)) {
      if (re.test(tok)) {
        orderedCats.push(cat);
        break;
      }
    }
    for (const sh of SHADE_SPECS) {
      if (sh.enRe.test(tok) && !shades.includes(sh.id)) shades.push(sh.id);
    }
  }
  const categories = [...new Set([...orderedCats, ...(p.colors || [])])];
  const dominantCategory = orderedCats[0] || (p.colors || [])[0] || '';
  const isPureDominant = orderedCats.length > 0 && orderedCats.every(c => c === dominantCategory);
  const secondaryCategories = categories.filter(c => c !== dominantCategory);
  let saturation = 'medium';
  if (RICH_COLOR_CATS.has(dominantCategory)) saturation = 'rich';
  else if (orderedCats.some(c => RICH_COLOR_CATS.has(c))) saturation = 'medium';
  else if (categories.length && categories.every(c => NEUTRAL_COLOR_CATS.has(c))) saturation = 'neutral';
  return { categories, dominantCategory, secondaryCategories, shades, saturation, isPureDominant };
}

function rankCandidates(fullCatalog, profile = {}) {
  const {
    budget = null,
    size = null, // [w, l]
    shape = '',
    wantColors = [],
    wantShades = [],
    avoidColors = [],
    doubtColors = [],
    avoidMaterials = [],
    warmPalette = false,
    wantMedallion = false,
    ornamentType = '',
    wantSaturation = '',
    allowSizeFlex = false,
    relaxSize = false,
    allowShapeFlex = false,
    strictColorFilter = true,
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
  const wantSh = new Set((wantShades || []).map(x => String(x).toLowerCase()));
  const rejectedCols = new Set();
  for (const p of fullCatalog) {
    if (rejSet.has(p.id) || (p.baseId && rejSet.has(p.baseId))) {
      if (p.collection) rejectedCols.add(String(p.collection).toLowerCase());
    }
  }

  const hasColor = (p, cname) => {
    const hay = `${(p.colors || []).join(' ')} ${p.name || ''}`.toLowerCase();
    const row = COLOR_MAP.find(([n]) => n.toLowerCase() === cname.toLowerCase());
    const en = EN_COLOR_RE[row ? row[0] : cname];
    return Boolean((row && row[1].test(hay)) || (en && en.test(hay)));
  };

  const dimsOf = s => {
    const m = String(s.label || '').replace(/,/g, '.').match(/^(\d+(?:\.\d+)?)\s*[xх×]\s*(\d+(?:\.\d+)?)/i);
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  const matchSize = (s, tol = 0.12) => {
    if (!size) return true;
    if (sizeHitFn) return sizeHitFn(s, size, tol);
    const d = dimsOf(s);
    if (!d) return false;
    return (Math.abs(d[0] - size[0]) <= tol && Math.abs(d[1] - size[1]) <= tol) || (Math.abs(d[0] - size[1]) <= tol && Math.abs(d[1] - size[0]) <= tol);
  };
  const sizeGap = s => {
    if (!size) return 0;
    const d = dimsOf(s);
    if (!d) return 99;
    return Math.min(Math.abs(d[0] - size[0]) + Math.abs(d[1] - size[1]), Math.abs(d[0] - size[1]) + Math.abs(d[1] - size[0]));
  };

  const diagnostics = {
    totalCatalog: fullCatalog.length,
    afterRejectedAndShown: 0,
    afterStockAndPhoto: 0,
    afterCountry: 0,
    afterAvoidFilters: 0,
    afterColorFilter: 0,
    afterBudgetAndShape: 0,
    afterSizeFilter: 0,
    excludedSamples: []
  };
  const recordExclusion = (p, reason) => {
    // Track exclusions of color-matching SKUs (or top SKUs when no color filter) for full search auditability
    if (diagnostics.excludedSamples.length >= 40) return;
    if (!wantC.size || [...wantC].some(c => hasColor(p, c))) {
      diagnostics.excludedSamples.push({
        id: p.id,
        name: p.name,
        reason,
        availableSizes: (p.sizes || []).slice(0, 6).map(s => `${String(s.label).split(' · ')[0]}=${s.retailPrice || '?'}`)
      });
    }
  };

  const flexSize = Boolean(allowSizeFlex || relaxSize);
  const scored = [];
  for (const p of fullCatalog) {
    if (rejSet.has(p.id) || (p.baseId && rejSet.has(p.baseId))) { recordExclusion(p, 'rejected'); continue; }
    if (excludeShown && (shownSet.has(p.id) || (p.baseId && shownSet.has(p.baseId)))) { recordExclusion(p, 'already_shown'); continue; }
    diagnostics.afterRejectedAndShown++;

    const st = stock[p.id] || stock[p.baseId];
    if (st && (st.status === 'hidden' || st.status === 'out')) { recordExclusion(p, 'stock_hidden_or_out'); continue; }
    const hasPhoto = (p.photos || []).some(ph => ph && ph.src && !ph.src.includes('photo-unavailable'));
    if (!hasPhoto) { recordExclusion(p, 'no_photo'); continue; }
    diagnostics.afterStockAndPhoto++;

    if (country && p.country !== country) { recordExclusion(p, `country_mismatch:${p.country}`); continue; }
    diagnostics.afterCountry++;

    // Strict forbidden colors (checks both RU colors and EN SKU name across all 13 categories!)
    let badColor = false;
    for (const c of avC) if (hasColor(p, c)) { badColor = true; break; }
    if (badColor) { recordExclusion(p, 'avoid_color'); continue; }
    const mat = String((p.specs && p.specs.material) || p.material || '').toLowerCase();
    if (avM.some(re => re.test(mat))) { recordExclusion(p, 'avoid_material'); continue; }
    diagnostics.afterAvoidFilters++;

    // Strict color category discipline: NEVER substitute cream/beige for explicitly requested red/wine/blue/green!
    const cp = parseProductColors(p);
    let colorHit = !wantC.size;
    if (wantC.size) {
      for (const c of wantC) if (hasColor(p, c)) { colorHit = true; break; }
      if (strictColorFilter && !colorHit) continue;
    }
    diagnostics.afterColorFilter++;

    // Stage B: Variant-level filtering (available + budget + shape + size)
    const availSizes = (p.sizes || []).filter(s => {
      if (!s || !s.retailPrice) return false;
      if (shape !== 'дорожка' && s.perMeter) return false;
      const sSt = (st && st.sizes && st.sizes[s.label]) || s.stockStatus || 'В наличии';
      if (/нет в наличии|out/i.test(String(sSt))) return false;
      if (budget && s.retailPrice > budget) return false;
      if (shape && !allowShapeFlex && !new RegExp(shape, 'i').test(String(s.label))) return false;
      return true;
    });
    if (!availSizes.length) {
      const hasAnyWithinShape = (p.sizes || []).some(s => s && s.retailPrice && (shape === 'дорожка' || !s.perMeter) && (!shape || new RegExp(shape, 'i').test(String(s.label))));
      recordExclusion(p, budget && hasAnyWithinShape ? `over_budget:min=${p.minPrice}` : (shape ? `shape_mismatch:${p.shape}` : 'no_available_sizes'));
      continue;
    }
    diagnostics.afterBudgetAndShape++;

    let bestSize = null;
    let exactSize = false;
    let sizeCompromise = false;
    let shapeCompromise = false;
    const isNonRect = s => /кругл|овальн|дорожк|-oval$|-round$/i.test(`${p.id} ${p.name} ${p.shape || ''} ${s.label}`);
    if (size) {
      const exacts = availSizes.filter(s => matchSize(s, 0.12) && (shape || !isNonRect(s)));
      if (exacts.length) {
        bestSize = exacts.sort((a, b) => b.retailPrice - a.retailPrice)[0];
        exactSize = true;
      } else {
        const reqArea = size[0] * size[1];
        const near = availSizes.filter(s => {
          if (!matchSize(s, 0.45) || (!shape && !allowShapeFlex && isNonRect(s))) return false;
          const dm = dimsOf(s);
          if (!dm) return false;
          const ratio = (dm[0] * dm[1]) / reqArea;
          return ratio >= 0.65 && ratio <= 1.55;
        });
        if (near.length) {
          bestSize = near.sort((a, b) => sizeGap(a) - sizeGap(b) || b.retailPrice - a.retailPrice)[0];
          sizeCompromise = true;
          if (!shape && isNonRect(bestSize)) shapeCompromise = true;
        } else if (flexSize) {
          // Buyer explicitly allowed changing size — really relax the size filter!
          const rectPool = shape ? availSizes : availSizes.filter(s => !isNonRect(s));
          const candidateSizes = rectPool.length ? rectPool : (allowShapeFlex ? availSizes : []);
          if (!candidateSizes.length) { recordExclusion(p, `shape_only_nonrect:${p.shape}`); continue; }
          bestSize = candidateSizes.sort((a, b) => sizeGap(a) - sizeGap(b) || a.retailPrice - b.retailPrice)[0];
          sizeCompromise = true;
          if (!shape && isNonRect(bestSize)) shapeCompromise = true;
        } else {
          recordExclusion(p, `size_mismatch:req=${size.join('x')}`);
          continue;
        }
      }
    } else {
      const poolSizes = shape || allowShapeFlex ? availSizes : availSizes.filter(s => !isNonRect(s));
      const useSizes = poolSizes.length ? poolSizes : availSizes;
      bestSize = useSizes.sort((a, b) => a.retailPrice - b.retailPrice)[0];
      if (!shape && isNonRect(bestSize)) shapeCompromise = true;
    }
    diagnostics.afterSizeFilter++;

    // Stage C & D: Adaptive aesthetic-first scoring (specific shade > dominant color > ornament > saturation > quality/value)
    const hasSpecificAesthetic = Boolean(wantC.size || wantSh.size || design || ornamentType || wantMedallion || wantSaturation);
    const wInterior = hasSpecificAesthetic ? 0.42 : (warmPalette ? 0.35 : 0.30);
    const wAesthetic = hasSpecificAesthetic ? 0.28 : 0.20;
    const wPractice = petsOrKids ? 0.20 : 0.15;
    const wQuality = 0.08;
    const wValue = 0.07;

    const hay = `${p.name || ''} ${(p.colors || []).join(' ')} ${(p.designs || []).join(' ')} ${(p.specs && p.specs.design) || ''} ${p.collection || ''}`.toLowerCase();
    const sp = p.specs || {};
    const pileMm = parseFloat(String(sp.pile || p.pileHeight || '').replace(',', '.')) || null;
    const densityNum = parseInt(String(sp.density || '').replace(/\s+/g, ''), 10) || 0;

    // 1. Specific shade & dominant color scoring (never substitute specific shade with warmPalette!)
    let sInterior = 0.45;
    let shadeMatched = false;
    let shadeCompromise = false;
    const compromises = [];

    if (wantC.size || wantSh.size) {
      const domHit = cp.dominantCategory && wantC.has(cp.dominantCategory.toLowerCase());
      if (domHit) sInterior += cp.isPureDominant ? 0.35 : 0.25;
      else if (colorHit) sInterior += 0.12;
      else sInterior = 0.05;

      if (wantSh.size) {
        const hitSpecific = [...wantSh].some(sh => cp.shades.includes(sh));
        if (hitSpecific) {
          shadeMatched = true;
          sInterior += 0.25;
        } else if (wantSh.has('wine_bordo') && cp.shades.includes('red')) {
          // RED is in the same color family as wine/burgundy, NOT identical to wine/burgundy!
          shadeCompromise = true;
          compromises.push('оттенок классический красный (не глубокий винный/бордовый)');
        }
      }
    } else if (warmPalette) {
      sInterior = WARM_RE.test(hay) ? 0.95 : 0.15;
    }

    // Visual saturation alignment (from real color tokens only)
    if (wantSaturation === 'rich') {
      if (cp.saturation === 'rich') sInterior += 0.12;
      else if (cp.saturation === 'neutral') sInterior -= 0.30;
    } else if (wantSaturation === 'neutral') {
      if (cp.saturation === 'neutral') sInterior += 0.12;
      else if (cp.saturation === 'rich') sInterior -= 0.20;
    }

    // Deprioritize doubted colors ("боюсь, что синий будет слишком выделяться")
    for (const c of dbC) if (hasColor(p, c)) sInterior = Math.max(0.05, sInterior - 0.55);
    sInterior = Math.max(0.02, Math.min(1.0, sInterior));

    // 2. Ornament type & central medallion (strictly grounded in real catalog metadata — never invented!)
    let sAesthetic = 0.5;
    const isClassicMeta = /классич|восточн|неоклассик/i.test(hay);
    const isModernMeta = /современ|модерн|абстрак|пушист/i.test(hay) && !isClassicMeta;
    const effOrnament = ornamentType || (design === 'Классический' ? 'classic' : design === 'Современный' ? 'modern' : '');
    if (effOrnament === 'classic') {
      if (isClassicMeta) sAesthetic += 0.35;
      else if (isModernMeta) sAesthetic -= 0.25;
    } else if (effOrnament === 'modern') {
      if (isModernMeta) sAesthetic += 0.35;
      else if (isClassicMeta) sAesthetic -= 0.20;
    } else if (design && new RegExp(design, 'i').test(hay)) {
      sAesthetic += 0.35;
    }
    let medallionUnverified = false;
    if (wantMedallion) {
      // Catalog has no explicit medallion tag — boost classical/oriental collections, penalize modern, and mark unverified!
      medallionUnverified = true;
      if (isClassicMeta) sAesthetic += 0.15;
      else if (isModernMeta) sAesthetic -= 0.20;
      compromises.push('наличие центрального медальона не указано в карточке (проверить по фото)');
    }
    if (room && /гостин|спальн/i.test(room) && /современ|классич|абстракт|рельеф/i.test(hay)) sAesthetic += 0.1;
    sAesthetic = Math.max(0.05, Math.min(1.0, sAesthetic));

    let sPractice = 0.5;
    if (/полиэст|полипроп|хит-?сет|акрил/i.test(mat)) sPractice += 0.3;
    if (/вискоз/i.test(mat) && petsOrKids) sPractice -= 0.45;
    if (pileMm !== null) {
      if (pileMm <= 10) sPractice += 0.25;
      else if (pileMm > 15 && petsOrKids) sPractice -= 0.3;
    }
    sPractice = Math.max(0, Math.min(1, sPractice));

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
    if (exactSize) total += 0.20;
    else if (sizeCompromise) {
      total -= Math.min(0.15, sizeGap(bestSize) * 0.04);
      compromises.push(`размер ${String(bestSize.label).split(' · ')[0]} вместо ${size.join('×')} м`);
    }
    if (shapeCompromise) {
      total -= 0.08;
      compromises.push(`форма: ${p.shape || 'нестандартная'}`);
    }
    if (shownSet.has(p.id)) total -= 0.35; // diversity-aware penalty for previously shown models
    if (p.collection && rejectedCols.has(String(p.collection).toLowerCase())) total -= 0.12; // rejection history penalty

    // Concise unique 2–5 word benefits (grounded strictly in real catalog attributes)
    const reasons = [];
    if (shadeMatched && wantSh.has('wine_bordo')) reasons.push('бордово-винный оттенок');
    else if (wantC.size && cp.dominantCategory && wantC.has(cp.dominantCategory.toLowerCase())) reasons.push(`основной цвет — ${cp.dominantCategory.toLowerCase()}`);
    else if (warmPalette && !wantC.size && WARM_RE.test(hay)) reasons.push('тёплая благородная палитра');
    if (petsOrKids && pileMm && pileMm <= 10) reasons.push('проще чистить от шерсти');
    if (densityNum >= 1000000) reasons.push('высокая плотность узора');
    if (sp.pileType && /рельеф/i.test(sp.pileType)) reasons.push('выразительный рельефный узор');
    if (sp.base && /хлоп/i.test(sp.base)) reasons.push('натуральная хлопковая основа');
    if (isClassicMeta) reasons.push('классический орнамент');
    else if (isModernMeta) reasons.push('современный спокойный рисунок');
    if (!reasons.length) reasons.push('подходит по ключевым параметрам');

    scored.push({
      product: { ...p, sizes: [bestSize, ...availSizes.filter(s => s !== bestSize)] },
      bestSize,
      exactSize,
      sizeCompromise,
      shapeCompromise,
      shadeCompromise,
      medallionUnverified,
      compromises,
      colorProfile: cp,
      score: +total.toFixed(4),
      reasons
    });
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
  picked.diagnostics = diagnostics;
  return picked;
}

function rankCandidatesWithDiagnostics(fullCatalog, profile = {}) {
  const results = rankCandidates(fullCatalog, profile);
  return { results, diagnostics: results.diagnostics };
}

module.exports = {
  COLOR_MAP,
  EN_COLOR_RE,
  SHADE_SPECS,
  extractNegations,
  extractAestheticPrefs,
  classifySessionIntent,
  parseProductColors,
  extractFurniture,
  extractRequestedCount,
  extractReferences,
  stripFurnitureAndNegations,
  syncRoomContext,
  validateCandidates,
  rankCandidates,
  rankCandidatesWithDiagnostics,
  recommendByFurniture,
  compareProductsText,
  prosConsText,
  pricePerM2Text,
  compareMaterialsText,
  PACKAGING_TEXT
};
