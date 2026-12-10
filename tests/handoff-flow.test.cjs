process.env.CUSTOMER_ASSISTANT = '1';
process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'C'.repeat(35);
process.env.TELEGRAM_CHAT_ID = '777001';
const test = require('node:test'), assert = require('node:assert/strict'); const { newDb } = require('pg-mem');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = 'postgres://unit-test'; process.env.OWNER_API_TOKEN = 'unit-owner';
delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; delete process.env.GEMINI_CHAT_MODEL;
const memory = newDb(); const { Pool } = memory.adapters.createPg(); global.__mirazhTestPool = new Pool();
const origin = 'https://kilim.site';
async function request(body, ip = '10.2.0.1') {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await require('../api/catalog.js')({ method: 'POST', body, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': ip } }, res); return { status, data };
}
const ai = require('../lib/ai.cjs');
const leads = async () => (await global.__mirazhTestPool.query('SELECT * FROM mirazh_leads ORDER BY created_at')).rows;
let carpet;
test.before(async () => {
  const list = await ai.products(async () => ({ collections: require('../data/pricing.json').collections }), null);
  carpet = list.find(p => p.sizes.length >= 3 && p.sizes.every(s => s.retailPrice) && /^\d/.test(p.sizes[0].label) && !p.sizes[0].perMeter);
});

test('«как оплатить?» по выбранному ковру = горячий клиент: заявка, карточка владельцу, контакт покупателю', async () => {
  const sent = [];
  const realFetch = global.fetch;
  global.fetch = async (url, o) => { sent.push({ url: String(url), body: o && o.body ? JSON.parse(o.body) : null }); return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) }; };
  try {
    const visitor = 'visitor-hot-01';
    // 1. Покупатель смотрит конкретный ковёр в конкретном размере.
    let r = await request({ action: 'chat', text: 'Расскажите про этот ковёр', visitorId: visitor, productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.11');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    // 2. Спрашивает про оплату — это уже готовность к покупке.
    r = await request({ action: 'chat', text: 'Как оплатить?', visitorId: visitor, productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.11');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.lead && r.data.lead.number, 'заявка создана без ожидания телефона: ' + JSON.stringify(r.data));
    assert.match(r.data.reply, /Кемалу/, 'покупатель получает подтверждение передачи');
    assert.match(r.data.reply, /Kemal_Mark_X/, 'и официальный контакт владельца');
    const l = (await leads()).filter(x => x.kind === 'order');
    assert.equal(l.length, 1, 'ровно одна заявка');
    assert.equal(l[0].number, r.data.lead.number);
    assert.ok(l[0].total > 0, 'сумма посчитана сервером');
    assert.equal(l[0].details.hotLead, true);
    // Карточка ушла владельцу одним сообщением вместе с кнопкой «Открыть диалог».
    const card = sent.find(x => x.url.includes('sendMessage') && /ГОТОВЫЙ К ПОКУПКЕ КЛИЕНТ/.test(JSON.stringify(x.body)));
    assert.ok(card, 'карточка горячего клиента отправлена в Telegram владельца');
    assert.match(card.body.text, /Номер заявки CRM: /);
    assert.match(card.body.text, /Ссылка на товар: /);
    assert.ok(card.body.reply_markup && /owner\.html#chat=/.test(JSON.stringify(card.body.reply_markup)), 'кнопка к диалогу');
    // 3. Повторный вопрос не плодит заявки.
    r = await request({ action: 'chat', text: 'Так куда переводить деньги?', visitorId: visitor, productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.11');
    assert.equal(r.status, 200);
    assert.equal((await leads()).filter(x => x.kind === 'order').length, 1, 'дубль заявки исключён');
  } finally { global.fetch = realFetch; }
});

test('общий вопрос о доставке без выбранного ковра не создаёт заказ', async () => {
  const before = (await leads()).length;
  const r = await request({ action: 'chat', text: 'Сколько стоит доставка в Казань?', visitorId: 'visitor-hot-02' }, '10.2.0.12');
  assert.equal(r.status, 200);
  assert.equal((await leads()).length, before, 'консультация не превращается в заявку');
  assert.doesNotMatch(r.data.reply || '', /передала ваш заказ/);
});

test('владелец перехватил диалог — ассистент молчит, и диалог можно вернуть', async () => {
  const p = global.__mirazhTestPool, key = 'web:visitor-hot-03';
  const chat = await ai.loadChat(p, key);
  await ai.pause(p, key, 12);
  const paused = await ai.loadChat(p, key);
  assert.equal(ai.isPaused(paused), true, 'после перехвата ассистент на паузе');
  await ai.ownerReply(p, key, 'Ильдар, я на связи — оформляю');
  const back = await ai.loadChat(p, key);
  assert.equal(ai.isPaused(back), false, 'ответ владельца возвращает диалог ассистенту');
  void chat; void paused;
});

test('торг по выбранному ковру не оформляет заказ — сначала решение владельца', async () => {
  const before = (await leads()).length;
  const r = await request({ action: 'chat', text: 'Беру, а скидку сделаете?', visitorId: 'visitor-hot-04', productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.21');
  assert.equal(r.status, 200);
  assert.equal((await leads()).length, before, 'заказ не создан до решения по скидке');
});

test('одновременные обращения разных покупателей не смешиваются и не дублируются', async () => {
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 2 } }) });
  try {
    const [a, b] = await Promise.all([
      request({ action: 'chat', text: 'Как оплатить?', visitorId: 'visitor-par-01', productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.31'),
      request({ action: 'chat', text: 'Как оплатить?', visitorId: 'visitor-par-02', productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.32')
    ]);
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.ok(a.data.lead && b.data.lead);
    assert.notEqual(a.data.lead.number, b.data.lead.number, 'у каждого покупателя своя заявка');
    const rows = (await global.__mirazhTestPool.query("SELECT number, details->>'visitorId' AS v FROM mirazh_leads WHERE kind='order'")).rows;
    const mine = rows.filter(r => ['visitor-par-01', 'visitor-par-02'].includes(r.v));
    assert.equal(mine.length, 2, 'по одной заявке на покупателя');
  } finally { global.fetch = realFetch; }
});
