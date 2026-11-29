'use strict';
// Search engine pages: a live sitemap and landing pages for the main search queries (regions and carpet types).
// Every page is real content from the catalogue (carpets, prices, links), not keyword stuffing.
const P = require('../assets/pricing.js');
const catalog = require('../data/catalog.json');
const specs = require('../data/collections.json');
const SITE = (process.env.SITE_URL || 'https://uzor-doma.vercel.app').replace(/\/$/, '');
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
const shapeOf = p => (p.sizes[0].label.split(' · ')[1] || '');

const LANDINGS = {
  'kovry-krym': { h1: 'Ковры в Крыму', title: 'Ковры в Крыму — купить ковёр в Симферополе, Севастополе, Ялте | Мираж',
    lead: 'Иранские, турецкие и китайские ковры с доставкой по Республике Крым и Севастополю: Симферополь, Севастополь, Ялта, Евпатория, Керчь, Феодосия, Алушта. Цена каждого размера — по прайсу, сроки и стоимость доставки согласует менеджер.', pick: () => true },
  'kovry-moskva': { h1: 'Ковры в Москве', title: 'Ковры в Москве — купить ковёр с доставкой | Мираж',
    lead: 'Ковры из Ирана, Турции и Китая с доставкой по Москве и Подмосковью. Наличие и доставку подтверждает менеджер в день обращения.', pick: () => true },
  'kovry-rossiya': { h1: 'Ковры с доставкой по России', title: 'Купить ковёр с доставкой по России — иранские, турецкие, китайские | Мираж',
    lead: 'Отправляем ковры по всей России, включая Крым: СДЭК, Почта России, курьер. Более 1600 моделей и размеров, цена считается по площади ковра.', pick: () => true },
  'iranskie-kovry': { h1: 'Иранские ковры', title: 'Иранские ковры — купить, цены за м², доставка по России и Крыму | Мираж',
    lead: 'Иранские ковры из акрила, вискозы и бамбукового шёлка: классика и современные узоры. Цена = площадь × цена за м² коллекции.', pick: p => p.country === 'Иран' },
  'tureckie-kovry': { h1: 'Турецкие ковры', title: 'Турецкие ковры — купить, цены, доставка по России и Крыму | Мираж',
    lead: 'Турецкие ковры: современные, классические, рельефные, мягкие безворсовые. Прямоугольные, овальные, круглые и ковровые дорожки.', pick: p => p.country === 'Турция' },
  'kitajskie-kovry': { h1: 'Китайские ковры', title: 'Китайские ковры — купить, цены, доставка по России и Крыму | Мираж',
    lead: 'Китайские ковры из шерсти и арт-шёлка, а также мягкие детские и пушистые модели.', pick: p => p.country === 'Китай' },
  'kovrovye-dorozhki': { h1: 'Ковровые дорожки', title: 'Ковровые дорожки — на отрез, цена за погонный метр | Мираж',
    lead: 'Ковровые дорожки в прихожую, коридор и на лестницу. Режем на нужную длину, цена — за погонный метр.', pick: p => /дорожка/.test(shapeOf(p)) },
  'kruglye-kovry': { h1: 'Круглые ковры', title: 'Круглые ковры — купить, цены | Мираж', lead: 'Круглые ковры для гостиной, спальни и детской.', pick: p => shapeOf(p) === 'круглый' },
  'ovalnye-kovry': { h1: 'Овальные ковры', title: 'Овальные ковры — купить, цены | Мираж', lead: 'Овальные ковры: классические медальоны и современные рисунки.', pick: p => shapeOf(p) === 'овальный' },
  'rasprodazha-kovrov': { h1: 'Распродажа ковров', title: 'Распродажа ковров — скидки | Мираж', lead: 'Ковры по сниженной цене за м²: количество ограничено.', pick: p => p.sale }
};

let cache = null;
async function products(effectivePricing, pool) {
  if (cache && cache.at > Date.now() - 600000) return cache.list;
  const pricing = await effectivePricing(pool);
  const list = P.prepare(catalog, pricing, specs).filter(p => p.minPrice);
  list.sort((a, b) => (/^https/.test(b.photos[0]?.src || '') - /^https/.test(a.photos[0]?.src || '')));
  cache = { at: Date.now(), list };
  return list;
}
const img = src => /^https:\/\/(carpet\.msk\.ru|kovry-opt\.ru)\//.test(src || '') ? '/api/product?img=' + encodeURIComponent(src) : (src || '/assets/photo-unavailable.svg');

