'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {newDb}=require('pg-mem');
const cases=require('./semantic-cases.cjs');
const D=require('../lib/dialogue.cjs'),S=require('../lib/sales.cjs');
const semantic=require('../lib/semantic-consult.cjs'),ai=require('../lib/ai.cjs');
const {Pool}=newDb().adapters.createPg(),pool=new Pool();
const ctx={pool,channel:'bot',effectivePricing:async()=>require('../data/pricing.json'),stock:{},contacts:{telegram:'shop_bot',manager:'human_manager'},limit:async()=>{}};
const planFor=c=>({primary:c.primary,intents:c.intents,confidence:0.98,query:c.primary==='selection'?'бежевый 2x3 до 20000':c.text,updates:[],productIds:[],missing:['room'],stage:'needs',escalation:c.expected.owner?'complaint':null,escalationEvidence:c.expected.owner?c.text:''});
test.before(async()=>{process.env.NODE_ENV='test';process.env.GEMINI_API_KEY='synthetic-key';await pool.query(require('../lib/schema.cjs'));});
test.after(async()=>{delete process.env.GEMINI_API_KEY;await pool.end();});
for(const c of cases) test('semantic contract: '+c.id+' '+c.text,async()=>{
  const key='tg:semantic-'+c.id;
  const chat=await ai.loadChat(pool,key);
  chat.state.prefs={size:[2,3],budget:20000};
  chat.state.dialogue={primary:'delivery',facts:{},unresolved:[],asked:[]};
  const requests=[];
  const fetch=async(url,options)=>{
    const body=JSON.parse(options.body),input=JSON.parse(body.contents[0].parts[0].text);requests.push(input);
    let value;
    if(requests.length===1)value=planFor(c);
    else {
      assert.equal(input.sources.some(s=>s.section==='delivery') && c.expected.noDelivery,false,'delivery retrieval must not displace selection');
      const blocks=c.intents.map(intent=>{
        const source=input.sources.find(s=>s.intents.includes(intent));
        return source?{kind:'fact',intent,sourceId:source.id,text:source.text}:
          {kind:'advice',intent,sourceId:'',text:'Для выбора ковра учитывайте обстановку комнаты.'};
      });
      value={blocks,question:input.providedQuestion};
    }
    return {ok:true,status:200,json:async()=>({usageMetadata:{promptTokenCount:10,candidatesTokenCount:10,totalTokenCount:20},candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(value)}]}}]})};
  };
  const out=await semantic.run(c.text,chat,{...ctx,fetch},ai);
  assert.ok(out.reply);
  assert.equal(chat.state.dialogue.primary,c.primary);
  assert.deepEqual(chat.state.dialogue.intents,c.intents);
  assert.equal(out.handoff,c.expected.owner);
  assert.deepEqual(chat.state.prefs.size,[2,3]);assert.equal(chat.state.prefs.budget,20000);
  assert.ok(requests.length<=2);
  await ai.saveChat(pool,chat,[{role:'user',text:c.text},{role:'model',text:out.reply}]);
  const restored=await ai.loadChat(pool,key);
  assert.equal(restored.state.dialogue.primary,c.primary);assert.equal(restored.state.prefs.budget,20000);
  const stranger=await ai.loadChat(pool,key+'-other');assert.equal(stranger.state.dialogue,undefined);
});
test('100 distinct labelled scenarios, not a model accuracy claim',()=>{assert.equal(cases.length,100);assert.equal(new Set(cases.map(c=>c.text)).size,100);});
test('history preserves repeated answers to different questions',()=>{
  const turns=[{role:'user',text:'да'},{role:'model',text:'Бюджет до 20000?'},{role:'user',text:'да'}];
  assert.deepEqual(require('../lib/chat-policy.cjs').contextWindow(turns),turns);
});
test('bot identity cannot be used as a human contact',()=>{
  const {contactLine}=require('../lib/manager.cjs');
  assert.equal(contactLine({telegram:'shop_bot',manager:'bot_account',managerPhone:'70000000000'}),'');
  assert.equal(contactLine({manager:'bot_account',ownerTelegram:'test_human'}),'Telegram @test_human');
});
test('semantic corrections preserve unrelated facts and explicit false values',()=>{
  const text='Кошки больше нет, бюджет теперь 30000';
  const plan=D.parsePlan({...planFor(cases[0]),updates:[{slot:'pets',value:false,evidence:'Кошки больше нет'},{slot:'budget',value:30000,evidence:'бюджет теперь 30000'}]},text);
  const state=D.transition({...S.fresh(),prefs:{size:[2,3],budget:20000}},plan,text);
  assert.equal(state.dialogue.facts.pets.value,false);assert.equal(state.prefs.budget,30000);assert.deepEqual(state.prefs.size,[2,3]);
  assert.throws(()=>D.parsePlan({...plan,updates:[{slot:'city',value:'Москва',evidence:'Москва'}]},text),/ungrounded-memory/);
});
test('validator rejects drift, price fabrication, unknown citations, repeated questions and omitted intents',()=>{
  const state={...S.fresh(),prefs:{size:[2,3],budget:20000,room:'спальня'}};
  const p={...planFor(cases[0]),missing:['size']};
  const source={id:'p:1',text:'Цена 20000 ₽',intents:['selection']};
  for(const block of [
    {kind:'fact',intent:'delivery',sourceId:'p:1',text:source.text},
    {kind:'fact',intent:'selection',sourceId:'p:1',text:'Цена 100 ₽'},
    {kind:'fact',intent:'selection',sourceId:'unknown',text:source.text},
    {kind:'advice',intent:'selection',text:'Доставка бесплатная'},
    {kind:'advice',intent:'selection',text:'Ковёр точно в наличии'}
  ]) assert.ok(D.validateResponse({blocks:[block]},p,state,[source]).length);
  const valid={blocks:[{kind:'fact',intent:'selection',sourceId:'p:1',text:source.text}]};
  assert.deepEqual(D.validateResponse(valid,p,state,[source]),[]);
  assert.ok(D.validateResponse({...valid,question:{slot:'size',text:D.QUESTIONS.size}},p,state,[source]).includes('known-or-invalid-question'));
  assert.ok(D.validateResponse(valid,{...p,intents:['selection','payment']},state,[source]).includes('unanswered-intent'));
});
test('ambiguous and unsupported escalation do not call owner',()=>{
  const p=planFor(cases[0]);
  assert.equal(D.decide({...p,confidence:0.5},'ковёр').action,'clarify');
  assert.equal(D.decide({...p,escalation:'owner',escalationEvidence:'ковёр'},'ковёр').action,'answer');
});
test('a standard delivery source cannot suppress an evidenced exceptional request',()=>{
  const text='Доставляете в другую страну?';
  const p={...planFor(cases[0]),primary:'delivery',intents:['delivery'],escalation:'delivery',escalationEvidence:text};
  assert.deepEqual(D.decide(p,text,[{id:'shop:delivery:1',section:'delivery'}]),{action:'escalate',reason:'delivery'});
  assert.deepEqual(D.decide(p,text,[{id:'kb:delivery-international',section:'delivery'}]),{action:'answer',reason:'knowledge-available'});
});
test('a fragment of a negated transaction cannot authorize an order or payment',()=>{
  const p={...planFor(cases[0]),primary:'selection',intents:['selection','order','paid']};
  const text='Заказ не оформите. Не оплатил. Подберите ковёр 2 на 3.';
  for(const actionEvidence of ['оформите','оплатил']) {
    const plan=D.parsePlan({...p,actionEvidence},text);
    assert.deepEqual(plan.intents,['selection']);
    assert.equal(D.decide(plan,text).action,'answer');
  }
  const order=D.parsePlan({...p,primary:'order',intents:['order'],actionEvidence:'Беру первый'},'Беру первый.');
  assert.equal(D.decide(order,'Беру первый.').action,'integration');
});
test('catalogue lookup respects corrected size, hard budget and explicit colour exclusions',async()=>{
  const S=require('../lib/sales.cjs'),list=await ai.products(ctx.effectivePricing,pool);
  const state={...S.fresh(),prefs:{size:[2,3],exactSize:true,budget:20000,avoid:['серый']}};
  const plan={...planFor(cases[0]),query:'1.6x2.3 до 10000'};
  const output=semantic.safeSources(plan,state,list,{},[],S.normalizeRules(null),{},ai);
  assert.ok(output.products.length,'old query constraints must not remove matching catalogue rows');
  for(const p of output.products){
    assert.ok(!(p.colors||[]).some(c=>ai.norm(c)==='серый'));
    for(const s of p.sizes){assert.ok(ai.sizeHit(s,[2,3],0.005));assert.ok(s.retailPrice<=20000);}
  }
  const details=semantic.safeSources({...plan,query:'',primary:'product',intents:['product']},state,list,{},[],S.normalizeRules(null),{},ai);
  assert.equal(details.products.length,0,'a missing product reference must not retrieve unrelated products');
  const corrected=semantic.safeSources({...plan,query:'2x3 прямоугольный серый до 24000'},
    {...state,prefs:{...state.prefs,budget:24000,room:'Гостиная',shape:'прямоугольный'}},list,{},[],S.normalizeRules(null),{},ai);
  assert.ok(corrected.products.length,'exclude grey before ranking, including grey in the provider query');
  assert.ok(corrected.products.every(p=>!(p.colors||[]).includes('Серый')));
});
test('Telegram-style bursts retain selection preferences through a topic switch and isolated reloads',async()=>{
  const key='tg:multi-turn',first='Подберите ковёр 2 на 3 до 20000';
  const turns=[
    {text:first,primary:'selection',updates:[{slot:'size',valueJson:'[2,3]',evidence:'2 на 3'},{slot:'budget',valueJson:'20000',evidence:'до 20000'}]},
    {text:'Теперь скажите про доставку',primary:'delivery',updates:[]},
    {text:'Продолжим подбор. Бюджет теперь 25000',primary:'selection',updates:[{slot:'budget',valueJson:'25000',evidence:'Бюджет теперь 25000'}]}
  ];
  for(const [index,turn] of turns.entries()){
    const chat=await ai.loadChat(pool,key);let calls=0;
    const fetch=async(url,opt)=>{
      const input=JSON.parse(JSON.parse(opt.body).contents[0].parts[0].text);
      if(index===2&&calls===0){assert.equal(input.state.primary,'delivery');assert.equal(input.preferences.budget,20000);assert.deepEqual(input.preferences.size,[2,3]);}
      const result=calls++===0?{primary:turn.primary,intents:[turn.primary],confidence:0.98,query:'2x3',updates:turn.updates,stage:'selection'}:
        {blocks:[{kind:'fact',intent:turn.primary,sourceId:input.sources.find(s=>s.intents.includes(turn.primary)).id}]};
      return {ok:true,status:200,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(result)}]}}]})};
    };
    const answer=await semantic.run(turn.text,chat,{...ctx,fetch},ai);
    assert.equal(answer.fallback,undefined);
    await ai.saveChat(pool,chat,[{role:'user',text:turn.text},{role:'model',text:answer.reply}]);
  }
  const restored=await ai.loadChat(pool,key);
  assert.equal(restored.state.dialogue.primary,'selection');assert.equal(restored.state.dialogue.previous,'delivery');
  assert.equal(restored.state.prefs.budget,25000);assert.deepEqual(restored.state.prefs.size,[2,3]);
  assert.deepEqual((await ai.loadChat(pool,'tg:unrelated')).state.prefs,{});
});
test('long semantic message reaches provider intact and generation failures are contained',async()=>{
  const raw='Хочу выбрать ковёр. '+('Подробности комнаты. '.repeat(60));
  let seen;
  const chat=await ai.loadChat(pool,'tg:long');
  const out=await semantic.run(raw,chat,{...ctx,fetch:async(url,opt)=>{
    seen=JSON.parse(JSON.parse(opt.body).contents[0].parts[0].text).message;
    return {ok:true,status:200,json:async()=>({candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:'{}'}]}}]})};
  }},ai);
  assert.equal(seen,raw.trim());assert.equal(out.handoff,false);assert.equal(out.fallback,'pipeline-error');
});
