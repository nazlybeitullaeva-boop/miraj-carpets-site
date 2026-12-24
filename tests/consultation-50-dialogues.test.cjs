'use strict';
// Offline multi-turn consultation regression: 50 isolated buyers, three turns each.
// This checks deterministic state/memory/catalog behaviour, not LLM quality or production Telegram delivery.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const ai = require('../lib/ai.cjs');

test('50 distinct multi-step consultations retain buyer-specific requirements and respond on every turn', async () => {
  delete process.env.GEMINI_API_KEY;
  const { Pool } = newDb().adapters.createPg();
  const pool = new Pool();
  await pool.query(require('../lib/schema.cjs'));
  const ctx = {
    pool, channel: 'site',
    effectivePricing: async () => require('../data/pricing.json'),
    stock: {}, contacts: {}, limit: async () => {}
  };
  const palettes = ['бежевый', 'серый', 'синий', 'зелёный', 'коричневый'];
  const rooms = ['гостиную', 'спальню', 'детскую', 'кабинет', 'прихожую'];
  const issues = [
    ['Есть кошка', 'pets'], ['Есть собака', 'pets'], ['Нужен простой уход', null],
    ['В доме маленький ребёнок', 'children'], ['Хочу короткий ворс', null]
  ];
  const failures = [];
  const responseTimes = [];
  try {
    const conversations = Array.from({ length: 50 }, (_, i) => {
      const color = palettes[i % palettes.length];
      const room = rooms[Math.floor(i / palettes.length) % rooms.length];
      const concern = issues[i % issues.length][0];
      const key = `web:consult-50-${i}`;
      return { i, key, color, room, concern,
        turns: [
          `Подберите ${color} ковёр в ${room}. ${concern}. Первоначально до ${10000 + i * 500} рублей.`,
          i % 2 ? 'Размер 2 на 3, бюджет до 25 тысяч' : 'Размер 1,5 на 2 метра, бюджет до 20 тысяч',
          i % 3 ? 'Покажите ещё варианты, бюджет теперь до 30 тысяч' : 'Теперь подбираем для спальни, до 35 тысяч'
        ] };
    });
    // Interleave buyers to detect accidental cross-chat state reuse.
    for (let turn = 0; turn < 3; turn++) {
      for (const conversation of conversations) {
        const chat = await ai.loadChat(pool, conversation.key);
        const started = process.hrtime.bigint();
        const out = await ai.answer(conversation.turns[turn], chat, ctx);
        const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
        responseTimes.push(elapsedMs);
        if (!out?.reply?.trim()) failures.push({ buyer: conversation.i, turn, issue: 'empty reply' });
        if (elapsedMs > 3000) failures.push({ buyer: conversation.i, turn, issue: `offline response exceeded 3000ms (${elapsedMs.toFixed(1)}ms)` });
        await ai.saveChat(pool, chat, [
          { role: 'user', text: conversation.turns[turn] },
          { role: 'model', text: out.reply, products: out.products || [] }
        ]);
      }
    }
    for (const c of conversations) {
      const chat = await ai.loadChat(pool, c.key);
      if (chat.state.prefs.budget !== 35000 && chat.state.prefs.budget !== 30000)
        failures.push({ buyer: c.i, issue: 'latest budget not retained', actual: chat.state.prefs.budget });
      // A chat key must retain exactly its own user turns, even when buyers send
      // identical wording on different keys.
      const userTurns = chat.history.filter(turn => turn.role === 'user').map(turn => turn.text);
      if (userTurns.length !== 3 || userTurns.some(text => !c.turns.includes(text)))
        failures.push({ buyer: c.i, issue: 'history is incomplete or contains another chat turn', actual: userTurns });
    }
    assert.deepEqual(failures, []);
    const ordered = [...responseTimes].sort((a, b) => a - b);
    const percentile = p => ordered[Math.min(ordered.length - 1, Math.ceil(p * ordered.length) - 1)];
    console.info(JSON.stringify({ event: 'consultation.offline-benchmark', dialogues: conversations.length,
      turns: responseTimes.length, medianMs: Number(percentile(0.5).toFixed(2)),
      p95Ms: Number(percentile(0.95).toFixed(2)), maxMs: Number(ordered.at(-1).toFixed(2)) }));
  } finally {
    await pool.end();
  }
});
