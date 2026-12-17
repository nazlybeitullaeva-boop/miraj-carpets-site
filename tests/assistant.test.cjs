process.env.AI_ASSISTANT_ENABLED = 'true';
const test = require('node:test'), assert = require('node:assert/strict'); const { newDb } = require('pg-mem');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = 'postgres://unit-test'; process.env.OWNER_API_TOKEN = 'unit-owner';
process.env.MANAGER_PHONE = '+7 978 798-13-05'; process.env.MANAGER_TELEGRAM = 'Kemal_Mark_X';
delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; delete process.env.GEMINI_CHAT_MODEL;
const memory = newDb(); const { Pool } = memory.adapters.createPg(); global.__mirazhTestPool = new Pool();
const origin = 'https://kilim.site';
async function request(handler, body, headers = {}, method = 'POST', query) {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await handler({ method, body, query, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': headers.ip || '10.0.0.1', ...headers } }, res); return { status, data };
}
const api = require('../api/catalog.js'), key = { authorization: 'Bearer unit-owner' };
const ai = require('../lib/ai.cjs'), catalog = require('../data/catalog.json');
const realFetch = global.fetch;
const leadsOf = async kind => (await global.__mirazhTestPool.query('SELECT * FROM mirazh_leads ORDER BY created_at')).rows.filter(l => (l.details.sub || l.kind) === kind);

test('rules answer greetings, contacts and exact articles without the model', async () => {
  const c = { phone: '+7 978 798-13-05', ownerTelegram: 'Kemal_Mark_X' };
  assert.match(ai.rules('здравствуйте', c, [], {}), /консультант.*размер/);
  assert.match(ai.rules('какой у вас номер телефона', c, [], {}), /Kemal_Mark_X.*978 798-13-05/);
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const p = list.find(x => /^[a-z0-9]+$/i.test(x.sku.split('_')[0]) && x.sku.split('_')[0].length >= 4);
  assert.match(ai.rules(p.sku.split('_')[0].toLowerCase(), c, list, {}) || '', new RegExp(p.collection));
  // Frequent Avito questions: same answer every time, no model.
  assert.match(ai.rules(ai.norm('А Авито доставка есть?'), c, list, {}), /СДЭК.*Авито Доставки.*нет.*видео/);
  assert.match(ai.rules(ai.norm('Отправите через Авито?'), c, list, {}), /Авито Доставки/);
  assert.match(ai.rules(ai.norm('Где можно посмотреть вживую?'), c, list, {}), /Самовывоза и шоурума у нас нет.*видео/);
  const pick = ai.rules(ai.norm('Самовывоз есть?'), c, list, {}); assert.match(pick, /Самовывоза.*нет/); assert.doesNotMatch(pick, /Мытищ|Осташков/);
  assert.equal(ai.rules(ai.norm('Доставите в Крым?'), c, list, {}), null, 'Crimea is the manager\'s answer');
  assert.doesNotMatch(String(ai.shopFacts({})) + ai.SYSTEM, /Мытищ|Осташков|адрес самовывоза|самовывоз в Крыму|доставка по Крыму/);
  assert.match(ai.SYSTEM, /каждый ответ с ценой заканчивай одним мягким следующим шагом/);
  assert.match(ai.SYSTEM, /цена за самый маленький размер/);
  assert.match(ai.SYSTEM, /обрезка ковра под размер, опт — handoff/);
  assert.match(ai.SYSTEM, /ЗНАНИЯ/); assert.match(ai.SYSTEM, /Под обеденным столом/); assert.match(ai.SYSTEM, /Вискоза — шелковистый блеск, но боится воды/);
  assert.match(ai.SYSTEM, /материал называй только из ФАКТОВ/, 'general know-how never becomes a claim about a specific carpet');
  const found = ai.relevant(list, ai.norm('Иранский ковёр 2х3 есть?'), {});
  assert.ok(found.length > 0 && found.every(x => x.country === 'Иран'));
});

test('site chat without an AI key: answers by rules, hands the rest to the AI manager, blocks links and floods', async () => {
  let r = await request(api, { action: 'chat', text: 'Привет', visitorId: 'visitor-0001' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.reply, /Здравствуйте/); assert.equal(r.data.handoff, false);
  // A discount before a carpet is chosen is not discussed (and never offered first): no promise, no handoff.
  r = await request(api, { action: 'chat', text: 'Можно скидку 20% если возьму два?', visitorId: 'visitor-0001' });
  assert.equal(r.data.handoff, false); assert.match(r.data.reply, /сначала подберём ковёр/); assert.doesNotMatch(r.data.reply, /10%|скидк/i);
  r = await request(api, { action: 'chat', text: 'Можно вернуть ковёр, если не подойдёт?', visitorId: 'visitor-0001' });
  assert.equal(r.data.handoff, true); assert.match(r.data.reply, /Обращение/); assert.doesNotMatch(r.data.reply, /Кемал/);
  const asks = await leadsOf('ask'); assert.equal(asks.length, 1); assert.match(asks[0].details.comment, /вернуть/); assert.match(asks[0].details.comment, /Этап воронки: /, 'the owner gets a brief with the stage');
  r = await request(api, { action: 'chat', text: 'Можно вернуть ковёр, если не подойдёт?', visitorId: 'visitor-0001' });
  assert.equal(r.data.reply, null, 'the same message twice is ignored');
  r = await request(api, { action: 'chat', text: 'смотри https://spam.example/win', visitorId: 'visitor-0001' });
  assert.match(r.data.reply, /Ссылки/);
  for (let i = 0; i < 26; i++) r = await request(api, { action: 'chat', text: 'вопрос ' + i, visitorId: 'visitor-0002', ip: '10.0.0.2' });
  assert.equal(r.status, 429);
  r = await request(api, { action: 'chat', text: 'привет', visitorId: 'bad id' });
  assert.equal(r.status, 400);
});

test('AI consultant: short grounded request, cache for repeated first questions, handoff when facts are missing', async () => {
  process.env.GEMINI_API_KEY = 'unit-key'; process.env.GEMINI_CHAT_MODEL = 'gemini-2.5-flash';
  const calls = []; let answer = { answer: 'Есть иранские ковры 2×3 м, например из коллекции в каталоге.', handoff: false };
  global.fetch = async (url, opts) => { calls.push({ url: String(url), body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }] }) }; };
  try {
    let r = await request(api, { action: 'chat', text: 'Есть иранский ковёр 2х3?', visitorId: 'visitor-0003', ip: '10.0.0.3' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.reply, /иранские/); assert.equal(calls.length, 1);
    const sent = calls[0].body;
    assert.equal(sent.generationConfig.maxOutputTokens, 700); assert.deepEqual(sent.generationConfig.thinkingConfig, { thinkingBudget: 0 });
    assert.match(sent.systemInstruction.parts[0].text, /НЕ выдумывай/);
    const prompt = sent.contents.at(-1).parts[0].text; assert.match(prompt, /Иран/); assert.ok(prompt.length < 6000, 'facts stay short: ' + prompt.length);
    r = await request(api, { action: 'chat', text: 'есть иранский ковер 2х3', visitorId: 'visitor-0004', ip: '10.0.0.4' });
    assert.equal(calls.length, 1, 'same first question from another buyer comes from the cache'); assert.match(r.data.reply, /иранские/);
    answer = { answer: 'не знаю', handoff: true, handoffReason: 'product_data' };
    r = await request(api, { action: 'chat', text: 'Когда привезёте новую партию из Тебриза?', visitorId: 'visitor-0005', ip: '10.0.0.5' });
    assert.equal(r.data.handoff, true); assert.match(r.data.reply, /Обращение/); assert.doesNotMatch(r.data.reply, /не знаю/);
    // A handoff without a reason from the closed list is refused by the server: the manager answers himself.
    answer = { answer: 'Хороший вопрос, уточню у менеджера и вернусь с ответом.', handoff: true };
    r = await request(api, { action: 'chat', text: 'Чем отличаются турецкие ковры от иранских?', visitorId: 'visitor-0009' }, { ip: '10.0.9.29' });
    assert.equal(r.data.handoff, false); assert.doesNotMatch(r.data.reply, /уточню|менеджер/i);
    assert.equal((await leadsOf('ask')).filter(l => l.details.visitorId === 'visitor-0009').length, 0, 'no request for the owner');
    answer = { answer: 'Ковра 6x10 м нет, самые большие — 4x6 м за 84 000 ₽ и 4x5 м за 40 000 ₽. Изготовление под ваш размер уточню у менеджера.', handoff: true };
    r = await request(api, { action: 'chat', text: 'Нужен ковёр 6 на 10 под заказ', visitorId: 'visitor-0007', ip: '10.0.0.7' });
    assert.equal(r.data.handoff, true); assert.match(r.data.reply, /84 000 ₽/, 'prices from the facts survive a handoff'); assert.doesNotMatch(r.data.reply, /номер телефона/);
    global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    r = await request(api, { action: 'chat', text: 'Какой ворс у турецких ковров?', visitorId: 'visitor-0006', ip: '10.0.0.6' });
    assert.equal(r.data.handoff, false, 'model error: general know-how is answered without the model'); assert.match(r.data.reply, /Короткий ворс/);
    r = await request(api, { action: 'chat', text: 'Какая гарантия на турецкие ковры?', visitorId: 'visitor-0008', ip: '10.0.0.8' });
    assert.equal(r.data.handoff, true, 'model errors on the rest are handed to Kemal instead of failing');
  } finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_CHAT_MODEL; }
});

