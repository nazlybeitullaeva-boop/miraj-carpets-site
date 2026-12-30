// Standalone production server for a VPS (Node 22+, behind nginx/Caddy with HTTPS).
// Serves the static site, the /api functions and the same rewrites as vercel.json; optional built-in scheduler.
// Usage: node --env-file=.env scripts/serve.cjs   (see docs/PAYMENTS.md)
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const TYPES = { '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.css': 'text/css', '.ico': 'image/x-icon' };
const STATIC = /^(index\.html|order\.html|owner\.html|sw\.js|owner\.webmanifest|site\.webmanifest|favicon\.ico|owner-calculator\.html|payment\.html|robots\.txt|sitemap\.xml|assets\/[\w./-]+|catalog\/[\w./-]+|data\/(catalog|pricing|collections|archived-milano)\.json)$/;
const VERCEL_HEADERS = (require('../vercel.json').headers || []).map(h => ({ re: new RegExp('^' + h.source.replace(/\(\.\*\)/g, '.*') + '$'), headers: h.headers }));
const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY', 'Strict-Transport-Security': 'max-age=31536000' };
// nginx отдаёт /assets напрямую из этого каталога: если права сузились (например, при выкладке),
// сайт остаётся живым, но без стилей и скриптов. Владелец процесса — сам исправляет права.
function ensureReadableByWebServer() {
  try { fs.chmodSync(root, 0o755); } catch {}
  for (const dir of ['assets', 'data']) {
    try { fs.chmodSync(path.join(root, dir), 0o755); } catch {}
  }
}
function createServer({ port = Number(process.env.PORT) || 3000, host = process.env.HOST || '127.0.0.1' } = {}) {
  ensureReadableByWebServer();
  const server = http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
    // Same response headers as on Vercel (vercel.json), including the Content-Security-Policy.
    for (const h of VERCEL_HEADERS) if (h.re.test(req.url.split('?')[0])) for (const x of h.headers) res.setHeader(x.key, x.value);
    const u = new URL(req.url, 'http://localhost');
    try {
      let route = u.pathname, query = Object.fromEntries(u.searchParams);
      if(process.env.CRM_ENABLED==='0'&&/^\/(?:owner(?:\.html|\.webmanifest|-calculator\.html)?|order\.html)\/?$/.test(route)){res.statusCode=410;res.setHeader('Cache-Control','no-store');return res.end('Not found');}
      if (route === '/index.html' || route === '/reviews/' || /^\/(catalog|kovry)\/[\w-]+$/.test(route)) {
        const canonical = route === '/index.html' ? '/' : route === '/reviews/' ? '/reviews' : route + '/';
        res.writeHead(308, { Location: canonical + u.search });
        return res.end();
      }
      if (route === '/reviews' || route === '/reviews/') { route='/api/workspace';query.module='reviews';query.view='page'; }
      if (route === '/api/reviews') { route='/api/workspace';query.module='reviews'; }
      if (route === '/api/review-media') { route='/api/workspace';query.module='reviews';query.view='media'; }
      const product = route.match(/^\/catalog\/([\w-]+)\/?$/);
      if (product) { route = '/api/product'; query.id = product[1]; }
      const landing = route.match(/^\/kovry\/([\w-]+)\/?$/);
      if (landing) { route = '/api/product'; query.landing = landing[1]; }
      if (route === '/sitemap.xml') { route = '/api/product'; query.sitemap = '1'; }
      // Журнал KILIM и страница бренда (те же правила — в vercel.json).
      if (route === '/journal') { res.statusCode = 301; res.setHeader('Location', '/journal/' + (u.search || '')); return res.end(); }
      const journal = route.match(/^\/journal\/(?:([\w.-]+)\/?)?$/);
      if (journal) { route = '/api/product'; query.journal = journal[1] || 'index'; }
      if (route === '/o-kilim' || route === '/o-kilim/') { route = '/api/product'; query.journal = 'about'; }
      if (route === '/llms.txt') { route = '/api/product'; query.llms = '1'; }
      if (route === '/llms-full.txt') { route = '/api/product'; query.llms = 'full'; }
      if (route === '/api/yookassa-webhook') { route = '/api/payment'; query.hook = 'yookassa'; }
      if (route === '/api/telegram-webhook') { route = '/api/catalog'; query.hook = 'telegram'; }
      if (route.startsWith('/api/')) {
        if (!/^\/api\/[a-z-]+$/.test(route) || !fs.existsSync(path.join(root, route + '.js'))) { res.statusCode = 404; return res.end(); }
        let text = '';
        for await (const chunk of req) { text += chunk; if (text.length > ((route === "/api/catalog" || query.module === "reviews") ? 4000000 : 200000)) { res.statusCode = 413; return res.end(); } }
        try { req.body = text ? JSON.parse(text) : {}; } catch { res.statusCode = 400; return res.end('Bad JSON'); }
        req.query = query;
        res.status = c => { res.statusCode = c; return res; };
        res.json = x => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(x)); return res; };
        res.send = x => { res.end(x); return res; };
        await require(path.join(root, route + '.js'))(req, res); return;
      }
      const rel = route === '/' ? 'index.html' : decodeURIComponent(route.slice(1));
      if (!STATIC.test(rel) || rel.includes('..')) { res.statusCode = 404; return res.end('Not found'); }
      const file = path.join(root, rel);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; return res.end('Not found'); }
      if (rel.startsWith('owner')) { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); res.setHeader('Cache-Control', 'no-store'); }
      res.setHeader('Content-Type', TYPES[path.extname(rel)] || 'application/octet-stream');
      const seoHead = require('../lib/seo-head.cjs').html();
      if (rel === 'index.html' && (seoHead || process.env.GA4_ID)) {
        let html = fs.readFileSync(file, 'utf8');
        // Коды подтверждения Вебмастера/Search Console и счётчик Метрики: из /etc/kilim.env или из настроек SEO-агента.
        let inject = seoHead;
        if (/^G-[A-Z0-9]+$/.test(process.env.GA4_ID || '')) {
          const ga = process.env.GA4_ID;
          inject += `<script async src="https://www.googletagmanager.com/gtag/js?id=${ga}"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${ga}');</script>`;
        }
        html = html.replace('</head>', inject + '</head>');
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        return res.end(html);
      }
      if (rel === 'index.html' || rel === 'data/catalog.json') res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      else if (rel.startsWith('assets/')) res.setHeader('Cache-Control', 'public, max-age=2592000');
      fs.createReadStream(file).pipe(res);
    } catch (e) { console.error('request failed', req.method, u.pathname, e.message); if (!res.headersSent) { res.statusCode = 500; res.end('Server error'); } }
  });
  return new Promise(r => server.listen(port, host, () => r(server)));
}
// Built-in scheduler (VPS only): reconciliation every 15 minutes; reports once a day after 06:00 UTC;
// plus non-blocking PostgreSQL AI delay queue worker every 2.5s.
function scheduler() {
  const core = require('../lib/payments/core.cjs'); let lastReport = '';
  const tick = async () => {
    try { await core.reconcile(); await core.deliverSafe(); const day = new Date().toISOString().slice(0, 10); if (new Date().getUTCHours() >= 6 && lastReport !== day) { lastReport = day; await core.reminders(); await core.reports(); await core.deliverSafe(); } }
    catch (e) { console.error('scheduler', e.message); }
  };
  setInterval(tick, 15 * 60000).unref(); setTimeout(tick, 10000).unref();


  // Persistent PostgreSQL AI delay queue worker (survives restarts, never blocks HTTP/webhooks)
  if (process.env.AI_DELAY_WORKER !== 'off') {
    const db = require('../lib/db.cjs');
    const aiQueue = require('../lib/ai-queue.cjs');
    const tg = require('../lib/telegram.cjs');
    const leads = require('../lib/leads.cjs');
    const stockMod = require('../lib/stock.cjs');
    const notify = require('../lib/notify.cjs');
    let busy = false;
    const bootRecover = async () => { try { if (db.configured()) { const p = await db.db(); if (p) await aiQueue.recoverStuck(p); } } catch {} };
    bootRecover();
    const drainDelay = async () => {
      if (busy) return;
      busy = true;
      try {
        if (!db.configured()) return;
        const p = await db.db();
        if (!p) return;
        const basePricing = require('../data/pricing.json');
        const effectivePricing = async () => {
          try { const r = (await p.query("SELECT value FROM mirazh_settings WHERE key='pricing'")).rows[0]; return (r && r.value) || basePricing; }
          catch { return basePricing; }
        };
        const ctx = {
          pool: p,
          effectivePricing,
          limit: async () => true,
          createLead: d => leads.create(p, d),
          notify: n => notify.emit(p, n),
          contacts: { ownerTelegram: process.env.MANAGER_TELEGRAM || 'Kemal_Mark_X', phone: process.env.MANAGER_PHONE || '+7 978 798-13-05', chat: 'https://kilim.site/#catalog' },
          siteUrl: process.env.SITE_URL || 'https://kilim.site'
        };
        await tg.processDelayQueue(p, ctx);
      } catch (e) { console.error('delay-worker', e.message); }
      finally { busy = false; }
    };
    setInterval(drainDelay, 2500).unref();
  }
}
// Остатки у поставщиков: работает независимо от SCHEDULER. Полный обход — раз в сутки
// в 04:00 по Москве (STOCK_SYNC_AT/STOCK_SYNC_TZ). Без доступов просто пишет об этом в журнал.
function startStockSync() {
  if (process.env.STOCK_SYNC === 'off') { console.log('[stock-sync] отключено через STOCK_SYNC=off'); return; }
  try {
    const sync = require('../lib/supplier-sync.cjs');
    const has = sync.credentials() ? 'да' : 'нет';
    console.log('[stock-sync] планировщик запущен, доступы поставщика: ' + has);
    sync.start({ appDir: root, getPool: () => require('../lib/db.cjs').db(), log: m => console.log(m) });
  } catch (e) { console.error('[stock-sync] не запущен: ' + e.message); }
}
// Аудит наличия (разведка карточек поставщика) — отдельно от синхронизации, раз в сутки в 05:00 МСК.
function startStockAudit() {
  if (process.env.STOCK_AUDIT === 'off') return;
  try {
    const audit = require('../lib/stock-audit.cjs');
    audit.start({ appDir: root, log: m => console.log(m) });
  } catch (e) { console.error('[stock-audit] не запущен: ' + e.message); }
}
// SEO-агент KILIM: отдельный планировщик с очередью в PostgreSQL (журнал, аудит, конкуренты, отчёты).
// Выключение — SEO_AGENT=off или команда владельца «/seo pause». Сбой агента не влияет на сайт и ИИ-менеджера.
function startSeoAgent() {
  if (process.env.SEO_AGENT === 'off') { console.log('[seo-agent] отключено через SEO_AGENT=off'); return; }
  try {
    if (!require('../lib/db.cjs').configured()) { console.log('[seo-agent] нет DATABASE_URL — не запущен'); return; }
    require('../lib/seo-agent.cjs').start({ appDir: root, getPool: () => require('../lib/db.cjs').db(), log: m => console.log(m) });
  } catch (e) { console.error('[seo-agent] не запущен: ' + e.message); }
}
if (require.main === module) createServer().then(s => { console.log('Listening on', s.address()); if (process.env.CRM_ENABLED!=='0' && process.env.SCHEDULER !== 'false') scheduler(); startStockSync(); startStockAudit(); startSeoAgent(); });
module.exports = { createServer };
