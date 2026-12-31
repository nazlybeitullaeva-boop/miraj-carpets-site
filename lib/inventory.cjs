'use strict';
// Склад на уровне ТОВАРНОГО ВАРИАНТА (ковёр + размер) в PostgreSQL — единый источник правды.
//
// Что здесь есть и чего принципиально нет:
// - вариант = productId + sizeLabel (+ supplierSku), у каждого своё количество и статус;
// - реальное количество пишем только если поставщик его дал (qty === null → статус «уточняется»,
//   источник = supplier, но число не выдумывается);
// - одна транзакция на всю синхронизацию: либо применяется весь снимок, либо ничего (атомарность);
// - блокировка от параллельных синхронизаций (advisory lock), чтобы две копии cron не перетирали данные;
// - история изменений (mirazh_stock_history): кто, когда и на сколько изменил;
// - при сбое поставщика остаются последние подтверждённые данные: снимок не пишется целиком,
//   а карточка отдаёт lastConfirmedAt и флаг stale — «нет данных о товаре» ≠ «нет товара»;
// - события stock.changed / stock.restocked пишутся в общий журнал (lib/events.cjs).

const { randomUUID } = require('node:crypto');

const LOW_QTY = 2;                 // «осталось мало»: 1–2 шт.
const STALE_HOURS = 30;            // данные старше — помечаем как «не подтверждены сегодня»
const STATUS = {
  in: { label: 'В наличии', indicator: 'in' },
  low: { label: 'Осталось мало', indicator: 'low' },
  out: { label: 'Нет в наличии', indicator: 'out' },
  order: { label: 'Под заказ', indicator: 'order' },
  unknown: { label: 'Уточняется', indicator: 'unknown' }
};

const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

// Свежесть подтверждения: отметка старше N часов или её отсутствие — данные не подтверждены.
function isFresh(at, hours = STALE_HOURS, now = Date.now()) {
  if (!at) return false;
  const t = typeof at === 'number' ? at : Date.parse(at);
  return Number.isFinite(t) && t <= now + 5*60e3 && (now - t) <= hours * 3600e3;
}

// Статус варианта: сначала то, что реально сообщил поставщик, иначе — по количеству.
// ВАЖНО: «В наличии» без числа остатка и без свежей отметки проверки не считается подтверждённым —
// статический остаток из старого импорта не должен выглядеть как наличие.
function statusOf({ qty, supplierStatus, forced, checkedAt, maxAgeHours = STALE_HOURS, now = Date.now() } = {}) {
  if (forced && STATUS[forced]) return forced;
  const s = String(supplierStatus || '').toLowerCase();
  if (s === 'out' || s === 'нет в наличии' || s === 'нет') return 'out';
  if (s === 'order' || s === 'под заказ') return 'order';
  if (s === 'in' || s === 'в наличии у поставщика' || s === 'в наличии' || s === 'есть') {
    if (qty === null) return isFresh(checkedAt, maxAgeHours, now) ? 'in' : 'unknown'; // без числа нужна свежая отметка
    return !isFresh(checkedAt, maxAgeHours, now) ? 'unknown' : qty <= 0 ? 'out' : qty <= LOW_QTY ? 'low' : 'in';
  }
  if (qty === null) return 'unknown';
  if (qty <= 0) return 'out';
  return !isFresh(checkedAt, maxAgeHours, now) ? 'unknown' : qty <= LOW_QTY ? 'low' : 'in';
}

