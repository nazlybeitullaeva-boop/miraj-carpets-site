'use strict';
// Адреса владельца и обработка ошибок Telegram.
const test = require('node:test'), assert = require('node:assert');
const N = require('../lib/notify.cjs');

test('адреса владельца: основной, резервные и без разработчиков', () => {
  const env = { TELEGRAM_CHAT_ID: '111', OWNER_TELEGRAM_IDS: '222 333,111', DEVELOPER_TELEGRAM_IDS: '999' };
  assert.deepEqual(N.ownerChatIds(env), ['111', '222', '333']);
  assert.equal(N.ownerChatId(env), '111');
  assert.deepEqual(N.ownerChatIds({ TELEGRAM_CHAT_ID: '@kemal', OWNER_TELEGRAM_IDS: '222' }), ['222'], 'ник вместо id не используем');
});

test('чат покупателя исключён всегда, даже если это единственный адрес', async () => {
  process.env.TELEGRAM_BOT_TOKEN = '123:' + 'E'.repeat(35);
  try {
    const r = await N.sendOwnerTelegram('x', { targets: ['555'], excludeChatId: '555', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'owner-chat-equals-buyer-chat');
  } finally { delete process.env.TELEGRAM_BOT_TOKEN; }
});
