
const assert = require('node:assert/strict');
const test = require('node:test');
const { newDb } = require('pg-mem');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://season-test';
process.env.TELEGRAM_BOT_TOKEN = '12345:' + 'X'.repeat(35);
process.env.MANAGER_TELEGRAM = 'Kemal_Mark_X';
process.env.AI_MANAGER_TELEGRAM = 'old_assistant';
process.env.CUSTOMER_ASSISTANT = '1'; // legacy flag cannot enable consultations
delete process.env.AI_ASSISTANT_ENABLED;
const origin = process.env.SITE_URL || 'https://kilim.site';
const { Pool } = newDb().adapters.createPg();
global.__mirazhTestPool = new Pool();
const catalogApi = require('../api/catalog.js');
const telegram = require('../lib/telegram.cjs');

async function request(method, body) {
  let status = 200, data;
  await catalogApi({method, body, headers:{origin, 'x-requested-with':'Mirazh'}}, {
    setHeader(){}, status(code){status=code;return this;}, json(value){data=value;}
  });
  return {status,data};
}
test('season defaults to the owner even when credentials for the assistant are configured', async () => {
  const {status,data} = await request('GET');
  assert.equal(status,200);
  assert.equal(data.contacts.chat,'https://t.me/Kemal_Mark_X');
  assert.equal(data.contacts.manager,null);
  assert.equal(data.contacts.bot,null);
  assert.equal(data.contacts.assistantEnabled,false);
  const chat = await request('POST',{action:'chat', visitorId:'test-season', text:'Нужен ковёр'});
  assert.equal(chat.status,503);
  assert.equal(chat.data.contacts.chat,data.contacts.chat);
});
test('Telegram Business and private buyer messages stay silent', async () => {
  const requests = [];
  const ctx = {
    pool:global.__mirazhTestPool, customerAssistant:true, contacts:{chat:'https://t.me/Kemal_Mark_X'},
    notify:async()=>{},
    fetch:async(url,request)=>{
      requests.push({url,body:JSON.parse(request.body)});
      return {json:async()=>({ok:true})};
    }
  };
  await telegram.handle({business_connection:{id:'season-business',user:{id:123},is_enabled:true,rights:{can_reply:true}}},ctx);
  const message = {chat:{id:200,type:'private'},from:{id:200},text:'Помогите подобрать ковёр'};
  await telegram.handle({update_id:456,business_message:{...message,business_connection_id:'season-business'}},ctx);
  assert.deepEqual(requests,[]);
  await telegram.handle({update_id:457,message},ctx);
  assert.deepEqual(requests,[]);
  assert.equal(await telegram.processDelayQueue(null,ctx),0);
});
test('disabled chat, voice and polling cannot reach external services', async t => {
  const network = t.mock.method(global,'fetch',async()=>{throw Error('unexpected network');});
  for (const value of ['false','1','TRUE','']) {
    process.env.AI_ASSISTANT_ENABLED=value;
    for (const action of ['chat','chat-poll']) {
      assert.equal((await request('POST',{action,visitorId:'test-season',voice:{},assistantEnabled:true})).status,503);
    }
  }
  assert.equal(network.mock.callCount(),0);
});
