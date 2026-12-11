'use strict';
// Shared image provider and supplier photo retrieval for room try-on.
const catalog = require('../data/catalog.json');
const byId = new Map(catalog.map(p => [p.id, p]));
const SITE = (process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
const fail = (status, message) => Object.assign(new Error(message), { status });

// Two ways to reach the image model: a Gemini key, or Vercel AI Gateway (works on Vercel without any key, billed to the team's AI credits).
const gatewayToken = oidc => process.env.AI_GATEWAY_API_KEY || oidc || process.env.VERCEL_OIDC_TOKEN || '';
const imgKey = () => process.env.GEMINI_IMAGE_API_KEY || '';
const configured = oidc => !!(imgKey() || (process.env.GEMINI_API_KEY && (require('./gemini.cjs').format() !== 'openai' || process.env.GEMINI_IMAGE_MODEL)) || gatewayToken(oidc));
const model = () => /^[a-zA-Z0-9._-]+$/.test(process.env.GEMINI_IMAGE_MODEL || '') ? process.env.GEMINI_IMAGE_MODEL : 'gemini-2.5-flash-image';
// Strictly 1 photorealistic AI interior per carpet (Altyn gallery standard).
function roomsFor(p) {
  const shapes = (p.sizes || []).map(s => String(s.label).split(' · ')[1] || '');
  if (shapes.length && shapes.every(s => /дорожка/.test(s))) return ['hallway'];
  if (/kids|детск/i.test(`${p.collection || ''} ${p.name || ''}`)) return ['kids'];
  return ['living'];
}
function prompt(room, p) {
  const shape = (String(p.sizes[0].label).split(' · ')[1] || 'прямоугольный');
  const en = { 'прямоугольный': 'rectangular', 'овальный': 'oval', 'круглый': 'round', 'квадратный': 'square', 'ковровая дорожка': 'long narrow runner' }[shape] || 'rectangular';
  return `Create a photorealistic interior photograph: ${ROOMS[room].scene}. On the floor lies EXACTLY the ${en} carpet from the attached photo. ` +
    'Keep the carpet identical: the same pattern, medallions, borders, colours and proportions — do not redraw, simplify or invent any part of the design. ' +
    'Show the carpet flat on the floor, mostly visible, in natural perspective, soft daylight, eye-level camera, realistic shadows. ' +
    'Furniture and decor must match the carpet\'s colours. No people, no text, no logos, no watermark.';
}
async function sourcePhoto(p, fetchImpl) {
  const src = (p.photos || []).map(x => x && x.src).find(s => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(s || ''));
  if (!src) throw fail(409, 'У ковра нет фото поставщика — нечего ставить в интерьер');
  const r = await fetchImpl(SITE + '/api/product?img=' + encodeURIComponent(src), { signal: AbortSignal.timeout(15000) });
  const type = String(r.headers.get('content-type') || '');
  if (!r.ok || !/^image\/(jpeg|png|webp)/.test(type)) throw fail(502, 'Не удалось загрузить фото ковра');
  return { mime: type.split(';')[0], data: Buffer.from(await r.arrayBuffer()).toString('base64') };
}
// One room per call (each image takes 10–30 seconds).
// `photo` is one image or a list of images ({mime, data: base64}), sent in that order before the text.
const list = photo => Array.isArray(photo) ? photo : [photo];
async function viaImageEdits(photo, text, base, apiKey, imageModel, fetchImpl) {
  const fd = new FormData();
  fd.append('model', imageModel);
  fd.append('prompt', text);
  list(photo).forEach((x, i) => {
    const ext = x.mime === 'image/png' ? 'png' : x.mime === 'image/webp' ? 'webp' : 'jpg';
    fd.append('image[]', new Blob([Buffer.from(x.data, 'base64')], { type: x.mime }), `img${i}.${ext}`);
  });
  const r = await fetchImpl(base.replace(/\/$/, '') + '/images/edits', {
    method: 'POST',
    signal: AbortSignal.timeout(85000),
    headers: { Authorization: 'Bearer ' + apiKey },
    body: fd
  });
  if (!r.ok) throw fail(502, `Модель изображений не ответила (${r.status}).`);
  const d = await r.json();
  const item = d && d.data && d.data[0];
  if (item && item.b64_json) return { mime: 'image/png', data: item.b64_json };
  if (item && item.url) {
    const ir = await fetchImpl(item.url, { signal: AbortSignal.timeout(20000) });
    if (ir.ok) {
      const mime = String(ir.headers.get('content-type') || 'image/png').split(';')[0];
      return { mime, data: Buffer.from(await ir.arrayBuffer()).toString('base64') };
    }
  }
  return null;
}
async function viaGemini(photo, text, fetchImpl) {
  const G = require('./gemini.cjs');
  const dedicatedKey = imgKey();
  if (!dedicatedKey && G.format() === 'openai') {
    const m = model();
    if (/^(gpt-image|nano-banana|grok-imagine)/i.test(m)) {
      const base = (process.env.GEMINI_BASE_URL || 'https://api.aikeysforyou.com/v1').replace(/\/$/, '');
      return viaImageEdits(photo, text, base, process.env.GEMINI_API_KEY, m, fetchImpl);
    }
    return viaChat(photo, text, G.chatUrl(), G.openaiHeaders(), m, fetchImpl, 'Сервер продавца ключа не вернул фото');
  }
  const url = dedicatedKey
    ? `https://generativelanguage.googleapis.com/v1beta/models/${model()}:generateContent`
    : G.url(model());
  const headers = dedicatedKey
    ? { 'Content-Type': 'application/json', 'x-goog-api-key': dedicatedKey }
    : G.headers();
  const r = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(55000),
    headers,
    body: JSON.stringify({ contents: [{ role: 'user', parts: [...list(photo).map(x => ({ inline_data: { mime_type: x.mime, data: x.data } })), { text }] }], generationConfig: { responseModalities: ['IMAGE'] } }) });
  if (!r.ok) throw fail(502, 'Нейросеть не ответила (' + r.status + '). Проверьте ключ и лимиты Gemini.');
  const d = await r.json();
  const part = ((d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || []).find(x => (x.inlineData || x.inline_data));
  const img = part && (part.inlineData || part.inline_data);
  return img ? { mime: img.mimeType || img.mime_type, data: img.data } : null;
}
// OpenAI-style chat with image output: Vercel AI Gateway, or the seller's server of a bought key.
async function viaChat(photo, text, endpoint, headers, imageModel, fetchImpl, failText) {
  const r = await fetchImpl(endpoint, { method: 'POST', signal: AbortSignal.timeout(55000), headers,
    body: JSON.stringify({ model: imageModel, modalities: ['image', 'text'],
      messages: [{ role: 'user', content: [...list(photo).map(x => ({ type: 'image_url', image_url: { url: `data:${x.mime};base64,${x.data}` } })), { type: 'text', text }] }] }) });
  if (!r.ok && failText) throw fail(502, failText + ' (' + r.status + '). Проверьте, что в пакете есть генерация изображений, и название модели в GEMINI_IMAGE_MODEL.');
  if (!r.ok) throw fail(502, r.status === 402 ? 'На счёте Vercel AI Gateway закончились кредиты — пополните их в Vercel → AI Gateway.' : r.status === 403 ? 'Vercel AI Gateway не включён: добавьте банковскую карту в Vercel → AI Gateway (это открывает бесплатные кредиты) или добавьте GEMINI_API_KEY.' : 'Нейросеть не ответила (' + r.status + ').');
  const d = await r.json(), msg = d.choices && d.choices[0] && d.choices[0].message;
  const url = msg && msg.images && msg.images[0] && msg.images[0].image_url && msg.images[0].image_url.url;
  const m = String(url || '').match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
  return m ? { mime: m[1], data: m[2] } : null;
}
const viaGateway = (photo, text, token, fetchImpl) => viaChat(photo, text, 'https://ai-gateway.vercel.sh/v1/chat/completions',
  { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, process.env.AI_IMAGE_MODEL || 'google/gemini-2.5-flash-image', fetchImpl);
// Gemini key first, otherwise Vercel AI Gateway. A reseller key (OpenAI format) usually has text models only:
// photos go through it only when GEMINI_IMAGE_MODEL names its image model, otherwise through the Gateway.
const keyForImages = () => !!(imgKey() || (process.env.GEMINI_API_KEY && (require('./gemini.cjs').format() !== 'openai' || !!process.env.GEMINI_IMAGE_MODEL)));
const imageModel = (photos, text, fetchImpl = fetch, oidc = '') => keyForImages() ? viaGemini(photos, text, fetchImpl) : viaGateway(photos, text, gatewayToken(oidc), fetchImpl);
module.exports = { configured, imageModel, sourcePhoto, byId };
