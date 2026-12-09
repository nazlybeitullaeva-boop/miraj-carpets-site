'use strict';
// Надёжная доставка фотографий и видео в Telegram (ТЗ §10–12).
//
// Проблема, которую решает модуль: ассистент отправляет фотографии ссылкой, Telegram сам идёт по ссылке
// (…/api/product?img=… — фото поставщика за авторизацией, медленный ответ, иногда не image/*).
// Если Telegram не смог скачать картинку, sendPhoto возвращает ok:false, а прежний код это игнорировал
// (console.warn) и всё равно отвечал покупателю «Отправил доступные фото». Теперь:
//   1) пробуем отправить по URL;
//   2) если Telegram не смог — сервер скачивает файл у СЕБЯ (только свой origin, защита от SSRF),
//      проверяет MIME/размер/сигнатуру и отправляет multipart-загрузкой (attach://);
//   3) при 429 и 5xx — повтор с учётом retry_after;
//   4) наружу возвращается честный результат: ok, сколько доставлено, message_id, причины ошибок.
//
// Секреты поставщика никогда не попадают ни в URL, ни в тексты: сервер ходит по своему публичному
// /api/product?img=…, где авторизация поставщика живёт на сервере.

const MAX_BYTES = 10 * 1024 * 1024;   // предел Telegram для фото
const MAX_VIDEO_BYTES = 45 * 1024 * 1024;
const RETRY_CODES = new Set([429, 500, 502, 503, 504]);
// Telegram не смог получить файл по ссылке: имеет смысл скачать его самим и загрузить файлом.
const URL_FETCH_FAILED = /failed to get http url content|webpage_curl_failed|wrong type of the web page content|wrong file identifier|photo_invalid_dimensions|failed to upload|too big|unsupported url protocol|timed out|timeout/i;

const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));

// Сигнатура файла: доверяем содержимому, а не заголовку ответа.
function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  return null;
}
const isPhoto = mime => mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';

// Куда серверу разрешено ходить за картинкой. По умолчанию — только собственный сайт (SSRF-защита).
function allowedHost(url, allowHosts) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  return (allowHosts || []).includes(u.hostname);
}
function absolute(url, siteUrl) {
  const raw = String(url || '');
  if (/^https:\/\//i.test(raw)) return raw;
  if (raw.startsWith('/') && siteUrl) return String(siteUrl).replace(/\/$/, '') + raw;
  return raw;
}
const hostOf = url => { try { return new URL(String(url)).hostname; } catch { return ''; } };

// Скачиваем картинку у себя. Ограничения: https, белый список хостов, таймаут, предел размера.
async function download(url, { fetchImpl = fetch, sites = [], maxBytes = MAX_BYTES, timeout = 20000 } = {}) {
  if (!allowedHost(url, sites)) return { error: 'host-not-allowed' };
  try {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeout), headers: { Accept: 'image/*,video/*' } });
    if (!r.ok) return { error: 'http-' + r.status };
    const declared = Number(r.headers?.get?.('content-length') || 0);
    if (declared && declared > maxBytes) return { error: 'too-big' };
    const buffer = Buffer.from(await r.arrayBuffer());
    if (!buffer.length) return { error: 'empty' };
    if (buffer.length > maxBytes) return { error: 'too-big' };
    const mime = sniff(buffer);
    if (!mime) return { error: 'not-an-image' };
    return { buffer, mime };
  } catch (e) {
    return { error: 'fetch-' + String((e && (e.name || e.code)) || 'error').slice(0, 24) };
  }
}

// Один вызов API с повтором на временных ошибках.
async function withRetry(send, body, { attempts = 3 } = {}) {
  let last = { ok: false };
  for (let i = 0; i < attempts; i++) {
    last = await send(body) || { ok: false };
    if (last.ok) return last;
    if (!RETRY_CODES.has(Number(last.error_code))) return last;
    const wait = Number(last.parameters && last.parameters.retry_after) * 1000 || 400 * (i + 1);
    if (i < attempts - 1) await sleep(Math.min(wait, 5000));
  }
  return last;
}

