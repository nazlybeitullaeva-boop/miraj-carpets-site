process.env.CUSTOMER_ASSISTANT = '1';
const test = require('node:test'), assert = require('node:assert/strict'); const { newDb } = require('pg-mem');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = 'postgres://unit-test'; process.env.OWNER_API_TOKEN = 'unit-owner';
delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; delete process.env.GEMINI_CHAT_MODEL;
const memory = newDb(); const { Pool } = memory.adapters.createPg(); global.__mirazhTestPool = new Pool();
const origin = 'https://uzor-doma.vercel.app';
let ipN = 0;
async function request(body, headers = {}) {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await require('../api/catalog.js')({ method: 'POST', body, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': '10.7.0.' + (++ipN % 250), ...headers } }, res); return { status, data };
}
const owner = { authorization: 'Bearer unit-owner' };
const E = require('../lib/escalation.cjs'), K = require('../lib/knowledge.cjs'), ai = require('../lib/ai.cjs'), L = require('../lib/ai-log.cjs');
const realFetch = global.fetch;
const rows = async sql => (await global.__mirazhTestPool.query(sql)).rows;
const asks = async () => (await rows('SELECT * FROM mirazh_leads ORDER BY created_at')).filter(l => l.details.sub === 'ask');
function model(next, prompts = []) {
  process.env.GEMINI_API_KEY = 'unit-key'; process.env.GEMINI_CHAT_MODEL = 'gemini-2.5-flash';
  global.fetch = async (url, opts) => { prompts.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(typeof next === 'function' ? next() : next) }] } }] }) }; };
  return prompts;
}
function noModel() { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_CHAT_MODEL; }

test('escalation policy: only exceptional cases reach the owner, the server decides', () => {
  assert.deepEqual(E.detect('хочу поговорить с владельцем'), { reason: 'owner', hard: true });
  assert.deepEqual(E.detect('позовите живого человека'), { reason: 'owner', hard: true });
  assert.equal(E.detect('пришёл ковёр с браком').reason, 'complaint');
  assert.deepEqual(E.detect('сделайте скидку 20%'), { reason: 'discount', hard: true });
  assert.equal(E.detect('скидка 10% есть?'), null, 'the standard discount is the manager\'s own answer');
  assert.deepEqual(E.detect('можно ли вернуть ковёр, если не подойдёт?'), { reason: 'returns', hard: false });
  assert.deepEqual(E.detect('хочу вернуть ковёр'), { reason: 'returns', hard: true });
  assert.equal(E.detect('доставите в Севастополь?').reason, 'delivery');
  assert.equal(E.detect('отрежете дорожку 3,5 метра?').reason, 'custom');
  for (const q of ['чем турецкие ковры отличаются от иранских', 'какой ворс лучше для детской', 'как вывести пятно от вина', 'сколько стоит 2х3', 'вы не мошенники?'])
    assert.equal(E.detect(q), null, q);
  // A model handoff without a reason from the closed list is refused.
  assert.deepEqual(E.decide({ q: 'чем акрил лучше полипропилена', handoff: true, reason: 'none' }), { handoff: false, reason: null, rejected: 'no_reason' });
  assert.deepEqual(E.decide({ q: 'чем акрил лучше полипропилена', handoff: true }), { handoff: false, reason: null, rejected: 'no_reason' });
  assert.deepEqual(E.decide({ q: 'а какая плотность у этой модели?', handoff: true, reason: 'product_data' }), { handoff: true, reason: 'product_data', rejected: null });
  // The buyer's own words win over the model: a complaint goes to the owner even if the model answered it.
  assert.equal(E.decide({ q: 'ковёр пришёл порванный, верните деньги', handoff: false }).handoff, true);
  // A soft case already answered by the owner in the knowledge base stays with the manager.
  assert.equal(E.decide({ q: 'можно ли вернуть ковёр?', handoff: false, covered: r => r === 'returns' }).handoff, false);
  assert.equal(E.stripDeferrals('Акрил мягче и теплее. Уточню у менеджера и вернусь с ответом.'), 'Акрил мягче и теплее.');
});

test('expert knowledge base: countries, materials, care and interior are found by the words of the question', () => {
  const ids = q => K.match(q, []).base.map(x => x.entry.id);
  assert.ok(ids('Чем турецкие ковры отличаются от иранских?').includes('b-turkey'));
  assert.ok(ids('Чем турецкие ковры отличаются от иранских?').includes('b-iran'));
  assert.ok(ids('Вискоза или шерсть — что практичнее?').some(id => ['b-viscose', 'b-wool'].includes(id)));
  assert.deepEqual(ids('Как вывести пятно от кофе?'), ['b-stains']);
  assert.ok(ids('Какой цвет ковра подойдёт к серому дивану и обоям?').includes('b-colors'));
  assert.ok(ids('Ковёр линяет, что делать?').includes('b-shedding'));
  assert.equal(K.match('который час', []).base.length, 0, '«который» is not «кот»');
  for (const e of K.BASE) assert.ok(e.a.length > 60 && e.a.length < 700 && !/\d{2} ?\d{3} ₽/.test(e.a), 'general advice only, no prices: ' + e.id);
  assert.equal(K.personal('Анна, перезвоню вам через час'), true);
  assert.equal(K.personal('Да, в течение 14 дней, если ковёр без следов использования.'), false);
});

