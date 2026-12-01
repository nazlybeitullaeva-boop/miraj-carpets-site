'use strict';
// Smart Human Handoff · Intelligent Escalation · Conversation Intelligence · Resolution Tracking.
//
// The ИИ-менеджер solves what it can and admits its limits in time. For every buyer message this module
// estimates the intent, complexity, risks, emotion, attempts so far and real progress, picks a level
//   L0 — answer by itself (catalogue, prices, stock, delivery rules, CRM actions it is allowed to do);
//   L1 — answer by itself with a deeper strategy (several constraints, a changed approach after a miss);
//   L2 — ask the owner ONE concrete question (information or a permission the assistant does not have);
//   L3 — hand the conversation to a person right away (asked for a human, legal, money disputes, fraud,
//        custom deals, a deadlock after two misses, a critical technical failure);
// keeps the conversation state (AI_ACTIVE → AI_RESOLVING → WAITING_FOR_OWNER → HUMAN_ACTIVE → RESOLVED → REOPENED),
// builds the owner's brief (Telegram + CRM) and records the events the CRM quality metrics are built from.
// Decisions combine several signals (history, similarity, counters, state) — never one keyword alone.
// Every threshold is configurable: mirazh_settings key «escalation» (cabinet → Заявки → Пороги), see DEFAULTS.
const { randomUUID, createHash } = require('node:crypto');

const STATES = ['AI_ACTIVE', 'AI_RESOLVING', 'WAITING_FOR_OWNER', 'HUMAN_ACTIVE', 'RESOLVED', 'REOPENED'];
const MOVES = {
  AI_ACTIVE: ['AI_RESOLVING', 'WAITING_FOR_OWNER', 'HUMAN_ACTIVE', 'RESOLVED'],
  AI_RESOLVING: ['AI_ACTIVE', 'WAITING_FOR_OWNER', 'HUMAN_ACTIVE', 'RESOLVED'],
  WAITING_FOR_OWNER: ['AI_ACTIVE', 'AI_RESOLVING', 'HUMAN_ACTIVE', 'RESOLVED'],
  HUMAN_ACTIVE: ['AI_ACTIVE', 'WAITING_FOR_OWNER', 'RESOLVED'],
  RESOLVED: ['REOPENED', 'HUMAN_ACTIVE', 'AI_ACTIVE'],
  REOPENED: ['AI_ACTIVE', 'AI_RESOLVING', 'WAITING_FOR_OWNER', 'HUMAN_ACTIVE', 'RESOLVED']
};
const STATE_LABEL = { AI_ACTIVE: 'ИИ отвечает', AI_RESOLVING: 'ИИ решает сложный вопрос', WAITING_FOR_OWNER: 'Ждёт владельца', HUMAN_ACTIVE: 'Ведёт человек', RESOLVED: 'Решено', REOPENED: 'Открыто заново' };

