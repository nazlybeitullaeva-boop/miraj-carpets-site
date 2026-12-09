'use strict';
// Smart Restock: «сообщите, когда появится».
//
// - Подписка принимается по телефону ИЛИ через Telegram (одного контакта достаточно).
// - Ссылка-приглашение в бота содержит одноразовый код: второй раз по ней ничего не подтвердить,
//   а в базе лежит только хеш кода (утечка базы не даёт подписаться за покупателя).
// - Уведомление отправляется один раз на товар: после отправки подписка переходит в notified,
//   повторно тот же товар человеку не пишем (антиспам), и не чаще одного раза в 7 дней.
// - Владелец видит список ожидающих в CRM («Ожидают поступления») и получает уведомление,
//   когда товар вернулся в наличие.
const { randomUUID, createHash } = require('node:crypto');
const SITE = (process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
const ANTI_SPAM_DAYS = 7;
const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = v => createHash('sha256').update(String(v)).digest('hex');
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

// Телефон: только цифры, 10–15 знаков (как в остальных формах сайта).
function phone(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') return '+7' + d.slice(1);
  if (d.length === 11 && d[0] === '7') return '+7' + d.slice(1);
  if (d.length === 10) return '+7' + d;
  return null;
}

// Куда отправим уведомление и как это проверить.
function validate(body = {}) {
  const productId = clean(body.productId, 120);
  if (!productId) throw fail(400, 'Не указан товар');
  const tg = body.telegramChat ? clean(body.telegramChat, 40) : '';
  const tel = phone(body.phone);
  if (!tg && !tel) throw fail(400, 'Оставьте телефон или напишите боту в Telegram — без контакта мы не сможем сообщить');
  return {
    productId,
    sizeLabel: body.size ? clean(body.size, 60) : null,
    contactType: tel ? 'phone' : 'telegram',
    telegramChat: tg || null,
    phone: tel,
    name: body.name ? clean(body.name, 80) : null
  };
}

// Одноразовая ссылка на бота: start payload `r_<code>` (Telegram разрешает [A-Za-z0-9_-], до 64 знаков).
function startPayload(code) { return 'r_' + String(code); }
function parseStartPayload(payload) {
  const m = String(payload || '').match(/^r_([A-Za-z0-9_-]{16,64})$/);
  return m ? m[1] : null;
}

// Публичное имя бота магазина (не секрет) — чтобы ссылка подтверждения работала сразу после установки.
const BOT = (process.env.TELEGRAM_BOT_USERNAME || 'carpets_manager_bot').replace(/^@/, '');
async function subscribe(p, body, { notify, botUsername } = {}) {
  const data = validate(body);
  const code = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 8);
  const id = randomUUID();
  // Одна активная подписка на человека и товар: повторная заявка обновляет контакт, а не плодит дубли.
  const existing = data.phone
    ? (await p.query("SELECT id FROM mirazh_restock_subs WHERE product_id=$1 AND phone=$2 AND state IN ('awaiting_confirm','active')", [data.productId, data.phone])).rows[0]
    : (await p.query("SELECT id FROM mirazh_restock_subs WHERE product_id=$1 AND telegram_chat=$2 AND state IN ('awaiting_confirm','active')", [data.productId, data.telegramChat])).rows[0];
  if (existing) {
    await p.query('UPDATE mirazh_restock_subs SET size_label=COALESCE($2,size_label), name=COALESCE($3,name), token_hash=$4 WHERE id=$1',
      [existing.id, data.sizeLabel, data.name, hash(code)]);
  } else {
    await p.query(
      `INSERT INTO mirazh_restock_subs(id,product_id,size_label,contact_type,telegram_chat,phone,name,token_hash,state)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, data.productId, data.sizeLabel, data.contactType, data.telegramChat, data.phone, data.name, hash(code),
        data.contactType === 'telegram' ? 'active' : 'awaiting_confirm']
    );
  }
  const id_ = existing ? existing.id : id;
  if (notify) {
    await notify({
      key: 'restock:' + id_, category: 'lead', severity: 'info',
      title: 'Подписка «сообщить, когда появится»',
      body: [data.productId, data.sizeLabel, data.name, data.phone, data.telegramChat ? 'Telegram: ' + data.telegramChat : ''].filter(Boolean).join(' · ')
    }).catch(() => {});
  }
  const link = `https://t.me/${String(botUsername || BOT).replace(/^@/, '')}?start=${startPayload(code)}`;
  return {
    id: id_, state: data.contactType === 'telegram' ? 'active' : 'awaiting_confirm',
    // Телефонному подписчику бот присылает подтверждение: клиент нажимает Start — и мы можем писать ему в Telegram.
    needsTelegramConfirm: data.contactType === 'phone',
    telegramLink: data.contactType === 'phone' ? link : null,
    message: data.contactType === 'phone'
      ? 'Записали. Как только товар появится, менеджер позвонит. Хотите получить сообщение в Telegram — нажмите кнопку ниже.'
      : 'Записали. Напишем здесь, как только товар появится.'
  };
}

// Покупатель нажал Start по одноразовой ссылке.
async function confirm(p, code, chatId) {
  const token = hash(String(code || ''));
  const row = (await p.query("SELECT * FROM mirazh_restock_subs WHERE token_hash=$1 AND state IN ('awaiting_confirm','active')", [token])).rows[0];
  if (!row) return { ok: false, reason: 'not-found' };
  if (!chatId) return { ok: false, reason: 'no-chat' };
  await p.query("UPDATE mirazh_restock_subs SET state='active', contact_type='telegram', telegram_chat=$2, confirmed_at=now() WHERE id=$1", [row.id, String(chatId)]);
  // Код одноразовый: после подтверждения он больше не действует (хеш стирается).
  await p.query("UPDATE mirazh_restock_subs SET token_hash=$2 WHERE id=$1", [row.id, hash('used:' + randomUUID())]);
  return { ok: true, productId: row.product_id, size: row.size_label };
}

async function cancel(p, { id, telegramChat, phone } = {}) {
  const tel = phone ? require('./restock.cjs').phone(phone) : null;
  const r = await p.query(
    "UPDATE mirazh_restock_subs SET state='cancelled' WHERE (($1::text IS NOT NULL AND id=$1) OR ($2::text IS NOT NULL AND telegram_chat=$2) OR ($3::text IS NOT NULL AND phone=$3)) AND state IN ('awaiting_confirm','active') RETURNING id",
    [id || null, telegramChat ? String(telegramChat) : null, tel]
  );
  return { cancelled: r.rowCount || 0 };
}

async function list(p, { state = 'waiting', limit = 200 } = {}) {
  const rows = state === 'waiting'
    ? (await p.query("SELECT * FROM mirazh_restock_subs WHERE state IN ('awaiting_confirm','active') ORDER BY created_at DESC LIMIT $1", [limit])).rows
    : (await p.query('SELECT * FROM mirazh_restock_subs ORDER BY created_at DESC LIMIT $1', [limit])).rows;
  return rows.map(r => ({
    id: r.id, productId: r.product_id, size: r.size_label, contactType: r.contact_type,
    telegramChat: r.telegram_chat, phone: r.phone, name: r.name, state: r.state,
    createdAt: r.created_at, confirmedAt: r.confirmed_at, notifiedAt: r.notified_at
  }));
}

// Товар снова в наличии: пишем подписчикам один раз, с антиспамом по времени.
async function notifyRestocked(p, { productId, size, name, url, send, notify, now = new Date() } = {}) {
  const rows = (await p.query("SELECT * FROM mirazh_restock_subs WHERE product_id=$1 AND state IN ('active','awaiting_confirm')", [productId])).rows
    .filter(r => !size || !r.size_label || r.size_label === size);
  const sent = [];
  for (const r of rows) {
    if (r.notified_at && (now - new Date(r.notified_at)) < ANTI_SPAM_DAYS * 86400e3) continue;
    if (r.contact_type === 'telegram' && r.telegram_chat && send) {
      try {
        await send(r.telegram_chat, `Хорошие новости! Снова в наличии: ${name || productId}${r.size_label ? ', ' + r.size_label : ''}.\n${url || ''}\nОтветьте здесь, если хотите заказать.`);
        sent.push({ id: r.id, via: 'telegram' });
      } catch { /* повторим при следующей синхронизации, подписка остаётся активной */ continue; }
    } else if (notify) {
      await notify({ key: 'restock-ready:' + r.id + ':' + (r.notified_at || 'first'), category: 'lead', severity: 'warning',
        title: 'Товар снова в наличии — позвоните покупателю',
        body: `${name || productId}${r.size_label ? ', ' + r.size_label : ''}\nЖдёт: ${[r.name, r.phone].filter(Boolean).join(', ') || 'покупатель'}` }).catch(() => {});
      sent.push({ id: r.id, via: 'owner' });
    }
    await p.query("UPDATE mirazh_restock_subs SET state='notified', notified_at=now() WHERE id=$1", [r.id]);
  }
  return { total: rows.length, sent };
}

module.exports = { subscribe, confirm, cancel, list, notifyRestocked, validate, phone, parseStartPayload, startPayload, ANTI_SPAM_DAYS, SITE, BOT };
