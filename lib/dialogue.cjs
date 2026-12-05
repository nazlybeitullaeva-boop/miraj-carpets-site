'use strict';
// Pure dialogue contract. Model output is data, never authority to perform an action.
const VERSION = 'semantic-v1';
const INTENTS = ['selection','comparison','product','care','delivery','payment','order_status','order','paid','contact','complaint','returns','discount','custom','owner','media','greeting','other'];
const SLOTS = ['size','exactSize','room','budget','colors','avoid','country','material','shape','design','city','children','pets','allergy'];
const FLAGS = ['exactSize','children','pets','allergy'];
const SECTIONS = {selection:['interior','materials','products'],comparison:['products','materials','origin','care'],product:['products','materials'],care:['care','materials','interior'],delivery:['delivery'],payment:['payment'],returns:['returns'],discount:['rules'],custom:['products'],order_status:[],contact:[]};
const QUESTIONS = {size:'Какой размер ковра нужен?',room:'Для какой комнаты подбираем ковёр?',budget:'На какой бюджет ориентироваться?',colors:'Какие оттенки вам подходят?',city:'В какой город нужна доставка?',product:'О каком ковре идёт речь — можете указать артикул?',other:'Какой вопрос вы хотите решить сейчас?'};
const known = v => v !== null && v !== undefined && v !== '' && (!Array.isArray(v) || v.length > 0);
const fail = code => { throw Object.assign(new Error(code),{code}); };
function parsePlan(value, text) {
  if (!value || !INTENTS.includes(value.primary) || !Array.isArray(value.intents) || !value.intents.includes(value.primary) || value.intents.length>4 || value.intents.some(x=>!INTENTS.includes(x))) fail('invalid-intents');
  if (!Number.isFinite(value.confidence) || value.confidence<0 || value.confidence>1) fail('invalid-confidence');
  if (!Array.isArray(value.updates) || value.updates.length>SLOTS.length) fail('invalid-updates');
  const updates = value.updates.map(u=>{
    if (!u || !SLOTS.includes(u.slot) || typeof u.evidence!=='string' || !u.evidence.trim() || !text.includes(u.evidence)) fail('ungrounded-memory');
    if (u.value!==null) {
      if (u.slot==='size' && (!Array.isArray(u.value) || u.value.length!==2 || u.value.some(n=>!Number.isFinite(n)||n<=0||n>30))) fail('invalid-size');
      if (u.slot==='budget' && (!Number.isFinite(u.value)||u.value<0||u.value>5000000)) fail('invalid-budget');
      if (['colors','avoid'].includes(u.slot) && (!Array.isArray(u.value)||u.value.length>6||u.value.some(s=>typeof s!=='string'||s.length>40))) fail('invalid-colors');
      if (FLAGS.includes(u.slot) && typeof u.value!=='boolean') fail('invalid-fact');
      if (!['size','budget','colors','avoid',...FLAGS].includes(u.slot) && (typeof u.value!=='string'||u.value.length>100)) fail('invalid-value');
    }
    return {slot:u.slot,value:u.value,evidence:u.evidence};
  });
  if (new Set(updates.map(x=>x.slot)).size!==updates.length) fail('duplicate-slot');
  const actionEvidence=typeof value.actionEvidence==='string'?value.actionEvidence.trim():'';
  const actionClause=actionEvidence&&text.match(/[^.!?\n]+[.!?]?/g)?.find(clause=>clause.includes(actionEvidence));
  const transactionAllowed = actionClause
    && !/(?:^|\s)(?:не|нельзя|пока|если|как|только)\s|\?/iu.test(actionClause)
    && /(?:беру|возьму|заказываю|оформите|оформляем|оплатил|перев[её]л)/iu.test(actionEvidence);
  const intents=[...new Set(value.intents)].filter(i=>(i!=='other'||value.primary==='other') &&
    (!['order','paid'].includes(i)||transactionAllowed));
  const primary=intents.includes(value.primary)?value.primary:intents[0]||'other';
  return {primary,intents:intents.length?intents:['other'],confidence:intents.length?value.confidence:0,updates,
    query:typeof value.query==='string'?value.query.slice(0,240):'',
    knowledgeQuery:typeof value.knowledgeQuery==='string'&&value.knowledgeQuery.trim()?value.knowledgeQuery.slice(0,400):text.slice(0,400),
    productIds:Array.isArray(value.productIds)?value.productIds.filter(x=>typeof x==='string').slice(0,4):[],
    missing:Array.isArray(value.missing)?value.missing.filter(x=>Object.hasOwn(QUESTIONS,x)).slice(0,4):[],
    escalation:['owner','complaint','returns','discount','delivery','custom','product_data','payment'].includes(value.escalation)?value.escalation:null,
    escalationEvidence:typeof value.escalationEvidence==='string'?value.escalationEvidence:'',
    stage:['needs','selection','interest','terms','intent','checkout'].includes(value.stage)?value.stage:'needs'};
}
function transition(state, plan, text, now=new Date().toISOString()) {
  const next=structuredClone(state);
  const previous=next.dialogue?.primary || null;
  const facts={...(next.dialogue?.facts || {})};
  for (const u of plan.updates) {
    facts[u.slot]={value:u.value,evidence:u.evidence,at:now};
    if (['city','children','pets','allergy'].includes(u.slot)) continue;
    if (u.value===null) delete next.prefs[u.slot]; else next.prefs[u.slot]=u.value;
  }
  next.dialogue={version:VERSION,primary:plan.primary,intents:plan.intents,previous,
    topicChanged:previous!==null&&previous!==plan.primary,facts,
    unresolved:next.dialogue?.unresolved || [],asked:next.dialogue?.asked || [],updatedAt:now};
  // Sales progress and the current topic are different dimensions.
  if (['selection','comparison','product','order'].includes(plan.primary)) next.stage=plan.stage;
  return next;
}
function missingSlot(state,plan) {
  const values={...state.prefs,...Object.fromEntries(Object.entries(state.dialogue?.facts||{}).map(([k,v])=>[k,v.value]))};
  const allowed=new Set(plan.intents.flatMap(i=>({selection:['room','size','budget','colors'],delivery:['city'],product:['product'],comparison:['product'],care:['product'],other:['other']}[i]||[])));
  return plan.missing.find(k=>allowed.has(k) && !known(values[k]) && !(k==='product'&&state.focus)) ||
    (plan.primary==='selection'?['room','size','budget'].find(k=>!known(values[k])):null);
}
function clarify(state,plan) {return QUESTIONS[missingSlot(state,plan)] || QUESTIONS.other;}
function sections(plan) {return [...new Set(plan.intents.flatMap(x=>SECTIONS[x]||[]))];}
function decide(plan, text, sources=[]) {
  if (plan.confidence<0.75) return {action:'clarify',reason:'ambiguous-intent'};
  if (['order','paid','media'].includes(plan.primary)) return {action:'integration',reason:plan.primary};
  const r=plan.escalation;
  if (!r) return {action:'answer',reason:'self-service'};
  const compatible={owner:['owner'],complaint:['complaint'],returns:['returns'],discount:['discount'],delivery:['delivery'],custom:['custom'],product_data:['product','comparison'],payment:['paid']}[r]||[];
  if (!plan.escalationEvidence.trim() || !text.includes(plan.escalationEvidence) || !plan.intents.some(x=>compatible.includes(x))) return {action:'answer',reason:'unsupported-escalation'};
  if (['delivery','discount','custom','product_data'].includes(r) && sources.some(s=>s.id.startsWith('kb:') && s.section===({discount:'rules',custom:'products',product_data:'products'}[r]||r))) return {action:'answer',reason:'knowledge-available'};
  return {action:'escalate',reason:r};
}
function validateResponse(out, plan, state, sources) {
  const errors=[];
  if (!out || !Array.isArray(out.blocks) || !out.blocks.length || out.blocks.length>6) return ['invalid-response'];
  const byId=new Map(sources.map(s=>[s.id,s]));
  const covered=new Set();
  for (const b of out.blocks) {
    if (!b || typeof b!=='object') {errors.push('invalid-block');continue;}
    if (!plan.intents.includes(b.intent)) errors.push('topic-drift'); else covered.add(b.intent);
    // Code renders the selected fact. The model cannot insert text alongside it.
    if (b.kind==='fact') {
      const source=byId.get(b.sourceId);
      if (!source || !source.intents.includes(b.intent) || (b.text && b.text!==source.text)) errors.push('unsupported-fact');
    } else if (b.kind==='advice') {
      if (typeof b.text!=='string'||!b.text.trim()||b.text.length>700) {errors.push('invalid-block');continue;}
      if (!['selection','comparison','greeting','other'].includes(b.intent) || /\d|₽|руб|https?:|@|налич|гарант|бесплат|достав|оплат|заказ.{0,12}(?:создан|оформлен)|переда[мл]|владел|позвон|пришл|сертифиц|точно/i.test(b.text)) errors.push('unverified-advice');
      if (b.text.includes('?')) errors.push('unstructured-question');
    } else if (b.kind!=='unknown' || b.text || b.sourceId) errors.push('invalid-block-kind');
  }
  if (plan.intents.some(i=>!covered.has(i))) errors.push('unanswered-intent');
  if (out.question) {
    const slot=missingSlot(state,plan);
    if (!slot || out.question.slot!==slot || out.question.text!==QUESTIONS[slot]) errors.push('known-or-invalid-question');
  }
  return [...new Set(errors)];
}
module.exports={VERSION,INTENTS,SLOTS,QUESTIONS,parsePlan,transition,missingSlot,clarify,sections,decide,validateResponse};