const DEFAULTS = {
  enabled: true,
  changeStrategyAfter: 1,       // misses on one question before the assistant must change its approach
  escalateAfterFailures: 2,     // misses on one question without progress → a person (L3 deadlock)
  minSuccessProbability: 0.3,   // estimated chance to solve it alone below this (after a miss) → a person
  repeatSimilarity: 0.55,       // buyer's message this similar to the open question = the same question again
  replySimilarity: 0.72,        // assistant's answer this similar to its previous one = it is repeating itself
  duplicateWindowSec: 90,       // the very same text again within this window is a double send, not a repeat
  toolErrorLimit: 2,            // model / tool errors in a row that make it a critical technical failure
  frustrationLevel: 2,          // emotion 0–3 from which a complaint goes to a person without a second try
  timeBudgetSec: { simple: 30, complex: 120, nonstandard: 300, image: 90 }, // per question; never the only reason
  modelTimeoutMs: 35000,        // one text answer of the model
  imageTimeoutMs: 60000,        // a message with photos (vision)
  humanIdleHours: 12,           // a person took the chat and wrote nothing this long → back to the assistant
  ownerWaitMinutes: 120,        // L3 not picked up this long → the assistant says so honestly and helps meanwhile
  waitingAckMinutes: 15,        // while a person is awaited, «ваше сообщение передано» at most this often
  remindMinutes: { L2: 30, L3: 10 }, // unanswered escalation → one reminder to the owner
  handoffsPerHour: 3,           // new escalation requests per chat per hour (more are added to the open one)
  maxDiscountPct: 10,           // the assistant's own authority; more is the owner's decision
  bigOrderRub: 150000,          // an order this big raises the urgency of any escalation
  issueIdleMinutes: 60,         // an open question with no follow-up this long is closed for the statistics
  workingHours: null            // { from: 10, to: 20, days: [1,2,3,4,5,6,7], tz: 'Europe/Moscow' } — null: not told to buyers
};
const LIMITS = {
  changeStrategyAfter: [1, 5], escalateAfterFailures: [1, 6], minSuccessProbability: [0, 0.9], repeatSimilarity: [0.3, 0.95], replySimilarity: [0.4, 0.98],
  duplicateWindowSec: [0, 600], toolErrorLimit: [1, 10], frustrationLevel: [1, 3], modelTimeoutMs: [5000, 120000], imageTimeoutMs: [5000, 180000],
  humanIdleHours: [1, 168], ownerWaitMinutes: [5, 2880], waitingAckMinutes: [1, 240], handoffsPerHour: [1, 30], maxDiscountPct: [0, 50],
  bigOrderRub: [1000, 10000000], issueIdleMinutes: [5, 1440]
};
function clamp(v, [lo, hi], d) { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; }
function validateConfig(v) {
  if (!v || typeof v !== 'object') throw Object.assign(new Error('Некорректные настройки эскалации'), { status: 400 });
  const out = { enabled: v.enabled !== false };
  for (const [k, lim] of Object.entries(LIMITS)) out[k] = clamp(v[k], lim, DEFAULTS[k]);
  out.timeBudgetSec = Object.fromEntries(Object.entries(DEFAULTS.timeBudgetSec).map(([k, d]) => [k, clamp((v.timeBudgetSec || {})[k], [5, 3600], d)]));
  out.remindMinutes = Object.fromEntries(Object.entries(DEFAULTS.remindMinutes).map(([k, d]) => [k, clamp((v.remindMinutes || {})[k], [1, 1440], d)]));
  const w = v.workingHours;
  out.workingHours = w && typeof w === 'object' && Number.isFinite(Number(w.from)) && Number.isFinite(Number(w.to))
    ? { from: clamp(w.from, [0, 23], 10), to: clamp(w.to, [1, 24], 20), days: (Array.isArray(w.days) ? w.days : [1, 2, 3, 4, 5, 6, 7]).map(Number).filter(d => d >= 1 && d <= 7), tz: /^[A-Za-z_]+\/[A-Za-z_]+$/.test(w.tz || '') ? w.tz : 'Europe/Moscow' }
    : null;
  return out;
}
let cached = { at: 0, value: null };
async function config(p) {
  if (cached.value && cached.at > Date.now() - 60000) return cached.value;
  let saved = null;
  try { saved = (await p.query("SELECT value FROM mirazh_settings WHERE key='escalation'")).rows[0]?.value || null; } catch {}
  cached = { at: Date.now(), value: saved ? validateConfig({ ...DEFAULTS, ...saved, timeBudgetSec: { ...DEFAULTS.timeBudgetSec, ...(saved.timeBudgetSec || {}) }, remindMinutes: { ...DEFAULTS.remindMinutes, ...(saved.remindMinutes || {}) } }) : DEFAULTS };
  return cached.value;
}
async function saveConfig(p, value, by) {
  const v = validateConfig(value);
  await p.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('escalation',$1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()", [JSON.stringify(v), by || 'owner']);
  cached = { at: 0, value: null };
  return v;
}

// ---------- text analysis ----------
const norm = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}%\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set('и в во на по с со к ко у о об от до за из а но или ли же бы не ни да нет что как это так вот мне меня мой моя мое мои вы вас вам ваш ваша я ты он она они мы там тут уже еще есть можно ну очень пожалуйста подскажите скажите здравствуйте добрый день вечер'.split(' '));
const stems = t => norm(t).split(' ').filter(w => w.length > 2 && !STOP.has(w)).map(w => w.slice(0, 5));
function trigrams(s) { s = ' ' + norm(s) + ' '; const m = new Map(); for (let i = 0; i < s.length - 2; i++) { const g = s.slice(i, i + 3); m.set(g, (m.get(g) || 0) + 1); } return m; }
// Semantic-ish similarity 0..1: shared word stems (Jaccard) and shared letter trigrams (Dice) — robust to typos and word forms.
function similarity(a, b) {
  const na = norm(a), nb = norm(b); if (!na || !nb) return 0; if (na === nb) return 1;
  const A = new Set(stems(a)), B = new Set(stems(b));
  let i = 0; for (const x of A) if (B.has(x)) i++;
  const jac = A.size && B.size ? i / (A.size + B.size - i) : 0;
  const ta = trigrams(a), tb = trigrams(b); let inter = 0, ca = 0, cb = 0;
  for (const v of ta.values()) ca += v; for (const v of tb.values()) cb += v;
  for (const [g, v] of ta) inter += Math.min(v, tb.get(g) || 0);
  const dice = ca + cb ? 2 * inter / (ca + cb) : 0;
  return Math.max(jac, dice * 0.9);
}
const END = '(?=\\s|$)';
const RX = {
  humanNoun: /(человек|менеджер|оператор|сотрудник|владел|хозяин|руководител|администратор|продав|консультант\S* жив)/,
  humanVerb: new RegExp('(соедин|переключ|позов|позвать|пригласи|подключ|передай|передайте|свяжи(те)?' + END + '|хочу|хотел|нужен|нужна|нужно|дайте|дай' + END + '|давайте|поговорить|пообщаться|общаться|говорить с|живое общение)'),
  live: /(жив(ой|ым|ого|ому|ая)|настоящ\S*|реальн\S*)\s+(человек|менеджер|оператор|сотрудник)/,
  bare: /^(оператор|менеджер|человек|живой человек|позовите менеджера|менеджера|оператора|человека)$/,
  humanNeg: /(не|без)\s+(надо|нужно|нужен|нужна|зовите|звать)?\s*(\S+\s+)?(менеджер|человек|оператор)|менеджер\S*\s+не\s+(нужен|надо)/,
  cancelHuman: /(не надо|не нужно|не нужен|не зовите|отмена|передумал|сам\S* разбер|ответь(те)?\s+(сам|ты|вы)|давай(те)?\s+(сам|ты|вы|без))/,
  contactOnly: /(номер|телефон|контакт|ватсап|whatsapp|телеграм|telegram)\S*\s+(менеджер|оператор|владел|магазин)/,
  anger: [/(безобраз|возмут|отвратит|ужасн|кошмар|издева|достал|бесит|надоел|сколько можно|задолбал|хамств|позор|обнаглел|отврат|форменн)/, /(обман|развод|мошенн|кидал|лохотрон|жулик)/, /(тупой|тупая|тупо|бестолк|бесполезн|идиот)/, /(бля|хрен|черт|дерьм|(^|\s)хер)/],
  mild: /(недовол|не устраива|расстро|разочар|не нравит|плохо|долго|опять|снова|до сих пор|уже (писал|спрашивал|говорил|объяснял)|почему (никто|не отвеча|молчите)|сколько ждать)/,
  positive: new RegExp('(спасибо|благодар|отлично|супер|понятно|ясно|подходит|устраивает|то что нужно|беру|оформ|договорились|хорошо|понял(а)?' + END + '|ок' + END + '|ладно' + END + '|круто|класс)'),
  thanksOnly: /^(спасибо|благодарю|большое спасибо|спасибо большое|спс|понятно спасибо|ок спасибо|хорошо спасибо|все понятно спасибо|отлично спасибо)( \S+){0,3}$/,
  misunderstood: /(не понял(и|а)?|не понимаете|я не об этом|не то спрашивал|я спрашивал|я же (написал|спросил|сказал)|вы не (поняли|слышите)|не о том|читайте внимательн|мимо|при ?чем тут|я про другое|не про то|вопрос был)/,
  followUp: /(ну что|что там|есть новост|когда (ответ|ответят|ответите)|долго ждать|жду ответ|ответа нет|ответил(и)? ли)/,
  brokenPromise: /(обещал|так и не|до сих пор не|где (видео|фото|ответ|звонок)|жду (видео|фото|звон))/,
  promise: /(пришлю|отправлю|скину|вышлю|перезвоню|свяжусь|напишу вам|сообщу|вернусь с ответом|уточню и)/
};
const CAUSES = [
  ['defect', /(брак|дефект|повреж|порван|порвал|дыр(а|ка|ку)|пятн|затяжк|линяет|осыпа|не тот|не та|другой цвет|не соответств|не как на фото|кривой|криво)/],
  ['delivery', /(не привез|не доставил|опозда|задерж|где (мой )?заказ|где посылк|курьер не|сдэк не|потерял|не пришел|не пришла|не приехал)/],
  ['misunderstood', RX.misunderstood],
  ['service', /(долго отвеча|никто не отвеча|не отвечаете|игнор|бот\S* ту|робот|автоответ|отписк)/],
  ['payment', /(списал|деньги|оплат|возврат денег|чек)/],
  ['price', /(дорог|цена завыш|переплат)/]
];
const CAUSE_LABEL = { defect: 'качество товара', delivery: 'доставка', misunderstood: 'его неправильно поняли', service: 'скорость и качество ответов', payment: 'оплата', price: 'цена', other: 'причина не ясна' };
const RISK = {
  fraud: /(переплат\S*.{0,40}(верн|разниц)|верн\S*\s+разниц|код из (смс|sms)|данные (вашей |моей )?карты|(^|\s)(cvv|cvc)(?=\s|$)|оплат\S*\s+(на|через)\s+(чуж|друг\S* карт|третье)|заплачу\s+(сверху|больше).{0,30}(верн|перевед)|сотрудник (банка|службы безопасност)|безопасн\S*\s+сделк\S*\s+по ссылке|перейдите по ссылке|подтвердите (карту|оплату) по ссылке)/,
  legal: /((^|\s)суд(ом|е|ебн\S*)?(?=\s|$)|подам в суд|(^|\s)иск(ом|овое)?(?=\s|$)|юрист|адвокат|роспотреб|прокуратур|защит\S* прав потребител|досудебн|официальн\S* претензи|полици|заявлени\S* в (полиц|суд|прокур))/,
  finance: /(списал\S*\s+(дважды|два раза|лишн)|двойн\S*\s+(списан|оплат)|деньги\s+(списал\S*|ушли|не вернул\S*|не пришл\S*)|не вернули деньги|верните\s+(мне\s+)?(мои\s+)?деньги|возврат\S*\s+(денег|средств)|чарджбэк|оспор\S*\s+(платеж|оплат)|отмен\S*\s+(платеж|оплат)|оплатил\S*.{0,40}(не подтверд|не пришл|не видите|не дошл|не засчит))/,
  commercial: /((^|\s)опт(ом|овый|овая|овые|овик|овую|овых)?(?=\s|$)|дилер|партнерств|эксклюзив|индивидуальн\S*\s+(услов|цен)|отсрочк\S*\s+(платеж|оплат)|договор\S*\s+(поставк|с юр)|с ндс|для юрлиц|на юрлицо|счет на (ооо|ип|юр)|тендер|крупн\S*\s+парти|для (гостиниц|отел|ресторан|офис\S* сети))/,
  reputation: /(отзыв\S*.{0,30}(плох|негатив|напишу|оставлю)|напишу (везде|отзыв)|отзовик|ославл|в соцсет|расскажу всем|пожалуюсь)/
};
// Questions the assistant may not decide (authority / information it does not have) → one question for the owner.
const OWNER = {
  custom: /(нестандарт|под (мой|наш|ваш|заказ|размер)|обрез|изготов|на заказ|индивидуальн\S* размер|сделать размер|сшить)/,
  policy: /(возврат|вернуть (ковер|товар|его|деньги)|обмен|обменять|гарант)/,
  order_status: /(где (мой )?заказ|статус заказа|когда (привезут|доставят|отправите|приедет)|трек|номер отслеж|отправили ли)/,
  delivery_quote: /(крым|севастопол|симфероп|ялт|керч|евпатор|феодос)/,
  exact_terms: /(точн\S* (срок|дат)|к (субботе|воскресенью|понедельнику|пятнице|завтра)|успеете ли|успеет ли)/
};
const INTENTS = [
  ['human', null], ['complaint', /(брак|дефект|повреж|жалоб|претензи|недовол|не привез|задерж|не тот)/], ['return', OWNER.policy], ['discount', /(скидк|дешевле|уступ|торг)/],
  ['wholesale', RISK.commercial], ['custom', OWNER.custom], ['order_status', OWNER.order_status], ['payment', /(оплат|оплатил|перевел|чек|реквизит)/],
  ['delivery', /(доставк|сдэк|курьер|привез|отправ)/], ['order', /(заказ|купить|куплю|беру|возьму|оформ)/], ['care', /(ухаж|чист|стира|пятн|пылесос)/],
  ['price', /(цен|стоит|стоимост|сколько|почем)/], ['search', /(ищу|нуж(ен|на)|есть ли|подбер|покаж|размер|цвет|ковер|ковр|дорожк)/],
  ['thanks', RX.thanksOnly], ['greeting', /^(здравств|привет|добр(ый|ое)|салам)/]
];
function emotionOf(raw, q) {
  let level = 0; const signals = [];
  for (const re of RX.anger) if (re.test(q)) { level++; signals.push('резкие слова'); }
  if (RX.mild.test(q)) { level++; signals.push('недовольство'); }
  const letters = String(raw).replace(/[^A-Za-zА-Яа-яЁё]/g, ''); if (letters.length >= 8 && letters.replace(/[^A-ZА-ЯЁ]/g, '').length / letters.length > 0.6) { level++; signals.push('КАПС'); }
  if (/[!?]{3,}|!!/.test(String(raw))) { level++; signals.push('много !/?'); }
  level = Math.min(3, level);
  const cause = level ? ((CAUSES.find(([, re]) => re.test(q)) || ['other'])[0]) : null;
  return { level, cause, signals: [...new Set(signals)], label: ['спокоен', 'слегка недоволен', 'раздражён', 'очень зол'][level] };
}
function humanRequest(q) {
  if (RX.humanNeg.test(q) || RX.contactOnly.test(q)) return false;
  if (RX.live.test(q) || RX.bare.test(q)) return true;
  const verb = q.search(RX.humanVerb), noun = q.search(RX.humanNoun);
  return verb >= 0 && noun > verb && noun - verb <= 40 && !/(оплат|курьер|достав)\S*\s+(\S+\s+)?(менеджер|человек)/.test(q);
}
function discountOverMax(q, cfg) {
  if (!/(скидк|уступ|дешевле|торг)/.test(q)) return false;
  const pct = (q.match(/(\d{1,2})\s*(%|процент)/) || [])[1];
  return pct ? Number(pct) > cfg.maxDiscountPct : /(больше|еще|побольше|торг|уступите|сбросьте|сделайте дешевле)/.test(q);
}

