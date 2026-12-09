'use strict';
// One place for Gemini settings. Only GEMINI_API_KEY is required: the models have defaults
// (Google's "latest" aliases follow new releases, so the site does not break when a model is retired).
// GEMINI_CHAT_MODEL / GEMINI_MODEL still override the defaults.
// A key bought from a reseller ("без VPN") usually comes with the seller's server address:
// GEMINI_BASE_URL = that address. The format is detected (sk-… keys and …/v1 addresses speak the
// OpenAI chat format) and can be forced with GEMINI_API_FORMAT = openai | gemini.
const DEFAULT_CHAT_MODEL = 'gemini-flash-latest';
const DEFAULT_TEXT_MODEL = 'gemini-flash-latest';
// Имя модели уходит в путь URL: запрещаем «..» и прочие выходы из каталога моделей.
const valid = m => /^[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:\/[a-zA-Z0-9._:-]+)*$/.test(m || '') && !/\.\./.test(m);
const isPlaceholder = v => !v || /ВСТАВИТЬ|PLACEHOLDER|YOUR_API_KEY/i.test(v);
const hasTextProvider = (env = process.env) => !isPlaceholder(String(env.TEXT_API_KEY || '').trim());
const key = (env = process.env) => {
  const tk = String(env.TEXT_API_KEY || '').trim();
  if (!isPlaceholder(tk)) return tk;
  return String(env.GEMINI_API_KEY || '').trim();
};

