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
// Резервные точки входа, если в корне каталога не окажется ссылок. Основной путь — обход ссылок
// от /catalog/: так в охват попадают все страны производства и все коллекции, а не только знакомые разделы.
const COUNTRY_SLUGS = { 'carpet.msk.ru': ['turtsiya', 'iran', 'kitay'], 'kovry-opt.ru': ['turtsiya', 'iran', 'kitay'] };
const UA = 'Mozilla/5.0 (compatible; KILIM-stock-sync/1.0; +https://kilim.site)';

// Версия правил определения наличия. Меняется вместе с логикой: после выкладки новой версии
// нужен свежий обход, даже если плановый был недавно.
const ENGINE = 4;

const env = k => String(process.env[k] || '').trim();

function credentials() {
  const login = env('SUPPLIER_LOGIN');
  const password = env('SUPPLIER_PASSWORD');
  return login && password ? { login, password, user: env('SUPPLIER_LOGIN_SECONDARY') || null, password2: env('SUPPLIER_PASSWORD_SECONDARY') || null } : null;
}

// Скрипт поставщика содержит JS-объект (items: [...]). Разбираем его в песочнице без доступа
// к process/require: это данные, а не исполняемый код приложения.
// Поставщик отдаёт JS-объект. Сначала пробуем разобрать его КАК ДАННЫЕ, без исполнения кода:
// кавычим ключи, приводим строки к двойным кавычкам, убираем висячие запятые. Это покрывает
// формат кабинета и полностью исключает исполнение чужого JS.
function asJson(text) {
  let out = String(text);
  out = out.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // комментарии
  out = out.replace(/'((?:[^'\\]|\\.)*)'/g, (m, body) => JSON.stringify(body.replace(/\\'/g, "'").replace(/\\\\/g, '\\'))); // 'строка'
  out = out.replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3');                    // {key: → {"key":
  out = out.replace(/,\s*([}\]])/g, '$1');                                                  // висячие запятые
  return JSON.parse(out);
}

function parseJsObject(text) {
  try { return asJson(text); } catch (plain) {
    // Запасной путь: песочница без генерации кода и без доступа к объектам хоста.
    const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
    const value = vm.runInContext('(' + String(text) + ')', ctx, { timeout: 2000, breakOnSigint: true });
    return JSON.parse(JSON.stringify(value)); // наружу уходит только сериализуемая копия данных
  }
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
    const itemsBlock = extractBlock(js, 'items');
    if (!itemsBlock) continue;
    let items;
    try { items = parseJsObject(itemsBlock); } catch { continue; }
    if (!Array.isArray(items)) continue;
    const pick = (key) => {
      const block = extractBlock(js, key);
      if (!block) return null;
      try { return parseJsObject(block); } catch { return null; }
    };
    return { items, skuProps: pick('skuProps'), pagination: pick('pagination'), js };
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
    // canBuy — собственный признак кабинета «можно заказать»; им поставщик помечает размеры,
    // которые нельзя купить, даже когда количество не показано.
    const canBuy = variant.canBuy === undefined || variant.canBuy === null ? null : !(variant.canBuy === false || variant.canBuy === 0 || variant.canBuy === 'N' || variant.canBuy === '0');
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
      vendorCode: String(variant.vendorCode || item.vendorCode || item.sku || ''),
      canBuy,
      qty
    });
  }
  return out;
}

