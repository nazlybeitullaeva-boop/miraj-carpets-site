'use strict';
// Интеграции SEO-агента с поисковыми системами и аналитикой:
// • Яндекс Вебмастер (API v4)
// • Google Search Console (Search Analytics v3, OAuth/Service Account JWT без сторонних пакетов)
// • Яндекс Метрика (Stat API v1)
// • Яндекс Wordstat (api.wordstat.yandex.net/v1/topRequests или Yandex Cloud Search API v2)
// • IndexNow (уведомление Яндекса о новых и обновлённых статьях)
// • Внутренняя статистика сайта из PostgreSQL (лиды, события, статьи, склад)
// Никакой выдуманной статистики: если токен не задан, модуль честно возвращает connected: false.
const crypto = require('node:crypto');
const head = require('./seo-head.cjs');

const SITE = (process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
const BRAND_QUERIES = ['kilim', 'килим', 'kilim.site', 'килим ковры', 'килим москва', 'килим галерея ковров', 'kilim магазин ковров', 'kilim интернет-магазин ковров'];
const COMMERCIAL_QUERIES = ['купить ковёр', 'купить ковёр в москве', 'интернет-магазин ковров', 'магазин ковров москва', 'купить турецкий ковёр', 'ковры с доставкой'];
const INFO_QUERIES = ['как выбрать ковёр', 'как подобрать ковёр под интерьер', 'как выбрать размер ковра', 'какие ковры лучше'];
const isBrandQuery = q => /\b(kilim|килим)\b|kilim\.site/i.test(String(q || ''));

const dayOffset = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

async function fetchJson(url, opts = {}, fetchImpl = globalThis.fetch, timeoutMs = 15000) {
  try {
    const r = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) {
      let detail = '';
      try { detail = (await r.text()).slice(0, 180); } catch {}
      return { ok: false, status: r.status, error: `HTTP ${r.status}${detail ? ': ' + detail : ''}` };
    }
    return { ok: true, status: r.status, data: await r.json() };
  } catch (e) {
    return { ok: false, status: e.name === 'TimeoutError' ? 'timeout' : 'network', error: e.message || 'network' };
  }
}

// ---------- Яндекс Вебмастер v4 ----------
async function fetchYandexWebmaster(env = process.env, fetchImpl = globalThis.fetch) {
  const token = String(env.YANDEX_WEBMASTER_TOKEN || '').trim();
  if (!token) return { connected: false, reason: 'not-configured' };
  const headers = { Authorization: 'OAuth ' + token, Accept: 'application/json' };
  const u = await fetchJson('https://api.webmaster.yandex.net/v4/user', { headers }, fetchImpl);
  if (!u.ok || !u.data?.user_id) return { connected: false, error: u.error || 'no user_id' };
  const uid = u.data.user_id;
  let hostId = String(env.YANDEX_WEBMASTER_HOST_ID || '').trim();
  if (!hostId) {
    const h = await fetchJson(`https://api.webmaster.yandex.net/v4/user/${uid}/hosts`, { headers }, fetchImpl);
    if (!h.ok) return { connected: false, error: h.error };
    const hostName = new URL(SITE).hostname;
    const found = (h.data?.hosts || []).find(x => String(x.ascii_host_url || x.unicode_host_url || '').includes(hostName));
    if (!found) return { connected: false, error: 'host-not-found' };
    hostId = found.host_id;
  }
  const base = `https://api.webmaster.yandex.net/v4/user/${uid}/hosts/${encodeURIComponent(hostId)}`;
  const [summary, popular, sitemaps] = await Promise.all([
    fetchJson(`${base}/summary`, { headers }, fetchImpl),
    fetchJson(`${base}/search-queries/popular?order_by=TOTAL_SHOWS&query_indicator=TOTAL_SHOWS&query_indicator=TOTAL_CLICKS&query_indicator=AVG_SHOW_POSITION&date_from=${dayOffset(-28)}&date_to=${dayOffset(-1)}`, { headers }, fetchImpl),
    fetchJson(`${base}/sitemaps`, { headers }, fetchImpl)
  ]);
  const queries = (popular.data?.queries || []).slice(0, 50).map(q => ({
    query: q.query_text,
    shows: Number(q.indicators?.TOTAL_SHOWS || 0),
    clicks: Number(q.indicators?.TOTAL_CLICKS || 0),
    position: Number(q.indicators?.AVG_SHOW_POSITION || 0),
    brand: isBrandQuery(q.query_text)
  }));
  return {
    connected: true,
    hostId,
    sqi: summary.data?.sqi ?? null,
    searchablePages: summary.data?.searchable_pages_count ?? null,
    excludedPages: summary.data?.excluded_pages_count ?? null,
    problems: summary.data?.site_problems || {},
    sitemapsCount: (sitemaps.data?.sitemaps || []).length,
    queries,
    brandQueries: queries.filter(q => q.brand)
  };
}

