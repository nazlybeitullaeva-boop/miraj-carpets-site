'use strict';
// One place for Gemini settings. Only GEMINI_API_KEY is required: the models have defaults
// (Google's "latest" aliases follow new releases, so the site does not break when a model is retired).
// GEMINI_CHAT_MODEL / GEMINI_MODEL still override the defaults.
const DEFAULT_CHAT_MODEL = 'gemini-flash-latest';
const DEFAULT_TEXT_MODEL = 'gemini-flash-latest';
const valid = m => /^[a-zA-Z0-9._-]+$/.test(m || '');
const key = (env = process.env) => String(env.GEMINI_API_KEY || '').trim();

// Consultant, receipts: fast model. Product texts, finance summary: GEMINI_MODEL or the same default.
function chatModel(env = process.env) {
  const m = env.GEMINI_CHAT_MODEL || env.GEMINI_MODEL || DEFAULT_CHAT_MODEL;
  return key(env) && valid(m) ? m : '';
}
function textModel(env = process.env) {
  const m = env.GEMINI_MODEL || env.GEMINI_CHAT_MODEL || DEFAULT_TEXT_MODEL;
  return key(env) && valid(m) ? m : '';
}
// Gemini 2.x: thinkingBudget (0 = off on flash). Gemini 3+ and the "latest" aliases: thinkingLevel
// ("low" is accepted by every current flash model; sending both fields is a 400 error).
function thinking(model) {
  if (/^gemini-(1|2)\./.test(model)) return /flash/i.test(model) && !/lite/i.test(model) ? { thinkingBudget: 0 } : null;
  if (/flash|latest/i.test(model)) return { thinkingLevel: 'low' };
  return null;
}
// Thinking tokens count toward maxOutputTokens: reserve room so answers are not cut off.
function config(model, base) {
  const t = thinking(model), out = { ...base };
  if (t) out.thinkingConfig = t;
  if (t && t.thinkingLevel && out.maxOutputTokens) out.maxOutputTokens += 1024;
  return out;
}
const url = model => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const headers = (env = process.env) => ({ 'Content-Type': 'application/json', 'x-goog-api-key': key(env) });

// Owner cabinet → «Проверить ИИ»: one tiny request that tells whether the key and model work.
async function check(fetchImpl = fetch, env = process.env) {
  const model = chatModel(env);
  if (!model) return { ok: false, error: 'Ключ не добавлен: Vercel → Settings → Environment Variables → GEMINI_API_KEY, затем Redeploy.' };
  try {
    const r = await fetchImpl(url(model), { method: 'POST', signal: AbortSignal.timeout(20000), headers: headers(env),
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Ответь одним словом: работает' }] }], generationConfig: config(model, { maxOutputTokens: 20 }) }) });
    if (r.ok) return { ok: true, model };
    const why = r.status === 400 || r.status === 401 || r.status === 403 ? 'ключ Gemini неверный или отключён — выпустите новый в aistudio.google.com'
      : r.status === 404 ? `модель «${model}» не найдена — уберите GEMINI_CHAT_MODEL/GEMINI_MODEL из Vercel, будет модель по умолчанию`
      : r.status === 429 ? 'исчерпан лимит Gemini — подождите или включите оплату в Google AI Studio'
      : 'Gemini временно недоступен (' + r.status + ')';
    return { ok: false, model, status: r.status, error: 'Не работает: ' + why + '.' };
  } catch { return { ok: false, model, error: 'Gemini не ответил вовремя. Повторите проверку через минуту.' }; }
}
module.exports = { DEFAULT_CHAT_MODEL, DEFAULT_TEXT_MODEL, chatModel, textModel, thinking, config, url, headers, check, valid };