// Вариант из строки каталога поставщика. Ничего не додумываем: чего нет — остаётся null.
function variantOf(product, size, { supplier, source } = {}) {
  const qty = num(size.stockQty);
  const supplierStatus = size.stockStatus ? String(size.stockStatus) : '';
  return {
    variantId: `${product.id}::${clean(size.label, 60)}`,
    productId: String(product.id),
    sizeLabel: clean(size.label, 60),
    supplier: clean(supplier || product.supplier || '', 40) || 'unknown',
    supplierSku: clean(size.supplierSku || product.supplierSku || product.sku || '', 80),
    supplierUrl: clean(size.supplierUrl || product.supplierUrl || '', 500),
    purchasePrice: num(size.purchasePrice) === null ? null : Math.round(num(size.purchasePrice)),
    retailPrice: num(size.retailPrice) === null ? null : Math.round(num(size.retailPrice)),
    qty,
    supplierStatus: supplierStatus || null,
    status: statusOf({ qty, supplierStatus, checkedAt: size.stockCheckedAt || size.checkedAt || null }),
    source: clean(source || 'supplier', 40),
    checkedAt: size.stockCheckedAt || size.checkedAt || new Date(0).toISOString()
  };
}

// Снимок из каталога (результат импорта поставщиков): все размеры всех товаров.
function snapshotOf(catalog, opts = {}) {
  const out = [];
  for (const p of catalog || []) {
    for (const s of p.sizes || []) out.push(variantOf(p, s, opts));
  }
  return out;
}

// Дедупликация: один variantId — одна запись (последняя выигрывает), пустые id отбрасываем.
// В каталоге 7 022 размера, но ключ базы — «товар::размер», поэтому у 11 размеров два варианта
// поставщика с одинаковой подписью. Раньше «последний выигрывает» мог стереть наличие: теперь
// при совпадении оставляем тот вариант, который можно купить (и с большим количеством), а число
// совпавших сохраняем в supplierVariants — чтобы расхождение 7 022 / 7 011 было объяснимым.
function dedupe(rows) {
  const map = new Map();
  const better = (a, b) => {
    const score = r => (r && r.status === 'in' ? 2 : r && r.status === 'low' ? 1 : 0) * 1000 + Number((r && r.qty) || 0);
    return score(b) > score(a) ? b : a;
  };
  for (const r of rows || []) {
    if (!r || !r.variantId || !r.productId) continue;
    const prev = map.get(r.variantId);
    if (!prev) { map.set(r.variantId, { ...r, supplierVariants: 1 }); continue; }
    const keep = better(prev, r);
    map.set(r.variantId, { ...keep, supplierVariants: (prev.supplierVariants || 1) + 1 });
  }
  return [...map.values()];
}

// Что изменилось: для событий и отчёта синхронизации.
function diff(before, after) {
  const old = new Map((before || []).map(r => [r.variant_id || r.variantId, r]));
  const stats = { created: 0, changed: 0, unchanged: 0, restocked: 0, outOfStock: 0, qtyChanged: 0, priceChanged: 0, events: [] };
  for (const v of after) {
    const prev = old.get(v.variantId);
    if (!prev) { stats.created++; continue; }
    // В таблице лежит уже рассчитанный статус: пересчитываем из количества и слов поставщика,
    // иначе «было Нет в наличии» никогда не превратится в «снова в наличии».
    const was = STATUS[prev.status] ? prev.status : statusOf({ qty: num(prev.qty), supplierStatus: prev.supplier_status || prev.supplierStatus, checkedAt: prev.checked_at || prev.checkedAt });
    const qtyChanged = num(prev.qty) !== v.qty;
    // Закупочная цена: сравниваем только когда поставщик её отдал (null — «неизвестна», не изменение).
    const priceBefore = num(prev.purchase_price !== undefined ? prev.purchase_price : prev.purchasePrice);
    const priceNow = num(v.purchasePrice);
    const priceChanged = priceBefore !== null && priceNow !== null && priceBefore !== priceNow;
    if (was === v.status && !qtyChanged && !priceChanged) { stats.unchanged++; continue; }
    stats.changed++;
    if (qtyChanged) stats.qtyChanged++;
    if (priceChanged) {
      stats.priceChanged++;
      stats.events.push({ kind: 'stock.price_changed', variant: v, before: prev, was, priceBefore, priceNow });
    }
    if (was === 'out' && (v.status === 'in' || v.status === 'low')) { stats.restocked++; stats.events.push({ kind: 'stock.restocked', variant: v, before: prev }); }
    if (v.status === 'out' && was !== 'out') stats.outOfStock++;
    stats.events.push({ kind: 'stock.changed', variant: v, before: prev, was });
  }
  return stats;
}