// ---------- Google Search Console v3 (Service Account JWT или Bearer) ----------
const b64u = s => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function gscToken(env, fetchImpl) {
  if (env.GSC_ACCESS_TOKEN) return String(env.GSC_ACCESS_TOKEN).trim();
  const raw = String(env.GSC_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return '';
  let sa;
  try { sa = JSON.parse(raw); } catch { return ''; }
  if (!sa.client_email || !sa.private_key) return '';
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64u(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/webmasters.readonly',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600
  }));
  const sign = crypto.createSign('RSA-SHA256').update(header + '.' + claim).sign(sa.private_key, 'base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const r = await fetchJson(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${header}.${claim}.${sign}`
  }, fetchImpl);
  return r.ok ? String(r.data?.access_token || '') : '';
}

async function fetchGoogleSearchConsole(env = process.env, fetchImpl = globalThis.fetch) {
  const token = await gscToken(env, fetchImpl);
  if (!token) return { connected: false, reason: 'not-configured' };
  const siteUrl = String(env.GSC_SITE_URL || SITE + '/').trim();
  const endpoint = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const range = { startDate: dayOffset(-28), endDate: dayOffset(-2) };
  const [byQuery, byPage] = await Promise.all([
    fetchJson(endpoint, { method: 'POST', headers, body: JSON.stringify({ ...range, dimensions: ['query'], rowLimit: 60 }) }, fetchImpl),
    fetchJson(endpoint, { method: 'POST', headers, body: JSON.stringify({ ...range, dimensions: ['page'], rowLimit: 60 }) }, fetchImpl)
  ]);
  if (!byQuery.ok) return { connected: false, error: byQuery.error };
  const queries = (byQuery.data?.rows || []).map(r => ({
    query: r.keys?.[0] || '',
    clicks: Number(r.clicks || 0),
    impressions: Number(r.impressions || 0),
    ctr: Number(r.ctr || 0),
    position: Number(r.position || 0),
    brand: isBrandQuery(r.keys?.[0])
  }));
  const pages = (byPage.data?.rows || []).map(r => ({
    page: r.keys?.[0] || '',
    clicks: Number(r.clicks || 0),
    impressions: Number(r.impressions || 0),
    ctr: Number(r.ctr || 0),
    position: Number(r.position || 0)
  }));
  const totals = queries.reduce((a, q) => ({ clicks: a.clicks + q.clicks, impressions: a.impressions + q.impressions }), { clicks: 0, impressions: 0 });
  return {
    connected: true,
    siteUrl,
    clicks: totals.clicks,
    impressions: totals.impressions,
    ctr: totals.impressions ? +(totals.clicks / totals.impressions).toFixed(4) : 0,
    queries,
    brandQueries: queries.filter(q => q.brand),
    pages,
    lowCtrPages: pages.filter(p => p.impressions >= 100 && p.ctr < 0.02).slice(0, 10)
  };
}

// ---------- Яндекс Метрика Stat API v1 ----------
async function fetchYandexMetrika(env = process.env, fetchImpl = globalThis.fetch) {
  const token = String(env.YANDEX_METRIKA_TOKEN || '').trim();
  const id = String(env.YANDEX_METRIKA_ID || head.current().metrika || '').trim();
  if (!token || !id) return { connected: false, reason: 'not-configured' };
  const headers = { Authorization: 'OAuth ' + token, Accept: 'application/json' };
  const base = `https://api-metrika.yandex.net/stat/v1/data?ids=${encodeURIComponent(id)}&date1=7daysAgo&date2=yesterday`;
  const [organic, journal] = await Promise.all([
    fetchJson(`${base}&metrics=ym:s:visits,ym:s:users,ym:s:pageviews,ym:s:bounceRate&filters=ym:s:trafficSource=='organic'`, { headers }, fetchImpl),
    fetchJson(`${base}&metrics=ym:s:visits,ym:s:users&filters=ym:s:startURL=@'/journal/'`, { headers }, fetchImpl)
  ]);
  if (!organic.ok) return { connected: false, error: organic.error };
  const t = organic.data?.totals || [];
  const jt = journal.data?.totals || [];
  return {
    connected: true,
    counterId: id,
    period: '7d',
    organicVisits: Number(t[0] || 0),
    organicUsers: Number(t[1] || 0),
    organicPageviews: Number(t[2] || 0),
    bounceRate: Number(t[3] || 0),
    journalVisits: Number(jt[0] || 0),
    journalUsers: Number(jt[1] || 0)
  };
}

