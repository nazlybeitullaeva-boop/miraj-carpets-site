const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {newDb}=require('pg-mem');process.env.NODE_ENV='test';process.env.DATABASE_URL='postgres://review-test';process.env.OWNER_API_TOKEN='review-test-owner';
const memory=newDb(),{Pool}=memory.adapters.createPg();global.__mirazhTestPool=new Pool();
const handler=require('../lib/reviews-handler.cjs'),repo=require('../lib/reviews.cjs'),seed=require('../data/reviews.json');const user={id:'test',role:'owner'};
async function request(method,body,headers={},query={}){let status=200,data;await handler({method,body,query,headers:{origin:'https://uzor-doma.vercel.app','x-requested-with':'Mirazh',...headers}},{setHeader(){},status(s){status=s;return this;},json(x){data=x;}});return {status,data};}
const base={author:'Тестовый покупатель',text:'Только изолированный тест, не публикация.',rating:4,date:'2026-12-01',source:'customer',consent:true,consentEvidence:'Тестовое согласие',photos:[]};
test('all supplied source records, media and honest rating limitations are retained',()=>{
 assert.equal(seed.length,137);assert.equal(new Set(seed.map(repo.hash)).size,137);assert.equal(seed.filter(r=>r.incomplete).length,27);assert.equal(seed.filter(r=>r.ratingUnavailable).length,131);assert.equal(seed.filter(r=>!r.ratingUnavailable).length,6);assert.ok(seed.every(r=>r.rating===null&&r.productId===''));assert.equal(seed.flatMap(r=>r.photos).length,126);for(const r of seed){assert.doesNotThrow(()=>repo.validate(r));for(const p of r.photos)assert.ok(fs.existsSync('.'+p.src));}
});
test('review lifecycle, roles, deduplication, conflict control and cold module reload',async()=>{
 let r=await request('GET');assert.equal(r.status,200);assert.equal(r.data.reviews.length,36);assert.equal(r.data.stats.rated,0);assert.ok(!('consentEvidence' in r.data.reviews[0]));
 assert.deepEqual((await repo.list(true)).filter(r=>r.status==='hidden').map(r=>r.id).sort(),seed.filter(r=>!require('../data/review-selection.json').includes(r.id)).map(r=>r.id).sort());
 assert.equal((await request('GET',null,{}, {admin:'1'})).status,401);
 assert.equal((await request('POST',{review:base})).status,401);
 assert.equal((await request('POST',{review:base},{origin:'https://example.net'})).status,403);
 assert.equal((await request('POST',{review:base,status:'published'},{authorization:'Bearer review-test-owner'})).status,200);
 const records=await repo.list(true),saved=records.find(r=>r.content.author===base.author);assert.ok(saved);assert.equal((await repo.list()).length,37);
 let result=await repo.save({action:'import',reviews:[base,base]},user);assert.equal(result.saved,0);assert.equal(result.duplicates,2);
 await assert.rejects(repo.save({review:{id:saved.id,content:base},revision:0,status:'hidden'},user),{status:409});
 await assert.rejects(repo.save({review:{id:saved.id,content:base},revision:1,status:'published'},{id:'editor',role:'editor'}),{status:403});
 await assert.rejects(repo.save({review:{...base,text:'Без согласия',consent:false},status:'published'},user),{status:400});
 await repo.save({review:{id:saved.id,content:base},revision:1,status:'hidden'},user);assert.equal((await repo.list()).length,36);
 const first=(await repo.list(true)).find(r=>r.id===seed[1].id);await repo.save({review:{id:first.id,content:first.content},revision:1,status:'hidden'},user);
 delete require.cache[require.resolve('../lib/reviews.cjs')];const fresh=require('../lib/reviews.cjs');assert.equal((await fresh.list()).length,35);assert.equal((await fresh.list(true)).find(r=>r.id===first.id).status,'hidden');
 result=await fresh.save({action:'ai-submit',review:{...base,text:'Будущий ИИ-импорт с подтверждением'}},user);assert.equal(result.saved,1);assert.equal((await fresh.list(true)).find(r=>r.id===result.ids[0]).status,'draft');
 await assert.rejects(fresh.save({action:'ai-submit',review:{...base,text:'Без разрешения',consent:false}},user),{status:400});
});
test('validation, safe rendering and per-product linkage',()=>{
 for(const change of [{rating:6},{date:'2026-02-31'},{productId:'not-real'},{text:'Телефон +7 999 123 45 67'},{sourceUrl:'javascript:alert(1)'},{photos:[{src:'javascript:alert(1)',alt:'x'}]}])assert.throws(()=>repo.validate({...base,...change}));
 const r={...base,id:'safe',author:'<img src=x onerror=alert(1)>',text:'<script>evil()</script>',photos:[],dateLabel:'',incomplete:false};const html=require('../lib/review-page.cjs').card(r);assert.ok(!html.includes('<script>evil'));assert.match(html,/&lt;script&gt;/);
 assert.deepEqual(repo.publicRecord({id:'1',content:{...base,photoConsent:false,photos:[{src:'/assets/reviews/x.webp',alt:''}]}}).photos,[]);
 const s=repo.stats([{rating:5},{rating:1},{rating:null}]);assert.equal(s.average,3);assert.equal(s.rated,2);assert.equal(s.total,3);
});

test('curated storefront contains complete stories without import details or invented ratings',()=>{
 const selection=require('../data/review-selection.json'),rows=seed.filter(r=>selection.includes(r.id));assert.equal(rows.length,36);assert.ok(rows.every(r=>!r.incomplete));
 const html=require('../lib/review-page.cjs').page(rows,repo.stats(rows));assert.ok(!/PDF|выгрузк|неразличим|источник|Оценки на Авито|Без оценки/.test(html));assert.ok(!html.includes('review-stars'));assert.ok(html.includes('Избранные истории'));
});
