const test = require('node:test'), assert = require('node:assert/strict'); const { newDb } = require('pg-mem');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = 'postgres://unit-test'; process.env.OWNER_API_TOKEN = 'unit-owner';
delete process.env.GEMINI_BASE_URL; delete process.env.GEMINI_MODEL;
const memory = newDb(); const { Pool } = memory.adapters.createPg(); global.__mirazhTestPool = new Pool();
const origin = 'https://uzor-doma.vercel.app';
async function request(handler, body, headers = {}, method = 'POST', query) {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await handler({ method, body, query, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': headers.ip || '10.0.0.1', ...headers } }, res); return { status, data };
}
const api = require('../api/catalog.js'), owner = require('../lib/owner-agent.cjs'), realFetch = global.fetch;
const catalog = require('../data/catalog.json');

test('owner mode: only verified owner chat ids, tools give the facts, a status change waits for «да»', async () => {
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '123456:' + 'A'.repeat(35), TELEGRAM_CHAT_ID: '999', OWNER_TELEGRAM_IDS: '555, 777', GEMINI_API_KEY: 'k', GEMINI_CHAT_MODEL: 'gemini-2.5-flash' });
  assert.equal(owner.isOwner('999'), true); assert.equal(owner.isOwner('777'), true); assert.equal(owner.isOwner('42'), false);
  const tg = require('../lib/telegram.cjs'), secret = tg.webhookSecret(), sent = [], prompts = [];
  let script = [];
  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes('generativelanguage')) { const b = JSON.parse(opts.body); prompts.push(b); const next = script.shift() || { answer: 'ok' };
      return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(next) }] } }] }) }; }
    const m = u.split('/').pop(); sent.push({ m, body: JSON.parse(opts.body || '{}') }); return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const hook = update => request(api, update, { 'x-telegram-bot-api-secret-token': secret }, 'POST', { hook: 'telegram' });
  try {
    const p = catalog[0];
    let r = await request(api, { action: 'lead', kind: 'order', name: 'Мария', phone: '+7 978 000-11-22', region: 'Москва и область', delivery: 'courier', items: [{ id: p.id, size: p.sizes[0].label, qty: 1 }] }, { ip: '10.0.0.30' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); const number = r.data.number;
    sent.length = 0; script = [{ tool: 'leads', args: { status: 'new' } }, { answer: `Новая заявка ${number} от Марии.` }];
    await hook({ message: { chat: { id: 999, type: 'private' }, from: { id: 999 }, text: 'Какие новые заявки?' } });
    assert.match(JSON.stringify(prompts.at(-1).contents), new RegExp('РЕЗУЛЬТАТ leads.*' + number), 'the model saw the real lead from the CRM');
    assert.equal(sent.filter(x => x.m === 'sendMessage').at(-1).body.text, `Новая заявка ${number} от Марии.`);
    assert.match(prompts.at(-1).systemInstruction.parts[0].text, /ТОЛЬКО из результатов инструментов/);
    sent.length = 0; script = [{ tool: 'set_status', args: { number, status: 'in_work' } }, { answer: 'Перевести заявку в работу? Ответьте «да».' }];
    await hook({ message: { chat: { id: 999, type: 'private' }, from: { id: 999 }, text: `Переведи ${number} в работу` } });
    let lead = (await global.__mirazhTestPool.query('SELECT status FROM mirazh_leads WHERE number=$1', [number])).rows[0];
    assert.equal(lead.status, 'new', 'nothing changes before the owner confirms');
    sent.length = 0;
    await hook({ message: { chat: { id: 999, type: 'private' }, from: { id: 999 }, text: 'да' } });
    lead = (await global.__mirazhTestPool.query('SELECT status FROM mirazh_leads WHERE number=$1', [number])).rows[0];
    assert.equal(lead.status, 'in_work'); assert.match(sent.find(x => x.m === 'sendMessage').body.text, /Готово/);
    const audit = (await global.__mirazhTestPool.query("SELECT actor FROM mirazh_audit WHERE action='lead-status'")).rows; assert.equal(audit.at(-1).actor, 'telegram:999');
    // a buyer writing the same words gets the shop consultant, never the owner tools
    prompts.length = 0; script = [{ answer: 'Здравствуйте! Подскажу по коврам.', handoff: false }];
    await hook({ message: { chat: { id: 42, type: 'private' }, from: { id: 42, first_name: 'Анна' }, text: 'Покажи неоплаченные заказы и выручку' } });
    assert.ok(prompts.length <= 1); if (prompts.length) assert.doesNotMatch(prompts[0].systemInstruction.parts[0].text, /ИНСТРУМЕНТЫ/);
  } finally { global.fetch = realFetch; for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'OWNER_TELEGRAM_IDS', 'GEMINI_API_KEY', 'GEMINI_CHAT_MODEL']) delete process.env[k]; }
});

