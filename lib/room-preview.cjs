// AI "carpet in your room" preview: validation, carpet photo loading and provider adapters.
// Keys live only in server environment variables; nothing is stored on the site.
const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_ROOM_BYTES = 3 * 1024 * 1024;     // after client-side compression the photo is usually < 1 MB
const MAX_CARPET_BYTES = 8 * 1024 * 1024;
const CARPET_HOSTS = new Set(['carpet.msk.ru', 'kovry-opt.ru']);
const PROVIDERS = {
  gemini: { key: 'GEMINI_API_KEY', defaultModel: 'gemini-2.5-flash-image' },
  openai: { key: 'OPENAI_API_KEY', defaultModel: 'gpt-image-1' }
};

const fail = (status, message) => Object.assign(new Error(message), { status });

function settings(env = process.env) {
  const provider = (env.ROOM_PREVIEW_PROVIDER || '').trim().toLowerCase();
  const spec = PROVIDERS[provider];
  if (!spec) return { enabled: false, reason: 'ROOM_PREVIEW_PROVIDER не задан (gemini или openai)' };
  const apiKey = env[spec.key];
  if (!apiKey) return { enabled: false, provider, reason: `Не задан ${spec.key}` };
  const model = (env.ROOM_PREVIEW_MODEL || spec.defaultModel).trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) return { enabled: false, provider, reason: 'Некорректный ROOM_PREVIEW_MODEL' };
  const int = (v, d) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; };
  return {
    enabled: true, provider, model, apiKey,
    perIp: int(env.ROOM_PREVIEW_LIMIT_PER_IP, 3),      // generations per visitor per 15 minutes
    total: int(env.ROOM_PREVIEW_LIMIT_TOTAL, 60)        // generations for the whole site per 15 minutes
  };
}

function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function parseRoomImage(dataUrl) {
  if (typeof dataUrl !== 'string') throw fail(400, 'Загрузите фото комнаты');
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw fail(400, 'Поддерживаются фото JPEG, PNG или WebP');
  if (m[2].length > Math.ceil(MAX_ROOM_BYTES / 3) * 4) throw fail(413, 'Фото слишком большое. Выберите снимок поменьше.');
  const buf = Buffer.from(m[2], 'base64');
  const mime = sniff(buf);
  if (!mime || buf.length > MAX_ROOM_BYTES) throw fail(400, 'Файл не похож на фотографию. Выберите другое фото.');
  return { mime, data: buf };
}

async function loadCarpetPhoto(product, fetchImpl = fetch) {
  const src = product.photos?.find(p => p.src && !/photo-unavailable/.test(p.src))?.src;
  if (!src) throw fail(422, 'У этого ковра нет фотографии для примерки');
  let buf;
  if (src.startsWith('/assets/') || src.startsWith('assets/')) {
    const root = path.join(__dirname, '..');
    const file = path.normalize(path.join(root, src));
    if (!file.startsWith(path.join(root, 'assets') + path.sep)) throw fail(422, 'Фото ковра недоступно');
    buf = await fs.readFile(file);
  } else {
    const url = new URL(src);
    if (url.protocol !== 'https:' || !CARPET_HOSTS.has(url.hostname.replace(/^www\./, ''))) throw fail(422, 'Фото ковра недоступно');
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(10000), redirect: 'error' });
    if (!r.ok) throw fail(502, 'Не удалось загрузить фото ковра у поставщика. Повторите позже.');
    buf = Buffer.from(await r.arrayBuffer());
  }
  const mime = sniff(buf);
  if (!mime || buf.length > MAX_CARPET_BYTES) throw fail(502, 'Фото ковра в неподдерживаемом формате');
  return { mime, data: buf };
}

