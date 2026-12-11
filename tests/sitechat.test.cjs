process.env.CUSTOMER_ASSISTANT = '1';
const test = require('node:test'), assert = require('node:assert/strict'); const { newDb } = require('pg-mem');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = 'postgres://unit-test'; process.env.OWNER_API_TOKEN = 'unit-owner';
delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; delete process.env.GEMINI_CHAT_MODEL;
const memory = newDb(); const { Pool } = memory.adapters.createPg(); global.__mirazhTestPool = new Pool();
const origin = 'https://kilim.site';
async function request(body, ip = '10.1.0.1') {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await require('../api/catalog.js')({ method: 'POST', body, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': ip } }, res); return { status, data };
}
const sc = require('../lib/sitechat.cjs'), ai = require('../lib/ai.cjs');
const leads = async () => (await global.__mirazhTestPool.query('SELECT * FROM mirazh_leads ORDER BY created_at')).rows;
let carpet;
test.before(async () => {
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  carpet = list.find(p => p.sizes.length >= 3 && p.sizes.every(s => s.retailPrice) && /^\d/.test(p.sizes[0].label) && !p.sizes[0].perMeter);
});

test('phone numbers are recognised in the usual Russian spellings, other digits are not', () => {
  assert.equal(sc.findPhone('позвоните 8 978 123-45-67'), '+79781234567');
  assert.equal(sc.findPhone('+7 (916) 555-11-22 Анна'), '+79165551122');
  assert.equal(sc.findPhone('9161234567'), '+79161234567');
  assert.equal(sc.findPhone('ковёр 200x300 за 18600'), null);
  assert.equal(sc.findPhone('артикул 4433A размер 2x3'), null);
});

test('question about the open carpet is answered from the price list, without the model, with its card', async () => {
  const r = await request({ action: 'chat', text: 'Сколько стоит и есть в наличии?', visitorId: 'visitor-sc01', productId: carpet.id, size: carpet.sizes[1].label });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.reply.startsWith(carpet.name));
  const first = r.data.reply.split('\n')[1];
  assert.ok(first.includes(carpet.sizes[1].label.split(' · ')[0]), 'the chosen size comes first');
  assert.match(r.data.reply, /₽/); assert.deepEqual(r.data.products, [carpet.id]); assert.equal(r.data.handoff, false);
  assert.equal((await leads()).length, 0);
});

test('a phone number typed in the chat becomes a request with the carpet and the conversation', async () => {
  const r = await request({ action: 'chat', text: 'Перезвоните мне +7 978 123-45-67', visitorId: 'visitor-sc01', productId: carpet.id, size: carpet.sizes[1].label });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.reply, /Заявка З-\d{6}-\d{4}/); assert.ok(r.data.lead.number);
  const l = (await leads()).at(-1);
  assert.equal(l.phone, '+79781234567'); assert.equal(l.details.sub, 'callback'); assert.equal(l.details.visitorId, 'visitor-sc01');
  assert.equal(l.details.items[0].id, carpet.id); assert.equal(l.details.items[0].size, carpet.sizes[1].label);
  assert.match(l.details.comment, /Клиент: Сколько стоит/); assert.match(l.details.comment, /Перезвоните мне/);
});

test('«хочу заказать» по выбранному ковру сразу передаётся Кемалу — без анкеты', async () => {
  // Telegram-first: имя и телефон больше не собираем, оплату и адрес согласует владелец в своём Telegram.
  const before = (await leads()).length;
  const r = await request({ action: 'chat', text: 'Хочу заказать', visitorId: 'visitor-sc02', productId: carpet.id, size: carpet.sizes[0].label }, '10.1.0.2');
  assert.equal(r.data.askContact, false, 'форму контактов не показываем');
  assert.ok(r.data.lead && r.data.lead.number, 'заявка создана и ушла владельцу');
  assert.match(r.data.reply, /З-\d{6}-\d{4}/);
  assert.match(r.data.reply, /https:\/\/t\.me\/Kemal_Mark_X/, 'покупатель получает личную ссылку Кемала');
  assert.doesNotMatch(r.data.reply, /имя и телефон/);
  const rows = await leads();
  assert.equal(rows.length, before + 1);
  assert.equal(rows.at(-1).kind, 'order');
  assert.equal(rows.at(-1).details.visitorId, 'visitor-sc02');
});

