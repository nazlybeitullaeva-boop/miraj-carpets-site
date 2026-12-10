'use strict';
// Что изменилось у поставщиков за обход: наличие/количество, закупочные цены, новые модели,
// исчезнувшие товары и новые коллекции. Здесь только вычисления и запись в журнал —
// никаких сетевых вызовов, чтобы это можно было проверить тестами на синтетике.

const { randomUUID } = require('node:crypto');

// Название коллекции у поставщика: сначала явное свойство товара, потом первое слово названия.
// В каталоге коллекция — это тот же ключ, по которому прайс задаёт цену за м².
function collectionOf(item) {
  const props = (item && (item.properties || item.props || item.PROPERTIES)) || {};
  const explicit = props.KOLLEKTSIYA || props.COLLECTION || (item && item.collection) || '';
  if (String(explicit).trim()) return String(explicit).trim().replace(/\s+/g, ' ');
  const first = String((item && item.name) || '').trim().split(/\s+/)[0];
  return first ? first.replace(/[,.:;]+$/, '') : '';
}

// Тот же идентификатор товара, что в каталоге: префикс кабинета + номер товара поставщика.
function productIdOf(hostname, supplierId) {
  return String(hostname).split('.')[0] + '-' + String(supplierId);
}

const COUNTRY_CATEGORY = { 'Турция': 'turkey', 'Иран': 'iran', 'Китай': 'other', 'Индия': 'other', 'Узбекистан': 'other', 'Россия': 'other' };

// Сравнение ленты поставщика с каталогом. feed — { hostname: { products: [...] } }.
// completeHosts — хосты, обход которых закончился полностью: только по ним можно говорить
// «товар исчез», иначе сетевой сбой выглядел бы как распродажа склада.
function detect({ catalog = [], feed = {}, completeHosts = null } = {}) {
  const catalogIds = new Set(catalog.map(p => String(p.id)));
  const catalogCollections = new Set();
  const byHost = new Map(); // хост → товары каталога
  for (const p of catalog) {
    const key = String(p.collection || '').trim();
    if (key) catalogCollections.add(key.toUpperCase());
    const host = String(p.supplier || '');
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push(p);
  }

  const newProducts = [];
  const goneProducts = [];
  const newCollections = new Map(); // ключ ← коллекция

  for (const [hostname, data] of Object.entries(feed || {})) {
    const products = (data && data.products) || [];
    const hostIds = new Set();
    for (const item of products) {
      const id = String(item.id || '').includes('-') ? String(item.id) : productIdOf(hostname, item.supplierId || item.id);
      hostIds.add(id);
      const collection = collectionOf(item);
      if (catalogIds.has(id)) continue;
      newProducts.push({ id, host: hostname, collection, name: String(item.name || ''), sizes: (item.sizes || []).length, sourceUrl: item.sourceUrl || '' });
      if (!collection || catalogCollections.has(collection.toUpperCase())) continue;
      const key = hostname.split('.')[0] + ':' + collection.toUpperCase();
      if (!newCollections.has(key)) newCollections.set(key, { id: key, host: hostname, title: collection, country: String(item.country || ''), models: [], sizes: 0 });
      const entry = newCollections.get(key);
      entry.models.push({ id, name: String(item.name || ''), sku: String(item.sku || ''), sourceUrl: item.sourceUrl || '', sizes: (item.sizes || []).slice(0, 40) });
      entry.sizes += (item.sizes || []).length;
    }
    // «Товар исчез» говорим только когда обход хоста полный и лента непустая.
    const complete = completeHosts ? completeHosts.has(hostname) : true;
    if (complete && products.length) {
      for (const p of byHost.get(hostname) || []) {
        if (hostIds.has(String(p.id))) continue;
        goneProducts.push({ id: String(p.id), host: hostname, collection: String(p.collection || ''), name: String(p.name || '') });
      }
    }
  }
  const collections = [...newCollections.values()].map(c => ({ ...c, models: c.models.slice(0, 300) }));
  return { newProducts, goneProducts, collections };
}

