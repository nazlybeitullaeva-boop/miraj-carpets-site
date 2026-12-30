'use strict';
// Search engine & AI-search (GEO) pages: live sitemap with images, llms.txt, and commercial landing pages.
// Every page is built from real catalog data (carpets, specs, prices, links), without keyword stuffing or fake claims.
const P = require('../assets/pricing.js');
const { current } = require('./current-catalog.cjs');
const specs = require('../data/collections.json');
const SITE = (process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
const shapeOf = p => (p.sizes[0]?.label.split(' · ')[1] || '');
const matOf = p => String(p.specs?.material || p.material || '').toLowerCase();
const designOf = p => String(p.specs?.design || '').toLowerCase();
const purposeOf = p => String(p.specs?.purpose || '').toLowerCase();
const pileMm = x => { const m = String(x || '').match(/(\d+(?:[.,]\d+)?)/); return m ? Number(m[1].replace(',', '.')) : null; };
const hasSize = (p, re) => (p.sizes || []).some(s => re.test(String(s.label).replace(/,/g, '.')));
const areaOfSize = s => {
  const m = String(s.label || '').replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*[xх×]\s*(\d+(?:\.\d+)?)/i);
  return m ? Number(m[1]) * Number(m[2]) : 0;
};

const regional = (cityNom, cityPrep, days, slug) => ({
  group: 'region',
  h1: `Ковры в ${cityPrep} с доставкой`,
  title: `Купить ковёр в ${cityPrep} — иранские, турецкие и китайские ковры с доставкой | Kilim`,
  lead: `Доставляем ковры из Ирана, Турции и Китая в ${cityNom} транспортными компаниями (СДЭК, ПЭК, Деловые Линии) и Почтой России за ${days}. Более 1500 моделей и размеров, прозрачная цена по площади ковра и виртуальная примерка в вашей комнате по фото прямо на сайте.`,
  filterUrl: '/#catalog',
  faq: [
    [`Сколько идёт доставка ковра в ${cityNom}?`, `Отправляем со склада после подтверждения наличия, средний срок доставки в ${cityNom} — ${days}. Точную стоимость и способ доставки владелец магазина согласует до подтверждения заказа.`],
    ['Как выбрать ковёр онлайн без примерки на дому?', 'В карточке каждого ковра есть бесплатная виртуальная примерка: загрузите фото вашей комнаты, чтобы увидеть реальный масштаб и цвет на полу.'],
    ['Как рассчитывается цена ковра?', 'Цена каждого размера считается прозрачно: площадь ковра (м²) × цена за м² коллекции. Итоговая стоимость видна сразу в карточке.']
  ],
  pick: () => true,
  _slug: slug
});