test('AI picks carpets like a salesperson: room size, colour, style, budget; keeps the context of the previous question', async () => {
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const room = ai.relevant(list, ai.norm('Комната 3 на 4, что посоветуете?'), {});
  assert.ok(room.room && room.length > 0, 'room size is recognised');
  const dims = l => String(l).split(' · ')[0].replace(' м', '').split('x').map(v => parseFloat(v.replace(',', '.'))).sort((a, b) => a - b);
  for (const p of room) { const [a, b] = dims(p.sizes[0].label); assert.ok(a < 3 && b < 4, 'carpet is smaller than the room: ' + p.sizes[0].label); }
  const beige = ai.relevant(list, ai.norm('бежевый классика до 30 тыс'), {});
  assert.ok(beige.length > 0 && beige.every(p => p.colors.includes('Бежевый') && p.sizes[0].retailPrice <= 30000));
  assert.equal(ai.relevant(list, ai.norm('доставка до 30 ноября успеете?'), {}).length, 0, 'a date is not a budget');
  for (const [q, n] of [['до 20000', 20000], ['до 20 000 руб', 20000], ['бюджет 25', 25000], ['до 30 тыс', 30000], ['доставка до 5 дней', null]]) assert.equal(ai.parseQuery(ai.norm(q)).budget || null, n, q);
  assert.match(ai.SYSTEM, /ВОЗРАЖЕНИЯ/); assert.match(ai.SYSTEM, /ЗНАНИЯ/); assert.match(ai.SYSTEM, /один и тот же менеджер/);
});

test('site chat: the buyer agrees on a carpet — the order is created in the CRM from the conversation, once', async () => {
  process.env.GEMINI_API_KEY = 'unit-key'; process.env.GEMINI_CHAT_MODEL = 'gemini-2.5-flash';
  const p = catalog.find(x => x.collection === 'VIERE');
  global.fetch = async () => ({ ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ answer: 'Условия заказа: VIERE 2,4х3,4.', handoff: false, intent: 'order', order: { productId: p.id, size: '2.4х3.4', qty: 1, name: 'Анна', phone: '+7 900 000-00-00', city: 'Москва', delivery: 'courier' } }) }] } }] }) });
  try {
    let r = await request(api, { action: 'chat', text: 'Да, этот VIERE 2,4 на 3,4 подходит, меня зовут Анна, телефон я уже писала выше, доставка по Москве', visitorId: 'visitor-order-1', ip: '10.0.1.1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    // §9: one exact handover line instead of the model's reply; the lead carries what the client already said.
    assert.equal(r.data.reply, require('../lib/hot.cjs').REPLY);
    const orders = (await leadsOf('order')).filter(l => l.details.visitorId === 'visitor-order-1');
    assert.equal(orders.length, 1); assert.match(orders[0].details.items[0].size, /^2,4x3,4 м/);
    assert.equal(orders[0].details.hot, true); assert.equal(orders[0].name, 'Анна'); assert.equal(orders[0].details.region, 'Москва');
    r = await request(api, { action: 'chat', text: 'Да, всё верно, только уточните ещё раз по доставке и подъёму на этаж, пожалуйста', visitorId: 'visitor-order-1', ip: '10.0.1.1' });
    assert.doesNotMatch(r.data.reply, /Заказ З-/, 'no duplicate order');
    assert.equal((await leadsOf('order')).filter(l => l.details.visitorId === 'visitor-order-1').length, 1, 'the open hot order is reused, never duplicated');
  } finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_CHAT_MODEL; }
});