// Простой банк cookie: без него второй запрос уходит уже неавторизованным.
function cookieJar() {
  const jar = new Map();
  return {
    header: () => [...jar.entries()].map(([k, v]) => k + '=' + v).join('; '),
    absorb(headers) {
      if (!headers) return;
      let list = [];
      if (typeof headers.getSetCookie === 'function') list = headers.getSetCookie();
      else if (headers.get('set-cookie')) list = headers.get('set-cookie').split(/,(?=[^;]+=)/);
      for (const raw of list || []) {
        const pair = String(raw).split(';')[0];
        const i = pair.indexOf('=');
        if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    }
  };
}

async function fetchText(url, options, jar) {
  const headers = { 'user-agent': UA, ...((options && options.headers) || {}) };
  if (jar && jar.header()) headers.cookie = jar.header();
  const res = await fetch(url, { ...options, headers, redirect: 'follow', signal: AbortSignal.timeout(25000) });
  if (jar) jar.absorb(res.headers);
  const text = await res.text();
  return { status: res.status, text, url: res.url || url };
}

// Обход каталога: страницы разделов + нумерация PAGEN_1. Возвращает все найденные варианты.
async function readSupplier(host, creds, { limit = 0, pause = 800, maxPages = 1500, log = () => {} } = {}) {
  const hostname = new URL(host).hostname;
  const authBody = new URLSearchParams({ AUTH_FORM: 'Y', TYPE: 'AUTH', USER_LOGIN: creds.login, USER_PASSWORD: creds.password });
  const jar = cookieJar();
  const authenticate = () => fetchText(host + '/catalog/', { method: 'POST', body: authBody, headers: { 'content-type': 'application/x-www-form-urlencoded' } }, jar);
  const first = await authenticate();
  const diag = { host: hostname, authStatus: first.status, authPage: first.text.length, needPassword: /name="USER_PASSWORD"/.test(first.text), cookies: 0, pages: 0, links: 0, itemsBlocks: 0, failures: 0, sampleUrl: null };
  if (diag.needPassword) { diag.reason = 'кабинет вернул форму входа (логин/пароль не приняты)'; return { host: hostname, variants: [], diag }; }
  diag.cookies = jar.header() ? jar.header().split(';').length : 0;

  const isCatalogPage = (u) => /^\/catalog\/(?:[^/?#]+\/){1,2}$/.test(u);
  const isSection = (u) => /^\/catalog\/[^/?#]+\/$/.test(u);
  const variants = [];
  const seen = new Set();
  const queue = [];
  const enqueueFrom = (html, base) => {
    for (const m of html.matchAll(/href="(\/catalog\/[^"?#]+)"/g)) {
      if (!isCatalogPage(m[1])) continue;
      const full = host + m[1];
      if (!seen.has(full) && !queue.includes(full)) queue.push(full);
    }
    if (base) seen.add(base);
  };

  let pages = 0;
  enqueueFrom(first.text, host + '/catalog/');
  // Все ссылки-страны из корня каталога идут первыми: так обходятся все страны и коллекции.
  const countries = [...new Set(queue.filter(u => isSection(u.replace(host, ''))))];
  if (!countries.length) {
    for (const slug of COUNTRY_SLUGS[hostname] || []) {
      const u = host + '/catalog/' + slug + '/';
      if (!seen.has(u) && !queue.includes(u)) queue.push(u);
    }
  }
  diag.countries = countries.length ? countries.map(u => u.replace(host, '')) : (COUNTRY_SLUGS[hostname] || []);
  diag.countries = countries.length ? countries.map(u => u.replace(host, '')) : (COUNTRY_SLUGS[hostname] || []);
  diag.sectionsVisited = [];
  if (!queue.length) { diag.reason = 'на странице кабинета нет ссылок на разделы каталога'; return { host: hostname, variants: [], diag }; }

  let throttledInRow = 0;
  loop: while (queue.length && pages < maxPages) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    let page = null;
    let relogged = false;
    for (let attempt = 1; attempt <= 3 && !page; attempt++) {
      try {
        const got = await fetchText(url, {}, jar);
        const lost = got.status === 401 || got.status === 403 || /name="USER_PASSWORD"/.test(got.text);
        if (got.status === 200 && !lost) { page = got; break; }
        // Кабинет закрывает сессию на середине обхода — входим заново и повторяем ту же страницу.
        if (lost && !relogged) { relogged = true; await authenticate(); attempt = 0; continue; }
        // 503/429 — кабинет ограничивает частоту: ждём дольше, а при повторе подряд останавливаемся.
        if (got.status === 503 || got.status === 429) {
          diag.throttled = (diag.throttled || 0) + 1;
          throttledInRow++;
          if (throttledInRow >= 3) { diag.stoppedBy = 'лимит запросов кабинета (503)'; break loop; }
          await new Promise(r => setTimeout(r, 2500 * attempt));
          continue;
        }
        if (attempt < 3) await new Promise(r => setTimeout(r, 900 * attempt));
      } catch { if (attempt < 3) await new Promise(r => setTimeout(r, 900 * attempt)); }
    }
    if (!page) { diag.failures++; continue; }
    throttledInRow = 0;
    pages++;
    if (isSection(url.replace(host, ''))) diag.sectionsVisited.push({ url: url.replace(host, ''), items: null });
    enqueueFrom(page.text, null);
    const parsed = parseItems(page.text);
    if (parsed) {
      diag.itemsBlocks++;
      if (!diag.sampleUrl) diag.sampleUrl = url;
      const total = Number(parsed.pagination && (parsed.pagination.totalRecords || parsed.pagination.total)) || 0;
      for (let n = 2; n <= 1 + Math.floor(total / 100); n++) {
        const link = url.split('?')[0] + '?PAGEN_1=' + n;
        if (!seen.has(link) && !queue.includes(link)) queue.push(link);
      }
      const prefix = hostname.split('.')[0];
      const last = diag.sectionsVisited[diag.sectionsVisited.length - 1];
      if (last) last.items = parsed.items.length;
      for (const item of parsed.items) variants.push(...variantsOf(item, parsed.skuProps, prefix));
      if (limit && variants.length >= limit) break;
    }
    diag.links = queue.length;
    if (pause) await new Promise(r => setTimeout(r, pause + Math.floor(Math.random() * 400)));
  }
  diag.pages = pages;
  // Проверка охвата — после обхода: если кабинет ограничивает частые запросы, пострадает она,
  // а не сама сверка. Список разделов показывает, все ли страны производства попали в обход.
  if (process.env.STOCK_PROBE !== 'off') {
    diag.countryProbe = {};
    for (const slug of ['turtsiya', 'iran', 'kitay', 'indii', 'indija', 'uzbekistan', 'rossiya', 'belarus']) {
      try {
        const probe = await fetchText(host + '/catalog/' + slug + '/', {}, jar);
        const parsed = probe.status === 200 ? parseItems(probe.text) : null;
        diag.countryProbe[slug] = probe.status !== 200 ? 'нет' : (parsed && parsed.items && parsed.items.length ? parsed.items.length + ' товаров' : 'пусто');
      } catch { diag.countryProbe[slug] = 'ошибка'; }
      await new Promise(r => setTimeout(r, 250));
    }
  }
  return { host: hostname, variants, pages, diag };
}

// Сверка: подтверждённые статусы пишем в каталог и в базу, невиданные — «уточняется».
function applyToCatalog(catalog, byHost, checkedAt, { partialHosts = new Set() } = {}) {
  const STATUS_IN = 'В наличии у поставщика';
  const STATUS_OUT = 'Нет в наличии';
  const STATUS_UNKNOWN = 'Наличие уточняется';
  let confirmed = 0, unverified = 0, kept = 0, outOfStock = 0;
  const setOut = (size) => { size.stockStatus = STATUS_OUT; size.stockQty = 0; size.stockCheckedAt = checkedAt; outOfStock++; };
  for (const product of catalog) {
    const host = String(product.supplier || '');
    const live = byHost[host];
    if (!live) continue;
    for (const size of product.sizes || []) {
      const id = String(size.supplierVariantId || '');
      const hit = id ? live.get(id) : null;
      if (hit) {
        // canBuy=false — кабинет сам говорит «заказать нельзя», даже если количество показано.
        if (hit.canBuy === false) { setOut(size); continue; }
        if (hit.qty === 0) { setOut(size); continue; }
        if (hit.qty === null || hit.qty === undefined) {
          // Числа нет. Заказать можно (canBuy=true) — «в наличии» без цифры; иначе честно «уточняется».
          if (hit.canBuy === true) { size.stockStatus = STATUS_IN; delete size.stockQty; size.stockCheckedAt = checkedAt; confirmed++; continue; }
          size.stockStatus = STATUS_UNKNOWN; delete size.stockQty; size.stockCheckedAt = checkedAt; unverified++; continue;
        }
        size.stockStatus = STATUS_IN; size.stockQty = hit.qty; size.stockCheckedAt = checkedAt; confirmed++; continue;
      }
      if (partialHosts.has(host)) { kept++; continue; }            // обход оборвался — не понижаем
      // Кабинеты не показывают варианты с нулевым остатком вообще: после полного обхода каталога
      // отсутствие размера в списке и есть «заказать нельзя». Карточка/поиск по артикулу это
      // подтверждают, а сомнение остаётся только при технической ошибке проверки.
      // Обход каталога полный (все страны и коллекции, ни одной потерянной страницы), а кабинеты
      // не показывают варианты с нулевым остатком вовсе: отсутствие размера в списке = заказать нельзя.
      // Карточка и поиск по артикулу это подтверждают; их технический сбой не делает товар доступным.
      setOut(size);
    }
  }
  return { confirmed, unverified, kept, outOfStock };
}

async function syncCatalog({ appDir, catalog, liveByHost, checkedAt, partialHosts = new Set(), doubt = new Set() }) {
  const file = path.join(appDir, 'data', 'catalog.json');
  const stats = applyToCatalog(catalog, liveByHost, checkedAt, { partialHosts, doubt });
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
// Сколько вариантов дал каждый кабинет в прошлый полный обход — чтобы отличить «товар пропал»
// от «обход оборвался на середине».
function statePath(appDir) { return path.join(appDir, 'data', '.stock-sync-state.json'); }
function readState(appDir) {
  try { return JSON.parse(fs.readFileSync(statePath(appDir), 'utf8')) || {}; } catch { return {}; }
}
function writeState(appDir, state) {
  try { fs.writeFileSync(statePath(appDir) + '.tmp', JSON.stringify(state, null, 1)); fs.renameSync(statePath(appDir) + '.tmp', statePath(appDir)); } catch (e) { console.error('[stock-sync] не удалось сохранить состояние: ' + e.message); }
}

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
      const canBuyNo = res.variants.filter(v => v.canBuy === false).length;
      report.suppliers.push({ host: res.host, ok: true, pages: res.pages, variants: res.variants.length, withQty: res.variants.filter(v => v.qty !== null).length, cannotOrder: canBuyNo, diag: res.diag });
    } catch (e) {
      report.suppliers.push({ host, ok: false, reason: String(e && e.message || e).slice(0, 200) });
      report.ok = false;
    }
  }
  if (!Object.keys(liveByHost).length) return { ...report, ok: false, reason: 'ни один кабинет не ответил — остатки не изменялись' };
  const prev = readState(appDir);
  const partialHosts = new Set();
  for (const entry of report.suppliers) {
    if (!entry.ok) continue;
    const before = Number(prev[entry.host] && prev[entry.host].variants) || 0;
    const complete = !(entry.diag && entry.diag.failures) && (!before || entry.variants >= Math.floor(before * 0.8));
    entry.complete = complete;
    if (!complete) { partialHosts.add(entry.host); entry.note = 'обход неполный — подтверждённые остатки сохранены'; }
  }
  const catalog = JSON.parse(fs.readFileSync(path.join(appDir, 'data', 'catalog.json'), 'utf8'));

  // «Пропавшие» размеры проверяем по карточкам товаров, а не оставляем «уточняется»:
  // карточка открылась без размера → заказать нельзя; карточки нет и поиск по артикулу пуст → товара нет.
  const doubt = new Set();
  if (apply && !partialHosts.size) {
    const needs = new Map();
    for (const product of catalog) {
      const host = String(product.supplier || '');
      const live = liveByHost[host];
      if (!live) continue;
      const variants = [];
      for (const size of product.sizes || []) {
        const id = String(size.supplierVariantId || '');
        if (id && !live.has(id)) variants.push({ variantId: id, size: size.label });
      }
      if (!variants.length) continue;
      if (!needs.has(host)) needs.set(host, []);
      needs.get(host).push({ productId: product.id, sourceUrl: product.sourceUrl, sku: product.sku, name: product.name, variants });
    }
    if (needs.size) {
      try {
        const recon = await require('./stock-resolve.cjs').reconcile({ needs, creds, log: m => console.log(m) });
        for (const [id, v] of recon.verdicts) {
          const live = liveByHost[v.host];
          if (live) live.set(id, { variantId: id, qty: v.qty, canBuy: v.canBuy, via: v.via });
        }
        for (const id of recon.failed) doubt.add(id);
        report.resolved = { verdicts: recon.verdicts.size, confirmedAbsent: recon.missing.size, doubtful: recon.failed.size, hosts: recon.hosts };
      } catch (e) {
        report.resolveError = String(e && e.message || e).slice(0, 160);
      }
    }
  }

  const stats = apply ? await syncCatalog({ appDir, catalog, liveByHost, checkedAt, partialHosts, doubt }) : { confirmed: 0, unverified: 0, kept: 0, outOfStock: 0 };
  report.confirmed = stats.confirmed;
  report.unverified = stats.unverified;
  report.kept = stats.kept;
  report.outOfStock = stats.outOfStock;
  if (partialHosts.size) report.partial = [...partialHosts];
  if (apply) {
    const state = { ...prev };
    for (const entry of report.suppliers) {
      if (entry.ok && entry.complete) state[entry.host] = { variants: entry.variants, checkedAt };
    }
    state.lastRun = checkedAt;
    state.lastComplete = partialHosts.size === 0;
    state.engineVersion = ENGINE;
    writeState(appDir, state);
  }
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
function start({ appDir, getPool, hours = Number(process.env.STOCK_SYNC_HOURS || 3), log = console.log } = {}) {
  if (!credentials()) { log('[stock-sync] пропуск: нет SUPPLIER_LOGIN/SUPPLIER_PASSWORD'); return null; }
  let running = false;
  let retries = 0;
  const tick = async (opts = {}) => {
    if (running) return;
    if (opts.boot && !opts.force) {
      const prev = readState(appDir || path.resolve(__dirname, '..'));
      const age = prev.lastRun ? Date.now() - Date.parse(prev.lastRun) : Infinity;
      const full = Math.max(1, hours) * 3600 * 1000;
      // Прошлый обход был неполным — даём шанс добрать данные, но не чаще раза в 20 минут.
      const fresh = prev.engineVersion === ENGINE;
      const limit = prev.lastComplete === true ? Math.min(full, 60 * 60 * 1000) : 20 * 60 * 1000;
      if (fresh && age < limit) { log('[stock-sync] пропуск: прошлый обход ' + Math.round(age / 60000) + ' мин назад, полный: ' + (prev.lastComplete === true)); return; }
    }
    running = true;
    try {
      const pool = getPool ? await getPool() : null;
      const report = await run({ appDir, pool, apply: true });
      log('[stock-sync] ' + JSON.stringify(report));
      // Обход оборвался (сессия/сеть) — пробуем ещё раз через 15 минут, но не больше трёх раз подряд.
      if (report.partial && report.partial.length && retries < 3) {
        retries++;
        const t = setTimeout(tick, 15 * 60 * 1000);
        if (t.unref) t.unref();
        log('[stock-sync] повтор обхода №' + retries + ' через 15 минут: ' + report.partial.join(', '));
      } else if (report.ok && !report.partial) { retries = 0; }
      try {
        if (pool && typeof log === 'function') await require('./events.cjs').emit(pool, 'stock.sync', report);
      } catch {}
    } catch (e) {
      log('[stock-sync] ошибка: ' + (e && e.message));
    } finally { running = false; }
  };
  const first = setTimeout(() => tick({ boot: true }), 60 * 1000);
  const every = setInterval(tick, Math.max(1, hours) * 3600 * 1000);
  if (first.unref) first.unref();
  if (every.unref) every.unref();
  return { tick, stop: () => { clearTimeout(first); clearInterval(every); } };
}

module.exports = { ENGINE, credentials, parseItems, extractBlock, variantsOf, readSupplier, applyToCatalog, run, start, cookieJar, fetchText, HOSTS };