test('without the model: expert questions are answered from the base, never handed over', async () => {
  noModel(); await require('../lib/db.cjs').db();
  const before = (await asks()).length;
  let r = await request({ action: 'chat', text: 'Чем турецкие ковры отличаются от иранских?', visitorId: 'auto-v001' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.handoff, false); assert.match(r.data.reply, /Турецкие|Иранские/); assert.doesNotMatch(r.data.reply, /Уточню/);
  r = await request({ action: 'chat', text: 'Ковёр немного линяет, это нормально?', visitorId: 'auto-v002' });
  assert.equal(r.data.handoff, false); assert.match(r.data.reply, /ворс/);
  r = await request({ action: 'chat', text: 'Плюсы и минусы акрила?', visitorId: 'auto-v003' });
  assert.equal(r.data.handoff, false); assert.match(r.data.reply, /[Аа]крил/);
  assert.equal((await asks()).length, before, 'no request reached the owner');
});

test('self-learning: the owner answers once, the manager answers the same question himself next time', async () => {
  noModel();
  let r = await request({ action: 'chat', text: 'Можно ли вернуть ковёр, если не подойдёт по цвету?', visitorId: 'auto-v010' });
  assert.equal(r.data.handoff, true, 'return conditions are not known yet: the owner');
  const ask = (await asks()).find(l => l.details.visitorId === 'auto-v010');
  assert.ok(ask); assert.equal(ask.details.reason, 'returns'); assert.match(ask.details.question, /вернуть ковёр/);
  // The owner answers in the cabinet; the answer goes to the buyer and into the knowledge base.
  r = await request({ action: 'lead-reply', id: ask.id, text: 'Вернуть можно в течение 14 дней, если ковёр без следов использования и в упаковке. Доставку обратно оплачивает покупатель.' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.where, /базе знаний/);
  const kb = (await request({ action: 'ai-kb' }, owner)).data;
  const learned = kb.entries.find(e => e.source === 'owner-reply');
  assert.ok(learned, 'saved'); assert.equal(learned.section, 'returns'); assert.equal(learned.lead_number, ask.number);
  // Another buyer, other words: answered from the base, no request for the owner.
  const n = (await asks()).length;
  r = await request({ action: 'chat', text: 'А вернуть ковёр можно, если не подойдёт?', visitorId: 'auto-v011' });
  assert.equal(r.data.handoff, false); assert.match(r.data.reply, /14 дней/);
  assert.equal((await asks()).length, n);
  // A real return request is still the owner's.
  r = await request({ action: 'chat', text: 'Хочу вернуть ковёр, он мне не подошёл', visitorId: 'auto-v012' });
  assert.equal(r.data.handoff, true);
  // A personal reply is not saved as knowledge.
  const ask2 = (await asks()).find(l => l.details.visitorId === 'auto-v012');
  r = await request({ action: 'lead-reply', id: ask2.id, text: 'Здравствуйте! Перезвоню вам через 10 минут.' }, owner);
  assert.doesNotMatch(r.data.where, /базе знаний/);
  // The owner can switch an entry off: then the question goes to him again.
  r = await request({ action: 'ai-kb-save', id: learned.id, question: learned.question, answer: learned.answer, section: 'returns', active: false }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await request({ action: 'chat', text: 'А вернуть ковёр можно, если не подойдёт?', visitorId: 'auto-v013' });
  assert.equal(r.data.handoff, true);
});

test('knowledge base in the CRM: create, edit, delete; owner rules and answers reach the model as facts', async () => {
  let r = await request({ action: 'ai-kb' });
  assert.equal(r.status, 401, 'cabinet only');
  r = await request({ action: 'ai-kb-save', question: 'Доставка в Крым', answer: 'В Крым отправляем транспортной компанией КИТ, 3500–5000 ₽, предоплата 100%.', section: 'delivery' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data)); const crimea = r.data.id;
  r = await request({ action: 'ai-kb-save', question: 'Правило', answer: 'Всегда предлагай подложку к коврам от 2x3.', section: 'rules' }, owner);
  assert.equal(r.status, 200);
  r = await request({ action: 'ai-kb-save', question: 'x', answer: '' }, owner); assert.equal(r.status, 400);
  const prompts = model({ answer: 'В Крым отправим транспортной компанией КИТ, 3500–5000 ₽.', handoff: false, handoffReason: 'none', topic: 'delivery' });
  try {
    r = await request({ action: 'chat', text: 'Доставите в Крым?', visitorId: 'auto-v020' });
    assert.equal(r.data.handoff, false, 'Crimea is covered by the owner\'s answer');
    const facts = prompts.at(-1).contents.at(-1).parts[0].text;
    assert.match(facts, /БАЗА ЗНАНИЙ МАГАЗИНА[\s\S]*КИТ/); assert.match(facts, /ПРАВИЛА ПРОДАЖ ОТ ВЛАДЕЛЬЦА[\s\S]*подложку/);
    assert.ok(prompts.at(-1).generationConfig.responseSchema.properties.handoffReason.enum.includes('owner'));
  } finally { noModel(); }
  const used = (await rows(`SELECT uses FROM mirazh_ai_knowledge WHERE id='${crimea}'`))[0];
  assert.ok(used.uses >= 1, 'usage is counted');
  r = await request({ action: 'ai-kb-delete', id: crimea }, owner); assert.equal(r.status, 200);
  r = await request({ action: 'ai-kb-delete', id: crimea }, owner); assert.equal(r.status, 404);
  r = await request({ action: 'chat', text: 'Доставите в Крым?', visitorId: 'auto-v021' });
  assert.equal(r.data.handoff, true, 'after the entry is deleted Crimea is the owner\'s again');
});

test('the manager knows the buyer: CRM orders and what was already said are in the facts, the owner is not asked', async () => {
  const p = global.__mirazhTestPool, cat = require('../data/catalog.json').find(x => x.sizes.length > 1);
  let r = await request({ action: 'lead', kind: 'order', name: 'Ира', phone: '+7 900 555-44-33', visitorId: 'auto-v030', items: [{ id: cat.id, size: cat.sizes[0].label }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const prompts = model({ answer: `Ваш заказ ${r.data.number} в работе.`, handoff: false, handoffReason: 'none', topic: 'order' });
  try {
    await request({ action: 'chat', text: 'Нужен ковёр 2 на 3 в детскую, у нас кот', visitorId: 'auto-v030' });
    r = await request({ action: 'chat', text: 'Что с моим заказом?', visitorId: 'auto-v030' });
    assert.equal(r.data.handoff, false);
    const facts = prompts.at(-1).contents.at(-1).parts[0].text;
    assert.match(facts, /ДАННЫЕ CRM[\s\S]*З-\d{6}-\d{4}[\s\S]*статус: новый/);
    assert.match(facts, /УЖЕ ИЗВЕСТНО О КЛИЕНТЕ[^\n]*размер 2x3 м[^\n]*упомянул питомца/);
  } finally { noModel(); }
  assert.ok((await p.query('SELECT count(*)::int AS n FROM mirazh_ai_log')).rows[0].n > 0);
});

test('a model handoff without a valid reason: the answer stays with the manager, without «уточню у менеджера», and is logged as a gap', async () => {
  model({ answer: 'Обычно у иранских ковров хлопковая основа. Точнее уточню у менеджера и вернусь с ответом.', handoff: true, handoffReason: 'none', knowledgeGap: false, topic: 'materials' });
  try {
    const r = await request({ action: 'chat', text: 'Какая основа у иранских ковров?', visitorId: 'auto-v040' });
    assert.equal(r.data.handoff, false); assert.match(r.data.reply, /хлопковая основа/); assert.doesNotMatch(r.data.reply, /уточню/i);
    const log = (await rows("SELECT * FROM mirazh_ai_log WHERE chat_key='web:auto-v040'"))[0];
    assert.equal(log.rejected, 'no_reason'); assert.equal(log.gap, true); assert.equal(log.topic, 'materials');
    // The buyer asks to talk to the owner: handed over even though the model did not.
    model({ answer: 'Конечно, подскажу сам.', handoff: false, handoffReason: 'none' });
    const r2 = await request({ action: 'chat', text: 'Соедините меня с владельцем магазина', visitorId: 'auto-v041' });
    assert.equal(r2.data.handoff, true);
    assert.equal((await asks()).find(l => l.details.visitorId === 'auto-v041').details.reason, 'owner');
  } finally { noModel(); }
});

test('analytics in the CRM: autonomy, reasons, repeated questions, knowledge gaps, conversion', async () => {
  noModel();
  for (const v of ['auto-v050', 'auto-v051', 'auto-v052']) await request({ action: 'chat', text: 'Как ухаживать за шерстяным ковром?', visitorId: v });
  let r = await request({ action: 'ai-stats' });
  assert.equal(r.status, 401);
  r = await request({ action: 'ai-stats' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const s = r.data;
  assert.ok(s.total >= 10); assert.equal(s.total, s.autonomous + s.handoffs);
  assert.ok(s.handoffs >= 1 && s.reasons.returns >= 1 && s.reasons.owner >= 1);
  assert.ok(s.standardRate > 90, 'standard consultations are handled without the owner: ' + s.standardRate);
  assert.equal(s.target, 95); assert.equal(s.rejected.no_reason >= 1, true);
  assert.ok(s.repeated.some(x => x.count >= 3 && /ухаживать/.test(x.example)), 'repeated question is grouped');
  assert.ok(s.gaps.some(x => /основа/.test(x.example)), 'the rejected handoff is a gap to fill');
  assert.ok(s.conversations >= 10); assert.ok(s.converted >= 1, 'auto-v030 chatted and has an order'); assert.ok(s.conversionRate > 0);
  assert.match(L.topicOf('Сколько стоит доставка в Казань?'), /delivery/);
  r = await request({ action: 'ai-stats', from: 'bad' }, owner); assert.equal(r.status, 400);
});
