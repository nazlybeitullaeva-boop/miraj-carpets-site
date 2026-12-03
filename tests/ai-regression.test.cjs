'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {newDb} = require('pg-mem');
const ai = require('../lib/ai.cjs');
const {Pool} = newDb().adapters.createPg();
const pool = new Pool();
const ctx = {pool, channel:'site', effectivePricing:async()=>require('../data/pricing.json'), stock:{}, contacts:{}, limit:async()=>{}};
test.before(async () => {
  delete process.env.GEMINI_API_KEY;
  await pool.query(require('../lib/schema.cjs'));
});
const cases = [
  'Здравствуйте, я вам уже писала, можете помочь выбрать ковры?',
  'Привет, я уже вам писал, подберите ковёр',
  'Можете помочь выбрать коврик?',
  'Помогите подобрать ковёр',
  'Посоветуйте ковёр',
  'Хотела бы подобрать ковёр в спальню',
  'Нужен ковер в гостиную',
  'Ищу ковёр в детскую',
  'Какие есть турецкие ковры?',
  'Нужен ковёр 2 на 3',
  'Покажите круглые ковры',
  'Есть овальные ковры?',
  'Подберите ковер до 20 тыс',
  'Хочу современный ковёр',
  'Ищу серый ковёр',
  'Иранский ковёр 2х3',
  'Можно бежевый ковёр в гостиную?',
  'Ковёр для спальни 200x300',
  'Хочу что-нибудь недорогое',
  'Покажите премиальные ковры',
  'Покажите средний сегмент',
  'Чем отличаются турецкие ковры от иранских?',
  'Как убрать пятно с ковра?',
  'Что лучше для детской, шерсть или синтетика?',
  'Подойдёт ли ковёр, если дома кошка?',
  'Можно ли пылесосить ковёр?',
  'Как доставляете в Казань?',
  'Как оплатить?',
  'Хочу понять разницу между акрилом и полипропиленом',
  'Ни один ковёр не понравился, покажите другие',
  'Я вам писала пару дней назад. Хочу продолжить подбор ковра.',
  'Здравствуйте',
];
for (const [i, message] of cases.entries()) {
  test(message, async () => {
    const chat = await ai.loadChat(pool,'web:audit-'+i);
    const out = await ai.answer(message,chat,ctx);
    assert.ok(out?.reply);
    assert.equal(out.handoff,false);
    assert.doesNotMatch(out.reply,/Уточню этот вопрос|вернусь к вам с ответом/i);
  });
}
test('return after 7 days and change size without losing budget',async()=>{
  const key='web:return-case';
  const chat=await ai.loadChat(pool,key);
  const a=await ai.answer('Подберите бежевый ковёр размером 2 на 3 до 20 тысяч',chat,ctx);
  await ai.saveChat(pool,chat,[{role:'user',text:'Подберите бежевый ковёр размером 2 на 3 до 20 тысяч'},{role:'model',text:a.reply}]);
  const old = await ai.loadChat(pool,key);
  old.state.at = new Date(Date.now()-7*86400000).toISOString();
  await pool.query('UPDATE mirazh_ai_state SET state=$1 WHERE chat_key=$2',[JSON.stringify(old.state),key]);
  const resumed=await ai.loadChat(pool,key);
  assert.equal(resumed.state.prefs.budget,20000);
  assert.equal(resumed.state.returned,true);
  const answer=await ai.answer('Теперь нужен размер 1,5 на 2,3',resumed,ctx);
  assert.equal(answer.handoff,false);
  assert.deepEqual(resumed.state.prefs.size,[1.5,2.3]);
  assert.equal(resumed.state.prefs.budget,20000);
});
test('Gemini 429 and 503 do not escalate expert questions',async()=>{
  process.env.GEMINI_API_KEY='unit-test-key';
  try {
    for(const status of [429,503]){
      let calls=0;
      const chat=await ai.loadChat(pool,'web:model-'+status);
      const out=await ai.answer('Почему вискоза меняет блеск при наклонном освещении?',chat,{...ctx,fetch:async()=>{calls++;return {ok:false,status};}});
      assert.equal(calls,2);
      assert.equal(out.handoff,false);
      assert.equal(out.fallback,'ai-error');
      assert.equal(out.fallbackCode,String(status));
    }
  } finally {delete process.env.GEMINI_API_KEY;}
});

test('a follow-up about a numbered option gets model context and cannot promise a callback',async()=>{
  process.env.GEMINI_API_KEY='unit-test-key';
  try {
    const key='web:quote-regression';
    const chat=await ai.loadChat(pool,key);
    const products=await ai.products(ctx.effectivePricing,pool);
    chat.state.batch=products.slice(0,3).map(p=>p.id);
    await ai.saveChat(pool,chat,[{role:'user',text:'У нас кот, нужен неприхотливый ковёр'},{role:'model',text:'Вариант 2 — '+products[1].name}]);
    const loaded=await ai.loadChat(pool,key);
    const reply=await ai.answer('А второй подойдет, если дома кот?',loaded,{...ctx,quote:'Вариант 2 — '+products[1].name,
      fetch:async(_url,options)=>{
        const request=JSON.parse(options.body);
        const facts=request.contents.at(-1).parts.at(-1).text;
        assert.ok(facts.includes(products[1].name));
        assert.match(facts,/СООБЩЕНИЕ, НА КОТОРОЕ ОТВЕЧАЕТ КЛИЕНТ/);
        assert.match(JSON.stringify(request.contents),/У нас кот/);
        return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify({answer:'Для дома с котом лучше короткий ворс. Уточню. Напишу вам позже.',handoff:false})}]}}]})};
      }});
    assert.equal(reply.source,'ai');
    assert.equal(reply.handoff,false);
    assert.equal(reply.reply,'Для дома с котом лучше короткий ворс.');
  } finally {delete process.env.GEMINI_API_KEY;}
});
