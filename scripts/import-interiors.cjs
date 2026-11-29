#!/usr/bin/env node
// Uploads interior photos made in Gemini to the site in one go.
// Files: <carpet id>__living.jpg | __bedroom.jpg | __hallway.jpg | __dining.jpg | __kids.jpg (see docs/TASK-GEMINI-INTERIORS.md).
// Usage: OWNER_API_TOKEN=... node scripts/import-interiors.cjs <folder> [https://site]
const fs = require('fs'), path = require('path');
const dir = process.argv[2], site = (process.argv[3] || process.env.SITE_URL || 'https://uzor-doma.vercel.app').replace(/\/$/, '');
const key = process.env.OWNER_API_TOKEN;
if (!dir || !key) { console.error('Нужно: OWNER_API_TOKEN=... node scripts/import-interiors.cjs <папка с фото>'); process.exit(1); }
const ROOMS = { living: 'Интерьер: гостиная', bedroom: 'Интерьер: спальня', dining: 'Интерьер: столовая', hallway: 'Интерьер: прихожая', kids: 'Интерьер: детская' };
(async () => {
  let sharp = null; try { sharp = require('sharp'); } catch {}
  const files = fs.readdirSync(dir).filter(f => /^[A-Za-z0-9%-]+__(living|bedroom|dining|hallway|kids)\.(jpe?g|png|webp)$/i.test(f)).sort();
  console.log('Файлов к загрузке:', files.length);
  let ok = 0, bad = 0;
  for (const f of files) {
    const [, id, room] = f.match(/^(.+)__(living|bedroom|dining|hallway|kids)\./i);
    let buf = fs.readFileSync(path.join(dir, f)), mime = /\.png$/i.test(f) ? 'image/png' : /\.webp$/i.test(f) ? 'image/webp' : 'image/jpeg';
    if (sharp) { buf = await sharp(buf).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toBuffer(); mime = 'image/jpeg'; }
    const r = await fetch(site + '/api/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ action: 'photo-add', productId: id, label: ROOMS[room.toLowerCase()], data: `data:${mime};base64,${buf.toString('base64')}` }) });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { ok++; console.log('✓', f); } else { bad++; console.log('✗', f, '—', d.error || r.status); }
  }
  console.log(`Готово: загружено ${ok}, ошибок ${bad}.`);
})();