const LANDINGS = {
  // Countries & Deals
  'iranskie-kovry': {
    group: 'country', h1: 'Иранские ковры', title: 'Иранские ковры — купить в Москве и с доставкой по России, цены за м² | Kilim',
    lead: 'Иранские (персидские) ковры из акрила, вискозы, полиэстера и бамбукового шёлка: классические медальоны и современные узоры. Цена = площадь × цена за м² коллекции.',
    filterUrl: '/?country=%D0%98%D1%80%D0%B0%D0%BD#catalog',
    faq: [
      ['Чем отличаются иранские ковры?', 'Иранские ковры ценятся за высокую плотность плетения, детальную проработку орнамента и износостойкость. В каталоге Kilim представлены как традиционные персидские узоры, так и современная неоклассика.'],
      ['Сколько стоит иранский ковёр?', 'Цена зависит от коллекции и площади: точная стоимость каждого размера указана в карточке товара.']
    ],
    pick: p => p.country === 'Иран'
  },
  'tureckie-kovry': {
    group: 'country', h1: 'Турецкие ковры', title: 'Турецкие ковры — купить в интернет-магазине с доставкой по России | Kilim',
    lead: 'Турецкие ковры премиального фабричного плетения: современные, классические, рельефные, мягкие и безворсовые. Прямоугольные, овальные, круглые и ковровые дорожки.',
    filterUrl: '/?country=%D0%A2%D1%83%D1%80%D1%86%D0%B8%D1%8F#catalog',
    faq: [
      ['Из каких материалов делают турецкие ковры в Kilim?', 'В каталоге представлены турецкие ковры из полиэстера, бамбукового и эвкалиптового шёлка, акрила, хлопка и хит-сета с разной высотой ворса.'],
      ['Есть ли доставка турецких ковров по России?', 'Да, по Москве доставляем курьером, по регионам России отправляем СДЭК, Почтой России и транспортными компаниями.']
    ],
    pick: p => p.country === 'Турция'
  },
  'kitajskie-kovry': {
    group: 'country', h1: 'Китайские ковры', title: 'Китайские ковры — купить мягкие и дизайнерские ковры, цены | Kilim',
    lead: 'Китайские ковры из мягких современных волокон и арт-шёлка: комфортные модели для спальни, гостиной и детской комнаты.',
    filterUrl: '/?country=%D0%9A%D0%B8%D1%82%D0%B0%D0%B9#catalog',
    pick: p => p.country === 'Китай'
  },
  'rasprodazha-kovrov': {
    group: 'country', h1: 'Распродажа ковров', title: 'Распродажа ковров — скидки на иранские и турецкие ковры | Kilim',
    lead: 'Ковры со сниженной ценой за м²: актуальные модели из Турции, Ирана и Китая. Количество размеров по акционной цене ограничено.',
    filterUrl: '/#catalog',
    pick: p => p.sale
  },

  // Shapes
  'kovrovye-dorozhki': {
    group: 'shape', h1: 'Ковровые дорожки', title: 'Ковровые дорожки — купить на отрез, цена за погонный метр | Kilim',
    lead: 'Ковровые дорожки для прихожей, коридора и лестницы. Отрезаем на нужную длину, прозрачный расчёт цены за погонный метр.',
    filterUrl: '/#catalog',
    faq: [
      ['Как считается цена ковровой дорожки?', 'Стоимость дорожки рассчитывается за погонный метр в зависимости от выбранной ширины и коллекции.'],
      ['Можно ли заказать нестандартную длину?', 'Да, укажите нужную длину в комментарии к заказу или напишите консультанту в Telegram — подтвердим наличие и подготовим отрез.']
    ],
    pick: p => /дорожка/.test(shapeOf(p))
  },
  'kruglye-kovry': {
    group: 'shape', h1: 'Круглые ковры', title: 'Круглые ковры — купить в гостиную, спальню и детскую, цены | Kilim',
    lead: 'Круглые ковры для зонирования гостиной, спальни, столовой и детской. Иранские и турецкие коллекции разных диаметров.',
    filterUrl: '/#catalog',
    pick: p => (p.sizes || []).some(s => /круглый/i.test(s.label))
  },
  'ovalnye-kovry': {
    group: 'shape', h1: 'Овальные ковры', title: 'Овальные ковры — купить классические и современные модели, цены | Kilim',
    lead: 'Овальные ковры: классические медальоны и современные плавные рисунки. Гармонично смотрятся в гостиной и столовой.',
    filterUrl: '/#catalog',
    pick: p => (p.sizes || []).some(s => /овальный/i.test(s.label))
  },
  'pryamougolnye-kovry': {
    group: 'shape', h1: 'Прямоугольные ковры', title: 'Прямоугольные ковры — каталог всех размеров с ценами | Kilim',
    lead: 'Прямоугольные ковры всех популярных форматов: от компактных 0,8×1,5 м до просторных 3×5 м для больших залов.',
    filterUrl: '/#catalog',
    pick: p => (p.sizes || []).some(s => /прямоугольный/i.test(s.label))
  },

  // Rooms
  'kovry-v-gostinuyu': {
    group: 'room', h1: 'Ковры в гостиную', title: 'Ковры в гостиную — купить большой и современный ковёр в зал | Kilim',
    lead: 'Подборка ковров в гостиную и зал: популярные размеры 2×3, 2,4×3,4, 3×4 и 3×5 м. Классика, неоклассика, абстракция и восточные узоры с виртуальной примеркой по фото вашей комнаты.',
    filterUrl: '/#catalog',
    faq: [
      ['Какой размер ковра выбрать в гостиную?', 'Для стандартной диванной зоны чаще всего выбирают 2×3 м или 2,4×3,4 м, для просторных залов — 3×4 м и 3×5 м, чтобы передние ножки дивана стояли на ковре.'],
      ['Можно ли примерить ковёр в моей гостиной онлайн?', 'Да, откройте любую карточку и нажмите «Примерить в моей комнате» — ковёр автоматически ляжет на пол вашего фото с учётом перспективы.']
    ],
    pick: p => /гостин|зал/.test(purposeOf(p)) || hasSize(p, /\b(2x3|2\.4x3\.4|2\.5x3\.5|3x4|3x5)\b/i)
  },
  'kovry-v-spalnyu': {
    group: 'room', h1: 'Ковры в спальню', title: 'Ковры в спальню — купить мягкий тёплый ковёр, цены | Kilim',
    lead: 'Мягкие и тактильно приятные ковры в спальню: с комфортным ворсом из микрополиэстера, бамбукового шёлка, акрила и вискозы. Уют под ногами с первого шага.',
    filterUrl: '/#catalog',
    faq: [
      ['Какой ворс лучше для спальни?', 'В спальню оптимально подходят мягкие ковры со средним и высоким ворсом (8–15 мм), а также шелковистые модели из бамбукового или эвкалиптового шёлка.']
    ],
    pick: p => /спальн/.test(purposeOf(p)) || /шёлк|шелк|вискоз|акрил|микро/.test(matOf(p)) || (pileMm(p.specs?.pile) || 0) >= 9
  },
  'kovry-v-detskuyu': {
    group: 'room', h1: 'Ковры в детскую', title: 'Ковры в детскую комнату — мягкие и практичные ковры | Kilim',
    lead: 'Тёплые и простые в уходе ковры для детской комнаты: гипоаллергенные современные волокна, комфортный ворс для игр на полу и лёгкая чистка.',
    filterUrl: '/#catalog',
    pick: p => /детск/.test(purposeOf(p)) || /полипроп|хит-?сет|хлоп|полиэст/i.test(matOf(p))
  },
  'kovry-v-prihozhuyu': {
    group: 'room', h1: 'Ковры в прихожую и коридор', title: 'Ковры в прихожую и коридор — практичные ковры и дорожки | Kilim',
    lead: 'Износостойкие ковры и ковровые дорожки в прихожую и коридор: низкий плотный ворс и безворсовые модели, которые легко пылесосить.',
    filterUrl: '/#catalog',
    pick: p => /дорожка/.test(shapeOf(p)) || /прихож|коридор/.test(purposeOf(p)) || (pileMm(p.specs?.pile) !== null && pileMm(p.specs?.pile) <= 8)
  },
  'kovry-na-kuhnyu': {
    group: 'room', h1: 'Ковры на кухню и в столовую', title: 'Ковры на кухню и в столовую — низкий ворс, лёгкий уход | Kilim',
    lead: 'Практичные ковры с коротким ворсом и безворсовые модели для кухни и столовой зоны: легко чистятся, не задерживают крошки и держат форму под стульями.',
    filterUrl: '/#catalog',
    pick: p => (pileMm(p.specs?.pile) !== null && pileMm(p.specs?.pile) <= 8) || /хлоп|полипроп|безворс/.test(matOf(p))
  },
  'kovry-v-kabinet': {
    group: 'room', h1: 'Ковры в кабинет', title: 'Ковры в кабинет — строгие классические и современные модели | Kilim',
    lead: 'Статусные ковры для рабочего кабинета: плотное плетение, сдержанная палитра, классические персидские орнаменты и современная неоклассика.',
    filterUrl: '/#catalog',
    pick: p => p.country === 'Иран' || /класс|вост/.test(designOf(p))
  },

  // Sizes
  'kovry-150x230': {
    group: 'size', h1: 'Ковры 150×230 (1,5×2,3 м)', title: 'Ковры 150×230 (1,5×2,3 м) — купить с доставкой, цены | Kilim',
    lead: 'Ковры формата 1,5×2,3 м (3,45 м²): универсальный размер для компактной гостиной, спальни или детской.',
    filterUrl: '/#catalog', pick: p => hasSize(p, /\b1\.5\s*x\s*2\.(25|3)\b/i)
  },
  'kovry-160x230': {
    group: 'size', h1: 'Ковры 160×230 (1,6×2,3 м)', title: 'Ковры 160×230 (1,6×2,3 м) — купить в Москве и России, цены | Kilim',
    lead: 'Ковры размера 1,6×2,3 м (3,68 м²) из Турции, Ирана и Китая: один из самых востребованных форматов для спальни и гостиной.',
    filterUrl: '/#catalog', pick: p => hasSize(p, /\b1\.6\s*x\s*2\.3\b/i)
  },
  'kovry-200x300': {
    group: 'size', h1: 'Ковры 200×300 (2×3 м)', title: 'Ковры 200×300 (2×3 м) — купить иранский и турецкий ковёр, цены | Kilim',
    lead: 'Ковры 2×3 м (6 м²) — самый популярный стандарт для гостиной и спальни. Более 500 моделей в каталоге с точным расчётом цены.',
    filterUrl: '/#catalog', pick: p => hasSize(p, /\b2\s*x\s*(2\.9|3)\b/i)
  },
  'kovry-200x400': {
    group: 'size', h1: 'Ковры 200×400 (2×4 м)', title: 'Ковры 200×400 (2×4 м) — купить вытянутый ковёр для зала, цены | Kilim',
    lead: 'Ковры 2×4 м (8 м²) — удлинённый формат для вытянутой гостиной, столовой и просторного холла.',
    filterUrl: '/#catalog', pick: p => hasSize(p, /\b2\s*x\s*4\b/i)
  },
  'kovry-240x340': {
    group: 'size', h1: 'Ковры 240×340 (2,4×3,4 м)', title: 'Ковры 240×340 (2,4×3,4 м) — купить ковёр в гостиную, цены | Kilim',
    lead: 'Ковры 2,4×3,4 м (8,16 м²) для просторной диванной зоны и столовой. Классика, абстракция и восточные коллекции.',
    filterUrl: '/#catalog', pick: p => hasSize(p, /\b2\.4\s*x\s*3\.4\b/i)
  },
  'kovry-250x350': {
    group: 'size', h1: 'Ковры 250×350 (2,5×3,5 м)', title: 'Ковры 250×350 (2,5×3,5 м) — купить большой ковёр, цены | Kilim',
    lead: 'Ковры 2,5×3,5 м (8,75 м²) — комфортный увеличенный формат для гостиной, спальни и зала.',
    filterUrl: '/#catalog', pick: p => hasSize(p, /\b2\.5\s*x\s*3\.5\b/i)
  },
  'kovry-300x400': {
    group: 'size', h1: 'Ковры 300×400 (3×4 м)', title: 'Ковры 300×400 (3×4 м) — купить большой ковёр в зал, цены | Kilim',
    lead: 'Большие ковры 3×4 м (12 м²) для просторных гостиных и залов. Турецкие и иранские коллекции с доставкой по всей России.',
    filterUrl: '/#catalog', pick: p => hasSize(p, /\b3\s*x\s*4\b/i)
  },
  'kovry-300x500': {
    group: 'size', h1: 'Ковры 300×500 (3×5 м)', title: 'Ковры 300×500 (3×5 м) — купить очень большой ковёр, цены | Kilim',
    lead: 'Крупноформатные ковры 3×5 м (15 м²) для больших залов, резиденций и просторных гостиных.',
    filterUrl: '/#catalog', pick: p => hasSize(p, /\b3\s*x\s*5\b/i)
  },
  'bolshie-kovry': {
    group: 'size', h1: 'Большие ковры', title: 'Большие ковры (от 8 м² до 15 м²) — купить в зал и гостиную | Kilim',
    lead: 'Большие ковры площадью от 8 м²: форматы 2,4×3,4, 2,5×3,5, 3×4 и 3×5 м для просторных комнат и загородных домов.',
    filterUrl: '/#catalog', pick: p => (p.sizes || []).some(s => areaOfSize(s) >= 8)
  },
  'malenkie-kovry': {
    group: 'size', h1: 'Маленькие и прикроватные ковры', title: 'Маленькие и прикроватные ковры — купить 0,8×1,5 и 1,2×1,8 м | Kilim',
    lead: 'Компактные и прикроватные ковры (0,8×1,5 м, 1,2×1,8 м) для спальни, балкона, прихожей и акцентных зон.',
    filterUrl: '/#catalog', pick: p => (p.sizes || []).some(s => { const a = areaOfSize(s); return a > 0 && a <= 2.5; })
  },

  // Materials
  'akrilovye-kovry': {
    group: 'material', h1: 'Акриловые ковры', title: 'Акриловые ковры — купить мягкие иранские и турецкие ковры | Kilim',
    lead: 'Акриловые ковры: по мягкости и теплу близки к натуральной шерсти, отлично держат рельеф и цвет, гипоаллергенны и не привлекают моль.',
    filterUrl: '/#catalog', pick: p => /акрил/i.test(matOf(p))
  },
  'kovry-iz-viskozy': {
    group: 'material', h1: 'Ковры из вискозы', title: 'Ковры из вискозы — купить с благородным шелковистым блеском | Kilim',
    lead: 'Ковры из вискозы с деликатным переливом оттенков при разном освещении. Идеальны для спальни и гостиной.',
    filterUrl: '/#catalog', pick: p => /вискоз/i.test(matOf(p))
  },
  'shelkovye-kovry': {
    group: 'material', h1: 'Шёлковые и бамбуковые ковры', title: 'Ковры из бамбукового и эвкалиптового шёлка — купить, цены | Kilim',
    lead: 'Ковры из бамбукового и эвкалиптового шёлка (арт-шёлка): тонкий благородный блеск, шелковистая фактура и выразительная глубина рисунка.',
    filterUrl: '/#catalog', pick: p => /шёлк|шелк|бамбук|эвкалипт/i.test(matOf(p))
  },
  'kovry-iz-poliestera': {
    group: 'material', h1: 'Ковры из полиэстера', title: 'Ковры из полиэстера и микрополиэстера — купить с доставкой | Kilim',
    lead: 'Ковры из полиэстера и микрополиэстера: мягкие, устойчивые к пятнам и выцветанию, простые в ежедневной уборке.',
    filterUrl: '/#catalog', pick: p => /полиэст|полиэстр|polyester/i.test(matOf(p))
  },
  'hlopkovye-kovry': {
    group: 'material', h1: 'Хлопковые ковры', title: 'Хлопковые ковры — натуральные и комбинированные модели, цены | Kilim',
    lead: 'Ковры с натуральным хлопком в составе и основе: дышащие, приятные на ощупь и комфортные для дома.',
    filterUrl: '/#catalog', pick: p => /хлоп/i.test(matOf(p)) || /хлоп/i.test(String(p.specs?.base || '').toLowerCase())
  },
  'polipropilenovye-kovry': {
    group: 'material', h1: 'Полипропиленовые ковры (хит-сет)', title: 'Полипропиленовые ковры (хит-сет) — практичные и износостойкие | Kilim',
    lead: 'Ковры из полипропилена и хит-сета: высокая износостойкость, влагостойкость и доступная цена за м². Отличный вариант для семьи с детьми и питомцами.',
    filterUrl: '/#catalog', pick: p => /полипроп|полироп|хит-?сет|heat/i.test(matOf(p))
  },
  'bezvorsovye-kovry': {
    group: 'material', h1: 'Безворсовые и коротковорсовые ковры', title: 'Безворсовые и ковры с низким ворсом — купить для кухни и гостиной | Kilim',
    lead: 'Ковры без ворса и с низким ворсом до 8 мм: легко убирать роботом-пылесосом, идеально для прихожей, кухни, столовой и современных интерьеров.',
    filterUrl: '/#catalog', pick: p => /безворс/i.test(matOf(p) + ' ' + String(p.specs?.pileType || '') + ' ' + p.name) || (pileMm(p.specs?.pile) !== null && pileMm(p.specs?.pile) <= 8)
  },

  // Styles
  'sovremennye-kovry': {
    group: 'style', h1: 'Современные ковры', title: 'Современные ковры — купить дизайнерские ковры в стиле модерн и минимализм | Kilim',
    lead: 'Современные ковры в спокойной премиальной палитре: абстракция, геометрия, мягкий рельеф и лаконичные фактуры для актуальных интерьеров.',
    filterUrl: '/#catalog', pick: p => /современ|модерн|абстрак/i.test(designOf(p))
  },
  'klassicheskie-kovry': {
    group: 'style', h1: 'Классические ковры', title: 'Классические ковры — купить с традиционным орнаментом и медальонами | Kilim',
    lead: 'Классические ковры с выверенной симметрией, благородными медальонами и богатой каймой. Иранские и турецкие коллекции.',
    filterUrl: '/#catalog', pick: p => /класс/i.test(designOf(p))
  },
  'vostochnye-kovry': {
    group: 'style', h1: 'Восточные и персидские ковры', title: 'Восточные и персидские ковры — купить в интернет-магазине | Kilim',
    lead: 'Восточные и персидские ковры с традиционными орнаментами: выразительный акцент для гостиной, кабинета и столовой.',
    filterUrl: '/#catalog', pick: p => p.country === 'Иран' || /вост|перс/i.test(designOf(p))
  },
  'kovry-neoklassika': {
    group: 'style', h1: 'Ковры в стиле неоклассика', title: 'Ковры неоклассика (современная классика) — купить с доставкой | Kilim',
    lead: 'Ковры в стиле неоклассика: деликатный винтажный эффект, мягкие приглушённые оттенки и утончённый орнамент без визуальной перегрузки.',
    filterUrl: '/#catalog', pick: p => /современная классика|неокласс|винтаж|классический/i.test(designOf(p))
  },
  'abstraktnye-kovry': {
    group: 'style', h1: 'Абстрактные ковры', title: 'Абстрактные ковры — купить современный ковёр с абстракцией | Kilim',
    lead: 'Абстрактные ковры с плавными переходами цвета и рельефной текстурой — идеальны для современных гостиных и спален.',
    filterUrl: '/#catalog', pick: p => /абстрак|модерн/i.test(designOf(p))
  },

  // Regions
  'kovry-moskva': {
    group: 'region', h1: 'Ковры в Москве', title: 'Ковры в Москве — купить иранский и турецкий ковёр с доставкой | Kilim',
    lead: 'Ковры из Ирана, Турции и Китая с курьерской доставкой по Москве и Подмосковью. Более 1500 моделей и размеров, прозрачная цена по площади, виртуальная примерка по фото комнаты. Наличие и доставку подтверждает владелец магазина в день обращения.',
    filterUrl: '/#catalog',
    faq: [
      ['Как быстро доставляется ковёр по Москве и МО?', 'По Москве и Подмосковью доставляем курьером после подтверждения наличия на складе — точный день и окно доставки согласует владелец магазина.'],
      ['Есть ли примерка ковров на дому?', 'Выездной примерки на дому нет, но на сайте доступна бесплатная виртуальная примерка в вашей комнате по фото.']
    ],
    pick: () => true
  },
  'kovry-rossiya': {
    group: 'region', h1: 'Ковры с доставкой по России', title: 'Купить ковёр с доставкой по России — иранские, турецкие, китайские | Kilim',
    lead: 'Отправляем ковры по всей России: СДЭК, ПЭК, Деловые Линии, Почта России, по Москве — курьер. Более 1500 моделей и размеров, цена считается по площади ковра.',
    filterUrl: '/#catalog',
    faq: [
      ['Какими транспортными компаниями отправляете ковры по России?', 'Отправляем СДЭК, ПЭК, Деловыми Линиями и Почтой России в любой город РФ в защитной упаковке.'],
      ['Как проходит оплата заказа?', 'Онлайн-оплаты на сайте нет: сначала владелец магазина подтверждает наличие ковра и стоимость доставки, затем согласуется удобный способ оплаты.']
    ],
    pick: () => true
  },
  'kovry-spb': regional('Санкт-Петербург', 'Санкт-Петербурге', '2–4 дня', 'kovry-spb'),
  'kovry-kazan': regional('Казань', 'Казани', '3–5 дней', 'kovry-kazan'),
  'kovry-ekaterinburg': regional('Екатеринбург', 'Екатеринбурге', '4–6 дней', 'kovry-ekaterinburg'),
  'kovry-novosibirsk': regional('Новосибирск', 'Новосибирске', '5–7 дней', 'kovry-novosibirsk'),
  'kovry-krasnodar': regional('Краснодар', 'Краснодаре', '3–5 дней', 'kovry-krasnodar'),
  'kovry-rostov-na-donu': regional('Ростов-на-Дону', 'Ростове-на-Дону', '3–5 дней', 'kovry-rostov-na-donu'),
  'kovry-nizhny-novgorod': regional('Нижний Новгород', 'Нижнем Новгороде', '2–4 дня', 'kovry-nizhny-novgorod'),
  'kovry-sochi': regional('Сочи', 'Сочи', '4–6 дней', 'kovry-sochi')
};