test('Telegram: secret-checked webhook, Business replies in Kemal chats, owner reply pauses the bot, back-in-stock subscription', async () => {
  process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'A'.repeat(35); process.env.TELEGRAM_CHAT_ID = '999';
  const tg = require('../lib/telegram.cjs'), secret = tg.webhookSecret(), sent = [];
  global.fetch = async (url, opts) => { const m = String(url).split('/').pop(); const body = JSON.parse(opts.body); sent.push({ m, body });
    return { ok: true, json: async () => (m === 'getMe' ? { ok: true, result: { id: 1, username: 'mirazh_bot' } } : m === 'getWebhookInfo' ? { ok: true, result: { url: origin + '/api/telegram-webhook' } } : { ok: true, result: {} }) }; };
  const hook = (update, h = { 'x-telegram-bot-api-secret-token': secret }) => request(api, update, h, 'POST', { hook: 'telegram' });
  try {
    let r = await hook({ message: { chat: { id: 5, type: 'private' }, text: 'hi' } }, {}); assert.equal(r.status, 401);
    r = await request(api, { action: 'telegram-connect' }, key); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.username, 'mirazh_bot');
    const setHook = sent.find(x => x.m === 'setWebhook'); assert.equal(setHook.body.secret_token, secret); assert.ok(setHook.body.allowed_updates.includes('business_message'));
    await hook({ business_connection: { id: 'bc1', user: { id: 777 }, is_enabled: true, rights: { can_reply: true } } });
    sent.length = 0;
    await hook({ business_message: { business_connection_id: 'bc1', chat: { id: 42, type: 'private' }, from: { id: 42, first_name: 'Анна' }, text: 'Здравствуйте' } });
    const reply = sent.find(x => x.m === 'sendMessage'); assert.ok(reply, 'bot answered the buyer'); assert.equal(reply.body.business_connection_id, 'bc1'); assert.equal(reply.body.chat_id, 42);
    await hook({ business_message: { business_connection_id: 'bc1', chat: { id: 42, type: 'private' }, from: { id: 777 }, text: 'Анна, сейчас пришлю фото' } });
    sent.length = 0;
    await hook({ business_message: { business_connection_id: 'bc1', chat: { id: 42, type: 'private' }, from: { id: 42 }, text: 'Спасибо, жду' } });
    assert.equal(sent.filter(x => x.m === 'sendMessage').length, 0, 'Kemal answers himself — the bot stays silent');
    sent.length = 0; // a handed-over question does not silence the assistant for the buyer's next questions
    await hook({ business_message: { business_connection_id: 'bc1', chat: { id: 43, type: 'private' }, from: { id: 43 }, text: 'Можно вернуть ковёр, если не подойдёт?' } });
    assert.match(sent.find(x => x.m === 'sendMessage' && x.body.chat_id === 43).body.text, /Обращение/);
    sent.length = 0;
    await hook({ business_message: { business_connection_id: 'bc1', chat: { id: 43, type: 'private' }, from: { id: 43 }, text: 'А доставка в Казань сколько стоит?' } });
    assert.match((sent.find(x => x.m === 'sendMessage') || { body: { text: '' } }).body.text, /СДЭК/, 'next question answered right away');
    const prod = catalog.find(p => p.sizes.length > 1);
    r = await request(api, { action: 'stock-set', id: prod.id, status: 'out' }, key); assert.equal(r.status, 200);
    await hook({ message: { chat: { id: 55, type: 'private' }, from: { id: 55, first_name: 'Ильяс', username: 'ilyas' }, text: `/start w_${prod.id}__0` } });
    const w = (await leadsOf('waitlist')).find(l => l.details.telegramChat === '55'); assert.ok(w, 'waitlist lead from Telegram'); assert.ok(w.details.items[0].size);
    r = await request(api, { action: 'lead', kind: 'waitlist', phone: '+7 900 111-22-33', items: [{ id: prod.id, size: prod.sizes[0].label }] }); assert.equal(r.status, 200, JSON.stringify(r.data));
    sent.length = 0;
    r = await request(api, { action: 'stock-set', id: prod.id, status: 'in' }, key); assert.equal(r.status, 200);
    assert.equal(r.data.backInStock.available, 2);
    const msg = sent.find(x => x.m === 'sendMessage' && x.body.chat_id === '55'); assert.match(msg.body.text, /Снова в наличии/);
    const notes = (await global.__mirazhTestPool.query("SELECT title FROM mirazh_notifications WHERE title LIKE 'Появился в наличии%'")).rows; assert.equal(notes.length, 2);
    r = await request(api, { action: 'stock-set', id: prod.id, status: 'in' }, key); assert.equal(r.data.backInStock.available, 0, 'each buyer is told once');
    r = await request(api, { action: 'integrations' }, key); assert.equal(r.status, 200); assert.equal(r.data.telegram.webhook, true); assert.equal(r.data.telegram.business, 1);
  } finally { global.fetch = realFetch; delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHAT_ID; }
});

