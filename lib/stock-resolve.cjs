'use strict';
// Резолвер «пропавших» размеров: если вариант не нашёлся в списках каталога, смотрим карточку товара
// у поставщика — она авторитетнее списка. Три исхода:
//   • карточка открылась и размер в ней есть  → берём количество/признак «можно купить» из карточки;
//   • карточка открылась, размера нет         → размер недоступен для заказа («Нет в наличии»);
//   • карточки нет (404) → ищем по артикулу; ничего не нашли → товара больше нет («Нет в наличии»);
//   • сеть/таймаут/непонятный ответ           → «Наличие уточняется» (техническая причина, не отсутствие).

const sync = require('./supplier-sync.cjs');

const UA = 'Mozilla/5.0 (compatible; KILIM-stock-resolve/1.0; +https://kilim.site)';
const MAX_PRODUCTS = Number(process.env.STOCK_RESOLVE_MAX || 400);

async function login(host, creds) {
  const jar = sync.cookieJar();
  const body = new URLSearchParams({ AUTH_FORM: 'Y', TYPE: 'AUTH', USER_LOGIN: creds.login, USER_PASSWORD: creds.password });
  const res = await fetch(host + '/catalog/', { method: 'POST', headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded' }, body, redirect: 'follow', signal: AbortSignal.timeout(25000) });
  jar.absorb(res.headers);
  const text = await res.text();
  return { jar, ok: !/name="USER_PASSWORD"/.test(text) };
}

async function get(url, jar) {
  const headers = { 'user-agent': UA };
  if (jar.header()) headers.cookie = jar.header();
  const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(25000) });
  jar.absorb(res.headers);
  return { status: res.status, text: await res.text(), url: res.url || url };
}

// Кабинет отвечает 503 при частых запросах: ждём и повторяем, иначе проверка «пропадает».
async function getWithRetry(url, jar, tries = 3) {
  let last;
  for (let i = 1; i <= tries; i++) {
    last = await get(url, jar);
    if (last.status !== 503 && last.status !== 429) return last;
    await new Promise(r => setTimeout(r, 2500 * i));
  }
  return last;
}

function variantsMap(text) {
  const parsed = sync.parseItems(text);
  if (!parsed) return null;
  const map = new Map();
  for (const item of parsed.items) {
    for (const v of sync.variantsOf(item, parsed.skuProps, 'x')) map.set(String(v.variantId), v);
  }
  return map;
}

function slugOf(url) {
  try { const p = new URL(url).pathname.replace(/\/+$/, ''); return p.split('/').filter(Boolean).pop() || ''; } catch { return ''; }
}

