process.env.AI_ASSISTANT_ENABLED = 'true';
// Sales flow of the ИИ-менеджер (lib/sales.cjs + lib/ai.cjs + Telegram): the scenarios from the owner's brief.
const test = require('node:test'), assert = require('node:assert/strict'); const { newDb } = require('pg-mem');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = 'postgres://unit-test'; process.env.OWNER_API_TOKEN = 'unit-owner';
delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; delete process.env.GEMINI_CHAT_MODEL;
process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'B'.repeat(35); process.env.TELEGRAM_CHAT_ID = '999';
const memory = newDb(); const { Pool } = memory.adapters.createPg(); global.__mirazhTestPool = new Pool();
const origin = 'https://kilim.site';
const api = require('../api/catalog.js'), tg = require('../lib/telegram.cjs'), S = require('../lib/sales.cjs'), ai = require('../lib/ai.cjs');
const pool = () => global.__mirazhTestPool;
async function request(body, headers = {}, query) {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await api({ method: 'POST', body, query, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': headers.ip || '10.2.0.1', ...headers } }, res); return { status, data };
}
const key = { authorization: 'Bearer unit-owner' };
// A fake Telegram + model: records what the bot sends; the model answers with `model.next` (or fails when null).
let sent = [], model = { next: null, prompts: [] };
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  const u = String(url);
  if (/api\.telegram\.org/.test(u)) { const m = u.split('/').pop(); sent.push({ m, body: opts && opts.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : {} }); return { ok: true, json: async () => ({ ok: true, result: {} }) }; }
  const body = JSON.parse(opts.body); model.prompts.push(body.contents.at(-1).parts.at(-1).text);
  if (!model.next) return { ok: false, status: 500, json: async () => ({}) };
  return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(model.next) }] } }] }) };
};
test.after(() => { global.fetch = realFetch; });
const hook = update => request(update, { 'x-telegram-bot-api-secret-token': tg.webhookSecret() }, { hook: 'telegram' });
let chatN = 1000;
// One buyer in the bot chat: say(text) → { text, photos, media, all }
function buyer() {
  const id = ++chatN;
  return async text => {
    sent = [];
    await hook({ message: { chat: { id, type: 'private' }, from: { id, first_name: 'Покупатель' }, text } });
    const mine = sent.filter(x => x.body.chat_id === id); sent = mine;
    const msgs = mine.filter(x => x.m === 'sendMessage').map(x => x.body.text);
    return { text: msgs.join('\n'), order: sent.map(x => x.m).filter(m => m !== 'sendChatAction'), album: sent.find(x => x.m === 'sendMediaGroup'), photo: sent.find(x => x.m === 'sendPhoto'), video: sent.find(x => x.m === 'sendVideo'), id };
  };
}
const stateOf = async id => (await pool().query('SELECT state FROM mirazh_ai_state WHERE chat_key=$1', ['tg:' + id])).rows[0].state;

test('a buyer who does not know what they want: one or two questions about what is missing, never all at once, never twice', async () => {
  const say = buyer();
  let r = await say('Здравствуйте, хочу ковёр, но не знаю какой');
  const q1 = r.text; assert.match(q1, /комнат/); assert.ok((q1.match(/\?/g) || []).length <= 2, q1); assert.doesNotMatch(q1, /скидк/i);
  r = await say('В гостиную');
  assert.doesNotMatch(r.text, /какой комнат/i, 'the room is not asked again'); assert.match(r.text, /размер/);
  const st = await stateOf(r.id); assert.equal(st.stage, 'needs'); assert.equal(st.prefs.room, 'Гостиная');
});