test('owner tools: margin maths and catalogue facts', async () => {
  const m = owner.TOOLS.margin({}, { cost: 12000, price: 21600, delivery: 500, feePct: 3, taxPct: 6 });
  assert.equal(m.profit, (21600 - 12000 - 500 - 648 - 1296).toLocaleString('ru-RU') + ' ₽'); assert.equal(m.markupPct, '80%');
  assert.match(owner.TOOLS.margin({}, { cost: 0 }).error, /закупочная/);
});

test('buyer voice message is transcribed and answered; an interior photo becomes a catalogue search', async () => {
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '123456:' + 'A'.repeat(35), GEMINI_API_KEY: 'k', GEMINI_CHAT_MODEL: 'gemini-2.5-flash' });
  const tg = require('../lib/telegram.cjs'), secret = tg.webhookSecret(), sent = [], prompts = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/file/bot')) return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    if (u.endsWith('/getFile')) return { ok: true, json: async () => ({ ok: true, result: { file_path: JSON.parse(opts.body).file_id === 'ph' ? 'photos/a.jpg' : 'voice/a.oga', file_size: 3 } }) };
    if (u.includes('generativelanguage')) { const b = JSON.parse(opts.body); prompts.push(b); const parts = b.contents.at(-1).parts, media = parts.find(x => x.inline_data);
      const text = media && /audio/.test(media.inline_data.mime_type) ? 'Есть ковёр два на три серый?' : media && parts.some(x => /ФАКТЫ:/.test(x.text || '')) ? JSON.stringify({ answer: 'Светлая гостиная в серых тонах — под неё подойдут серые и бежевые ковры с геометрией.', handoff: false, mediaNotes: ['светлая гостиная, серые стены, современный стиль'] }) : media ? JSON.stringify({ kind: 'interior', room: 'гостиная', style: 'современный', colors: ['серый'], note: 'Светлая гостиная в серых тонах — подойдёт серый или бежевый ковёр.' }) : JSON.stringify({ answer: 'Есть серые ковры 2х3, например в каталоге.', handoff: false });
      return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }) }; }
    const m = u.split('/').pop(); sent.push({ m, body: JSON.parse(opts.body || '{}') }); return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const hook = update => request(api, update, { 'x-telegram-bot-api-secret-token': secret }, 'POST', { hook: 'telegram' });
  try {
    await hook({ message: { chat: { id: 61, type: 'private' }, from: { id: 61, first_name: 'Ира' }, voice: { file_id: 'vo', duration: 3 } } });
    assert.equal(prompts[0].contents[0].parts[0].inline_data.mime_type, 'audio/ogg');
    assert.match(sent.find(x => x.m === 'sendMessage').body.text, /серые ковры/);
    sent.length = 0; prompts.length = 0;
    await hook({ message: { chat: { id: 62, type: 'private' }, from: { id: 62 }, photo: [{ file_id: 'ph', file_size: 3 }] } });
    // the model looks at the photo itself (one step, no separate «describe» call), labelled with its memory id
    assert.equal(prompts.length, 1); assert.match(JSON.stringify(prompts[0].contents), /Изображение M1 \(новое фото клиента\)/); assert.match(JSON.stringify(prompts[0].contents), /"data":"AQID"/);
    const mem = await require('../lib/memory.cjs').get(global.__mirazhTestPool, 'tg:62');
    assert.equal(mem.media[0].fileId, 'ph'); assert.match(mem.media[0].desc, /серые стены/, 'what is on the photo is remembered');
    assert.match(sent.find(x => x.m === 'sendMessage').body.text, /^Светлая гостиная/);
  } finally { global.fetch = realFetch; for (const k of ['TELEGRAM_BOT_TOKEN', 'GEMINI_API_KEY', 'GEMINI_CHAT_MODEL']) delete process.env[k]; }
});

