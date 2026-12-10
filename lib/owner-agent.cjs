'use strict';
// Owner mode in Telegram: Kemal (TELEGRAM_CHAT_ID, OWNER_TELEGRAM_IDS) manages the shop in plain language.
// The site developer (DEVELOPER_TELEGRAM_IDS) uses the same mode; «передай …» relays a message between them.
// The model plans; every number comes from server-side tools over the shop's own database (no free SQL).
// Reading is free; the only change it can make — a request's status — waits for «да» from the owner.
// Buyers can never reach this mode: it is chosen by the verified Telegram chat id, not by the text.
const G = require('./gemini.cjs');
const ai = require('./ai.cjs');
const leads = require('./leads.cjs');
const crm = require('./crm.cjs');
const catalog = require('../data/catalog.json');

const rub = n => Number(n || 0).toLocaleString('ru-RU') + ' ₽';
const day = d => new Date(d).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
const ids = list => list.flatMap(x => String(x || '').split(/[\s,;]+/)).map(x => x.trim()).filter(x => /^-?\d{3,20}$/.test(x));
const developers = (env = process.env) => ids([env.DEVELOPER_TELEGRAM_IDS]);
const owners = (env = process.env) => ids([env.TELEGRAM_CHAT_ID, env.OWNER_TELEGRAM_IDS]).filter(x => !developers(env).includes(x));
const isDeveloper = (chatId, env = process.env) => developers(env).includes(String(chatId));
const isOwner = (chatId, env = process.env) => owners(env).includes(String(chatId)) || isDeveloper(chatId, env);
const paid = l => l.details && l.details.payment && l.details.payment.status === 'confirmed';
const claimed = l => l.details && l.details.payment && l.details.payment.status === 'claimed';
const kindOf = l => (l.details && l.details.sub) || l.kind;
const KIND = leads.KINDS, STATUS = leads.STATUSES;
function leadLine(l) {
  const items = ((l.details && l.details.items) || []).map(i => `${i.name}${i.size ? ' ' + String(i.size).split(' · ')[0] : ''}${i.qty > 1 ? ' ×' + i.qty : ''}`).join('; ');
  const who = [l.name, l.phone, l.details && l.details.telegramUser ? '@' + l.details.telegramUser : ''].filter(Boolean).join(', ');
  const pay = paid(l) ? ', оплачен' : claimed(l) ? ', клиент сообщил об оплате' : '';
  return `${l.number} · ${KIND[kindOf(l)] || kindOf(l)} · ${STATUS[l.status] || l.status}${pay} · ${day(l.created_at)}${l.total ? ' · ' + rub(l.total) : ''}${who ? ' · ' + who : ''}${items ? ' · ' + items : ''}${l.details && l.details.comment ? ' · «' + String(l.details.comment).slice(0, 160) + '»' : ''}`;
}