// ---------- база ----------
// Параллельные синхронизации: второй процесс ждёт/выходит, а не перетирает первый.
async function withSyncLock(p, fn) {
  let locked = false;
  try { locked = !!(await p.query("SELECT pg_try_advisory_lock(hashtext('kilim-stock-sync')) AS ok")).rows[0]?.ok; }
  catch { locked = true; } // pg-mem и другие СУБД без advisory lock: работаем без блокировки
  if (!locked) return { skipped: true, reason: 'sync-already-running' };
  try { return await fn(); }
  finally { if (locked) { try { await p.query("SELECT pg_advisory_unlock(hashtext('kilim-stock-sync'))"); } catch {} } }
}

async function current(p, { productIds } = {}) {
  // IN (...) вместо = ANY(array): одинаково работает в PostgreSQL и в тестовом движке.
  const ids = [...new Set((productIds || []).map(String))].slice(0, 5000);
  const rows = ids.length
    ? (await p.query('SELECT * FROM mirazh_stock_variants WHERE product_id IN (' + ids.map((_, i) => '$' + (i + 1)).join(',') + ')', ids)).rows
    : (await p.query('SELECT * FROM mirazh_stock_variants')).rows;
  return rows;
}

// Применяет снимок одной транзакцией. Возвращает статистику и события.
async function applySnapshot(p, rows, { source = 'supplier', emit } = {}) {
  const list = dedupe(rows);
  if (!list.length) return { applied: 0, skipped: true, reason: 'empty-snapshot', stats: diff([], []) };
  return withSyncLock(p, async () => {
    const started = new Date().toISOString();
    const runId = randomUUID();
    await p.query(
      "INSERT INTO mirazh_sync_runs(id,source,status,started_at,stats) VALUES($1,$2,'running',$3,'{}'::jsonb)",
      [runId, clean(source, 40), started]
    ).catch(() => {}); // журнал синхронизаций не должен ронять саму синхронизацию
    try {
      await p.query('BEGIN');
      const before = await current(p, { productIds: [...new Set(list.map(r => r.productId))] });
      const stats = diff(before, list);
      for (const v of list) {
        await p.query(
          `INSERT INTO mirazh_stock_variants(variant_id,product_id,size_label,supplier,supplier_sku,supplier_url,
             purchase_price,retail_price,qty,supplier_status,status,source,checked_at,updated_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
           ON CONFLICT (variant_id) DO UPDATE SET
             product_id=EXCLUDED.product_id, size_label=EXCLUDED.size_label, supplier=EXCLUDED.supplier,
             supplier_sku=EXCLUDED.supplier_sku, supplier_url=EXCLUDED.supplier_url,
             purchase_price=EXCLUDED.purchase_price, retail_price=EXCLUDED.retail_price,
             qty=EXCLUDED.qty, supplier_status=EXCLUDED.supplier_status, status=EXCLUDED.status,
             source=EXCLUDED.source, checked_at=EXCLUDED.checked_at, updated_at=now()`,
          [v.variantId, v.productId, v.sizeLabel, v.supplier, v.supplierSku, v.supplierUrl,
            v.purchasePrice, v.retailPrice, v.qty, v.supplierStatus, v.status, v.source, v.checkedAt]
        );
        if (stats.events.some(e => e.variant.variantId === v.variantId)) {
          await p.query(
            'INSERT INTO mirazh_stock_history(id,variant_id,product_id,qty,status,source,checked_at,purchase_price,retail_price) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [randomUUID(), v.variantId, v.productId, v.qty, v.status, v.source, v.checkedAt, v.purchasePrice, v.retailPrice]
          );
        }
      }
      await p.query('COMMIT');
      await p.query("UPDATE mirazh_sync_runs SET status='ok',finished_at=now(),stats=$2 WHERE id=$1",
        [runId, JSON.stringify({ ...stats, events: undefined, versions: list.length })]).catch(() => {});
      if (emit) for (const e of stats.events) {
        try {
          await emit(e.kind, { productId: e.variant.productId, variantId: e.variant.variantId, size: e.variant.sizeLabel, status: e.variant.status, qty: e.variant.qty, was: e.was,
            ...(e.kind === 'stock.price_changed' ? { priceBefore: e.priceBefore, priceNow: e.priceNow } : {}) });
        } catch {}
      }
      return { applied: list.length, runId, stats };
    } catch (e) {
      try { await p.query('ROLLBACK'); } catch {}
      await p.query("UPDATE mirazh_sync_runs SET status='failed',finished_at=now(),error=$2 WHERE id=$1",
        [runId, clean(e && e.message, 300)]).catch(() => {});
      throw e;
    }
  });
}

