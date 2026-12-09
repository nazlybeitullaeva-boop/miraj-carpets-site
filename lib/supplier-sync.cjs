'use strict';
// Автоматическая синхронизация остатков с кабинетами поставщиков — без ручных действий.
//
// Почему в приложении, а не отдельным таймером: сервис уже работает под пользователем kilim,
// у которого есть доступ к /opt/kilim/.env с SUPPLIER_LOGIN/SUPPLIER_PASSWORD. Отдельный таймер
// потребовал бы root-прав, а значит ещё одного ручного шага владельца.
//
// Принципы:
//  • количество берём только то, что поставщик реально отдал (inStock); нет числа — статус «уточняется»;
//  • любая ошибка входа/сети не превращается в «нет в наличии»: пишем unknown и последнее подтверждение;
//  • запись атомарная: сначала весь снимок в памяти, потом одна транзакция в PostgreSQL;
//  • сайт, карточки, корзина, CRM, ассистент и бот читают одно и то же — таблицу mirazh_stock_variants.

const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const HOSTS = ['https://carpet.msk.ru', 'https://kovry-opt.ru'];
const COUNTRY_SLUGS = { 'carpet.msk.ru': ['turtsiya'], 'kovry-opt.ru': ['turtsiya', 'iran', 'kitay'] };
const UA = 'Mozilla/5.0 (compatible; KILIM-stock-sync/1.0; +https://kilim.site)';

const env = k => String(process.env[k] || '').trim();

function credentials() {
  const login = env('SUPPLIER_LOGIN');
  const password = env('SUPPLIER_PASSWORD');
  return login && password ? { login, password, user: env('SUPPLIER_LOGIN_SECONDARY') || null, password2: env('SUPPLIER_PASSWORD_SECONDARY') || null } : null;
}

// Скрипт поставщика содержит JS-объект (items: [...]). Разбираем его в песочнице без доступа
// к process/require: это данные, а не исполняемый код приложения.
function parseJsObject(text) {
  const ctx = Object.create(null);
  vm.createContext(ctx);
  return vm.runInContext('(' + text + ')', ctx, { timeout: 3000 });
}

function extractBlock(js, key) {
  const m = new RegExp('\\b' + key + '\\s*:\\s*').exec(js);
  if (!m) return null;
  let depth = 0, start = -1, inStr = null, esc = false;
  for (let i = m.index + m[0].length; i < js.length; i++) {
    const ch = js[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '[' || ch === '{') { if (start < 0) start = i; depth++; continue; }
    if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0 && start >= 0) return js.slice(start, i + 1);
    }
  }
  return null;
}