// Одна фотография: URL → multipart-загрузка → повтор URL (для случая «временная ошибка источника»).
async function deliverPhoto(api, { chatId, url, caption = '', extra = {}, siteUrl, sites = [], attempts = 3, logger } = {}) {
  const src = absolute(url, siteUrl);
  const base = { chat_id: chatId, caption: String(caption).slice(0, 1024), ...extra };
  const note = (step, r) => logger && logger({ event: 'kilim.tg.photo', step, host: hostOf(src), code: (r && r.error_code) || 'ok', id: r && r.result && r.result.message_id });

  let r = await withRetry(() => api.send('sendPhoto', { ...base, photo: src }), {}, { attempts });
  if (r.ok) { note('url', r); return { ok: true, via: 'url', messageId: r.result && r.result.message_id }; }
  const firstError = String(r.description || r.error_code || 'error').slice(0, 120);
  if (!URL_FETCH_FAILED.test(firstError) && Number(r.error_code) !== 400) { note('url-failed', r); return { ok: false, via: 'url', reason: firstError }; }

  const file = await download(src, { fetchImpl: api.fetch, sites, maxBytes: MAX_BYTES });
  if (file.error) { note('download-failed', { error_code: file.error }); return { ok: false, via: 'download', reason: file.error, firstError }; }
  if (!isPhoto(file.mime)) return { ok: false, via: 'download', reason: 'not-a-photo', firstError };

  r = await withRetry(() => api.upload('sendPhoto', base, { photo: { buffer: file.buffer, mime: file.mime, filename: 'carpet.' + (file.mime.split('/')[1] || 'jpg') } }), {}, { attempts });
  if (r.ok) { note('upload', r); return { ok: true, via: 'upload', messageId: r.result && r.result.message_id }; }
  note('upload-failed', r);
  return { ok: false, via: 'upload', reason: String(r.description || r.error_code || 'error').slice(0, 120), firstError };
}

// Альбом: сначала ссылками, при сбое — отдельными надёжными отправками (каждая проверяется).
async function deliverAlbum(api, { chatId, items, extra = {}, siteUrl, sites = [], logger }) {
  const media = items.map((it, i) => ({ type: 'photo', media: absolute(it.url, siteUrl), caption: String(it.caption || '').slice(0, 1024), ...(i === 0 ? {} : {}) }));
  const r = await withRetry(() => api.send('sendMediaGroup', { chat_id: chatId, media, ...extra }), {}, { attempts: 2 });
  if (r.ok) {
    const ids = (Array.isArray(r.result) ? r.result : r.result ? [r.result] : []).map(m => m && m.message_id).filter(Boolean);
    if (logger) logger({ event: 'kilim.tg.album', step: 'group', count: media.length, sent: ids.length });
    return { ok: ids.length > 0, via: 'group', messageIds: ids, sent: ids.length, failed: [], total: media.length };
  }
  const reason = String(r.description || r.error_code || 'error').slice(0, 120);
  if (logger) logger({ event: 'kilim.tg.album_fallback', count: media.length, code: r.error_code || 'err', reason });
  return deliverMany(api, { chatId, items, extra, siteUrl, sites, logger, fallbackReason: reason });
}