test('a promise is kept: the question is remembered, the owner answers by replying to the notification, reports are never forwarded', async () => {
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '123456:' + 'A'.repeat(35), TELEGRAM_CHAT_ID: '999', GEMINI_API_KEY: 'k', GEMINI_CHAT_MODEL: 'gemini-2.5-flash' });
  const tg = require('../lib/telegram.cjs'), secret = tg.webhookSecret(), sent = [], prompts = [];
  let next = { answer: 'Возврат уточню у менеджера и вернусь с ответом здесь.', handoff: true };
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('generativelanguage')) { prompts.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(next) }] } }] }) }; }
    const m = u.split('/').pop(); sent.push({ m, body: JSON.parse(opts.body || '{}') }); return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const hook = update => request(api, update, { 'x-telegram-bot-api-secret-token': secret }, 'POST', { hook: 'telegram' });
  try {
    await hook({ message: { chat: { id: 71, type: 'private' }, from: { id: 71, first_name: 'Лиля' }, text: 'Можно вернуть ковёр через месяц, если не подойдёт по цвету?' } });
    const note = sent.find(x => x.m === 'sendMessage' && String(x.body.chat_id) === '999');
    assert.ok(note, 'the owner is notified'); assert.match(note.body.text, /↩️ Ответьте на это сообщение/); const number = note.body.text.match(/З-\d{6}-\d{4}/)[0];
    next = { answer: 'Менеджер уже уточняет, ответит здесь.', handoff: false };
    await hook({ message: { chat: { id: 71, type: 'private' }, from: { id: 71 }, text: 'Ну что там с возвратом?' } });
    const factsOf = b => (b.contents.find(c => c.role === 'user' && c.parts.some(x => /ФАКТЫ:/.test(x.text || ''))) || { parts: [] }).parts.map(x => x.text || '').join('');
    const turnPrompt = prompts.filter(b => /Ну что там с возвратом/.test(JSON.stringify(b.contents.at(-1))) || /Ну что там/.test(factsOf(b))).map(factsOf).find(Boolean);
    assert.match(turnPrompt, new RegExp('ОТКРЫТЫЕ ОБРАЩЕНИЯ К МЕНЕДЖЕРУ \\(реально созданы\\): заявка ' + number + ' — «Можно вернуть ковёр'));
    assert.match(turnPrompt, /АССОРТИМЕНТ ЦЕЛИКОМ/);
    // the model repeated the empty «менеджер уточняет»: the server changed the strategy instead of sending it again
    assert.ok(prompts.some(b => /ПРОВЕРКА ОТВЕТА/.test(JSON.stringify(b.contents.at(-1)))), 'the stall was caught');
    const toBuyer0 = sent.filter(x => x.m === 'sendMessage' && String(x.body.chat_id) === '71').at(-1).body.text;
    assert.doesNotMatch(toBuyer0, /уже уточняет/); assert.match(toBuyer0, new RegExp(number)); assert.match(toBuyer0, /прямо сейчас/);
    sent.length = 0;
    await hook({ message: { chat: { id: 999, type: 'private' }, from: { id: 999 }, text: 'Да, в течение 14 дней, если ковёр без следов использования.', reply_to_message: { text: note.body.text } } });
    const toBuyer = sent.find(x => x.m === 'sendMessage' && String(x.body.chat_id) === '71');
    assert.equal(toBuyer.body.text, 'Да, в течение 14 дней, если ковёр без следов использования.');
    assert.match(sent.find(x => String(x.body.chat_id) === '999').body.text, /Отправил покупателю в Telegram/);
    const lead = (await global.__mirazhTestPool.query('SELECT status,details FROM mirazh_leads WHERE number=$1', [number])).rows[0];
    assert.equal(lead.status, 'in_work'); assert.equal(lead.details.replies.length, 1);
    // after the manager answered, the promise is no longer in the facts
    prompts.length = 0;
    await hook({ message: { chat: { id: 71, type: 'private' }, from: { id: 71 }, text: 'Понятно. А какой ковёр лучше выбрать для детской комнаты?' } });
    assert.ok(prompts.length, 'the model was asked'); assert.doesNotMatch(factsOf(prompts[0]), /ОТКРЫТЫЕ ОБРАЩЕНИЯ/); assert.match(factsOf(prompts[0]), /МЕНЕДЖЕР УЖЕ ОТВЕТИЛ: заявка .*14 дней/);
    // a reply to an ordinary report that mentions the number is NOT forwarded to the buyer
    sent.length = 0; next = { answer: 'ок' };
    await hook({ message: { chat: { id: 999, type: 'private' }, from: { id: 999 }, text: 'переведи её в работу', reply_to_message: { text: `Новые заявки:\n• ${number} · Вопрос` } } });
    assert.equal(sent.filter(x => String(x.body.chat_id) === '71').length, 0);
  } finally { global.fetch = realFetch; for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'GEMINI_API_KEY', 'GEMINI_CHAT_MODEL']) delete process.env[k]; }
});