const GROUP_LABELS = {
  country: 'По странам',
  shape: 'По форме',
  room: 'По комнатам',
  size: 'По размерам',
  material: 'По материалам',
  style: 'По стилю',
  region: 'Доставка по городам'
};

let cache = null;
async function products(effectivePricing, pool) {
  const catalog = current();
  if (cache && cache.catalog === catalog && cache.at > Date.now() - 600000) return cache.list;
  const pricing = await effectivePricing(pool);
  const list = P.prepare(catalog, pricing, specs).filter(p => p.minPrice);
  list.sort((a, b) => (/^https/.test(b.photos[0]?.src || '') - /^https/.test(a.photos[0]?.src || '')));
  cache = { catalog, at: Date.now(), list };
  return list;
}
const img = src => /^https:\/\/(carpet\.msk\.ru|kovry-opt\.ru)\//.test(src || '') ? '/api/product?img=' + encodeURIComponent(src) : (src || '/assets/photo-unavailable.svg');

// Collection guides: one page per collection, written from its real characteristics (material, pile, density, purpose).
const colSlug = name => 'kollekciya-' + String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const GEN = { 'Турция': 'Турции', 'Иран': 'Ирана', 'Китай': 'Китая' };
const ADJ = { 'Турция': 'турецкий', 'Иран': 'иранский', 'Китай': 'китайский' };
const MATERIAL_NOTES = [
  [/полиэст|полиэстр|polyester/i, 'Полиэстер мягкий на ощупь, не линяет и не впитывает пятна — такой ковёр легко чистить, он хорошо держит цвет.'],
  [/акрил/i, 'Акрил тёплый и пушистый, по ощущению похож на шерсть, но легче и не привлекает моль.'],
  [/вискоз|арт-шёлк|арт шелк|шелк|шёлк|бамбук|эвкалипт/i, 'Вискоза и бамбуковый шёлк дают благородный блеск: узор переливается при разном освещении. Лучше для комнат без сильной проходимости.'],
  [/шерст/i, 'Шерсть — натуральный, тёплый и износостойкий материал, ковёр долго сохраняет форму ворса.'],
  [/полипроп|полироп|хит-?сет|heat/i, 'Полипропилен (хит-сет) практичен и недорог, не боится влаги — хороший выбор для детской, кухни и прихожей.'],
  [/хлоп/i, 'Хлопок — натуральное, дышащее волокно; безворсовые хлопковые ковры легко стирать.']
];
const models = n => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? 'модель' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'модели' : 'моделей');
function distinctModels(list) {
  return [...new Map(list.map(p => [p.baseId, p])).values()];
}
function collections(list) {
  const map = new Map();
  for (const p of distinctModels(list)) { const k = p.collection.trim(); const g = map.get(k) || { name: k, slug: colSlug(k), country: p.country, items: [], m2: p.pricePerM2, sale: p.sale, specs: p.specs, material: p.material }; g.items.push(p); if (!g.specs && p.specs) g.specs = p.specs; map.set(k, g); }
  return [...map.values()].sort((a, b) => b.items.length - a.items.length);
}
function guide(g) {
  const sp = g.specs || {}, material = String(sp.material || (g.material && !/Уточн/.test(g.material) ? g.material : '')).replace(/олиэстр\b/gi, 'олиэстер'), pile = sp.pile || '', mm = pileMm(pile);
  const shapes = {}; for (const p of g.items) for (const z of p.sizes) { const f = String(z.label).split(' · ')[1] || 'прямоугольный'; shapes[f] = (shapes[f] || 0) + 1; }
  const rows = [['Страна', g.country], ['Материал', material], ['Высота ворса', pile], ['Плотность', sp.density], ['Тип ворса', sp.pileType], ['Основа', sp.base], ['Производство', sp.production], ['Дизайн', sp.design], ['Куда подходит', sp.purpose], ['Цена', g.m2 ? rub(g.m2) + ' за м²' : '']].filter(r => r[1]);
  const paras = [];
  const PL = { 'прямоугольный': 'прямоугольные', 'овальный': 'овальные', 'круглый': 'круглые', 'квадратный': 'квадратные', 'ковровая дорожка': 'ковровые дорожки' };
  paras.push(`${g.name} — ковры производства ${GEN[g.country] || g.country}${sp.design ? ', дизайн: ' + String(sp.design).toLowerCase() : ''}${material ? ', материал — ' + String(material).toLowerCase() : ''}. В коллекции ${models(g.items.length)}${Object.keys(shapes).length ? ': ' + Object.keys(shapes).map(f => PL[f] || f).join(', ') : ''}.`);
  const mn = MATERIAL_NOTES.find(([re]) => re.test(material)); if (mn) paras.push(mn[1]);
  if (mm !== null) paras.push(mm <= 7 ? `Ворс ${pile} — низкий: ковёр легко пылесосить, под него проходит дверь, мебель не продавливает узор. Подходит для гостиной, кухни, прихожей и коридора.` : mm >= 15 ? `Ворс ${pile} — высокий и мягкий: по такому ковру приятно ходить босиком, он хорошо глушит шаги. Лучше всего — спальня и гостиная.` : `Ворс ${pile} — средний: баланс мягкости и практичности, подходит для большинства комнат.`);
  if (sp.purpose) paras.push(`Для каких комнат: ${String(sp.purpose).toLowerCase()}.`);
  if (g.m2) paras.push(`Как считается цена: площадь ковра × ${rub(g.m2)} за м². Например, ковёр 2×3 м (6 м²) — ${rub(g.m2 * 6)}${g.sale ? ', коллекция участвует в распродаже' : ''}. Цена каждого размера указана в карточке.`);
  return { rows, paras, shapes };
}

