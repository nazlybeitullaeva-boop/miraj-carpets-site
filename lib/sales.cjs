'use strict';
// The sales flow of the ИИ-менеджер «Kilim»: what stage the buyer is at, what they want, what was already shown,
// rejected, sent and quoted. Everything here is plain code over the live catalogue — no model, no tokens — so the
// model only writes short human text, and prices, characteristics, photos and the stage never depend on its memory.
//
// - Stage of the sale (10 stages, see STAGES) is kept per chat in mirazh_ai_state and moves forward on clear signals.
// - Preferences (size, budget, colours, style, room, country, shape, material, colours to avoid) accumulate over the dialogue.
// - Recommendations: shown, rejected and the last batch (so «второй» / «№3» point at the right carpet) — never repeated without reason.
// - Media: which photos/videos of which carpet were already sent — never sent twice.
// - Quoted prices: if a price changed in the CRM since it was named, the buyer is told the current one.
// - Owner's sales rules (discounts, bargaining, number of options, extra instructions) live in mirazh_settings 'sales-rules'
//   and are edited in the cabinet: no code and no prompt editing.

const STAGES = ['start', 'needs', 'selection', 'interest', 'objections', 'negotiation', 'ready', 'handoff', 'awaiting_payment', 'paid', 'delivery', 'done'];
const LEGACY_STAGE = { refine: 'selection', presentation: 'interest', intent: 'ready', terms: 'negotiation', checkout: 'ready' };
const STAGE_LABEL = {
  start: 'Новое обращение',
  needs: 'Выявление потребностей',
  selection: 'Персональный подбор',
  interest: 'Заинтересованность',
  objections: 'Работа с возражениями',
  negotiation: 'Согласование цены',
  ready: 'Готов к покупке',
  handoff: 'Передан владельцу',
  awaiting_payment: 'Ожидает оплаты',
  paid: 'Оплачен',
  delivery: 'Доставка',
  done: 'Сделка завершена'
};
const normalizeStage = s => STAGES.includes(s) ? s : (LEGACY_STAGE[s] || 'start');
const rank = s => Math.max(0, STAGES.indexOf(normalizeStage(s)));
const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
const sizeOf = label => String(label || '').split(' · ')[0];

// ---------- owner's rules ----------
const DEFAULT_RULES = {
  pickCount: 3, // max 3 best-matched models on first selection (Master Sales Intelligence standard)
  discount: { enabled: true, percent: 10, conditions: 'при оформлении заказа в течение суток после консультации или при покупке двух ковров; скидки не суммируются' },
  bargain: 'owner', // 'owner' — any request above the rules goes to the owner; 'none' — the price is final, politely say so
  delivery: '', // extra delivery terms from the owner (added to the shop facts)
  notes: '', // free-form instructions from the owner for the manager
  delay: {
    enabled: true,
    normalMinSec: 8,
    normalMaxSec: 12,
    selectionMinSec: 120,
    selectionMaxSec: 180
  }
};
const clip = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);
const clampInt = (v, lo, hi, fb) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb; };
function normalizeRules(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}, d = r.discount && typeof r.discount === 'object' ? r.discount : {};
  const dl = r.delay && typeof r.delay === 'object' ? r.delay : {};
  const pct = Number(d.percent);
  const nMin = clampInt(dl.normalMinSec, 0, 60, DEFAULT_RULES.delay.normalMinSec);
  const nMax = Math.max(nMin, clampInt(dl.normalMaxSec, 0, 90, DEFAULT_RULES.delay.normalMaxSec));
  const sMin = clampInt(dl.selectionMinSec, 0, 600, DEFAULT_RULES.delay.selectionMinSec);
  const sMax = Math.max(sMin, clampInt(dl.selectionMaxSec, 0, 900, DEFAULT_RULES.delay.selectionMaxSec));
  return {
    pickCount: [2, 3, 4, 5, 6].includes(Number(r.pickCount)) ? Number(r.pickCount) : DEFAULT_RULES.pickCount,
    discount: {
      enabled: d.enabled === undefined ? DEFAULT_RULES.discount.enabled : d.enabled === true,
      percent: Number.isFinite(pct) && pct >= 0 && pct <= 50 ? Math.round(pct) : DEFAULT_RULES.discount.percent,
      conditions: d.conditions === undefined ? DEFAULT_RULES.discount.conditions : clip(d.conditions, 400)
    },
    bargain: r.bargain === 'none' ? 'none' : 'owner',
    delivery: clip(r.delivery, 800),
    notes: clip(r.notes, 1500),
    delay: {
      enabled: dl.enabled === undefined ? DEFAULT_RULES.delay.enabled : dl.enabled === true,
      normalMinSec: nMin,
      normalMaxSec: nMax,
      selectionMinSec: sMin,
      selectionMaxSec: sMax
    }
  };
}
async function loadRules(p) {
  if (!p) return normalizeRules(null);
  try { return normalizeRules((await p.query("SELECT value FROM mirazh_settings WHERE key='sales-rules'")).rows[0]?.value); }
  catch { return normalizeRules(null); }
}
async function saveRules(c, user, body) {
  const before = (await c.query("SELECT value FROM mirazh_settings WHERE key='sales-rules'")).rows[0]?.value || null;
  // Кабинет присылает только изменённые правила: остальные (число моделей в подборке, задержки, доставка)
  // сохраняются как есть, а не сбрасываются к заводским.
  const prev = before && typeof before === 'object' ? before : {};
  const patch = body && body.rules && typeof body.rules === 'object' ? body.rules : {};
  const merged = { ...prev, ...patch };
  for (const k of ['discount', 'delay']) {
    if (prev[k] && typeof prev[k] === 'object') merged[k] = { ...prev[k], ...(patch[k] && typeof patch[k] === 'object' ? patch[k] : {}) };
  }
  const value = normalizeRules(merged);
  await c.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('sales-rules',$1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()", [JSON.stringify(value), user.id]);
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)', [require('node:crypto').randomUUID(), user.id, 'sales-rules', null, JSON.stringify(before), JSON.stringify(value)]);
  return value;
}
// Discount lines for the facts — the model sees them only once the buyer is really choosing a carpet.
function discountFacts(rules) {
  const d = rules.discount;
  const above = rules.bargain === 'none' ? 'Других скидок и торга нет: цена окончательная, вежливо так и скажи.' : 'Скидку больше или на других условиях, торг и индивидуальные условия решает только владелец магазина: такой вопрос передавай (handoff), сумму не меняй сам.';
  return (d.enabled && d.percent > 0 ? `Скидка ${d.percent}%${d.conditions ? ': ' + d.conditions : ''}. Сумму со скидкой окончательно подтверждает менеджер. ` : 'Скидок сейчас нет. ') + above;
}