// Наличие для сайта: статус варианта + когда подтверждён. Если данных нет — «уточняется», а не «нет».
async function availability(p, { productId, ids, productIds } = {}) {
  const list = [...new Set((ids || []).map(String))].slice(0, 200);
  const products = [...new Set((productIds || []).map(String))].slice(0, 200);
  let rows;
  if (list.length) {
    rows = (await p.query('SELECT * FROM mirazh_stock_variants WHERE variant_id IN (' + list.map((_, i) => '$' + (i + 1)).join(',') + ')', list)).rows;
  } else if (products.length) {
    rows = (await p.query('SELECT * FROM mirazh_stock_variants WHERE product_id IN (' + products.map((_, i) => '$' + (i + 1)).join(',') + ')', products)).rows;
  } else {
    rows = (await p.query('SELECT * FROM mirazh_stock_variants WHERE product_id=$1', [productId])).rows;
  }
  const now = Date.now();
  return rows.map(r => {
    const stale = !isFresh(r.checked_at, STALE_HOURS, now);
    // Старое подтверждение не выдаём за текущее наличие: покупатель видит «Уточняется»,
    // а прежний статус остаётся в lastStatus для карточки CRM.
    const status = stale && ['in','low','out'].includes(r.status) ? 'unknown' : r.status;
    return {
      variantId: r.variant_id, productId: r.product_id, size: r.size_label,
      status, label: (STATUS[status] || STATUS.unknown).label, indicator: (STATUS[status] || STATUS.unknown).indicator,
      lastStatus: r.status,
      qty: stale || r.qty === null ? null : Number(r.qty),
      retailPrice: r.retail_price === null ? null : Number(r.retail_price),
      source: r.source, checkedAt: r.checked_at,
      stale
    };
  });
}

// Итог по товару для бейджа каталога: лучший статус среди размеров.
function worstOf(rows) {
  if (!rows || !rows.length) return 'unknown';
  const order = ['in', 'low', 'order', 'unknown', 'out'];
  const seen = new Set(rows.map(r => r.status));
  return order.find(s => seen.has(s)) || 'unknown';
}

async function history(p, { variantId, limit = 50 } = {}) {
  const rows = (await p.query('SELECT * FROM mirazh_stock_history WHERE variant_id=$1 ORDER BY checked_at DESC LIMIT $2', [variantId, Math.min(500, Number(limit) || 50)])).rows;
  return rows.map(r => ({ variantId: r.variant_id, qty: r.qty === null ? null : Number(r.qty), status: r.status, source: r.source, checkedAt: r.checked_at }));
}

async function lastRun(p) {
  const r = (await p.query('SELECT * FROM mirazh_sync_runs ORDER BY started_at DESC LIMIT 1')).rows[0];
  return r ? { id: r.id, source: r.source, status: r.status, startedAt: r.started_at, finishedAt: r.finished_at, stats: r.stats, error: r.error } : null;
}

module.exports = { isFresh,
  STATUS, LOW_QTY, STALE_HOURS, statusOf, variantOf, snapshotOf, dedupe, diff,
  applySnapshot, availability, worstOf, history, lastRun, withSyncLock, current
};