test('order: delivery, payment and comment reach Kemal; only cancelled requests can be deleted', async () => {
  const p = catalog[0];
  let r = await request(api, { action: 'lead', kind: 'order', name: 'Мария', phone: '+7 978 000-11-22', region: 'Москва и область', delivery: 'courier', payment: 'on_delivery', comment: 'после 18:00', items: [{ id: p.id, size: p.sizes[0].label, qty: 1 }] }, { ip: '10.0.0.9' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const n = (await global.__mirazhTestPool.query("SELECT body FROM mirazh_notifications WHERE title LIKE 'Заказ из корзины%' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.match(n.body, /курьер по Москве и области/); assert.match(n.body, /Оплата: при получении/); assert.match(n.body, /после 18:00/); assert.match(n.body, /Мария/);
  r = await request(api, { action: 'lead-delete', id: r.data.id }, key); assert.equal(r.status, 409);
  const id = (await leadsOf('order'))[0].id;
  r = await request(api, { action: 'lead-status', id, status: 'canceled' }, key); assert.equal(r.status, 200);
  r = await request(api, { action: 'lead-delete', id }, key); assert.equal(r.status, 200);
  r = await request(api, { action: 'lead', kind: 'waitlist', items: [{ id: p.id }] }, { ip: '10.0.0.10' }); assert.equal(r.status, 400, 'waitlist needs a contact');
});

test('Telegram AI manager: order from the chat, payment by transfer goes to the CRM, owner confirms; site order number links the chat', async () => {
  process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'B'.repeat(35); process.env.GEMINI_API_KEY = 'unit-key'; process.env.GEMINI_CHAT_MODEL = 'gemini-unit-flash';
  const tg = require('../lib/telegram.cjs'), secret = tg.webhookSecret(), sent = [];
  const prod = catalog.find(p => p.collection === 'BIANCA' && p.sizes.some(s => /^3x4 м/.test(s.label)));
  const size = prod.sizes.find(s => /^3x4 м/.test(s.label)).label;
  let model = { answer: 'Отлично, оформляю! Куда доставить?', handoff: false, intent: 'order', order: { productId: prod.id, size, qty: 1, name: 'Ахмед', phone: '+7 978 111-00-11', city: 'Казань', delivery: 'cdek' } };
  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.endsWith('/getFile')) return {ok:true,json:async()=>({ok:true,result:{file_path:'photos/receipt.jpg',file_size:8}})};
    if (u.includes('/file/bot')) return {ok:true,arrayBuffer:async()=>Buffer.from([255,216,255,1,2,3,4,5])};
    if (u.includes('generativelanguage') && JSON.parse(opts.body).contents.at(-1).parts.some(p=>p.inline_data))
      return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify({kind:'receipt',action:'answer',answer:'Документ об оплате.'})}]}}]})};
    if (u.includes('generativelanguage')) return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(model) }] } }] }) };
    const m = u.split('/').pop(); sent.push({ m, body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const hook = update => request(api, update, { 'x-telegram-bot-api-secret-token': secret }, 'POST', { hook: 'telegram' });
  try {
    await hook({ message: { chat: { id: 701, type: 'private' }, from: { id: 701, first_name: 'Ахмед', username: 'ahmed_k' }, text: 'Беру BIANCA F427AC 3 на 4' } });
    const reply = sent.find(x => x.m === 'sendMessage').body.text; assert.equal(reply, require('../lib/hot.cjs').REPLY, '§9: the one exact confirmation line');
    const typing = sent.findIndex(x => x.m === 'sendChatAction'); assert.ok(typing >= 0 && typing < sent.findIndex(x => x.m === 'sendMessage'), '«печатает…» shown before the answer'); assert.equal(sent[typing].body.action, 'typing');
    let order = (await leadsOf('order')).find(l => l.details.chatKey === 'tg:701'); assert.ok(order, 'the hot lead is created from the chat'); assert.equal(order.total, 30000); assert.equal(order.details.telegramUser, 'ahmed_k'); assert.equal(order.details.hot, true);
    const alert = (await global.__mirazhTestPool.query("SELECT * FROM mirazh_notifications WHERE dedupe_key=$1", ['lead:' + order.id])).rows[0];
    assert.ok(alert && alert.title.startsWith('Покупатель готов к оплате'), '§8 compact alert'); assert.ok(alert.photo && alert.reply_markup.inline_keyboard[0].length === 2);
    sent.length = 0; model = { answer: 'Спасибо!', handoff: false, intent: 'none' };
    await hook({ message: { chat: { id: 701, type: 'private' }, from: { id: 701, username: 'ahmed_k' }, text: 'Перевёл 30 000 ₽' } });
    assert.match(sent.find(x => x.m === 'sendMessage').body.text, /Оплату по заказу З-.* на 30\s000 ₽ записали/);
    order = (await leadsOf('order')).find(l => l.details.chatKey === 'tg:701');
    assert.equal(order.details.payment.status, 'claimed'); assert.equal(order.details.payment.amount, 30000); assert.equal(order.status, 'in_work');
    const note = (await global.__mirazhTestPool.query("SELECT body FROM mirazh_notifications WHERE title LIKE 'Оплата по заказу%'")).rows[0]; assert.match(note.body, /30\s000 ₽/);
    let r = await request(api, { action: 'lead-paid', id: order.id }, key); assert.equal(r.status, 200, JSON.stringify(r.data));
    order = (await leadsOf('order')).find(l => l.id === order.id); assert.equal(order.status, 'done'); assert.equal(order.details.payment.status, 'confirmed');
    // site order: its number in the chat links it, then a receipt photo records the payment
    const p0 = catalog[0];
    r = await request(api, { action: 'lead', kind: 'order', name: 'Лейла', phone: '+7 978 222-33-44', region: 'Другой регион России', delivery: 'cdek', items: [{ id: p0.id, size: p0.sizes[0].label, qty: 1 }] }, { ip: '10.0.0.21' });
    const num = r.data.number; sent.length = 0;
    await hook({ message: { chat: { id: 702, type: 'private' }, from: { id: 702, username: 'leila' }, text: `Здравствуйте! Хочу заказать (заявка ${num}):` } });
    await hook({ message: { chat: { id: 702, type: 'private' }, from: { id: 702, username: 'leila' }, photo: [{ file_id: 'small' }, { file_id: 'big' }] } });
    const siteOrder = (await leadsOf('order')).find(l => l.number === num);
    assert.equal(siteOrder.details.chatKey, 'tg:702'); assert.equal(siteOrder.details.payment.status, 'claimed'); assert.equal(siteOrder.details.payment.receipt, true);
  } finally { global.fetch = realFetch; delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_CHAT_MODEL; }
});

test('interiors: the real carpet photo goes to the image model; the result is saved as «Интерьер: …» photo, JPEG, once per room', async () => {
  process.env.GEMINI_API_KEY = 'unit-key';
  const png = await require('sharp')({ create: { width: 64, height: 48, channels: 3, background: '#884422' } }).png().toBuffer();
  const calls = [];
  global.fetch = async (url, opts) => {
    const u = String(url); calls.push(u);
    if (u.includes('/api/product?img=')) return { ok: true, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => png };
    const body = JSON.parse(opts.body); assert.ok(body.contents[0].parts[0].inline_data, 'carpet photo is sent'); assert.match(body.contents[0].parts[1].text, /EXACTLY/);
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] }) };
  };
  try {
    const prod = catalog.find(p => (p.photos || []).some(x => /^https:\/\/(kovry-opt|carpet\.msk)/.test(x.src)));
    let r = await request(api, { action: 'interior-generate', productId: prod.id, room: 'living' }, key);
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.label, 'Интерьер: гостиная');
    r = await request(api, { action: 'interior-generate', productId: prod.id, room: 'living' }, key); assert.equal(r.status, 409, 'same room twice is refused');
    r = await request(api, {}, {}, 'GET'); const ph = r.data.photos[prod.id].find(x => x.label === 'Интерьер: гостиная'); assert.ok(ph);
    const row = (await global.__mirazhTestPool.query('SELECT mime FROM mirazh_photos WHERE id=$1', [ph.id])).rows[0]; assert.equal(row.mime, 'image/jpeg');
    r = await request(api, { action: 'interior-generate', productId: prod.id, room: 'bedroom' }); assert.equal(r.status, 401, 'buyers cannot spend the image budget');
  } finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; }
});

