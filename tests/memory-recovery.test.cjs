const test=require('node:test'), assert=require('node:assert/strict');
const {newDb}=require('pg-mem');
process.env.NODE_ENV='test';
const {Pool}=newDb().adapters.createPg();const p=new Pool();
const ai=require('../lib/ai.cjs');const memory=require('../lib/memory.cjs');
test.before(()=>p.query(require('../lib/schema.cjs')));
test('legacy history migrates once and preserves media, handoff and original text',async()=>{
 const turns=[{role:'user',text:'ковёр '+ 'а'.repeat(2500),media:['photo-1']},{role:'model',text:'Передано',handoff:true}];
 await p.query('INSERT INTO mirazh_ai_chats(chat_key,history) VALUES($1,$2)',['web:legacy',JSON.stringify(turns)]);
 let chat=await ai.loadChat(p,'web:legacy');assert.equal(chat.history[0].text,turns[0].text);assert.deepEqual(chat.history[0].media,['photo-1']);
 await ai.loadChat(p,'web:legacy');assert.equal((await memory.load(p,'web:legacy')).length,2);
});
test('stale snapshots do not overwrite messages and buyers remain isolated',async()=>{
 const a=await ai.loadChat(p,'web:concurrent'),b=await ai.loadChat(p,'web:concurrent');
 await ai.saveChat(p,a,[{role:'user',text:'Бюджет 20000'}]);await ai.saveChat(p,b,[{role:'user',text:'Размер 2x3'}]);
 assert.deepEqual((await ai.loadChat(p,'web:concurrent')).history.map(x=>x.text),['Бюджет 20000','Размер 2x3']);
 assert.equal((await ai.loadChat(p,'web:other')).history.length,0);
});
test('journal retains older turns beyond context window and survives module reload',async()=>{
 for(let i=0;i<55;i++)await memory.append(p,'web:long',[{role:'user',text:'message '+i}]);
 delete require.cache[require.resolve('../lib/memory.cjs')];const reopened=require('../lib/memory.cjs');
 assert.equal((await reopened.load(p,'web:long',100)).length,55);assert.equal((await reopened.load(p,'web:long')).length,40);
});
test('failed handoff cannot claim success or request a phone',async()=>{
 const sc=require('../lib/sitechat.cjs'); const out=await sc.handle({pool:p,effectivePricing:async()=>require('../data/pricing.json'),stock:{},contacts:{},limit:async()=>{},createLead:async()=>{throw Error('offline');}}, {visitor:'handoff-failure',text:'Хочу поговорить с живым человеком'});
 assert.equal(out.handoff,false);assert.match(out.reply,/Передача не состоялась/);assert.doesNotMatch(out.reply,/номер телефона|вернусь/);
});
test('handoff keeps product facts but strips unfulfilled promises',()=>{
 const text=ai.handoffText('Ковёр стоит 84000 ₽. Уточню и вернусь к вам.', 'З-123');assert.match(text,/84000/);assert.match(text,/З-123/);assert.doesNotMatch(text,/вернусь/);
});

test('greeting days later keeps the actual unresolved CRM request',async()=>{
 await p.query("INSERT INTO mirazh_leads(id,number,kind,status,name,phone,email,details) VALUES('pending-1','З-OPEN','consult','new','','','',$1)",[JSON.stringify({visitorId:'returning',sub:'ask'})]);
 for(const days of [0,1,7,30]){
  await p.query('UPDATE mirazh_leads SET created_at=$1 WHERE id=$2',[new Date(Date.now()-days*86400000),'pending-1']);
  const chat=await ai.loadChat(p,'web:returning');
  const result=await ai.answer('Здравствуйте',chat,{pool:p,effectivePricing:async()=>require('../data/pricing.json'),stock:{},contacts:{},limit:async()=>{},channel:'site'});
  assert.match(result.reply,/З-OPEN/);assert.match(result.reply,/ещё открыто/);assert.equal(result.handoff,false);
 }
});
