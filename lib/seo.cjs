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

async function sitemap(effectivePricing, pool) {
  const list = await products(effectivePricing, pool), ids = [...new Set(list.map(p => p.baseId))];
  const today = new Date().toISOString().slice(0, 10);
  const urls = [`${SITE}/`, ...Object.keys(LANDINGS).map(s => `${SITE}/kovry/${s}/`), ...ids.map(id => `${SITE}/catalog/${id}/`)];
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u, i) => `<url><loc>${esc(u)}</loc><lastmod>${today}</lastmod><changefreq>${i <= Object.keys(LANDINGS).length ? 'daily' : 'weekly'}</changefreq><priority>${i === 0 ? '1.0' : i <= Object.keys(LANDINGS).length ? '0.9' : '0.6'}</priority></url>`).join('\n') + '\n</urlset>\n';
}
async function landing(slug, effectivePricing, pool, contacts) {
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
<footer>Разделы: ${others}</footer></main></body></html>`;
}
module.exports = { sitemap, landing, LANDINGS, SITE };