test('first selection: up to 3 options as numbered photos without long descriptions; «не то» → what exactly; new options never repeat rejected ones', async () => {
  const say = buyer();
  let r = await say('Нужен ковёр 2 на 3 в гостиную, бежевый');
  assert.ok(r.album, 'photos as an album'); const n = r.album.body.media.length; assert.ok(n >= 1 && n <= 3, 'options: ' + n);
  assert.match(r.album.body.media[1].caption, /^2\. /, 'each photo is numbered'); assert.ok(r.album.body.media.every(m => m.caption.length < 80), 'no long descriptions');
  assert.ok(r.order.indexOf('sendMediaGroup') < r.order.indexOf('sendMessage'), 'photos first, then «какой номер ближе?»');
  assert.match(r.text, /1\) .+ ₽/); assert.doesNotMatch(r.text, /плотность|основа|узлов/i);
  const first = (await stateOf(r.id)).batch;
  r = await say('Не нравится ничего');
  assert.match(r.text, /Что именно не подошло/); assert.ok(!r.album);
  r = await say('Хочется посветлее, без коричневого');
  const st = await stateOf(r.id);
  assert.equal(st.stage, 'selection'); assert.ok(st.batch.length > 0); assert.ok(st.batch.every(id => !first.includes(id)), 'rejected models are not shown again');
  assert.ok(st.prefs.avoid.includes('Коричневый')); assert.equal(st.prefs.room, 'Гостиная', 'preferences are remembered');
});

test('interest in one model: one main photo as a separate attachment + a structured card from the database; more photos never repeat', async () => {
  const say = buyer();
  await say('Ковёр 2х3 иран классика');
  let r = await say('Второй');
  const st = await stateOf(r.id), list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const p = list.find(x => x.id === st.focus.id);
  assert.ok(r.photo, 'main photo alone'); assert.equal(st.stage, 'interest');
  for (const k of ['Модель: ', 'Размер: ', 'Стоимость: ', 'Страна производства: Иран']) assert.ok(r.text.includes(k), k + '\n' + r.text);
  const size = p.sizes.find(s => s.label === st.focus.size);
  assert.ok(r.text.includes(size.retailPrice.toLocaleString('ru-RU') + ' ₽'), 'the live price');
  if (!(p.specs && p.specs.base)) assert.doesNotMatch(r.text, /Основа:/, 'a missing characteristic is not invented');
  r = await say('А можно ещё фото?');
  const more = r.album ? r.album.body.media : r.photo ? [r.photo.body] : [];
  assert.equal((await stateOf(r.id)).stage, 'interest');
  const firstPhoto = (await stateOf(r.id)).sent[p.id];
  r = await say('Пришлите ещё фото, пожалуйста');
  const again = (await stateOf(r.id)).sent[p.id];
  assert.equal(new Set(again).size, again.length, 'nothing is sent twice');
  if (!r.album && !r.photo) assert.match(r.text, /Дополнительных фото.*сейчас нет/);
  assert.ok(firstPhoto.length >= 1 && more.length >= 0);
});

test('owner photos and videos: texture first, interiors are marked as visualisations, a video goes as a video', async () => {
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const p = list.find(x => (x.photos || []).length >= 2 && x.sizes.length >= 2 && x.country === 'Турция');
  const all = S.mediaOf(p, [{ id: 'o1', label: 'Интерьер: гостиная' }, { id: 'o2', label: 'Фактура ворса' }], ['https://cdn.example/v.mp4'], origin);
  const pick = S.pickMedia(all, [all[0].key], 'more');
  assert.equal(pick[0].kind, 'texture'); assert.ok(pick.filter(m => m.type === 'photo').length <= 4);
  assert.match(all.find(m => m.kind === 'visual').caption, /визуализация.*не фото товара/);
  assert.equal(S.pickMedia(all, [], 'video')[0].kind, 'video');
  let r = await request({ action: 'video-set', id: p.id, url: 'https://cdn.example/carpet.mp4' }, key); assert.equal(r.status, 200, JSON.stringify(r.data));
  const say = buyer();
  await say(p.sku.split('_')[0].toLowerCase());
  r = await say('Есть видео этого ковра?');
  assert.ok(r.video, 'video as a separate attachment'); assert.equal(r.video.body.video, 'https://cdn.example/carpet.mp4');
});