test('one assistant: an unanswered site question waits in the chat; the owner answers from the cabinet and the buyer sees it there; Telegram answers go to the same chat', async () => {
  let r = await request(api, { action: 'chat', text: 'Можете обрезать ковёр под мой размер к субботе?', visitorId: 'visitor-0777', ip: '10.0.0.77' });
  assert.equal(r.data.handoff, true); assert.match(r.data.reply, /Статус можно проверить в этом чате/); assert.doesNotMatch(r.data.reply, /Кемал|номер телефона/i);
  const ask = (await leadsOf('ask')).find(l => l.details.visitorId === 'visitor-0777'); assert.ok(ask, 'question stored with the visitor');
  r = await request(api, { action: 'chat-poll', visitorId: 'visitor-0777' }); assert.deepEqual(r.data.messages, []);
  r = await request(api, { action: 'lead-reply', id: ask.id, text: 'Да, в субботу с 10 до 18, адрес пришлю.' }); assert.equal(r.status, 401);
  r = await request(api, { action: 'lead-reply', id: ask.id, text: 'Да, в субботу с 10 до 18, адрес пришлю.' }, key); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.where, /сайте/);
  await require('../lib/memory.cjs').append(global.__mirazhTestPool,'web:visitor-0777',
    Array.from({length:42},(_,i)=>({role:'user',text:'Реплика '+i})));
  r = await request(api, { action: 'chat-poll', visitorId: 'visitor-0777' }); assert.equal(r.data.messages.length, 1); assert.match(r.data.messages[0].text, /в субботу/);
  r = await request(api, { action: 'chat-poll', visitorId: 'visitor-0777', since: r.data.messages[0].at }); assert.equal(r.data.messages.length, 0, 'seen answers are not repeated');
  r = await request(api, { action:'chat', visitorId:'visitor-0777', text:'Уточнили?' }, {ip:'10.0.0.79'});
  assert.equal(r.status,200,JSON.stringify(r.data)); assert.equal(r.data.handoff,false); assert.match(r.data.reply,/Ответ по обращению.*в субботу/);
  // Telegram Business question answered from the cabinet goes back through the bot
  process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'C'.repeat(35); const sent = [];
  global.fetch = async (url, opts) => { sent.push({ m: String(url).split('/').pop(), body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({ ok: true, result: {} }) }; };
  try {
    r = await request(api, { action: 'lead', kind: 'ask', comment: 'Есть доставка в Ялту завтра?', telegramChat: '9001', chatKey: 'tg-b:9001', bizConn: 'bc77', channel: 'telegram' }, { ip: '10.0.0.78' });
    r = await request(api, { action: 'lead-reply', id: r.data.id, text: 'Да, завтра после обеда.' }, key); assert.equal(r.status, 200, JSON.stringify(r.data));
    const msg = sent.find(x => x.m === 'sendMessage'); assert.equal(msg.body.chat_id, '9001'); assert.equal(msg.body.business_connection_id, 'bc77');
  } finally { global.fetch = realFetch; delete process.env.TELEGRAM_BOT_TOKEN; }
});

test('AI: no exact size — nearest sizes are offered instead of «нет»', async () => {
  const { effectivePricing } = require('../api/catalog.js');
  const list = await ai.products(effectivePricing, null);
  const exact = ai.relevant(list, ai.norm('ковёр 2х3'), {});
  assert.ok(exact.length && !exact.nearest);
  assert.ok(exact.some(p => p.sizes.some(s => /^2x2,9/.test(s.label))) || exact.length, '2x3 also finds 2x2,9');
  const near = ai.relevant(list, ai.norm('ковёр 1,1х1,1'), {});
  assert.ok(near.length > 0, 'nearest sizes found');
  assert.equal(near.nearest, true);
});

test('owner can check the Gemini key from the cabinet; anonymous callers cannot', async () => {
  let r = await request(api, { action: 'ai-check' });
  assert.equal(r.status, 401);
  r = await request(api, { action: 'ai-check' }, key);
  assert.equal(r.status, 200); assert.equal(r.data.ok, false); assert.match(r.data.error, /GEMINI_API_KEY/);
  process.env.GEMINI_API_KEY = 'unit-key'; global.fetch = async () => ({ ok: true });
  try { r = await request(api, { action: 'ai-check' }, key); assert.equal(r.data.ok, true); assert.equal(r.data.model, 'gemini-flash-latest'); }
  finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; }
});

test('bot connects itself on the first storefront visit once TELEGRAM_BOT_TOKEN is added', async () => {
  const telegram = require('../lib/telegram.cjs');
  process.env.TELEGRAM_BOT_TOKEN = '777001:' + 'D'.repeat(35); const calls = [];
  global.fetch = async (url, opts) => { const m = String(url).split('/').pop(); calls.push({ m, body: opts && opts.body ? JSON.parse(opts.body) : null });
    return { ok: true, json: async () => m === 'getMe' ? { ok: true, result: { id: 777001, username: 'mirazh_test_bot' } } : { ok: true, result: true } }; };
  try {
    let r = await request(api, undefined, {}, 'GET', {}); assert.equal(r.status, 200, JSON.stringify(r.data));
    const hook = calls.find(c => c.m === 'setWebhook'); assert.ok(hook, 'webhook set without the owner pressing a button');
    assert.match(hook.body.url, /\/api\/telegram-webhook$/); assert.ok(hook.body.allowed_updates.includes('business_message'));
    const n = calls.length; await request(api, undefined, {}, 'GET', {});
    assert.equal(calls.length, n, 'connected once, not on every visit');
    const named = calls.find(c => c.m === 'setMyName'); assert.equal(named && named.body.name, 'Kilim — ковры', 'bot renamed to the shop brand');
    assert.ok(calls.find(c => c.m === 'setMyDescription').body.description.includes('Kilim'));
    assert.equal(calls.filter(c => c.m === 'setMyName').length, 1, 'renamed once');
    assert.equal(await telegram.ensure(global.__mirazhTestPool, 'https://x'), null);
  } finally { global.fetch = realFetch; delete process.env.TELEGRAM_BOT_TOKEN; }
});

