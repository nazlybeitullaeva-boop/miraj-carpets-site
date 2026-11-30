const test = require('node:test'), assert = require('node:assert/strict');
const G = require('../lib/gemini.cjs');

test('only GEMINI_API_KEY is needed: models have defaults, overrides still win', () => {
  assert.equal(G.chatModel({}), '', 'no key → AI is off');
  assert.equal(G.chatModel({ GEMINI_API_KEY: 'k' }), G.DEFAULT_CHAT_MODEL);
  assert.equal(G.textModel({ GEMINI_API_KEY: 'k' }), G.DEFAULT_TEXT_MODEL);
  assert.equal(G.chatModel({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-x', GEMINI_CHAT_MODEL: 'gemini-chat' }), 'gemini-chat');
  assert.equal(G.textModel({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-x', GEMINI_CHAT_MODEL: 'gemini-chat' }), 'gemini-x');
  assert.equal(G.chatModel({ GEMINI_API_KEY: 'k', GEMINI_CHAT_MODEL: '../evil' }), '', 'model names go into the URL: only safe characters');
  assert.equal(G.chatModel({ GEMINI_API_KEY: '   ' }), '', 'a blank key is no key');
  const ai = require('../lib/ai.cjs');
  assert.equal(ai.configured({ GEMINI_API_KEY: 'k' }), G.DEFAULT_CHAT_MODEL);
});

test('thinking settings match the model generation (never both fields)', () => {
  assert.deepEqual(G.thinking('gemini-2.5-flash'), { thinkingBudget: 0 });
  assert.equal(G.thinking('gemini-2.5-flash-lite'), null);
  assert.deepEqual(G.thinking('gemini-flash-latest'), { thinkingLevel: 'low' });
  assert.deepEqual(G.thinking('gemini-3.5-flash'), { thinkingLevel: 'low' });
  const c = G.config('gemini-flash-latest', { maxOutputTokens: 400 });
  assert.equal(c.maxOutputTokens, 1424, 'room for thinking tokens so the answer is not cut');
  assert.equal(G.config('gemini-2.5-flash', { maxOutputTokens: 400 }).maxOutputTokens, 400);
});

test('owner check explains what is wrong in plain words', async () => {
  assert.match((await G.check(async () => { throw Error('no call'); }, {})).error, /GEMINI_API_KEY/);
  const env = { GEMINI_API_KEY: 'k' }; let sent;
  let r = await G.check(async (url, o) => { sent = { url, o }; return { ok: true }; }, env);
  assert.equal(r.ok, true); assert.match(sent.url, /gemini-flash-latest:generateContent$/); assert.equal(sent.o.headers['x-goog-api-key'], 'k');
  assert.match((await G.check(async () => ({ ok: false, status: 403 }), env)).error, /ключ/);
  assert.match((await G.check(async () => ({ ok: false, status: 404 }), env)).error, /модель/);
  assert.match((await G.check(async () => ({ ok: false, status: 429 }), env)).error, /лимит/);
  assert.match((await G.check(async () => { throw Error('timeout'); }, env)).error, /не ответил/);
});

test('a reseller key: format is detected from the key and the address', () => {
  assert.equal(G.format({ GEMINI_API_KEY: 'AIzaX' }), 'gemini', 'no address → Google');
  assert.equal(G.format({ GEMINI_API_KEY: 'sk-abc', GEMINI_BASE_URL: 'https://api.seller.ru' }), 'openai');
  assert.equal(G.format({ GEMINI_API_KEY: 'k', GEMINI_BASE_URL: 'https://api.seller.ru/v1/' }), 'openai');
  assert.equal(G.format({ GEMINI_API_KEY: 'k', GEMINI_BASE_URL: 'https://gemini.seller.ru' }), 'gemini');
  assert.equal(G.format({ GEMINI_API_KEY: 'sk-abc', GEMINI_BASE_URL: 'https://x.ru', GEMINI_API_FORMAT: 'gemini' }), 'gemini', 'override wins');
  assert.equal(G.format({ GEMINI_API_KEY: 'sk-abc', GEMINI_API_FORMAT: 'openai' }), 'gemini', 'openai format needs an address');
  assert.equal(G.base({ GEMINI_BASE_URL: 'http://insecure.ru' }), '', 'https only');
  assert.equal(G.url('m', { GEMINI_BASE_URL: 'https://p.ru/v1beta/' }), 'https://p.ru/v1beta/models/m:generateContent', 'a pasted /v1beta is not doubled');
});

test('Gemini-compatible proxy: same request, seller address, both auth headers', async () => {
  const env = { GEMINI_API_KEY: 'k1', GEMINI_BASE_URL: 'https://gemini.seller.ru' }; let sent;
  await G.post('gemini-flash-latest', { contents: [] }, async (u, o) => { sent = { u, o }; return { ok: true }; }, 1000, env);
  assert.equal(sent.u, 'https://gemini.seller.ru/v1beta/models/gemini-flash-latest:generateContent');
  assert.equal(sent.o.headers['x-goog-api-key'], 'k1'); assert.equal(sent.o.headers.Authorization, 'Bearer k1');
});

test('OpenAI-format reseller: request translated, answer returned in Gemini shape', async () => {
  const env = { GEMINI_API_KEY: 'sk-test', GEMINI_BASE_URL: 'https://api.seller.ru/v1' }, calls = [];
  const body = { systemInstruction: { parts: [{ text: 'Ты менеджер' }] },
    contents: [{ role: 'user', parts: [{ text: 'привет' }] }, { role: 'model', parts: [{ text: 'здравствуйте' }] }, { role: 'user', parts: [{ inline_data: { mime_type: 'image/png', data: 'AAA' } }, { text: 'чек' }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 400, responseMimeType: 'application/json', responseSchema: { type: 'OBJECT' }, thinkingConfig: { thinkingLevel: 'low' } } };
  const r = await G.post('gemini-2.5-flash', body, async (u, o) => { calls.push({ u, o, b: JSON.parse(o.body) });
    return { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '```json\n{"answer":"Да","handoff":false}\n```' } }] }) }; }, 1000, env);
  const c = calls[0];
  assert.equal(c.u, 'https://api.seller.ru/v1/chat/completions'); assert.equal(c.o.headers.Authorization, 'Bearer sk-test');
  assert.equal(c.b.model, 'gemini-2.5-flash'); assert.equal(c.b.max_tokens, 400); assert.equal(c.b.temperature, 0.2);
  assert.deepEqual(c.b.response_format, { type: 'json_object' }); assert.equal(c.b.thinkingConfig, undefined);
  assert.equal(c.b.messages[0].role, 'system'); assert.match(c.b.messages[0].content, /Ты менеджер[\s\S]*JSON/);
  assert.deepEqual(c.b.messages.slice(1).map(m => m.role), ['user', 'assistant', 'user']);
  assert.deepEqual(c.b.messages[3].content, [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }, { type: 'text', text: 'чек' }]);
  const d = await r.json();
  assert.equal(d.candidates[0].finishReason, 'STOP');
  assert.deepEqual(JSON.parse(d.candidates[0].content.parts[0].text), { answer: 'Да', handoff: false }, 'code fences removed');
});

test('OpenAI-format reseller: retry without response_format, errors and model list in the check', async () => {
  const env = { GEMINI_API_KEY: 'sk-test', GEMINI_BASE_URL: 'https://api.seller.ru/v1' }, seen = [];
  const r = await G.post('m', { contents: [], generationConfig: { responseMimeType: 'application/json' } }, async (u, o) => { const b = JSON.parse(o.body); seen.push(!!b.response_format);
    return b.response_format ? { ok: false, status: 400 } : { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: '{}' } }] }) }; }, 1000, env);
  assert.deepEqual(seen, [true, false]); assert.equal((await r.json()).candidates[0].finishReason, 'MAX_TOKENS');
  const ok = await G.check(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'работает' } }] }) }), env);
  assert.equal(ok.ok, true); assert.match(ok.via, /api\.seller\.ru.*openai/);
  const miss = await G.check(async u => /\/models$/.test(u) ? { ok: true, json: async () => ({ data: [{ id: 'gpt-4o' }, { id: 'gemini-2.5-flash' }, { id: 'gemini-3-pro' }] }) } : { ok: false, status: 404 }, env);
  assert.match(miss.error, /GEMINI_CHAT_MODEL/); assert.match(miss.error, /gemini-2\.5-flash, gemini-3-pro/); assert.doesNotMatch(miss.error, /gpt-4o/);
  assert.match((await G.check(async () => ({ ok: false, status: 402 }), env)).error, /закончились/);
  assert.match((await G.check(async () => ({ ok: false, status: 401 }), env)).error, /продавца/);
  assert.match((await G.check(async () => ({ ok: true }), { GEMINI_API_KEY: 'k', GEMINI_BASE_URL: 'api.seller.ru' })).error, /https:\/\//);
});