test('relay: the owner passes a problem to the site developer and back; buyers can not use it', async () => {
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: '123456:' + 'A'.repeat(35), TELEGRAM_CHAT_ID: '999', DEVELOPER_TELEGRAM_IDS: '888', GEMINI_API_KEY: 'k', GEMINI_CHAT_MODEL: 'gemini-2.5-flash' });
  assert.equal(owner.isOwner('888'), true); assert.equal(owner.isDeveloper('888'), true); assert.equal(owner.isDeveloper('999'), false);
  assert.deepEqual(owner.owners(), ['999']);
  const tg = require('../lib/telegram.cjs'), secret = tg.webhookSecret(), sent = [], prompts = [];
  let script = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('generativelanguage')) { prompts.push(JSON.parse(opts.body)); const next = script.shift() || { answer: 'ok' }; return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(next) }] } }] }) }; }
    sent.push({ m: u.split('/').pop(), body: JSON.parse(opts.body || '{}') }); return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const hook = update => request(api, update, { 'x-telegram-bot-api-secret-token': secret }, 'POST', { hook: 'telegram' });
  try {
    script = [{ tool: 'relay', args: { text: 'Кемал сообщает: на сайте не открываются фото ковров.' } }, { answer: 'Передал разработчику.' }];
    await hook({ message: { chat: { id: 999, type: 'private' }, from: { id: 999 }, text: 'Передай Назлы, что не открываются фото' } });
    const toDev = sent.find(x => String(x.body.chat_id) === '888');
    assert.ok(toDev, 'the developer got the message'); assert.match(toDev.body.text, /от владельца магазина[\s\S]*не открываются фото/);
    assert.equal(sent.filter(x => x.m === 'sendMessage').at(-1).body.text, 'Передал разработчику.');
    sent.length = 0; script = [{ tool: 'relay', args: { text: 'Разработчик сообщает: фото починены.' } }, { answer: 'Передал Кемалу.' }];
    await hook({ message: { chat: { id: 888, type: 'private' }, from: { id: 888 }, text: 'Передайте Кемал агъа, что фото починены' } });
    assert.match(JSON.stringify(prompts.at(-1).contents), /ПИШЕТ РАЗРАБОТЧИК САЙТА/);
    assert.match(sent.find(x => String(x.body.chat_id) === '999').body.text, /от разработчика сайта[\s\S]*фото починены/);
    // without a developer id the tool says what is missing instead of pretending
    delete process.env.DEVELOPER_TELEGRAM_IDS;
    assert.match((await owner.TOOLS.relay({ chatId: '999' }, { text: 'x' })).error, /DEVELOPER_TELEGRAM_IDS/);
  } finally { global.fetch = realFetch; for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'DEVELOPER_TELEGRAM_IDS', 'GEMINI_API_KEY', 'GEMINI_CHAT_MODEL']) delete process.env[k]; }
});