test('discounts: never offered first, not discussed before a carpet is chosen, owner rules after, more goes to the owner with a brief', async () => {
  const say = buyer();
  let r = await say('А скидки есть?');
  assert.match(r.text, /сначала подберём ковёр/); assert.doesNotMatch(r.text, /\d+%/);
  await say('Ковёр 2х3 турция серый');
  r = await say('3');
  assert.doesNotMatch(r.text, /скидк/i, 'the card does not mention discounts');
  r = await say('Беру, а скидку сделаете?');
  assert.equal((await stateOf(r.id)).stage, 'negotiation');
  assert.match(r.text, /Скидка 10%/, 'the owner\'s rule, without the model');
  // The owner changes the rules in the cabinet: the manager uses them at once, no code.
  let set = await request({ action: 'sales-rules', rules: { discount: { enabled: true, percent: 5, conditions: 'при оплате сразу' }, pickCount: 5 } }, key);
  assert.equal(set.status, 200, JSON.stringify(set.data)); assert.equal(set.data.rules.discount.percent, 5);
  r = await say('А какая скидка будет?');
  assert.match(r.text, /Скидка 5% — при оплате сразу/);
  r = await say('Сделайте 15%, пожалуйста');
  assert.match(r.text, /Обращение/);
  const ask = (await pool().query("SELECT * FROM mirazh_leads WHERE details->>'telegramChat'=$1", [String(r.id)])).rows.at(-1);
  assert.match(ask.details.comment, /Причина передачи: индивидуальная скидка/); assert.match(ask.details.comment, /Выбранный ковёр: /); assert.match(ask.details.comment, /Этап воронки: \d+\. Согласование цены/);
  assert.equal(ask.details.items.length, 1, 'the carpet of interest is attached');
  set = await request({ action: 'sales-rules', rules: { discount: { enabled: true, percent: 10, conditions: 'при оформлении заказа в течение суток после консультации или при покупке двух ковров; скидки не суммируются' } } }, key);
  const ro = await request({ action: 'sales-rules' }, key); assert.equal(ro.data.rules.pickCount, 3);
});

test('with the model: compact stage-aware facts, no discounts in early prompts, the order moves to checkout; unknown answers are handed over', async () => {
  process.env.GEMINI_API_KEY = 'unit-key'; process.env.GEMINI_CHAT_MODEL = 'gemini-2.5-flash';
  try {
    const say = buyer();
    model.next = { answer: 'Подобрал серые ковры 2х3 из Турции. Какой номер ближе?', handoff: false };
    let r = await say('Есть серый турецкий ковёр 2 на 3?');
    const prompt = model.prompts.at(-1);
    assert.match(prompt, /ЭТАП ВОРОНКИ: 3\. Персональный подбор/); assert.doesNotMatch(prompt, /Скидка 10%/, 'no discount facts before a carpet is chosen');
    assert.doesNotMatch(prompt, /АССОРТИМЕНТ ЦЕЛИКОМ/, 'the whole-range overview only when nothing matched'); assert.ok(prompt.length < 4000, 'short facts: ' + prompt.length);
    assert.match(r.text, /Какой номер ближе\?\n\n1\) /, 'the numbered list with live prices is added by code');
    await say('первый');
    model.next = { answer: 'Отлично, оформляем. Напишите имя, телефон и город.', handoff: false, intent: 'order', order: { productId: (await stateOf(r.id)).focus.id, size: '2x3', qty: 1, name: 'Ольга', city: 'Москва', delivery: 'courier' } };
    r = await say('Хочу оформить заказ, доставка по Москве');
    assert.match(model.prompts.at(-1), /ПРАВИЛА СКИДОК/); assert.match(model.prompts.at(-1), /Клиент ВЫБРАЛ этот ковёр/);
    // §9: the model reply is replaced by the one exact handover line; the lead + §8 alert go to Kemal.
    assert.equal(r.text, require('../lib/hot.cjs').REPLY);
    assert.equal((await stateOf(r.id)).stage, 'ready', 'the buyer is ready; payment/delivery is settled by the owner');
    const hot = (await pool().query("SELECT * FROM mirazh_leads WHERE kind='order' AND details->>'chatKey'=$1 ORDER BY created_at DESC LIMIT 1", ['tg:' + r.id])).rows[0];
    assert.ok(hot, 'the hot lead exists'); assert.equal(hot.details.hot, true); assert.equal(hot.name, 'Ольга'); assert.equal(hot.details.region, 'Москва');
    const note = (await pool().query("SELECT * FROM mirazh_notifications WHERE dedupe_key=$1", ['lead:' + hot.id])).rows[0];
    assert.ok(note && note.title.startsWith('Покупатель готов к оплате'), '§8 compact alert');
    assert.ok(note.photo && note.reply_markup.inline_keyboard[0].length === 2, 'photo + two buttons');
    // An ordinary question the model wanted to hand over: answered by the manager himself (lib/escalation.cjs).
    model.next = { answer: 'не знаю', handoff: true };
    r = await say('А ковёр выдержит робот-пылесос с мойкой каждый день?');
    assert.doesNotMatch(r.text, /не знаю|Уточню/); assert.ok(r.text.length > 40);
    // A real exception goes to the owner, with the carpet and the brief.
    model.next = { answer: 'Передам ваш вопрос владельцу магазина.', handoff: true, handoffReason: 'owner' };
    r = await say('Позовите, пожалуйста, владельца');
    assert.match(r.text, /Обращение|владел/);
    const ask = (await pool().query("SELECT * FROM mirazh_leads WHERE details->>'telegramChat'=$1", [String(r.id)])).rows.at(-1);
    assert.match(ask.details.comment, /Этап воронки: /); assert.equal(ask.details.items.length, 1);
  } finally { delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_CHAT_MODEL; model.next = null; }
});

