const auth=require('../lib/auth.cjs');
const {admin}=require('../lib/commerce.cjs');
const catalog=require('../data/catalog.json');
const fields=['title','description','seoTitle','seoDescription'];
// The same ИИ-менеджер as in the chat (lib/manager.cjs), in «product card text» mode.
const M=require('../lib/manager.cjs'),P=require('../assets/pricing.js'),specs=require('../data/collections.json');
const DEFAULT_INSTRUCTION='Подготовь продающее описание карточки тем же голосом, что в чате с покупателями';
let cards=null;const card=id=>{if(!cards)cards=new Map(P.prepare(catalog,{collections:require('../data/pricing.json').collections},specs).map(p=>[p.id,p]));return cards.get(id)||[...cards.values()].find(p=>p.baseId===id)||null;};
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST')return res.status(405).json({error:'POST required'});
 try{auth.safeRequest(req);auth.permit(await auth.actor(req),["owner", "editor"]);}catch(e){return auth.respondError(res,e);}
 const {productId}=req.body||{};const instruction=typeof (req.body||{}).instruction==='string'&&req.body.instruction.trim()?req.body.instruction.trim():DEFAULT_INSTRUCTION;
 const product=catalog.find(p=>p.id===productId);
 if(!product||typeof instruction!=='string'||instruction.length<3||instruction.length>1500)return res.status(400).json({error:'Выберите товар и задайте команду длиной 3–1500 знаков'});
 const G=require('../lib/gemini.cjs'),model=G.textModel();
 if(!G.headers()['x-goog-api-key'])return res.status(503).json({error:'Gemini ещё не подключён. Добавьте GEMINI_API_KEY в настройках сервера.'});
 if(!model)return res.status(503).json({error:'Проверьте модель Gemini в настройках сервера'});
 const c=card(product.id)||{},sp=c.specs||{};
 const facts={name:product.name,sku:product.sku,country:product.country,collection:product.collection,material:sp.material||product.material,pile:sp.pile,pileType:sp.pileType,density:sp.density,base:sp.base,production:sp.production,fringe:sp.fringe,design:(c.designs||[])[0]||sp.design,colors:c.colors,rooms:c.rooms||sp.purpose,shape:product.shape,sizes:product.sizes.map(s=>String(s.label).split(' · ')[0])};
 for(const k of Object.keys(facts))if(facts[k]===undefined||facts[k]===null||(Array.isArray(facts[k])&&!facts[k].length)||/^(Уточняется|См\.)/.test(String(facts[k])))delete facts[k];
 try{
  const r=await fetch(G.url(model),{method:'POST',signal:AbortSignal.timeout(25000),headers:G.headers(),body:JSON.stringify({systemInstruction:{parts:[{text:M.copySystem()}]},contents:[{role:'user',parts:[{text:JSON.stringify({instruction,facts})}]}],generationConfig:G.config(model,{maxOutputTokens:1600,responseMimeType:'application/json',responseSchema:{type:'OBJECT',properties:Object.fromEntries(fields.map(k=>[k,{type:'STRING'}])),required:fields}})})});
  if(!r.ok)return res.status(502).json({error:'Gemini не вернул результат. Проверьте ключ, модель и доступный лимит.'});
  const data=await r.json();const candidate=data.candidates?.[0];if(candidate?.finishReason!=='STOP')throw Error();
  const draft=JSON.parse(candidate.content.parts.map(p=>p.text||'').join(''));
  if(fields.some(k=>typeof draft[k]!=='string'||!draft[k].trim()||draft[k].length>5000))throw Error();
  return res.json({productId,draft:Object.fromEntries(fields.map(k=>[k,draft[k]])),published:false,reviewRequired:true});
 }catch{return res.status(502).json({error:'Не удалось получить корректный черновик. Товар не изменён.'});}
};