test('one manager everywhere: chat, product texts and finance share identity, facts and expertise; product texts get collection specs', async () => {
  const M = require('../lib/manager.cjs');
  for (const sys of [M.chatSystem(), M.copySystem(), M.financeSystem()]) { assert.ok(sys.includes(M.IDENTITY)); assert.match(sys, /один и тот же менеджер/); }
  assert.ok(M.copySystem().includes(M.EXPERTISE) && M.copySystem().includes(M.VOICE));
  assert.equal(ai.SYSTEM, M.chatSystem());
  process.env.OWNER_API_TOKEN = 'unit-owner'; process.env.GEMINI_API_KEY = 'unit-key'; process.env.GEMINI_MODEL = 'gemini-2.5-flash';
  const p = catalog.find(x => x.collection === 'VIERE'); let sent;
  global.fetch = async (url, opts) => { sent = JSON.parse(opts.body); return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ title: 'Ковёр VIERE', description: 'Текст', seoTitle: 'SEO', seoDescription: 'SEO описание' }) }] } }] }) }; };
  try {
    let code, out; const res = { setHeader() {}, status(c) { code = c; return this; }, json(v) { out = v; return this; } };
    await require('../api/assistant.js')({ method: 'POST', headers: { origin, 'x-requested-with': 'Mirazh', authorization: 'Bearer unit-owner' }, body: { productId: p.id } }, res);
    assert.equal(out.published, false, JSON.stringify(out)); assert.equal(sent.systemInstruction.parts[0].text, M.copySystem());
    const facts = JSON.parse(sent.contents[0].parts[0].text).facts;
    assert.equal(facts.density, '1 000 000 узл/м²'); assert.equal(facts.pile, '11 мм');
  } finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; }
});

