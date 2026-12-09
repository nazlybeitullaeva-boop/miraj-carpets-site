#!/usr/bin/env node
'use strict';
// Фоновые задачи владельца: напоминания о продлении, пороги токенов, уведомления о поступлении.
//
// Запуск: node scripts/cron.cjs [reminders|tokens|sla|restock|all]
// Всё работает без LLM-токенов и без автосписаний: только чтение состояния из PostgreSQL,
// шаблонные тексты и уведомления в Telegram владельцу.
const mode = process.argv[2] || 'all';

async function main() {
  const { db } = require('../lib/db.cjs');
  const notifyMod = require('../lib/notify.cjs');
  const p = await db();
  await p.query(require('../lib/schema.cjs'));
  const notify = payload => notifyMod.notify(p, payload);
  const out = { mode };

  if (mode === 'all' || mode === 'reminders') {
    const infra = require('../lib/infra.cjs');
    out.reminders = await infra.runReminders(p, { notify });
  }
  if (mode === 'all' || mode === 'tokens') {
    const usage = await require('../lib/ai-usage.cjs').report(p);
    out.tokens = await require('../lib/token-alerts.cjs').check(p, usage.reportedTokens, { notify });
  }
  if (mode === 'all' || mode === 'sla') {
    // Заявки, которые висят без ответа дольше 15 минут: одно напоминание на заявку.
    out.sla = await require('../lib/sla.cjs').runSla(p, { minutes: Number(process.env.SLA_MINUTES) || 15 });
  }
  if (mode === 'all' || mode === 'restock') {
    // Товары, вернувшиеся в наличие за последние сутки: подписчикам — один раз, владельцу — если нет Telegram у покупателя.
    const events = await require('../lib/events.cjs').since(p, { kind: 'stock.restocked', after: new Date(Date.now() - 86400e3), limit: 200 });
    const restock = require('../lib/restock.cjs');
    const telegram = require('../lib/telegram.cjs');
    const catalog = require('../data/catalog.json');
    const byId = new Map(catalog.map(x => [x.id, x]));
    const sent = [];
    for (const e of events) {
      const product = byId.get(e.productId);
      const res = await restock.notifyRestocked(p, {
        productId: e.productId,
        size: e.data && e.data.size,
        name: product ? product.name : e.productId,
        url: product ? `${(process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '')}/?product=${encodeURIComponent(product.id)}` : '',
        send: (chat, text) => telegram.send(chat, text, {}, globalThis.fetch),
        notify
      });
      sent.push({ productId: e.productId, ...res });
    }
    out.restock = { events: events.length, sent };
  }
  // Доставка накопленных уведомлений (повторяет попытки при сбоях Telegram).
  try { out.delivered = await notifyMod.deliver(p); } catch { out.delivered = 0; }
  console.log(JSON.stringify({ event: 'kilim.cron', ...out }));
}

main().catch(e => { console.error(JSON.stringify({ event: 'kilim.cron.failed', error: String((e && e.message) || e).slice(0, 300) })); process.exit(1); });