// ---------- conversation state ----------
function blank(key, channel) {
  return { key, channel: channel || '', state: 'AI_ACTIVE', level: null, reason: null, leadId: null, leadNumber: null, stateAt: new Date().toISOString(), data: { issue: null, stats: { turns: 0, tokens: 0, toolErrors: 0, toolErrorsRow: 0 }, actions: [], promises: [], log: [] }, _events: [], _new: true };
}
async function load(p, key, channel) {
  const r = (await p.query('SELECT * FROM mirazh_conversations WHERE chat_key=$1', [key])).rows[0];
  if (!r) return blank(key, channel);
  const c = { key, channel: r.channel || channel || '', state: STATES.includes(r.state) ? r.state : 'AI_ACTIVE', level: r.level, reason: r.reason, leadId: r.lead_id, leadNumber: r.lead_number, stateAt: new Date(r.state_at).toISOString(), data: r.data || {}, _events: [] };
  c.data.stats = { turns: 0, tokens: 0, toolErrors: 0, toolErrorsRow: 0, ...(c.data.stats || {}) }; c.data.actions = c.data.actions || []; c.data.promises = c.data.promises || []; c.data.log = c.data.log || [];
  return c;
}
async function save(p, conv) {
  await p.query('INSERT INTO mirazh_conversations(chat_key,channel,state,level,reason,lead_id,lead_number,data,state_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now()) ON CONFLICT (chat_key) DO UPDATE SET channel=EXCLUDED.channel,state=EXCLUDED.state,level=EXCLUDED.level,reason=EXCLUDED.reason,lead_id=EXCLUDED.lead_id,lead_number=EXCLUDED.lead_number,data=EXCLUDED.data,state_at=EXCLUDED.state_at,updated_at=now()',
    [conv.key, conv.channel || '', conv.state, conv.level, conv.reason, conv.leadId, conv.leadNumber, JSON.stringify(conv.data), conv.stateAt]);
  for (const e of conv._events.splice(0)) {
    await p.query('INSERT INTO mirazh_conv_events(id,chat_key,kind,level,reason,lead_id,data,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), conv.key, e.kind, e.level || null, e.reason || null, e.leadId || null, JSON.stringify(e.data || {}), e.at || new Date().toISOString()]);
  }
  conv._new = false;
}
function event(conv, kind, fields = {}) { conv._events.push({ kind, at: new Date().toISOString(), ...fields }); }
function action(conv, text) { conv.data.actions = [...(conv.data.actions || []), { text: String(text).slice(0, 160), at: new Date().toISOString() }].slice(-12); }
// A move that the state machine does not allow is refused (returns false) — the conversation never jumps into an impossible state.
function transition(conv, to, reason) {
  if (!STATES.includes(to)) return false;
  if (conv.state === to) return true;
  if (!(MOVES[conv.state] || []).includes(to)) return false;
  conv.data.log = [...(conv.data.log || []), { from: conv.state, to, reason: reason || '', at: new Date().toISOString() }].slice(-20);
  event(conv, 'state', { reason, data: { from: conv.state, to } });
  conv.state = to; conv.stateAt = new Date().toISOString();
  return true;
}

// What the buyer's next message means for the assistant, before any answer:
//   ai — the assistant answers; forward — a person has (or is awaited in) the chat: pass the message on, do not answer;
//   silent — a person is in this very chat (Telegram Business): say nothing.
function gate(conv, cfg, text, { business = false, now = Date.now() } = {}) {
  const q = norm(text), out = { mode: 'ai', note: '', reopened: false };
  if (!cfg.enabled) return out;
  if (conv.state === 'RESOLVED') { transition(conv, 'REOPENED', 'buyer wrote again'); event(conv, 'reopened'); out.reopened = true; }
  if (conv.state === 'HUMAN_ACTIVE') {
    const since = Date.parse(conv.data.humanAt || conv.stateAt) || 0;
    if (now - since > cfg.humanIdleHours * 3600000) { transition(conv, 'AI_ACTIVE', 'person idle'); event(conv, 'returned_to_ai', { reason: 'idle' }); return out; }
    out.mode = business ? 'silent' : 'forward'; return out;
  }
  if (conv.state === 'WAITING_FOR_OWNER' && conv.level === 'L3') {
    if (RX.cancelHuman.test(q) && !humanRequest(q)) { transition(conv, 'AI_ACTIVE', 'buyer withdrew the request'); event(conv, 'returned_to_ai', { reason: 'buyer' }); out.note = 'Хорошо, продолжим со мной 🙂 '; return out; }
    const waited = now - (Date.parse(conv.data.waitingSince || conv.stateAt) || now);
    if (waited > cfg.ownerWaitMinutes * 60000) { out.ownerLate = true; return out; } // nobody came: help meanwhile, say so honestly
    out.mode = business ? 'silent' : 'forward';
    const lastAck = Date.parse(conv.data.lastAckAt || '') || 0;
    if (now - lastAck > cfg.waitingAckMinutes * 60000) { out.ack = true; conv.data.lastAckAt = new Date(now).toISOString(); }
  }
  return out;
}

// ---------- assessment of one message ----------
// ctx: { history, features (constraints in the query), images, known (facts already in the conversation), now }
function assess(raw, conv, cfg, ctx = {}) {
  const q = norm(raw), now = ctx.now || Date.now(), issue = conv.data.issue && !conv.data.issue.closed ? conv.data.issue : null;
  const emotion = emotionOf(raw, q);
  const risks = Object.entries(RISK).filter(([, re]) => re.test(q)).map(([k]) => k);
  const owner = Object.entries(OWNER).filter(([, re]) => re.test(q)).map(([k]) => k);
  if (discountOverMax(q, cfg)) owner.unshift('discount');
  const human = humanRequest(q);
  const intent = human ? 'human' : (INTENTS.find(([, re]) => re && re.test(q)) || ['other'])[0];
  const misunderstood = RX.misunderstood.test(q), followUp = RX.followUp.test(q), broken = RX.brokenPromise.test(q) && (conv.data.promises || []).length > 0;
  const positive = RX.positive.test(q) && emotion.level === 0;
  // The same open question again? (similar wording, «вы не поняли», a broken promise) — and did the last answer move things on?
  const lastAt = issue ? Date.parse(issue.lastAt) : 0, fresh = issue && now - lastAt < cfg.issueIdleMinutes * 60000;
  const sim = issue ? Math.max(similarity(raw, issue.text), similarity(raw, issue.lastText || '')) : 0;
  const sameIssue = !!(fresh && intent !== 'thanks' && (sim >= cfg.repeatSimilarity || misunderstood || broken || (followUp && conv.state !== 'WAITING_FOR_OWNER')));
  const newInfo = issue && ctx.features != null && ctx.features > (issue.features || 0);
  const progress = positive || !!newInfo || intent === 'order';
  const answered = issue ? issue.answers || 0 : 0;
  const failed = (issue ? issue.failed || 0 : 0) + (sameIssue && answered > 0 && !progress ? 1 : 0) + (issue && issue.loops >= 2 ? 1 : 0);
  const complexity = ctx.images ? 'image' : owner.length || risks.includes('commercial') ? 'nonstandard' : (ctx.features || 0) >= 3 || q.length > 220 || (String(raw).match(/\?/g) || []).length >= 2 ? 'complex' : 'simple';
  const started = sameIssue && issue ? Date.parse(issue.startedAt) : now;
  const elapsedSec = Math.round((now - started) / 1000), budgetSec = cfg.timeBudgetSec[complexity] || cfg.timeBudgetSec.complex;
  const toolErrorsRow = conv.data.stats.toolErrorsRow || 0;
  const needsOwner = owner.length > 0;
  const successProbability = Math.max(0.02, Math.min(0.98, 0.92 - 0.22 * failed - 0.1 * emotion.level - 0.15 * toolErrorsRow - (needsOwner ? 0.35 : 0) - (misunderstood ? 0.08 : 0) + (progress ? 0.1 : 0)));
  const complaint = ['defect', 'delivery'].includes(emotion.cause) || intent === 'complaint';
  let level = 'L0', reason = 'standard';
  if (!cfg.enabled) level = 'L0';
  else if (human) [level, reason] = ['L3', 'human_request'];
  else if (risks.includes('fraud')) [level, reason] = ['L3', 'fraud'];
  else if (risks.includes('legal')) [level, reason] = ['L3', 'legal'];
  else if (risks.includes('finance')) [level, reason] = ['L3', 'finance'];
  else if (risks.includes('commercial')) [level, reason] = ['L3', 'commercial'];
  else if (risks.includes('reputation') && emotion.level >= cfg.frustrationLevel) [level, reason] = ['L3', 'reputation'];
  else if (complaint && (emotion.level >= cfg.frustrationLevel || failed >= 1)) [level, reason] = ['L3', 'complaint'];
  else if (failed >= cfg.escalateAfterFailures) [level, reason] = ['L3', 'deadlock'];
  else if (failed >= 1 && successProbability < cfg.minSuccessProbability) [level, reason] = ['L3', 'low_success'];
  else if (failed >= 1 && elapsedSec > budgetSec && !progress) [level, reason] = ['L3', 'slow_no_progress'];
  else if (needsOwner || complaint) [level, reason] = ['L2', owner[0] || 'complaint'];
  else if (complexity !== 'simple' || failed >= cfg.changeStrategyAfter || emotion.level > 0) [level, reason] = ['L1', failed ? 'strategy_change' : emotion.level ? 'emotion' : 'complex'];
  return { level, reason, intent, complexity, emotion, risks, owner, needsOwner, authority: owner.includes('discount'), human, misunderstood, followUp, brokenPromise: broken, positive, progress,
    sameIssue, similarity: Math.round(sim * 100) / 100, failed, attempts: answered, elapsedSec, budgetSec, overBudget: elapsedSec > budgetSec, successProbability: Math.round(successProbability * 100) / 100,
    changeStrategy: failed >= cfg.changeStrategyAfter, known: ctx.known || {} };
}
// Records the buyer's message in the open question (or starts a new one) — after assess().
function commitUser(conv, raw, a, cfg, ctx = {}) {
  const now = new Date(ctx.now || Date.now()).toISOString(), d = conv.data;
  d.stats.turns = (d.stats.turns || 0) + 1;
  let issue = d.issue && !d.issue.closed ? d.issue : null;
  if (issue && !a.sameIssue) { closeIssue(conv, a.intent === 'thanks' || a.positive ? 5 : a.emotion.level >= 2 ? 2 : null, a.intent === 'thanks' ? 'thanks' : 'next question'); issue = null; }
  if (a.intent === 'thanks' && !issue) {
    if (conv.state !== 'WAITING_FOR_OWNER' && conv.state !== 'HUMAN_ACTIVE' && transition(conv, 'RESOLVED', 'buyer is satisfied')) event(conv, 'resolved', { reason: 'thanks' });
    return;
  }
  if (conv.state === 'REOPENED' || conv.state === 'RESOLVED') transition(conv, 'AI_ACTIVE', 'new question');
  if (!issue) d.issue = issue = { id: randomUUID(), text: String(raw).slice(0, 300), intent: a.intent, complexity: a.complexity, startedAt: now, lastAt: now, answers: 0, failed: 0, loops: 0, tokens: 0, escalated: false, features: ctx.features || 0, emotion: a.emotion.level };
  else {
    issue.lastText = String(raw).slice(0, 300); issue.lastAt = now; issue.failed = a.failed; issue.features = Math.max(issue.features || 0, ctx.features || 0); issue.emotion = Math.max(issue.emotion || 0, a.emotion.level);
    if (a.sameIssue && !a.progress) event(conv, 'repeat', { data: { similarity: a.similarity, misunderstood: a.misunderstood, brokenPromise: a.brokenPromise } });
  }
  if (a.brokenPromise) event(conv, 'broken_promise');
  if (a.level === 'L1' || a.changeStrategy) { if (conv.state === 'AI_ACTIVE') transition(conv, 'AI_RESOLVING', a.reason); }
  event(conv, 'turn', { level: a.level, reason: a.reason, data: { intent: a.intent, complexity: a.complexity, emotion: a.emotion.level, failed: a.failed, p: a.successProbability } });
}
function closeIssue(conv, csat, why) {
  const issue = conv.data.issue; if (!issue || issue.closed) return;
  issue.closed = true;
  if (!issue.answers && !issue.escalated) { conv.data.issue = null; return; } // nothing was answered: not a question for the statistics
  const resolved = !issue.escalated ? issue.failed < 2 : !!issue.ownerAnswered;
  event(conv, 'issue_closed', { level: issue.escalated ? issue.level || 'L2' : issue.complexity === 'simple' ? 'L0' : 'L1', reason: why, leadId: issue.leadId || null,
    data: { resolved, autonomous: !issue.escalated && resolved, durationMs: Math.max(0, Date.parse(issue.lastAt) - Date.parse(issue.startedAt)), tokens: issue.tokens || 0, answers: issue.answers, failed: issue.failed, csat: csat || null, intent: issue.intent } });
}
// The assistant answered: counts the attempt, keeps promises and detects «the same answer again» / «asks what is already known».
function answered(conv, out, cfg, ctx = {}) {
  const issue = conv.data.issue && !conv.data.issue.closed ? conv.data.issue : null;
  if (!issue || !out) return;
  issue.answers = (issue.answers || 0) + 1; issue.lastAt = new Date().toISOString();
  if (out.tokens) { issue.tokens = (issue.tokens || 0) + out.tokens; conv.data.stats.tokens = (conv.data.stats.tokens || 0) + out.tokens; }
  if (out.reply && RX.promise.test(norm(out.reply)) && !out.handoff) conv.data.promises = [...(conv.data.promises || []), { text: String(out.reply).slice(0, 160), at: issue.lastAt }].slice(-5);
  if (ctx.repeated) { issue.loops = (issue.loops || 0) + 1; event(conv, 'loop', { reason: 'same answer' }); }
  if (ctx.askedKnown) { issue.loops = (issue.loops || 0) + 1; event(conv, 'loop', { reason: 'asked what is known: ' + ctx.askedKnown }); }
  if (out.source) action(conv, { rules: 'Ответ по правилам', offline: 'Ответ из каталога и правил', 'offline-guard': 'Ответ из базы знаний вместо передачи', cache: 'Ответ из кэша', ai: 'Ответ модели по фактам каталога', 'site-rules': 'Цена/наличие открытого ковра', escalation: 'Эскалация', 'no-ai': 'Проверен каталог и правила (ИИ-модель не подключена)', budget: 'Проверен каталог и правила (дневной лимит ИИ исчерпан)', 'ai-error': 'Проверен каталог и правила (ИИ-модель не ответила)', deadlock: 'Обнаружен повтор ответа' }[out.source] || out.source);
}
// A model or tool call result: errors in a row are a critical technical failure.
function toolResult(conv, ok, what) {
  const s = conv.data.stats;
  if (ok) { s.toolErrorsRow = 0; return; }
  s.toolErrors = (s.toolErrors || 0) + 1; s.toolErrorsRow = (s.toolErrorsRow || 0) + 1;
  event(conv, 'tool_error', { reason: what || 'error' }); action(conv, 'Ошибка инструмента: ' + (what || 'error'));
}
function aiCall(conv, tokens, ms) { event(conv, 'ai_call', { data: { tokens: tokens || 0, ms: ms || 0 } }); }
function prevented(conv, a, why) { event(conv, 'escalation_prevented', { level: 'L1', reason: why, data: { intent: a && a.intent } }); action(conv, 'Проверено по каталогу и базе знаний — передача владельцу не понадобилась'); }
// The model asks about what the buyer already said (size, budget, colour, city).
function askedKnown(reply, known) {
  const q = norm(reply); if (!/\?/.test(String(reply))) return '';
  if (known.size && /(какой|какого|какие) (вам )?(нужен |нужно |нужны )?размер|размер (комнаты|ковра)\S*\s*\?|какие размеры/.test(q)) return 'размер';
  if (known.budget && /(какой|каков) (у вас )?бюджет|на какую сумму/.test(q)) return 'бюджет';
  if (known.city && /(какой|в какой|ваш) город|куда доставить/.test(q)) return 'город';
  if (known.colors && /(какой|какого) цвет/.test(q)) return 'цвет';
  return '';
}

// ---------- notes for the model (strategy change, emotion, known facts) ----------
function modelNotes(a, cfg) {
  const out = [];
  const k = a.known || {}, known = [k.size && 'размер ' + k.size, k.budget && 'бюджет до ' + Number(k.budget).toLocaleString('ru-RU') + ' ₽', k.colors && 'цвет ' + k.colors, k.city && 'город ' + k.city, k.phone && 'телефон уже оставлен'].filter(Boolean);
  if (known.length) out.push('УЖЕ ИЗВЕСТНО ИЗ ДИАЛОГА (не переспрашивай): ' + known.join('; ') + '.');
  if (a.changeStrategy) out.push(`СМЕНИ СТРАТЕГИЮ: клиент ${a.misunderstood ? 'говорит, что его не поняли' : a.brokenPromise ? 'не получил обещанное' : 'повторяет вопрос'} — прошлый ответ не помог (попыток без результата: ${a.failed}). Не повторяй прошлый ответ и не задавай уже заданных вопросов. Одной фразой скажи, как ты понял запрос, и дай конкретный результат: варианты с ценами или прямой ответ. Если ответа в ФАКТАХ нет — handoff=true.`);
  if (a.emotion.level > 0) out.push(`КЛИЕНТ ${a.emotion.label.toUpperCase()} (причина: ${CAUSE_LABEL[a.emotion.cause] || CAUSE_LABEL.other}). Не отвечай шаблонным извинением: одной фразой признай проблему и сразу предложи конкретное действие по этой причине. Негативные слова сами по себе не повод для handoff.`);
  if (a.complexity === 'complex') out.push('ЗАПРОС СЛОЖНЫЙ: учти все условия клиента сразу (размер, цвет, бюджет, комнату) и сравни 2–3 варианта из ФАКТОВ, не задавай лишних вопросов.');
  if (a.level === 'L2') out.push('ВОПРОС ТРЕБУЕТ РЕШЕНИЯ ВЛАДЕЛЬЦА: ответь на всё, что есть в ФАКТАХ, остальное — handoff=true, а в ownerQuestion сформулируй ОДИН конкретный вопрос владельцу.');
  return out.length ? '\n' + out.join('\n') : '';
}

// ---------- the owner's brief ----------
const REASON = {
  human_request: 'Клиент просит живого менеджера', fraud: 'Признаки мошенничества', legal: 'Юридический вопрос / угроза претензией', finance: 'Спорная финансовая операция',
  commercial: 'Индивидуальные коммерческие условия (опт, договор, юрлицо)', reputation: 'Риск для репутации (угроза негативным отзывом)', complaint: 'Жалоба, которую ИИ не может урегулировать сам',
  deadlock: 'Тупик: две безуспешные попытки по одному вопросу', low_success: 'Низкая вероятность решить вопрос самостоятельно', slow_no_progress: 'Долгий диалог без прогресса', tech: 'Критическая техническая ошибка',
  discount: 'Скидка больше полномочий ИИ', custom: 'Нестандартный размер / изготовление', policy: 'Возврат, обмен, гарантия', order_status: 'Статус конкретного заказа', delivery_quote: 'Стоимость доставки вне правил',
  exact_terms: 'Точные сроки', no_answer: 'Нет ответа в каталоге и базе знаний', no_model: 'ИИ-модель не подключена', model: 'ИИ не нашёл ответа в фактах', photo: 'Фото требует проверки человеком'
};
const RECOMMEND = {
  human_request: 'Ответьте клиенту лично в этом чате — история ниже, переспрашивать не нужно.', fraud: 'Не отправляйте товар и не возвращайте деньги до проверки поступления в банке; не переходите по ссылкам клиента.',
  legal: 'Не давайте письменных обещаний до вашего решения; свяжитесь с клиентом лично и зафиксируйте суть претензии.', finance: 'Проверьте выписку и платёж по заказу, затем ответьте клиенту с фактами.',
  commercial: 'Обсудите условия лично: объём, сроки, оплату и документы.', reputation: 'Свяжитесь лично как можно скорее и предложите конкретное решение.',
  complaint: 'Попросите фото и номер заказа, предложите замену, скидку или возврат по правилам магазина.', deadlock: 'ИИ не смог понять запрос: прочитайте краткое содержание и ответьте по существу.',
  low_success: 'Ответьте по существу — ИИ оценил, что сам не справится.', slow_no_progress: 'Диалог затянулся: ответьте коротко и конкретно.', tech: 'Ответьте вручную и проверьте интеграции (ИИ-модель, Telegram) в кабинете.',
  discount: 'Решите: согласовать скидку, предложить стандартные 10% или отказать.', custom: 'Уточните у поставщика возможность и срок изготовления / обрезки.', policy: 'Ответьте по правилам возврата и обмена магазина.',
  order_status: 'Проверьте заказ и ответьте клиенту со сроком.', delivery_quote: 'Назовите стоимость и срок доставки.', exact_terms: 'Назовите реальный срок или честно скажите, что точно не известно.'
};
function urgencyOf(level, a, orderTotal, cfg) {
  if (['fraud', 'legal', 'finance'].includes(a.reason) || (level === 'L3' && a.emotion.level >= 3)) return 'критическая';
  if (level === 'L3' || (orderTotal && orderTotal >= cfg.bigOrderRub) || a.emotion.level >= 2) return 'высокая';
  return level === 'L2' ? 'обычная' : 'низкая';
}
function summaryOf(history, text) {
  const turns = [...(history || []).slice(-10), { role: 'user', text }];
  const asked = turns.filter(h => h.role === 'user').map(h => String(h.text).replace(/\s+/g, ' ').slice(0, 140));
  const replied = turns.filter(h => h.role !== 'user').slice(-2).map(h => (h.owner ? 'Вы: ' : 'ИИ: ') + String(h.text).replace(/\s+/g, ' ').slice(0, 160));
  return [asked.length > 1 ? 'Клиент писал: ' + asked.slice(-4, -1).map(s => '«' + s + '»').join(', ') : '', ...replied].filter(Boolean);
}
function chatLink(conv, channel, site) {
  const id = String(conv.key).split(':')[1] || '';
  if (/^tg/.test(conv.key) && /^\d+$/.test(id)) return 'tg://user?id=' + id;
  return site && conv.leadNumber ? site + '/owner.html#lead=' + conv.leadNumber : '';
}
function buildBrief({ conv, history, text, a, level, who = {}, items = [], attachments = [], channel, site, modelQuestion, orderTotal, cfg = DEFAULTS }) {
  const reason = a.reason;
  const question = String(modelQuestion || '').trim().slice(0, 300) || (level === 'L3'
    ? (reason === 'human_request' ? 'Подключитесь к диалогу и ответьте клиенту.' : `Подключитесь к диалогу: ${REASON[reason] ? REASON[reason].toLowerCase() : 'нужен человек'}.`)
    : reason === 'discount' ? `Согласовать клиенту скидку больше ${cfg.maxDiscountPct}%? Клиент пишет: «${String(text).slice(0, 160)}»`
    : reason === 'custom' ? `Можно ли сделать нестандартный размер / обрезку? Клиент пишет: «${String(text).slice(0, 160)}»`
    : `Что ответить клиенту на вопрос: «${String(text).slice(0, 200)}»?`);
  return {
    level, reason, reasonText: REASON[reason] || reason, at: new Date().toISOString(),
    customer: { name: who.name || '', id: conv.key, telegramUser: who.telegramUser || '', phone: who.phone || '' },
    channel: channel || conv.channel || '', essence: String(text).replace(/\s+/g, ' ').slice(0, 300), summary: summaryOf(history, text),
    items: items.map(i => [i.name || i.id, i.size ? String(i.size).split(' · ')[0] : ''].filter(Boolean).join(', ')).slice(0, 5),
    attachments: attachments.slice(0, 6), actions: (conv.data.actions || []).slice(-6).map(x => x.text),
    emotion: { level: a.emotion.level, label: a.emotion.label, cause: a.emotion.cause ? CAUSE_LABEL[a.emotion.cause] : '' },
    urgency: urgencyOf(level, a, orderTotal, cfg), recommendation: RECOMMEND[reason] || 'Ответьте клиенту по существу — ответ уйдёт в его чат.', question,
    stats: { attempts: a.attempts, failed: a.failed, successProbability: a.successProbability, elapsedSec: a.elapsedSec },
    link: { chat: chatLink(conv, channel, site) }
  };
}
function briefText(b, number, site) {
  const ch = { site: 'чат на сайте', bot: 'Telegram-бот', business: 'Telegram (ваш аккаунт)', telegram: 'Telegram' }[b.channel] || b.channel;
  const lines = [
    `${b.level === 'L3' ? '🚨 L3 · нужен человек' : '❓ L2 · вопрос владельцу'} — ${b.reasonText}`,
    `👤 ${[b.customer.name || 'Покупатель', b.customer.telegramUser ? '@' + b.customer.telegramUser : '', b.customer.phone].filter(Boolean).join(' · ')} · ${ch} · ${b.customer.id}`,
    `💬 Суть: ${b.essence}`,
    ...(b.summary.length ? ['📝 Кратко:', ...b.summary.map(s => '  ' + s)] : []),
    b.items.length ? '🛒 Товары: ' + b.items.join('; ') : '',
    b.attachments.length ? '📎 Вложения: ' + b.attachments.join(', ') : '',
    b.actions.length ? '✅ ИИ уже сделал: ' + b.actions.join('; ') : '',
    `⛔ Почему не решил сам: ${b.reasonText}${b.stats.failed ? ` (попыток без результата: ${b.stats.failed})` : ''}`,
    `🙂 Настроение: ${b.emotion.label}${b.emotion.cause ? ' — ' + b.emotion.cause : ''}`,
    `⏱ Срочность: ${b.urgency}`,
    `💡 Рекомендация: ${b.recommendation}`,
    `❗ Вопрос к вам: ${b.question}`,
    site && number ? `🔗 CRM: ${site}/owner.html#lead=${number}` : '',
    b.link.chat && /^tg:/.test(b.link.chat) ? `💬 Чат: ${b.link.chat}` : ''
  ];
  return lines.filter(Boolean).join('\n');
}

// ---------- the honest words for the buyer ----------
function ownerAvailable(cfg, now = new Date()) {
  const w = cfg.workingHours; if (!w) return null; // unknown: say nothing about hours
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: w.tz, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(now).map(x => [x.type, x.value]));
  const day = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday], hour = Number(parts.hour);
  return w.days.includes(day) && hour >= w.from && hour < w.to;
}
function hoursNote(cfg, now) {
  const open = ownerAvailable(cfg, now); if (open !== false) return '';
  const w = cfg.workingHours; return ` Сейчас нерабочее время — менеджер на связи с ${w.from}:00 до ${w.to}:00${w.tz === 'Europe/Moscow' ? ' по Москве' : ''}.`;
}
function clientText(level, { delivered, stored, channel, contacts = '', hasPhone, cfg = DEFAULTS, now = new Date(), reason } = {}) {
  const here = channel === 'site' ? 'здесь, в этом чате' : 'здесь';
  if (!stored) return `Не получилось передать ваш запрос менеджеру из-за технической ошибки — извините.${contacts ? ' Напишите ему напрямую: ' + contacts + '.' : ' Попробуйте написать чуть позже.'}`;
  if (level === 'L3') {
    const lead = reason === 'human_request' ? 'Передал ваш запрос менеджеру' : 'Этот вопрос должен решить менеджер — передал ему';
    if (!delivered) return `${lead} вместе с историей переписки, но мгновенно уведомить его сейчас не получилось, поэтому точное время ответа назвать не могу.${contacts ? ' Если срочно — напишите напрямую: ' + contacts + '.' : ''}${channel === 'site' && !hasPhone ? ' Можете оставить номер телефона — так с вами точно свяжутся.' : ''}`;
    return `${lead} вместе с историей переписки — повторять ничего не нужно. Он ответит вам ${here}.${hoursNote(cfg, now)} Пока менеджер не подключился, я не буду вмешиваться в диалог.${channel === 'site' && !hasPhone ? ' Если удобнее звонок — оставьте номер телефона.' : ''}`;
  }
  // L2: the assistant keeps the conversation; only the delivery status is added when it matters.
  if (!delivered) return 'Вопрос сохранён, но мгновенно передать его прямо сейчас не получилось — точное время ответа назвать не могу.';
  return hoursNote(cfg, now).trim();
}
const ACK = 'Ваше сообщение передано менеджеру вместе с историей переписки, он ответит здесь.';

