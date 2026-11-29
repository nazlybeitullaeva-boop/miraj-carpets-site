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
