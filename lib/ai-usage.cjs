 'use strict';
const {randomUUID,createHash}=require('node:crypto');
const number=v=>Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
function usage(data){
 const g=data?.usageMetadata,o=data?.usage;if(!g&&!o)return {input:null,output:null,cached:null,total:null};
 const input=number(g?.promptTokenCount??o?.prompt_tokens),output=number(g?Number(g.candidatesTokenCount||0)+Number(g.thoughtsTokenCount||0):o?.completion_tokens);
 return {input,output,cached:number(g?.cachedContentTokenCount??o?.prompt_tokens_details?.cached_tokens??0),total:number(g?.totalTokenCount??o?.total_tokens??(input===null||output===null?undefined:input+output))};
}
// key может быть не задан (гостевой чат без ключа сессии): хешируем пустую строку, а не падаем —
// иначе одна ошибка учёта роняла весь ответ ассистента в офлайн-фолбэк.
async function record(p,key,model,status,data,elapsed){
 const u=usage(data);
 // Наблюдаемость: модель, статус, токены и время — без ключей и персональных данных.
 console.log(JSON.stringify({event:'kilim.ai.usage',model,status,input:u.input,output:u.output,cached:u.cached,total:u.total,ms:elapsed}));
 await p.query('INSERT INTO mirazh_ai_usage(id,chat_hash,model,status,input_tokens,output_tokens,cached_tokens,total_tokens,elapsed_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[randomUUID(),createHash('sha256').update(String(key == null ? '' : key)).digest('hex'),model,status,u.input,u.output,u.cached,u.total,elapsed]);
}
function classifyProvider(model) {
 const m = String(model || '').toLowerCase();
 if (/gpt-image|nano-banana|grok-imagine|imagen/.test(m)) return 'aikeysforyou-image';
 if (/^gpt-6|^gpt-5|sol|astra|starimg/.test(m)) return 'starimg';
 if (/gemini/.test(m)) return 'aikeysforyou-text';
 return 'other';
}
async function report(p){
 const since=new Date(new Date().toISOString().slice(0,7)+'-01T00:00:00Z');
 const r=(await p.query('SELECT model,status,total_tokens,cached_tokens FROM mirazh_ai_usage WHERE created_at >= $1',[since])).rows;
 const byProvider={};
 for(const x of r){
  const prov=classifyProvider(x.model);
  const slot=byProvider[prov]||(byProvider[prov]={calls:0,errors:0,tokens:0,cachedTokens:0});
  slot.calls++;
  if(x.status!=='ok'&&!String(x.status||'').endsWith(':ok'))slot.errors++;
  slot.tokens+=Number(x.total_tokens||0);
  slot.cachedTokens+=Number(x.cached_tokens||0);
 }
 return {month:since.toISOString().slice(0,7),budget:Number(process.env.AI_MONTHLY_TOKENS)||10000000,calls:r.length,errors:r.filter(x=>x.status!=='ok'&&!String(x.status||'').endsWith(':ok')).length,reportedTokens:r.reduce((n,x)=>n+Number(x.total_tokens||0),0),unknownUsageCalls:r.filter(x=>x.total_tokens===null).length,cachedTokens:r.reduce((n,x)=>n+Number(x.cached_tokens||0),0),byProvider};
}
module.exports={usage,record,report,classifyProvider};
