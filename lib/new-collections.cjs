'use strict';
// §2/§3/§13 New supplier collections:
//  · §13 — the FIRST check records today's collections as the baseline: old collections never
//    notify. Added / rejected / deferred decisions are remembered in mirazh_settings; a deferred
//    batch re-notifies at most once a day, a decided one never again. No technical «sync ok»
//    notices — only genuinely new collections.
//  · §2 — ONE compact Kemal DM for the whole batch: name, supplier, country, model count, the
//    original photo of the first model, a link, and five buttons (Посмотреть / Добавить всю /
//    Выбрать отдельные / Не добавлять / Решить позже).
//  · §3 — after «Добавить»/«Выбрать» the owner is ALWAYS asked «Какую цену за квадратный метр
//    устанавливаем?» — «по 4500 за квадрат» or per-collection «AMIRAL 4500, GRAZIA 5200».
//    The price is written through the same pricing table the cabinet uses, audited (§12 history)
//    and only reported as «Опубликовано» after the collection actually appears in the live
//    pricing (§4–§6 auto-publish + verify).
const { randomUUID } = require('node:crypto');

const K_BASE = 'collections-baseline';
const K_DECISIONS = 'collections-decisions';
const K_PENDING = 'collection-price-pending';

async function setting(p, key) {
  const r = await p.query('SELECT value FROM mirazh_settings WHERE key=$1', [key]);
  return r.rows[0] ? r.rows[0].value : null;
}
async function saveSetting(p, key, value, by = 'new-collections') {
  await p.query('INSERT INTO mirazh_settings(key,value,updated_by) VALUES($1,$2,$3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()',
    [key, JSON.stringify(value), by]);
}

// Products (ai.products rows) grouped into collections with the facts §2 asks for.
function group(list) {
  const by = new Map();
  for (const p of list || []) {
    const name = String(p.collection || '').trim();
    if (!name) continue;
    const c = by.get(name) || { name, supplier: String(p.supplier || '').replace(/^www\./, ''), country: String(p.country || ''), count: 0, photo: '', productId: p.id, sourceUrl: p.sourceUrl || '' };
    c.count++;
    if (!c.photo) {
      const src = (p.photos || []).map(x => x && x.src).find(s => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(s || ''));
      if (src) { c.photo = src; c.productId = p.id; c.sourceUrl = p.sourceUrl || c.sourceUrl; }
    }
    by.set(name, c);
  }
  return by;
}

// Detect what is new since the baseline. First run: seed the baseline, notify nothing (§13).
async function detect(p, list) {
  const current = group(list);
  const baseline = await setting(p, K_BASE);
  if (!baseline) {
    await saveSetting(p, K_BASE, [...current.keys()].sort());
    return { seeded: true, added: [], current };
  }
  const base = new Set(baseline);
  const decisions = (await setting(p, K_DECISIONS)) || {};
  const added = [...current.values()]
    .filter(c => !base.has(c.name) && !decisions[c.name])
    .sort((a, b) => a.name.localeCompare(b.name));
  return { seeded: false, added, current };
}

function batchText(added, today) {
  const lines = added.map((c, i) =>
    `${i + 1} ${c.name} · ${c.supplier || 'поставщик'}${c.country ? ' · ' + c.country : ''} · ${c.count} моделей${c.sourceUrl ? '\n   ' + c.sourceUrl : ''}`);
  return `Новые коллекции после загрузки (${today}):\n${lines.join('\n')}\n\nЧто делаем? «Добавить всю» — я сразу спрошу цену за м² (§3). «Выбрать отдельные» — напишете, какие.`;
}
// §2: five buttons — Посмотреть is a URL button (supplier page), the rest are admin callbacks (§12).
function buttons(batchId) {
  return {
    inline_keyboard: [
      [{ text: 'Посмотреть', url: 'https://kovry-opt.ru/' }],
      [
        { text: 'Добавить всю', callback_data: `coll:add_all:${batchId}` },
        { text: 'Выбрать отдельные', callback_data: `coll:pick:${batchId}` }
      ],
      [
        { text: 'Не добавлять', callback_data: `coll:reject:${batchId}` },
        { text: 'Решить позже', callback_data: `coll:later:${batchId}` }
      ]
    ]
  };
}

