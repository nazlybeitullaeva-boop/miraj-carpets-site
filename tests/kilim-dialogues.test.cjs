'use strict';
const fs=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const test=require('node:test');
const {newDb}=require('pg-mem');
const ai=require('../lib/ai.cjs');
const dialogues=fs.readFileSync(join(__dirname,'kilim-dialogues.txt'),'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(line=>line.split('|'));
test('200 buyer utterances with durable conversation state and real catalogue data',async()=>{
  assert.equal(dialogues.flat().length,200);
  delete process.env.GEMINI_API_KEY;
  const {Pool}=newDb().adapters.createPg();
  const pool=new Pool();
  const output=[];
  await pool.query(require('../lib/schema.cjs'));
  const effectivePricing=async()=>require('../data/pricing.json');
  const catalogue=new Set((await ai.products(effectivePricing,pool)).map(product=>product.id));
  const failures=[];
  try {
    for(const [index,turns] of dialogues.entries()){
      const channel=index%2?'bot':'site';
      const key=(channel==='site'?'web:':'tg:')+'audit-'+index;
      for(const [turn,text] of turns.entries()){
        const chat=await ai.loadChat(pool,key);
        const answer=await ai.answer(text,chat,{pool,channel,effectivePricing,stock:{},contacts:{},limit:async()=>{}});
        const problem=!answer?.reply?'no reply':
          /уточню|вернусь к вам|попрошу менеджера/i.test(answer.reply)?'unsupported promise':
          (answer.products||[]).some(id=>!catalogue.has(id))?'unknown product':
          answer.handoff && !['owner','custom','complaint','returns','discount','delivery','product_data'].includes(answer.reason)?'unsupported escalation':'';
        if(problem)failures.push({index:index+1,turn:turn+1,text,problem});
        output.push({dialogue:index+1,turn:turn+1,channel,text,reply:answer?.reply||null,source:answer?.source||null,handoff:answer?.reason||null,problem});
        await ai.saveChat(pool,chat,[{role:'user',text},{role:'model',text:answer?.reply||'',handoff:answer?.handoff||false,products:answer?.products||[]}]);
      }
    }
  } finally {await pool.end();}
  if(process.env.KILIM_AUDIT_OUTPUT)fs.writeFileSync(process.env.KILIM_AUDIT_OUTPUT,JSON.stringify(output,null,2)+'\n');
  assert.deepEqual(failures,[]);
  for (const [phrase, expected] of [
    ['Сколько будет стоить доставка в Казань?', /В Казань отправляем СДЭК/],
    ['А в Пермь?', /В Пермь отправляем СДЭК/],
    ['А когда доставите ковёр 2 на 3?', /срок доставки в Пермь зависит/],
    ['Поняла, ещё подумаю.', /продолжим/],
    ['Вернёмся к первому', /₽/],
    ['А если пролить сок?', /промокните/],
    ['Какой ракурс лучше снять?', /дневном свете/],
    ['до тридцати тысяч', /₽/],
    ['А видео есть?', /Готового видео.*нет/],
    ['Мне понравился первый', /Модель:/],
    ['Какая у него цена?', /₽/],
    ['А полипропилен чем хорош?', /легко чистить/],
    ['Для офиса', /проходная зона/],
    ['Я подумаю', /продолжим/]
  ]) {
    assert.match(output.find(row=>row.text===phrase).reply,expected,phrase);
  }
  assert.equal(ai.parseQuery('до тридцати тысяч').budget,30000);
  assert.equal(output.find(row=>row.text==='А видео есть?').handoff,null);
  assert.doesNotMatch(output.find(row=>row.text==='А когда доставите ковёр 2 на 3?').reply,/Казан|\d+\s*(?:дней|дня)/i);
});