test('a returning buyer keeps the context, and a carpet whose price changed is quoted at the new price', async () => {
  const say = buyer();
  await say('Ковёр 2х3 иран');
  let r = await say('первый');
  let st = await stateOf(r.id);
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null), p = list.find(x => x.id === st.focus.id);
  // The buyer comes back two days later; meanwhile the owner raised the price of the collection in the cabinet.
  st.at = new Date(Date.now() - 2 * 86400000).toISOString();
  await pool().query('UPDATE mirazh_ai_state SET state=$2 WHERE chat_key=$1', ['tg:' + r.id, JSON.stringify(st)]);
  const P = require('../assets/pricing.js'), cols = require('../data/pricing.json').collections, old = cols[Object.keys(cols).find(k => P.key(k) === P.key(p.collection))];
  const up = await request({ collection: p.collection, pricePerM2: old.pricePerM2 + 500, country: p.country }, key); assert.equal(up.status, 200, JSON.stringify(up.data));
  r = await say('Подробнее про первый');
  assert.match(r.text, /цена обновилась — сейчас/); assert.ok(!r.photo, 'the main photo is not sent again');
  st = await stateOf(r.id); assert.equal(st.focus.id, p.id, 'the chosen carpet is remembered');
  await request({ collection: p.collection, pricePerM2: old.pricePerM2, country: p.country }, key);
});

test('pure helpers: references, preferences, readiness, stage note', () => {
  const byId = new Map([['a', { id: 'a', name: 'AMIRAL 1', sku: 'A1' }], ['b', { id: 'b', name: 'BANCO 2', sku: 'B2' }]]);
  const st = { ...S.fresh(), batch: ['a', 'b'] };
  assert.equal(S.pickRef('второй', st, byId, { words: [] }).id, 'b');
  assert.equal(S.pickRef('№1', st, byId, { words: [] }).id, 'a');
  assert.equal(S.pickRef('2 на 3', st, byId, { words: [], sz: [2, 3] }), null, 'a size is not an option number');
  assert.equal(S.pickRef('banco', st, byId, { words: ['banco'] }).id, 'b');
  const prefs = S.mergePrefs({}, ai.parseQuery(ai.norm('не красный, классика в спальню до 30 тыс')), ai.norm('не красный, классика в спальню до 30 тыс'), ai.COLORS);
  assert.deepEqual(prefs.avoid, ['Красный']); assert.ok(!(prefs.colors || []).includes('Красный')); assert.equal(prefs.budget, 30000); assert.equal(prefs.room, 'Спальня');
  assert.equal(S.readyToPick({ room: 'Гостиная' }, S.fresh(), 'в гостиную'), false);
  assert.equal(S.readyToPick({ size: [2, 3] }, S.fresh(), ''), true);
  assert.doesNotMatch(S.stageNote({ ...S.fresh(), stage: 'selection' }, S.normalizeRules(null)), /Скидка 10%/);
  assert.match(S.stageNote({ ...S.fresh(), stage: 'terms' }, S.normalizeRules(null)), /Скидка 10%/);
});
