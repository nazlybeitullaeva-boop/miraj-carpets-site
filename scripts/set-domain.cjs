#!/usr/bin/env node
// Switches every absolute link (canonical, Open Graph, structured data, robots, manifests) to the shop's own domain.
// Usage: node scripts/set-domain.cjs https://mirazh-kovry.ru   — then set SITE_URL to the same value in Vercel.
const fs = require('fs'), path = require('path');
const to = String(process.argv[2] || '').replace(/\/$/, '');
if (!/^https:\/\/[a-z0-9.-]+\.[a-zа-я]{2,}$/i.test(to)) { console.error('Укажите адрес вида https://mirazh-kovry.ru'); process.exit(1); }
const root = path.join(__dirname, '..'), from = /https:\/\/uzor-doma\.vercel\.app/g;
const files = ['index.html', 'robots.txt', 'order.html', 'owner.html', 'payment.html', 'site.webmanifest', 'owner.webmanifest', '.env.example', 'lib/seo.cjs', 'lib/ai.cjs', 'lib/waitlist.cjs', 'lib/notify.cjs', 'lib/auth.cjs', 'lib/payments/config.cjs', 'api/catalog.js', 'api/product.js'];
let changed = 0;
for (const f of files) {
  const p = path.join(root, f); if (!fs.existsSync(p)) continue;
  const s = fs.readFileSync(p, 'utf8'), out = s.replace(from, to);
  if (out !== s) { fs.writeFileSync(p, out); changed++; console.log('обновлён', f); }
}
console.log(changed ? `Готово. Теперь в Vercel: SITE_URL=${to}, затем переразверните сайт.` : 'Ссылок на старый адрес не найдено.');
