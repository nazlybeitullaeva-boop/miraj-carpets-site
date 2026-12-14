'use strict';
// «Журнал KILIM»: хранение статей (PostgreSQL + версии), публичные SSR-страницы, поиск, RSS, страница бренда.
// Статьи пишет SEO-агент (lib/seo-agent.cjs) или редакция; первые материалы лежат в data/journal/articles.json
// и попадают в базу при первом запуске. Без базы (тесты, локальный запуск) страницы строятся из этого файла.
// Рекомендованные ковры подбираются из актуального каталога при каждом показе: отсутствующие и снятые
// с продажи товары автоматически заменяются похожими, цены в тексте статей не пишутся.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const seo = require('./seo.cjs');
const head = require('./seo-head.cjs');

const SITE = seo.SITE;
const esc = seo.esc;
const SEED_FILE = path.join(__dirname, '..', 'data', 'journal', 'articles.json');

const CATEGORIES = {
  vybor: { name: 'Как выбрать ковёр', lead: 'Размер, материал, ворс и форма: решения, которые стоит принять до покупки.' },
  interer: { name: 'Ковры в интерьере', lead: 'Цвет, узор и стиль: как ковёр собирает комнату в единое целое.' },
  materialy: { name: 'Материалы и происхождение', lead: 'Из чего делают ковры, чем отличаются страны-производители и как это чувствуется в жизни.' },
  uhod: { name: 'Уход и практичность', lead: 'Чистка, пятна, домашние животные и дети: как ковёр остаётся красивым годами.' },
  komnaty: { name: 'Ковры по комнатам', lead: 'Гостиная, спальня, детская, прихожая и кухня — у каждой комнаты свои правила.' },
  trendy: { name: 'Стили и тенденции', lead: 'Классика, неоклассика, современные и восточные узоры — что и с чем сочетается.' }
};
const RESERVED = new Set([...Object.keys(CATEGORIES), 'feed.xml', 'indexnow.txt', 'poisk', 'page']);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ---------- нормализация и проверка статьи ----------
const str = (v, max = 10000) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
function normalize(a) {
  const body = (Array.isArray(a.body) ? a.body : []).map(s => ({
    h2: str(s.h2, 140),
    paras: (s.paras || s.paragraphs || []).map(x => str(x, 3000)).filter(Boolean),
    list: (s.list || s.bullets || []).map(x => str(x, 600)).filter(Boolean),
    tip: str(s.tip, 700)
  })).filter(s => s.h2 && (s.paras.length || s.list.length));
  const faq = (Array.isArray(a.faq) ? a.faq : []).map(x => Array.isArray(x) ? [str(x[0], 200), str(x[1], 1200)] : [str(x.q, 200), str(x.a, 1200)]).filter(x => x[0] && x[1]);
  return {
    id: a.id || 'art-' + crypto.randomUUID(),
    slug: String(a.slug || '').toLowerCase().trim(),
    category: CATEGORIES[a.category] ? a.category : 'vybor',
    title: str(a.title, 120), description: str(a.description, 260), h1: str(a.h1 || a.title, 160), lead: str(a.lead, 900),
    body, faq,
    products: [...new Set((a.products || []).map(String))].slice(0, 12),
    productQuery: a.productQuery || a.product_query || null,
    cover: a.cover && a.cover.src ? { src: String(a.cover.src), alt: str(a.cover.alt, 200), caption: str(a.cover.caption, 200) } : null,
    keywords: (a.keywords || []).map(k => str(k, 80).toLowerCase()).filter(Boolean).slice(0, 20),
    status: a.status || 'draft',
    publishAt: a.publishAt || a.publish_at || null,
    publishedAt: a.publishedAt || a.published_at || null,
    updatedAt: a.updatedAt || a.updated_at || a.publishedAt || a.published_at || null,
    version: Number(a.version) || 1,
    source: a.source || 'agent',
    quality: a.quality || null
  };
}
function validate(a) {
  const errors = [];
  if (!SLUG_RE.test(a.slug) || a.slug.length > 90) errors.push('slug');
  if (RESERVED.has(a.slug)) errors.push('slug-reserved');
  if (a.title.length < 20) errors.push('title');
  if (a.description.length < 60) errors.push('description');
  if (a.body.length < 3) errors.push('body');
  return errors;
}
const plainText = a => [a.lead, ...a.body.flatMap(s => [s.h2, ...s.paras, ...s.list, s.tip]), ...a.faq.flat()].join(' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*/g, '');
const wordCount = a => plainText(a).split(/\s+/).filter(Boolean).length;
const readingMinutes = a => Math.max(3, Math.round(wordCount(a) / 170));

// ---------- хранение ----------
function seeds() {
  try { return JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')).map(x => normalize({ ...x, source: x.source || 'editorial', status: x.status || 'published' })); }
  catch (e) { console.error('[journal] seed', e.message); return []; }
}
const rowToArticle = r => normalize({ ...r, productQuery: r.product_query, publishAt: r.publish_at, publishedAt: r.published_at, updatedAt: r.updated_at });
let seeded = false;
async function ensureSeeded(p) {
  if (seeded || !p) return;
  for (const a of seeds()) {
    await p.query(`INSERT INTO mirazh_seo_articles(id,slug,category,title,description,h1,lead,body,faq,products,product_query,cover,keywords,status,published_at,source,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'published',$14,$15,$14) ON CONFLICT (slug) DO NOTHING`,
    [a.id, a.slug, a.category, a.title, a.description, a.h1, a.lead, JSON.stringify(a.body), JSON.stringify(a.faq), JSON.stringify(a.products), a.productQuery ? JSON.stringify(a.productQuery) : null, a.cover ? JSON.stringify(a.cover) : null, JSON.stringify(a.keywords), a.publishedAt || new Date().toISOString(), a.source]);
  }
  seeded = true;
}
let cache = null;
function invalidate() { cache = null; }
async function all(p, { includeDrafts = false } = {}) {
  if (!p) return seeds().filter(a => includeDrafts || a.status === 'published');
  await ensureSeeded(p);
  if (!includeDrafts && cache && cache.at > Date.now() - 60000) return cache.list;
  const rows = (await p.query(includeDrafts ? 'SELECT * FROM mirazh_seo_articles ORDER BY created_at DESC' : "SELECT * FROM mirazh_seo_articles WHERE status='published' ORDER BY published_at DESC")).rows;
  const list = rows.map(rowToArticle);
  if (!includeDrafts) cache = { at: Date.now(), list };
  return list;
}
async function published(p) {
  const list = await all(p);
  return list.filter(a => a.status === 'published').sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
}
async function get(p, slug) {
  if (!p) return seeds().find(a => a.slug === slug) || null;
  await ensureSeeded(p);
  const r = (await p.query('SELECT * FROM mirazh_seo_articles WHERE slug=$1', [slug])).rows[0];
  return r ? rowToArticle(r) : null;
}
// Сохранение с версией: прежнее состояние уходит в mirazh_seo_revisions, откат — rollback().
async function save(p, input, { reason = 'правка', actor = 'seo-agent' } = {}) {
  const a = normalize(input);
  const errors = validate(a);
  if (errors.length) throw Object.assign(new Error('Статья не прошла проверку: ' + errors.join(', ')), { status: 400 });
  const prev = (await p.query('SELECT * FROM mirazh_seo_articles WHERE slug=$1', [a.slug])).rows[0];
  if (prev) {
    const old = rowToArticle(prev);
    await p.query('INSERT INTO mirazh_seo_revisions(id,article_id,slug,version,snapshot,reason,actor) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [crypto.randomUUID(), prev.id, prev.slug, prev.version, JSON.stringify(old), String(reason).slice(0, 300), String(actor).slice(0, 80)]);
    await p.query(`UPDATE mirazh_seo_articles SET category=$2,title=$3,description=$4,h1=$5,lead=$6,body=$7,faq=$8,products=$9,product_query=$10,cover=$11,keywords=$12,
      status=$13,publish_at=$14,published_at=$15,quality=$16,version=version+1,updated_at=now() WHERE slug=$1`,
    [a.slug, a.category, a.title, a.description, a.h1, a.lead, JSON.stringify(a.body), JSON.stringify(a.faq), JSON.stringify(a.products), a.productQuery ? JSON.stringify(a.productQuery) : null,
      a.cover ? JSON.stringify(a.cover) : null, JSON.stringify(a.keywords), a.status, a.publishAt, a.status === 'published' ? (a.publishedAt || prev.published_at || new Date().toISOString()) : a.publishedAt, a.quality ? JSON.stringify(a.quality) : null]);
  } else {
    await p.query(`INSERT INTO mirazh_seo_articles(id,slug,category,title,description,h1,lead,body,faq,products,product_query,cover,keywords,status,publish_at,published_at,source,quality)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [a.id, a.slug, a.category, a.title, a.description, a.h1, a.lead, JSON.stringify(a.body), JSON.stringify(a.faq), JSON.stringify(a.products), a.productQuery ? JSON.stringify(a.productQuery) : null,
      a.cover ? JSON.stringify(a.cover) : null, JSON.stringify(a.keywords), a.status, a.publishAt, a.status === 'published' ? (a.publishedAt || new Date().toISOString()) : null, a.source, a.quality ? JSON.stringify(a.quality) : null]);
  }
  invalidate();
  return get(p, a.slug);
}
async function setStatus(p, slug, status, actor = 'owner') {
  const a = await get(p, slug); if (!a) return null;
  return save(p, { ...a, status, publishedAt: status === 'published' ? (a.publishedAt || new Date().toISOString()) : a.publishedAt }, { reason: 'статус: ' + status, actor });
}
async function revisions(p, slug) {
  return (await p.query('SELECT version,reason,actor,created_at FROM mirazh_seo_revisions WHERE slug=$1 ORDER BY version DESC', [slug])).rows;
}
async function rollback(p, slug, version, actor = 'owner') {
  const rows = (await p.query('SELECT version,snapshot FROM mirazh_seo_revisions WHERE slug=$1 ORDER BY version DESC', [slug])).rows;
  const r = version ? rows.find(x => Number(x.version) === Number(version)) : rows[0];
  if (!r) return null;
  const snap = typeof r.snapshot === 'string' ? JSON.parse(r.snapshot) : r.snapshot;
  return save(p, { ...snap, slug }, { reason: 'откат к версии ' + r.version, actor });
}
// Плановая публикация: статья со статусом scheduled выходит, когда наступило publish_at.
async function publishDue(p, now = new Date()) {
  const rows = (await p.query("SELECT slug FROM mirazh_seo_articles WHERE status='scheduled' AND publish_at <= $1", [now.toISOString()])).rows;
  const out = [];
  for (const r of rows) {
    const a = await get(p, r.slug);
    await save(p, { ...a, status: 'published', publishedAt: now.toISOString() }, { reason: 'плановая публикация', actor: 'seo-agent' });
    out.push(r.slug);
  }
  return out;
}

// ---------- товары из каталога ----------
let stockCache = null;
async function outOfStock(p) {
  if (!p) return new Set();
  if (stockCache && stockCache.at > Date.now() - 600000) return stockCache.set;
  const set = new Set();
  try {
    const rows = (await p.query('SELECT product_id,status FROM mirazh_stock_variants')).rows;
    const by = new Map();
    for (const r of rows) { const v = by.get(r.product_id) || { n: 0, out: 0 }; v.n++; if (r.status === 'out') v.out++; by.set(r.product_id, v); }
    for (const [id, v] of by) if (v.n && v.out === v.n) set.add(id);
  } catch { /* таблицы склада может не быть */ }
  stockCache = { at: Date.now(), set };
  return set;
}
const lc = x => String(x || '').toLowerCase();
function matches(prod, q = {}) {
  if (!q) return true;
  if (q.country && prod.country !== q.country) return false;
  if (q.rooms && q.rooms.length && !q.rooms.some(r => (prod.rooms || []).includes(r))) return false;
  if (q.material && !new RegExp(q.material, 'i').test(lc(prod.specs?.material || prod.material))) return false;
  if (q.notMaterial && new RegExp(q.notMaterial, 'i').test(lc(prod.specs?.material || prod.material))) return false;
  if (q.shape && !(prod.sizes || []).some(s => lc(s.label).includes(lc(q.shape)))) return false;
  if (q.colors && q.colors.length && !q.colors.some(c => (prod.colors || []).includes(c))) return false;
  if (q.design && !(prod.designs || []).includes(q.design)) return false;
  if (q.pile && prod.pile !== q.pile) return false;
  if (q.size && !(prod.sizes || []).some(s => String(s.label).replace(/,/g, '.').startsWith(q.size))) return false;
  return true;
}
// Ровно те ковры, что есть в каталоге и не закончились; по одному на коллекцию, с настоящим фото.
function pick(article, list, out, n = 6) {
  const usable = list.filter(p => !out.has(p.baseId) && !out.has(p.id) && /^https/.test(p.photos?.[0]?.src || ''));
  const byId = new Map(usable.map(p => [p.baseId, p]));
  const chosen = [], cols = new Set();
  for (const id of article.products || []) { const p = byId.get(id); if (p && !chosen.includes(p)) { chosen.push(p); cols.add(p.collection); } }
  const q = article.productQuery;
  if (chosen.length < n && q) {
    const seed = parseInt(crypto.createHash('md5').update(article.slug).digest('hex').slice(0, 8), 16);
    const pool = usable.filter(p => matches(p, q) && !chosen.includes(p));
    pool.sort((a, b) => ((parseInt(crypto.createHash('md5').update(a.baseId + seed).digest('hex').slice(0, 6), 16)) - parseInt(crypto.createHash('md5').update(b.baseId + seed).digest('hex').slice(0, 6), 16)));
    for (const p of pool) { if (chosen.length >= n) break; if (cols.has(p.collection)) continue; chosen.push(p); cols.add(p.collection); }
  }
  return chosen.slice(0, n);
}
async function productsFor(article, ctx) {
  const list = await seo.products(ctx.effectivePricing, ctx.pool);
  return pick(article, list, await outOfStock(ctx.pool));
}

// ---------- разметка ----------
const fmtDate = d => d ? new Date(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow' }) : '';
const isoDay = d => d ? new Date(d).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
// В тексте разрешены только **жирный** и внутренние ссылки [текст](/путь) — внешние ссылки и HTML не проходят.
function inline(t) {
  return esc(t)
    .replace(/\[([^\]]{1,120})\]\((\/[a-z0-9\-/#?=&;._]*)\)/gi, (m, txt, href) => `<a href="${href.replace(/&amp;/g, '&').replace(/"/g, '')}">${txt}</a>`)
    .replace(/\*\*([^*]{1,200})\*\*/g, '<strong>$1</strong>');
}
const anchor = (h, i) => 's' + (i + 1) + '-' + h.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40);
const imgSrc = (src, w = 640) => /^https:\/\/(carpet\.msk\.ru|kovry-opt\.ru)\//.test(src || '') ? '/api/product?img=' + encodeURIComponent(src) + '&w=' + w : (src || '/assets/og-cover.jpg');
const abs = u => /^https?:/.test(u) ? u : SITE + u;
const COVER_FALLBACK = { vybor: '/assets/gemini/photo-003.jpg', interer: '/assets/gemini/photo-001.jpg', materialy: '/assets/gemini/photo-012.jpg', uhod: '/assets/gemini/photo-009.jpg', komnaty: '/assets/gemini/photo-011.jpg', trendy: '/assets/gemini/photo-013.jpg' };
const coverOf = a => a.cover || { src: COVER_FALLBACK[a.category] || '/assets/og-cover.jpg', alt: a.h1, caption: '' };

const ORG = {
  '@type': 'Organization', '@id': SITE + '/#organization', name: 'KILIM', alternateName: ['Kilim', 'Килим', 'kilim.site', 'KILIM — галерея ковров'],
  url: SITE + '/', logo: { '@type': 'ImageObject', url: SITE + '/assets/icon-512.png', width: 512, height: 512 }
};
const crumbLd = items => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) });

