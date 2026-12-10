'use strict';
// Аудит наличия: сверяем наш каталог с тем, что поставщик реально показывает в карточке товара.
//
// Зачем отдельно от синхронизации: синхронизация читает только списки каталога, а карточка товара —
// это единственное место, где видно, как поставщик помечает размер, который заказать нельзя
// («нет в наличии», «под заказ», размер скрыт). Аудит берёт наши варианты и проверяет их в карточках.
//
// Режимы:
//   explore — разведка: структура карточки, распределение количеств, маркеры «нет в наличии»;
//   verify  — проверка выборки: подтверждённые и «уточняется» по карточкам товаров.
//
// Результат кладём в data/stock-audit.json и пишем компактную сводку в журнал сервиса.

const fs = require('node:fs');
const path = require('node:path');
const sync = require('./supplier-sync.cjs');

const UA = 'Mozilla/5.0 (compatible; KILIM-stock-audit/1.0; +https://kilim.site)';
const MARKERS = ['Нет в наличии', 'нет в наличии', 'Под заказ', 'под заказ', 'В корзину', 'Купить', 'Ожидается', 'Предзаказ', 'Нет на складе'];

function statePath(appDir) { return path.join(appDir, 'data', '.stock-sync-state.json'); }
function readState(appDir) { try { return JSON.parse(fs.readFileSync(statePath(appDir), 'utf8')) || {}; } catch { return {}; } }
function writeState(appDir, st) { try { fs.writeFileSync(statePath(appDir) + '.tmp', JSON.stringify(st, null, 1)); fs.renameSync(statePath(appDir) + '.tmp', statePath(appDir)); } catch {} }

// Название размера в нашем каталоге: «1,5x25 м · ковровая дорожка» → «1,5x25», «3,4x2,4 м · прямоугольный» → «3,4x2,4».
function sizeToken(label) {
  const m = String(label || '').match(/^(\d+(?:[.,]\d+)?x\d+(?:[.,]\d+)?)/i);
  return m ? m[1].toLowerCase() : String(label || '').split(' · ')[0].trim().toLowerCase();
}

function countMarkers(html) {
  const out = {};
  for (const m of MARKERS) {
    const n = String(html).split(m).length - 1;
    if (n) out[m] = n;
  }
  return out;
}

function excerptAround(html, needle, radius = 700) {
  const i = String(html).toLowerCase().indexOf(String(needle).toLowerCase());
  if (i < 0) return null;
  const from = Math.max(0, i - radius / 2);
  return String(html).slice(from, from + radius).replace(/\s+/g, ' ').slice(0, radius);
}

function jsonBlobs(html) {
  const out = [];
  for (const m of String(html).matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    const js = m[1];
    if (!/inStock|OFFERS|offers|AVAILABLE|CAN_BUY|STORE_AMOUNT/.test(js)) continue;
    const keys = [...new Set((js.match(/[A-Za-z_]{3,24}\s*:/g) || []).map(s => s.replace(/\s*:$/, '')))].slice(0, 30);
    out.push({ size: js.length, keys, head: js.replace(/\s+/g, ' ').slice(0, 300) });
    if (out.length >= 3) break;
  }
  return out;
}