// ---------- escalation (lead + notification + state) ----------
async function deliveryStatus(p, key) {
  const n = (await p.query('SELECT id,telegram_status FROM mirazh_notifications WHERE dedupe_key=$1', [key])).rows[0];
  if (!n) return false;
  if (n.telegram_status === 'sent') return true;
  try { return !!(await p.query('SELECT 1 FROM mirazh_push_sent WHERE notification_id=$1', [n.id])).rows.length; } catch { return false; }
}
// ctx: handler context (pool, createLead, notify, limit, siteUrl, contacts); opts: conv, history, text, a, level, who, items, attachments, channel, extra (lead fields)
async function escalate(ctx, opts) {
  const p = ctx.pool, cfg = opts.cfg || await config(p), { conv, a } = opts;
  const level = opts.level || (a.level === 'L3' ? 'L3' : 'L2');
  const brief = buildBrief({ ...opts, level, site: ctx.siteUrl, cfg });
  let lead = null, stored = false, delivered = false, appended = false;
  // One open escalation per conversation: a new question is added to it, the level only goes up.
  if (conv.leadId) {
    const r = (await p.query('SELECT id,number,status,details FROM mirazh_leads WHERE id=$1', [conv.leadId])).rows[0];
    if (r && (r.status === 'new' || r.status === 'in_work')) lead = r;
  }
  if (lead) {
    const d = lead.details || {}, prev = d.escalation || {}, up = level === 'L3' || prev.level === 'L3' ? 'L3' : 'L2';
    const followups = [...(d.followups || []), { text: String(opts.text).slice(0, 500), at: brief.at, level }].slice(-20);
    const sub = up === 'L3' ? 'handoff' : d.sub;
    await p.query('UPDATE mirazh_leads SET details=$2,updated_at=now() WHERE id=$1', [lead.id, JSON.stringify({ ...d, sub, followups, escalation: { ...brief, level: up, eventId: prev.eventId } })]);
    const key = 'esc:' + lead.id + ':' + followups.length;
    await ctx.notify({ key, category: 'lead', severity: up === 'L3' ? 'critical' : 'warning', title: `${up === 'L3' ? '🚨 Нужен человек' : '❓ Новый вопрос'} · ${lead.number}`, body: briefText({ ...brief, level: up }, lead.number, ctx.siteUrl) + '\n↩️ Ответьте на это сообщение — ответ уйдёт покупателю.' });
    stored = true; appended = true; delivered = await deliveryStatus(p, key);
  } else {
    try {
      await ctx.limit('esc:' + conv.key, cfg.handoffsPerHour, 60);
      lead = await ctx.createLead({ kind: level === 'L3' ? 'handoff' : 'ask', comment: String(opts.text || brief.essence).slice(0, 1000) || brief.reasonText, items: (opts.items || []).map(i => ({ id: i.id, size: i.size, qty: i.qty || 1 })), ...(opts.extra || {}) }, { escalation: brief });
      stored = true; delivered = await deliveryStatus(p, 'lead:' + lead.id);
    } catch (e) { stored = !!(e && e.status === 429 && conv.leadId); }
  }
  const eventLevel = level;
  if (stored && lead) {
    const autoJustified = ['human_request', 'fraud', 'legal', 'finance', 'commercial'].includes(a.reason) || null;
    if (!appended) event(conv, 'escalation', { level: eventLevel, reason: a.reason, leadId: lead.id, data: { delivered, justified: autoJustified, intent: a.intent, emotion: a.emotion.level, failed: a.failed } });
    else event(conv, 'escalation_followup', { level: eventLevel, reason: a.reason, leadId: lead.id, data: { delivered } });
    conv.leadId = lead.id; conv.leadNumber = lead.number;
    conv.level = conv.level === 'L3' && conv.state === 'WAITING_FOR_OWNER' ? 'L3' : eventLevel; conv.reason = a.reason;
    if (conv.state !== 'WAITING_FOR_OWNER' || eventLevel === 'L3') { transition(conv, 'WAITING_FOR_OWNER', a.reason); conv.data.waitingSince = new Date().toISOString(); }
    conv.data.lastAckAt = new Date().toISOString();
    const issue = conv.data.issue; if (issue && !issue.closed) { issue.escalated = true; issue.level = eventLevel; issue.leadId = lead.id; }
    action(conv, `Передано владельцу (${eventLevel}): ${brief.reasonText}`);
  }
  const text = clientText(level, { delivered, stored, channel: opts.channel, contacts: opts.contacts || '', hasPhone: !!(opts.who && opts.who.phone), cfg, reason: a.reason });
  return { lead, stored, delivered, appended, level, brief, clientText: text };
}
// A buyer's message while a person is awaited or in charge: added to the request and sent to the owner (never answered by the AI).
async function forward(ctx, conv, text, { who = {}, ack = false } = {}) {
  const p = ctx.pool;
  if (conv.leadId) {
    const lead = (await p.query('SELECT id,number,details FROM mirazh_leads WHERE id=$1', [conv.leadId])).rows[0];
    if (lead) {
      const d = lead.details || {}, followups = [...(d.followups || []), { text: String(text).slice(0, 500), at: new Date().toISOString(), level: 'msg' }].slice(-20);
      await p.query('UPDATE mirazh_leads SET details=$2,updated_at=now() WHERE id=$1', [lead.id, JSON.stringify({ ...d, followups })]);
      const key = 'esc-msg:' + lead.id + ':' + createHash('sha1').update(String(text) + followups.length).digest('hex').slice(0, 12);
      await ctx.notify({ key, category: 'lead', severity: 'warning', title: `💬 Клиент пишет · ${lead.number}`, body: `${who.name || 'Покупатель'}: «${String(text).slice(0, 600)}»\nДиалог ведёт ${conv.state === 'HUMAN_ACTIVE' ? 'человек' : 'менеджер (ожидается)'} — ИИ не отвечает.\n↩️ Ответьте на это сообщение — ответ уйдёт покупателю.` });
      event(conv, 'forwarded', { leadId: lead.id });
      return { delivered: await deliveryStatus(p, key), reply: ack ? ACK : null };
    }
  }
  return { delivered: false, reply: null };
}
// The owner answered through the CRM / Telegram: an L3 conversation now belongs to the person; an L2 question is answered and the AI continues.
async function ownerReplied(p, chatKey, lead) {
  if (!chatKey) return null;
  const conv = await load(p, chatKey), sub = lead && lead.details && lead.details.sub;
  const waited = conv.data.waitingSince ? Date.now() - Date.parse(conv.data.waitingSince) : null;
  if (conv.level === 'L3' || sub === 'handoff') { transition(conv, 'HUMAN_ACTIVE', 'owner answered'); conv.data.humanAt = new Date().toISOString(); }
  else { transition(conv, 'AI_ACTIVE', 'owner answered the question'); conv.level = null; }
  const issue = conv.data.issue; if (issue && !issue.closed && issue.escalated) { issue.ownerAnswered = true; }
  conv.data.promises = [];
  event(conv, 'owner_answered', { leadId: lead && lead.id, data: { waitedMs: waited } });
  await save(p, conv); return conv.state;
}
// Owner commands: hand the chat back to the AI, take it, or mark it solved. Accepts a lead (number or id) or a chat key.
async function setState(p, { leadNumber, leadId, chatKey }, to, by) {
  let key = chatKey, lead = null;
  if (!key) {
    lead = (await p.query('SELECT id,number,status,details FROM mirazh_leads WHERE ' + (leadId ? 'id=$1' : 'number=$1'), [leadId || leadNumber])).rows[0];
    if (!lead) throw Object.assign(new Error('Заявка не найдена'), { status: 404 });
    const d = lead.details || {}; key = d.chatKey || (d.visitorId ? 'web:' + d.visitorId : d.telegramChat ? 'tg:' + d.telegramChat : '');
  }
  if (!key) throw Object.assign(new Error('У этой заявки нет диалога'), { status: 409 });
  const conv = await load(p, key);
  if (!['AI_ACTIVE', 'HUMAN_ACTIVE', 'RESOLVED'].includes(to)) throw Object.assign(new Error('Неизвестное состояние'), { status: 400 });
  if (to === 'AI_ACTIVE' && conv.state === 'RESOLVED') transition(conv, 'REOPENED', 'owner');
  if (!transition(conv, to, 'owner: ' + (by || ''))) throw Object.assign(new Error(`Нельзя перевести диалог из «${STATE_LABEL[conv.state]}» в «${STATE_LABEL[to]}»`), { status: 409 });
  if (to === 'HUMAN_ACTIVE') conv.data.humanAt = new Date().toISOString();
  if (to === 'AI_ACTIVE') { conv.level = null; event(conv, 'returned_to_ai', { reason: 'owner' }); }
  if (to === 'RESOLVED') { const i = conv.data.issue; if (i && !i.closed && i.escalated) i.ownerAnswered = true; closeIssue(conv, null, 'owner resolved'); event(conv, 'resolved', { reason: 'owner' }); }
  await save(p, conv);
  return { chatKey: key, state: conv.state, label: STATE_LABEL[conv.state] };
}
// Lead status in the CRM moves the conversation: «в работе» on an L3 = a person has it; «завершена/отменена» = resolved.
async function leadStatus(p, leadId, status) {
  const lead = (await p.query('SELECT id,details FROM mirazh_leads WHERE id=$1', [leadId])).rows[0]; if (!lead) return null;
  const d = lead.details || {}, key = d.chatKey || (d.visitorId ? 'web:' + d.visitorId : d.telegramChat ? 'tg:' + d.telegramChat : '');
  if (!key) return null;
  const conv = await load(p, key); if (conv._new || conv.leadId !== lead.id) return null;
  if ((status === 'done' || status === 'canceled') && conv.state !== 'RESOLVED') { const i = conv.data.issue; if (i && !i.closed && i.escalated && status === 'done') i.ownerAnswered = true; closeIssue(conv, null, 'lead ' + status); transition(conv, 'RESOLVED', 'lead ' + status); }
  if (status === 'in_work' && conv.level === 'L3' && conv.state === 'WAITING_FOR_OWNER') { transition(conv, 'HUMAN_ACTIVE', 'lead in work'); conv.data.humanAt = new Date().toISOString(); }
  await save(p, conv); return conv.state;
}
async function feedback(p, leadId, justified) {
  const rows = (await p.query("SELECT id,data FROM mirazh_conv_events WHERE kind='escalation' AND lead_id=$1", [leadId])).rows;
  if (!rows.length) throw Object.assign(new Error('Для этой заявки нет эскалации'), { status: 404 });
  for (const r of rows) await p.query('UPDATE mirazh_conv_events SET data=$2 WHERE id=$1', [r.id, JSON.stringify({ ...(r.data || {}), justified: !!justified, ratedByOwner: true })]);
  return rows.length;
}
async function rate(p, chatKey, score) {
  const s = Math.round(Number(score)); if (!(s >= 1 && s <= 5)) throw Object.assign(new Error('Оценка от 1 до 5'), { status: 400 });
  await p.query('INSERT INTO mirazh_conv_events(id,chat_key,kind,data) VALUES($1,$2,$3,$4)', [randomUUID(), chatKey, 'rating', JSON.stringify({ score: s })]);
}
// Stale open questions are closed for the statistics (the buyer simply left).
async function sweep(p, cfg) {
  const rows = (await p.query('SELECT chat_key FROM mirazh_conversations WHERE updated_at < $1 AND updated_at > $2 LIMIT 200', [new Date(Date.now() - cfg.issueIdleMinutes * 60000), new Date(Date.now() - 30 * 86400000)])).rows;
  for (const r of rows) {
    const conv = await load(p, r.chat_key), i = conv.data.issue;
    if (!i || i.closed || (i.escalated && conv.state === 'WAITING_FOR_OWNER')) continue;
    closeIssue(conv, null, 'idle'); await save(p, conv);
  }
}

