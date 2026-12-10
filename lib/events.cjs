'use strict';
// Единый журнал значимых событий магазина: склад, заказы, подписки, ИИ-токены, инфраструктура.
// Пишется в mirazh_events (kind + data) и используется обработчиками: уведомления владельцу,
// письма «снова в наличии», напоминания о продлении. Никаких LLM-вызовов — только данные и шаблоны.
const { randomUUID } = require('node:crypto');

const KINDS = {
  'stock.changed': 'Наличие изменилось',
  'stock.restocked': 'Товар снова в наличии',
  'stock.failed': 'Поставщик не ответил',
  'stock.price_changed': 'Изменилась закупочная цена',
  'catalog.collection_new': 'Новая коллекция у поставщика',
  'catalog.products_added': 'Коллекция добавлена в каталог',
  'order.created': 'Новый заказ',
  'order.paid': 'Заказ оплачен',
  'ai.balance_low': 'Заканчиваются токены ИИ',
  'ai.tokens_threshold': 'Порог расхода токенов',
  'ai.provider_unavailable': 'Провайдер ИИ недоступен',
  'infra.due': 'Пора продлить',
  'infra.paid': 'Оплата внесена',
  'infra.snoozed': 'Напоминание отложено'
};

async function emit(p, kind, data = {}) {
  if (!KINDS[kind]) throw Object.assign(new Error('Неизвестное событие: ' + kind), { status: 400 });
  const id = randomUUID();
  await p.query(
    'INSERT INTO mirazh_events(id,visitor_id,customer_id,kind,product_id,data) VALUES($1,$2,$3,$4,$5,$6)',
    [id, data.visitorId || null, data.customerId || null, kind, data.productId || null, JSON.stringify(data)]
  );
  return { id, kind, data };
}

async function since(p, { kind, after, limit = 100 } = {}) {
  const rows = kind
    ? (await p.query('SELECT * FROM mirazh_events WHERE kind=$1 AND created_at > $2 ORDER BY created_at LIMIT $3', [kind, after || new Date(0), limit])).rows
    : (await p.query('SELECT * FROM mirazh_events WHERE created_at > $1 ORDER BY created_at LIMIT $2', [after || new Date(0), limit])).rows;
  return rows.map(r => ({ id: r.id, kind: r.kind, productId: r.product_id, data: r.data, createdAt: r.created_at }));
}

module.exports = { KINDS, emit, since };