test('the model is told which carpet is open; its order with a phone goes to the CRM', async () => {
  process.env.GEMINI_API_KEY = 'unit-key'; process.env.GEMINI_CHAT_MODEL = 'gemini-2.5-flash';
  const realFetch = global.fetch, sent = [];
  const reply = { answer: 'Оформляю! Доставка СДЭК в Казань.', handoff: false, intent: 'order', order: { productId: carpet.id, size: carpet.sizes[0].label, qty: 1, name: 'Ильдар', phone: '', city: 'Казань', delivery: 'cdek' } };
  global.fetch = async (url, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(reply) }] } }] }) }; };
  try {
    let r = await request({ action: 'chat', text: 'Беру его, отправьте в Казань', visitorId: 'visitor-sc03', productId: carpet.id, size: carpet.sizes[0].label }, '10.1.0.3');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const facts = sent[0].contents.at(-1).parts[0].text;
    assert.match(facts, /СЕЙЧАС СМОТРИТ/); assert.ok(facts.includes('?product=' + encodeURIComponent(carpet.id)));
    // Готовность к покупке по выбранному ковру: заявка уходит владельцу сразу, даже без телефона
    // (покупатель на связи в этом чате), но телефон для доставки всё равно запрашиваем.
    // Telegram-first: клиент передан Кемалу, данные больше не собираем (адрес и оплату согласует он).
    assert.equal(r.data.askContact, false, 'after the handoff nothing more is collected');
    assert.ok(r.data.lead && r.data.lead.number, 'hot lead reaches the owner without waiting for the phone');
    reply.order.phone = '89161112233'; reply.answer = 'Спасибо, Ильдар!';
    r = await request({ action: 'chat', text: 'Ильдар, 89161112233', visitorId: 'visitor-sc04', productId: carpet.id, size: carpet.sizes[0].label }, '10.1.0.4');
    // A phone in the message is handled before the model: request created at once.
    assert.ok(r.data.lead && r.data.lead.number);
    reply.answer = 'Записал!'; const before = (await leads()).length;
    r = await request({ action: 'chat', text: 'Да, оформляйте на Ильдара', visitorId: 'visitor-sc05', productId: carpet.id, size: carpet.sizes[0].label }, '10.1.0.5');
    assert.ok(r.data.lead && r.data.lead.number, JSON.stringify(r.data));
    const l = (await leads()).at(-1); assert.equal((await leads()).length, before + 1);
    assert.equal(l.kind, 'order'); assert.equal(l.phone, '+79161112233'); assert.equal(l.name, 'Ильдар'); assert.equal(l.details.delivery, 'cdek'); assert.equal(l.details.region, 'Казань');
    assert.ok(l.total > 0, 'price is recalculated on the server');
  } finally { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_CHAT_MODEL; }
});

test('site chat receives a single combined turn and keeps the budget across fragments', async () => {
  const id = 'visitor-sc-burst';
  const fragments = ['Ищу ковёр в гостиную', 'Размер 2 на 3', 'Бюджет до 20 тыс', 'Нет, бюджет до 25 тыс'];
  const r = await request({action:'chat', visitorId:id, fragments}, '10.1.0.61');
  assert.equal(r.status, 200);
  assert.equal(r.data.handoff, false);
  assert.ok(r.data.reply);
  const chat = await ai.loadChat(global.__mirazhTestPool, 'web:'+id);
  assert.equal(chat.history.filter(t=>t.role==='user').length,1);
  assert.equal(chat.state.prefs.budget,25000);
  assert.deepEqual(chat.state.prefs.size,[2,3]);
});

test('карточки вариантов открывают тот же размер и цену, что названы в ответе', async () => {
  const r = await request({ action: 'chat', text: 'нужен ковёр 2 на 3 метра до 20000', visitorId: 'visitor-sc-picks' }, '10.1.0.71');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(Array.isArray(r.data.products) && r.data.products.length, 'варианты предложены');
  assert.ok(Array.isArray(r.data.picks) && r.data.picks.length, 'к вариантам приложен размер');
  const lines = r.data.reply.split('\n').filter(l => /^\d+\)/.test(l));
  assert.equal(lines.length, r.data.picks.length);
  for (const [i, line] of lines.entries()) {
    const pick = r.data.picks[i];
    assert.equal(pick.id, r.data.products[i], 'порядок карточек совпадает с текстом');
    const dim = String(pick.size).split(' · ')[0];
    assert.ok(line.includes(dim), `строка «${line}» называет размер ${dim}`);
    const rub = String(pick.price).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    const flat = line.replace(/[\u00a0\u202f]/g, ' ');
    assert.ok(flat.includes(rub), `строка «${line}» называет цену ${rub}`);
  }
});
