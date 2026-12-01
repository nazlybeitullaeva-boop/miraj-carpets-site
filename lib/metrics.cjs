'use strict';
// Usage and health of the AI manager, per UTC day: model calls, tokens (in / out / thinking / cached),
// errors by kind, tools used, generated images, handoffs, loops caught. Stored in the database, so the numbers
// survive restarts and are shared by every server instance. Read by the owner cabinet (status) and the budget check.
//
// Budget: ~50 M Gemini tokens a month → AI_DAILY_TOKENS (default 1 600 000 a day). Images are counted separately
// (AI_IMAGE_DAILY_LIMIT, default 30 a day): an image costs far more than a text answer.
const day = (d = new Date()) => d.toISOString().slice(0, 10);
const int = (v, d) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) && n >= 0 ? n : d; };
const limits = (env = process.env) => ({
  tokens: int(env.AI_DAILY_TOKENS, 1600000),
  calls: int(env.AI_DAILY_LIMIT, 1500),
  images: int(env.AI_IMAGE_DAILY_LIMIT, 30),
  monthTokens: int(env.AI_MONTHLY_TOKENS, 50000000)
});

async function add(p, metric, value = 1, when) {
  if (!p || !value) return;
  try {
    await p.query('INSERT INTO mirazh_ai_metrics(day,metric,value) VALUES($1,$2,$3) ON CONFLICT (day,metric) DO UPDATE SET value=mirazh_ai_metrics.value+EXCLUDED.value',
      [day(when), String(metric).slice(0, 80), Math.round(value)]);
  } catch (e) { console.error('metrics', e && e.message); }
}
async function many(p, values) { for (const [k, v] of Object.entries(values)) if (v) await add(p, k, v); }
async function get(p, d = day()) {
  const rows = (await p.query('SELECT metric,value FROM mirazh_ai_metrics WHERE day=$1', [d])).rows;
  return Object.fromEntries(rows.map(r => [r.metric, Number(r.value)]));
}
async function month(p, d = day()) {
  const rows = (await p.query("SELECT metric,value FROM mirazh_ai_metrics WHERE day LIKE $1", [d.slice(0, 7) + '%'])).rows;
  const out = {};
  for (const r of rows) out[r.metric] = (out[r.metric] || 0) + Number(r.value);
  return out;
}
// Token usage of one model answer (Gemini usageMetadata; the OpenAI format is mapped to it in lib/gemini.cjs).
function usageOf(d) {
  const u = (d && d.usageMetadata) || {};
  return { in: Number(u.promptTokenCount) || 0, out: Number(u.candidatesTokenCount) || 0, thinking: Number(u.thoughtsTokenCount) || 0, cached: Number(u.cachedContentTokenCount) || 0 };
}
async function recordCall(p, kind, usage) {
  await many(p, { ['calls:' + kind]: 1, 'tokens:in': usage.in, 'tokens:out': usage.out, 'tokens:thinking': usage.thinking, 'tokens:cached': usage.cached,
    'tokens:total': usage.in + usage.out + usage.thinking });
}
// Whether one more text call fits today's budget. Never throws: a broken metrics table must not stop the chat.
async function allowText(p) {
  try {
    const t = await get(p), l = limits();
    const calls = Object.entries(t).filter(([k]) => k.startsWith('calls:')).reduce((a, [, v]) => a + v, 0);
    if (l.tokens && (t['tokens:total'] || 0) >= l.tokens) return { ok: false, why: 'tokens' };
    if (l.calls && calls >= l.calls) return { ok: false, why: 'calls' };
    return { ok: true };
  } catch { return { ok: true }; }
}
async function allowImage(p) {
  try { const t = await get(p), l = limits(); return !l.images || (t['images:ok'] || 0) + (t['images:error'] || 0) < l.images; } catch { return true; }
}
// For the owner cabinet: today, this month and the budget.
async function summary(p) {
  const [today, m] = await Promise.all([get(p), month(p)]), l = limits();
  const pick = o => ({ calls: Object.entries(o).filter(([k]) => k.startsWith('calls:')).reduce((a, [, v]) => a + v, 0), tokens: o['tokens:total'] || 0, cached: o['tokens:cached'] || 0,
    images: o['images:ok'] || 0, imageErrors: o['images:error'] || 0, errors: Object.entries(o).filter(([k]) => k.startsWith('error:')).reduce((a, [, v]) => a + v, 0),
    handoffs: o['handoff'] || 0, loops: o['loop:caught'] || 0, tools: Object.fromEntries(Object.entries(o).filter(([k]) => k.startsWith('tool:')).map(([k, v]) => [k.slice(5), v])) });
  return { today: pick(today), month: pick(m), limits: l, raw: today };
}
module.exports = { add, many, get, month, usageOf, recordCall, allowText, allowImage, summary, limits, day };