function shell({ title, desc, url, robots = 'index, follow, max-image-preview:large', ld = [], ogImg, ogType = 'website', body, extraHead = '' }) {
  const og = abs(ogImg || '/assets/og-cover.jpg');
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(url)}"><meta name="robots" content="${robots}">
<link rel="icon" href="/favicon.ico?v=2"><link rel="apple-touch-icon" href="/assets/apple-touch-icon.png"><meta name="theme-color" content="#150F0D">
<meta property="og:type" content="${ogType}"><meta property="og:site_name" content="KILIM"><meta property="og:locale" content="ru_RU"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${esc(og)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(og)}">
<link rel="alternate" type="application/rss+xml" title="Журнал KILIM" href="${SITE}/journal/feed.xml">
<script>(function(){try{var s=localStorage.getItem('kilim-theme');var t=(s==='dark'||s==='light')?s:(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=t;}catch(e){}})();</script>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Forum&family=Inter:wght@400;500;600&display=swap">
<link rel="stylesheet" href="/assets/theme.css?v=20261206f"><link rel="stylesheet" href="/assets/journal.css?v=20261214a"><script src="/assets/theme.js?v=20261206" defer></script>
${ld.map(x => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, '\\u003c')}</script>`).join('')}${extraHead}${head.html()}</head>
<body class="kj"><header class="kj-top"><div class="kj-wrap kj-top-in"><a class="kj-logo" href="/" aria-label="KILIM — на главную"><img src="/assets/logo-48.webp" width="32" height="32" alt=""><span>KILIM</span></a>
<nav class="kj-nav" aria-label="Основное меню"><a href="/#catalog">Каталог</a><a href="/kovry/kollekcii/">Коллекции</a><a href="/journal/" class="on">Журнал</a><a href="/reviews">Отзывы</a><a href="/o-kilim/">О KILIM</a></nav>
<button class="kj-theme" type="button" data-theme-toggle aria-label="Переключить тему"><svg class="ico-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg><svg class="ico-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></button></div></header>
${body}
<footer class="kj-foot"><div class="kj-wrap"><div class="kj-foot-grid"><div><a class="kj-logo" href="/"><span>KILIM</span></a><p>Официальный сайт KILIM — интернет-магазин ковров из Турции, Ирана и Китая: kilim.site. Доставка по Москве и всей России.</p></div>
<div><b>Журнал</b>${Object.entries(CATEGORIES).map(([k, c]) => `<a href="/journal/${k}/">${esc(c.name)}</a>`).join('')}</div>
<div><b>Каталог</b><a href="/kovry/tureckie-kovry/">Турецкие ковры</a><a href="/kovry/iranskie-kovry/">Иранские ковры</a><a href="/kovry/kovry-v-gostinuyu/">Ковры в гостиную</a><a href="/kovry/kovry-v-spalnyu/">Ковры в спальню</a><a href="/kovry/kovry-moskva/">Ковры в Москве</a><a href="/kovry/kollekcii/">Все коллекции</a></div>
<div><b>KILIM</b><a href="/o-kilim/">О магазине</a><a href="/reviews">Отзывы покупателей</a><a href="/#catalog">Каталог и виртуальная примерка</a><a href="https://t.me/Kemal_Mark_X" rel="noopener" target="_blank">Telegram</a></div></div>
<p class="kj-copy">© ${new Date().getFullYear()} KILIM · kilim.site</p></div></footer></body></html>`;
}
const crumbsHtml = items => `<nav class="kj-crumbs" aria-label="Хлебные крошки"><a href="/">KILIM</a>${items.map(([n, h]) => ' <span>/</span> ' + (h ? `<a href="${h}">${esc(n)}</a>` : `<span aria-current="page">${esc(n)}</span>`)).join('')}</nav>`;

