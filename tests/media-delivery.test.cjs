'use strict';
// ТЗ §10–12: отправка фотографий в Telegram должна подтверждаться, а не предполагаться.
// Тесты изолированные: сеть и Telegram подменены моками, реальных сообщений не уходит.
const test = require('node:test');
const assert = require('node:assert');
const media = require('../lib/media-delivery.cjs');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const SITE = 'https://kilim.site';
const sites = ['kilim.site'];

function api({ send, upload, image = JPEG, status = 200 } = {}) {
  const calls = { send: [], upload: [], fetch: [] };
  return {
    calls,
    fetch: async (url) => {
      calls.fetch.push(url);
      if (status !== 200) return { ok: false, status, headers: { get: () => null } };
      return { ok: true, status, headers: { get: () => String(image.length) }, arrayBuffer: async () => image };
    },
    send: async (method, body) => { calls.send.push({ method, body }); return send ? send(method, body, calls.send.length) : { ok: true, result: { message_id: 100 + calls.send.length } }; },
    upload: async (method, body, files) => { calls.upload.push({ method, body, files }); return upload ? upload(method, body, calls.upload.length) : { ok: true, result: { message_id: 500 + calls.upload.length } }; }
  };
}

test('фото по ссылке: подтверждённый message_id, без лишних загрузок', async () => {
  const tg = api();
  const r = await media.deliverPhoto(tg, { chatId: 1, url: SITE + '/api/product?img=x.jpg', caption: 'AMANA', siteUrl: SITE, sites });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'url');
  assert.equal(typeof r.messageId, 'number');
  assert.equal(tg.calls.upload.length, 0);
  assert.equal(tg.calls.fetch.length, 0, 'скачивать файл не нужно, если Telegram справился сам');
});

test('Telegram не смог скачать ссылку → сервер скачивает и отправляет multipart, результат подтверждён', async () => {
  let n = 0;
  const tg = api({
    send: () => (++n === 1 ? { ok: false, error_code: 400, description: 'Bad Request: failed to get HTTP URL content' } : { ok: true, result: { message_id: 777 } }),
    upload: () => ({ ok: true, result: { message_id: 778 } })
  });
  const r = await media.deliverPhoto(tg, { chatId: 1, url: SITE + '/api/product?img=y.jpg', caption: 'ISFAHAN', siteUrl: SITE, sites });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'upload');
  assert.equal(r.messageId, 778);
  assert.equal(tg.calls.fetch.length, 1, 'картинку скачал сервер');
  assert.equal(tg.calls.upload.length, 1);
  assert.equal(tg.calls.upload[0].files.photo.mime, 'image/jpeg');
});

test('все способы не сработали → возвращается честный отказ, а не «отправлено»', async () => {
  const tg = api({ send: () => ({ ok: false, error_code: 400, description: 'failed to get HTTP URL content' }), upload: () => ({ ok: false, error_code: 400, description: 'PHOTO_INVALID_DIMENSIONS' }) });
  const r = await media.deliverPhoto(tg, { chatId: 1, url: SITE + '/api/product?img=z.jpg', siteUrl: SITE, sites });
  assert.equal(r.ok, false);
  assert.match(r.reason, /PHOTO_INVALID|photo/i);
});

test('ответ покупателю: неудачная отправка убирает «Отправил фото» и даёт прямую ссылку на карточку', async () => {
  const reply = 'AMANA 5408A — плотность 1200. Отправил доступные фото этой модели.';
  const out = media.truthfulReply(reply, { ok: false, sent: 0, total: 3, failed: [{ reason: 'x' }] }, { siteUrl: SITE, products: [{ id: 'kovry-opt-1' }] });
  assert.ok(!/Отправил[^\n]*фото/i.test(out), 'обещание не должно остаться');
  assert.match(out, /https:\/\/kilim\.site\/\?product=kovry-opt-1/, 'нужна ссылка на конкретный товар, а не на каталог');
  assert.match(out, /не удалось/i);
});

test('частичная доставка: сообщение говорит правду и не обещает полный набор', async () => {
  const out = media.truthfulReply('Отправил фото.', { ok: false, sent: 2, total: 3, failed: [{ reason: 'x' }] }, { siteUrl: SITE, products: [{ id: 'p1' }] });
  assert.match(out, /Часть фотографий/i);
  assert.ok(!/^Отправил фото\.$/m.test(out.trim()));
});

test('успешная доставка не переписывает ответ', async () => {
  const reply = 'Вот фото.';
  assert.equal(media.truthfulReply(reply, { ok: true, sent: 2, total: 2, failed: [] }, { siteUrl: SITE }), reply);
});

test('альбом не прошёл → отдельные отправки, итог считается по факту (а не «ok: true»)', async () => {
  const tg = api({
    send: (method, body) => {
      if (method === 'sendMediaGroup') return { ok: false, error_code: 400, description: 'failed to get HTTP URL content' };
      if (/1\.jpg/.test(String(body.photo))) return { ok: true, result: { message_id: 42 } };
      return { ok: false, error_code: 400, description: 'failed to get HTTP URL content' };
    },
    upload: () => ({ ok: false, error_code: 400, description: 'PHOTO_INVALID_DIMENSIONS' })
  });
  const items = [1, 2].map(i => ({ type: 'photo', url: `${SITE}/api/product?img=${i}.jpg`, caption: 'ковёр ' + i }));
  const r = await media.deliver(tg, { chatId: 1, items, siteUrl: SITE, sites });
  assert.equal(r.total, 2);
  assert.equal(r.sent, 1, 'одно фото дошло, второе — нет');
  assert.equal(r.ok, false, 'нельзя объявлять успех при провале');
  assert.equal(r.failed.length, 1);
});

test('повтор при 429/5xx: сообщение всё равно доходит', async () => {
  let n = 0;
  const tg = api({ send: () => (++n === 1 ? { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 0 } } : { ok: true, result: { message_id: 5 } }) });
  const r = await media.deliverPhoto(tg, { chatId: 1, url: SITE + '/api/product?img=q.jpg', siteUrl: SITE, sites });
  assert.equal(r.ok, true);
  assert.equal(n, 2);
});

test('SSRF: чужой хост не скачивается сервером', async () => {
  const tg = api();
  const r = await media.download('https://evil.example/x.jpg', { fetchImpl: tg.fetch, sites });
  assert.equal(r.error, 'host-not-allowed');
  assert.equal(tg.calls.fetch.length, 0);
  const r2 = await media.download('http://kilim.site/x.jpg', { fetchImpl: tg.fetch, sites });
  assert.equal(r2.error, 'host-not-allowed', 'только https');
});

test('скачивание проверяет сигнатуру файла, а не заголовок ответа', async () => {
  const tg = api({ image: Buffer.from('<html>not an image</html>') });
  const r = await media.download(SITE + '/api/product?img=x.jpg', { fetchImpl: tg.fetch, sites });
  assert.equal(r.error, 'not-an-image');
});

test('относительные ссылки медиа становятся абсолютными от SITE_URL', async () => {
  const tg = api();
  const r = await media.deliverPhoto(tg, { chatId: 1, url: '/api/catalog?photo=abc', siteUrl: SITE, sites });
  assert.equal(r.ok, true);
  assert.equal(tg.calls.send[0].body.photo, SITE + '/api/catalog?photo=abc');
});
