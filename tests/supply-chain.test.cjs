'use strict';
// ТЗ §1–4, §6–9, §23–28: склад по вариантам в PostgreSQL, события, подписки «сообщите, когда появится»,
// реестр инфраструктуры с напоминаниями и кнопками, пороги токенов, реальная заявка из ассистента.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://unit-test';
process.env.SITE_URL = 'https://kilim.site';
process.env.AI_MONTHLY_TOKENS = '1000000';

const memory = newDb();
const { Pool } = memory.adapters.createPg();
global.__mirazhTestPool = new Pool();
const pool = () => global.__mirazhTestPool;

const inv = require('../lib/inventory.cjs');
const events = require('../lib/events.cjs');
const restock = require('../lib/restock.cjs');
const infra = require('../lib/infra.cjs');
const alerts = require('../lib/token-alerts.cjs');

test.before(async () => { await pool().query(require('../lib/schema.cjs')); });

const product = (id, sizes) => ({
  id, name: 'Ковёр ' + id, sku: id.toUpperCase() + '_A', collection: 'Test',
  supplier: 'kovry-opt', sizes:sizes.map(s=>({...s,stockCheckedAt:new Date().toISOString()}))
});

test('склад по вариантам: количество только из данных поставщика, статусы по количеству', () => {
  assert.equal(inv.statusOf({ qty: 8, checkedAt:new Date().toISOString() }), 'in');
  assert.equal(inv.statusOf({ qty: 2, checkedAt:new Date().toISOString() }), 'low');
  assert.equal(inv.statusOf({ qty: 0 }), 'out');
  assert.equal(inv.statusOf({ qty: null }), 'unknown', 'нет числа — «уточняется», а не «нет в наличии»');
  assert.equal(inv.statusOf({ qty: null, supplierStatus: 'Нет в наличии' }), 'out', 'поставщик прямо сказал «нет»');
  assert.equal(inv.statusOf({ qty: 5, forced: 'order' }), 'order', 'решение владельца перекрывает расчёт');

  const rows = inv.snapshotOf([product('p1', [
    { label: '2x3 м', stockQty: 7, retailPrice: 21000, purchasePrice: 12000 },
    { label: '2x4 м', stockQty: null, retailPrice: 28000 }
  ])]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].variantId, 'p1::2x3 м');
  assert.equal(rows[0].status, 'in');
  assert.equal(rows[1].status, 'unknown');
  assert.equal(rows[1].qty, null, 'количество не выдумывается');
});

test('дедупликация и diff: повторный снимок не считается изменением, возврат в наличие — событие', () => {
  const snap = inv.snapshotOf([product('p2', [{ label: '2x3 м', stockQty: 4 }])]);
  const dup = inv.dedupe([...snap, ...snap]);
  assert.equal(dup.length, 1);

  const before = [{ variant_id: 'p2::2x3 м', product_id: 'p2', qty: 0, status: 'out' }];
  const stats = inv.diff(before, inv.snapshotOf([product('p2', [{ label: '2x3 м', stockQty: 4 }])]));
  assert.equal(stats.restocked, 1);
  assert.ok(stats.events.some(e => e.kind === 'stock.restocked'));

  const same = inv.diff([{ variant_id: 'p2::2x3 м', product_id: 'p2', qty: 4, status: 'in' }], inv.snapshotOf([product('p2', [{ label: '2x3 м', stockQty: 4 }])]));
  assert.equal(same.changed, 0);
  assert.equal(same.unchanged, 1);
});