async function fetchText(url, cookie) {
  const res = await fetch(url, { headers: { 'user-agent': UA, ...(cookie ? { cookie } : {}) }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  return { status: res.status, text: await res.text(), url: res.url || url, headers: res.headers };
}

async function login(host, creds) {
  const body = new URLSearchParams({ AUTH_FORM: 'Y', TYPE: 'AUTH', USER_LOGIN: creds.login, USER_PASSWORD: creds.password });
  const res = await fetch(host + '/catalog/', { method: 'POST', headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded' }, body, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const cookie = list.map(c => String(c).split(';')[0]).join('; ');
  return { cookie, ok: !/name="USER_PASSWORD"/.test(text), text };
}

// Разведка: что показывает кабинет на карточке товара и в списках.
async function explore({ catalog, creds, perHost = 3, log = console.log }) {
  const byHost = {};
  for (const host of sync.HOSTS) {
    log('[stock-audit] разведка ' + host);
    const hostname = new URL(host).hostname;
    let auth;
    try { auth = await login(host, creds); }
    catch (e) { byHost[hostname] = { host: hostname, loginError: String(e.message).slice(0, 120) }; continue; }
    const out = { host: hostname, auth: auth.ok, cookie: !!auth.cookie, cards: [], distribution: null };
    if (!auth.ok) { byHost[hostname] = out; continue; }

    // Список раздела: распределение значений количества среди вариантов.
    const dist = { zero: 0, positive: 0, empty: 0, other: 0, examples: [], variantKeys: [] };
    try {
      const page = await fetchText(host + '/catalog/turtsiya/', auth.cookie);
      const parsed = sync.parseItems(page.text);
      if (parsed) {
        const keys = new Set();
        for (const item of parsed.items) {
          for (const v of Object.values(item.products || {})) {
            Object.keys(v).forEach(k => keys.add(k));
            const raw = v.inStock;
            if (raw === 0 || raw === '0') { if (dist.zero < 5) dist.examples.push({ product: item.id, variant: v.id, qty: raw, name: v.name }); dist.zero++; }
            else if (raw === '' || raw === null || raw === undefined) dist.empty++;
            else if (Number(raw) > 0) dist.positive++;
            else dist.other++;
          }
        }
        dist.variantKeys = [...keys];
        dist.items = parsed.items.length;
        dist.listingMarkers = countMarkers(page.text);
      }
    } catch (e) { dist.error = String(e.message).slice(0, 120); }
    out.distribution = dist;

    // Карточки товаров: сначала те, у которых есть неподтверждённые размеры, потом подтверждённые.
    const products = (catalog || []).filter(p => p.supplier === hostname);
    const unknownOnes = products.filter(p => (p.sizes || []).some(s => s.stockStatus === 'Наличие уточняется'));
    const confirmedOnes = products.filter(p => (p.sizes || []).every(s => s.stockStatus === 'В наличии у поставщика'));
    const picked = [...unknownOnes.slice(0, perHost), ...confirmedOnes.slice(0, 2)];
    for (const product of picked) {
      const card = { id: product.id, url: product.sourceUrl, sizes: (product.sizes || []).map(s => ({ label: sizeToken(s.label), status: s.stockStatus, variant: s.supplierVariantId })) };
      try {
        const page = await fetchText(product.sourceUrl, auth.cookie);
        card.status = page.status;
        card.finalUrl = page.url;
        card.markers = countMarkers(page.text);
        card.blobs = jsonBlobs(page.text);
        card.sizeHits = card.sizes.map(s => ({ size: s.label, found: new RegExp('(^|[^0-9])' + s.label.replace('.', '[.,]') + '(?![0-9])', 'i').test(page.text) }));
        const first = card.sizes.find(s => s.label);
        card.excerpt = first ? excerptAround(page.text, first.label, 900) : null;
        const zero = card.sizes.find(s => /Нет в наличии|Под заказ/.test(s.status));
        card.excerptOut = zero ? excerptAround(page.text, zero.label, 900) : null;
      } catch (e) { card.error = String(e.message).slice(0, 120); }
      out.cards.push(card);
      await new Promise(r => setTimeout(r, 400));
    }
    byHost[hostname] = out;
  }
  return byHost;
}

// Проверка выборки: подтверждённые и неподтверждённые размеры ищем в карточке товара.
async function verify({ catalog, creds, sample = 40, log = console.log }) {
  const picked = [];
  for (const host of sync.HOSTS) {
    const hostname = new URL(host).hostname;
    const products = (catalog || []).filter(p => p.supplier === hostname);
    const withUnknown = products.filter(p => (p.sizes || []).some(s => s.stockStatus === 'Наличие уточняется'));
    const withConfirmed = products.filter(p => (p.sizes || []).some(s => s.stockStatus === 'В наличии у поставщика'));
    const step = Math.max(1, Math.floor(withUnknown.length / Math.ceil(sample / 2)));
    for (let i = 0; i < withUnknown.length; i += step) picked.push({ product: withUnknown[i], host, want: 'unknown' });
    const step2 = Math.max(1, Math.floor(withConfirmed.length / Math.ceil(sample / 2)));
    for (let i = 0; i < withConfirmed.length; i += step2) picked.push({ product: withConfirmed[i], host, want: 'confirmed' });
  }
  const result = { checked: 0, confirmedOk: 0, confirmedMissingSize: 0, unknownNowAvailable: 0, unknownNoSize: 0, cardMissing: 0, details: [] };
  const cookies = {};
  for (const host of sync.HOSTS) {
    const hostname = new URL(host).hostname;
    const auth = await login(host, creds);
    cookies[hostname] = auth.ok ? auth.cookie : '';
  }
  for (const { product, want } of picked) {
    const hostname = new URL(product.sourceUrl).hostname;
    if (!cookies[hostname]) continue;
    let page;
    try { page = await fetchText(product.sourceUrl, cookies[hostname]); } catch (e) { result.details.push({ id: product.id, error: String(e.message).slice(0, 80) }); continue; }
    result.checked++;
    if (page.status !== 200) { result.cardMissing++; result.details.push({ id: product.id, status: page.status, want }); continue; }
    const missing = [];
    for (const s of product.sizes || []) {
      const token = sizeToken(s.label);
      const found = new RegExp('(^|[^0-9])' + token.replace('.', '[.,]') + '(?![0-9])', 'i').test(page.text);
      if (!found) missing.push({ size: token, status: s.stockStatus, variant: s.supplierVariantId });
    }
    if (want === 'confirmed') {
      const broken = missing.filter(m => m.status === 'В наличии у поставщика');
      if (broken.length) { result.confirmedMissingSize++; result.details.push({ id: product.id, want, missing: broken }); }
      else result.confirmedOk++;
    } else {
      if (missing.length) { result.unknownNoSize++; result.details.push({ id: product.id, want, missing }); }
      else result.unknownNowAvailable++;
    }
    await new Promise(r => setTimeout(r, 400));
  }
  return result;
}

// Запуск аудита по расписанию: раз в сутки в 05:00 МСК — после полного обхода остатков (04:00).
// Раньше аудит ходил по кабинету каждые 30 минут: это лишняя нагрузка на поставщика и риск
// получить ограничение по частоте запросов. Расписание настраивается STOCK_AUDIT_AT.
function start({ appDir, at = process.env.STOCK_AUDIT_AT || '05:00', tz = process.env.STOCK_AUDIT_TZ || 'Europe/Moscow', log = console.log } = {}) {
  const dir = appDir || path.resolve(__dirname, '..');
  const schedule = require('./schedule.cjs');
  let busy = false;
  let timer = null;
  const tick = async () => {
    if (busy) return;
    if (!sync.credentials()) { log('[stock-audit] пропуск: нет доступов поставщика'); return; }
    busy = true;
    try {
      log('[stock-audit] старт, режим ' + (process.env.STOCK_AUDIT_MODE === 'verify' ? 'verify' : 'explore'));
      const catalog = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'catalog.json'), 'utf8'));
      const creds = sync.credentials();
      const mode = process.env.STOCK_AUDIT_MODE === 'verify' ? 'verify' : 'explore';
      const report = mode === 'verify'
        ? { mode, at: new Date().toISOString(), result: await verify({ catalog, creds }) }
        : { mode, at: new Date().toISOString(), hosts: await explore({ catalog, creds }) };
      fs.writeFileSync(path.join(dir, 'data', 'stock-audit.json') + '.tmp', JSON.stringify(report, null, 1));
      fs.renameSync(path.join(dir, 'data', 'stock-audit.json') + '.tmp', path.join(dir, 'data', 'stock-audit.json'));
      log('[stock-audit] ' + JSON.stringify(report).slice(0, 12000));
      writeState(dir, { ...readState(dir), lastAudit: report.at });
    } catch (e) {
      log('[stock-audit] ошибка: ' + (e && e.message));
    } finally { busy = false; plan(); }
  };
  const plan = () => {
    if (timer) clearTimeout(timer);
    const when = schedule.nextDaily(at, { timeZone: tz, from: new Date(Date.now() + 60000) });
    timer = setTimeout(tick, Math.max(60000, when.getTime() - Date.now()));
    if (timer.unref) timer.unref();
    log('[stock-audit] проверка карточек ежедневно в ' + at + ' ' + tz + '; следующая: ' + schedule.describe(when, tz));
  };
  plan();
  return { tick };
}

module.exports = { explore, verify, start, sizeToken, countMarkers, MARKERS };