// Отправка набора вложений (фото/видео/ссылки) по одному элементу — с честным итогом по каждому.
async function deliverMany(api, { chatId, items, extra = {}, siteUrl, sites = [], logger, fallbackReason }) {
  const photos = items.filter(m => m.type === 'photo');
  const videos = items.filter(m => m.type === 'video');
  const links = items.filter(m => m.type !== 'photo' && m.type !== 'video');
  const result = { ok: false, sent: 0, total: items.length, failed: [], messageIds: [], via: 'single', fallbackReason: fallbackReason || null };
  for (const it of photos) {
    const one = await deliverPhoto(api, { chatId, url: it.url, caption: it.caption, extra, siteUrl, sites, logger });
    if (one.ok) { result.sent++; if (one.messageId) result.messageIds.push(one.messageId); }
    else result.failed.push({ url: it.url, reason: one.reason, firstError: one.firstError });
  }
  for (const v of videos) {
    const src = absolute(v.url, siteUrl);
    let r = await withRetry(() => api.send('sendVideo', { chat_id: chatId, video: src, caption: String(v.caption || '').slice(0, 1024), ...extra }), {}, { attempts: 2 });
    if (!r.ok) {
      const file = await download(src, { fetchImpl: api.fetch, sites, maxBytes: MAX_VIDEO_BYTES });
      if (!file.error) r = await withRetry(() => api.upload('sendVideo', { chat_id: chatId, caption: String(v.caption || '').slice(0, 1024), ...extra }, { video: { buffer: file.buffer, mime: file.mime, filename: 'carpet.mp4' } }), {}, { attempts: 2 });
    }
    if (r.ok) { result.sent++; if (r.result && r.result.message_id) result.messageIds.push(r.result.message_id); }
    else result.failed.push({ url: v.url, reason: String(r.description || r.error_code || 'video-failed').slice(0, 120) });
  }
  for (const l of links) {
    const r = await api.send('sendMessage', { chat_id: chatId, text: `${l.caption}: ${l.url}`.slice(0, 4000), disable_web_page_preview: true, ...extra });
    if (r.ok) result.sent++; else result.failed.push({ url: l.url, reason: String(r.description || 'link-failed').slice(0, 120) });
  }
  result.ok = result.sent === result.total && result.total > 0;
  if (logger) logger({ event: 'kilim.tg.delivery', total: result.total, sent: result.sent, failed: result.failed.length, ids: result.messageIds.length });
  return result;
}

// Точка входа: один альбом → альбом с откатом, иначе — по одному.
async function deliver(api, { chatId, items = [], extra = {}, siteUrl, sites = [], logger } = {}) {
  if (!items.length) return { ok: true, sent: 0, total: 0, failed: [], messageIds: [], via: 'none' };
  const photos = items.filter(m => m.type === 'photo');
  if (photos.length === items.length && photos.length > 1) {
    const r = await deliverAlbum(api, { chatId, items, extra, siteUrl, sites, logger });
    return r;
  }
  return deliverMany(api, { chatId, items, extra, siteUrl, sites, logger });
}

const PROMISE = /(отправил[а-я]*|отправляю|высылаю|пришлю|показываю|держите)\s[^\n.!?]{0,80}?(фото|фотографи|снимк|изображени)[^\n.!?]*[.!?]?/gi;

// Честный текст покупателю: если часть вложений не дошла — убираем обещание «отправил»
// и даём прямую ссылку на карточку (а не на общий каталог).
function truthfulReply(reply, result, { siteUrl = '', products = [] } = {}) {
  let text = String(reply == null ? '' : reply);
  if (!result || result.total === 0) return text;
  if (result.ok) return text;
  const cleaned = text.replace(PROMISE, '').replace(/\n{3,}/g, '\n\n').trim();
  const id = (products[0] && (products[0].id || products[0])) || '';
  const link = id && siteUrl ? `${String(siteUrl).replace(/\/$/, '')}/?product=${encodeURIComponent(id)}` : '';
  const note = result.sent > 0
    ? 'Часть фотографий не удалось передать — они открыты в карточке' + (link ? ': ' + link : '.')
    : 'Фотографии передать не удалось' + (link ? '. Открыть карточку с фото: ' + link : ' — пришлю их в следующем сообщении.');
  return [cleaned, note].filter(Boolean).join('\n\n');
}

module.exports = { deliver, deliverPhoto, deliverMany, download, truthfulReply, sniff, allowedHost, MAX_BYTES, MAX_VIDEO_BYTES };