test('синхронизация в PostgreSQL: транзакция, история, события, повторный запуск идемпотентен', async () => {
  const p = pool();
  const emitted = [];
  const emit = async (kind, data) => { emitted.push(kind); await events.emit(p, kind, data); };
  const first = await inv.applySnapshot(p, inv.snapshotOf([product('p3', [{ label: '2x3 м', stockQty: 5 }, { label: '2x4 м', stockQty: 0 }])]), { source: 'test-import', emit });
  assert.equal(first.applied, 2);
  assert.equal(first.stats.created, 2);

  const live = await inv.availability(p, { productId: 'p3' });
  assert.equal(live.length, 2);
  const inStock = live.find(v => v.size === '2x3 м');
  assert.equal(inStock.status, 'in');
  assert.equal(inStock.label, 'В наличии');
  assert.equal(inStock.stale, false);
  assert.equal(live.find(v => v.size === '2x4 м').status, 'out');

  const second = await inv.applySnapshot(p, inv.snapshotOf([product('p3', [{ label: '2x3 м', stockQty: 5 }, { label: '2x4 м', stockQty: 0 }])]), { emit });
  assert.equal(second.stats.changed, 0, 'тот же снимок — без изменений');

  const back = await inv.applySnapshot(p, inv.snapshotOf([product('p3', [{ label: '2x3 м', stockQty: 5 }, { label: '2x4 м', stockQty: 3 }])]), { emit });
  assert.equal(back.stats.restocked, 1);
  assert.ok(emitted.includes('stock.restocked'));

  const hist = await inv.history(p, { variantId: 'p3::2x4 м' });
  assert.ok(hist.length >= 1, 'история изменения пишется');
  assert.equal(hist[0].qty, 3);

  const run = await inv.lastRun(p);
  assert.equal(run.status, 'ok');
  assert.ok(run.stats);
  assert.equal(inv.worstOf(live), 'in', 'бейдж товара: лучший статус среди размеров');
});

test('сбой поставщика не стирает данные: пустой снимок отменяется, старые значения остаются', async () => {
  const p = pool();
  const res = await inv.applySnapshot(p, [], { source: 'broken-supplier' });
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'empty-snapshot');
  const live = await inv.availability(p, { productId: 'p3' });
  assert.equal(live.length, 2, 'последние подтверждённые данные на месте');
});

test('подписка «сообщите, когда появится»: телефон или Telegram, одноразовая ссылка, антиспам', async () => {
  const p = pool();
  const sub = await restock.subscribe(p, { productId: 'p3', size: '2x4 м', phone: '8 978 000-11-22' }, { botUsername: 'carpets_manager_bot' });
  assert.equal(sub.state, 'awaiting_confirm');
  assert.equal(sub.needsTelegramConfirm, true);
  assert.match(sub.telegramLink, /^https:\/\/t\.me\/carpets_manager_bot\?start=r_/);

  const code = sub.telegramLink.split('start=r_')[1];
  assert.ok(restock.parseStartPayload('r_' + code));
  assert.equal(restock.parseStartPayload('evil'), null);

  const confirmed = await restock.confirm(p, code, '55501');
  assert.equal(confirmed.ok, true);
  const again = await restock.confirm(p, code, '55502');
  assert.equal(again.ok, false, 'ссылка одноразовая');

  const waiting = await restock.list(p, { state: 'waiting' });
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].telegramChat, '55501');

  const messages = [];
  const notifyCalls = [];
  const send = async (chat, text) => { messages.push({ chat, text }); };
  const notify = async payload => { notifyCalls.push(payload); };
  const first = await restock.notifyRestocked(p, { productId: 'p3', size: '2x4 м', name: 'Ковёр p3', url: 'https://kilim.site/?product=p3', send, notify });
  assert.equal(first.total, 1);
  assert.equal(messages.length, 1);
  assert.match(messages[0].text, /Снова в наличии/);

  const second = await restock.notifyRestocked(p, { productId: 'p3', size: '2x4 м', name: 'Ковёр p3', send, notify });
  assert.equal(second.sent.length, 0, 'второй раз о том же товаре не пишем');

  // Телефонный подписчик без Telegram: владельцу уходит звонок-задача, покупателю ничего.
  const phoneOnly = await restock.subscribe(p, { productId: 'p3', phone: '+7 978 111-22-33' });
  assert.equal(phoneOnly.state, 'awaiting_confirm');
  const ownerNotified = await restock.notifyRestocked(p, { productId: 'p3', name: 'Ковёр p3', send: async () => { throw new Error('не должен звонить в Telegram'); }, notify });
  assert.ok(ownerNotified.sent.some(x => x.via === 'owner'));
  assert.ok(notifyCalls.some(n => n.category === 'lead'));
});