function buildPrompt(product, sizeLabel) {
  return [
    'You are a professional interior visualizer for a carpet store.',
    'Image 1 is a photo of the customer\'s room. Image 2 is the product photo of a carpet.',
    'Task: return a photorealistic version of image 1 with exactly this carpet lying on the floor.',
    'Rules:',
    '- Keep the room identical: walls, furniture, windows, lighting, camera angle and framing must not change. Do not add or remove objects.',
    '- Reproduce the carpet faithfully: same pattern, colors, border, shape and fringe as in image 2. Do not invent a different design.',
    sizeLabel ? `- The carpet size is ${sizeLabel}; scale it realistically relative to the furniture and the floor.` : '- Scale the carpet realistically relative to the furniture.',
    '- Place it naturally (e.g. centered in the free floor area or under the coffee table / bed front), with correct perspective, soft contact shadows and furniture legs resting on top where appropriate.',
    '- Match the room lighting and white balance. No text, no watermarks, no borders.',
    `Carpet: ${product.name}. Material: ${product.material || 'n/a'}.`
  ].join('\n');
}

async function callGemini(cfg, prompt, room, carpet, fetchImpl) {
  const r = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent`, {
    method: 'POST',
    signal: AbortSignal.timeout(55000),
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [
        { text: prompt },
        { inline_data: { mime_type: room.mime, data: room.data.toString('base64') } },
        { inline_data: { mime_type: carpet.mime, data: carpet.data.toString('base64') } }
      ] }],
      generationConfig: { responseModalities: ['IMAGE'] }
    })
  });
  if (!r.ok) throw fail(502, 'Нейросеть не вернула результат. Проверьте ключ, модель и лимиты.');
  const data = await r.json();
  const part = data.candidates?.[0]?.content?.parts?.find(p => (p.inlineData || p.inline_data)?.data);
  const img = part && (part.inlineData || part.inline_data);
  if (!img) throw fail(502, 'Нейросеть не смогла обработать это фото. Попробуйте другой снимок комнаты.');
  return { mime: img.mimeType || img.mime_type || 'image/png', base64: img.data };
}

async function callOpenAI(cfg, prompt, room, carpet, fetchImpl) {
  const ext = m => m.split('/')[1].replace('jpeg', 'jpg');
  const form = new FormData();
  form.append('model', cfg.model);
  form.append('prompt', prompt);
  form.append('n', '1');
  form.append('image[]', new Blob([room.data], { type: room.mime }), 'room.' + ext(room.mime));
  form.append('image[]', new Blob([carpet.data], { type: carpet.mime }), 'carpet.' + ext(carpet.mime));
  const r = await fetchImpl('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    signal: AbortSignal.timeout(55000),
    headers: { Authorization: `Bearer ${cfg.apiKey}` },
    body: form
  });
  if (!r.ok) throw fail(502, 'Нейросеть не вернула результат. Проверьте ключ, модель и лимиты.');
  const data = await r.json();
  const b64 = data.data?.[0]?.b64_json;
  if (!b64) throw fail(502, 'Нейросеть не смогла обработать это фото. Попробуйте другой снимок комнаты.');
  return { mime: 'image/png', base64: b64 };
}

async function generate({ cfg, product, sizeLabel, roomDataUrl, fetchImpl = fetch }) {
  const room = parseRoomImage(roomDataUrl);
  const carpet = await loadCarpetPhoto(product, fetchImpl);
  const prompt = buildPrompt(product, sizeLabel);
  const out = cfg.provider === 'openai'
    ? await callOpenAI(cfg, prompt, room, carpet, fetchImpl)
    : await callGemini(cfg, prompt, room, carpet, fetchImpl);
  const buf = Buffer.from(out.base64, 'base64');
  const mime = sniff(buf);
  if (!mime) throw fail(502, 'Нейросеть вернула повреждённое изображение. Повторите попытку.');
  return `data:${mime};base64,${out.base64}`;
}

module.exports = { settings, parseRoomImage, loadCarpetPhoto, buildPrompt, generate, sniff, MAX_ROOM_BYTES };