function card(a, big = false) {
  const c = coverOf(a);
  return `<article class="kj-card${big ? ' big' : ''}"><a href="/journal/${a.slug}/"><div class="kj-card-img"><img src="${esc(imgSrc(c.src, big ? 1080 : 640))}" alt="${esc(c.alt || a.h1)}" loading="lazy" decoding="async" width="640" height="420"></div>
<div class="kj-card-tx"><span class="kj-eyebrow">${esc(CATEGORIES[a.category]?.name || '')} · ${readingMinutes(a)} мин</span><h3>${esc(a.h1)}</h3><p>${esc(a.lead.slice(0, big ? 260 : 150))}${a.lead.length > (big ? 260 : 150) ? '…' : ''}</p></div></a></article>`;
}
const catTabs = active => `<div class="kj-tabs" role="navigation" aria-label="Рубрики журнала"><a href="/journal/"${!active ? ' class="on"' : ''}>Все статьи</a>${Object.entries(CATEGORIES).map(([k, c]) => `<a href="/journal/${k}/"${active === k ? ' class="on" aria-current="page"' : ''}>${esc(c.name)}</a>`).join('')}</div>`;
const searchForm = q => `<form class="kj-search" action="/journal/" method="get" role="search"><input type="search" name="q" value="${esc(q || '')}" placeholder="Поиск по журналу: размер, вискоза, уход…" aria-label="Поиск по журналу" maxlength="80"><button type="submit">Найти</button></form>`;

