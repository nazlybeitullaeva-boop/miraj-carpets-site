const test=require('node:test'),assert=require('node:assert/strict');const {newDb}=require('pg-mem');
process.env.NODE_ENV='test';process.env.DATABASE_URL='postgres://unit-test';process.env.OWNER_API_TOKEN='unit-owner';
const memory=newDb();const {Pool}=memory.adapters.createPg();global.__mirazhTestPool=new Pool();
const origin='https://uzor-doma.vercel.app';
async function request(handler,body,headers={},method='POST'){
 let status=200,data,out={};const res={setHeader(k,v){out[k]=v;},status(c){status=c;return this;},json(v){data=v;return this;}};
 await handler({method,body,headers:{origin,'x-requested-with':'Mirazh',...headers}},res);return {status,data,headers:out};
}
const auth=require('../api/auth'),drafts=require('../api/drafts'),key={authorization:'Bearer unit-owner'};let cookie,productId=require('../data/catalog.json')[0].id;
test('database access, roles and publication lifecycle',async()=>{
 let r=await request(auth,{action:'create-user',username:'owner',password:'Strong test password 123',role:'owner'},key);assert.equal(r.status,200,JSON.stringify(r.data));
 r=await request(auth,{action:'login',username:'owner',password:'wrong password'});assert.equal(r.status,401);
 r=await request(auth,{action:'login',username:'owner',password:'Strong test password 123'});assert.equal(r.status,200,JSON.stringify(r.data));cookie=r.headers['Set-Cookie'].split(';')[0];assert.match(r.headers['Set-Cookie'],/HttpOnly; Secure; SameSite=Strict/);
 const content={title:'Название',description:'Описание',seoTitle:'SEO название',seoDescription:'SEO описание'};
 r=await request(drafts,{action:'save',productId,revision:0,content},{cookie});assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.revision,1);
 r=await request(drafts,{action:'save',productId,revision:0,content},{cookie});assert.equal(r.status,409);
 r=await request(drafts,{action:'publish',productId,revision:0,draftRevision:1,confirm:true},{cookie});assert.equal(r.status,200,JSON.stringify(r.data));
 r=await request(require('../api/catalog'),undefined,{},'GET');assert.equal(r.data.publications[0].content.title,'Название');
 r=await request(drafts,{action:'undo-publication',productId,revision:1,confirm:true},{cookie});assert.equal(r.status,200,JSON.stringify(r.data));assert.deepEqual(r.data.content,{});
 r=await request(auth,{action:'create-user',username:'editor',password:'Strong editor password 123',role:'editor'},{cookie});assert.equal(r.status,200);
 r=await request(auth,{action:'login',username:'editor',password:'Strong editor password 123'});const editorCookie=r.headers['Set-Cookie'].split(';')[0];
 r=await request(drafts,{action:'publish',productId,revision:2,draftRevision:1,confirm:true},{cookie:editorCookie});assert.equal(r.status,403);
 r=await request(drafts,{action:'save',productId,revision:1,content:{...content,price:100}},{cookie:editorCookie});assert.equal(r.status,400);
 r=await request(auth,{action:'users'},{cookie:editorCookie});assert.equal(r.status,403);
 r=await request(auth,{action:'logout'},{cookie});assert.equal(r.status,200);
 r=await request(drafts,undefined,{cookie},'GET');assert.equal(r.status,401);
});
test('cross-origin mutation is refused',async()=>{const r=await request(auth,{action:'login',username:'owner',password:'Strong test password 123'},{origin:'https://attacker.example'});assert.equal(r.status,403);});
test('draft schemas never accept commercial fields',()=>{assert.throws(()=>drafts.validate({title:'a',description:'b',seoTitle:'c',seoDescription:'d',retailPrice:1}));});
test('published SEO is rendered safely and unknown products return 404',async()=>{
 const content={title:'Ковёр <script>alert(1)</script>',description:'Описание & состав',seoTitle:'Заголовок "Мираж"',seoDescription:'Описание <без HTML>'};
 let r=await request(drafts,{action:'save',productId,revision:1,content},key);assert.equal(r.status,200);
 r=await request(drafts,{action:'publish',productId,revision:2,draftRevision:2,confirm:true},key);assert.equal(r.status,200);
 const product=require('../api/product');let html='';const res={statusCode:200,setHeader(){},end(x){html=x;}};
 await product({method:'GET',query:{id:productId}},res);assert.equal(res.statusCode,200);assert.match(html,/Заголовок &quot;Мираж&quot;/);assert.ok(!html.includes('<script>alert(1)</script>'));assert.match(html,/\\u003cscript/);
 await product({method:'GET',query:{id:'missing'}},res);assert.equal(res.statusCode,404);
});
test('password change verifies old password and revokes existing sessions',async()=>{
 let r=await request(auth,{action:'login',username:'owner',password:'Strong test password 123'});assert.equal(r.status,200);const oldCookie=r.headers['Set-Cookie'].split(';')[0];
 r=await request(auth,{action:'change-password',currentPassword:'incorrect',newPassword:'New strong password 456'},{cookie:oldCookie});assert.equal(r.status,401);
 r=await request(auth,{action:'change-password',currentPassword:'Strong test password 123',newPassword:'New strong password 456'},{cookie:oldCookie});assert.equal(r.status,200);const newCookie=r.headers['Set-Cookie'].split(';')[0];
 r=await request(drafts,undefined,{cookie:oldCookie},'GET');assert.equal(r.status,401);
 r=await request(drafts,undefined,{cookie:newCookie},'GET');assert.equal(r.status,200);
 r=await request(auth,{action:'login',username:'owner',password:'Strong test password 123'});assert.equal(r.status,401);
 r=await request(auth,{action:'login',username:'owner',password:'New strong password 456'});assert.equal(r.status,200);
});
test('owner edits price per m2; staff cannot; storefront gets merged price list and contacts',async()=>{
 const catalogApi=require('../api/catalog');process.env.MANAGER_TELEGRAM='@mirazh_manager';
 let r=await request(catalogApi,{collection:'DECO',country:'Турция',pricePerM2:3500},key);assert.equal(r.status,200,JSON.stringify(r.data));
 r=await request(catalogApi,undefined,{},'GET');assert.equal(r.data.pricing.collections.DECO.pricePerM2,3500);assert.equal(r.data.pricing.collections.MONALIZA.pricePerM2,2300);assert.equal(r.data.contacts.telegram,'mirazh_manager');
 r=await request(catalogApi,{collection:'DECO',pricePerM2:5},key);assert.equal(r.status,400);
 r=await request(auth,{action:'login',username:'editor',password:'Strong editor password 123'});const ed=r.headers['Set-Cookie'].split(';')[0];
 r=await request(catalogApi,{collection:'DECO',pricePerM2:1000},{cookie:ed});assert.equal(r.status,403);
 r=await request(catalogApi,{collection:'DECO',pricePerM2:1000},{origin:'https://evil.example'});assert.equal(r.status,403);
});
test('ACCESS_RESET_AT retires older accounts, sessions and lets the login be created again',async()=>{
 let r=await request(auth,{action:'create-user',username:'old@example.com',password:'Old strong password 123',role:'owner'},key);assert.equal(r.status,200);
 r=await request(auth,{action:'login',username:'old@example.com',password:'Old strong password 123'});assert.equal(r.status,200);const old=r.headers['Set-Cookie'].split(';')[0];
 process.env.ACCESS_RESET_AT=new Date(Date.now()+1000).toISOString();
 try{
  r=await request(auth,{},{cookie:old},'GET');assert.equal(r.data.user,null);
  r=await request(auth,{action:'login',username:'old@example.com',password:'Old strong password 123'});assert.equal(r.status,401);
  r=await request(auth,{action:'users'},key);assert.ok(!r.data.users.some(u=>u.username==='old@example.com'));
  process.env.ACCESS_RESET_AT=new Date(Date.now()-1).toISOString();
  await new Promise(x=>setTimeout(x,5));
  r=await request(auth,{action:'create-user',username:'old@example.com',password:'New strong password 456',role:'owner'},key);assert.equal(r.status,200,JSON.stringify(r.data));
  r=await request(auth,{action:'login',username:'old@example.com',password:'New strong password 456'});assert.equal(r.status,200);
 }finally{delete process.env.ACCESS_RESET_AT;}
});
test('OWNER_LOGIN bootstrap creates the owner once on first login',async()=>{
 const a=require('../lib/auth.cjs');process.env.OWNER_LOGIN='Boss';process.env.OWNER_PASSWORD_HASH=await a.passwordHash('Boss strong password 1');
 try{
  let r=await request(auth,{action:'login',username:'boss',password:'wrong password here'});assert.equal(r.status,401);
  r=await request(auth,{action:'login',username:'boss',password:'Boss strong password 1'});assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.user.role,'owner');
  r=await request(auth,{action:'login',username:'boss',password:'Boss strong password 1'});assert.equal(r.status,200);
  r=await request(auth,{action:'users'},key);assert.equal(r.data.users.filter(u=>u.username==='boss').length,1);
 }finally{delete process.env.OWNER_LOGIN;delete process.env.OWNER_PASSWORD_HASH;}
});