// Consultant, receipts: fast model. Product texts, finance summary: TEXT_API_MODEL / GEMINI_MODEL or default.
function chatModel(env = process.env) {
  const m = (hasTextProvider(env) && env.TEXT_API_MODEL) || env.GEMINI_CHAT_MODEL || env.GEMINI_MODEL || DEFAULT_CHAT_MODEL;
  return key(env) && valid(m) ? m : '';
}
function textModel(env = process.env) {
  const m = (hasTextProvider(env) && env.TEXT_API_MODEL) || env.GEMINI_MODEL || env.GEMINI_CHAT_MODEL || DEFAULT_TEXT_MODEL;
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
const GOOGLE = 'https://generativelanguage.googleapis.com';
// Seller's server: https only, no spaces; prefers TEXT_API_BASE_URL when TEXT_API_KEY is configured.
function base(env = process.env) {
  const raw = (hasTextProvider(env) && env.TEXT_API_BASE_URL) ? env.TEXT_API_BASE_URL : env.GEMINI_BASE_URL;
  const b = String(raw || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(b) ? b : '';
}
function provider(env = process.env) {
  const b = base(env);
  if (!b) return 'google';
  try { return new URL(b).hostname.replace(/^www\./, ''); } catch { return 'custom'; }
}
function format(env = process.env) {
  if (hasTextProvider(env) && base(env)) return 'openai';
  const f = String(env.GEMINI_API_FORMAT || '').trim().toLowerCase();
  if (f === 'openai' || f === 'gemini') return base(env) || f === 'gemini' ? f : 'gemini';
  const b = base(env);
  if (!b) return 'gemini';
  return /^sk-/.test(key(env)) || /\/v1$|openai/i.test(b) ? 'openai' : 'gemini';
}
// Gemini format (Google or a Gemini-compatible proxy).
const url = (model, env = process.env) => `${(base(env) || GOOGLE).replace(/\/v1beta$/, '')}/v1beta/models/${model}:generateContent`;
const headers = (env = process.env) => {
  const h = { 'Content-Type': 'application/json', 'x-goog-api-key': key(env) };
  if (base(env) && key(env)) h.Authorization = 'Bearer ' + key(env); // proxies read one or the other
  return h;
};
// OpenAI chat format (most resellers).
const chatUrl = (env = process.env) => base(env) + '/chat/completions';
const openaiHeaders = (env = process.env) => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + key(env) });
const partsText = parts => (parts || []).map(x => x.text || '').filter(Boolean).join('\n');
const partsContent = parts => {
  const out = [];
  for (const x of parts || []) {
    const img = x.inline_data || x.inlineData, mime = img && (img.mime_type || img.mimeType) || '';
    if (img && /^audio\//.test(mime)) out.push({ type: 'input_audio', input_audio: { data: img.data, format: ({ 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wav': 'wav' })[mime] || 'ogg' } });
    else if (img) out.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${img.data}` } });
    else if (x.text) out.push({ type: 'text', text: x.text });
  }
  return out.length === 1 && out[0].type === 'text' ? out[0].text : out;
};
function toOpenai(model, body, withFormat = true) {
  const g = body.generationConfig || {}, json = g.responseMimeType === 'application/json', messages = [];
  let system = partsText(body.systemInstruction && body.systemInstruction.parts);
  if (json) system = (system ? system + '\n' : '') + 'Ответь только JSON-объектом, без пояснений и без ```.' + (g.responseSchema ? ' Схема: ' + JSON.stringify(g.responseSchema) : '');
  if (system) messages.push({ role: 'system', content: system });
  for (const c of body.contents || []) messages.push({ role: c.role === 'model' ? 'assistant' : 'user', content: partsContent(c.parts) });
  const out = { model, messages };
  if (g.maxOutputTokens) out.max_tokens = g.maxOutputTokens;
  if (typeof g.temperature === 'number') out.temperature = g.temperature;
  if (json && withFormat) out.response_format = { type: 'json_object' };
  return out;
}
const unfence = t => String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
function fromOpenai(d, json) {
  const ch = d && d.choices && d.choices[0], msg = ch && ch.message;
  let text = msg && (typeof msg.content === 'string' ? msg.content : partsText(msg.content));
  if (!text) return { candidates: [], usage: d && d.usage };
  text = text.replace(/\[cite[^\]]*\]/g, ''); // the reseller's model sometimes leaves «[cite: 1]» marks
  if (json) text = unfence(text);
  const reason = { length: 'MAX_TOKENS', content_filter: 'SAFETY' }[ch.finish_reason] || 'STOP';
  return { usage: d.usage, candidates: [{ finishReason: reason, content: { role: 'model', parts: [{ text }] } }] };
}
function fallbackModel(primary, env = process.env) {
  const fb = String((hasTextProvider(env) && env.TEXT_API_FALLBACK_MODEL) || env.GEMINI_FALLBACK_MODEL || '').trim();
  if (fb && valid(fb) && fb !== primary) return fb;
  if (primary === 'gemini-3.8-flash') return 'gemini-3.1-pro';
  if (primary === 'gemini-3.1-pro') return 'gemini-3.8-flash';
  return '';
}
// One call for every text feature. `body` is a Gemini request; the answer is always in Gemini shape:
// { ok, status, json() → { candidates: [{ finishReason, content: { parts: [{ text }] } }] } }.
// Includes bounded retry on 429/503 and automatic fallback model switching in production.
async function post(model, body, fetchImpl = fetch, timeoutMs = 20000, env = process.env) {
  if (format(env) !== 'openai') return fetchImpl(url(model, env), { method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: headers(env), body: JSON.stringify(body) });
  const json = (body.generationConfig || {}).responseMimeType === 'application/json';
  const attempt = async (m, withFormat) => {
    try { return await fetchImpl(chatUrl(env), { method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: openaiHeaders(env), body: JSON.stringify(toOpenai(m, body, withFormat)) }); }
    catch (e) { return { ok: false, status: e.name === 'TimeoutError' ? 'timeout' : 'network' }; }
  };
  const callModel = async m => {
    let r = await attempt(m, true);
    if (!r.ok && r.status === 400 && json) r = await attempt(m, false);
    if (!r.ok && (r.status === 503 || r.status === 429) && fetchImpl === fetch && env.NODE_ENV !== 'test') {
      await new Promise(res => setTimeout(res, 450));
      r = await attempt(m, true);
    }
    return r;
  };
  let used = model;
  let r = await callModel(model);
  if (!r.ok && (r.status === 503 || r.status === 429 || r.status === 404 || r.status === 'timeout') && fetchImpl === fetch && env.NODE_ENV !== 'test') {
    const fb = fallbackModel(model, env);
    if (fb) {
      used = fb;
      r = await callModel(fb);
    }
  }
  if (!r.ok) return { ok: false, status: r.status, model: used, json: async () => ({}) };
  const d = await r.json();
  return { ok: true, status: r.status, model: used, json: async () => fromOpenai(d, json) };
}
// OpenAI-compatible chat completions with Function Calling (`tools` + `tool_calls`), bounded retry & timeout/503 fallback.
async function postTools(model, payload, fetchImpl = fetch, timeoutMs = 24000, env = process.env) {
  const send = async (m, withFormat) => {
    const body = { ...payload, model: m };
    if (!withFormat) delete body.response_format;
    try {
      return await fetchImpl(chatUrl(env), { method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: openaiHeaders(env), body: JSON.stringify(body) });
    } catch (e) {
      return { ok: false, status: e.name === 'TimeoutError' ? 'timeout' : 'network' };
    }
  };
  const callModel = async m => {
    let r = await send(m, true);
    if (!r.ok && r.status === 400 && payload.response_format) r = await send(m, false);
    if (!r.ok && (r.status === 503 || r.status === 429) && fetchImpl === fetch && env.NODE_ENV !== 'test') {
      await new Promise(res => setTimeout(res, 450));
      r = await send(m, true);
    }
    return r;
  };
  let used = model;
  let r = await callModel(model);
  if (!r.ok && (r.status === 503 || r.status === 429 || r.status === 404 || r.status === 'timeout') && fetchImpl === fetch && env.NODE_ENV !== 'test') {
    const fb = fallbackModel(model, env);
    if (fb) { used = fb; r = await callModel(fb); }
  }
  if (!r.ok) return { ok: false, status: r.status, model: used, data: null };
  const data = await r.json();
  return { ok: true, status: r.status, model: used, data };
}
// Model names the seller's server offers (shown when the chosen model is not there).
async function models(fetchImpl = fetch, env = process.env) {
  if (format(env) !== 'openai') return [];
  try {
    const r = await fetchImpl(base(env) + '/models', { signal: AbortSignal.timeout(10000), headers: openaiHeaders(env) });
    if (!r.ok) return [];
    const d = await r.json();
    return (d.data || []).map(m => m && m.id).filter(id => typeof id === 'string' && valid(id)).slice(0, 30);
  } catch { return []; }
}

// Owner cabinet → «Проверить ИИ»: one tiny request that tells whether the key and model work.
async function check(fetchImpl = fetch, env = process.env) {
  const model = chatModel(env);
  if (!model) return { ok: false, error: 'Ключ не добавлен: Vercel → Settings → Environment Variables → GEMINI_API_KEY, затем Redeploy.' };
  if (String(env.GEMINI_BASE_URL || '').trim() && !base(env)) return { ok: false, model, error: 'Не работает: GEMINI_BASE_URL должен быть полным адресом, который начинается с https://' };
  const via = base(env) ? ' (через ' + base(env).replace(/^https:\/\//, '').split('/')[0] + ', формат ' + format(env) + ')' : '';
  try {
    const r = await post(model, { contents: [{ role: 'user', parts: [{ text: 'Ответь одним словом: работает' }] }], generationConfig: config(model, { maxOutputTokens: 20 }) }, fetchImpl, 20000, env);
    if (r.ok) return { ok: true, model, via: via.trim() || undefined };
    let why = r.status === 400 || r.status === 401 || r.status === 403 ? (base(env) ? 'ключ не принят сервером продавца — проверьте ключ и адрес GEMINI_BASE_URL' : 'ключ Gemini неверный или отключён — выпустите новый в aistudio.google.com')
      : r.status === 402 ? 'у продавца закончились оплаченные токены'
      : r.status === 404 ? `модель «${model}» не найдена — ${base(env) ? 'впишите в GEMINI_CHAT_MODEL название модели из инструкции продавца' : 'уберите GEMINI_CHAT_MODEL/GEMINI_MODEL из Vercel, будет модель по умолчанию'}`
      : r.status === 429 ? (base(env) ? 'исчерпан лимит у продавца ключа' : 'исчерпан лимит Gemini — подождите или включите оплату в Google AI Studio')
      : 'Gemini временно недоступен (' + r.status + ')';
    if (base(env) && (r.status === 400 || r.status === 404)) {
      const all = await models(fetchImpl, env);
      // Показываем владельцу только те модели, что подходят нашему формату запросов: совет «впишите gpt-4o»
      // приводит к неработающей конфигурации.
      const fits = all.filter(m => /gemini|gemma/i.test(m));
      const list = fits.length ? fits : all;
      if (list.length) why += '. Доступные модели: ' + list.join(', ') + ' — впишите одну из них в GEMINI_CHAT_MODEL';
    }
    return { ok: false, model, status: r.status, error: 'Не работает' + via + ': ' + why + '.' };
  } catch { return { ok: false, model, error: 'Gemini не ответил вовремя' + via + '. Повторите проверку через минуту.' }; }
}
module.exports = { DEFAULT_CHAT_MODEL, DEFAULT_TEXT_MODEL, chatModel, textModel, thinking, config, url, headers, check, valid, base, provider, hasTextProvider, format, post, postTools, models, chatUrl, openaiHeaders, toOpenai, fromOpenai };
