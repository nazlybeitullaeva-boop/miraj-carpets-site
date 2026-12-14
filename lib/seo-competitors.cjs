'use strict';
// Автономный ежедневный анализ конкурентной среды по публичным страницам и разрешённым источникам.
// Не копирует чужой контент, не обходит защиты/капчи и не использует чужие бренды для введения в заблуждение.
// Изучает структуру каталога, наличие журнала/статей, Schema.org, коммерческие элементы UX и формирует
// практический план улучшений для KILIM.
const DEFAULT_COMPETITORS = [
  { name: 'Kover.ru', url: 'https://kover.ru/', note: 'Федеральный лидер органики по коврам' },
  { name: 'Алтын Ковры (Altyn/ALTON)', url: 'https://altyn-kovri.ru/', note: 'Иранские и турецкие ковры, доставка по РФ и МО' },
  { name: 'Ковровая галерея (Carpets Gallery)', url: 'https://carpets-gallery.ru/', note: 'Московский сегмент, пересечение по запросу «галерея ковров»' },
  { name: 'Мир Ковров', url: 'https://www.mirkovrow.ru/', note: 'Московская сеть салонов и интернет-магазин' },
  { name: 'Eco Kilim', url: 'https://eco-kilim.com/', note: 'Пересечение по брендовому запросу «Kilim / Килим»' }
];

function parseCompetitorList(env = process.env, settings = {}) {
  const custom = settings.competitors || env.SEO_COMPETITORS;
  if (Array.isArray(custom) && custom.length) return custom;
  if (typeof custom === 'string' && custom.trim()) {
    return custom.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean).map(u => {
      const url = /^https?:\/\//i.test(u) ? u : 'https://' + u;
      try { return { name: new URL(url).hostname.replace(/^www\./, ''), url, note: 'Из настроек' }; } catch { return null; }
    }).filter(Boolean);
  }
  return DEFAULT_COMPETITORS;
}

function inspectHtml(html, baseUrl) {
  const s = String(html || '');
  const pick = re => (s.match(re)?.[1] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const title = pick(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const desc = pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
    || pick(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
  const h1 = pick(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const schemaTypes = [...new Set([...s.matchAll(/"@type"\s*:\s*"([A-Za-z]+)"/g)].map(m => m[1]))];
  const hrefs = [...s.matchAll(/href=["']([^"'#]+)["']/gi)].map(m => m[1]);
  const hasBlog = hrefs.some(h => /\/(blog|journal|articles|stati|news|magazine|sovety)/i.test(h)) || /блог|журнал|статьи/i.test(s);
  const hasTryOn = /примерк|виртуальн|в интерьере|в своей комнате/i.test(s);
  const hasQuiz = /подобрать ковёр|подбор ковра|калькулятор/i.test(s);
  const hasReviews = hrefs.some(h => /review|otzyv/i.test(h)) || /отзыв/i.test(s);
  const categoryLinks = new Set(hrefs.filter(h => /\/(catalog|kovry|katalog|category|collection)/i.test(h))).size;
  return {
    url: baseUrl,
    title: title.slice(0, 140),
    descriptionLength: desc.length,
    h1: h1.slice(0, 140),
    schemaTypes,
    hasBlog,
    hasTryOn,
    hasReviews,
    hasQuiz,
    categoryLinks
  };
}

async function scanOne(comp, fetchImpl = globalThis.fetch) {
  const headers = { 'User-Agent': 'KILIM-SEO-Audit/1.0 (+https://kilim.site)', Accept: 'text/html,application/xhtml+xml' };
  try {
    const r = await fetchImpl(comp.url, { headers, redirect: 'follow', signal: AbortSignal.timeout(12000) });
    if (!r.ok) return { ...comp, ok: false, status: r.status };
    const text = await r.text();
    // Если страница защищена антибот-проверкой/капчей — честно пропускаем, не обходим.
    if (/captcha|cloudflare|ddos-guard|smartcaptcha|verify you are human/i.test(text) && text.length < 25000) {
      return { ...comp, ok: false, status: 'bot-gate' };
    }
    const info = inspectHtml(text.slice(0, 250000), comp.url);
    return { ...comp, ok: true, status: r.status, ...info };
  } catch (e) {
    return { ...comp, ok: false, status: e.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
}

function buildPlan(results, kilimStats = {}) {
  const ok = results.filter(r => r.ok);
  const plan = [];
  const blogsCount = ok.filter(r => r.hasBlog).length;
  const tryOnCount = ok.filter(r => r.hasTryOn).length;
  if (blogsCount > 0 && (kilimStats.publishedArticles || 0) < 20) {
    plan.push({
      priority: 'high',
      area: 'Контент и Журнал KILIM',
      finding: `У ${blogsCount} из ${ok.length} проанализированных конкурентов есть информационный раздел (блог/статьи).`,
      action: 'Систематически выпускать 5 экспертных статей в неделю в «Журнал KILIM» с подборками ковров из каталога и перелинковкой на коммерческие разделы.'
    });
  }
  if (tryOnCount < ok.length) {
    plan.push({
      priority: 'high',
      area: 'Коммерческое преимущество KILIM',
      finding: `Виртуальная примерка в комнате по фото встречается только у ${tryOnCount} из ${ok.length} конкурентов.`,
      action: 'Подчёркивать бесплатную онлайн-примерку ковра по фото комнаты в мета-описаниях, статьях журнала и карточках товаров.'
    });
  }
  const withRichSchema = ok.filter(r => (r.schemaTypes || []).length >= 3).length;
  if (withRichSchema > 0) {
    plan.push({
      priority: 'medium',
      area: 'Структурированные данные',
      finding: `${withRichSchema} конкурентов используют расширенную разметку Schema.org.`,
      action: 'Поддерживать актуальные Organization, Store, Product, BreadcrumbList, BlogPosting и FAQPage на всех страницах kilim.site.'
    });
  }
  plan.push({
    priority: 'high',
    area: 'Брендовый спрос KILIM / Килим',
    finding: 'В выдаче присутствуют созвучные магазины и салоны с «галерея ковров» и «kilim» в названии.',
    action: 'Укреплять официальный бренд KILIM (kilim.site): страница /o-kilim/, карточка Яндекс Бизнеса, единое написание «KILIM (Килим) — kilim.site» в метаданных и упоминания официального сайта в статьях.'
  });
  return plan;
}

async function analyze({ env = process.env, settings = {}, kilimStats = {}, fetchImpl = globalThis.fetch } = {}) {
  const list = parseCompetitorList(env, settings);
  const results = [];
  for (const c of list.slice(0, 8)) results.push(await scanOne(c, fetchImpl));
  return {
    scannedAt: new Date().toISOString(),
    total: results.length,
    reachable: results.filter(r => r.ok).length,
    competitors: results,
    plan: buildPlan(results, kilimStats)
  };
}

module.exports = { DEFAULT_COMPETITORS, parseCompetitorList, inspectHtml, scanOne, buildPlan, analyze };