test('the Telegram/site consultant answers through an OpenAI-format reseller', async () => {
  const keep = { ...process.env };
  Object.assign(process.env, { GEMINI_API_KEY: 'sk-test', GEMINI_BASE_URL: 'https://api.seller.ru/v1', GEMINI_CHAT_MODEL: 'gemini-2.5-flash' });
  try {
    const ai = require('../lib/ai.cjs'); let hit = '';
    const fake = async (u, o) => { hit = u; return { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '{"answer":"Подберём ковёр","handoff":false,"intent":"none"}' } }] }) }; };
    const out = await ai.callModel('gemini-2.5-flash', 'system', [{ role: 'user', parts: [{ text: 'нужен ковёр' }] }], fake);
    assert.equal(hit, 'https://api.seller.ru/v1/chat/completions'); assert.equal(out.answer, 'Подберём ковёр'); assert.equal(out.handoff, false);
  } finally { for (const k of ['GEMINI_API_KEY', 'GEMINI_BASE_URL', 'GEMINI_CHAT_MODEL']) if (k in keep) process.env[k] = keep[k]; else delete process.env[k]; }
});

test('interior photos: a text-only reseller key does not take them from the Vercel AI Gateway', async () => {
  const keep = { ...process.env }, I = require('../lib/interiors.cjs'), hits = [];
  const fake = async u => { hits.push(u); return { ok: true, json: async () => ({ choices: [{ message: { images: [{ image_url: { url: 'data:image/png;base64,QQ' } }] } }] }) }; };
  try {
    Object.assign(process.env, { GEMINI_API_KEY: 'sk-x', GEMINI_BASE_URL: 'https://api.seller.ru/v1', AI_GATEWAY_API_KEY: 'gw' }); delete process.env.GEMINI_IMAGE_MODEL;
    await I.imageModel({ mime: 'image/jpeg', data: 'AA' }, 'room', fake);
    process.env.GEMINI_IMAGE_MODEL = 'seller-image';
    await I.imageModel({ mime: 'image/jpeg', data: 'AA' }, 'room', fake);
    assert.deepEqual(hits, ['https://ai-gateway.vercel.sh/v1/chat/completions', 'https://api.seller.ru/v1/chat/completions']);
  } finally { for (const k of ['GEMINI_API_KEY', 'GEMINI_BASE_URL', 'AI_GATEWAY_API_KEY', 'GEMINI_IMAGE_MODEL']) if (k in keep) process.env[k] = keep[k]; else delete process.env[k]; }
});