function parseItems(html) {
  const scripts = [...String(html).matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
  for (const js of scripts) {
    if (!/items\s*:\s*\[/.test(js)) continue;
    for (const key of ['items', 'skuProps', 'pagination']) {
      const block = extractBlock(js, key);
      if (!block) continue;
      let value;
      try { value = parseJsObject(block); } catch { continue; }
      if (key === 'items' && Array.isArray(value)) return { items: value, skuProps: null, pagination: null, js };
      if (key === 'items') return { items: value.items || [], skuProps: value.skuProps || null, pagination: value.pagination || null, js };
    }
  }
  return null;
}

// Один вариант: id, размер, форма, фактическое количество единиц (или null, если поставщик не сообщил).
function variantsOf(item, skuProps, hostPrefix) {
  const propdefs = {};
  for (const arr of Object.values(skuProps || {})) for (const p of arr || []) propdefs[String(p.ID)] = p;
  const out = [];
  const productId = hostPrefix + '-' + String(item.id);
  for (const variant of Object.values(item.products || {})) {
    const values = {};
    for (const [k, v] of Object.entries(variant.tree || {})) {
      const def = propdefs[k.replace('PROP_', '')] || {};
      values[def.CODE || k] = (def.VALUES || {})[String(v)]?.NAME || String(v);
    }
    const rawQty = variant.inStock;
    let qty = null;
    if (rawQty !== null && rawQty !== undefined && rawQty !== '') {
      const n = Number(String(rawQty).replace(/[^\d.-]/g, ''));
      qty = Number.isFinite(n) ? Math.trunc(n) : null;
    }
    out.push({
      variantId: String(variant.id),
      productId,
      name: String(item.name || ''),
      size: String(values.RAZMER || values.SIZE || variant.name || ''),
      qty
    });
  }
  return out;
}

async function fetchText(url, options) {
  const res = await fetch(url, { ...options, redirect: 'follow', headers: { 'user-agent': UA, ...(options && options.headers) } });
  const text = await res.text();
  return { status: res.status, text, url: res.url || url };
}

// Обход каталога: страницы коллекций + нумерация PAGEN_1. Возвращает все найденные варианты.
async function readSupplier(host, creds, { limit = 0, pause = 250 } = {}) {
  const hostname = new URL(host).hostname;
  const login = creds.user && hostname.includes('carpet.msk') ? creds.login : creds.login;
  const password = creds.password;
  const authBody = new URLSearchParams({ AUTH_FORM: 'Y', TYPE: 'AUTH', USER_LOGIN: login, USER_PASSWORD: password });
  const first = await fetchText(host + '/catalog/', { method: 'POST', body: authBody, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const diag = { host: hostname, authStatus: first.status, authPage: first.text.length, needPassword: /name="USER_PASSWORD"/.test(first.text), pages: 0, links: 0, itemsBlocks: 0, sampleUrl: null };
  if (diag.needPassword) { diag.reason = 'кабинет вернул форму входа (логин/пароль не приняты)'; return { host: hostname, variants: [], diag }; }
  const cookies = (first.headers && first.headers.get && first.headers.get('set-cookie')) || '';
  const queue = (COUNTRY_SLUGS[hostname] || ['turtsiya']).map(c => host + '/catalog/' + c + '/');
  const seen = new Set();
  const variants = [];
  let pages = 0;
  while (queue.length) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    let page;
    try { page = await fetchText(url, { headers: cookies ? { cookie: cookies } : {} }); }
    catch { continue; }
    if (page.status !== 200 || /name="USER_PASSWORD"/.test(page.text)) continue;
    pages++;
    for (const m of page.text.matchAll(/href="(\/catalog\/[^"?#]+)"/g)) {
      const link = host + m[1];
      if (!seen.has(link) && /^\/catalog\/[^/]+\/(?:[^/]+\/)?$/.test(m[1])) queue.push(link);
    }
    const parsed = parseItems(page.text);
    if (parsed) {
      diag.itemsBlocks++;
      if (!diag.sampleUrl) diag.sampleUrl = url;
      const pagesTotal = Number(parsed.pagination && parsed.pagination.totalRecords) || 0;
      for (let n = 2; n <= 1 + Math.floor(pagesTotal / 100); n++) {
        const link = url.split('?')[0] + '?PAGEN_1=' + n;
        if (!seen.has(link)) queue.push(link);
      }
      const prefix = hostname.split('.')[0];
      for (const item of parsed.items) variants.push(...variantsOf(item, parsed.skuProps, prefix));
      if (limit && variants.length >= limit) break;
    }
    diag.links = queue.length;
    if (pause) await new Promise(r => setTimeout(r, pause));
  }
  diag.pages = pages;
  return { host: hostname, variants, pages, diag };
}

// Сверка: подтверждённые статусы пишем в каталог и в базу, невиданные — «уточняется».
function applyToCatalog(catalog, byHost, checkedAt) {
  const STATUS_IN = 'В наличии у поставщика';
  const STATUS_OUT = 'Нет в наличии';
  const STATUS_UNKNOWN = 'Наличие уточняется';
  let confirmed = 0, unverified = 0;
  for (const product of catalog) {
    const host = String(product.supplier || '');
    const live = byHost[host];
    if (!live) continue;
    for (const size of product.sizes || []) {
      const id = String(size.supplierVariantId || '');
      const hit = id ? live.get(id) : null;
      if (!hit || hit.qty === null || hit.qty === undefined) {
        size.stockStatus = STATUS_UNKNOWN;
        delete size.stockQty;
        size.stockCheckedAt = checkedAt;
        unverified++;
        continue;
      }
      size.stockStatus = hit.qty <= 0 ? STATUS_OUT : STATUS_IN;
      size.stockQty = hit.qty;
      size.stockCheckedAt = checkedAt;
      confirmed++;
    }
  }
  return { confirmed, unverified };
}

async function syncCatalog({ appDir, catalog, liveByHost, checkedAt }) {
  const file = path.join(appDir, 'data', 'catalog.json');
  const stats = applyToCatalog(catalog, liveByHost, checkedAt);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(catalog, null, 1));
  fs.renameSync(tmp, file);
  return stats;
}

async function snapshotForDb(catalog) {
  const inv = require('./inventory.cjs');
  return inv.snapshotOf(catalog, { source: 'supplier-sync' });
}

// Полный цикл: вход в оба кабинета → чтение → каталог → база. Возвращает отчёт для лога/CRM.
async function run({ appDir = path.resolve(__dirname, '..'), pool, apply = true } = {}) {
  const creds = credentials();
  if (!creds) return { ok: false, skipped: 'нет SUPPLIER_LOGIN/SUPPLIER_PASSWORD' };
  const checkedAt = new Date().toISOString();
  const report = { ok: true, checkedAt, suppliers: [], confirmed: 0, unverified: 0 };
  const liveByHost = {};
  for (const host of HOSTS) {
    try {
      const res = await readSupplier(host, creds);
      if (!res.variants.length) {
        report.suppliers.push({ host: res.host, ok: false, reason: (res.diag && res.diag.reason) || 'кабинет вернул 0 вариантов', diag: res.diag });
        report.ok = false;
        continue;
      }
      const map = new Map(res.variants.map(v => [v.variantId, v]));
      liveByHost[res.host] = map;
      report.suppliers.push({ host: res.host, ok: true, pages: res.pages, variants: res.variants.length, withQty: res.variants.filter(v => v.qty !== null).length, diag: res.diag });
    } catch (e) {
      report.suppliers.push({ host, ok: false, reason: String(e && e.message || e).slice(0, 200) });
      report.ok = false;
    }
  }
  if (!Object.keys(liveByHost).length) return { ...report, ok: false, reason: 'ни один кабинет не ответил — остатки не изменялись' };
  const catalog = JSON.parse(fs.readFileSync(path.join(appDir, 'data', 'catalog.json'), 'utf8'));
  const stats = apply ? await syncCatalog({ appDir, catalog, liveByHost, checkedAt }) : { confirmed: 0, unverified: 0 };
  report.confirmed = stats.confirmed;
  report.unverified = stats.unverified;
  if (apply && pool) {
    try {
      const variants = await snapshotForDb(catalog);
      const inv = require('./inventory.cjs');
      const events = require('./events.cjs');
      const res = await inv.applySnapshot(pool, variants, { source: 'supplier-sync', emit: (k, d) => events.emit(pool, k, d) });
      report.applied = res.skipped ? 0 : res.applied;
      report.restocked = res.stats && res.stats.restocked;
      report.outOfStock = res.stats && res.stats.outOfStock;
    } catch (e) {
      report.dbError = String(e && e.message || e).slice(0, 200);
      report.ok = false;
    }
  }
  return report;
}

// Планировщик: первый прогон через минуту после старта, далее каждые STOCK_SYNC_HOURS (по умолчанию 6 ч).
function start({ appDir, getPool, hours = Number(process.env.STOCK_SYNC_HOURS || 6), log = console.log } = {}) {
  if (!credentials()) { log('[stock-sync] пропуск: нет SUPPLIER_LOGIN/SUPPLIER_PASSWORD'); return null; }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const pool = getPool ? await getPool() : null;
      const report = await run({ appDir, pool, apply: true });
      log('[stock-sync] ' + JSON.stringify(report));
      try {
        if (pool && typeof log === 'function') await require('./events.cjs').emit(pool, 'stock.sync', report);
      } catch {}
    } catch (e) {
      log('[stock-sync] ошибка: ' + (e && e.message));
    } finally { running = false; }
  };
  const first = setTimeout(tick, 60 * 1000);
  const every = setInterval(tick, Math.max(1, hours) * 3600 * 1000);
  if (first.unref) first.unref();
  if (every.unref) every.unref();
  return { tick, stop: () => { clearTimeout(first); clearInterval(every); } };
}

module.exports = { credentials, parseItems, extractBlock, variantsOf, readSupplier, applyToCatalog, run, start, HOSTS };
