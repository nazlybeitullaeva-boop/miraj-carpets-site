 'use strict';
const {randomUUID,createHash}=require('node:crypto');
const number=v=>Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
function usage(data){
 const g=data?.usageMetadata,o=data?.usage;if(!g&&!o)return {input:null,output:null,cached:null,total:null};
 const input=number(g?.promptTokenCount??o?.prompt_tokens),output=number(g?Number(g.candidatesTokenCount||0)+Number(g.thoughtsTokenCount||0):o?.completion_tokens);
 return {input,output,cached:number(g?.cachedContentTokenCount??o?.prompt_tokens_details?.cached_tokens??0),total:number(g?.totalTokenCount??o?.total_tokens??(input===null||output===null?undefined:input+output))};
}
async function record(p,key,model,status,data,elapsed){
 const u=usage(data);await p.query('INSERT INTO mirazh_ai_usage(id,chat_hash,model,status,input_tokens,output_tokens,cached_tokens,total_tokens,elapsed_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[randomUUID(),createHash('sha256').update(key).digest('hex'),model,status,u.input,u.output,u.cached,u.total,elapsed]);
}
async function report(p){
 const since=new Date(new Date().toISOString().slice(0,7)+'-01T00:00:00Z');
 const r=(await p.query('SELECT status,total_tokens,cached_tokens FROM mirazh_ai_usage WHERE created_at >= $1',[since])).rows;
 return {month:since.toISOString().slice(0,7),budget:Number(process.env.AI_MONTHLY_TOKENS)||50000000,calls:r.length,errors:r.filter(x=>x.status!=='ok'&&!String(x.status||'').endsWith(':ok')).length,reportedTokens:r.reduce((n,x)=>n+Number(x.total_tokens||0),0),unknownUsageCalls:r.filter(x=>x.total_tokens===null).length,cachedTokens:r.reduce((n,x)=>n+Number(x.cached_tokens||0),0)};
}
module.exports={usage,record,report};