function search(list, q) {
  const terms = lc(q).replace(/ё/g, 'е').split(/[^a-zа-я0-9]+/i).filter(t => t.length > 2).map(t => t.slice(0, Math.max(4, t.length - 2)));
  if (!terms.length) return [];
  return list.map(a => {
    const title = lc(a.h1 + ' ' + a.title + ' ' + a.keywords.join(' ')).replace(/ё/g, 'е'), text = lc(plainText(a)).replace(/ё/g, 'е');
    let score = 0; for (const t of terms) { if (title.includes(t)) score += 5; if (text.includes(t)) score += 1 + Math.min(4, text.split(t).length - 2); }
    return { a, score };
  }).filter(x => x.score > 0).sort((x, y) => y.score - x.score).map(x => x.a);
}

async function hubPage(ctx, { q = '', category = null } = {}) {
  const list = await published(ctx.pool);
  if (category) {
    const c = CATEGORIES[category], items = list.filter(a => a.category === category), url = `${SITE}/journal/${category}/`;
    return shell({
      title: `${c.name} — Журнал KILIM`, desc: `${c.lead} Экспертные статьи интернет-магазина ковров KILIM с подборками ковров из каталога.`, url,
      robots: items.length ? 'index, follow, max-image-preview:large' : 'noindex, follow',
      ld: [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: c.name, url, isPartOf: { '@id': SITE + '/journal/#blog' }, publisher: ORG }, crumbLd([['KILIM', SITE + '/'], ['Журнал', SITE + '/journal/'], [c.name, url]])],
      body: `<main class="kj-wrap kj-hub">${crumbsHtml([['Журнал', '/journal/'], [c.name]])}<header class="kj-hero-tx"><span class="kj-eyebrow">Журнал KILIM</span><h1>${esc(c.name)}</h1><p>${esc(c.lead)}</p></header>${searchForm('')}${catTabs(category)}
<section class="kj-grid">${items.map(a => card(a)).join('') || '<p class="kj-empty">В этой рубрике статьи скоро появятся. Загляните в <a href="/journal/">другие разделы журнала</a>.</p>'}</section></main>`
    });
  }
  if (q) {
    const found = search(list, q).slice(0, 30);
    return shell({
      title: `Поиск «${str(q, 60)}» — Журнал KILIM`, desc: 'Поиск по статьям журнала KILIM о коврах и интерьере.', url: `${SITE}/journal/`, robots: 'noindex, follow',
      body: `<main class="kj-wrap kj-hub">${crumbsHtml([['Журнал', '/journal/'], ['Поиск']])}<header class="kj-hero-tx"><h1>Поиск по журналу</h1></header>${searchForm(q)}${catTabs(null)}
<p class="kj-count">${found.length ? 'Найдено статей: ' + found.length : 'По запросу «' + esc(str(q, 60)) + '» ничего не нашлось. Попробуйте другое слово или откройте рубрику.'}</p><section class="kj-grid">${found.map(a => card(a)).join('')}</section></main>`
    });
  }
  const url = `${SITE}/journal/`, [first, ...rest] = list;
  return shell({
    title: 'Журнал KILIM — как выбрать ковёр, ковры в интерьере, уход и материалы',
    desc: 'Журнал интернет-магазина ковров KILIM: как выбрать ковёр и его размер, подобрать ковёр под интерьер, материалы, уход и практичные решения для дома — с подборками ковров из каталога.',
    url, ogImg: first ? imgSrc(coverOf(first).src, 1080) : null,
    ld: [{ '@context': 'https://schema.org', '@type': 'Blog', '@id': SITE + '/journal/#blog', name: 'Журнал KILIM', url, inLanguage: 'ru-RU', publisher: ORG,
      blogPost: list.slice(0, 20).map(a => ({ '@type': 'BlogPosting', headline: a.h1, url: `${SITE}/journal/${a.slug}/`, datePublished: a.publishedAt })) }, crumbLd([['KILIM', SITE + '/'], ['Журнал', url]])],
    body: `<main class="kj-wrap kj-hub">${crumbsHtml([['Журнал']])}<header class="kj-hero-tx"><span class="kj-eyebrow">Журнал KILIM</span><h1>Журнал о коврах и доме</h1><p>Как выбрать ковёр, который будет радовать годами: размеры, материалы, сочетания с интерьером и уход. Пишем по делу и показываем ковры, которые есть в каталоге KILIM.</p></header>
${searchForm('')}${catTabs(null)}${first ? `<section class="kj-lead-card">${card(first, true)}</section>` : '<p class="kj-empty">Первые статьи готовятся к публикации.</p>'}<section class="kj-grid">${rest.map(a => card(a)).join('')}</section>
<aside class="kj-cta"><div><h2>Хотите подобрать ковёр под свою комнату?</h2><p>В каталоге KILIM у каждого ковра есть бесплатная виртуальная примерка по фото вашей комнаты.</p></div><a class="kj-btn" href="/#catalog">Открыть каталог</a></aside></main>`
  });
}