// Daily check (cron): detect → batch-notify once a day until decided (§13).
async function run(p, list, { notify, siteUrl = '', fetchImpl, today = '' } = {}) {
  const d = await detect(p, list);
  if (d.seeded) return { seeded: true, notified: 0 };
  if (!d.added.length) return { seeded: false, notified: 0, added: 0 };
  today = today || new Date().toISOString().slice(0, 10);
  const pending = (await setting(p, K_PENDING)) || null;
  // An open price question means the batch is already being processed — no second ping.
  if (pending && pending.names && pending.names.some(n => d.added.some(c => c.name === n))) {
    return { seeded: false, notified: 0, added: d.added.length, pending: true };
  }
  // callback_data is limited to 64 bytes — the batch is stored in settings under a short id.
  const batchId = 'b' + randomUUID().replace(/-/g, '').slice(0, 8);
  await saveSetting(p, 'collection-batch:' + batchId, d.added.map(c => c.name));
  const photo = d.added[0] && d.added[0].photo
    ? String(siteUrl || process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '') + '/api/product?img=' + encodeURIComponent(d.added[0].photo)
    : '';
  await notify(p, {
    key: `new-coll:${today}:${d.added.map(c => c.name).sort().join(',')}`,
    category: 'system',
    severity: 'warning',
    title: `Новые коллекции: ${d.added.length}`,
    body: batchText(d.added, today),
    photo: photo || null,
    replyMarkup: buttons(batchId.slice(0, 40))
  });
  try { await require('./notify.cjs').deliver(p, { fetchImpl: fetchImpl || globalThis.fetch }); } catch {}
  return { seeded: false, notified: 1, added: d.added.length, batchId };
}

async function batchNames(p, batchId) {
  const names = await setting(p, 'collection-batch:' + String(batchId || '').slice(0, 20));
  return Array.isArray(names) ? names : [];
}

// §12: buttons are admin controls — the caller (telegram.cjs) has already verified the chat id
// against isOwner(); this only interprets the decision.
async function handleCallback(ctx, data, { fetchImpl } = {}) {
  const p = ctx.pool;
  const m = /^coll:(add_all|pick|reject|later|view):(.*)$/.exec(String(data || ''));
  if (!m) return 'Неизвестная кнопка.';
  const [, action, batchId] = m;
  const names = await batchNames(p, batchId);
  const decisions = (await setting(p, K_DECISIONS)) || {};
  const now = new Date().toISOString();
  if (action === 'view') return names.length ? 'Коллекции: ' + names.join(', ') : 'Новых коллекций сейчас нет.';
  if (action === 'reject') {
    for (const n of names) decisions[n] = { action: 'rejected', at: now };
    await saveSetting(p, K_DECISIONS, decisions);
    await saveSetting(p, K_BASE, [...new Set([...((await setting(p, K_BASE)) || []), ...names])].sort());
    return `Не добавляем: ${names.join(', ')}. Запомнил.`;
  }
  if (action === 'later') {
    for (const n of names) decisions[n] = { action: 'deferred', at: now };
    await saveSetting(p, K_DECISIONS, decisions);
    return 'Хорошо, напомню завтра.';
  }
  // add_all / pick → §3: the price question is mandatory, always.
  await saveSetting(p, K_PENDING, { names, mode: action === 'pick' ? 'pick' : 'all', batchId, at: now });
  const q = action === 'pick'
    ? 'Какие коллекции добавляем? Напишите названия через запятую (или номера из сообщения), а потом я спрошу цену за квадратный метр.'
    : 'Какую цену за квадратный метр устанавливаем? Например: «по 4500 за квадрат» или построчно «AMIRAL 4500, GRAZIA 5200».';
  try { await require('./notify.cjs').sendOwnerTelegram(q, { fetchImpl: fetchImpl || globalThis.fetch }); } catch {}
  return action === 'pick' ? 'Напишите, какие коллекции добавляем.' : 'Спрошу цену за м².';
}

