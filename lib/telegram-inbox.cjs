'use strict';

const {randomUUID} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');

function quietPeriod(message) {
  if (message.media_group_id) return 2100;
  if (message.photo?.length || message.document) return 1500;
  const length = String(message.text || message.caption || '').trim().length;
  return length < 45 ? 1350 : length < 140 ? 950 : 650;
}

async function enqueue(pool, key, update, message) {
  const identity = update.update_id ?? message.message_id ?? randomUUID();
  await pool.query(
    'INSERT INTO mirazh_tg_inbox(id,chat_key,payload) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING',
    [key + ':' + identity, key, JSON.stringify(message)]
  );
}

async function drain(pool, key, work, options = {}) {
  const holder = randomUUID();
  const wait = options.wait ?? (process.env.NODE_ENV === 'test' ? 0 : null);
  const started = Date.now();
  const pending = async () => (await pool.query(
    'SELECT id, payload, received_at FROM mirazh_tg_inbox WHERE chat_key=$1 AND delivered=false ORDER BY seq LIMIT 12',
    [key]
  )).rows;
  let rows = await pending();
  if (!rows.length) return;
  for (;;) {
    const latest = rows.at(-1);
    const quiet = wait ?? quietPeriod(latest.payload);
    const remaining = Math.min(2900 - (Date.now() - started), quiet - (Date.now() - new Date(latest.received_at).getTime()));
    if (remaining <= 0) break;
    await delay(remaining);
    rows = await pending();
    if (!rows.length) return;
  }
  await pool.query('DELETE FROM mirazh_tg_chat_lock WHERE chat_key=$1 AND expires_at < $2',[key,new Date()]);
  const lock = await pool.query(
    'INSERT INTO mirazh_tg_chat_lock(chat_key,holder,expires_at) VALUES($1,$2,$3) ON CONFLICT (chat_key) DO NOTHING RETURNING holder',
    [key,holder,new Date(Date.now()+65000)]
  );
  if (lock.rows[0]?.holder !== holder) throw Object.assign(new Error('telegram-chat-busy'),{retryable:true});
  try {
    rows = await pending();
    if (!rows.length) return;
    rows.sort((a,b)=>(a.payload.message_id||0)-(b.payload.message_id||0));
    // Stop at the next command boundary. Ordinary captions and text stay together.
    const marker = m => /^\//.test(m.text || '');
    const boundary = rows.slice(1).findIndex(row=>marker(row.payload));
    const batch = rows.slice(0, marker(rows[0].payload) ? 1 : boundary === -1 ? rows.length : boundary+1);
    await work(batch.map(row=>row.payload));
    for (const row of batch) await pool.query("UPDATE mirazh_tg_inbox SET delivered=true,payload='{}' WHERE id=$1",[row.id]);
    if ((await pending()).length) throw Object.assign(new Error('telegram-chat-pending'),{retryable:true});
    await pool.query('DELETE FROM mirazh_tg_inbox WHERE received_at < $1',[new Date(Date.now()-7*86400000)]);
  } finally {
    await pool.query('DELETE FROM mirazh_tg_chat_lock WHERE chat_key=$1 AND holder=$2',[key,holder]);
  }
}

module.exports={quietPeriod, enqueue, drain};