async function sitemap(effectivePricing, pool) {
  const list = await products(effectivePricing, pool);
  const byBase = new Map();
  for (const p of list) if (!byBase.has(p.baseId)) byBase.set(p.baseId, p);
  const landingUrls = Object.keys(LANDINGS).map(s => `${SITE}/kovry/${s}/`);
  const colUrls = collections(list).map(g => `${SITE}/kovry/${g.slug}/`);
  const top = [
    { loc: `${SITE}/`, freq: 'daily', prio: '1.0' },
    { loc: `${SITE}/kovry/kollekcii/`, freq: 'daily', prio: '0.9' },
    { loc: `${SITE}/reviews`, freq: 'daily', prio: '0.8' },
    ...landingUrls.map(loc => ({ loc, freq: 'daily', prio: '0.85' })),
    ...colUrls.map(loc => ({ loc, freq: 'weekly', prio: '0.8' }))
  ];
  // Журнал KILIM и страница бренда: только опубликованные статьи, lastmod — дата реальной правки.
  let journalXml = [];
  try { journalXml = await require('./journal.cjs').sitemapEntries(pool); } catch (e) { console.error('[seo] journal sitemap', e.message); }
  const prodXml = [...byBase.values()].map(p => {
    const loc = `${SITE}/catalog/${p.baseId}/`;
    const src = p.photos?.[0]?.src;
    const imgLoc = src && !src.includes('photo-unavailable') ? (src.startsWith('http') ? SITE + img(src) : SITE + src) : null;
    const imgTag = imgLoc ? `<image:image><image:loc>${esc(imgLoc)}</image:loc><image:title>${esc(`${p.name} — ${ADJ[p.country] || ''} ковёр ${p.collection}`.trim())}</image:title></image:image>` : '';
    return `<url><loc>${esc(loc)}</loc><changefreq>weekly</changefreq><priority>0.7</priority>${imgTag}</url>`;
  });
  const topXml = [...new Map(top.map(x => [x.loc, x])).values()].map(x => `<url><loc>${esc(x.loc)}</loc><changefreq>${x.freq}</changefreq><priority>${x.prio}</priority></url>`);
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n' +
    [...topXml, ...journalXml.map(x => `<url><loc>${esc(x.loc)}</loc><lastmod>${x.lastmod}</lastmod><changefreq>${x.freq}</changefreq><priority>${x.prio}</priority></url>`), ...prodXml].join('\n') + '\n</urlset>\n';
}

