// «Примерить в моей комнате»: validation, limits and the call to the image model (network is replaced by stubs).
const test = require('node:test'), assert = require('node:assert/strict');
process.env.NODE_ENV = 'test'; for (const k of ['DATABASE_URL', 'POSTGRES_URL', 'GEMINI_API_KEY', 'AI_GATEWAY_API_KEY', 'ROOM_PREVIEW', 'SITE_URL']) delete process.env[k];
const room = require('../lib/room-preview.cjs'), api = require('../api/catalog.js'), catalog = require('../data/catalog.json');
const jpeg = require('fs').readFileSync(require('path').join(__dirname, '../assets/gemini/photo-002.jpg'));
const png = require('sharp')({ create: { width: 8, height: 8, channels: 3, background: '#933' } }).png().toBuffer();
const roomUrl = 'data:image/jpeg;base64,' + jpeg.toString('base64');
const carpet = catalog.find(p => (p.photos || []).some(x => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(x.src)));
async function call(body, headers = {}, method = 'POST') {
  let status = 200, data; const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await api({ method, body, query: {}, headers: { origin: 'https://uzor-doma.vercel.app', 'x-requested-with': 'Mirazh', 'x-forwarded-for': '10.1.1.1', ...headers } }, res);
  return { status, data };
}
function stubNetwork(image) {
  const sent = [], old = global.fetch;
  global.fetch = async (url, opt) => {
    sent.push([String(url), opt]);
    if (String(url).includes('/api/product?img=')) return { ok: true, headers: new Map([['content-type', 'image/jpeg']]), arrayBuffer: async () => jpeg };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: image.toString('base64') } }] } }] }) };
  };
  return { sent, restore: () => { global.fetch = old; } };
}

test('room preview stays hidden until an image model is configured', async () => {
  assert.equal(room.enabled(), false);
  assert.equal((await call(undefined, {}, 'GET')).data.roomPreview, false);
  assert.equal((await call({ action: 'room-preview', productId: carpet.id, image: roomUrl })).status, 503);
  process.env.ROOM_PREVIEW = 'gateway'; assert.equal(room.enabled(), true); delete process.env.ROOM_PREVIEW;
  process.env.GEMINI_API_KEY = 'k'; assert.equal((await call(undefined, {}, 'GET')).data.roomPreview, true); delete process.env.GEMINI_API_KEY;
});
test('cross-site requests, non-images and unknown carpets are refused', async () => {
  process.env.GEMINI_API_KEY = 'k';
  try {
    assert.equal((await call({ action: 'room-preview', productId: carpet.id, image: roomUrl }, { origin: 'https://evil.example' })).status, 403);
    assert.throws(() => room.parseRoomImage('data:image/jpeg;base64,' + Buffer.from('<svg/>').toString('base64')), /не похож/);
    assert.throws(() => room.parseRoomImage('data:image/svg+xml;base64,AAAA'), /JPEG/);
    assert.throws(() => room.parseRoomImage('data:image/jpeg;base64,' + 'A'.repeat(5e6)), /слишком/);
    const n = stubNetwork(await png);
    try { assert.equal((await call({ action: 'room-preview', productId: 'missing', image: roomUrl }, { 'x-forwarded-for': '10.2.2.2' })).status, 404); } finally { n.restore(); }
  } finally { delete process.env.GEMINI_API_KEY; }
});
test('the model gets the room and the carpet, the size from the card, and returns a JPEG', async () => {
  process.env.GEMINI_API_KEY = 'test-key'; const n = stubNetwork(await png);
  try {
    const r = await call({ action: 'room-preview', productId: carpet.id, size: '1,6x2,3 · овальный', image: roomUrl }, { 'x-forwarded-for': '10.3.3.3' });
    assert.equal(r.status, 200); assert.match(r.data.image, /^data:image\/jpeg;base64,/);
    const [url, opt] = n.sent.find(([u]) => u.includes('generativelanguage'));
    assert.match(url, /gemini-2\.5-flash-image:generateContent$/); assert.equal(opt.headers['x-goog-api-key'], 'test-key');
    const parts = JSON.parse(opt.body).contents[0].parts;
    assert.equal(parts.length, 3); assert.equal(parts[0].inline_data.data, jpeg.toString('base64')); assert.match(parts[2].text, /1\.6x2\.3/);
    assert.equal(room.cleanSize('<script>'), '');
  } finally { n.restore(); delete process.env.GEMINI_API_KEY; }
});
test('a non-image answer from the model is not passed to the buyer', async () => {
  process.env.GEMINI_API_KEY = 'k'; const n = stubNetwork(Buffer.from('<html>'));
  try { assert.equal((await call({ action: 'room-preview', productId: carpet.id, image: roomUrl }, { 'x-forwarded-for': '10.4.4.4' })).status, 502); }
  finally { n.restore(); delete process.env.GEMINI_API_KEY; }
});
test('visitors are rate limited', async () => {
  process.env.GEMINI_API_KEY = 'k'; process.env.ROOM_PREVIEW_LIMIT_PER_IP = '1'; const n = stubNetwork(await png);
  try {
    const ip = { 'x-forwarded-for': '10.5.5.5' };
    assert.equal((await call({ action: 'room-preview', productId: carpet.id, image: roomUrl }, ip)).status, 200);
    assert.equal((await call({ action: 'room-preview', productId: carpet.id, image: roomUrl }, ip)).status, 429);
  } finally { n.restore(); delete process.env.GEMINI_API_KEY; delete process.env.ROOM_PREVIEW_LIMIT_PER_IP; }
});