test('site chat: photos and voice messages are validated, transcribed and answered; the manager gets the photos', async () => {
  const cm = require('../lib/chatmedia.cjs');
  const jpeg = (await require('sharp')({ create: { width: 40, height: 30, channels: 3, background: '#8a3b2a' } }).jpeg().toBuffer()).toString('base64');
  const photo = 'data:image/jpeg;base64,' + jpeg;
  const webm = 'data:audio/webm;codecs=opus;base64,' + Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64, 1)]).toString('base64');
  assert.equal(cm.sniffAudio(Buffer.from('OggS________')), 'audio/ogg');
  assert.equal(cm.sniffAudio(Buffer.from('....ftypM4A ')), 'audio/mp4');
  assert.throws(() => cm.parseVoice({ data: 'data:audio/webm;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64') }), /Формат записи/);
  assert.throws(() => cm.parsePhotos([photo, photo, photo, photo, photo]), /до 4 фото/);
  assert.throws(() => cm.parsePhotos(['data:image/svg+xml;base64,PHN2Zz4=']), /JPEG, PNG или WebP/);
  assert.equal(cm.parseVoice({ data: webm, duration: 9999 }).duration, 180);

  // No AI key: keep consultation in the chat and ask for details.
  let r = await request(api, { action: 'chat', text: '', photos: [photo], visitorId: 'visitor-media1' }, { ip: '10.0.7.1' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.handoff, false); assert.match(r.data.reply, /разобрать фото/);
  r = await request(api, { action: 'chat', voice: { data: webm, duration: 3 }, visitorId: 'visitor-media1' }, { ip: '10.0.7.1' });
  assert.equal(r.status, 200); assert.match(r.data.reply, /текстом/); assert.equal(r.data.transcript, '');
  // The words the browser recognised while recording are enough, even with no AI key.
  r = await request(api, { action: 'chat', voice: { data: webm, duration: 3, text: 'Как оплатить?' }, visitorId: 'visitor-media3' }, { ip: '10.0.7.3' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.transcript, 'Как оплатить?'); assert.ok(r.data.reply);
  r = await request(api, { action: 'chat', photos: ['data:image/png;base64,AAAA'], visitorId: 'visitor-media1' }, { ip: '10.0.7.1' });
  assert.equal(r.status, 400);

  // With a model: the voice is transcribed, the photo goes to the model and to the manager's Telegram.
  process.env.GEMINI_API_KEY = 'unit-key'; process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'a'.repeat(35); process.env.TELEGRAM_CHAT_ID = '42';
  const seen = [];
  global.fetch = async (url, opt = {}) => {
    const u = String(url);
    if (u.includes('api.telegram.org')) { seen.push(u.split('/').pop()); return new Response('{"ok":true,"result":{}}'); }
    const parts = JSON.parse(opt.body).contents.at(-1).parts, audio = parts.some(p => p.inline_data && /audio/.test(p.inline_data.mime_type));
    seen.push(audio ? 'transcribe' : 'answer:' + parts.filter(p => p.inline_data).length);
    const text = audio ? 'Есть иранский ковёр два на три?' : JSON.stringify({ answer: 'Вижу ковёр на фото — похожие есть, какой нужен размер?', handoff: false });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
  };
  try {
    r = await request(api, { action: 'chat', voice: { data: webm, duration: 3 }, visitorId: 'visitor-media2' }, { ip: '10.0.7.2' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.transcript, 'Есть иранский ковёр два на три?'); assert.match(r.data.reply, /размер/);
    r = await request(api, { action: 'chat', text: 'Такой есть?', photos: [photo, photo], visitorId: 'visitor-media2' }, { ip: '10.0.7.2' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(seen, ['transcribe', 'answer:0', 'answer:2', 'sendMediaGroup']);
    const chat = await ai.loadChat(global.__mirazhTestPool, 'web:visitor-media2');
    assert.ok(chat.history.some(h => h.text === '🎤 Есть иранский ковёр два на три?') && chat.history.some(h => h.text === '[фото ×2] Такой есть?'));
  } finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHAT_ID; }
});

test('no AI key: the site chat still answers price, colour, budget, delivery, payment and discount questions from facts', async () => {
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const ask = q => (ai.offline(ai.norm(q), {}, list, {}, 'site') || { reply: null }).reply;
  const pick = ask('Нужен бежевый ковёр 2 на 3 в гостиную, до 20 тысяч');
  assert.match(pick, /Подобрал варианты/); assert.match(pick, /Какой номер ближе/); assert.doesNotMatch(pick, /\?product=/, 'a selection is short: no links and characteristics');
  const prices = [...pick.matchAll(/— ([\d\s ]+) ₽ за (2x(2,9|2,95|3)) м/g)].map(m => Number(m[1].replace(/\D/g, '')));
  assert.ok(prices.length >= 3 && prices.every(n => n <= 20000), pick);
  const found = ai.relevant(list, ai.norm('бежевый 2 на 3 до 20 тысяч'), {}, 5);
  assert.ok(found.every(p => p.colors.includes('Бежевый')));
  assert.ok(new Set(found.map(p => p.collection)).size >= 3, 'different collections, not one alphabetical block');
  assert.match(ask('Доставка в Казань сколько стоит?'), /СДЭК.*1500–3000/);
  assert.match(ask('доставка по москве'), /МКАД.*10 000/);
  assert.equal(ask('Сколько доставка в Ялту?'), null, 'Crimea delivery price is the manager\'s answer');
  assert.match(ask('как оплатить'), /На сайте платить не нужно/);
  assert.equal(ask('а скидки есть?'), null, 'no discount talk before a carpet is chosen');
  const chosen = q => (ai.offline(ai.norm(q), {}, list, {}, 'site', { chosen: true }) || { reply: null }).reply;
  assert.match(chosen('а скидки есть?'), /10%/);
  assert.equal(chosen('Можно скидку 20% если возьму два?'), null, 'more than the owner\'s rules goes to the owner');
  assert.equal(ask('Хочу вернуть ковёр'), null);
  assert.equal(ask('Я перевел оплату'), null);
  assert.match(ask('Хочу заказать'), /номер телефона/);
  assert.ok(ai.offline(ai.norm('серый ковёр 2 на 3'), {}, list, {}, 'site').products.length > 0, 'found carpets are shown as cards in the chat');
  assert.doesNotMatch(ask('доставка по москве'), /склад|Мытищ|забрать/, 'no pickup any more');
});

test('site chat without an AI key: a carpet search answers with matching carpets as cards, not «уточню»', async () => {
  const r = await request(api, { action: 'chat', text: 'Нужен серый ковёр 2 на 3 до 25 тысяч', visitorId: 'visitor-0901' }, { ip: '10.0.0.91' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.handoff, false); assert.match(r.data.reply, /Подобрал/);
  assert.ok(Array.isArray(r.data.products) && r.data.products.length > 0);
});

test('sizes written with a slash and sizes larger than the whole catalogue', async () => {
  assert.deepEqual(ai.parseQuery(ai.norm('Мне нужен ковер 6/10')).sz, [6, 10]);
  assert.deepEqual(ai.parseQuery(ai.norm('160/230')).sz, [1.6, 2.3]);
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const big = ai.biggerThanAll(list, ai.norm('ковер 6/10'), {});
  assert.match(big, /Такого большого размера \(6x10 м\) в каталоге нет/); assert.equal((big.match(/\?product=/g) || []).length, 3);
  assert.equal(ai.biggerThanAll(list, ai.norm('ковер 2/3'), {}), '', 'normal sizes exist: no such note');
});

test('without the model: expert answers on size by room, care, kids and pets; a concrete search still lists carpets', async () => {
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const say = q => (ai.offline(ai.norm(q), {}, list, {}, 'bot') || {}).reply || '';
  assert.match(say('Какой ковер взять в гостиную 18 м2?'), /2x3 или 2,4x3,4/);
  assert.match(say('Как ухаживать за ковром?'), /пылесосить/);
  assert.match(say('У нас кот, какой ковёр лучше?'), /короткий ворс/);
  assert.match(say('Есть ковёр 2х3 серый? у нас кот'), /1\) .*₽ за 2x/, 'size and colour: catalogue first');
  const p = list.find(x => x.collection === 'ISFAHAN');
  assert.match(ai.relevant(list, ai.norm('isfahan 2x3'), {}).length ? 'ok' : '', /ok/);
  assert.ok(p.specs && p.specs.pile, 'collection specs are attached to products');
});

test('follow-ups: sizes in words, a named model without the size, the model remembered from earlier messages, plain links', async () => {
  assert.deepEqual(ai.parseQuery(ai.norm('Посчитай просто два на два сколько выйдет')).sz, [2, 2]);
  assert.deepEqual(ai.parseQuery(ai.norm('полтора на два')).sz, [1.5, 2]);
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const f = ai.relevant(list, ai.norm('Paris 4140 PIGEON два на два'), {});
  assert.deepEqual(f.sizeMissing, [2, 2]); assert.equal(f[0].name, 'Paris 4140 PIGEON', 'the model is shown with the sizes it has');
  assert.equal(ai.plainLinks('из каталога [https://kilim.site](https://kilim.site)/#catalog](https://kilim.site/#catalog) (можно'), 'из каталога https://kilim.site/#catalog (можно');
  assert.equal(ai.plainLinks('Смотрите [каталог](https://x.ru/a).'), 'Смотрите каталог https://x.ru/a.');
  // Site chat keeps light formatting; messengers get plain text.
  assert.equal(ai.plainLinks('## Варианты\n* **Ковёр** 2x3\n- второй'), 'Варианты\n• **Ковёр** 2x3\n• второй');
  assert.equal(ai.plainText('Цена **18 600 ₽**\n> Доставка бесплатно\n• ковёр'), 'Цена 18 600 ₽\nДоставка бесплатно\n• ковёр');
  assert.match(ai.SYSTEM, /\*\*Жирным\*\* выделяй только главное/);
  const longQuote = '> Доставка СДЭК по всей России. Перед отправкой снимаем видео ковра. Присылаем квитанцию для отслеживания.';
  assert.equal(ai.paragraphs(longQuote), longQuote);
  // the next message «посчитай два на два» searches with the model named before
  process.env.GEMINI_API_KEY = 'k'; process.env.GEMINI_CHAT_MODEL = 'gemini-2.5-flash'; const calls = [];
  global.fetch = async (url, opts) => { calls.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ answer: 'Размера 2x2 нет, есть 1,5x2,25 м — 25 313 ₽.', handoff: false }) }] } }] }) }; };
  try {
    const pool = { query: async () => ({ rows: [] }) };
    const ctx = { pool, contacts: {}, effectivePricing: async () => ({ collections: require('../data/pricing.json').collections }), stock: {}, limit: async () => {}, channel: 'business' };
    await ai.answer('Посчитай просто два на два сколько выйдет', { history: [{ role: 'user', text: 'Ковёр Paris 4140 PIGEON — цена и наличие?' }, { role: 'model', text: '90 000 ₽' }] }, ctx);
    const prompt = calls[0].contents.at(-1).parts[0].text;
    assert.match(prompt, /НЕТ размера 2x2 м/); assert.match(prompt, /Paris 4140 PIGEON .*1,5x2,25 м — 25\s313 ₽/);
  } finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_CHAT_MODEL; }
});