// Collection guides: one page per collection, written from its real characteristics (material, pile, density, purpose).
const colSlug = name => 'kollekciya-' + String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const GEN = { 'Турция': 'Турции', 'Иран': 'Ирана', 'Китай': 'Китая' };
const MATERIAL_NOTES = [
  [/полиэст|polyester/i, 'Полиэстер мягкий на ощупь, не линяет и не впитывает пятна — такой ковёр легко чистить, он хорошо держит цвет.'],
  [/акрил/i, 'Акрил тёплый и пушистый, по ощущению похож на шерсть, но легче и не привлекает моль.'],
  [/вискоз|арт-шёлк|арт шелк|шелк|шёлк|бамбук/i, 'Вискоза и бамбуковый шёлк дают благородный блеск: узор переливается при разном освещении. Лучше для комнат без сильной проходимости.'],
  [/шерст/i, 'Шерсть — натуральный, тёплый и износостойкий материал, ковёр долго сохраняет форму ворса.'],
  [/полипроп|хит-?сет|heat/i, 'Полипропилен (хит-сет) практичен и недорог, не боится влаги — хороший выбор для детской, кухни и прихожей.'],
  [/хлоп/i, 'Хлопок — натуральное, дышащее волокно; безворсовые хлопковые ковры легко стирать.']
];
const models = n => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? 'модель' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'модели' : 'моделей');
const pileMm = x => { const m = String(x || '').match(/(\d+(?:[.,]\d+)?)/); return m ? Number(m[1].replace(',', '.')) : null; };
function collections(list) {
  const map = new Map();
  for (const p of list) { const k = p.collection.trim(); const g = map.get(k) || { name: k, slug: colSlug(k), country: p.country, items: [], m2: p.pricePerM2, sale: p.sale, specs: p.specs, material: p.material }; g.items.push(p); if (!g.specs && p.specs) g.specs = p.specs; map.set(k, g); }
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
  const list = await products(effectivePricing, pool), ids = [...new Set(list.map(p => p.baseId))];
  const today = new Date().toISOString().slice(0, 10);
  const top = [`${SITE}/`, ...Object.keys(LANDINGS).map(s => `${SITE}/kovry/${s}/`), `${SITE}/kovry/kollekcii/`, ...collections(list).map(g => `${SITE}/kovry/${g.slug}/`)];
  const urls = [...top, ...ids.map(id => `${SITE}/catalog/${id}/`)];
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u, i) => `<url><loc>${esc(u)}</loc><lastmod>${today}</lastmod><changefreq>${i < top.length ? 'daily' : 'weekly'}</changefreq><priority>${i === 0 ? '1.0' : i < top.length ? '0.8' : '0.6'}</priority></url>`).join('\n') + '\n</urlset>\n';
}
const STYLE = '<style>body{margin:0;background:#f6f2ec;color:#30231e;font:16px/1.6 system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:20px}a{color:inherit}nav{font-size:14px;margin-bottom:12px}h1{font:400 clamp(30px,5vw,48px)/1.15 Georgia,serif;margin:8px 0}h2{font:400 26px/1.2 Georgia,serif;margin:28px 0 10px}.lead,.guide p{max-width:75ch}.cta{display:inline-block;background:#1c1411;color:#e8d9bc;padding:13px 20px;border-radius:12px;text-decoration:none;margin:10px 8px 10px 0}ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px}li a{display:block;background:#fffdf9;border:1px solid #d8cdb9;border-radius:14px;overflow:hidden;text-decoration:none;height:100%}li img{width:100%;aspect-ratio:3/4;object-fit:cover;background:#efe7da}.n,.m,.pr{display:block;padding:0 10px}.n{font-weight:600;padding-top:8px}.m{color:#7a6a5e;font-size:13px}.pr{padding-bottom:10px;font-weight:700}table{border-collapse:collapse;background:#fffdf9;border:1px solid #d8cdb9;border-radius:12px;overflow:hidden;max-width:620px;width:100%}td{padding:8px 14px;border-bottom:1px solid #eee4d4;font-size:15px}td:first-child{color:#7a6a5e;width:42%}footer{font-size:14px;color:#7a6a5e;margin:24px 0}</style>';
function page({ title, desc, url, h1, crumbs, ld, ogImg, body }) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(url)}"><link rel="icon" href="/favicon.ico?v=2">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(url)}"><meta property="og:locale" content="ru_RU">${ogImg ? `<meta property="og:image" content="${esc(SITE + ogImg)}">` : ''}
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>${STYLE}</head>
<body><main><nav><a href="/">Мираж — галерея ковров</a>${crumbs.map(([n, h]) => ' / ' + (h ? `<a href="${h}">${esc(n)}</a>` : esc(n))).join('')}</nav><h1>${esc(h1)}</h1>${body}</main></body></html>`;
}
const cardOf = p => `<li><a href="/?product=${encodeURIComponent(p.id)}#catalog"><img loading="lazy" src="${esc(img(p.photos[0]?.src))}" alt="${esc(p.name)} — ковёр ${esc(p.country)}"><span class="n">${esc(p.name)}</span><span class="m">${esc(p.country)} · ${esc(p.collection)}</span><span class="pr">от ${esc(rub(p.minPrice))}${p.sizes[0].perMeter ? ' за пог. м' : ''}</span></a></li>`;
const crumbLd = items => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) });
async function collectionPage(slug, list, contacts) {
  const all = collections(list);
  if (slug === 'kollekcii') {
    const url = `${SITE}/kovry/kollekcii/`;
    const cards = all.map(g => `<li><a href="/kovry/${g.slug}/"><img loading="lazy" src="${esc(img((g.items.find(p => /^https/.test(p.photos[0]?.src || '')) || g.items[0]).photos[0]?.src))}" alt="Коллекция ковров ${esc(g.name)}"><span class="n">${esc(g.name)}</span><span class="m">${esc(g.country)} · ${models(g.items.length)}</span><span class="pr">${g.m2 ? esc(rub(g.m2)) + ' за м²' : ''}</span></a></li>`).join('');
    return page({ title: 'Коллекции ковров — Турция, Иран, Китай: характеристики и цены | Мираж', desc: `${all.length} коллекций ковров: материал, ворс, плотность, цена за м² и все модели каждой коллекции.`, url, h1: 'Коллекции ковров', crumbs: [['Коллекции']],
      ld: [crumbLd([['Мираж', SITE + '/'], ['Коллекции', url]])], ogImg: null,
      body: `<p class="lead">${all.length} коллекций из Турции, Ирана и Китая. В каждой — описание материала и ворса, для какой комнаты подходит, цена за м² и все модели с ценами.</p><a class="cta" href="/#catalog">Открыть каталог с фильтрами</a><ul>${cards}</ul>` });
  }
  const g = all.find(x => x.slug === slug); if (!g) return null;
  const url = `${SITE}/kovry/${g.slug}/`, { rows, paras } = guide(g), min = Math.min(...g.items.map(p => p.minPrice));
  const title = `Ковры ${g.name} (${g.country}) — ${models(g.items.length)}, цены от ${rub(min)} | Мираж`;
  const desc = `Коллекция ${g.name}: ${rows.filter(r => /Материал|ворса|Куда/.test(r[0])).map(r => r[0].toLowerCase() + ' — ' + String(r[1]).toLowerCase()).join(', ')}. ${models(g.items.length)} от ${rub(min)}, доставка по Крыму, Москве и России.`.slice(0, 300);
  const same = all.filter(x => x !== g && x.country === g.country).slice(0, 12).map(x => `<a href="/kovry/${x.slug}/">${esc(x.name)}</a>`).join(' · ');
  const ld = [{ '@context': 'https://schema.org', '@type': 'ItemList', name: 'Коллекция ' + g.name, numberOfItems: g.items.length, itemListElement: g.items.slice(0, 30).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/catalog/${p.baseId}/`, name: p.name })) },
    crumbLd([['Мираж', SITE + '/'], ['Коллекции', SITE + '/kovry/kollekcii/'], [g.name, url]])];
  return page({ title, desc, url, h1: `Ковры ${g.name}`, crumbs: [['Коллекции', '/kovry/kollekcii/'], [g.name]], ld, ogImg: img(g.items[0].photos[0]?.src),
    body: `<div class="guide">${paras.map(t => `<p>${esc(t)}</p>`).join('')}</div>
<a class="cta" href="/?collection=${encodeURIComponent(g.name)}#catalog">Смотреть коллекцию с фильтрами</a>${contacts.phone ? `<a class="cta" href="tel:${esc(contacts.phone.replace(/[^+0-9]/g, ''))}">${esc(contacts.phone)}</a>` : ''}
<h2>Характеристики</h2><table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
<h2>Модели коллекции ${esc(g.name)}</h2><ul>${g.items.slice(0, 60).map(cardOf).join('')}</ul>
<p>Наличие, доставку по Крыму, Москве и России и оплату подтверждает менеджер. Примерки на дому нет — попросите дополнительные фото или видео ковра в чате.</p>
<footer>Другие коллекции ${esc(GEN[g.country] || g.country)}: ${same} · <a href="/kovry/kollekcii/">все коллекции</a></footer>` });
}
async function landing(slug, effectivePricing, pool, contacts) {
  if (slug === 'kollekcii' || slug.startsWith('kollekciya-')) return collectionPage(slug, await products(effectivePricing, pool), contacts);
  const L = LANDINGS[slug]; if (!L) return null;
  const all = (await products(effectivePricing, pool)).filter(L.pick), list = all.slice(0, 60);
  const url = `${SITE}/kovry/${slug}/`, priced = all.filter(p => slug === 'kovrovye-dorozhki' || !p.sizes[0].perMeter), min = Math.min(...(priced.length ? priced : all).map(p => p.minPrice));
  const cards = list.map(p => `<li><a href="/?product=${encodeURIComponent(p.id)}#catalog"><img loading="lazy" src="${esc(img(p.photos[0]?.src))}" alt="${esc(p.name)} — ковёр ${esc(p.country)}"><span class="n">${esc(p.name)}</span><span class="m">${esc(p.country)} · ${esc(p.collection)}</span><span class="pr">от ${esc(rub(p.minPrice))}${p.sizes[0].perMeter ? ' за пог. м' : ''}</span></a></li>`).join('');
  const others = Object.entries(LANDINGS).filter(([s]) => s !== slug).map(([s, x]) => `<a href="/kovry/${s}/">${esc(x.h1)}</a>`).join(' · ');
  const ld = [{ '@context': 'https://schema.org', '@type': 'ItemList', name: L.h1, numberOfItems: all.length,
    itemListElement: list.slice(0, 30).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/catalog/${p.baseId}/`, name: p.name })) },
  { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Мираж', item: SITE + '/' }, { '@type': 'ListItem', position: 2, name: L.h1, item: url }] }];
  const desc = `${L.lead.slice(0, 120)} ${all.length} моделей от ${rub(min)}.`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(L.title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(L.title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(url)}"><meta property="og:locale" content="ru_RU">${list[0] ? `<meta property="og:image" content="${esc(SITE + img(list[0].photos[0]?.src))}">` : ''}
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<style>body{margin:0;background:#f6f2ec;color:#30231e;font:16px/1.6 system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:20px}a{color:inherit}nav{font-size:14px;margin-bottom:12px}h1{font:400 clamp(30px,5vw,48px)/1.15 Georgia,serif;margin:8px 0}.lead{max-width:75ch}.cta{display:inline-block;background:#1c1411;color:#e8d9bc;padding:13px 20px;border-radius:12px;text-decoration:none;margin:10px 8px 10px 0}ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px}li a{display:block;background:#fffdf9;border:1px solid #d8cdb9;border-radius:14px;overflow:hidden;text-decoration:none;height:100%}li img{width:100%;aspect-ratio:1;object-fit:cover;background:#efe7da}.n,.m,.pr{display:block;padding:0 10px}.n{font-weight:600;padding-top:8px}.m{color:#7a6a5e;font-size:13px}.pr{padding-bottom:10px;font-weight:700}footer{font-size:14px;color:#7a6a5e;margin:24px 0}</style></head>
<body><main><nav><a href="/">Мираж — галерея ковров</a> / ${esc(L.h1)}</nav><h1>${esc(L.h1)}</h1><p class="lead">${esc(L.lead)}</p>
<p><strong>${all.length}</strong> моделей и размеров, цены от <strong>${esc(rub(min))}</strong>.</p>
<a class="cta" href="/#catalog">Открыть весь каталог с фильтрами</a>${contacts.phone ? `<a class="cta" href="tel:${esc(contacts.phone.replace(/[^+0-9]/g, ''))}">${esc(contacts.phone)}</a>` : ''}
<ul>${cards}</ul>
<p>Цена ковра = площадь × цена за м² коллекции. Примерки нет; наличие, доставку по Москве, России и Крыму и оплату подтверждает менеджер.</p>
<footer>Разделы: ${others} · <a href="/kovry/kollekcii/">Коллекции ковров</a></footer></main></body></html>`;
}
module.exports = { sitemap, landing, LANDINGS, SITE, colSlug, guide, collections };