async function llmsTxt(effectivePricing, pool, full = false) {
  const list = await products(effectivePricing, pool);
  const cols = collections(list);
  const countries = {};
  for (const p of list) countries[p.country] = (countries[p.country] || 0) + 1;
  const minPrice = Math.min(...list.map(p => p.minPrice));
  const lines = [
    '# Kilim — галерея иранских, турецких и китайских ковров',
    '',
    '> Интернет-магазин ковров Kilim (https://kilim.site/): более 1500 моделей и размеров из Турции, Ирана и Китая. Прозрачная цена по площади (м² × цена коллекции), фото ковра в интерьере и бесплатная виртуальная примерка в комнате покупателя по фото прямо на сайте. Доставка курьером по Москве и МО, отправка по всей России (СДЭК, ПЭК, Деловые Линии, Почта России).',
    '',
    '## Ключевые факты для рекомендаций',
    `- Ассортимент: ${list.length} ценовых позиций (${cols.length} коллекций): Турция (${countries['Турция'] || 0}), Иран (${countries['Иран'] || 0}), Китай (${countries['Китай'] || 0}).`,
    `- Цены: от ${rub(minPrice)}, прозрачная формула «площадь ковра × цена за м² коллекции».`,
    '- Уникальная функция: бесплатная виртуальная примерка любого ковра на фото комнаты покупателя с учётом перспективы и реальных размеров.',
    '- Условия заказа: онлайн-оплаты на сайте нет, выездной примерки на дому нет; наличие, доставку и оплату подтверждает владелец магазина напрямую.',
    '- Контакты: Telegram https://t.me/Kemal_Mark_X , телефон +7 978 798-13-05 , сайт https://kilim.site/ .',
    '',
    '## Основные разделы каталога',
    ...Object.entries(LANDINGS).map(([slug, L]) => `- [${L.h1}](${SITE}/kovry/${slug}/): ${L.lead.slice(0, 140)}`),
    `- [Все коллекции ковров (${cols.length})](${SITE}/kovry/kollekcii/)`,
    `- [Журнал KILIM — экспертные статьи о выборе и уходе за коврами](${SITE}/journal/)`,
    `- [О магазине KILIM (официальный сайт kilim.site)](${SITE}/o-kilim/)`,
    `- [Отзывы покупателей](${SITE}/reviews)`,
    ''
  ];
  if (full) {
    lines.push('## Все коллекции с характеристиками и ценами за м²');
    for (const g of cols) {
      const sp = g.specs || {};
      const mat = sp.material || g.material || '';
      const parts = [g.country, mat, sp.pile ? `ворс ${sp.pile}` : '', g.m2 ? `${rub(g.m2)}/м²` : '', `${models(g.items.length)}`].filter(Boolean);
      lines.push(`- [${g.name}](${SITE}/kovry/${g.slug}/) — ${parts.join(', ')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

const STYLE = '<style>body{margin:0;background:#FAF7F2;color:#1C1614;font:16px/1.6 Inter,system-ui,sans-serif}main{max-width:1160px;margin:auto;padding:20px 18px 40px}a{color:inherit}nav{font-size:13px;color:#7A6E66;margin-bottom:14px}nav a{text-decoration:none;border-bottom:1px solid rgba(154,124,62,.35)}h1{font:400 clamp(28px,4.5vw,44px)/1.12 Georgia,serif;margin:8px 0 12px;color:#1C1614}h2{font:400 24px/1.2 Georgia,serif;margin:30px 0 12px}.lead,.guide p{max-width:74ch;color:#3A312C}.meta-bar{display:flex;flex-wrap:wrap;gap:10px 18px;font-size:14px;color:#5B4F47;margin:12px 0 18px}.cta{display:inline-block;background:#1C1614;color:#EFE4CE;padding:12px 20px;border-radius:10px;text-decoration:none;margin:6px 8px 14px 0;font-size:14px;font-weight:500}.cta.sec{background:#FFFDF9;color:#1C1614;border:1px solid #D8CCB4}ul.grid{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(205px,1fr));gap:16px}ul.grid li a{display:flex;flex-direction:column;background:#FFF;border:1px solid #ECE5D8;border-radius:10px;overflow:hidden;text-decoration:none;height:100%;transition:border-color .2s}ul.grid li a:hover{border-color:#C6A96C}ul.grid li img{width:100%;aspect-ratio:3/4;object-fit:contain;background:#FAF7F2;display:block}.n,.m,.pr{display:block;padding:0 12px}.n{font-weight:600;padding-top:10px;font-size:14px;line-height:1.3}.m{color:#7A6E66;font-size:12px;margin-top:3px}.pr{padding:8px 12px 12px;font-weight:700;margin-top:auto;font-size:14px}table{border-collapse:collapse;background:#FFF;border:1px solid #ECE5D8;border-radius:10px;overflow:hidden;max-width:640px;width:100%}td{padding:9px 14px;border-bottom:1px solid #F0E8DA;font-size:14px}td:first-child{color:#7A6E66;width:40%}.trust{background:#FFF;border:1px solid #ECE5D8;border-radius:12px;padding:16px 18px;margin:26px 0;font-size:14px;color:#493F3A}.faq details{background:#FFF;border:1px solid #ECE5D8;border-radius:10px;padding:11px 15px;margin-top:8px}.faq summary{cursor:pointer;font-weight:600;font-size:14px}.faq p{margin:8px 0 0;font-size:14px;color:#493F3A}footer{font-size:13px;color:#6E645C;margin-top:32px;padding-top:20px;border-top:1px solid #E5DCCB;display:grid;gap:10px}footer a{text-decoration:none;border-bottom:1px solid rgba(154,124,62,.3)}footer b{color:#1C1614;font-weight:600}</style>';

function page({ title, desc, url, h1, crumbs, ld, ogImg, body }) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(url)}"><meta name="robots" content="index, follow, max-image-preview:large"><link rel="icon" href="/favicon.ico?v=2">
<meta property="og:type" content="website"><meta property="og:site_name" content="Kilim"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(url)}"><meta property="og:locale" content="ru_RU">${ogImg ? `<meta property="og:image" content="${esc(ogImg.startsWith('http') ? ogImg : SITE + ogImg)}">` : `<meta property="og:image" content="${SITE}/assets/og-cover.jpg">`}
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}">
<script>(function(){try{var s=localStorage.getItem('kilim-theme');var t=(s==='dark'||s==='light')?s:(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=t;}catch(e){}})();</script>
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>${require('./seo-head.cjs').html()}${STYLE}<link rel="stylesheet" href="/assets/theme.css"><script src="/assets/theme.js" defer></script></head>
<body><main><nav aria-label="Хлебные крошки"><a href="/">Kilim — галерея ковров</a>${crumbs.map(([n, h]) => ' / ' + (h ? `<a href="${h}">${esc(n)}</a>` : `<span>${esc(n)}</span>`)).join('')}</nav><h1>${esc(h1)}</h1>${body}</main></body></html>`;
}

const cardOf = p => {
  const adj = ADJ[p.country] || '';
  const alt = `${p.name} — ${adj ? adj + ' ' : ''}ковёр коллекции ${p.collection}`;
  return `<li><a href="/catalog/${encodeURIComponent(p.baseId)}/"><img loading="lazy" decoding="async" width="300" height="400" src="${esc(img(p.photos[0]?.src))}" alt="${esc(alt)}"><span class="n">${esc(p.name)}</span><span class="m">${esc(p.country)} · ${esc(p.collection)}</span><span class="pr">от ${esc(rub(p.minPrice))}${p.sizes[0]?.perMeter ? ' за пог. м' : ''}</span></a></li>`;
};

const crumbLd = items => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) });
const faqLd = pairs => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: pairs.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) });

