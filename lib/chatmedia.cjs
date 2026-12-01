'use strict';
// Photos and voice messages in the site chat (Telegram-style). Nothing is stored on the server:
// a voice message is transcribed by Gemini and answered as text; photos go to the model with the
// question and, when TELEGRAM_CHAT_ID is set, to the manager's Telegram so a person sees them too.
const G = require('./gemini.cjs');
const room = require('./room-preview.cjs');

const MAX_PHOTOS = 4;
const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024; // the browser shrinks photos to 1600 px JPEG first (~300 KB)
const MAX_AUDIO_BYTES = 2.5 * 1024 * 1024; // ~2 minutes of Safari AAC, much longer in Opus
const MAX_AUDIO_SECONDS = 180;
const fail = (status, message) => Object.assign(new Error(message), { status });

function parsePhotos(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw fail(400, 'Не удалось прочитать фото');
  if (list.length > MAX_PHOTOS) throw fail(400, `Можно отправить до ${MAX_PHOTOS} фото за раз`);
  return list.map(x => {
    const ph = room.parseRoomImage(x);
    if (ph.data.length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4) throw fail(413, 'Фото слишком большое. Выберите снимок поменьше.');
    return ph;
  });
}

// Audio containers the browsers record: WebM/Opus (Chrome, Firefox), MP4/AAC (Safari), Ogg, WAV, MP3.
function sniffAudio(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
  if (b.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg';
  if (b.toString('ascii', 4, 8) === 'ftyp') return 'audio/mp4';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
  if (b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'audio/mp3';
  return null;
}
function parseVoice(v) {
  if (v == null) return null;
  const m = /^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9=._+-]+)*;base64,([A-Za-z0-9+/=]+)$/i.exec(String(v.data || ''));
  if (!m) throw fail(400, 'Не удалось прочитать голосовое сообщение');
  if (m[1].length > Math.ceil(MAX_AUDIO_BYTES / 3) * 4) throw fail(413, 'Голосовое слишком длинное — запишите покороче (до 2 минут).');
  const buf = Buffer.from(m[1], 'base64'), mime = sniffAudio(buf);
  if (!mime) throw fail(400, 'Формат записи не поддерживается. Попробуйте ещё раз или напишите текстом.');
  const duration = Math.max(0, Math.min(MAX_AUDIO_SECONDS, Math.round(Number(v.duration) || 0)));
  // What the browser itself recognised while recording (Safari / Chrome speech recognition), if anything.
  const heard = String(v.text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  return { mime, data: m[1], buffer: buf, duration, heard };
}

// Speech → text: the browser's own recognition first, then the model where it really hears audio (lib/vision.cjs).
// '' = nothing recognised; the caller hands the voice message to the manager.
async function transcribe(voice, fetchImpl = fetch) {
  if (voice.heard && voice.heard.length >= 2) return voice.heard;
  if (!G.chatModel()) return '';
  return (await require('./vision.cjs').transcribe(voice.buffer, voice.mime, fetchImpl)) || '';
}

// Best effort: the manager sees the buyer's photos / voice in Telegram (multipart upload, no storage).
async function forwardToOwner({ photos = [], voice = null, caption = '' }, fetchImpl = fetch) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || (!photos.length && !voice)) return false;
  const send = async (method, field, buf, mime, name, extra = {}) => {
    const f = new FormData(); f.append('chat_id', String(chat));
    for (const [k, v] of Object.entries(extra)) f.append(k, String(v));
    f.append(field, new Blob([buf], { type: mime }), name);
    try { const r = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', body: f, signal: AbortSignal.timeout(12000) }); return r.ok; } catch { return false; }
  };
  const cap = String(caption).slice(0, 1000);
  let ok = true;
  if (photos.length === 1) ok = await send('sendPhoto', 'photo', Buffer.from(photos[0].data, 'base64'), photos[0].mime, 'photo.jpg', { caption: cap });
  else if (photos.length > 1) {
    const f = new FormData(); f.append('chat_id', String(chat));
    f.append('media', JSON.stringify(photos.map((p, i) => ({ type: 'photo', media: 'attach://p' + i, ...(i === 0 ? { caption: cap } : {}) }))));
    photos.forEach((p, i) => f.append('p' + i, new Blob([Buffer.from(p.data, 'base64')], { type: p.mime }), `p${i}.jpg`));
    try { ok = (await fetchImpl(`https://api.telegram.org/bot${token}/sendMediaGroup`, { method: 'POST', body: f, signal: AbortSignal.timeout(15000) })).ok; } catch { ok = false; }
  }
  if (voice) ok = (await send('sendAudio', 'audio', voice.buffer, voice.mime, 'voice.' + (voice.mime.split('/')[1] || 'webm'), { caption: photos.length ? '' : cap, ...(voice.duration ? { duration: voice.duration } : {}) })) && ok;
  return ok;
}

module.exports = { parsePhotos, parseVoice, sniffAudio, transcribe, forwardToOwner, MAX_PHOTOS, MAX_AUDIO_BYTES };
