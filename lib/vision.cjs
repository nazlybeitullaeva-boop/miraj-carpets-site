'use strict';
// Voice and photos from buyers (Telegram): speech → text, interior or carpet photo → what to look for in the catalogue.
// The model only describes what it sees; carpets, prices and stock still come from the catalogue (lib/ai.cjs).
const G = require('./gemini.cjs');

async function ask(model, parts, maxOutputTokens, json, fetchImpl) {
  const r = await G.post(model, { contents: [{ role: 'user', parts }], generationConfig: G.config(model, { temperature: 0, maxOutputTokens, ...(json ? { responseMimeType: 'application/json' } : {}) }) }, fetchImpl, 30000);
  if (!r.ok) return null;
  const d = await r.json(), c = d.candidates && d.candidates[0];
  return c ? (c.content.parts || []).map(x => x.text || '').join('').trim() : null;
}
// Voice message → the buyer's words (Russian or any other language), or null.
// OpenAI-format resellers (GEMINI_BASE_URL …/v1) do not pass audio to the model: it then answers «аудио не прикреплено»
// or, worse, invents what the buyer «said». So audio goes only to Google's own format, unless GEMINI_AUDIO=1 says the
// reseller really supports it; refusals and invented notes are thrown away either way.
const NOT_HEARD = /не (прикреплен|приложен|вижу|могу прослуш|слышу)|нет (доступа к )?(аудио|голосов|файл)|аудио ?файл|пустая строка|текстов(ый|ая) (ассистент|модель)|не удалось (прослушать|распознать)|отправьте голосовое|прикрепите/i;
function audioSupported(env = process.env) { return G.format(env) !== 'openai' || /^(1|true|yes)$/i.test(String(env.GEMINI_AUDIO || '')); }
function cleanHeard(t) {
  const clean = String(t || '').replace(/\*\*|__|`/g, '').replace(/^["«]|["»]$/g, '').replace(/\s+/g, ' ').trim();
  return clean.length >= 2 && !NOT_HEARD.test(clean) ? clean.slice(0, 600) : null;
}
async function transcribe(buffer, mime, fetchImpl = fetch) {
  const model = G.chatModel();
  if (!model || !buffer || buffer.length > 4 * 1024 * 1024 || !audioSupported()) return null;
  try {
    const t = await ask(model, [{ inline_data: { mime_type: mime, data: buffer.toString('base64') } },
      { text: 'Это голосовое сообщение покупателя магазина ковров. Запиши дословно, что он говорит, на языке оригинала, без пояснений. Если речи нет — ответь пустой строкой.' }], 600, false, fetchImpl);
    return cleanHeard(t);
  } catch { return null; }
}
const KINDS = ['interior', 'carpet', 'receipt', 'other'];
// Photo → { kind, room, style, colors[], note } — note is one sentence for the buyer about what the model saw.
async function lookAt(buffer, mime, caption = '', fetchImpl = fetch) {
  const model = G.chatModel();
  if (!model || !buffer || buffer.length > 4 * 1024 * 1024) return null;
  try {
    const t = await ask(model, [{ inline_data: { mime_type: mime, data: buffer.toString('base64') } },
      { text: 'Покупатель магазина ковров прислал фото' + (caption ? ` с подписью «${String(caption).slice(0, 200)}»` : '') + '. Ответь JSON: ' +
        '{"kind":"interior|carpet|receipt|other","room":"гостиная|спальня|детская|прихожая|кухня|столовая|","style":"классика|современный|минимализм|восточный|скандинавский|лофт|","colors":["до 3 основных цветов по-русски: бежевый, серый, синий, красный, зелёный, золотой, чёрный, белый, коричневый, розовый, терракотовый"],"text":"название и артикул ковра, если они НАПИСАНЫ на фото или скриншоте (например Paris 4140 PIGEON), иначе пусто","size":"размер, если он выделен или написан на скриншоте (например 0,8x1,5), иначе пусто","note":"одно короткое дружелюбное предложение покупателю о том, что видно на фото и какой ковёр подойдёт по цвету и стилю","screenshot":true|false — это скриншот сайта или мессенджера (есть интерфейс, текст, цена), а не фотография комнаты или ковра}. ' +
        'interior — фото комнаты; carpet — фото ковра или скриншот карточки ковра с сайта или Авито (опиши его цвета и стиль, не называй происхождение, материал и цену); receipt — чек или перевод. Не выдумывай то, чего не видно.' }], 300, true, fetchImpl);
    const o = JSON.parse(String(t || '').replace(/^```(?:json)?\s*|\s*```$/g, ''));
    const seen = { kind: KINDS.includes(o.kind) ? o.kind : 'other', room: String(o.room || '').slice(0, 30), style: String(o.style || '').slice(0, 30),
      colors: (Array.isArray(o.colors) ? o.colors : []).map(c => String(c).toLowerCase().slice(0, 20)).slice(0, 3), text: String(o.text || '').replace(/[^\p{L}\p{N}\s._-]/gu, ' ').trim().slice(0, 80), size: String(o.size || '').slice(0, 20), note: String(o.note || '').slice(0, 300),
      screenshot: o.screenshot === true };
    // Скриншот с артикулом/размером почти всегда означает «вот этот ковёр»: даже если модель ошиблась типом,
    // считаем его карточкой товара — тогда ассистент ищет по SKU, а не советует «похожий по цвету».
    if (seen.screenshot && (seen.text || seen.size) && seen.kind === 'interior') seen.kind = 'carpet';
    seen.type = typeOf(seen);
    return seen;
  } catch { return null; }
}
// Тип вложения для CRM и для выбора сценария: скриншот карточки, фото ковра, интерьер, чек.
function typeOf(seen = {}) {
  if (seen.kind === 'receipt') return 'receipt';
  if (seen.screenshot || (seen.kind === 'carpet' && (seen.text || seen.size))) return 'screenshot';
  if (seen.kind === 'interior') return 'interior';
  if (seen.kind === 'carpet') return 'carpet';
  return 'other';
}
// What the catalogue search should look for, written the way buyers write.
function query(seen, caption = '') {
  // A screenshot of a card: the buyer means exactly this carpet.
  if (seen.text) return `Ковёр ${seen.text}${seen.size ? ' ' + seen.size : ''} — что скажете про него, цена и наличие?` + (caption ? ' ' + String(caption).slice(0, 300) : '');
  // Скриншот без читаемого артикула: ищем по размеру и цвету, а не «угадываем» модель.
  if (seen.screenshot && seen.size) return `Ковёр ${seen.size}${seen.colors.length ? ', цвета: ' + seen.colors.join(', ') : ''} — что есть похожего, цена и наличие?` + (caption ? ' ' + String(caption).slice(0, 300) : '');
  const room = seen.room ? ' в ' + ({ гостиная: 'гостиную', спальня: 'спальню', детская: 'детскую', прихожая: 'прихожую', кухня: 'кухню', столовая: 'столовую' }[seen.room] || seen.room) : '';
  return `Подберите ковёр${room}${seen.style ? ', стиль ' + seen.style : ''}${seen.colors.length ? ', цвета: ' + seen.colors.join(', ') : ''}` +
    (seen.kind === 'carpet' ? ' — похожий на ковёр с моего фото' : ' — под интерьер на моём фото') + (caption ? '. ' + String(caption).slice(0, 300) : '');
}
module.exports = { transcribe, lookAt, query, typeOf, KINDS, audioSupported, cleanHeard };