function related(a, list) {
  const kw = new Set(a.keywords.flatMap(k => k.split(/\s+/)).filter(w => w.length > 3));
  return list.filter(x => x.slug !== a.slug).map(x => ({ x, s: (x.category === a.category ? 3 : 0) + x.keywords.flatMap(k => k.split(/\s+/)).filter(w => kw.has(w)).length }))
    .sort((m, n) => n.s - m.s || String(n.x.publishedAt).localeCompare(String(m.x.publishedAt))).slice(0, 3).map(r => r.x);
}
function productCard(p) {
  const adj = { 'Турция': 'турецкий', 'Иран': 'иранский', 'Китай': 'китайский' }[p.country] || '';
  const sizes = (p.sizes || []).length;
  return `<li><a href="/catalog/${encodeURIComponent(p.baseId)}/"><div class="kj-p-img"><img src="${esc(imgSrc(p.photos[0]?.src, 480))}" alt="${esc(`${p.name} — ${adj} ковёр коллекции ${p.collection}`)}" loading="lazy" decoding="async" width="300" height="400"></div>
<span class="kj-p-n">${esc(p.name)}</span><span class="kj-p-m">${esc(p.country)} · ${esc(String(p.specs?.material || p.material || '').replace(/олиэстр\b/gi, 'олиэстер').trim())}${sizes > 1 ? ' · ' + sizes + ' размер' + (sizes < 5 ? 'а' : 'ов') : ''}</span><span class="kj-p-pr">от ${esc(seo.rub(p.minPrice))}${p.sizes[0]?.perMeter ? ' за пог. м' : ''}</span></a></li>`;
}