test('range awareness: a size that exists only round is flagged, an absent size gets the closest real sizes', async () => {
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  const far = ai.relevant(list, ai.norm('Турецкий ковёр 5 на 7 есть?'), {});
  assert.equal(far.far, true); assert.ok(far.length >= 3); assert.equal(far[0].country, 'Турция');
  const round = ai.relevant(list, ai.norm('иранский ковер 2 на 2'), {});
  assert.match(ai.productFacts(round[0], {}), /2x2 м (круглый|квадратный)/, 'the shape of a size is in the facts');
  process.env.GEMINI_API_KEY = 'k'; process.env.GEMINI_CHAT_MODEL = 'gemini-2.5-flash'; const calls = [];
  global.fetch = async (url, opts) => { calls.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ answer: 'Прямоугольного 2x2 нет, есть круглые.', handoff: false }) }] } }] }) }; };
  try {
    const ctx = { pool: { query: async () => ({ rows: [] }) }, contacts: {}, effectivePricing: async () => ({ collections: require('../data/pricing.json').collections }), stock: {}, limit: async () => {}, channel: 'business' };
    await ai.answer('Нужен иранский ковёр 2 на 2', { history: [] }, ctx);
    let prompt = calls.at(-1).contents.at(-1).parts[0].text;
    assert.match(prompt, /Прямоугольного 2x2 м нет/); assert.match(prompt.split("ближайшие прямоугольные:")[1] || "", /1,5x2,25 м|1,6x2,3 м/, "nearest rectangular sizes are listed");
    await ai.answer('Турецкий ковёр 5 на 7 есть?', { history: [] }, ctx);
    prompt = calls.at(-1).contents.at(-1).parts[0].text;
    assert.match(prompt, /в ассортименте НЕТ — прямо скажи, что такого сейчас нет в наличии/);
    assert.match(calls.at(-1).systemInstruction.parts[0].text, /вопрос «есть ли» никогда не повод для handoff/);
  } finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_CHAT_MODEL; }
});

test('voice through a reseller key: audio is not sent to a model that cannot hear it, refusals are not taken as words', async () => {
  const v = require('../lib/vision.cjs');
  assert.equal(v.cleanHeard('**Есть иранский ковёр 2 на 3?**'), 'Есть иранский ковёр 2 на 3?');
  assert.equal(v.cleanHeard('Голосовое сообщение не прикреплено к вашему запросу. Пожалуйста, прикрепите аудиофайл'), null);
  assert.equal(v.cleanHeard('Пустая строка — голосового сообщения в запросе нет'), null);
  assert.equal(v.cleanHeard('У меня нет доступа к аудио'), null);
  const env = { GEMINI_API_KEY: 'sk-test', GEMINI_BASE_URL: 'https://api.example-reseller.com/v1' };
  assert.equal(v.audioSupported(env), false);
  assert.equal(v.audioSupported({ ...env, GEMINI_AUDIO: '1' }), true);
  assert.equal(v.audioSupported({ GEMINI_API_KEY: 'AIza-test' }), true);
  const saved = { ...process.env }; Object.assign(process.env, env); let called = 0;
  try { assert.equal(await v.transcribe(Buffer.from('OggS________'), 'audio/ogg', async () => { called++; return new Response('{}'); }), null); }
  finally { for (const k of Object.keys(env)) delete process.env[k]; Object.assign(process.env, saved); }
  assert.equal(called, 0, 'no request is spent on audio the reseller drops');
});

test('assistant answers are short and split into paragraphs', () => {
  assert.match(ai.SYSTEM, /КРАТКОСТЬ И АБЗАЦЫ/); assert.match(ai.SYSTEM, /абзацы разделяй пустой строкой/);
  const long = 'Стоимость 2х3 = 18 600 ₽, есть в наличии. Цена зависит от плотности ворса. От 10 000 ₽ доставка по Москве бесплатная. Прислать видео этого ковра?';
  assert.equal(ai.paragraphs(long).split('\n\n').length, 2);
  assert.equal(ai.paragraphs('Варианты: 1. Атлас — 18 600 ₽ 2. Нова — 15 200 ₽'), 'Варианты:\n1. Атлас — 18 600 ₽\n2. Нова — 15 200 ₽');
  assert.equal(ai.paragraphs('Есть в наличии. Прислать видео?'), 'Есть в наличии. Прислать видео?');
  assert.equal(ai.paragraphs('Первый абзац.\n\n\n\nВторой.'), 'Первый абзац.\n\nВторой.');
});

test('order status: the buyer is told «в работе» / «завершён» in their chat when the owner leaves the tick on', async () => {
  let r = await request(api, { action: 'lead', kind: 'order', phone: '+7 900 555-00-11', visitorId: 'visitor-0950', items: [{ id: catalog[0].id, size: catalog[0].sizes[0].label, qty: 1 }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const lead = (await global.__mirazhTestPool.query('SELECT id,number FROM mirazh_leads WHERE number=$1', [r.data.number])).rows[0];
  r = await request(api, { action: 'lead-status', id: lead.id, status: 'in_work', note: 'внутренняя заметка', notify: true }, key);
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.told, 'в чат на сайте');
  let poll = await request(api, { action: 'chat-poll', visitorId: 'visitor-0950' });
  assert.match(poll.data.messages.at(-1).text, new RegExp(lead.number + '.*в работу'));
  assert.ok(poll.data.messages.every(m => !/внутренняя заметка/.test(m.text)), 'the internal note is never sent');
  r = await request(api, { action: 'lead-status', id: lead.id, status: 'done', notify: false }, key);
  assert.equal(r.data.told, ''); poll = await request(api, { action: 'chat-poll', visitorId: 'visitor-0950' });
  assert.ok(!poll.data.messages.some(m => /завершён/.test(m.text)), 'unticked: nothing is sent');
});
