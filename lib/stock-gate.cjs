'use strict';
// Проверка наличия в момент оформления заказа: последний барьер перед тем, как обещать товар.
// Порядок: сначала своя база (быстро), при отсутствии свежего подтверждения — живая карточка
// поставщика. Недоступность поставщика не блокирует продажу: заявка сохраняется с пометкой.

const inventory = require('./inventory.cjs');

const cache = new Map(); // productId → {at, verdicts: Map(variantId → {qty, canBuy}) | null}
const TTL = 5 * 60 * 1000;
const BUDGET = 9000;

function variantIdOf(productId, sizeLabel) { return productId + '::' + String(sizeLabel || ''); }

async function liveVerdicts(product) {
  const hit = cache.get(product.id);
  if (hit && Date.now() - hit.at < TTL) return hit.verdicts;
  const sync = require('./supplier-sync.cjs');
  const creds = sync.credentials();
  if (!creds || !product.sourceUrl) return null;
  const resolve = require('./stock-resolve.cjs');
  const host = 'https://' + new URL(product.sourceUrl).hostname;
  try {
    const session = await Promise.race([
      (async () => {
        const jar = sync.cookieJar();
        const body = new URLSearchParams({ AUTH_FORM: 'Y', TYPE: 'AUTH', USER_LOGIN: creds.login, USER_PASSWORD: creds.password });
        const res = await fetch(host + '/catalog/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, redirect: 'follow', signal: AbortSignal.timeout(BUDGET) });
        jar.absorb(res.headers);
        await res.text();
        return jar;
      })(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), BUDGET))
    ]);
    const result = await resolve.resolveProduct(host, session, {
      productId: product.id, sourceUrl: product.sourceUrl, sku: product.sku, name: product.name,
      variants: (product.sizes || []).map(s => ({ variantId: s.supplierVariantId, size: s.label }))
    });
    const verdicts = result.failed ? null : result.verdicts;
    cache.set(product.id, { at: Date.now(), verdicts });
    return verdicts;
  } catch { cache.set(product.id, { at: Date.now(), verdicts: null }); return null; }
}

// Возвращает {ok, blocked:[{size, reason}], checked:'db'|'supplier'|'none'}
async function checkOrder({ pool, items, catalog }) {
  if (!pool || !Array.isArray(items) || !items.length) return { ok: true, blocked: [], checked: 'none' };
  const byId = new Map((catalog || []).map(p => [p.id, p]));
  const blocked = [];
  let checked = 'none';
  for (const item of items.slice(0, 10)) {
    const product = byId.get(String(item.id || item.productId || ''));
    if (!product) continue;
    const size = String(item.size || '');
    const variantId = variantIdOf(product.id, size);
    let status = null;
    try {
      const rows = await inventory.availability(pool, { ids: [variantId] });
      if (rows && rows[0]) { status = rows[0].status; checked = 'db'; }
    } catch { /* база недоступна — проверим у поставщика */ }
    if (status === 'out') { blocked.push({ size, reason: 'out' }); continue; }
    if (status === 'in' || status === 'low') continue;
    const verdicts = await liveVerdicts(product);
    if (verdicts) {
      checked = 'supplier';
      const v = verdicts.get(String((product.sizes || []).find(s => s.label === size)?.supplierVariantId));
      if (v) {
        const orderable = !(v.canBuy === false) && !(v.qty === 0) && (v.qty > 0 || v.canBuy === true);
        if (!orderable) blocked.push({ size, reason: 'out' });
        continue;
      }
      // размер в карточке не найден — карточка загрузилась, значит размер недоступен
      blocked.push({ size, reason: 'out' });
    }
  }
  return { ok: blocked.length === 0, blocked, checked };
}

module.exports = { checkOrder, variantIdOf, cache };