// Поиск товара по артикулу. Возвращает ссылку на карточку или null.
async function findByArticle(host, jar, sku, originalUrl) {
  const q = String(sku || '').trim();
  if (!q) return null;
  const slug = slugOf(originalUrl).replace(/_/g, ' ');
  const urls = [host + '/search/?q=' + encodeURIComponent(q), host + '/catalog/?q=' + encodeURIComponent(q)];
  for (const url of urls) {
    let page;
    try { page = await get(url, jar); } catch { continue; }
    if (page.status !== 200) continue;
    const parsed = sync.parseItems(page.text);
    if (parsed && parsed.items && parsed.items.length) {
      const hit = parsed.items.find(i => String(i.vendorCode || i.sku || '').toUpperCase() === q.toUpperCase()) || parsed.items[0];
      if (hit && hit.url) return host + (String(hit.url).startsWith('/') ? hit.url : '/' + hit.url);
    }
    // ссылка на карточку в разметке результатов
    for (const m of page.text.matchAll(/href="(\/catalog\/[^"?#]+\/)"/g)) {
      if (slug && m[1].toLowerCase().includes(slug.toLowerCase().replace(/ /g, '_'))) return host + m[1];
    }
  }
  return null;
}

// Один товар: вердикты по его «пропавшим» размерам.
async function resolveProduct(host, jar, req) {
  const out = { verdicts: new Map(), missing: [], failed: null, via: null };
  let page = null;
  try { page = await getWithRetry(req.sourceUrl, jar); } catch (e) { out.failed = String(e.message).slice(0, 80); return out; }

  if (page.status === 200) {
    const map = variantsMap(page.text);
    if (!map) {
      // Кабинеты отдают свою страницу «товар не найден» с кодом 200. Отличаем её от поломки разбора:
      // если на странице нет ни названия товара, ни артикула — товара больше нет, ищем по артикулу.
      const text = String(page.text);
      const title = String(req.name || '').replace(/\s+/g, ' ').trim();
      const looksLikeProduct = (title && text.toLowerCase().includes(title.toLowerCase())) ||
        (req.sku && text.toLowerCase().includes(String(req.sku).toLowerCase()));
      if (!looksLikeProduct) {
        const found = await findByArticle(host, jar, req.sku, req.sourceUrl);
        if (!found) { out.via = 'missing:none'; out.missing.push(...req.variants); return out; }
        let again;
        try { again = await get(found, jar); } catch (e) { out.failed = 'поиск: ' + String(e.message).slice(0, 60); return out; }
        const map2 = again.status === 200 ? variantsMap(again.text) : null;
        if (!map2) { out.failed = 'карточка-дубль без таблицы'; return out; }
        out.via = 'search';
        for (const v of req.variants) {
          const hit = map2.get(String(v.variantId));
          if (hit) out.verdicts.set(String(v.variantId), { qty: hit.qty, canBuy: hit.canBuy, via: 'search' });
          else out.missing.push(v);
        }
        return out;
      }
      out.failed = 'карточка без таблицы размеров';
      return out;
    }
    out.via = 'card';
    for (const v of req.variants) {
      const hit = map.get(String(v.variantId));
      if (hit) out.verdicts.set(String(v.variantId), { qty: hit.qty, canBuy: hit.canBuy, via: 'card' });
      else out.missing.push(v);           // карточка открылась, размера в ней нет → заказать нельзя
    }
    return out;
  }

  // Редирект на форму входа или на главную — это истёкшая сессия кабинета, а не отсутствие товара.
  if (page.status === 302 || page.status === 301 || page.status === 303) {
    const where = String(page.url || '');
    if (/login|auth|\/personal|^https:\/\/[^/]+\/?$/.test(where.replace(/^https:\/\/[^/]+/, ''))) {
      out.failed = 'сессия кабинета истекла'; return out; // → «Наличие уточняется», повторим в следующем цикле
    }
  }
  if (page.status === 404 || page.status === 410) {
    const found = await findByArticle(host, jar, req.sku, req.sourceUrl);
    if (!found) { out.via = 'search:none'; out.missing.push(...req.variants); return out; } // товара больше нет
    let again;
    try { again = await get(found, jar); } catch (e) { out.failed = String(e.message).slice(0, 80); return out; }
    if (again.status !== 200) {
      // 5xx, 403, лимит частоты — не факт отсутствия: оставляем «Наличие уточняется» и повторим.
      out.failed = 'карточка-дубль HTTP ' + again.status; return out;
    }
    const map = variantsMap(again.text);
    if (!map) { out.failed = 'карточка-дубль без таблицы'; return out; }
    out.via = 'search';
    for (const v of req.variants) {
      const hit = map.get(String(v.variantId));
      if (hit) out.verdicts.set(String(v.variantId), { qty: hit.qty, canBuy: hit.canBuy, via: 'search' });
      else out.missing.push(v);
    }
    return out;
  }

  out.failed = 'HTTP ' + page.status;
  return out;
}

// Пакетная сверка: needs = Map host → [{productId, sourceUrl, sku, variants:[{variantId,size}]}]
async function reconcile({ needs, creds, log = () => {}, pause = 1200 }) {
  const report = { at: new Date().toISOString(), hosts: {}, verdicts: new Map(), missing: new Set(), failed: new Set() };
  for (const [hostname, requests] of needs) {
    if (!requests.length) continue;
    const host = 'https://' + hostname;
    let session;
    try { session = await login(host, creds); } catch (e) { report.hosts[hostname] = { error: String(e.message).slice(0, 80) }; continue; }
    if (!session.ok) { report.hosts[hostname] = { error: 'кабинет не принял вход' }; continue; }
    const stat = { products: 0, verdicts: 0, missing: 0, failed: 0, via: {} };
    for (const req of requests.slice(0, MAX_PRODUCTS)) {
      const one = await resolveProduct(host, session.jar, req);
      if (one.failed) stat.reasons = { ...(stat.reasons || {}), [one.failed]: ((stat.reasons || {})[one.failed] || 0) + 1 };
      stat.products++;
      if (one.failed) stat.failed += 1;
      stat.via[one.via || 'failed'] = (stat.via[one.via || 'failed'] || 0) + 1;
      for (const [id, v] of one.verdicts) { report.verdicts.set(id, { ...v, host: hostname }); stat.verdicts++; }
      for (const v of one.missing) { report.missing.add(String(v.variantId)); stat.missing++; }
      if (one.failed) for (const v of req.variants) report.failed.add(String(v.variantId));
      await new Promise(r => setTimeout(r, pause));
    }
    report.hosts[hostname] = stat;
    log('[stock-resolve] ' + hostname + ': ' + JSON.stringify(stat));
  }
  return report;
}

module.exports = { reconcile, resolveProduct, variantsMap, slugOf, MAX_PRODUCTS };
