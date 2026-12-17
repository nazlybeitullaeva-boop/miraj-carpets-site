'use strict';
process.env.AI_ASSISTANT_ENABLED = 'true';

const test=require('node:test');
const assert=require('node:assert/strict');
const {setTimeout: delay}=require('node:timers/promises');
const {newDb}=require('pg-mem');
const sharp=require('sharp');
const inbox=require('../lib/telegram-inbox.cjs');
const telegram=require('../lib/telegram.cjs');
const ai=require('../lib/ai.cjs');

const {Pool}=newDb().adapters.createPg();
const pool=new Pool();
const environment=['NODE_ENV','GEMINI_API_KEY','GEMINI_CHAT_MODEL','TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID'];
const before=Object.fromEntries(environment.map(k=>[k,process.env[k]]));
test.before(async()=>{
  process.env.NODE_ENV='test';
  process.env.GEMINI_API_KEY='local-test';
  process.env.GEMINI_CHAT_MODEL='gemini-2.5-flash';
  process.env.TELEGRAM_BOT_TOKEN='123456:'+'B'.repeat(35);
  delete process.env.TELEGRAM_CHAT_ID;
  await pool.query(require('../lib/schema.cjs'));
});
test.after(async()=>{
  for(const key of environment) { if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key]; }
  await pool.end();
});

test('burst groups different fragments once and excludes duplicated webhook updates',async()=>{
  const key='tg:burst';
  await inbox.enqueue(pool,key,{update_id:41},{text:'В гостиную'});
  const batches=[];
  const running=inbox.drain(pool,key,batch=>{batches.push(batch.map(m=>m.text));},{wait:90});
  await delay(15);
  await inbox.enqueue(pool,key,{update_id:42},{text:'Серый, до 20 тысяч'});
  await inbox.enqueue(pool,key,{update_id:42},{text:'Серый, до 20 тысяч'});
  await running;
  await inbox.drain(pool,key,()=>assert.fail('duplicate delivered'),{wait:0});
  assert.deepEqual(batches,[['В гостиную','Серый, до 20 тысяч']]);
  assert.ok(inbox.quietPeriod({media_group_id:'album'})>inbox.quietPeriod({text:'Привет'}));
});

test('Telegram analysis uses the room image and caption, returns grounded photos, then reuses that room for try-on',async()=>{
  const jpeg=await sharp({create:{width:24,height:24,channels:3,background:'#999999'}}).jpeg().toBuffer();
  const carpet=await sharp({create:{width:24,height:24,channels:3,background:'#777777'}}).jpeg().toBuffer();
  const sent=[], requests=[];
  const roomId='room-201';
  const fetch=async (url,options={})=>{
    if(url.endsWith('/getFile')){
      assert.equal(JSON.parse(options.body).file_id,roomId);
      return {ok:true,json:async()=>({ok:true,result:{file_path:'photos/room.jpg',file_size:jpeg.length}})};
    }
    if(url.includes('/file/bot'))return {ok:true,arrayBuffer:async()=>jpeg};
    if(url.includes('/api/product?img='))return {ok:true,headers:new Headers({'content-type':'image/jpeg'}),arrayBuffer:async()=>carpet};
    if(url.includes('generativelanguage')){
      const body=JSON.parse(options.body);requests.push(body);
      const parts=body.contents.at(-1).parts;
      if(body.generationConfig?.responseModalities){
        assert.equal(parts[0].inline_data.data,jpeg.toString('base64'));
        assert.equal(parts[1].inline_data.data,carpet.toString('base64'));
        assert.match(parts[2].text,/Keep the room identical/);
        return {ok:true,json:async()=>({candidates:[{content:{parts:[{inlineData:{mimeType:'image/jpeg',data:jpeg.toString('base64')}}]}}]})};
      }
      assert.equal(parts[0].inline_data.data,jpeg.toString('base64'));
      assert.match(parts.at(-1).text,/до 30 тыс/);
      const answer={kind:'interior',action:'recommend',photoIndex:0,colors:['серый'],style:'Современный',shape:'прямоугольный',room:'гостиная',furniture:'серый диван',floor:'светлое дерево',lighting:'дневной свет',placement:'у дивана',pattern:'геометрия',material:'полиэстер',proportions:'примерно по ширине дивана',answer:'К светлому полу и серому дивану подойдёт приглушённый серый ковёр.'};
      return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify(answer)}]}}]})};
    }
    sent.push({method:url.split('/').at(-1),body:options.body instanceof FormData?options.body:JSON.parse(options.body)});
    return {ok:true,json:async()=>({ok:true,result:{}})};
  };
  const ctx={pool,stock:{},siteUrl:'https://kilim.site',effectivePricing:async()=>require('../data/pricing.json'),limit:async()=>{},notify:async()=>{},fetch};
  await pool.query("INSERT INTO mirazh_leads(id,number,kind,status,details) VALUES('photo-order','З-261203-2011','order','new',$1)",[JSON.stringify({chatKey:'tg:201'})]);
  const send=(id,data)=>telegram.handle({update_id:id,message:{chat:{id:201,type:'private'},from:{id:201},...data}},ctx);
  await send(101,{photo:[{file_id:roomId}],caption:'Подберите к этому интерьеру до 30 тыс'});
  const album=sent.find(x=>x.method==='sendMediaGroup').body;
  assert.ok(album.media.length>=3&&album.media.length<=5);
  for(const card of album.media){assert.match(card.caption,/₽/);assert.match(card.caption,/\?product=/);assert.match(card.media,/\/api\/product\?img=/);}
  const session=await ai.loadChat(pool,'tg:201');
  assert.equal(session.state.roomPhoto.fileId,roomId);
  assert.equal(session.state.prefs.budget,30000);
  assert.equal((await pool.query("SELECT details FROM mirazh_leads WHERE id='photo-order'")).rows[0].details.payment,undefined);
  await send(102,{text:'Примерьте второй ковёр в моей комнате'});
  const upload=sent.find(x=>x.method==='sendPhoto' && x.body instanceof FormData);
  assert.ok(upload);
  assert.equal(upload.body.get('chat_id'),'201');
  assert.match(upload.body.get('caption'),/предварительная визуализация/);
  assert.equal(upload.body.get('photo').type,'image/jpeg');
  assert.equal(requests.filter(x=>x.generationConfig?.responseModalities).length,1);
});

test('a concurrent webhook retries while the first batch owns the chat and then drains the next turn',async()=>{
  const key='tg:concurrency';
  await inbox.enqueue(pool,key,{update_id:51},{message_id:1,text:'Первый запрос'});
  let release, started;
  const blocked = new Promise(resolve=>{release=resolve;});
  const firstStarted = new Promise(resolve=>{started=resolve;});
  const first=inbox.drain(pool,key,async batch=>{
    assert.equal(batch.length,1);
    started();
    await blocked;
  },{wait:0});
  const firstResult = assert.rejects(first,/telegram-chat-pending/);
  await firstStarted;
  await inbox.enqueue(pool,key,{update_id:52},{message_id:2,text:'Ещё вопрос'});
  try {
    await assert.rejects(inbox.drain(pool,key,()=>assert.fail('two workers replied'),{wait:0}), /telegram-chat-busy/);
  } finally {release();}
  await firstResult;
  await inbox.drain(pool,key,batch=>assert.deepEqual(batch.map(m=>m.text),['Ещё вопрос']),{wait:0});
});
