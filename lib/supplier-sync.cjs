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
const ENGINE = 5;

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
// Закупочная цена из ленты кабинета, если поставщик её отдаёт. Нет цены — null, а не ноль:
// «цена неизвестна» и «цена 0» — разные вещи, и второе ломало бы маржу.
function priceOf(item, variant) {
  const candidates = [
    variant && variant.price, variant && variant.PRICE, variant && variant.basePrice, variant && variant.BASE_PRICE,
    item && item.price, item && item.PRICE, item && item.basePrice, item && item.BASE_PRICE,
    item && item.properties && (item.properties.PRICE || item.properties.CENA),
    item && item.props && (item.props.PRICE || item.props.CENA)
  ];
  for (const c of candidates) {
    if (c === null || c === undefined || c === '') continue;
    const n = Number(String(c).replace(/[^\d.,-]/g, '').replace(',', '.'));
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  return null;
}

// Страна производства из адреса раздела кабинета: нужна для карточки новой коллекции.
const COUNTRY_BY_SLUG = { turtsiya: 'Турция', iran: 'Иран', kitay: 'Китай', indii: 'Индия', indija: 'Индия', uzbekistan: 'Узбекистан', rossiya: 'Россия', belarus: 'Беларусь' };
function countryOf(item, pageUrl) {
  const props = (item && (item.properties || item.props || item.PROPERTIES)) || {};
  if (props.STRANA) return String(props.STRANA);
  const m = /\/catalog\/([^/?#]+)\//.exec(String(pageUrl || ''));
  return (m && COUNTRY_BY_SLUG[m[1]]) || '';
}

// Same units and shape codes as scripts/import_suppliers.py.
function sizeLabel(values) {
  const match = /^(\d+(?:[.,]\d+)?)\s*[xх×]\s*(\d+(?:[.,]\d+)?)\s*м?$/i.exec(String(values.RAZMER || values.SIZE || '').trim());
  if (!match) return null;
  const [w,h] = match.slice(1).map(n => Number(n.replace(',', '.')));
  if (!(w > 0 && h > 0)) return null;
  const shapes = {P:'прямоугольный', OV:'овальный', D:'ковровая дорожка', K:'круглый', KR:'круглый', KV:'квадратный'};
  let shape = shapes[values.FORMA] || String(values.FORMA || '').toLowerCase();
  if (!Object.values(shapes).includes(shape)) return null;
  if (w === h && shape === 'овальный') shape = 'круглый';
  if (w === h && shape === 'прямоугольный') shape = 'квадратный';
  return (w + 'x' + h).replaceAll('.', ',') + ' м · ' + shape;
}

// Original images are read only from the same authorized supplier item, never another model.
function originalPhotos(item, host) {
  const sources=[item?.preview,...(Array.isArray(item?.gallery)?item.gallery:[])];
  const seen=new Set(),out=[];
  for(const entry of sources){
    const src=typeof entry==='string'?entry:entry?.src||entry?.SRC;
    if(!src)continue;
    try{
      const url=new URL(src,host);
      if(url.protocol!=='https:'||url.hostname!==new URL(host).hostname||!/^\/upload\/[\w./-]+\.(jpe?g|png|webp)$/i.test(url.pathname)||seen.has(url.href))continue;
      seen.add(url.href);out.push({src:url.href,label:'Фото поставщика '+(out.length+1)});
    }catch{}
  }
  return out;
}
function recoverOriginalPhotos(catalog, feedByHost) {
  const byId=new Map();
  for(const [host,feed] of Object.entries(feedByHost||{}))for(const item of feed.products||[]){
    const key=host+':'+item.id;
    if(!byId.has(key))byId.set(key,[]);
    byId.get(key).push(...(item.photos||[]));
  }
  let added=0,products=0;
  for(const p of catalog){
    const candidates=byId.get(p.supplier+':'+p.id)||[];
    if(!candidates.length)continue;
    const existing=(p.photos||[]).filter(ph=>ph?.src&&!ph.src.includes('photo-unavailable'));
    const seen=new Set(existing.map(ph=>ph.src));let n=0;
    for(const ph of candidates)if(!seen.has(ph.src)){seen.add(ph.src);existing.push(ph);n++;}
    if(n){p.photos=existing;added+=n;products++;}
  }
  return {candidateOriginalsAdded:added,productsWithNewOriginals:products};
}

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
    const flag = String(variant.canBuy ?? '').trim();
    const canBuy = /^(false|0|n|нет)$/i.test(flag) ? false : /^(true|1|y|да)$/i.test(flag) ? true : null;
    const raw = String(variant.inStock ?? '').trim();
    const match = /^(-?\d+(?:[.,]\d+)?)\s*(?:шт\.?|pcs)?$/i.exec(raw);
    const qty = match ? Math.max(0, Math.trunc(Number(match[1].replace(',', '.')))) : null;
    if (variant.id == null || !String(variant.id).trim()) continue;
    out.push({
      variantId: String(variant.id),
      productId,
      name: String(item.name || ''),
      label: sizeLabel(values),
      size: String(values.RAZMER || values.SIZE || variant.name || ''),
      vendorCode: String(variant.vendorCode || item.vendorCode || item.sku || ''),
      canBuy,
      priceRub: priceOf(item, variant),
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
  if (diag.needPassword) { diag.reason = 'кабинет вернул форму входа (логин/пароль не приняты)'; return { host: hostname, variants: [], products: [], diag }; }
  diag.cookies = jar.header() ? jar.header().split(';').length : 0;

  const isCatalogPage = (u) => /^\/catalog\/(?:[^/?#]+\/){1,2}$/.test(u);
  const isSection = (u) => /^\/catalog\/[^/?#]+\/$/.test(u);
  const variants = [];
  const products = []; // товары ленты: по ним видно новые модели, коллекции и исчезнувшие позиции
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
  if (!queue.length) { diag.reason = 'на странице кабинета нет ссылок на разделы каталога'; return { host: hostname, variants: [], products: [], diag }; }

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
      for (let n = 2; n <= Math.ceil(total / (Number(parsed.pagination?.pageSize) > 0 ? Number(parsed.pagination.pageSize) : 100)); n++) {
        const link = url.split('?')[0] + '?PAGEN_1=' + n;
        if (!seen.has(link) && !queue.includes(link)) queue.push(link);
      }
      const prefix = hostname.split('.')[0];
      const last = diag.sectionsVisited[diag.sectionsVisited.length - 1];
      if (last) last.items = parsed.items.length;
      for (const item of parsed.items) {
        const itemVariants = variantsOf(item, parsed.skuProps, prefix);
        variants.push(...itemVariants);
        const itemUrl = String(item.url || '');
        products.push({
          supplierId: String(item.id || ''),
          id: prefix + '-' + String(item.id || ''),
          name: String(item.name || ''),
          sku: String(item.sku || item.vendorCode || ''),
          properties: (item.properties || item.props || {}),
          photos: originalPhotos(item,host),
          sourceUrl: itemUrl.startsWith('http') ? itemUrl : (itemUrl ? host + '/' + itemUrl.replace(/^\//, '') : ''),
          pageUrl: itemUrl,
          country: countryOf(item, url),
          sizes: itemVariants.map(v => ({ label: v.size, qty: v.qty, supplierVariantId: v.variantId, stockStatus: v.canBuy === false || v.qty === 0 ? 'Нет в наличии' : (v.qty === null ? 'Наличие уточняется' : 'В наличии у поставщика') }))
        });
      }
      if (limit && variants.length >= limit) break;
    }
    diag.links = queue.length;
    if (pause) await new Promise(r => setTimeout(r, pause + Math.floor(Math.random() * 400)));
  }
  if (queue.length || diag.stoppedBy) diag.failures++;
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
  return { host: hostname, variants, products, pages, diag };
}

// Сверка: подтверждённые статусы пишем в каталог и в базу, невиданные — «уточняется».
function applyToCatalog(catalog, byHost, checkedAt, { partialHosts = new Set(), doubt = new Set() } = {}) {
  const STATUS_IN = 'В наличии у поставщика';
  const STATUS_OUT = 'Нет в наличии';
  const STATUS_UNKNOWN = 'Наличие уточняется';
  let confirmed = 0, unverified = 0, kept = 0, outOfStock = 0;
  // Bind new sizes only to an existing product of the same supplier.
  const products = new Map(catalog.map(p => [p.supplier + ':' + p.id, p]));
  for (const [host, rows] of Object.entries(byHost)) {
    if (partialHosts.has(host)) continue;
    for (const [id, row] of rows) {
      const p = products.get(host + ':' + row.productId);
      if (!p || !row.label || !p.sizes) continue;
      const known = p.sizes.find(s => String(s.supplierVariantId) === id);
      if (known) continue;
      const same = p.sizes.filter(s => s.label === row.label);
      if (!same.length) p.sizes.push({label: row.label, supplierVariantId: id, retailPrice: null});
      else if (same.length === 1 && !rows.has(String(same[0].supplierVariantId)) &&
               !doubt.has(String(same[0].supplierVariantId))) same[0].supplierVariantId = id;
    }
  }
  const setOut = (size) => { size.stockStatus = STATUS_OUT; size.stockQty = 0; size.stockCheckedAt = checkedAt; outOfStock++; };
  for (const product of catalog) {
    const host = String(product.supplier || '');
    const live = byHost[host];
    if (!live) continue;
    for (const size of product.sizes || []) {
      const id = String(size.supplierVariantId || '');
      const hit = id ? live.get(id) : null;
      if (!id || (hit?.productId && hit.productId !== product.id) || (!hit && doubt.has(id))) {
        size.stockStatus = STATUS_UNKNOWN;
        delete size.stockQty;
        size.stockCheckedAt = checkedAt;
        unverified++;
        continue;
      }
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
  const feedByHost = {}; // лента товаров по кабинетам: новые модели, коллекции, исчезнувшие позиции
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
      feedByHost[res.host] = { products: res.products || [] };
      const canBuyNo = res.variants.filter(v => v.canBuy === false).length;
      report.suppliers.push({ host: res.host, ok: true, pages: res.pages, variants: res.variants.length, products: (res.products || []).length, withQty: res.variants.filter(v => v.qty !== null).length, withPrice: res.variants.filter(v => v.priceRub).length, cannotOrder: canBuyNo, diag: res.diag });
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
  if (apply) {
    const needs = new Map();
    for (const product of catalog) {
      const host = String(product.supplier || '');
      const live = liveByHost[host];
      if (!live || partialHosts.has(host)) continue;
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
      // Only a successful card/search check can confirm an absent variant.
      for (const group of needs.values()) for (const p of group)
        for (const v of p.variants) doubt.add(v.variantId);
      try {
        const recon = await require('./stock-resolve.cjs').reconcile({ needs, creds, log: m => console.log(m) });
        for (const [id, v] of recon.verdicts) {
          const live = liveByHost[v.host];
          if (live) live.set(id, { variantId: id, qty: v.qty, canBuy: v.canBuy, via: v.via });
        }
        for (const id of recon.missing) doubt.delete(id);
        for (const id of recon.verdicts.keys()) doubt.delete(id);
        for (const id of recon.failed) doubt.add(id);
        report.resolved = { verdicts: recon.verdicts.size, confirmedAbsent: recon.missing.size, doubtful: recon.failed.size, hosts: recon.hosts };
      } catch (e) {
        report.resolveError = String(e && e.message || e).slice(0, 160);
      }
    }
  }

  if (doubt.size || partialHosts.size) report.ok = false;
  if(apply)report.photos=recoverOriginalPhotos(catalog,feedByHost);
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
    state.lastComplete = report.ok && !partialHosts.size;
    state.engineVersion = ENGINE;
    writeState(appDir, state);
  }
  if (apply && pool) {
    try {
      const variants = await snapshotForDb(catalog.map(p => ({
        ...p, sizes: (p.sizes || []).filter(s => s.stockCheckedAt === checkedAt)
      })));
      const inv = require('./inventory.cjs');
      const events = require('./events.cjs');
      const res = await inv.applySnapshot(pool, variants, { source: 'supplier-sync', emit: (k, d) => events.emit(pool, k, d) });
      if (res.skipped && variants.length) report.ok = false;
      report.applied = res.skipped ? 0 : res.applied;
      report.restocked = res.stats && res.stats.restocked;
      report.outOfStock = res.stats && res.stats.outOfStock;
      report.qtyChanged = res.stats && res.stats.qtyChanged;
      report.priceChanges = res.stats && res.stats.priceChanged;
    } catch (e) {
      report.dbError = String(e && e.message || e).slice(0, 200);
      report.ok = false;
    }
  }
  // Что изменилось у поставщиков: новые модели, исчезнувшие товары, новые коллекции.
  // Считаем по каталогу на диске — до записи остатков, чтобы сравнение было с прошлым обходом.
  try {
    const changes = require('./supplier-changes.cjs');
    const completeHosts = new Set(report.suppliers.filter(x => x.ok && x.complete).map(x => x.host));
    const detected = changes.detect({ catalog, feed: feedByHost, completeHosts });
    report.changes = {
      newProducts: detected.newProducts.length,
      goneProducts: detected.goneProducts.length,
      newCollections: detected.collections.length,
      prices: report.priceChanges || 0
    };
    if (apply && pool) {
      const rec = await changes.record(pool, { report, detected });
      report.loggedChanges = rec.logged;
      // Уведомление Кемалу о новых коллекциях — с кнопками подтверждения добавления.
      if (rec.collections.length) {
        const notifyMod = require('./notify.cjs');
        const sent = await require('./supplier-collections.cjs').notifyNew(pool, {
          rows: rec.collections,
          notify: payload => notifyMod.notify(pool, payload),
          siteUrl: process.env.SITE_URL || 'https://kilim.site'
        });
        try { await notifyMod.deliver(pool); } catch { /* доставка повторится следующим cron */ }
        report.collectionsSent = sent.sent.length;
        if (sent.sent.length) {
          try { await require('./events.cjs').emit(pool, 'catalog.collection_new', { collections: sent.sent }); } catch {}
        }
      }
    }
  } catch (e) {
    report.changesError = String((e && e.message) || e).slice(0, 200);
  }
  return report;
}

// Планировщик: полный обход раз в сутки в 04:00 по Москве (STOCK_SYNC_AT / STOCK_SYNC_TZ).
// Раньше было «каждые N часов от старта сервиса» — время обхода зависело от перезапусков,
// а поставщика дёргали восемь раз в сутки. Теперь расписание календарное.
// Повторы: только при техническом сбое и не больше STOCK_SYNC_RETRIES раз (по умолчанию 2),
// с нарастающей паузой — чтобы не выйти за лимиты кабинета.
function start({
  appDir, getPool,
  at = env('STOCK_SYNC_AT') || '04:00',
  tz = env('STOCK_SYNC_TZ') || 'Europe/Moscow',
  retries: maxRetries = Math.max(0, Number(env('STOCK_SYNC_RETRIES') || 2)),
  retryMinutes = Math.max(5, Number(env('STOCK_SYNC_RETRY_MINUTES') || 20)),
  log = console.log
} = {}) {
  if (!credentials()) { log('[stock-sync] пропуск: нет SUPPLIER_LOGIN/SUPPLIER_PASSWORD'); return null; }
  const dir = appDir || path.resolve(__dirname, '..');
  const schedule = require('./schedule.cjs');
  let running = false;
  let retries = 0;
  let timer = null;
  let nextAt = null;
  let auditChild=null, lastAuditDay='';
  const audit=()=>{
    const day=new Date().toISOString().slice(0,10);
    if(auditChild||lastAuditDay===day||env('CATALOG_AUDIT')==='off')return;
    const file=path.join(dir,'scripts','audit-catalog-live.cjs');if(!fs.existsSync(file))return;
    lastAuditDay=day;
    const {spawn}=require('node:child_process');
    auditChild=spawn(process.execPath,[file],{cwd:dir,env:{...process.env,AUDIT_REPORT:path.join(dir,'data','.catalog-audit.json')},stdio:'inherit'});
    auditChild.on('error',e=>{log('[catalog-audit] '+e.message);auditChild=null;});
    auditChild.on('exit',code=>{log('[catalog-audit] exit '+code);auditChild=null;});
  };

  const plan = (delayMs, why) => {
    if (timer) clearTimeout(timer);
    const when = new Date(Date.now() + Math.max(0, delayMs));
    nextAt = when;
    timer = setTimeout(() => tick({ scheduled: why }), Math.max(0, delayMs));
    if (timer.unref) timer.unref();
    log('[stock-sync] следующий обход: ' + schedule.describe(when, tz) + (why ? ' — ' + why : ''));
  };
  const planDaily = (why) => {
    const when = schedule.nextDaily(at, { timeZone: tz, from: new Date() });
    nextAt = when;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => tick({ scheduled: 'daily' }), Math.max(1000, when.getTime() - Date.now()));
    if (timer.unref) timer.unref();
    log('[stock-sync] полный обход ежедневно в ' + at + ' ' + tz + '; следующий: ' + schedule.describe(when, tz) + (why ? ' (' + why + ')' : ''));
    return when;
  };

  const tick = async (opts = {}) => {
    if (running) return;
    running = true;
    try {
      const pool = getPool ? await getPool() : null;
      const report = await run({ appDir: dir, pool, apply: true });
      report.scheduledBy = opts.scheduled || 'manual';
      log('[stock-sync] ' + JSON.stringify(report));
      const failed = report.ok === false || (report.partial && report.partial.length) || report.dbError;
      if (failed && retries < maxRetries) {
        retries++;
        const wait = retryMinutes * 60 * 1000 * retries; // 20 → 40 минут: не долбим кабинет подряд
        log('[stock-sync] технический сбой, повтор №' + retries + ' из ' + maxRetries + ' через ' + (wait / 60000) + ' мин');
        plan(wait, 'повтор после сбоя');
        return;
      }
      if (!failed) retries = 0;
      try {
        if (pool && typeof log === 'function') await require('./events.cjs').emit(pool, 'stock.sync', report);
      } catch {}
      if(!failed || report.confirmed>0)try{audit();}catch(e){log('[catalog-audit] '+e.message);}
      planDaily(failed ? 'повторы исчерпаны' : null);
    } catch (e) {
      log('[stock-sync] ошибка: ' + (e && e.message));
      if (retries < maxRetries) {
        retries++;
        plan(retryMinutes * 60 * 1000 * retries, 'повтор после ошибки');
      } else {
        planDaily('повторы исчерпаны');
      }
    } finally { running = false; }
  };

  // Старт сервиса: если суточного обхода не было (новый сервер, простой, смена правил) — догоняем
  // один раз через минуту. Иначе ждём 04:00 и поставщика раньше времени не трогаем.
  const prev = readState(dir);
  const age = prev.lastRun ? Date.now() - Date.parse(prev.lastRun) : Infinity;
  const stale = !Number.isFinite(age) || age > 24 * 3600 * 1000 || prev.engineVersion !== ENGINE;
  // Один раз сообщаем владельцу новое расписание: чтобы «раз в сутки в 04:00» было видно
  // не только в журнале сервера. Ключ дедупликации постоянный — при перезапусках не повторяется.
  const announce = async () => {
    const pool = getPool ? await getPool().catch(() => null) : null;
    if (!pool) return;
    try {
      const scheduleDates = require('./schedule.cjs');
      const next = scheduleDates.nextDaily(at, { timeZone: tz });
      const notifyMod = require('./notify.cjs');
      await notifyMod.notify(pool, {
        key: 'stock-sync:schedule:' + at + ':' + tz,
        category: 'system',
        severity: 'info',
        title: 'Синхронизация поставщиков: раз в сутки в ' + at + ' МСК',
        body: 'Полный обход кабинетов теперь ежедневно в ' + at + ' по Москве: наличие и количество, закупочные цены, новые модели, исчезнувшие товары и повторные поступления.\n'
          + 'Следующий обход: ' + scheduleDates.describe(next, tz) + '.\n'
          + 'Проверка наличия перед заказом работает всегда — расписание на неё не влияет.\n'
          + 'О новых коллекциях пришлю карточку с кнопками «Добавить» и «Не добавлять».'
      });
      await notifyMod.deliver(pool);
    } catch { /* сообщение о расписании не должно мешать обходу */ }
  };
  if (stale) {
    log('[stock-sync] прошлый обход ' + (Number.isFinite(age) ? Math.round(age / 60000) + ' мин назад' : 'не выполнялся') + ' — догоняю через минуту');
    // После догоняющего обхода tick сам поставит ежедневное расписание.
    plan(60 * 1000, 'догоняющий обход');
  } else {
    planDaily();
  }
  try { announce(); } catch {}
  return {
    tick,
    next: () => nextAt,
    stop: () => { if (timer) clearTimeout(timer); timer = null; }
  };
}

module.exports = { originalPhotos, recoverOriginalPhotos, ENGINE, credentials, parseItems, extractBlock, variantsOf, priceOf, countryOf, readSupplier, applyToCatalog, run, start, cookieJar, fetchText, HOSTS };