// ---- Tools: deterministic, read the shop's data ----
const TOOLS = {
  async sales(ctx, { days = 30 } = {}) {
    days = Math.max(1, Math.min(365, Number(days) || 30));
    const all = (await leads.list(ctx.pool, { limit: 500 })).leads, now = Date.now(), from = now - days * 864e5, prevFrom = from - days * 864e5;
    const inP = (l, a, b) => { const t = new Date(l.created_at).getTime(); return t >= a && t < b; };
    const sum = (rows) => {
      const orders = rows.filter(l => kindOf(l) === 'order'), done = orders.filter(l => l.status === 'done'), paidRows = orders.filter(paid);
      const revenue = done.reduce((s, l) => s + Number(l.total || 0), 0);
      return { requests: rows.length, orders: orders.length, done: done.length, canceled: orders.filter(l => l.status === 'canceled').length, revenue, paidConfirmed: paidRows.reduce((s, l) => s + Number(l.total || 0), 0),
        averageCheck: done.length ? Math.round(revenue / done.length) : 0, conversion: orders.length ? Math.round(done.length / orders.length * 100) + '%' : '—',
        questions: rows.filter(l => kindOf(l) === 'ask').length, waitlist: rows.filter(l => kindOf(l) === 'waitlist').length,
        byChannel: rows.reduce((o, l) => { const c = (l.details && l.details.channel) || 'site'; o[c] = (o[c] || 0) + 1; return o; }, {}) };
    };
    const cur = sum(all.filter(l => inP(l, from, now))), prev = sum(all.filter(l => inP(l, prevFrom, from)));
    const top = {};
    for (const l of all.filter(l => inP(l, from, now) && kindOf(l) === 'order')) for (const i of (l.details.items || [])) top[i.name] = (top[i.name] || 0) + (Number(i.qty) || 1);
    let payments = null;
    try { const a = await require('./payments/core.cjs').analytics({ from: new Date(from).toISOString(), to: new Date(now).toISOString() }); if (a.successCount) payments = { online: rub(a.gross / 100), refunds: rub(a.refunds / 100), count: a.successCount }; } catch {}
    return { period: `последние ${days} дн.`, current: { ...cur, revenue: rub(cur.revenue), paidConfirmed: rub(cur.paidConfirmed), averageCheck: rub(cur.averageCheck) },
      previous: { ...prev, revenue: rub(prev.revenue), paidConfirmed: rub(prev.paidConfirmed), averageCheck: rub(prev.averageCheck) },
      topCarpets: Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, q]) => `${n} — ${q} шт.`), onlinePayments: payments,
      note: 'Выручка = сумма завершённых заказов из CRM по прайсу. Себестоимость в системе не хранится: прибыль считается только по закупке, которую назовёт владелец.' };
  },
  async leads(ctx, { status = 'new', kind = 'all', limit = 10 } = {}) {
    const st = status in STATUS ? status : 'all';
    let rows = (await leads.list(ctx.pool, { status: st, limit: 300 })).leads;
    if (kind === 'unpaid') rows = rows.filter(l => kindOf(l) === 'order' && !paid(l) && l.status !== 'canceled' && l.status !== 'done');
    else if (kind in KIND) rows = rows.filter(l => kindOf(l) === kind);
    const counts = (await leads.list(ctx.pool, { limit: 1 })).counts;
    return { total: rows.length, counts, list: rows.slice(0, Math.min(20, Number(limit) || 10)).map(leadLine) };
  },
  async lead(ctx, { number = '' } = {}) {
    const l = (await leads.list(ctx.pool, { limit: 500 })).leads.find(x => x.number === String(number).trim());
    return l ? { line: leadLine(l), address: [l.details.region, l.details.city, l.details.address].filter(Boolean).join(', '), delivery: l.details.delivery || '', note: l.note || '' } : { error: 'Заявка не найдена' };
  },
  async customers(ctx, { q = '' } = {}) {
    const list = await crm.customers(ctx.pool, { q });
    return { total: list.length, list: list.slice(0, 10).map(c => `${c.name || 'Без имени'}${c.phone ? ', ' + c.phone : ''} · заявок ${c.requests}, покупок ${c.bought} на ${rub(c.spent)} · последняя активность ${day(c.last)}`),
      returning: list.filter(c => c.bought > 1).length, withoutPurchase: list.filter(c => c.requests && !c.bought).length };
  },
  async catalog(ctx, { query = '' } = {}) {
    const list = await ai.products(ctx.effectivePricing, ctx.pool), found = ai.relevant(list, ai.norm(query), ctx.stock || {}, 6);
    return { found: found.length, nearestSizes: !!found.nearest, carpets: found.map(p => ai.productFacts(p, ctx.stock || {})) };
  },
  async health(ctx) {
    const list = await ai.products(ctx.effectivePricing, ctx.pool), stock = ctx.stock || {}, pricing = (await ctx.effectivePricing()).collections;
    const noPhoto = catalog.filter(p => !(p.photos || []).some(x => /^https?:/.test(x.src || ''))).length;
    const st = s => (stock[s.id] || {}).status;
    const collections = {};
    for (const p of list) collections[p.collection] = (collections[p.collection] || 0) + 1;
    return { products: catalog.length, onSale: list.length, withoutPrice: catalog.length - list.length, withoutSupplierPhoto: noPhoto,
      outOfStock: list.filter(p => st(p) === 'out').length, hidden: list.filter(p => st(p) === 'hidden').length,
      collectionsWithoutSpecs: [...new Set(list.filter(p => !p.specs || !p.specs.pile).map(p => p.collection))].slice(0, 30),
      hiddenCollections: Object.entries(pricing).filter(([, v]) => v.hidden).map(([k]) => k), biggestCollections: Object.entries(collections).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} — ${n}`) };
  },
  async prices(ctx, { collection = '' } = {}) {
    const c = (await ctx.effectivePricing()).collections, want = String(collection).trim().toUpperCase();
    const rows = Object.entries(c).filter(([k]) => !want || k.toUpperCase().includes(want));
    return { list: rows.slice(0, 40).map(([k, v]) => `${k} (${v.country || '—'}): ${rub(v.pricePerM2)} за м²${v.hidden ? ', скрыта' : ''}${v.sale ? ', распродажа' : ''}`), total: rows.length,
      rule: 'Цена размера = площадь × цена за м²; дорожки — за погонный метр. Меняет цены только владелец в кабинете (раздел «Цены за м²»).' };
  },
  async popular(ctx) {
    const ids = await crm.hits(ctx.pool), byId = new Map(catalog.map(p => [p.id, p]));
    return { note: 'Интерес покупателей за 60 дней: просмотры, избранное, корзина, вопросы.', list: ids.slice(0, 10).map(id => (byId.get(id) || { name: id }).name) };
  },
  margin(ctx, { cost = 0, price = 0, markupPct = 0, delivery = 0, feePct = 0, taxPct = 0 } = {}) {
    cost = Number(cost) || 0; delivery = Number(delivery) || 0;
    let sale = Number(price) || (cost ? Math.round(cost * (1 + (Number(markupPct) || 0) / 100)) : 0);
    if (!cost || !sale) return { error: 'Нужны закупочная цена (cost) и цена продажи (price) или наценка (markupPct)' };
    const fee = Math.round(sale * (Number(feePct) || 0) / 100), tax = Math.round(sale * (Number(taxPct) || 0) / 100), profit = sale - cost - delivery - fee - tax;
    const minPrice = Math.ceil((cost + delivery) / Math.max(0.01, 1 - ((Number(feePct) || 0) + (Number(taxPct) || 0)) / 100));
    return { sale: rub(sale), cost: rub(cost), delivery: rub(delivery), fee: rub(fee), tax: rub(tax), profit: rub(profit), marginPct: Math.round(profit / sale * 100) + '%', markupPct: Math.round((sale - cost) / cost * 100) + '%', breakEvenPrice: rub(minPrice), withDiscount10: rub(Math.round(sale * 0.9) - cost - delivery - Math.round(sale * 0.9 * ((Number(feePct) || 0) + (Number(taxPct) || 0)) / 100)) };
  },
  async set_status(ctx, { number = '', status = '', note = '' } = {}) {
    const l = (await leads.list(ctx.pool, { limit: 500 })).leads.find(x => x.number === String(number).trim());
    if (!l) return { error: 'Заявка не найдена' };
    if (!(status in STATUS)) return { error: 'Статус: new, in_work, done или canceled' };
    await savePending(ctx, { action: 'set_status', id: l.id, number: l.number, status, note: String(note || '').slice(0, 300) });
    return { preview: `${l.number}: «${STATUS[l.status]}» → «${STATUS[status]}»${note ? ', заметка: ' + note : ''}`, needsConfirmation: true };
  },
  // §7: check stock, hide or restore a rug — reading is free, the change waits for «да» (§12).
  async stock(ctx, { id = '', status = '' } = {}) {
    const pid = String(id || '').trim();
    if (!pid) return { error: 'Укажите артикул/ид товара' };
    const known = require('../data/catalog.json').some && (require('../data/catalog.json').some(x => x.id === pid) || String(pid).startsWith('own-'));
    if (!known) return { error: 'Товар не найден в каталоге' };
    const map = { 'скрыть': 'hidden', 'спрятать': 'hidden', 'убрать': 'hidden', 'спрятать с сайта': 'hidden', 'нет': 'out', 'нет в наличии': 'out', 'в наличии': 'in', 'показать': 'in', 'вернуть': 'in', 'под заказ': 'order' };
    if (!status) {
      const st = (ctx.stock && (ctx.stock[pid] || {})) || {};
      return { id: pid, status: st.status || 'нет данных', sizes: st.sizes || {} };
    }
    const norm = String(status).toLowerCase().trim();
    const target = map[norm] || (norm in { in: 1, out: 1, order: 1, hidden: 1 } ? norm : null);
    if (!target) return { error: 'Статус: в наличии, под заказ, нет, скрыть' };
    await savePending(ctx, { action: 'stock', id: pid, status: target });
    return { preview: `Товар ${pid}: статус → «${target}»`, needsConfirmation: true };
  },
  // Owner → developer or developer → owner, through the bot. The recipients come from the env, never from the text.
  async relay(ctx, { text = '' } = {}) {
    const msg = String(text || '').trim().slice(0, 3000);
    if (!msg) return { error: 'Пустое сообщение — что передать?' };
    const fromDev = isDeveloper(ctx.chatId), to = (fromDev ? owners() : developers()).filter(x => x !== String(ctx.chatId));
    if (!to.length) return { error: fromDev ? 'Id владельца не указан (TELEGRAM_CHAT_ID).' : 'Id разработчика сайта не указан (DEVELOPER_TELEGRAM_IDS в Vercel).' };
    const head = fromDev ? '✉️ Сообщение от разработчика сайта (через ИИ-ассистента):' : '✉️ Сообщение от владельца магазина (через ИИ-ассистента):';
    let sent = 0;
    for (const chat of to) {
      try {
        const r = await (ctx.fetch || fetch)(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN || ''}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chat, text: `${head}\n\n${msg}\n\nЧтобы ответить, напишите мне: «передай: …»`, disable_web_page_preview: true }), signal: AbortSignal.timeout(10000) });
        const d = await r.json().catch(() => ({})); if (r.ok && d.ok !== false) sent++;
      } catch {}
    }
    return sent ? { sent, to: fromDev ? 'владельцу' : 'разработчику сайта' } : { error: 'Telegram не принял сообщение (получатель ещё не писал боту /start?)' };
  }
};
const TOOL_HELP = `ИНСТРУМЕНТЫ (данные магазина, вызывай, когда нужны факты):
- sales {days} — заявки, заказы, выручка, средний чек, конверсия, каналы, топ ковров за период и сравнение с прошлым таким же периодом;
- leads {status: new|in_work|done|canceled|all, kind: order|ask|waitlist|consult|coop|callback|unpaid|all, limit} — список заявок CRM;
- lead {number} — одна заявка подробно;
- customers {q} — клиенты: поиск по имени/телефону, повторные покупатели;
- catalog {query} — ковры из каталога по запросу (размер, цвет, бюджет, коллекция, артикул) с ценами, наличием и характеристиками;
- health {} — качество каталога: без цены, без фото, нет в наличии, коллекции без характеристик;
- prices {collection} — цены за м² по коллекциям;
- popular {} — что больше всего смотрят и кладут в корзину;
- margin {cost, price | markupPct, delivery, feePct, taxPct} — расчёт прибыли, маржи, наценки, точки безубыточности;
- set_status {number, status, note} — сменить статус заявки (выполнится только после «да» владельца);
- stock {id, status} — наличие товара: без status — показать; status: в наличии|под заказ|нет|скрыть — изменить (только после «да» владельца);
- relay {text} — передать сообщение: от владельца — разработчику сайта, от разработчика — владельцу. Текст пиши от третьего лица, ясно и полностью («Консультант сообщает: …»).`;

const ASSORTMENT_HELP = `АССОРТИМЕНТ В TELEGRAM (эти команды бот выполняет сам, без тебя; подскажи их владельцу, если он спрашивает «как добавить коллекцию / поменять цену»):
- «новые коллекции» — что пришло от поставщика и ещё без цены;
- «покажи 1» или «покажи VIERE» — оригинальные фото моделей; затем «2, 5» или «все» — выбрать модели;
- дальше бот сам спросит цену за м², состав, плотность, высоту ворса и размеры, покажет итог и опубликует только после «да»;
- «цена VIERE 4800» — изменить цену за м²; «скрой VIERE» / «верни VIERE» — видимость коллекции; «ассортимент» — сводка.
Публикация, цена и видимость меняются только после подтверждения владельца. Закупочные цены не запрашиваются и не показываются.`;
const SYSTEM = `Ты — ИИ бизнес-менеджер интернет-магазина ковров «Kilim» и отвечаешь ВЛАДЕЛЬЦУ в Telegram. Ты совмещаешь компетенции: эксперт по коврам, руководитель продаж, e-commerce менеджер, бизнес- и дата-аналитик, CRM-менеджер, аналитик ценообразования, маркетолог, специалист по рекламе (Яндекс Директ, VK Реклама, Telegram Ads, Авито), SEO-специалист, копирайтер, SMM-менеджер, бренд-стратег, дизайнер интерьеров. Сам определяй, какая компетенция нужна.
Магазин: ковры из Ирана, Турции и Китая, ~1600 моделей и размеров, цена = площадь × цена за м²; продажи через сайт ${'kilim.site'}, Telegram (@carpets_manager — ИИ-консультант для покупателей) и Авито; доставка по Москве курьером, по России СДЭК; скидка 10% за покупку в течение суток или за два ковра.
${TOOL_HELP}
${ASSORTMENT_HELP}
ПРАВИЛА:
1. Факты (цифры, заявки, цены, наличие) — ТОЛЬКО из результатов инструментов. Чего нет в данных (себестоимость, рекламные расходы, трафик, конверсия сайта, конкуренты) — прямо скажи, что этих данных нет, и что нужно, чтобы посчитать. Отделяй факты от гипотез («Гипотеза: …»).
2. Отчёт: показатели → сравнение с прошлым периодом → проблемы → возможные причины → точки роста → конкретные шаги по приоритету.
3. Тексты (посты Telegram/VK, сценарии Reels, объявления, SEO title/description, описания коллекций, рассылки) пиши готовыми к копированию, в тоне бренда: тёплый, уверенный, без канцелярита и без выдуманных характеристик и скидок.
4. Ты НЕ меняешь цены, не даёшь скидки, не делаешь возвраты, не запускаешь рекламу и не публикуешь посты — готовишь и предлагаешь, решает владелец. Цены владелец меняет сам, простым текстом («по 4500 за квадрат») — это вне твоих инструментов. Твои изменения — только статус заявки (set_status) и наличие/скрытие товара (stock), каждое после «да» владельца.
5. Пиши по-русски, структурно и коротко: обычный текст Telegram без markdown (без **, #, таблиц), списки через «•». Сразу к делу, без вступлений и повторов. Не выводи внутренние идентификаторы, артикулы поставщика и закупочные цены, если владелец прямо не спросил.
6. Прибыль, маржу, наценку и безубыточность считай ТОЛЬКО инструментом margin (не в уме).
7. «Передай …», «скажи разработчику/консультанту …» — вызови relay и подтверди, что передал. Если владелец пишет о технической проблеме сайта или бота (не открывается, ошибка, не приходят заявки, не работает оплата/фото/фильтр) — сам передай её разработчику через relay и скажи об этом.
Формат ответа — только JSON: {"tool":"имя","args":{...}} чтобы получить данные, или {"answer":"текст владельцу"} когда готов ответ. Не больше 3 вызовов инструментов на вопрос.`;

async function savePending(ctx, v) { await ctx.pool.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES($1,$2,'owner-agent') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()", ['owner-pending:' + ctx.chatId, JSON.stringify({ ...v, at: Date.now() })]); }
async function takePending(ctx) {
  const row = (await ctx.pool.query('SELECT value FROM mirazh_settings WHERE key=$1', ['owner-pending:' + ctx.chatId])).rows[0];
  await ctx.pool.query('DELETE FROM mirazh_settings WHERE key=$1', ['owner-pending:' + ctx.chatId]);
  const v = row && row.value; return v && Date.now() - v.at < 15 * 60000 ? v : null;
}
const parse = t => { try { return JSON.parse(String(t || '').replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { const m = String(t || '').match(/\{[\s\S]*\}/); try { return m ? JSON.parse(m[0]) : null; } catch { return null; } } };

// ctx: { pool, effectivePricing, stock, chatId, fetch }; history: [{role,text}] of this owner chat
async function answer(text, history, ctx) {
  const q = String(text || '').trim().slice(0, 2000);
  if (/^(да|подтверждаю|подтвердить|ок|окей|выполняй|выполни|давай)[.!\s]*$/i.test(q)) {
    const pend = await takePending(ctx);
    if (pend && pend.action === 'stock') {
      const user = { id: 'telegram:' + ctx.chatId, username: 'Владелец (Telegram)' };
      const c = typeof ctx.pool.connect === 'function' ? await ctx.pool.connect() : ctx.pool;
      try {
        await c.query('BEGIN');
        const r = await require('./stock.cjs').setStock(c, user, { id: pend.id, status: pend.status });
        await c.query('COMMIT');
        return `Готово: ${pend.id} → «${pend.status}». Изменение записано в историю.`;
      } catch (e) { try { await c.query('ROLLBACK'); } catch {} return 'Не получилось изменить наличие: ' + (e.message || 'ошибка'); }
      finally { if (c.release) c.release(); }
    }
    if (pend && pend.action === 'set_status') {
      const user = { id: 'telegram:' + ctx.chatId, username: 'Владелец (Telegram)' };
      const c = typeof ctx.pool.connect === 'function' ? await ctx.pool.connect() : ctx.pool;
      try { await c.query('BEGIN'); const r = await leads.setStatus(c, user, { id: pend.id, status: pend.status, note: pend.note || undefined }); await c.query('COMMIT'); return `Готово: ${r.number} — «${STATUS[r.status]}». Изменение записано в историю.`; }
      catch (e) { try { await c.query('ROLLBACK'); } catch {} return 'Не получилось изменить статус: ' + (e.message || 'ошибка'); }
      finally { if (c.release) c.release(); }
    }
    if (/^да|подтвер/i.test(q)) return 'Нет действия, которое ждёт подтверждения (или прошло больше 15 минут). Напишите, что сделать.';
  }
  const model = G.chatModel();
  if (!model) return 'ИИ не подключён (нет GEMINI_API_KEY). Отчёты и заявки — в кабинете на сайте.';
  const contents = history.slice(-6).map(h => ({ role: h.role === 'user' ? 'user' : 'model', parts: [{ text: String(h.text).slice(0, 1500) }] }));
  contents.push({ role: 'user', parts: [{ text: `Сегодня ${new Date().toLocaleDateString('ru-RU')}. ${isDeveloper(ctx.chatId) ? 'ПИШЕТ РАЗРАБОТЧИК САЙТА (не владелец)' : 'ВОПРОС ВЛАДЕЛЬЦА'}: ${q}` }] });
  // The whole answer must fit the 60 s the server gives one Telegram update: each model call gets what is left (max 30 s),
  // a failed call is retried once while time remains.
  const deadline = Date.now() + 52000;
  const think = async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const left = deadline - Date.now(); if (left < 6000) break;
      try {
        const r = await G.post(model, { systemInstruction: { parts: [{ text: SYSTEM }] }, contents, generationConfig: G.config(model, { temperature: 0.3, maxOutputTokens: 1800, responseMimeType: 'application/json' }) }, ctx.fetch, Math.min(30000, left));
        if (!r.ok) continue;
        const d = await r.json(), c = d.candidates && d.candidates[0];
        return parse(c && (c.content.parts || []).map(x => x.text || '').join(''));
      } catch {}
    }
    throw new Error('timeout');
  };
  for (let step = 0; step < 4; step++) {
    let out;
    try { out = await think(); } catch { return 'Нейросеть сейчас отвечает слишком долго. Повторите вопрос через минуту — или откройте кабинет на сайте.'; }
    if (!out) return 'Не понял ответ нейросети. Переформулируйте вопрос, пожалуйста.';
    if (out.answer && !out.tool) return String(out.answer).replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+\s*/gm, '').slice(0, 3800);
    const fn = TOOLS[out.tool];
    let result;
    if (!fn || step === 3) result = { error: fn ? 'лимит вызовов — отвечай по имеющимся данным' : 'нет такого инструмента' };
    else { try { result = await fn(ctx, out.args || {}); } catch (e) { result = { error: 'инструмент не сработал: ' + (e.message || '') }; } }
    contents.push({ role: 'model', parts: [{ text: JSON.stringify({ tool: out.tool, args: out.args || {} }) }] });
    contents.push({ role: 'user', parts: [{ text: `РЕЗУЛЬТАТ ${out.tool}: ${JSON.stringify(result).slice(0, 6000)}` }] });
  }
  return 'Не успел собрать данные. Сузьте вопрос, например: «заявки за неделю» или «неоплаченные заказы».';
}
// §3/§7/§12: plain-language owner controls that run BEFORE the model — the price answer for new
// collections («по 4500 за квадрат», «AMIRAL 4500»), a direct price change, «новые коллекции»,
// «отменить цену NAME» (undo from the audit history). Returns null when the message is ordinary.
async function plainOwnerChecks(m, ctx) {
  const NC = require('./new-collections.cjs');
  const t = String(m && m.text || '').trim();
  if (!t) return null;
  const esc = x => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A price message: «по 4500 за квадрат», «цену 4500», «AMIRAL 4500» (a known name + a number).
  const priceish = /за\s*(?:квадрат|м²|кв\.?\s*м)/i.test(t) || /^\s*цен\w*/i.test(t) || /(?:установи|поставь|измени|смени)\s+цен\w*/i.test(t);
  if (/^отменить цену/i.test(t)) {
    const r = await NC.undoPrice(ctx, t.replace(/^отменить цену/i, '').trim());
    return r ? `Отменил: ${r.name} — ${r.restored ? 'предыдущая цена восстановлена' : 'запись о цене снята'}. Изменение в истории.` : 'Не нашёл изменений по этой коллекции.';
  }
  let pending = await NC.setting(ctx.pool, NC.K_PENDING);
  const namesOf = pend => (pend && pend.names) || [];
  const mentions = pend => namesOf(pend).some(nm => new RegExp(esc(nm), 'i').test(t));
  if (pending && pending.mode === 'pick') {
    if (!mentions(pending)) return null; // ordinary chatter while the question is open
    const r = await NC.applyPrice(ctx, t);
    if (r && r.error) return r.error;
    if (r && r.question) return r.question;
    if (r && r.text) return r.text;
    pending = null;
  }
  if (pending && namesOf(pending).length) {
    if (/^(?:отмен\S*|отбой|позже|не сейчас|стоп)[.!]*$/i.test(t)) {
      await NC.saveSetting(ctx.pool, NC.K_PENDING, null);
      return 'Хорошо, вопрос о цене отменён. Напишите «новые коллекции», когда будете готовы.';
    }
    if (mentions(pending) || priceish) {
      const r = await NC.applyPrice(ctx, t);
      if (r && r.error) return r.error;
      if (r && r.text) return r.text;
    }
    return null;
  }
  if ((priceish || mentions(pending)) && /\d{3,6}/.test(t)) {
    const r = await NC.applyPrice(ctx, t);
    if (r && r.error) return r.error;
    if (r && r.question) return r.question;
    if (r && r.text) return r.text;
    return 'Для какой коллекции установить цену? Напишите, например: «AMIRAL 4500».';
  }
  if (/нов[а-яё]*\s+коллекц/i.test(t)) {
    const list = require('../data/catalog.json'); // RAW: a new collection has no price yet
    const d = await NC.detect(ctx.pool, list);
    if (d.seeded) return 'Записал текущие коллекции как базовые — старые уведомления не приходят. Новых нет.';
    return d.added.length
      ? 'Новые коллекции:\n' + d.added.map(c => `\u2022 ${c.name} — ${c.count} моделей, ${c.supplier || 'поставщик'}${c.country ? ', ' + c.country : ''}`).join('\n') +
        '\nЧтобы добавить: напишите «по 4500 за квадрат» или построчно «AMIRAL 4500, GRAZIA 5200». Либо «не добавлять».'
      : 'Новых коллекций сейчас нет.';
  }
  if (/^(?:не добавлять|не добавляй)[.!]*$/i.test(t)) {
    const list = require('../data/catalog.json');
    const d = await NC.detect(ctx.pool, list);
    if (!d.added.length) return 'Сейчас и так нет новых коллекций.';
    const decisions = (await NC.setting(ctx.pool, NC.K_DECISIONS)) || {};
    for (const c of d.added) decisions[c.name] = { action: 'rejected', at: new Date().toISOString() };
    await NC.saveSetting(ctx.pool, NC.K_DECISIONS, decisions);
    await NC.saveSetting(ctx.pool, NC.K_BASE, [...new Set([...((await NC.setting(ctx.pool, NC.K_BASE)) || []), ...d.added.map(c => c.name)])].sort());
    return 'Хорошо, не добавляем: ' + d.added.map(c => c.name).join(', ') + '. Запомнил.';
  }
  return null;
}
async function handle(m, ctx) {
  const plain = await plainOwnerChecks(m, ctx);
  if (plain !== null) return plain;
  const chatKey = 'owner:' + ctx.chatId, chat = await ai.loadChat(ctx.pool, chatKey);
  const reply = await answer(m.text, chat.history, ctx);
  await ai.saveChat(ctx.pool, chat, [{ role: 'user', text: m.text }, { role: 'model', text: reply }]);
  return reply;
}
module.exports = { isOwner, isDeveloper, owners, developers, answer, handle, TOOLS, SYSTEM, ASSORTMENT_HELP };