// ---------- state ----------
const fresh = () => ({ purchaseSessionId: 'ps-' + Date.now().toString(36), sessionStartedAt: new Date().toISOString(), stage: 'start', prefs: {}, contexts: {}, archivedSessions: [], shown: [], rejected: [], batch: [], focus: null, likedId: null, sent: {}, quoted: {}, asked: 0, pendingSessionConfirm: false, at: null });
function normState(s) {
  const out = { ...fresh(), ...(s && typeof s === 'object' ? s : {}) };
  out.stage = normalizeStage(out.stage);
  for (const k of ['shown', 'rejected', 'batch']) out[k] = Array.isArray(out[k]) ? out[k].filter(x => typeof x === 'string').slice(-80) : [];
  out.prefs = out.prefs && typeof out.prefs === 'object' ? out.prefs : {};
  out.sent = out.sent && typeof out.sent === 'object' ? out.sent : {};
  out.quoted = out.quoted && typeof out.quoted === 'object' ? out.quoted : {};
  return out;
}
// A buyer who comes back after a long pause starts the conversation again, but keeps what they liked and rejected.
function resume(state) {
  const days = state.at ? (Date.now() - Date.parse(state.at)) / 86400000 : 0;
  if (days > 3 && rank(state.stage) >= rank('checkout')) return { ...state, stage: state.focus ? 'interest' : 'needs', returned: true };
  if (days > 0.5 && state.stage !== 'start') return { ...state, returned: true };
  return state;
}
async function loadState(p, key) {
  try {
    const row = (await p.query('SELECT state, version FROM mirazh_ai_state WHERE chat_key=$1', [key])).rows[0];
    const state = resume(normState(row?.state));
    state._version = Number.isInteger(row?.version) ? row.version : undefined; // нужна для оптимистичной блокировки
    return state;
  } catch { return fresh(); }
}
// Two requests of the same buyer can be handled in parallel (double click, site + Telegram). Saving the whole
// state object last-write-wins would silently drop one of them, so the row carries a version: the update applies
// only if nobody else saved in between, otherwise the two states are merged and saved again.
function mergeStates(latest, mine) {
  const a = normState(latest), b = normState(mine);
  const union = (x, y) => [...new Set([...(x || []), ...(y || [])])];
  const stage = rank(b.stage) >= rank(a.stage) ? b.stage : a.stage;
  return {
    ...a,
    ...b,
    stage,
    prefs: { ...a.prefs, ...b.prefs },
    shown: union(a.shown, b.shown).slice(-80),
    rejected: union(a.rejected, b.rejected).slice(-80),
    batch: (b.batch && b.batch.length) ? b.batch : a.batch,
    focus: b.focus || a.focus,
    likedId: b.likedId || a.likedId,
    sent: { ...a.sent, ...b.sent },
    quoted: { ...a.quoted, ...b.quoted },
    contexts: { ...a.contexts, ...b.contexts },
    purchaseSessionId: a.purchaseSessionId,   // сессия покупки не должна меняться при слиянии
    sessionStartedAt: a.sessionStartedAt,
    asked: Math.max(a.asked || 0, b.asked || 0),
    pendingSessionConfirm: b.pendingSessionConfirm ?? a.pendingSessionConfirm,
    archivedSessions: union(a.archivedSessions || [], b.archivedSessions || []).slice(-20)
  };
}
async function saveState(p, key, state) {
  let s = { ...normState(state), returned: undefined, _version: undefined, at: new Date().toISOString() };
  // Keep the row small: the last 40 shown/rejected models, media of the last 10 carpets, prices of the last 20.
  s.shown = s.shown.slice(-40); s.rejected = s.rejected.slice(-40);
  s.sent = Object.fromEntries(Object.entries(s.sent).slice(-10)); s.quoted = Object.fromEntries(Object.entries(s.quoted).slice(-20));
  let version = Number.isInteger(state && state._version) ? state._version : null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (version === null) {
      // Новая строка: вставка; если её успел создать параллельный запрос — уходим на ветку слияния.
      const ins = await p.query('INSERT INTO mirazh_ai_state(chat_key,state,version,updated_at) VALUES($1,$2,1,now()) ON CONFLICT (chat_key) DO NOTHING', [key, JSON.stringify(s)]);
      if (ins.rowCount) return;
      version = null;
    } else {
      const upd = await p.query('UPDATE mirazh_ai_state SET state=$2, version=version+1, updated_at=now() WHERE chat_key=$1 AND version=$3', [key, JSON.stringify(s), version]);
      if (upd.rowCount) return;
    }
    const row = (await p.query('SELECT state, version FROM mirazh_ai_state WHERE chat_key=$1', [key])).rows[0];
    if (!row) { version = null; continue; }
    s = mergeStates(row.state, s);
    if (!Number.isInteger(row.version)) { version = null; continue; }
    version = row.version;
  }
  // Не удалось за 3 попытки — пишем как есть, чтобы не потерять реплику покупателя.
  await p.query('INSERT INTO mirazh_ai_state(chat_key,state,version,updated_at) VALUES($1,$2,1,now()) ON CONFLICT (chat_key) DO UPDATE SET state=EXCLUDED.state, version=mirazh_ai_state.version+1, updated_at=now()', [key, JSON.stringify(s)]);
}
// Stages only move forward on their own (a buyer at «terms» who asks for other carpets goes back to «refine» explicitly).
function advance(state, stage) { const st = normalizeStage(stage); if (rank(st) > rank(state.stage)) state.stage = st; return state; }

