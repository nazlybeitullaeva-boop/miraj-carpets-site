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

test('перехват владельцем: ассистент молчит и после ответа владельца — только явный возврат', async () => {
  const p = global.__mirazhTestPool, key = 'web:visitor-hot-03';
  const visitor = 'visitor-hot-03';
  await ai.pause(p, key, 12);
  assert.equal(ai.isPaused(await ai.loadChat(p, key)), true, 'после перехвата ассистент на паузе');
  // Ассистент не отвечает в перехваченном диалоге.
  let r = await request({ action: 'chat', text: 'А сколько ждать доставку?', visitorId: visitor }, '10.2.0.41');
  assert.equal(r.status, 200);
  assert.equal(r.data.reply || null, null, 'в перехваченном диалоге ответа нет');
  // Ответ владельца не снимает паузу: управление возвращают только явно.
  await ai.ownerReply(p, key, 'Ильдар, я на связи — оформляю');
  assert.equal(ai.isPaused(await ai.loadChat(p, key)), true, 'после ответа владельца ассистент всё ещё молчит');
  // Явный возврат — кнопка «Вернуть ИИ» в кабинете.
  await ai.resume(p, key);
  assert.equal(ai.isPaused(await ai.loadChat(p, key)), false, 'ассистент снова отвечает только после явного возврата');
});

test('торг по выбранному ковру не оформляет заказ — сначала решение владельца', async () => {
  const orders = async () => (await leads()).filter(x => x.kind === 'order').length;
  const before = await orders();
  const r = await request({ action: 'chat', text: 'Беру, а скидку сделаете?', visitorId: 'visitor-hot-04', productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.21');
  assert.equal(r.status, 200);
  assert.equal(await orders(), before, 'заказ не создан до решения по скидке');
  assert.doesNotMatch(r.data.reply || '', /передала ваш заказ/, 'покупателю не обещают оформленный заказ');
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

test('в карточке владельцу есть фото, артикул, размер, цена и ссылка на товар', async () => {
  const H = require('../lib/sales-handoff.cjs');
  const card = H.ownerCard({
    lead: { number: 'З-261210-7777', total: 24000 },
    items: [{ id: 'kovry-opt-48492', name: 'AMANA 5407A', sku: '5407A', size: '2x3 м', qty: 1, price: 24000, photo: 'https://kovry-opt.ru/upload/amana.jpg' }],
    buyer: { name: 'ТЕСТ', phone: '+7 978 000-00-00' }, siteUrl: 'https://kilim.site'
  });
  assert.match(card, /Фото: https:\/\/kovry-opt\.ru\/upload\/amana\.jpg/);
  assert.match(card, /Артикул: 5407A/);
  assert.match(card, /Размер: 2x3 м/);
  assert.match(card, new RegExp('Стоимость: ' + (24000).toLocaleString('ru-RU').replace(/\s/g, '\\s') + ' ₽'));
  assert.match(card, /Ссылка на товар: https:\/\/kilim\.site\/\?product=kovry-opt-48492/);
});

test('тестовая заявка помечается TEST и не путается с настоящим заказом', async () => {
  const p = global.__mirazhTestPool;
  const r = await request({ action: 'lead', kind: 'order', name: 'ТЕСТ-проверка', phone: '+7 978 000-33-44',
    items: [{ id: carpet.id, size: carpet.sizes[0].label, qty: 1 }], comment: 'TEST: проверка передачи горячего клиента' }, '10.2.0.51');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const row = (await p.query("SELECT details FROM mirazh_leads WHERE number=$1", [r.data.number])).rows[0];
  assert.equal(row.details.test, true);
  const n = (await p.query("SELECT title, body FROM mirazh_notifications WHERE dedupe_key LIKE 'lead:%' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.match(n.title, /^🧪 TEST/);
  assert.match(n.body, /тестовая проверка/);
  assert.match(n.body, /Фото: |—/, 'фото или честное «—», если у товара нет снимка');
});

test('торг по выбранному ковру не создаёт заказ, а уходит владельцу на согласование цены', async () => {
  const p = global.__mirazhTestPool;
  const visitor = 'visitor-torg-01';
  await request({ action: 'chat', text: 'Расскажите про этот ковёр', visitorId: visitor, productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.61');
  const r = await request({ action: 'chat', text: 'Дайте скидку 20%, тогда беру', visitorId: visitor, productId: carpet.id, size: carpet.sizes[0].label }, '10.2.0.61');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const rows = (await p.query("SELECT kind, details FROM mirazh_leads WHERE details->>'visitorId'=$1", [visitor])).rows;
  assert.equal(rows.filter(x => x.kind === 'order').length, 0, 'окончательный заказ не оформлен до согласования цены');
  const ask = rows.find(x => x.details && x.details.reason === 'discount');
  assert.ok(ask, 'запрос на согласование цены передан владельцу: ' + JSON.stringify(rows.map(x => x.kind + '/' + (x.details.reason || ''))));
});