// ---------- Яндекс Wordstat API (при наличии разрешённого доступа) ----------
async function fetchWordstat(phrases = [], env = process.env, fetchImpl = globalThis.fetch) {
  const oauth = String(env.YANDEX_WORDSTAT_TOKEN || '').trim();
  const cloudKey = String(env.YANDEX_CLOUD_API_KEY || '').trim();
  const folderId = String(env.YANDEX_CLOUD_FOLDER_ID || '').trim();
  if (!oauth && !(cloudKey && folderId)) return { connected: false, reason: 'not-configured', items: [] };
  const list = (phrases.length ? phrases : [...BRAND_QUERIES.slice(0, 4), ...COMMERCIAL_QUERIES.slice(0, 4), ...INFO_QUERIES]).slice(0, 12);
  const items = [];
  for (const phrase of list) {
    const r = oauth
      ? await fetchJson('https://api.wordstat.yandex.net/v1/topRequests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json;charset=utf-8', Authorization: 'Bearer ' + oauth },
        body: JSON.stringify({ phrase, regions: [213] })
      }, fetchImpl)
      : await fetchJson('https://searchapi.api.cloud.yandex.net/v2/wordstat/topRequests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Api-Key ' + cloudKey },
        body: JSON.stringify({ folderId, phrase, regions: ['213'] })
      }, fetchImpl);
    if (!r.ok) {
      if (r.status === 429 || r.status === 503) break;
      continue;
    }
    const top = (r.data?.topRequests || r.data?.results || []).slice(0, 8).map(x => ({ phrase: x.phrase, count: Number(x.count || 0) }));
    items.push({ phrase, totalCount: Number(r.data?.totalCount || top[0]?.count || 0), top });
  }
  return { connected: true, region: 'Москва (213)', items };
}

// ---------- IndexNow (уведомление Яндекса о новых и обновлённых URL) ----------
async function pingIndexNow(urls = [], env = process.env, fetchImpl = globalThis.fetch) {
  const key = String(env.INDEXNOW_KEY || head.indexNowKey() || '').trim();
  if (!key || !urls.length) return { ok: false, reason: 'not-configured' };
  const host = new URL(SITE).hostname;
  const r = await fetchJson('https://yandex.com/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host, key, keyLocation: `${SITE}/journal/indexnow.txt`, urlList: urls.slice(0, 50) })
  }, fetchImpl);
  return { ok: r.ok || r.status === 200 || r.status === 202, status: r.status, count: urls.length };
}

// ---------- Внутренняя аналитика сайта из PostgreSQL ----------
async function fetchInternalStats(p) {
  if (!p) return { connected: false };
  const since7d = new Date(Date.now() - 7 * 86400000).toISOString();
  const since30d = new Date(Date.now() - 30 * 86400000).toISOString();
  const safe = async (sql, params) => { try { return (await p.query(sql, params)).rows; } catch { return []; } };
  const [leads7, leads30, articles, seoUsage30, events7] = await Promise.all([
    safe('SELECT kind,status FROM mirazh_leads WHERE created_at >= $1', [since7d]),
    safe('SELECT kind,status FROM mirazh_leads WHERE created_at >= $1', [since30d]),
    safe('SELECT slug,status,published_at,updated_at FROM mirazh_seo_articles', []),
    safe("SELECT total_tokens,status FROM mirazh_ai_usage WHERE created_at >= $1 AND status LIKE 'seo:%'", [since30d]),
    safe('SELECT kind FROM mirazh_events WHERE created_at >= $1', [since7d])
  ]);
  return {
    connected: true,
    leads7d: leads7.length,
    orders7d: leads7.filter(x => x.kind === 'order').length,
    leads30d: leads30.length,
    publishedArticles: articles.filter(a => a.status === 'published').length,
    draftArticles: articles.filter(a => a.status === 'draft').length,
    scheduledArticles: articles.filter(a => a.status === 'scheduled').length,
    events7d: events7.length,
    seoTokens30d: seoUsage30.reduce((n, x) => n + Number(x.total_tokens || 0), 0),
    seoCalls30d: seoUsage30.length
  };
}

// Полный срез аналитики за день (всё, что подключено + честный статус неподключённых систем).
async function collectAll(p, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const [webmaster, gsc, metrika, wordstat, internal] = await Promise.all([
    fetchYandexWebmaster(env, fetchImpl),
    fetchGoogleSearchConsole(env, fetchImpl),
    fetchYandexMetrika(env, fetchImpl),
    fetchWordstat([], env, fetchImpl),
    fetchInternalStats(p)
  ]);
  return {
    collectedAt: new Date().toISOString(),
    site: SITE,
    webmaster, gsc, metrika, wordstat, internal,
    yandexBusiness: { connected: Boolean(env.YANDEX_BUSINESS_URL), url: env.YANDEX_BUSINESS_URL || null }
  };
}

module.exports = {
  BRAND_QUERIES, COMMERCIAL_QUERIES, INFO_QUERIES, isBrandQuery,
  fetchYandexWebmaster, fetchGoogleSearchConsole, fetchYandexMetrika, fetchWordstat,
  pingIndexNow, fetchInternalStats, collectAll
};