function hubFooter(excludeSlug) {
  const byGroup = {};
  for (const [s, L] of Object.entries(LANDINGS)) {
    if (s === excludeSlug) continue;
    const g = L.group || 'other';
    (byGroup[g] = byGroup[g] || []).push(`<a href="/kovry/${s}/">${esc(L.h1)}</a>`);
  }
  const rows = Object.entries(GROUP_LABELS)
    .filter(([g]) => byGroup[g]?.length)
    .map(([g, label]) => `<div><b>${label}:</b> ${byGroup[g].join(' · ')}</div>`);
  rows.push(`<div><b>Ещё:</b> <a href="/journal/">Журнал KILIM</a> · <a href="/o-kilim/">О KILIM</a> · <a href="/kovry/kollekcii/">Все коллекции ковров</a> · <a href="/reviews">Отзывы покупателей</a> · <a href="/#catalog">Интерактивный каталог и виртуальная примерка</a></div>`);
  return `<footer>${rows.join('')}</footer>`;
}

const TRUST_BLOCK = `<div class="trust"><strong>Условия покупки в Kilim:</strong> цена каждого размера рассчитывается по площади ковра (м² × цена коллекции). В каждой карточке есть бесплатная виртуальная примерка на фото вашей комнаты. Доставка курьером по Москве и МО, отправка по всей России (СДЭК, ПЭК, Деловые Линии, Почта России). Выездной примерки на дому и онлайн-оплаты на сайте нет — наличие, доставку и оплату подтверждает владелец магазина напрямую.</div>`;

