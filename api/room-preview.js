// Public endpoint: "примерка ковра в вашей комнате" (AI visualisation).
// GET  -> { enabled } so the product card can show or hide the button.
// POST -> { productId, sizeIdx, image: dataURL } -> { image: dataURL }
// The customer's photo is forwarded to the configured AI provider and is not stored by the site.
const auth = require('../lib/auth.cjs');
const { configured } = require('../lib/db.cjs');
const room = require('../lib/room-preview.cjs');
const catalog = require('../data/catalog.json');

const memory = new Map(); // fallback limiter when no database is connected (per server instance)
function memoryLimit(bucket, max) {
  const now = Date.now();
  const entry = memory.get(bucket);
  if (!entry || entry.expires < now) { memory.set(bucket, { count: 1, expires: now + 15 * 60000 }); return; }
  if (++entry.count > max) throw auth.fail(429, 'Слишком много попыток. Повторите через 15 минут.');
}
async function limit(bucket, max) {
  if (configured()) return auth.limit(bucket, max);
  return memoryLimit(bucket, max);
}
function clientIp(req) {
  return String(req.headers['x-real-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress || 'unknown').trim();
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = room.settings();
  if (req.method === 'GET') return res.json({ enabled: cfg.enabled });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST required' });
  if (req.headers.origin !== auth.origin() || req.headers['x-requested-with'] !== 'Mirazh') {
    return res.status(403).json({ error: 'Запрос отклонён. Обновите страницу.' });
  }
  if (!cfg.enabled) return res.status(503).json({ error: 'Примерка в интерьере скоро будет доступна.' });

  const { productId, sizeIdx, image } = req.body || {};
  const product = catalog.find(p => p.id === productId);
  if (!product) return res.status(400).json({ error: 'Ковёр не найден' });
  const size = product.sizes[Number.isInteger(sizeIdx) ? sizeIdx : 0] || product.sizes[0];

  try {
    room.parseRoomImage(image); // validate before spending a limit slot
    await limit('room-preview:ip:' + clientIp(req), cfg.perIp);
    await limit('room-preview:total', cfg.total);
    const result = await room.generate({ cfg, product, sizeLabel: size?.label, roomDataUrl: image });
    return res.json({ productId, image: result, notice: 'Изображение создано ИИ и приблизительно передаёт цвет и масштаб.' });
  } catch (e) {
    if (!e.status) console.error('room-preview failed', e?.name, e?.message);
    const status = e.name === 'TimeoutError' ? 504 : (e.status || 502);
    const message = e.status ? e.message : status === 504 ? 'Нейросеть отвечает слишком долго. Повторите попытку.' : 'Не удалось создать примерку. Повторите позже.';
    return res.status(status).json({ error: message });
  }
};