// §3 + §4–§6: the owner's plain-text price answer → pricing rows, audit, live verification.
// Works for an open question (new collections) AND for a direct §7 instruction («цену AMIRAL 4500»).
// «по 4500 за квадрат» / «4500» → all target collections; «AMIRAL 4500, GRAZIA 5200» → per name.
async function applyPrice(ctx, text) {
  const p = ctx.pool;
  const pending = await setting(p, K_PENDING);
  const esc = x => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let names = null, mode = 'all';
  if (pending && pending.names && pending.names.length) {
    names = pending.names; mode = pending.mode || 'all';
  } else {
    // §7 direct instruction: resolve the collection from the RAW catalog (may be unpriced yet).
    names = [...group(require('../data/catalog.json')).keys()].filter(n => new RegExp(esc(n), 'i').test(String(text)));
    if (!names.length) return null;
  }
  if (mode === 'pick') {
    const asked = names.filter(n => new RegExp(esc(n), 'i').test(String(text)));
    if (!asked.length) return { error: `Не нашёл в ответе ни одной из: ${names.join(', ')}. Напишите названия через запятую.` };
    names = asked;
    if (pending) { pending.mode = 'all'; pending.names = names; await saveSetting(p, K_PENDING, pending); }
    return { question: `Для ${names.join(', ')}: какую цену за квадратный метр устанавливаем? Например «по 4500 за квадрат» или построчно «AMIRAL 4500».` };
  }
  // Parse: a bare number applies to every target collection; «NAME number» lines apply per name.
  const pairs = [];
  for (const chunk of String(text).split(/[,;\n]+/)) {
    const n = chunk.match(/(\d[\d\s]{2,8})\s*(?:₽|руб)?\s*(?:за\s*)?(?:квадрат\w*|м²|м2|кв)?/i);
    if (!n) continue;
    const price = Number(n[1].replace(/\s/g, ''));
    if (!Number.isFinite(price)) continue;
    const owner = names.find(nm => new RegExp(esc(nm), 'i').test(chunk));
    pairs.push({ name: owner || null, price });
  }
  const fallback = (String(text).match(/(\d[\d\s]{2,8})/) || [])[1];
  const globalPrice = fallback ? Number(fallback.replace(/\s/g, '')) : null;
  const plan = new Map();
  for (const nm of names) {
    const hit = pairs.find(x => x.name === nm);
    const price = hit ? hit.price : (pairs.length && !pairs.some(x => x.name) ? pairs[0].price : globalPrice);
    if (price && price >= 100 && price <= 1000000) plan.set(nm, Math.round(price));
  }
  if (!plan.size) return { error: 'Не разобрал цену. Напишите числом, например: «по 4500 за квадрат» — или построчно «AMIRAL 4500, GRAZIA 5200».' };
  // Write through the same pricing table the cabinet uses (additive settings row + audit, §12).
  const row = (await p.query("SELECT value FROM mirazh_settings WHERE key='pricing'")).rows[0];
  const all = { ...(row && row.value || {}) };
  const applied = [];
  for (const [nm, price] of plan) {
    const key = Object.keys(all).find(k => k.toUpperCase() === nm.toUpperCase()) || nm.toUpperCase();
    const before = all[key] || null;
    const country = (before && before.country) || undefined;
    all[key] = { ...(before || {}), pricePerM2: price, hidden: false, sale: before ? !!before.sale : false, ...(country ? { country } : {}) };
    await p.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)',
      [randomUUID(), 'owner-telegram', 'pricing', key, JSON.stringify(before), JSON.stringify(all[key])]);
    applied.push({ name: key, price });
  }
  await p.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('pricing',$1,'owner-telegram') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by='owner-telegram',updated_at=now()", [JSON.stringify(all)]);
  // §4–§6: verify the live pricing actually contains the new price BEFORE reporting success.
  const live = await require('../api/catalog.js').effectivePricing(p);
  const verified = applied.filter(a => {
    const k = Object.keys(live.collections || {}).find(x => x.toUpperCase() === a.name.toUpperCase());
    return k && Number(live.collections[k].pricePerM2) === a.price && !live.collections[k].hidden;
  });
  if (verified.length !== applied.length) {
    return { error: 'Цена записана, но в живом прайсе не подтвердилась — проверьте кабинет, пожалуйста. Записано: ' + applied.map(a => `${a.name} ${a.price}`).join(', ') };
  }
  // Remember: decided + in the baseline → never reported as «new» again (§13).
  const decisions = (await setting(p, K_DECISIONS)) || {};
  for (const a of applied) decisions[a.name] = { action: 'added', at: new Date().toISOString(), price: a.price };
  await saveSetting(p, K_DECISIONS, decisions);
  await saveSetting(p, K_BASE, [...new Set([...((await setting(p, K_BASE)) || []), ...applied.map(a => a.name)])].sort());
  if (pending) await saveSetting(p, K_PENDING, null);
  return { applied, text: 'Опубликовано:\n' + applied.map(a => `\u2022 ${a.name} — ${a.price.toLocaleString('ru-RU')} ₽/м²`).join('\n') + '\nКовры уже видны на сайте с этой ценой. Если цена не подошла — напишите «отменить цену NAME», я верну предыдущую.' };
}

// §12 undo: revert the last pricing change of a collection from the audit history.
async function undoPrice(ctx, name) {
  const p = ctx.pool;
  const rows = (await p.query("SELECT before_content, after_content FROM mirazh_audit WHERE action='pricing' AND upper(product_id)=upper($1) ORDER BY created_at DESC LIMIT 5", [String(name || '').trim()])).rows;
  const revert = rows.find(r => r.before_content != null);
  const target = rows[0];
  if (!target) return null;
  const row = (await p.query("SELECT value FROM mirazh_settings WHERE key='pricing'")).rows[0];
  const all = { ...(row && row.value || {}) };
  const key = Object.keys(all).find(k => k.toUpperCase() === String(name).toUpperCase()) || String(name).toUpperCase();
  const before = revert ? revert.before_content : null;
  if (before) all[key] = before; else delete all[key];
  await p.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('pricing',$1,'owner-telegram') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by='owner-telegram',updated_at=now()", [JSON.stringify(all)]);
  await p.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)',
    [randomUUID(), 'owner-telegram', 'pricing-undo', key, JSON.stringify(target.after_content), JSON.stringify(before)]);
  return { name: key, restored: !!before };
}

module.exports = { run, detect, handleCallback, applyPrice, undoPrice, setting, saveSetting, group, K_BASE, K_DECISIONS, K_PENDING };
