'use strict';
// "Tell me when it is back in stock": when a carpet someone waits for becomes available again
// (owner changed the status, or the daily supplier sync brought it back), Kemal gets a notification
// with the buyer's contacts, and buyers who subscribed in Telegram get a message from the bot.
const catalog = require('../data/catalog.json');
const byId = new Map(catalog.map(p => [p.id, p]));
const STOCK = { in: 'В наличии', order: 'Под заказ', out: 'Нет в наличии' };
const SITE = (process.env.SITE_URL || 'https://uzor-doma.vercel.app').replace(/\/$/, '');

function base(id, manual) {
  if (manual && manual[id]) return manual[id];
  return byId.get(id) || byId.get(String(id).replace(/-[a-z%0-9]+$/i, '')) || null;
}
// Status of the size the buyer waits for (or of any size when none was chosen), owner's override first.
function available(item, stock, manual) {
  const p = base(item.id, manual); if (!p) return false;
  const st = stock[item.id] || stock[p.id] || {};
  if (st.status === 'hidden') return false;
  const sizes = item.size ? p.sizes.filter(s => s.label === item.size) : p.sizes;
  return sizes.some(s => !/Нет в наличии/.test(STOCK[(st.sizes || {})[s.label]] || STOCK[st.status] || s.stockStatus || ''));
}
async function check(p, { notify, send } = {}) {
  const get = async k => (await p.query('SELECT value FROM mirazh_settings WHERE key=$1', [k])).rows[0]?.value || {};
  const [stock, manual] = await Promise.all([get('stock'), get('manual')]);
  const waiting = (await p.query("SELECT * FROM mirazh_leads WHERE kind='consult' AND status='new' ORDER BY created_at LIMIT 500")).rows.filter(l => l.details && l.details.sub === 'waitlist');
  let done = 0;
  for (const l of waiting) {
    const items = (l.details.items || []).filter(i => available(i, stock, manual));
    if (!items.length) continue;
    const what = items.map(i => `${i.name}${i.size ? ', ' + i.size : ''}`).join('; ');
    await p.query("UPDATE mirazh_leads SET status='in_work', note=COALESCE(note,'') || $2, handled_by='система', updated_at=now() WHERE id=$1", [l.id, (l.note ? '\n' : '') + 'Появился в наличии — сообщите покупателю.']);
    if (notify) await notify({ key: 'back:' + l.id, category: 'lead', severity: 'warning', title: `Появился в наличии · ${l.number}`,
      body: `${what}\nЖдёт: ${[l.name, l.phone, l.email, l.details.telegramUser ? '@' + l.details.telegramUser : ''].filter(Boolean).join(', ') || 'покупатель из Telegram'}${l.details.telegramChat ? '\nПокупателю отправлено сообщение в Telegram.' : '\nПозвоните или напишите покупателю.'}` });
    if (send && l.details.telegramChat) {
      await send(l.details.telegramChat, `Хорошие новости! Снова в наличии: ${what}.\n${SITE}/?product=${encodeURIComponent(items[0].id)}\nЧтобы заказать, ответьте здесь — оформим заказ прямо в этом чате.`);
    }
    done++;
  }
  return { checked: waiting.length, available: done };
}
module.exports = { check, available };
