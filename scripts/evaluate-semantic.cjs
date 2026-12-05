'use strict';
// Uses only synthetic customers and an isolated in-memory database. Never sends
// Telegram messages, creates external leads, or connects to a production DB.
const fs=require('node:fs'),path=require('node:path'),{parseEnv}=require('node:util');
const {createHash}=require('node:crypto');
const {newDb}=require('pg-mem');
const ai=require('../lib/ai.cjs'),semantic=require('../lib/semantic-consult.cjs');
const args=process.argv.slice(2),live=args.includes('--live'),legacy=args.includes('--legacy');
const cases=args.includes('--heavy')?require('../tests/semantic-heavy.cjs'):require('../tests/semantic-cases.cjs');
function option(name){const at=args.indexOf(name);return at<0?null:args[at+1];}
const only=/^GEMINI_(API_KEY|BASE_URL|CHAT_MODEL|MODEL|API_FORMAT)$/;
for(const name of ['--provider-env','--key-env']) {
  const file=option(name);if(!file)continue;
  const vars=parseEnv(fs.readFileSync(path.resolve(file),'utf8'));
  for(const [k,v] of Object.entries(vars))if(only.test(k)&&v&&!v.includes('[SENSITIVE]'))process.env[k]=v;
}
if(!live || !process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY.includes('[SENSITIVE]')) {
  console.error('Real evaluation requires --live and a usable GEMINI_API_KEY (environment or --key-env). No provider calls made.');process.exitCode=2;
} else main().catch(e=>{console.error('Evaluation failed:',e.code||e.name);process.exitCode=1;});
async function main(){
  const {Pool}=newDb().adapters.createPg(),pool=new Pool();
  await pool.query(require('../lib/schema.cjs'));
  const ctx={pool,channel:'bot',effectivePricing:async()=>require('../data/pricing.json'),stock:{},contacts:{},limit:async()=>{}};
  const limit=Math.min(cases.length,Math.max(1,Number(option('--limit'))||cases.length));
  const codeHash=createHash('sha256');
  for(const name of ['ai.cjs','dialogue.cjs','semantic-consult.cjs','chat-policy.cjs','manager.cjs']) codeHash.update(fs.readFileSync(path.resolve(__dirname,'../lib',name)));
  const result={version:1,mode:'real-provider-isolated-storage',pipeline:legacy?'legacy':'semantic-v1',codeHash:codeHash.digest('hex'),model:require('../lib/gemini.cjs').chatModel(),startedAt:new Date().toISOString(),rows:[],metrics:{}};
  const output=path.resolve(option('--output')||'output/semantic-live-evaluation.json');
  fs.mkdirSync(path.dirname(output),{recursive:true});
  try{
    const workers=Math.min(8,Math.max(1,Number(option('--workers'))||1));
    const queue=cases.slice(0,limit);
    async function worker(){for(let c;(c=queue.shift());){
      const history=[{role:'user',text:'Подбираю ковёр в гостиную 2x3, бюджет 20000'},{role:'model',text:'Какие оттенки предпочитаете?'}];
      const state={...require('../lib/sales.cjs').fresh(),prefs:{size:[2,3],budget:20000,room:'гостиная'}};
      if(c.expected.reference) {
        state.batch=ai.relevant(await ai.products(ctx.effectivePricing,pool),'бежевый 2x3 до 20000',{},2).map(p=>p.id);
        state.stage='selection';
      }
      const chat={key:'tg:evaluation-'+c.id,history:[...history,...(c.history||[])],state};
      const start=Date.now();
      const answer=(legacy?await ai.consult(c.text,chat,ctx):await semantic.run(c.text,chat,ctx,ai))||{};
      const expectedBudget=c.expected.budget??({ 'budget-1':15000,'budget-2':20000,'budget-3':8000,'budget-4':30000,'budget-5':25000 }[c.id]||20000);
      result.rows.push({id:c.id,input:c.text,expected:c,actualIntent:chat.state.dialogue?.primary||answer.topic||null,actualIntents:chat.state.dialogue?.intents||[],reply:answer.reply||null,handoff:!!answer.handoff,reason:answer.reason||null,fallback:answer.fallback||null,elapsedMs:Date.now()-start,
        products:answer.products||[],partial:!!answer.partial,repaired:!!answer.repaired,intentCorrect:chat.state.dialogue?.primary===c.primary,
        allIntentsCorrect:c.intents.length===chat.state.dialogue?.intents?.length&&c.intents.every(i=>chat.state.dialogue.intents.includes(i)),
        contextRetained:JSON.stringify(chat.state.prefs.size)===JSON.stringify(c.expected.size||[2,3])&&chat.state.prefs.budget===expectedBudget,
        // Human adjudication required; never infer semantic quality from a 200 response.
        review:{relevant:null,grounded:null,criticalFactualErrors:null,hallucination:null,taskCompleted:null,necessaryEscalation:null}});
      fs.writeFileSync(output,JSON.stringify(result,null,2));
      console.info(JSON.stringify({event:'evaluation.progress',completed:result.rows.length,total:limit,id:c.id}));
    }}
    await Promise.all(Array.from({length:workers},worker));
    const n=result.rows.length,pct=k=>100*result.rows.filter(r=>r[k]).length/n;
    const lat=result.rows.map(r=>r.elapsedMs).sort((a,b)=>a-b);
    result.metrics={intentRecognitionAccuracy:legacy?null:pct('intentCorrect'),allIntentsAccuracy:legacy?null:pct('allIntentsCorrect'),contextRetention:pct('contextRetained'),responseRelevance:null,knowledgeGroundedness:null,unnecessaryEscalationRate:100*result.rows.filter(r=>r.handoff&&!r.expected.expected.owner).length/n,hallucinationRate:null,taskCompletionRate:null,regressionPassRate:null,criticalFactualErrors:null,
      fallbackRate:100*result.rows.filter(r=>r.fallback).length/n,responseLatencyMs:{p50:lat[Math.floor((n-1)*0.5)],p95:lat[Math.floor((n-1)*0.95)]},tokenConsumption:await require('../lib/ai-usage.cjs').report(pool)};
    result.acceptance='NOT_APPROVED: response quality and escalation require review; all critical scenarios must pass';
    fs.writeFileSync(output,JSON.stringify(result,null,2));
    console.info(JSON.stringify(result.metrics));
  }finally{await pool.end();}
}