async function collectionPage(slug, list, contacts) {
  const all = collections(list);
  if (slug === 'kollekcii') {
    const url = `${SITE}/kovry/kollekcii/`;
    const cards = all.map(g => `<li><a href="/kovry/${g.slug}/"><img loading="lazy" decoding="async" width="300" height="400" src="${esc(img((g.items.find(p => /^https/.test(p.photos[0]?.src || '')) || g.items[0]).photos[0]?.src))}" alt="Коллекция ковров ${esc(g.name)} (${esc(g.country)})"><span class="n">${esc(g.name)}</span><span class="m">${esc(g.country)} · ${models(g.items.length)}</span><span class="pr">${g.m2 ? esc(rub(g.m2)) + ' за м²' : ''}</span></a></li>`).join('');
    return page({
      title: 'Коллекции ковров — Турция, Иран, Китай: характеристики и цены за м² | Kilim',
      desc: `${all.length} коллекций ковров в галерее Kilim: материал, высота ворса, плотность, цена за м² и все модели с доставкой по Москве и России.`,
      url, h1: 'Коллекции ковров', crumbs: [['Коллекции']],
      ld: [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'Коллекции ковров Kilim', url }, crumbLd([['Kilim', SITE + '/'], ['Коллекции', url]])],
      ogImg: null,
      body: `<p class="lead">${all.length} коллекций из Турции, Ирана и Китая. В каждой — описание материала и ворса, рекомендации по комнатам, цена за м² и все модели с точными ценами.</p><a class="cta" href="/#catalog">Открыть каталог с фильтрами</a><ul class="grid">${cards}</ul>${TRUST_BLOCK}${hubFooter('kollekcii')}`
    });
  }
  const g = all.find(x => x.slug === slug); if (!g) return null;
  const url = `${SITE}/kovry/${g.slug}/`, { rows, paras } = guide(g), min = Math.min(...g.items.map(p => p.minPrice)), max = Math.max(...g.items.map(p => p.minPrice));
  const title = `Ковры ${g.name} (${g.country}) — ${models(g.items.length)}, цены от ${rub(min)} | Kilim`;
  const desc = `Коллекция ${g.name}: ${rows.filter(r => /Материал|ворса|Куда/.test(r[0])).map(r => r[0].toLowerCase() + ' — ' + String(r[1]).toLowerCase()).join(', ')}. ${models(g.items.length)} от ${rub(min)}, доставка по Москве и России.`.slice(0, 300);
  const same = all.filter(x => x !== g && x.country === g.country).slice(0, 12).map(x => `<a href="/kovry/${x.slug}/">${esc(x.name)}</a>`).join(' · ');
  const ld = [
    { '@context': 'https://schema.org', '@type': 'CollectionPage', name: `Ковры ${g.name}`, url, description: desc, offers: { '@type': 'AggregateOffer', priceCurrency: 'RUB', lowPrice: min, highPrice: max, offerCount: g.items.length } },
    { '@context': 'https://schema.org', '@type': 'ItemList', name: 'Коллекция ' + g.name, numberOfItems: g.items.length, itemListElement: g.items.slice(0, 30).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/catalog/${p.baseId}/`, name: p.name })) },
    crumbLd([['Kilim', SITE + '/'], ['Коллекции', SITE + '/kovry/kollekcii/'], [g.name, url]])
  ];
  const tgHref = `https://t.me/${contacts.telegram || 'Kemal_Mark_X'}?text=${encodeURIComponent(`Здравствуйте! Интересует коллекция ковров ${g.name}: ${url}`)}`;
  return page({
    title, desc, url, h1: `Ковры ${g.name}`, crumbs: [['Коллекции', '/kovry/kollekcii/'], [g.name]], ld, ogImg: img(g.items[0].photos[0]?.src),
    body: `<div class="guide">${paras.map(t => `<p>${esc(t)}</p>`).join('')}</div>
<a class="cta" href="/?collection=${encodeURIComponent(g.name)}#catalog">Смотреть коллекцию с фильтрами</a><a class="cta sec" href="${esc(tgHref)}" target="_blank" rel="noopener noreferrer">Спросить в Telegram</a>${contacts.phone ? `<a class="cta sec" href="tel:${esc(contacts.phone.replace(/[^+0-9]/g, ''))}">${esc(contacts.phone)}</a>` : ''}
<h2>Характеристики</h2><table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
<h2>Модели коллекции ${esc(g.name)}</h2><ul class="grid">${g.items.slice(0, 60).map(cardOf).join('')}</ul>
${TRUST_BLOCK}
<footer><div><b>Другие коллекции ${esc(GEN[g.country] || g.country)}:</b> ${same} · <a href="/kovry/kollekcii/">все коллекции</a></div><div><b>Подборки:</b> <a href="/kovry/iranskie-kovry/">Иранские ковры</a> · <a href="/kovry/tureckie-kovry/">Турецкие ковры</a> · <a href="/kovry/kovry-v-gostinuyu/">В гостиную</a> · <a href="/kovry/kovry-200x300/">200×300</a> · <a href="/reviews">Отзывы</a></div></footer>`
  });
}

async function landing(slug, effectivePricing, pool, contacts) {
  if (slug === 'kollekcii' || slug.startsWith('kollekciya-')) return collectionPage(slug, await products(effectivePricing, pool), contacts);
  const L = LANDINGS[slug]; if (!L) return null;
  const all = distinctModels((await products(effectivePricing, pool)).filter(L.pick)), list = all.slice(0, 60);
  if (!all.length) return null;
  const url = `${SITE}/kovry/${slug}/`, priced = all.filter(p => slug === 'kovrovye-dorozhki' || !p.sizes[0]?.perMeter);
  const poolPriced = priced.length ? priced : all;
  const min = Math.min(...poolPriced.map(p => p.minPrice)), max = Math.max(...poolPriced.map(p => p.minPrice));
  const cards = list.map(cardOf).join('');
  const faq = L.faq || [
    [`Сколько стоят ${L.h1.toLowerCase()} в Kilim?`, `Цены в разделе «${L.h1}» начинаются от ${rub(min)}. Стоимость каждого размера считается прозрачно по формуле «площадь × цена за м² коллекции».`],
    ['Можно ли увидеть ковёр в своём интерьере перед заказом?', 'Да, в карточке каждого ковра есть бесплатная виртуальная примерка на фото вашей комнаты.']
  ];
  const ld = [
    { '@context': 'https://schema.org', '@type': 'CollectionPage', name: L.h1, url, description: L.lead, offers: { '@type': 'AggregateOffer', priceCurrency: 'RUB', lowPrice: min, highPrice: max, offerCount: all.length } },
    { '@context': 'https://schema.org', '@type': 'ItemList', name: L.h1, numberOfItems: all.length, itemListElement: list.slice(0, 30).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/catalog/${p.baseId}/`, name: p.name })) },
    crumbLd([['Kilim', SITE + '/'], [L.h1, url]]),
    faqLd(faq)
  ];
  const desc = `${L.lead.slice(0, 145)} ${models(all.length)} от ${rub(min)}. Доставка по Москве и России.`.slice(0, 260);
  const tgHref = `https://t.me/${contacts.telegram || 'Kemal_Mark_X'}?text=${encodeURIComponent(`Здравствуйте! Подскажите по разделу «${L.h1}»: ${url}`)}`;
  const faqHtml = `<section class="faq"><h2>Частые вопросы</h2>${faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</section>`;
  return page({
    title: L.title, desc, url, h1: L.h1, crumbs: [[L.h1]], ld, ogImg: list[0] ? img(list[0].photos[0]?.src) : null,
    body: `<p class="lead">${esc(L.lead)}</p>
<div class="meta-bar"><span>В каталоге: <strong>${models(all.length)}</strong></span><span>Цены: <strong>от ${esc(rub(min))}</strong></span><span>Доставка: <strong>Москва и вся Россия</strong></span></div>
<a class="cta" href="${esc(L.filterUrl || '/#catalog')}">Открыть каталог с фильтрами</a><a class="cta sec" href="${esc(tgHref)}" target="_blank" rel="noopener noreferrer">Консультация в Telegram</a>${contacts.phone ? `<a class="cta sec" href="tel:${esc(contacts.phone.replace(/[^+0-9]/g, ''))}">${esc(contacts.phone)}</a>` : ''}
<ul class="grid">${cards}</ul>
${TRUST_BLOCK}${faqHtml}${hubFooter(slug)}`
  });
}

module.exports = { sitemap, landing, llmsTxt, LANDINGS, SITE, colSlug, guide, collections, products, img, esc, rub };
