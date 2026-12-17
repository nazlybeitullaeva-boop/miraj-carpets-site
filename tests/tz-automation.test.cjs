process.env.AI_ASSISTANT_ENABLED = 'true';
// ТЗ §1–§14: automation — supplier sync time, owner-only buttons, new-collection detection and
// decisions, the mandatory price-per-m² flow with live verification, undo, and stock control.
// Isolated pg-mem data; no network, no real payments.
const test = require('node:test'), assert = require('node:assert/strict'); const { newDb } = require('pg-mem');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = 'postgres://unit-test'; process.env.OWNER_API_TOKEN = 'unit-owner';
process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'C'.repeat(35); process.env.TELEGRAM_CHAT_ID = '999';
process.env.CRON_SECRET = 'unit-cron';
delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; delete process.env.GEMINI_CHAT_MODEL;
const fs = require('node:fs');
const memory = newDb(); const { Pool } = memory.adapters.createPg(); global.__mirazhTestPool = new Pool();
const origin = 'https://kilim.site';
const api = require('../api/catalog.js'), tg = require('../lib/telegram.cjs'), NC = require('../lib/new-collections.cjs'), notifyLib = require('../lib/notify.cjs');
const pool = () => global.__mirazhTestPool;
async function request(body, headers = {}, query) {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await api({ method: 'POST', body, query, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': '10.9.0.1', ...headers } }, res); return { status, data };
}
const key = { authorization: 'Bearer unit-owner' };
const hook = update => request(update, { 'x-telegram-bot-api-secret-token': tg.webhookSecret() }, { hook: 'telegram' });
let sent = [];
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  const u = String(url);
  if (/api\.telegram\.org/.test(u)) { const m = u.split('/').pop(); sent.push({ m, body: opts && opts.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : {} }); return { ok: true, json: async () => ({ ok: true, result: {} }) }; }
  return { ok: true, json: async () => ({ ok: true, result: {} }) };
};
test.after(() => { global.fetch = realFetch; });

test('§1: supplier sync daily at 04:00 Moscow; the new-collection check follows at 04:15', () => {
  const wf = fs.readFileSync('.github/workflows/sync-stock.yml', 'utf8');
  assert.match(wf, /cron: '0 1 \* \* \*'/, 'sync moved to 04:00 MSK');
  assert.doesNotMatch(wf, /cron: '23 3 \* \* \*'/, 'the old 06:23 schedule is gone');
  const v = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
  const cron = (v.crons || []).find(c => String(c.path).includes('cron=collections'));
  assert.ok(cron, 'the collections cron exists');
  assert.equal(cron.schedule, '15 1 * * *');
});

test('§2/§12: the webhook accepts callback_query; only the verified owner chat can press admin buttons', async () => {
  sent = [];
  let r = await request({ action: 'telegram-connect' }, key);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const setHook = sent.find(x => x.m === 'setWebhook');
  assert.ok(setHook.body.allowed_updates.includes('callback_query'), 'buttons are delivered');
  assert.ok(setHook.body.allowed_updates.includes('business_message'), 'business chats stay');

  // A new collection → the batch DM with five buttons (§2), stored under a short id (64-byte limit).
  const list = [{ id: 'zen-1', collection: 'ZENIT', supplier: 'kovry-opt.ru', country: 'Турция', photos: [{ src: 'https://kovry-opt.ru/z.jpg' }], sizes: [] },
    { id: 'zen-2', collection: 'ZENIT', supplier: 'kovry-opt.ru', country: 'Турция', photos: [], sizes: [] }];
  const seeded = await NC.detect(pool(), [{ id: 'old-1', collection: 'AMANA', supplier: 'kovry-opt.ru', country: 'Турция', photos: [], sizes: [] }]);
  assert.equal(seeded.seeded, true, '§13: the first run records the baseline and notifies about nothing');
  const r1 = await NC.run(pool(), list, { notify: notifyLib.notify, siteUrl: origin, today: '2026-12-10' });
  assert.equal(r1.notified, 1);
  const note = (await pool().query("SELECT * FROM mirazh_notifications WHERE title LIKE 'Новые коллекции%' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.ok(note, '§2: one compact DM');
  assert.match(note.body, /ZENIT/); assert.match(note.body, /2 моделей/); assert.match(note.body, /kovry-opt\.ru/);
  assert.ok(note.photo, 'the original photo of the first model');
  const kb = note.reply_markup.inline_keyboard;
  assert.equal(kb.flat().length, 5, '§2 exactly five buttons');
  assert.deepEqual(kb.flat().map(b => b.text), ['Посмотреть', 'Добавить всю', 'Выбрать отдельные', 'Не добавлять', 'Решить позже']);
  const data = kb.flat().map(b => b.callback_data).filter(Boolean);
  assert.ok(data.every(d => Buffer.byteLength(d) <= 64), 'callback_data fits the Telegram limit');

  // The same day: no second DM (dedupe), a deferred batch re-notifies the next day (§13).
  await NC.run(pool(), list, { notify: notifyLib.notify, siteUrl: origin, today: '2026-12-10' });
  let count = (await pool().query("SELECT count(*)::int AS n FROM mirazh_notifications WHERE title LIKE 'Новые коллекции%'")).rows[0].n;
  assert.equal(count, 1, '§13: one message per batch per day');
  await NC.run(pool(), list, { notify: notifyLib.notify, siteUrl: origin, today: '2026-12-11' });
  count = (await pool().query("SELECT count(*)::int AS n FROM mirazh_notifications WHERE title LIKE 'Новые коллекции%'")).rows[0].n;
  assert.equal(count, 2, '§13: a deferred batch reminds once a day, never more often');

  // A stranger's press changes nothing (§12 server-side check).
  sent = [];
  const cbData = data[1]; // coll:add_all:…
  await hook({ callback_query: { id: 'cb1', from: { id: 5, first_name: 'Чужой' }, data: cbData } });
  const denied = sent.find(x => x.m === 'answerCallbackQuery');
  assert.ok(denied && denied.body.text === 'Нет доступа.', 'the forged press is refused');
  assert.equal(await NC.setting(pool(), NC.K_PENDING), null, 'no pending price question was created');

  // The owner's press is accepted: the decision is stored server-side (§12/§13).
  sent = [];
  const addAll = data[0]; // coll:add_all:…
  await hook({ callback_query: { id: 'cb2', from: { id: 999, first_name: 'Кемал' }, data: addAll } });
  const ok = sent.find(x => x.m === 'answerCallbackQuery');
  assert.ok(ok && /Спрошу цену/.test(ok.body.text), '§3: «Добавить всю» opens the mandatory price question');
  const pending = await NC.setting(pool(), NC.K_PENDING);
  assert.ok(pending && pending.names.includes('ZENIT') && pending.mode === 'all');
  const asked = sent.find(x => x.m === 'sendMessage');
  assert.ok(asked && /Какую цену за квадратный метр устанавливаем\?/.test(asked.body.text), '§3: the question is asked in the owner chat');
});

test('§3/§12: «по 4500 за квадрат» publishes the price, verifies it live, and «отменить цену» undoes it', async () => {
  const owner = require('../lib/owner-agent.cjs');
  const ctx = { pool: pool(), chatId: '999', fetch: global.fetch };
  // An ordinary message while the price question is open is NOT hijacked.
  const ordinary = await owner.handle({ text: 'Сколько заявок сегодня?' }, { ...ctx });
  assert.ok(!/4500/.test(ordinary), 'the general assistant still answers ordinary questions');
  // The price answer (§3): always asked, plain language, per-batch or per-collection.
  sent = [];
  const reply = await owner.handle({ text: 'по 4500 за квадрат' }, { ...ctx });
  assert.match(reply, /Опубликовано:/, 'success is reported only after verification');
  assert.match(reply, /ZENIT — 4[\s ]?500 ₽\/м²/);
  const pricing = (await pool().query("SELECT value FROM mirazh_settings WHERE key='pricing'")).rows[0].value;
  assert.equal(pricing.ZENIT.pricePerM2, 4500); assert.equal(pricing.ZENIT.hidden, false);
  const live = await require('../api/catalog.js').effectivePricing(pool());
  assert.equal(live.collections.ZENIT.pricePerM2, 4500, '§4–§6: the live pricing actually contains it');
  assert.equal(await NC.setting(pool(), NC.K_PENDING), null, 'the question is closed');
  const audit = (await pool().query("SELECT count(*)::int AS n FROM mirazh_audit WHERE action='pricing' AND product_id='ZENIT'")).rows[0].n;
  assert.ok(audit >= 1, '§12: change history');
  // §13: decided → never reported as new again.
  const again = await NC.detect(pool(), [{ id: 'zen-1', collection: 'ZENIT', supplier: 'kovry-opt.ru', country: 'Турция', photos: [], sizes: [] }]);
  assert.equal(again.added.length, 0, 'a decided collection leaves the «new» list');
  // §12 undo: the previous state is restored from the audit history.
  const undo = await owner.handle({ text: 'отменить цену ZENIT' }, { ...ctx });
  assert.match(undo, /Отменил: ZENIT/);
  const after = (await pool().query("SELECT value FROM mirazh_settings WHERE key='pricing'")).rows[0].value;
  assert.ok(!after.ZENIT || after.ZENIT.pricePerM2 !== 4500, 'the price is reverted');
});

test('§7: the owner sees new collections in plain language and hides/restores a rug only after «да»', async () => {
  const owner = require('../lib/owner-agent.cjs');
  const ctx = { pool: pool(), chatId: '999', fetch: global.fetch };
  // A brand-new collection arrives with NO price yet — it must still be detected (raw catalog).
  const catalog = require('../data/catalog.json');
  const injected = [
    { id: 'gr-1', sku: 'GR-1', name: 'GRANDE 1001 BEIGE', collection: 'GRANDE', country: 'Турция', supplier: 'kovry-opt.ru', photos: [{ src: 'https://kovry-opt.ru/g1.jpg' }], sizes: [] },
    { id: 'gr-2', sku: 'GR-2', name: 'GRANDE 1002 RED', collection: 'GRANDE', country: 'Турция', supplier: 'kovry-opt.ru', photos: [], sizes: [] },
    { id: 'gr-3', sku: 'GR-3', name: 'GRANDE 1003 BLUE', collection: 'GRANDE', country: 'Турция', supplier: 'kovry-opt.ru', photos: [], sizes: [] }
  ];
  catalog.push(...injected);
  try {
  await NC.saveSetting(pool(), NC.K_BASE, ['AMANA']);
  const view = await owner.handle({ text: 'новые коллекции?' }, { ...ctx });
  assert.match(view, /GRANDE/); assert.match(view, /3 модели|3 моделей/);
  // Direct price change for a named collection (§7) — no pending needed.
  const priced = await owner.handle({ text: 'цену GRANDE по 5200 за квадрат' }, { ...ctx });
  assert.match(priced, /GRANDE — 5[\s ]?200 ₽\/м²/);
  const live = await require('../api/catalog.js').effectivePricing(pool());
  assert.equal(live.collections.GRANDE.pricePerM2, 5200);
  // Stock: read is free, hide waits for «да» (§7 + §12).
  const prod = require('../data/catalog.json')[0];
  const read = await owner.TOOLS.stock(ctx, { id: prod.id });
  assert.ok(!read.error, JSON.stringify(read));
  const hide = await owner.TOOLS.stock(ctx, { id: prod.id, status: 'скрыть' });
  assert.equal(hide.needsConfirmation, true, '§12: a change needs the owner\'s «да»');
  const confirmed = await owner.answer('да', [], ctx);
  assert.match(confirmed, /Готово/);
  const st = (await pool().query("SELECT value FROM mirazh_settings WHERE key='stock'")).rows[0].value;
  assert.equal(st[prod.id].status, 'hidden', '§7: the rug is hidden — and never restored automatically');
  const denied = await owner.TOOLS.stock(ctx, { id: 'kovry-opt-not-exist', status: 'скрыть' });
  assert.ok(denied.error, 'unknown products are refused');
  } finally {
    for (const x of injected) { const i = catalog.indexOf(x); if (i >= 0) catalog.splice(i, 1); }
  }
});

test('§9: the hot handover line is exact and never asks for requisites or delivery details', () => {
  const hot = require('../lib/hot.cjs');
  assert.equal(hot.REPLY, 'Оплату и доставку с вами лично согласует Кемал: @Kemal_Mark_X. Информацию о выбранном ковре я уже передала ему.');
  const M = require('../lib/manager.cjs');
  const sys = M.chatSystem();
  assert.doesNotMatch(sys, /попроси точный адрес/, '§9: no address/floor/intercom collection');
  assert.match(sys, /НЕ спрашивай/, '§9: name/phone/address are never asked');
  assert.match(sys, /реквизиты не называй/, '§9: no requisites');
});