// Одна строка на вид изменения и день: повторные обходы в тот же день не плодят записи.
// Возвращает только те коллекции, которые встретились впервые — по ним и уходит уведомление.
async function record(p, { report, detected, host = null } = {}) {
  const out = { logged: 0, collections: [] };
  // День считаем в коде, а не через current_date: сравнение даты с меткой времени
  // по-разному работает в PostgreSQL и в тестовом движке, а дедупликация должна быть одинаковой.
  const day = new Date().toISOString().slice(0, 10);
  if (!p || !detected) return out;
  const rows = [];
  if (detected.newProducts.length) rows.push({ kind: 'products.new', ref: host || '*', title: 'Новые модели у поставщика', counts: { models: detected.newProducts.length }, data: detected.newProducts.slice(0, 50) });
  if (detected.goneProducts.length) rows.push({ kind: 'products.gone', ref: host || '*', title: 'Товары исчезли из ассортимента', counts: { models: detected.goneProducts.length }, data: detected.goneProducts.slice(0, 50) });
  if (report && report.priceChanges) rows.push({ kind: 'prices.changed', ref: host || '*', title: 'Изменились закупочные цены', counts: { variants: report.priceChanges }, data: {} });
  if (report && report.restocked) rows.push({ kind: 'stock.restocked', ref: host || '*', title: 'Товар снова в наличии', counts: { variants: report.restocked }, data: {} });
  for (const r of rows) {
    // Одна запись на вид изменения и день: сначала пытаемся обновить сегодняшнюю,
    // и только если её нет — создаём. Так повторный обход не раздувает журнал.
    const upd = await p.query(
      'UPDATE mirazh_supplier_changes SET counts=$4, data=$5, title=$6, run_at=now() WHERE kind=$1 AND ref=$2 AND run_day=$3 RETURNING id',
      [r.kind, r.ref, day, JSON.stringify(r.counts || {}), JSON.stringify(r.data || []), r.title]
    ).catch(() => ({ rows: [] }));
    if (upd.rows.length) { out.logged++; continue; }
    const ins = await p.query(
      'INSERT INTO mirazh_supplier_changes(id,run_at,host,kind,ref,title,counts,data,run_day) VALUES($1,now(),$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [randomUUID(), host, r.kind, r.ref, r.title, JSON.stringify(r.counts || {}), JSON.stringify(r.data || []), day]
    ).catch(() => ({ rows: [] }));
    if (ins.rows.length) out.logged++;
  }
  for (const c of detected.collections) {
    // Проверяем существование явно: конфликт по ключу поддерживается не всеми СУБД,
    // а уведомление должно уходить ровно один раз — в день первого обнаружения.
    const had = await p.query('SELECT id FROM mirazh_supplier_collections WHERE id=$1', [c.id]).catch(() => ({ rows: [] }));
    if (had.rows.length) continue;
    const ins = await p.query(
      `INSERT INTO mirazh_supplier_collections(id,host,title,country,models,sizes,samples,state)
       VALUES($1,$2,$3,$4,$5,$6,$7,'new')
       ON CONFLICT (id) DO NOTHING
       RETURNING id,host,title,country,models,sizes,state`,
      [c.id, c.host, c.title, c.country || null, c.models.length, c.sizes, JSON.stringify(c.models)]
    ).catch(() => ({ rows: [] }));
    if (ins.rows.length) out.collections.push({ ...ins.rows[0], samples: c.models });
  }
  return out;
}

// Открытые коллекции, по которым владелец ещё не принял решение: для напоминаний и отчётов.
async function pending(p, { days = 14 } = {}) {
  const rows = (await p.query(
    "SELECT id,host,title,country,models,sizes,state,first_seen FROM mirazh_supplier_collections WHERE state='new' AND first_seen > now() - ($1 || ' days')::interval ORDER BY first_seen DESC",
    [String(Math.max(1, Number(days) || 14))]
  )).rows;
  return rows;
}

module.exports = { collectionOf, productIdOf, detect, record, pending, COUNTRY_CATEGORY };