test('инфраструктура: даты владельца, напоминания 7/3/1/0 один раз, продление сдвигает дату', async () => {
  const p = pool();
  const vps = await infra.save(p, {
    id: 'infra-test-vps', kind: 'vps', name: 'Сервер KILIM (VPS)', provider: 'Moscow Server',
    amount: 307, period: 'monthly', paidUntil: '2027-01-06T11:22:00.000Z', reminderDays: [7, 3, 1, 0], responsible: 'Кемал',
    accountUrl: 'https://my.msk.sh/'
  }, 'test');
  assert.equal(vps.amount, 307);

  const sent = [];
  const notify = async n => { sent.push(n); };
  // 30.12.2026 — за 7 дней: напоминание уходит с кнопками.
  const week = await infra.runReminders(p, { notify, now: new Date('2026-12-30T06:00:00Z') });
  assert.equal(week.sent.length, 1);
  assert.equal(week.sent[0].threshold, 7);
  assert.match(week.sent[0].text, /через 7 дней необходимо продлить Сервер KILIM \(VPS\)/);
  assert.match(week.sent[0].text, /307 ₽/);
  assert.match(week.sent[0].text, /https:\/\/my\.msk\.sh\//);
  assert.ok(sent[0].keyboard.inline_keyboard[0].some(b => b.text === 'Оплачено' && /^infra:paid:/.test(b.callback_data)));
  assert.ok(sent[0].keyboard.inline_keyboard[0].some(b => b.text === 'Напомнить позже'));

  const repeat = await infra.runReminders(p, { notify, now: new Date('2026-12-30T12:00:00Z') });
  assert.equal(repeat.sent.length, 0, 'то же напоминание не дублируется');

  const overdue = await infra.runReminders(p, { notify, now: new Date('2027-01-06T09:00:00Z') });
  assert.equal(overdue.sent.length, 1);
  assert.equal(overdue.sent[0].threshold, 0);

  const paid = await infra.markPaid(p, { id: vps.id, actor: 'test', amount: 307 });
  assert.equal(new Date(paid.paidUntil).toISOString().slice(0, 10), '2027-02-06', 'дата продлена на месяц');
  const after = await infra.runReminders(p, { notify, now: new Date('2027-01-07T09:00:00Z') });
  assert.equal(after.sent.length, 0, 'после продления новых напоминаний нет');

  const snoozed = await infra.snooze(p, { id: vps.id, days: 1 });
  assert.equal(snoozed.snoozedDays, 1);
  const items = await infra.list(p);
  assert.ok(items.some(i => i.id === vps.id && i.responsible === 'Кемал'));
});

test('реестр не выдумывает данные: стоимость домена остаётся пустой', async () => {
  const p = pool();
  const domain = await infra.save(p, { id: 'infra-test-domain', kind: 'domain', name: 'Домен kilim.site', provider: 'REG.RU', period: 'yearly', paidUntil: '2027-12-06T00:00:00+03:00', amount: null }, 'test');
  assert.equal(domain.amount, null);
  const list = await infra.list(p);
  const found = list.find(i => i.id === 'infra-test-domain');
  assert.equal(found.amount, null);
  assert.equal(found.periodLabel, 'каждый год');
  assert.throws(() => infra.validate({ name: '', kind: 'vps' }), /название/);
});

test('пороги токенов 30/15/5/0: по одному разу за период, без выдуманного баланса', async () => {
  const p = pool();
  assert.equal(alerts.remaining(650000, 1000000), 35);
  assert.equal(alerts.crossed(35, []), null);
  assert.equal(alerts.crossed(28, []), 30);
  assert.equal(alerts.crossed(28, [30]), null);
  assert.equal(alerts.crossed(3, [30, 15]), 5);
  assert.equal(alerts.crossed(0, [30, 15, 5]), 0);

  const sent = [];
  const notify = async n => { sent.push(n); };
  const first = await alerts.check(p, 720000, { notify });
  assert.equal(first.threshold, 30);
  assert.match(first.text, /по нашей оценке/, 'это оценка, а не баланс провайдера');
  await alerts.check(p, 730000, { notify });
  assert.equal(sent.length, 1, 'повторно тот же порог не отправляется');

  const empty = await alerts.check(p, 1200000, { notify });
  assert.equal(empty.threshold, 0);
  assert.match(empty.text, /израсходован/);
});

test('реальная заявка из ассистента: без телефона не создаём, повтор не дублирует, событие пишется', async () => {
  const p = pool();
  const orderDraft = require('../lib/order-draft.cjs');
  const leads = require('../lib/leads.cjs');
  const pricing = { collections: require('../data/pricing.json').collections };
  const createLead = body => leads.create(p, body, pricing);

  // Реальный товар из каталога: заявка проверяется той же валидацией, что и заказ с сайта.
  const real = require('../data/catalog.json').find(x => (x.sizes || []).some(v => !/дорожка/.test(v.label)));
  const realSize = real.sizes.find(v => !/дорожка/.test(v.label)).label;
  const noPhone = await orderDraft.create(p, { productId: real.id, size: realSize, qty: 1 }, { createLead, chatKey: 'tg:9001', channel: 'telegram' });
  assert.equal(noPhone.ok, false);
  assert.equal(noPhone.needsContact, true);
  assert.match(noPhone.ask, /телефон/);
  assert.equal((await p.query("SELECT count(*)::int AS n FROM mirazh_leads WHERE kind='order'")).rows[0].n, 0, 'фиктивный заказ не создан');

  const created = await orderDraft.create(p, { productId: real.id, size: realSize, qty: 1, name: 'Ольга', phone: '8 978 555-44-33', city: 'Москва' }, { createLead, chatKey: 'tg:9001', channel: 'telegram' });
  assert.equal(created.ok, true);
  assert.match(created.number, /^З-\d{6}-\d{4}$/);

  const again = await orderDraft.create(p, { productId: real.id, size: realSize, qty: 1, name: 'Ольга', phone: '8 978 555-44-33' }, { createLead, chatKey: 'tg:9001', channel: 'telegram' });
  assert.equal(again.reused, true);
  assert.equal(again.number, created.number, 'второй заказ в том же чате не создаётся');
  assert.equal((await p.query("SELECT count(*)::int AS n FROM mirazh_leads WHERE kind='order'")).rows[0].n, 1);

  const ev = await events.since(p, { kind: 'order.created' });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].data.number, created.number);
});