// ---------- signals in the buyer's message (q is normalised: lower case, ё→е) ----------
const SIG = {
  unsure: /(не знаю|не определил|не решил|затрудняюсь|посоветуй|подскажите что|помогите (выбрать|подобрать)|что (бы )?(вы )?посовет|что (можете )?предлож|какой (лучше )?выбрать|с чего начать)/,
  wants: /(ищу|ищем|нуж(ен|на|но|ны)|хочу|хотел[аи]? бы|подбер|подобрать|интересу(ет|ют) ков|ковер (в|для|на)|ковры (в|для|на)|ковр[иы]к)/,
  question: /(как |почему|зачем|что лучше|какой лучше|подойдет ли|можно ли|ухаж|чист|стира|ворс|материал|из чего|аллерг|тепл\S* пол)/,
  more: /(еще вариант|другие вариант|друг(ие|ое|ой)\b|что.?нибудь (еще|другое)|покажите еще|есть еще|еще (есть|покажите|предложите)|больше вариант|другой вариант)/,
  negative: /(?:^|[^а-яa-z0-9])(?:не (?:нрав|понрав|то(?=[^а-яa-z0-9]|$)|подход|подош|совсем то|мое|моё|устраива|впечатл|очень)|ничего не|скучн|слишком (?:ярк|темн|светл|дорог|пестр|мелк|крупн))/,
  media: /(еще фото|больше фото|доп\S* фото|фото (в интерьере|вблизи|ворса|фактур|сзади|изнанк|основ)|други\S* фото|пришлите фото|покажите фото|скиньте фото|отправьте фото|видео|вблизи|ближе|крупн\S* план|фактур|как выглядит|в интерьере|живьем|вживую на фото|еще ракурс|ракурс)/,
  detail: /(подробнее|расскажите (про|о)|характеристик|что за ковер|состав|плотност|основа|страна|что можете сказать)/,
  like: /(нравится|понравил|симпатичн|красив|то что нужно|подходит|интересн|ничего такой|вот этот|этот хорош)/,
  buy: /((хочу|готов[аы]?|буду|давайте|можно)\s+(заказ|купит|оформ|брать|взять|беру)|оформ(ить|ите|ляем)\s+заказ|(^|\s)беру(\s|$)|(^|\s)возьму(\s|$)|заказываю|как (заказать|купить|оформить)|куплю)/,
  terms: /(доставк|доставит|сдэк|курьер|оплат|предоплат|наличи|в наличии|когда отправ|срок|привез|рассрочк|гарант|возврат)/,
  discount: /((сделайте|сделаете|дайте|дадите|можно|давайте)\s+(за\s+)?\d{1,2}(\s|$)|процент|скидк|уступ|торг|скинете|скиньте (цен|немн)|последн\S* цен|акци|промокод|сбавит)/,
  cheaper: /(?:такой\s+же|аналог|похож\S*|вариант\S*).{0,25}(?:подешевле|дешевле|бюджетн)|(?:подешевле|более\s+бюджетн|что.?нибудь\s+(?:по)?дешевле|есть\s+(?:ли\s+)?(?:по)?дешевле)/,
  done: /(получил[аи]?|пришел|привезли|доставили).{0,30}(ковер|заказ|все хорошо|спасибо)|(оплатил|перевел)/
};
const ORD = { 'перв': 1, 'втор': 2, 'трет': 3, 'четверт': 4, 'пят': 5, 'шест': 6, 'седьм': 7, 'восьм': 8 };
// «второй», «№3», «3-й», «вариант 4», «под номером 2», «последний», the model name or article of a shown carpet.
function pickRef(q, state, byId, pq) {
  // 1. «Тот, что понравился» / «понравившийся» → likedId or current focus
  if (/(?:тот|та|то|котор\S*|вариант\S*)\s*(?:,\s*)?(?:что\s+)?понрав|понравивш/i.test(q)) {
    const liked = state.likedId && byId.get(state.likedId);
    if (liked) return liked;
    const foc = state.focus && state.focus.id && byId.get(state.focus.id);
    if (foc) return foc;
  }
  // 2. Room-scoped reference: «первый для спальни», «второй в гостиную»
  let targetBatch = (state.batch || []).filter(id => byId.has(id));
  const roomHint = pq && pq.room;
  if (roomHint && state.contexts && state.contexts[roomHint] && Array.isArray(state.contexts[roomHint].batch) && state.contexts[roomHint].batch.length) {
    targetBatch = state.contexts[roomHint].batch.filter(id => byId.has(id));
  }
  if (targetBatch.length) {
    // Digits only when the message has no size or budget («2 на 3» is not «вариант 2»); ordinal words always.
    const m = pq && (pq.sz || pq.budget) ? null : q.match(/(?:^|\s|№|#)(?:номер\s*|вариант\s*|под номером\s*|модель\s*)?([1-9])(?:\s*-?\s*(?:й|ой|ий|ая|ое|ый))?(?=\s|$|[.,!?)])/);
    const n = m ? Number(m[1]) : (Object.entries(ORD).find(([w]) => new RegExp('(^|\\s)' + w + '(ый|ой|ий|ая|ое|ого|ому|ую|ым|ом)?(?=\\s|$|[.,!?)])').test(q)) || [])[1];
    if (n && n <= targetBatch.length) return byId.get(targetBatch[n - 1]);
    if (/(^|\s)последн(?:ий|его|ему|ем|яя|юю|ее)?(?=\s|$|[.,!?)])/.test(q)) return byId.get(targetBatch[targetBatch.length - 1]);
  }
  // 3. A model name or article of anything shown in this chat («AMIRAL 23408», «23408», «3444a»).
  const words = (pq && pq.words) || [];
  if (words.length) {
    for (const id of [...(state.batch || []), ...(state.shown || [])].reverse()) {
      const p = byId.get(id); if (!p) continue;
      const hay = `${p.name} ${p.sku}`.toLowerCase();
      if (words.some(w => w.length >= 4 && hay.includes(w))) return p;
    }
  }
  return null;
}
const MATERIALS = [[/шерст/, 'шерст'], [/вискоз/, 'вискоз'], [/полипропилен/, 'полипропилен'], [/полиэст/, 'полиэст'], [/акрил/, 'акрил'], [/хлоп/, 'хлоп'], [/бамбук/, 'бамбук'], [/хит.?сет/, 'хит']];
// Colours the buyer does NOT want: «не красный», «без красного», «синий цвет мне не нравится», «красный не подходит».
function avoidColors(q, COLORS) {
  const out = [];
  for (const [re, name] of COLORS) {
    const src = '(?:' + re.source.replace(/^\(\^\|\\s\)/, '') + ')';
    if (
      new RegExp('(?:^|\\s)(не|без|кроме|исключ\\S*)\\s+(?:[^\\s,;]+\\s+){0,2}' + src).test(q) ||
      new RegExp(src + '[^\\s,;]*(?:\\s+[^\\s,;]+){0,3}\\s+(?:не нрав|не подход|не хочу|не надо|не нужн|не рассматрив)').test(q)
    ) out.push(name);
  }
  return out;
}
// Preferences: every new message updates only what it names; the rest is remembered.
function mergePrefs(prefs, pq, q, COLORS) {
  const p = { ...prefs };
  const avoid = avoidColors(q, COLORS);
  if (pq.sz) { p.size = pq.sz; p.roomSize = !!pq.roomSize; }
  if (pq.budget) p.budget = pq.budget;
  const want = pq.colors.filter(c => !avoid.includes(c));
  if (want.length) {
    p.colors = want;
    // Never let generic warmPalette override an explicit color selection (e.g. red/wine/blue/green)!
    if (want.some(c => !/бежев|коричнев|золот/i.test(c))) delete p.warmPalette;
  }
  if (pq.specificShades && pq.specificShades.length) p.specificShades = pq.specificShades;
  if (pq.wantMedallion) p.wantMedallion = true;
  if (pq.ornamentType) p.ornamentType = pq.ornamentType;
  if (pq.wantSaturation) p.wantSaturation = pq.wantSaturation;
  if (pq.allowSizeFlex) p.allowSizeFlex = true;
  if (pq.allowShapeFlex) p.allowShapeFlex = true;
  if (pq.delegatedChoice) p.delegatedChoice = true;
  if (avoid.length) { p.avoid = [...new Set([...(p.avoid || []), ...avoid])].slice(-6); if (p.colors) p.colors = p.colors.filter(c => !avoid.includes(c)); }
  if (pq.design) p.design = pq.design;
  if (pq.room) p.room = pq.room;
  const countryCleared = /(?:стран\S*|производител\S*|происхождени\S*)\s+(?:не\s+принципиальн|не\s+важн|неважн|без\s+разниц|любая|любой)|(?:не\s+принципиальн\S*|не\s+важн\S*|неважн\S*|без\s+разниц\S*|люб\S*)\s+(?:стран\S*|производител\S*|кто\s+произвел)|не\s+обязательн\S*\s+(?:иран|турц|кита)/i.test(q);
  if (countryCleared) delete p.country;
  else if (pq.country) p.country = pq.country;
  if (pq.shape) p.shape = pq.shape;
  const mat = MATERIALS.find(([re]) => re.test(q));
  const matCleared = /(?:материал\S*|состав\S*)\s+(?:не\s+принципиальн|не\s+важн|неважн|без\s+разниц|любой)|(?:не\s+принципиальн\S*|не\s+важн\S*|люб\S*)\s+(?:материал\S*|состав\S*)/i.test(q);
  if (matCleared) { delete p.material; delete p.preferredMaterial; }
  else if (mat && !/(не|без)\s+\S*\s*$/.test(q.slice(0, q.search(mat[0])))) {
    // Separate hard material constraints from discussed/soft preferences:
    // discussing wool ("а шерсть лучше?", "шерсть или акрил?") is a soft preference, NOT a strict filter!
    const isMaterialQuestion = q.includes('?') || /(?:^|\s)(?:что скажете|как насчет|лучше ли|стоит ли|в чем разница|чем отлич|сравн|или\s+(?:акрил|вискоз|полиэст|полипроп|шерст|хлоп|бамбук|синтет))/i.test(q);
    const isStrictMaterial = !isMaterialQuestion && /(?:только|именно|обязательно|строго|нужен|хочу|ищу)\s+(?:из\s+)?(?:шерст|вискоз|полипропилен|полиэст|акрил|хлоп|бамбук|хит)/i.test(q);
    if (isStrictMaterial) { p.material = mat[1]; delete p.preferredMaterial; }
    else { p.preferredMaterial = mat[1]; }
  }
  if (/(дет(и|ей)|реб[её]н|малыш|кот|кошк|собак|животн|питом)/.test(q)) p.kids = true;
  if (/(без разницы|неважно|не важно|любой|любые)/.test(q)) p.open = true;
  return p;
}
const has = v => Array.isArray(v) ? v.length > 0 : !!v;
// The search the preferences describe, in the words parseQuery understands («2x3 иран красный классика спальня до 30000»).
function prefsQuery(prefs, skip = {}) {
  const t = [];
  if (prefs.size && !skip.sz) t.push(prefs.size.map(v => String(v).replace('.', ',')).join('x'));
  if (prefs.country && !skip.country) t.push(prefs.country.toLowerCase());
  if (prefs.shape && !skip.shape) t.push(prefs.shape);
  if (!skip.colors) for (const c of prefs.colors || []) t.push(c.toLowerCase().replace('ё', 'е'));
  if (prefs.design && !skip.design) t.push(prefs.design === 'Классический' ? 'классика' : 'современный');
  if (prefs.room && !skip.room) t.push(prefs.room.toLowerCase());
  if (prefs.budget && !skip.budget) t.push('до ' + prefs.budget);
  return t.join(' ');
}
function prefsText(prefs) {
  const t = [];
  if (prefs.size) t.push((prefs.roomSize ? 'ковёр под комнату, примерно ' : 'размер ') + prefs.size.map(v => String(v).replace('.', ',')).join('x') + ' м');
  if (prefs.budget) t.push('бюджет до ' + rub(prefs.budget));
  if (has(prefs.colors)) t.push('цвет: ' + prefs.colors.join(', ').toLowerCase());
  if (has(prefs.avoid)) t.push('НЕ хочет цвет: ' + prefs.avoid.join(', ').toLowerCase());
  if (prefs.design) t.push('стиль: ' + prefs.design.toLowerCase());
  if (prefs.room) t.push('помещение: ' + prefs.room.toLowerCase());
  if (prefs.country) t.push('страна: ' + prefs.country);
  if (prefs.shape) t.push('форма: ' + prefs.shape);
  if (prefs.material) t.push('материал: ' + prefs.material + '…');
  if (prefs.kids) t.push('дома дети или животные');
  return t.join('; ');
}
// Programmatic priority for needs discovery: require size + at least 1 more key parameter (budget/room/interior)
// unless buyer explicitly asks to show options now AND at least 2 parameters (or size/budget) are known.
// Never dump on a single preference, bare "хочу подобрать ковёр", or unknown size!
function readyToPick(prefs, state, q) {
  const s = String(q || '').toLowerCase();
  const known = ['budget', 'colors', 'design', 'room', 'country', 'shape', 'material'].filter(k => has(prefs[k])).length + (prefs.warmPalette ? 1 : 0);
  const delegated = /(?:любой[,\s]+(?:максимально\s+|наиболее\s+)?близк|максимально\s+близк\S*\s+к\s+моим|на\s+ваш\s+вкус|выберите\s+сами|подберите\s+(?:сами|любой|наиболее\s+близк|самый\s+близк|максимально\s+близк)|бери(?:те)?\s+ближайш|покажите\s+(?:самые\s+)?ближайш)/i.test(s);
  if (delegated && (prefs.size || prefs.budget || known >= 1)) return true;
  if (/(?:не знаю.{0,20}размер|какой размер|подскажите размер|помогите с размером)/i.test(s) && !prefs.size) return false;
  if (/(?:диван|кроват|стол)\S*\s+(?:шириной\s+|длиной\s+)?\d/.test(s) && !prefs.size) return false;
  const explicitShowNow = /(?:покажи(?:те)?\s+(?:что есть|варианты|ковры|модели|три|3|подборку|уже)|пришли(?:те)?\s+(?:варианты|фото|подборку)|дай(?:те)?\s+варианты|что есть в наличии|какие есть варианты|подбери(?:те)?\s+(?:уже|конкретн|три|3|два|2|варианты))/i.test(s);
  if (explicitShowNow && (prefs.size || prefs.budget || known >= 2)) return true;
  if (/(?:^|\s)(?:подбери(?:те)?|покажи(?:те)?|предложи(?:те)?|выбери(?:те)?)(?=\s|$|[.,!?])/i.test(s) && !/(?:хочу|помогите|поможете)\s+(?:подобрать|выбрать)/.test(s) && prefs.budget && known >= 2) return true;
  // Названный размер — достаточный повод показать варианты: это главный параметр ковра и шаг к покупке
  // (клиент не должен ждать анкету из бюджета и комнаты). Остальные параметры уточняются по ходу.
  if (prefs.size) return true;
  if (prefs.allowSizeFlex && (prefs.budget || has(prefs.colors) || known >= 2)) return true;
  if (prefs.open && prefs.size) return true;
  if (state.asked >= 4 && prefs.budget && known >= 2) return true;
  return false;
}
// One focused question about what is still unknown — never all at once, never what was already said.
function needsQuestion(prefs, state) {
  if (!prefs.room && !prefs.size && !has(prefs.colors) && !prefs.design) return 'Для какой комнаты выбираете ковёр?';
  if (!prefs.size) return 'Какой размер рассматриваете?';
  if (!prefs.budget) return 'На какой бюджет ориентируетесь?';
  if (!has(prefs.colors) && !prefs.design) return 'В каких оттенках оформлена комната?';
  return null;
}

// ---------- the carpet of interest: card, media, price changes ----------
function sizeFor(p, wanted, preferLabel) {
  const priced = p.sizes.filter(s => s.retailPrice);
  if (preferLabel) { const s = priced.find(x => x.label === preferLabel); if (s) return s; }
  if (wanted) {
    const near = priced.map(s => { const m = sizeOf(s.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/); if (!m) return null; const a = [m[1], m[2]].map(v => parseFloat(v.replace(',', '.'))); return [Math.min(Math.abs(a[0] - wanted[0]) + Math.abs(a[1] - wanted[1]), Math.abs(a[0] - wanted[1]) + Math.abs(a[1] - wanted[0])), s]; }).filter(Boolean).sort((a, b) => a[0] - b[0]);
    if (near.length && near[0][0] < 0.45) return near[0][1];
  }
  return null;
}
// Owner-approved description (published card text) in 1–2 sentences, or a summary made only of known characteristics.
function shortDescription(p, published) {
  const pub = String((published && published.description) || '').replace(/\s+/g, ' ').trim();
  if (pub) { const s = pub.match(/[^.!?]+[.!?]/g) || [pub]; let out = ''; for (const x of s) { if ((out + x).length > 280) break; out += x; } return (out || pub.slice(0, 280)).trim(); }
  const sp = p.specs || {}, parts = [];
  if (sp.design || (p.designs || [])[0]) parts.push(String(sp.design || p.designs[0]).replace(/^./, c => c.toUpperCase()) + ' дизайн');
  if ((p.colors || []).length) parts.push('цвета: ' + p.colors.join(', ').toLowerCase());
  if (sp.pile) parts.push('ворс ' + sp.pile);
  if (sp.pileType) parts.push(sp.pileType);
  if (sp.purpose) parts.push('подходит для: ' + sp.purpose);
  else if ((p.rooms || []).length) parts.push('подходит для: ' + p.rooms.join(', ').toLowerCase());
  if (sp.fringe) parts.push(sp.fringe);
  return parts.length ? parts.join('; ') + '.' : '';
}
const known = v => v && !/^(Уточняется|См\.)/i.test(String(v)) ? String(v) : '';
// Structured presentation of one carpet. Every value comes from the catalogue, the owner's price list and stock;
// a characteristic that is not in the database is simply not printed — never guessed.
function card(p, opts) {
  const { stockOf, size, published, quoted, siteUrl } = opts, sp = p.specs || {};
  const lines = [`Модель: ${p.name}${p.sku && !p.name.includes(p.sku.split('_')[0]) ? ' (арт. ' + p.sku + ')' : ''}`];
  const priced = p.sizes.filter(s => s.retailPrice);
  let priceNote = '';
  if (size) {
    lines.push(`Размер: ${sizeOf(size.label)}${/круглый|овальный|квадратный|дорожка/.test(String(size.label).split(' · ')[1] || '') ? ' (' + String(size.label).split(' · ')[1].replace('ковровая ', '') + ')' : ''}`);
    lines.push(`Стоимость: ${rub(size.retailPrice)}${size.perMeter ? ' за 1 м длины' : ''}${stockOf(size) ? ' · ' + stockOf(size).toLowerCase() : ''}`);
    const was = quoted && quoted.size === size.label && Number(quoted.price);
    if (was && was !== size.retailPrice) priceNote = `Обратите внимание: цена обновилась — сейчас ${rub(size.retailPrice)} (раньше называли ${rub(was)}).`;
  } else if (priced.length) {
    const shown = priced.slice().sort((a, b) => a.retailPrice - b.retailPrice).slice(0, 4);
    lines.push(`Размер: ${shown.map(s => sizeOf(s.label)).join(', ')}${priced.length > 4 ? ' и другие' : ''}`);
    lines.push(`Стоимость: ${shown.map(s => sizeOf(s.label) + ' — ' + rub(s.retailPrice) + (s.perMeter ? ' за 1 м' : '')).join('; ')}`);
  }
  const spec = [['Страна производства', known(p.country)], ['Состав', known(sp.material) || known(p.material)], ['Основа', known(sp.base)], ['Плотность', known(sp.density) || known(p.density)], ['Высота ворса', known(sp.pile) || known(p.pileHeight)]].filter(([, v]) => v);
  if (spec.length) { lines.push(''); for (const [k, v] of spec) lines.push(`${k}: ${v}`); }
  const descr = shortDescription(p, published);
  if (descr) lines.push('', 'Описание: ' + descr);
  if (priceNote) lines.push('', priceNote);
  lines.push('', `${siteUrl}/?product=${encodeURIComponent(p.id)}`);
  return lines.join('\n');
}
const isSupplier = s => /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(s || '');
// Every picture and video of a carpet, main photo first. Owner photos labelled «Интерьер: …» are AI visualisations
// and are always captioned as such. Keys make «already sent» checks exact.
function mediaOf(p, ownerPhotos, videos, siteUrl) {
  const out = [];
  const sup = (p.photos || []).map(x => x && x.src).filter(isSupplier);
  sup.forEach((src, i) => out.push({ key: 'p:' + src, type: 'photo', url: siteUrl + '/api/product?img=' + encodeURIComponent(src), kind: i === 0 ? 'main' : 'extra', caption: i === 0 ? p.name : `${p.name} — фото ${i + 1}` }));
  for (const ph of ownerPhotos || []) {
    const label = String(ph.label || 'Фото'), visual = /^интерьер/i.test(label) || /визуализ|ии\b|нейросет/i.test(label);
    const texture = /(фактур|ворс|вблизи|изнанк|основ|крупн)/i.test(label);
    out.push({ key: 'o:' + ph.id, type: 'photo', url: siteUrl + '/api/catalog?photo=' + encodeURIComponent(ph.id), kind: visual ? 'visual' : texture ? 'texture' : 'extra',
      caption: visual ? `${p.name} — визуализация в интерьере (${label.replace(/^интерьер:\s*/i, '')}), не фото товара` : `${p.name} — ${label}` });
  }
  for (const v of videos || []) out.push({ key: 'v:' + v, type: /\.mp4(\?|$)/i.test(v) ? 'video' : 'link', url: v, kind: 'video', caption: `${p.name} — видео` });
  if (!sup.length && out.length) { const first = out.find(x => x.type === 'photo' && x.kind !== 'visual'); if (first) first.kind = 'main'; }
  return out;
}
// Main photo for the presentation; 3–4 more for «ещё фото»: texture first, real photos, then video, then visualisations.
function pickMedia(all, sent, what) {
  const fresh = all.filter(m => !(sent || []).includes(m.key));
  if (what === 'main') return fresh.filter(m => m.kind === 'main').slice(0, 1);
  const order = { texture: 0, extra: 1, video: 2, visual: 3, main: 4 };
  const wantVideo = what === 'video', wantVisual = what === 'interior';
  const sorted = fresh.slice().sort((a, b) => (wantVideo ? (a.kind === 'video' ? -1 : 0) - (b.kind === 'video' ? -1 : 0) : 0) || (wantVisual ? (a.kind === 'visual' ? -1 : 0) - (b.kind === 'visual' ? -1 : 0) : 0) || order[a.kind] - order[b.kind]);
  // «ещё фото» — это 3–4 ракурса (ТЗ §12: не отправлять ненужные фотографии), много — только по «нравится».
  const maxPhotos = what === 'liked' ? 10 : 4;
  const photos = sorted.filter(m => m.type === 'photo').slice(0, maxPhotos), vids = sorted.filter(m => m.type !== 'photo').slice(0, 1);
  return wantVideo ? [...vids, ...photos] : [...photos, ...vids];
}
function mediaWish(q) { return /видео/.test(q) ? 'video' : /интерьер/.test(q) ? 'interior' : 'more'; }

// ---------- the owner's brief when a question is handed over ----------
function handoffBrief({ question, reason, state, product, size, history, client, channel, intent, desiredPrice, discountNote, city, siteUrl }) {
  const lines = ['КАРТОЧКА КВАЛИФИЦИРОВАННОГО КЛИЕНТА (KILIM AI)'];
  const name = (client && client.name) || 'не указано';
  const contact = client ? [client.phone, client.telegramUser ? '@' + client.telegramUser.replace(/^@/, '') : ''].filter(Boolean).join(' · ') : '';
  lines.push('Имя клиента: ' + name);
  if (channel) lines.push('Канал: ' + (channel === 'site' ? 'Чат на сайте' : channel === 'business' ? 'Telegram Business' : 'Telegram'));
  if (contact) lines.push('Контакт: ' + contact);
  const st = normalizeStage(state.stage);
  lines.push('Этап воронки: ' + (rank(st) + 1) + '. ' + STAGE_LABEL[st]);
  if (product) {
    lines.push(`Выбранный ковёр: ${product.name}`);
    lines.push(`Артикул: ${product.sku || product.id}`);
    if (size) lines.push(`Размер и цена: ${sizeOf(size.label)} — ${size.retailPrice ? rub(size.retailPrice) : 'по запросу'}`);
    const ph = (product.photos || []).find(x => x && x.src && !x.src.includes('photo-unavailable'));
    if (ph) lines.push('Фотография: ' + ph.src);
    if (siteUrl) lines.push('Карточка: ' + siteUrl.replace(/\/$/, '') + '/?product=' + encodeURIComponent(product.id) + '#catalog');
  }
  if (state.prefs && state.prefs.budget) lines.push('Бюджет: до ' + rub(state.prefs.budget));
  if (desiredPrice) lines.push('Желаемая цена клиента: ' + rub(desiredPrice));
  if (discountNote) lines.push('Скидка: ' + discountNote);
  if (city || (state.prefs && state.prefs.city)) lines.push('Город доставки: ' + (city || state.prefs.city));
  const pr = prefsText(state.prefs); if (pr) lines.push('Основные предпочтения: ' + pr);
  if (state.avoidMaterials && state.avoidMaterials.length) lines.push('Исключённые материалы: ' + state.avoidMaterials.join(', '));
  lines.push(`Нерешённый вопрос / запрос: ${String(question || '').replace(/\s+/g, ' ').slice(0, 300)}`);
  if (intent) lines.push('Намерение: ' + intent);
  if (reason) lines.push('Причина передачи: ' + reason);
  const actionMap = {
    owner: 'Связаться с клиентом лично и ответить на запрос.',
    discount: 'Согласовать или отклонить индивидуальное ценовое предложение.',
    delivery: 'Рассчитать нестандартную доставку и подтвердить сроки клиенту.',
    payment: 'Проверить поступление оплаты и подтвердить отгрузку.',
    returns: 'Согласовать условия возврата или обмена.',
    complaint: 'Разобрать претензию по заказу/товару и связаться с клиентом.',
    custom: 'Проверить возможность индивидуального заказа или опта.',
    product_data: 'Уточнить недостающую характеристику или снять видео ковра.'
  };
  lines.push('Следующее рекомендуемое действие: ' + (actionMap[reason] || 'Подтвердить наличие и завершить оформление с клиентом.'));
  if (history && history.length) lines.push('', 'Краткая сводка переписки:', ...history.slice(-8).map(h => (h.role === 'user' ? 'Клиент: ' : 'Консультант: ') + String(h.text).replace(/\s+/g, ' ').slice(0, 220)));
  return lines.join('\n').slice(0, 2400);
}
function handoffReason(q) {
  if (SIG.discount.test(q)) return 'индивидуальная скидка / торг';
  if (/видео/.test(q)) return 'клиент просит видео ковра';
  if (/(возврат|обмен|брак|жалоб|претензи)/.test(q)) return 'возврат, обмен или претензия';
  if (/(крым|севастопол|симфероп)/.test(q)) return 'доставка в Крым';
  if (/(опт|нестандарт|обрез|под размер|изготов)/.test(q)) return 'нестандартный размер или опт';
  if (/(срок|когда (привез|отправ|будет))/.test(q)) return 'сроки';
  return 'нет ответа в базе';
}
// Short guidance for the model at each stage (instead of a longer system prompt).
function stageNote(state, rules) {
  const s = normalizeStage(state.stage), n = rank(s) + 1;
  const base = `\nЭТАП ВОРОНКИ: ${n}. ${STAGE_LABEL[s]}.`;
  const prefs = prefsText(state.prefs);
  const pr = prefs ? `\nИЗВЕСТНО О КЛИЕНТЕ: ${prefs}. Не переспрашивай это.` : '';
  const guide = {
    start: ' Естественно поприветствуй и задай один уместный вопрос о главном (комната или размер). Не отправляй случайные ковры.',
    needs: ' Выясни только недостающие параметры. Без анкетирования и без упоминания скидок.',
    selection: ' Система отправит до 3 наиболее подходящих фото с номерами и ценами. Кратко поясни, почему подобраны именно эти варианты. Не повторяй шаблонно «Какой номер вам ближе?».',
    interest: ' Клиент заинтересовался конкретной моделью. Отвечай кратко и достоверно по ФАКТАМ, не перегружай лишними характеристиками. Скидки сам не предлагай.',
    objections: ' Клиент сомневается или возражает. Спокойно и уважительно разбери суть возражения (факты, AI-примерка, видео перед отправкой), без давления и без нового навязчивого подбора.',
    negotiation: ' Согласование цены и условий: опирайся строго на ФАКТЫ и ПРАВИЛА СКИДОК. Индивидуальную скидку передавай Кемалу.',
    ready: ' Клиент готов к покупке. Подтверди наличие и точную цену, назови условия доставки и оплаты, запроси недостающие данные одним списком.',
    handoff: ' Обращение передано Кемалу. Подтверди это спокойно и без лишних обещаний.',
    awaiting_payment: ' Заказ ожидает оплаты после подтверждения владельца.',
    paid: ' Оплата получена: поблагодари и подтверди дальнейший шаг по доставке.',
    delivery: ' Ковёр в доставке: отвечай по статусу и уходу.',
    done: ' Сделка завершена: поблагодари и помоги по вопросам ухода.'
  }[s] || '';
  const disc = rank(s) >= rank('interest') ? '\nПРАВИЛА СКИДОК (говори о скидке, только если клиент сам спросил или готов купить): ' + discountFacts(rules) : '\nСКИДКИ: сам не упоминай. Если клиент спрашивает о скидке до выбора ковра — скажи, что условия обсудим после выбора модели.';
  const owner = rules.notes ? '\nПРАВИЛА ВЛАДЕЛЬЦА: ' + rules.notes : '';
  // Клиент уже передан Кемалу: ассистент не собирает данные и не повторяет условия заказа.
  const handed = state && state.handedOff
    ? '\nПЕРЕДАНО КЕМАЛУ' + (state.handedOff.number ? ' (' + state.handedOff.number + ')' : '') + ': оплату, реквизиты, адрес, этаж и доставку согласует он лично. Не спрашивай телефон, адрес, этаж, домофон и город, не считай стоимость доставки и не повторяй условия заказа — оплату и доставку с покупателем согласует Кемал лично. Отвечай только на новые вопросы о коврах.'
    : '';
  const back = state.returned ? '\nКлиент вернулся к прошлому диалогу: коротко напомни, на чём остановились, не начинай заново.' : '';
  return base + guide + pr + disc + owner + handed + back;
}

// ---------- «такой же, только подешевле» ----------
// Similar carpets (shape, design, colours, country, collection) whose price for the comparable size is lower than
// the reference carpet. Everything comes from the live catalogue: nothing invented, hidden and sold-out sizes skipped.
function cheaperAlternatives(ref, list, { prefs = {}, stock = {}, rejected = [], sizeHit, status, limit = 4 } = {}) {
  const priced = p => p.sizes.filter(s => s.retailPrice && !s.perMeter);
  const refSize = sizeFor(ref, prefs.size, '') || priced(ref).sort((a, b) => a.retailPrice - b.retailPrice)[0] || null;
  if (!refSize) return { refSize: null, items: [] };
  const dims = String(refSize.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/);
  const want = dims ? [parseFloat(dims[1].replace(',', '.')), parseFloat(dims[2].replace(',', '.'))] : null;
  const shapeOf = s => String(s.label).split(' · ')[1] || '';
  const refShape = shapeOf(refSize);
  const exclude = new Set([ref.id, ref.baseId, ...rejected].filter(Boolean));
  const rows = [];
  for (const p of list) {
    if (exclude.has(p.id) || (p.baseId && exclude.has(p.baseId))) continue;
    const st = stock[p.id] || stock[p.baseId];
    if (st && (st.status === 'hidden' || st.status === 'out')) continue;
    const size = priced(p).filter(s => (!want || (sizeHit ? sizeHit(s, want, 0.11) : true)) && shapeOf(s) === refShape && s.retailPrice < refSize.retailPrice
      && (!status || !/нет в наличии/i.test(String(status(p, s, stock)))) && (!prefs.budget || s.retailPrice <= prefs.budget))
      .sort((a, b) => b.retailPrice - a.retailPrice)[0];
    if (!size) continue;
    let score = 0;
    if ((ref.designs || []).some(d => (p.designs || []).includes(d))) score += 3;
    score += 2 * (ref.colors || []).filter(c => (p.colors || []).includes(c)).length;
    if (p.country === ref.country) score += 1;
    if (p.collection === ref.collection) score += 1;
    if ((prefs.avoid || []).some(c => (p.colors || []).includes(c))) continue;
    if (score <= 0) continue;
    rows.push({ product: p, size, score });
  }
  rows.sort((a, b) => b.score - a.score || b.size.retailPrice - a.size.retailPrice);
  const seen = new Set(), items = [];
  for (const r of rows) { const k = r.product.baseId || r.product.id; if (seen.has(k)) continue; seen.add(k); items.push(r); if (items.length >= limit) break; }
  return { refSize, items };
}

module.exports = { mergeStates, STAGES, STAGE_LABEL, rank, DEFAULT_RULES, normalizeRules, loadRules, saveRules, discountFacts, fresh, normState, loadState, saveState, advance, resume,
  SIG, pickRef, mergePrefs, prefsQuery, prefsText, readyToPick, needsQuestion, sizeFor, card, shortDescription, mediaOf, pickMedia, mediaWish, handoffBrief, handoffReason, stageNote, avoidColors, cheaperAlternatives };