// ---------- CRM quality metrics ----------
async function metrics(p, { days = 30 } = {}) {
  const cfg = await config(p);
  try { await sweep(p, cfg); } catch {}
  days = Math.min(365, Math.max(1, Number(days) || 30));
  const since = new Date(Date.now() - days * 86400000);
  const ev = (await p.query('SELECT kind,level,reason,lead_id,data,created_at FROM mirazh_conv_events WHERE created_at > $1', [since])).rows;
  const of = k => ev.filter(e => e.kind === k);
  const closed = of('issue_closed'), resolved = closed.filter(e => e.data.resolved), autonomous = resolved.filter(e => e.data.autonomous);
  const esc = of('escalation'), justified = esc.filter(e => e.data.justified === true).length, unjustified = esc.filter(e => e.data.justified === false).length;
  const mean = xs => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
  const tokens = of('ai_call').reduce((s, e) => s + (Number(e.data.tokens) || 0), 0);
  const ratings = of('rating').map(e => Number(e.data.score)).filter(Boolean), implicit = closed.map(e => e.data.csat).filter(Boolean);
  const turns = of('turn'), byLevel = { L0: 0, L1: 0, L2: 0, L3: 0 }; for (const t of turns) if (t.level in byLevel) byLevel[t.level]++;
  const open = (await p.query("SELECT chat_key,channel,state,level,reason,lead_number,data,state_at FROM mirazh_conversations WHERE state IN ('WAITING_FOR_OWNER','HUMAN_ACTIVE','AI_RESOLVING') ORDER BY state_at DESC LIMIT 50")).rows
    .map(r => ({ chatKey: r.chat_key, channel: r.channel, state: r.state, stateLabel: STATE_LABEL[r.state], level: r.level, reason: r.reason, reasonText: REASON[r.reason] || r.reason || '', leadNumber: r.lead_number, since: r.state_at, question: (r.data && r.data.issue && r.data.issue.text) || '' }));
  const unresolvedOpen = open.filter(o => o.state === 'WAITING_FOR_OWNER').length + closed.filter(e => !e.data.resolved).length;
  const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : null;
  return {
    days, issues: closed.length, resolved: resolved.length,
    autonomousRate: pct(autonomous.length, closed.length),                     // доля самостоятельно решённых обращений
    escalations: esc.length, justifiedRate: pct(justified, esc.length), unjustifiedRate: pct(unjustified, esc.length), unratedEscalations: esc.length - justified - unjustified,
    escalationsByLevel: { L2: esc.filter(e => e.level === 'L2').length, L3: esc.filter(e => e.level === 'L3').length },
    preventedEscalations: of('escalation_prevented').length,
    avgResolutionSec: (m => m === null ? null : Math.round(m / 1000))(mean(resolved.map(e => Number(e.data.durationMs) || 0))),
    avgOwnerResponseMin: (m => m === null ? null : Math.round(m / 60000))(mean(of('owner_answered').map(e => Number(e.data.waitedMs)).filter(Number.isFinite))),
    repeats: of('repeat').length, loops: of('loop').length + esc.filter(e => e.reason === 'deadlock').length, unresolved: unresolvedOpen, techErrors: of('tool_error').length,
    satisfaction: { explicit: mean(ratings) === null ? null : Math.round(mean(ratings) * 10) / 10, ratings: ratings.length, implicit: mean(implicit) === null ? null : Math.round(mean(implicit) * 10) / 10 },
    tokensPerResolved: resolved.length ? Math.round(tokens / resolved.length) : null, tokens,
    turnsByLevel: byLevel, open, config: cfg
  };
}
function metricsText(m) {
  const v = (x, s = '') => x === null || x === undefined ? '—' : x + s;
  return [`Качество ИИ-менеджера за ${m.days} дн.`, `Обращений: ${m.issues}, решено: ${m.resolved}`, `Решено самостоятельно: ${v(m.autonomousRate, '%')}`,
    `Эскалаций: ${m.escalations} (L2 ${m.escalationsByLevel.L2}, L3 ${m.escalationsByLevel.L3}); обоснованных ${v(m.justifiedRate, '%')}, необоснованных ${v(m.unjustifiedRate, '%')}, без оценки ${m.unratedEscalations}`,
    `Предотвращено лишних передач: ${m.preventedEscalations}`, `Среднее время решения: ${v(m.avgResolutionSec, ' с')}; ваш средний ответ: ${v(m.avgOwnerResponseMin, ' мин')}`,
    `Повторных вопросов: ${m.repeats}, зацикливаний: ${m.loops}, нерешённых: ${m.unresolved}, тех. ошибок: ${m.techErrors}`,
    `Удовлетворённость: ${v(m.satisfaction.explicit)} (${m.satisfaction.ratings} оценок), по диалогам ${v(m.satisfaction.implicit)}`, `Токенов на решённое обращение: ${v(m.tokensPerResolved)}`,
    m.open.length ? `Сейчас открыто: ${m.open.map(o => (o.leadNumber || o.chatKey) + ' — ' + o.stateLabel).slice(0, 8).join('; ')}` : 'Открытых передач нет'].join('\n');
}
module.exports = { DEFAULTS, STATES, STATE_LABEL, REASON, config, saveConfig, validateConfig, similarity, norm, emotionOf, humanRequest, assess, commitUser, answered, toolResult, aiCall, prevented, askedKnown, modelNotes,
  blank, load, save, transition, gate, escalate, forward, ownerReplied, setState, leadStatus, feedback, rate, metrics, metricsText, buildBrief, briefText, clientText, ownerAvailable, closeIssue, event, action, ACK, sweep };