function previewToken(slug, secret) { return crypto.createHmac('sha256', String(secret || 'kilim-journal')).update('preview:' + slug).digest('hex').slice(0, 24); }

async function articlePage(ctx, slug, { preview = '' } = {}) {
  const a = await get(ctx.pool, slug);
  if (!a) return null;
  const secret = ctx.secret || process.env.CRON_SECRET || process.env.OWNER_API_TOKEN || '';
  const isPreview = a.status !== 'published';
  if (isPreview && !(preview && secret && preview === previewToken(slug, secret))) return null;
  const list = await published(ctx.pool), url = `${SITE}/journal/${a.slug}/`, cat = CATEGORIES[a.category];
  const prods = await productsFor(a, ctx), rel = related(a, list), c = coverOf(a), mins = readingMinutes(a);
  const toc = a.body.map((s, i) => `<li><a href="#${anchor(s.h2, i)}">${esc(s.h2)}</a></li>`).join('');
  const sections = a.body.map((s, i) => `<section id="${anchor(s.h2, i)}"><h2>${esc(s.h2)}</h2>${s.paras.map(t => `<p>${inline(t)}</p>`).join('')}${s.list.length ? `<ul>${s.list.map(t => `<li>${inline(t)}</li>`).join('')}</ul>` : ''}${s.tip ? `<aside class="kj-tip"><b>Совет KILIM</b><p>${inline(s.tip)}</p></aside>` : ''}</section>`).join('');
  const faqHtml = a.faq.length ? `<section class="kj-faq" id="faq"><h2>Частые вопросы</h2>${a.faq.map(([q, ans]) => `<details><summary>${esc(q)}</summary><p>${inline(ans)}</p></details>`).join('')}</section>` : '';
  const prodHtml = prods.length ? `<section class="kj-products" id="kovry"><div class="kj-sec-head"><h2>Ковры из каталога KILIM к этой статье</h2><a href="/#catalog">Весь каталог →</a></div><ul>${prods.map(productCard).join('')}</ul><p class="kj-note">Подборка обновляется автоматически: показываем только ковры, которые сейчас есть в каталоге. Цена и наличие каждого размера — в карточке товара.</p></section>` : '';
  const midCta = `<aside class="kj-inline-cta"><p><b>Примерьте ковёр у себя дома — онлайн.</b> Загрузите фото комнаты в карточке любого ковра KILIM и посмотрите, как он ляжет на ваш пол.</p><a class="kj-btn sm" href="/#catalog">Выбрать ковёр</a></aside>`;
  const half = Math.ceil(a.body.length / 2);
  const sectionsWithCta = a.body.length > 3 ? sections.split('</section>').map((x, i) => x + (x ? '</section>' : '') + (i === half - 1 ? midCta : '')).join('') : sections + midCta;
  const ld = [
    { '@context': 'https://schema.org', '@type': 'BlogPosting', '@id': url + '#article', mainEntityOfPage: url, headline: a.h1.slice(0, 110), description: a.description, image: [abs(imgSrc(c.src, 1080))],
      datePublished: a.publishedAt, dateModified: a.updatedAt || a.publishedAt, inLanguage: 'ru-RU', wordCount: wordCount(a), articleSection: cat?.name, keywords: a.keywords.join(', '),
      author: { '@type': 'Organization', name: 'Редакция журнала KILIM', url: SITE + '/journal/' }, publisher: ORG, isPartOf: { '@id': SITE + '/journal/#blog' } },
    crumbLd([['KILIM', SITE + '/'], ['Журнал', SITE + '/journal/'], [cat?.name || 'Статьи', `${SITE}/journal/${a.category}/`], [a.h1, url]])
  ];
  if (a.faq.length) ld.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: a.faq.map(([q, ans]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: ans.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*/g, '') } })) });
  if (prods.length) ld.push({ '@context': 'https://schema.org', '@type': 'ItemList', name: 'Ковры к статье «' + a.h1 + '»', itemListElement: prods.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/catalog/${p.baseId}/`, name: p.name })) });
  const updated = a.updatedAt && a.publishedAt && isoDay(a.updatedAt) !== isoDay(a.publishedAt) ? ` · обновлено <time datetime="${isoDay(a.updatedAt)}">${fmtDate(a.updatedAt)}</time>` : '';
  return shell({
    title: a.title, desc: a.description, url, ogImg: imgSrc(c.src, 1080), ogType: 'article', ld,
    robots: isPreview ? 'noindex, nofollow' : 'index, follow, max-image-preview:large',
    extraHead: `<meta property="article:published_time" content="${esc(a.publishedAt || '')}"><meta property="article:modified_time" content="${esc(a.updatedAt || a.publishedAt || '')}"><meta property="article:section" content="${esc(cat?.name || '')}">`,
    body: `${isPreview ? '<div class="kj-preview">Черновик — страница видна только по ссылке предпросмотра и не индексируется.</div>' : ''}<main class="kj-article">
<div class="kj-wrap">${crumbsHtml([['Журнал', '/journal/'], [cat?.name || 'Статьи', `/journal/${a.category}/`], [a.h1]])}</div>
<header class="kj-wrap kj-art-head"><a class="kj-eyebrow" href="/journal/${a.category}/">${esc(cat?.name || '')}</a><h1>${esc(a.h1)}</h1><p class="kj-lead">${inline(a.lead)}</p>
<p class="kj-meta">Редакция журнала KILIM · <time datetime="${isoDay(a.publishedAt)}">${fmtDate(a.publishedAt)}</time>${updated} · ${mins} мин чтения</p></header>
<figure class="kj-wrap kj-cover"><img src="${esc(imgSrc(c.src, 1920))}" alt="${esc(c.alt || a.h1)}" width="1280" height="720" fetchpriority="high" decoding="async">${c.caption ? `<figcaption>${esc(c.caption)}</figcaption>` : ''}</figure>
<div class="kj-wrap kj-art-grid"><aside class="kj-toc"><details open><summary>Содержание</summary><ol>${toc}${a.faq.length ? '<li><a href="#faq">Частые вопросы</a></li>' : ''}${prods.length ? '<li><a href="#kovry">Ковры к статье</a></li>' : ''}</ol></details></aside>
<div class="kj-body">${sectionsWithCta}${faqHtml}</div></div>
<div class="kj-wrap">${prodHtml}
${rel.length ? `<section class="kj-related"><h2>Читайте также</h2><div class="kj-grid">${rel.map(x => card(x)).join('')}</div></section>` : ''}
<aside class="kj-cta"><div><h2>Нужен совет по выбору?</h2><p>Напишите в Telegram: подскажем размер, материал и покажем подходящие ковры из каталога KILIM.</p></div><a class="kj-btn" href="https://t.me/${esc(ctx.contacts?.telegram || 'Kemal_Mark_X')}?text=${encodeURIComponent('Здравствуйте! Прочитал статью «' + a.h1 + '» и хочу подобрать ковёр: ' + url)}" target="_blank" rel="noopener">Написать в Telegram</a></aside></div></main>`
  });
}

// Страница бренда: официальный сайт KILIM, что это за магазин и как купить. Только проверяемые факты сайта.
async function aboutPage(ctx) {
  const list = await seo.products(ctx.effectivePricing, ctx.pool), cols = seo.collections(list), countries = {};
  for (const p of list) countries[p.country] = (countries[p.country] || 0) + 1;
  const url = `${SITE}/o-kilim/`, phone = ctx.contacts?.phone || '+7 978 798-13-05', tg = ctx.contacts?.telegram || 'Kemal_Mark_X';
  const articles = (await published(ctx.pool)).slice(0, 3);
  const faq = [
    ['Какой официальный сайт магазина ковров KILIM?', 'Официальный сайт интернет-магазина ковров KILIM (Килим) — kilim.site. Каталог, цены, виртуальная примерка и контакты для заказа находятся на этом сайте.'],
    ['Как купить ковёр в KILIM?', 'Выберите ковёр и размер в каталоге на kilim.site и оформите заявку или напишите в Telegram. Наличие, доставку и оплату подтверждает владелец магазина напрямую; онлайн-оплаты на сайте нет.'],
    ['Есть ли доставка по Москве и России?', 'Да: курьером по Москве и Московской области, в регионы — СДЭК, ПЭК, Деловыми Линиями и Почтой России.'],
    ['Можно ли посмотреть ковёр в своей комнате до покупки?', 'В карточке каждого ковра есть бесплатная виртуальная примерка по фото вашей комнаты. Выездной примерки на дому и самовывоза нет.']
  ];
  return shell({
    title: 'KILIM (Килим) — официальный сайт интернет-магазина ковров в Москве | kilim.site',
    desc: `KILIM (Килим) — интернет-магазин ковров: ${list.length}+ моделей и размеров из Турции, Ирана и Китая, прозрачная цена за м², виртуальная примерка и доставка по Москве и России. Официальный сайт — kilim.site.`,
    url,
    ld: [{ '@context': 'https://schema.org', ...ORG, description: 'Интернет-магазин ковров из Турции, Ирана и Китая с доставкой по Москве и России.', contactPoint: [{ '@type': 'ContactPoint', telephone: phone, contactType: 'customer service', areaServed: 'RU', availableLanguage: ['ru'] }], sameAs: ['https://t.me/' + tg] },
      { '@context': 'https://schema.org', '@type': 'AboutPage', name: 'О магазине KILIM', url, about: { '@id': SITE + '/#organization' } },
      crumbLd([['KILIM', SITE + '/'], ['О KILIM', url]]),
      { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) }],
    body: `<main class="kj-wrap kj-hub kj-about">${crumbsHtml([['О KILIM']])}<header class="kj-hero-tx"><span class="kj-eyebrow">Официальный сайт · kilim.site</span><h1>KILIM — интернет-магазин ковров</h1>
<p>KILIM (по-русски — «Килим») — галерея ковров из Турции, Ирана и Китая с доставкой по Москве и всей России. Официальный сайт магазина — <b>kilim.site</b>: здесь каталог, цены, виртуальная примерка и контакты для заказа.</p></header>
<section class="kj-facts"><div><b>${list.length}</b><span>ковров и вариантов формы в каталоге</span></div><div><b>${cols.length}</b><span>коллекций</span></div><div><b>${Object.keys(countries).length}</b><span>страны-производителя: ${Object.keys(countries).join(', ')}</span></div><div><b>м² × цена</b><span>прозрачная формула цены каждого размера</span></div></section>
<div class="kj-body kj-about-body"><section><h2>Что такое KILIM</h2><p>KILIM — интернет-магазин ковров и ковровых дорожек. В каталоге — турецкие (${countries['Турция'] || 0}), иранские (${countries['Иран'] || 0}) и китайские (${countries['Китай'] || 0}) ковры разных форм и размеров: прямоугольные, овальные, круглые и дорожки. У каждой коллекции — описание материала, ворса и назначения, у каждого размера — своя цена.</p></section>
<section><h2>Как купить ковёр в KILIM</h2><ul><li>Выберите ковёр в <a href="/#catalog">каталоге</a> — по комнате, размеру, цвету, материалу или стране.</li><li>Посмотрите, как он будет выглядеть у вас: в карточке есть бесплатная виртуальная примерка по фото комнаты.</li><li>Оформите заявку на сайте или напишите в <a href="https://t.me/${esc(tg)}" target="_blank" rel="noopener">Telegram</a>. Наличие, доставку и оплату подтверждает владелец магазина напрямую.</li></ul></section>
<section><h2>Доставка</h2><p>По Москве и Московской области — курьером. В регионы России — СДЭК, ПЭК, Деловыми Линиями и Почтой России. Подробнее о коврах с доставкой в ваш город — в разделах <a href="/kovry/kovry-moskva/">Ковры в Москве</a> и <a href="/kovry/kovry-rossiya/">Ковры с доставкой по России</a>.</p></section>
<section><h2>Важно знать</h2><p>Онлайн-оплаты на сайте, самовывоза и выездной примерки на дому нет. Все условия заказа подтверждаются до оплаты. Если вы нашли KILIM по другому адресу, сверьте: официальный сайт магазина — kilim.site.</p></section>
<section class="kj-faq"><h2>Частые вопросы</h2>${faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</section></div>
${articles.length ? `<section class="kj-related"><h2>Из журнала KILIM</h2><div class="kj-grid">${articles.map(x => card(x)).join('')}</div></section>` : ''}
<aside class="kj-cta"><div><h2>Контакты KILIM</h2><p>Telegram: @${esc(tg)} · Телефон: ${esc(phone)}</p></div><a class="kj-btn" href="/#catalog">Перейти в каталог</a></aside></main>`
  });
}

async function feed(ctx) {
  const list = (await published(ctx.pool)).slice(0, 30);
  const items = list.map(a => `<item><title>${esc(a.h1)}</title><link>${SITE}/journal/${a.slug}/</link><guid isPermaLink="true">${SITE}/journal/${a.slug}/</guid><pubDate>${new Date(a.publishedAt || Date.now()).toUTCString()}</pubDate><category>${esc(CATEGORIES[a.category]?.name || '')}</category><description>${esc(a.description)}</description></item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Журнал KILIM</title><link>${SITE}/journal/</link><description>Как выбрать ковёр, ковры в интерьере, материалы и уход — журнал интернет-магазина ковров KILIM.</description><language>ru</language>${items}</channel></rss>\n`;
}

async function sitemapEntries(p) {
  const list = await published(p);
  const latest = list.reduce((m, a) => (String(a.updatedAt || a.publishedAt) > m ? String(a.updatedAt || a.publishedAt) : m), '');
  const out = [{ loc: `${SITE}/journal/`, lastmod: isoDay(latest || null), freq: 'daily', prio: '0.8' }, { loc: `${SITE}/o-kilim/`, lastmod: isoDay(null), freq: 'monthly', prio: '0.7' }];
  for (const k of Object.keys(CATEGORIES)) if (list.some(a => a.category === k)) out.push({ loc: `${SITE}/journal/${k}/`, lastmod: isoDay(list.find(a => a.category === k).updatedAt || null), freq: 'weekly', prio: '0.6' });
  for (const a of list) out.push({ loc: `${SITE}/journal/${a.slug}/`, lastmod: isoDay(a.updatedAt || a.publishedAt), freq: 'monthly', prio: '0.7' });
  return out;
}

// Единая точка входа для api/product.js: /journal/, /journal/<рубрика>/, /journal/<статья>/, RSS, ключ IndexNow, /o-kilim/.
async function route(ctx, { journal, q, preview }) {
  const key = String(journal || '').replace(/^\/+|\/+$/g, '');
  const html = body => ({ status: 200, type: 'text/html; charset=utf-8', cache: 'public, max-age=300, s-maxage=600', body });
  if (key === 'about') return html(await aboutPage(ctx));
  if (key === '' || key === 'index') return { ...html(await hubPage(ctx, { q: str(q, 80) })), cache: q ? 'no-store' : 'public, max-age=300, s-maxage=600' };
  if (key === 'feed.xml') return { status: 200, type: 'application/rss+xml; charset=utf-8', cache: 'public, max-age=900', body: await feed(ctx) };
  if (key === 'indexnow.txt') { const k = head.indexNowKey(); return k ? { status: 200, type: 'text/plain; charset=utf-8', cache: 'public, max-age=3600', body: k } : null; }
  if (CATEGORIES[key]) return html(await hubPage(ctx, { category: key }));
  if (SLUG_RE.test(key)) { const page = await articlePage(ctx, key, { preview }); if (page) return { ...html(page), cache: preview ? 'no-store' : 'public, max-age=300, s-maxage=600' }; }
  return null;
}

module.exports = {
  CATEGORIES, SLUG_RE, RESERVED, normalize, validate, plainText, wordCount, readingMinutes, seeds,
  all, published, get, save, setStatus, revisions, rollback, publishDue, invalidate, ensureSeeded,
  outOfStock, matches, pick, productsFor, search, route, sitemapEntries, previewToken, inline, ORG,
  _reset: () => { seeded = false; cache = null; stockCache = null; }
};