test('owner-agent: склад, ожидающие поступления, токены и продления — из данных, без выдумок', async () => {
  const p = pool();
  const agent = require('../lib/owner-agent.cjs');
  const pricing = async () => ({ collections: require('../data/pricing.json').collections });
  const list = await require('../lib/ai.cjs').products(pricing, p);
  const sample = list.find(x => x.sizes.length);
  await inv.applySnapshot(p, inv.snapshotOf([{ id: sample.id, name: sample.name, sku: sample.sku, collection: sample.collection, sizes: [
    { label: sample.sizes[0].label, stockQty: 1, stockCheckedAt:new Date().toISOString() }, { label: sample.sizes[1] ? sample.sizes[1].label : '2x3 м', stockQty: 0, stockCheckedAt:new Date().toISOString() }
  ] }]), { source: 'test-owner' });
  const ctx = { pool: p, effectivePricing: pricing, stock: {}, chatId: '777', fetch: async () => ({ ok: true, json: async () => ({}) }) };

  const stock = await agent.TOOLS.stock(ctx, { status: 'low' });
  assert.equal(stock.counts.low >= 1, true, 'мало осталось — видно в отчёте');
  assert.ok(stock.lastSync && stock.lastSync.status === 'ok');
  assert.match(stock.note, /не «нет в наличии»/);

  const waiting = await agent.TOOLS.waiting(ctx, {});
  assert.ok(waiting.total >= 0);
  assert.ok(Array.isArray(waiting.list));

  const tokens = await agent.TOOLS.tokens(ctx);
  assert.match(tokens.note, /не баланс/);
  assert.ok(tokens.thresholds.includes(30));

  const renewals = await agent.TOOLS.renewals(ctx);
  assert.ok(renewals.items.length >= 2, 'сервер и домен в реестре');
  const vps = renewals.items.find(x => /Сервер/.test(x.name));
  assert.equal(vps.amount, '307 ₽');
  assert.match(vps.account, /my\.msk\.sh/);
  assert.match(renewals.note, /Автосписаний нет/);
});
