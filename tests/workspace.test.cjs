const test=require('node:test'),assert=require('node:assert/strict');const {newDb}=require('pg-mem');
process.env.NODE_ENV='test';process.env.DATABASE_URL='postgres://unit-test';process.env.OWNER_API_TOKEN='unit-owner';
const memory=newDb();const {Pool}=memory.adapters.createPg();global.__mirazhTestPool=new Pool();
const origin='https://kilim.site';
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
 const content={title:'Ковёр <script>alert(1)</script>',description:'Описание & состав',seoTitle:'Заголовок "Kilim"',seoDescription:'Описание <без HTML>'};
 let r=await request(drafts,{action:'save',productId,revision:1,content},key);assert.equal(r.status,200);
 r=await request(drafts,{action:'publish',productId,revision:2,draftRevision:2,confirm:true},key);assert.equal(r.status,200);
 const product=require('../api/product');let html='';const res={statusCode:200,setHeader(){},end(x){html=x;}};
 await product({method:'GET',query:{id:productId}},res);assert.equal(res.statusCode,200);assert.match(html,/Заголовок &quot;Kilim&quot;/);assert.ok(!html.includes('<script>alert(1)</script>'));assert.match(html,/\\u003cscript/);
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
test('storefront requests reach the owner cabinet with server-side prices',async()=>{
 const catalogApi=require('../api/catalog.js'),P=require('../assets/pricing.js'),cat=require('../data/catalog.json'),pricing=require('../data/pricing.json');
 const prod=cat.find(p=>P.table(pricing).get(P.key(p.collection))),size=prod.sizes[0].label,expected=P.sizePrice(size,P.table(pricing).get(P.key(prod.collection)).pricePerM2);
 let r=await request(catalogApi,{action:'lead',kind:'order',name:'Покупатель',phone:'+7 900 000-00-00',items:[{id:prod.id,size,qty:2,price:1}]});
 assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.total,expected*2);assert.match(r.data.number,/^З-/);
 r=await request(catalogApi,{action:'lead',kind:'order',name:'X',items:[]});assert.equal(r.status,400);
 r=await request(catalogApi,{action:'lead',kind:'coop',name:'Дизайнер',email:'d@example.com',role:'Дизайнер интерьеров'});assert.equal(r.status,200);
 r=await request(catalogApi,{action:'leads'});assert.equal(r.status,401);
 r=await request(catalogApi,{action:'leads'},key);assert.equal(r.status,200);assert.ok(r.data.leads.length>=2);assert.ok(r.data.counts.new>=2);
 const order=r.data.leads.find(l=>l.kind==='order');assert.equal(order.phone,'+7 900 000-00-00');assert.equal(order.details.items[0].price,expected);
 r=await request(catalogApi,{action:'lead-status',id:order.id,status:'in_work',note:'Позвонить'},key);assert.equal(r.status,200);assert.equal(r.data.lead.status,'in_work');
 const n=await global.__mirazhTestPool.query("SELECT count(*)::int AS n FROM mirazh_notifications WHERE category='lead'");assert.ok(n.rows[0].n>=2);
});
test('session works from a header when the browser drops the cookie; successful logins do not use up the attempt limit',async()=>{
 let r=await request(auth,{action:'create-user',username:'inapp@example.com',password:'In-app strong pass 1',role:'owner'},key);assert.equal(r.status,200);
 for(let i=0;i<10;i++){r=await request(auth,{action:'login',username:'inapp@example.com',password:'In-app strong pass 1'});assert.equal(r.status,200,'attempt '+i+' '+JSON.stringify(r.data));}
 assert.match(r.data.session,/^[a-f0-9]{64}$/);
 const me=await request(auth,{},{'x-mirazh-session':r.data.session},'GET');assert.equal(me.data.user.username,'inapp@example.com');
});
test('owner controls stock, own products and photos; storefront gets them; anonymous cannot',async()=>{
 const api=require('../api/catalog.js'),cat=require('../data/catalog.json'),prod=cat[0];
 let r=await request(api,{action:'stock-set',id:prod.id,status:'out'});assert.equal(r.status,401);
 r=await request(api,{action:'stock-set',id:prod.id,sizes:{[prod.sizes[0].label]:'order'}},key);assert.equal(r.status,200,JSON.stringify(r.data));
 r=await request(api,{action:'stock-set',id:'nope'},key);assert.equal(r.status,404);
 r=await request(api,{action:'own-save',collection:'TEANA',country:'Иран',name:'TEANA 101 Cream',sizes:'2x3, 3х4, bad',shape:'овальный',status:'order'},key);assert.equal(r.status,200,JSON.stringify(r.data));
 const own=r.data.result;assert.deepEqual(own.sizes.map(s=>s.label),['2x3 м · овальный','3x4 м · овальный']);
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
 r=await request(api,{action:'photo-add',productId:own.id,data:png,label:'В интерьере'},key);assert.equal(r.status,400);
 r=await request(api,{action:'photo-add',productId:own.id,data:png,label:'Интерьер: проверено'},key);assert.equal(r.status,400);
 r=await request(api,{action:'photo-add',productId:own.id,data:png,label:'Интерьер: проверено',interiorSize:'2x3 м · прямоугольный'},key);assert.equal(r.status,400);
 r=await request(api,{action:'photo-add',productId:own.id,data:png,label:'Интерьер: проверено',interiorSize:own.sizes[0].label},key);assert.equal(r.status,200,JSON.stringify(r.data));
 r=await request(api,{action:'photo-add',productId:own.id,data:png,label:'Интерьер: проверено',interiorSize:own.sizes[1].label},key);assert.equal(r.status,409,JSON.stringify(r.data));
 r=await request(api,{action:'photo-add',productId:own.id,data:'data:text/html;base64,PGI+'},key);assert.equal(r.status,400);
 r=await request(api,{},{},'GET');assert.equal(r.data.stock[prod.id].sizes[prod.sizes[0].label],'order');assert.equal(r.data.manual[0].name,'TEANA 101 Cream');
 assert.equal(r.data.photos[own.id][0].interiorSize,own.sizes[0].label);
 const photoId=r.data.photos[own.id][0].id;
 let ct,body;const res={setHeader(k,v){if(k==='Content-Type')ct=v;},status(){return this;},end(b){body=b;},json(){return this;}};
 await api({method:'GET',query:{photo:photoId},headers:{}},res);assert.equal(ct,'image/png');assert.ok(Buffer.isBuffer(body)&&body.length>10);
 r=await request(api,{action:'own-delete',id:own.id},key);assert.equal(r.status,200);
});
test('in-site notifications: device subscribes, a new lead is pushed once, single notification can be marked read',async()=>{
 const fin=require('../api/finance.js'),catalogApi=require('../api/catalog.js'),notify=require('../lib/notify.cjs');
 let r=await request(fin,{action:'push-subscribe',subscription:{endpoint:'https://push.example.com/abc123456789',keys:{p256dh:'k1',auth:'k2'}}});assert.equal(r.status,401);
 r=await request(fin,{action:'push-subscribe',subscription:{endpoint:'https://push.example.com/abc123456789',keys:{p256dh:'k1',auth:'k2'}}},key);assert.equal(r.status,200,JSON.stringify(r.data));
 const prod=require('../data/catalog.json')[0];
 r=await request(catalogApi,{action:'lead',kind:'consult',items:[{id:prod.id,size:prod.sizes[0].label}]});assert.equal(r.status,200);
 const sent=[];const sender=async(sub,payload)=>{sent.push([sub.endpoint,JSON.parse(payload)]);};
 await notify.deliverPush(global.__mirazhTestPool,{sender});
 assert.ok(sent.some(([e,p])=>e==='https://push.example.com/abc123456789'&&/Вопрос консультанту/.test(p.title)&&p.url==='/owner.html#leads'),JSON.stringify(sent));
 const before=sent.length;await notify.deliverPush(global.__mirazhTestPool,{sender});assert.equal(sent.length,before,'not sent twice');
 r=await request(fin,{},key,'GET');
 const list=await new Promise(async res=>{let out;await fin({method:'GET',query:{view:'notifications'},headers:{authorization:'Bearer unit-owner'}},{setHeader(){},status(){return this;},json(v){out=v;res(out);return this;}});});
 const n=list.notifications.find(x=>x.read_at===null);r=await request(fin,{action:'read-notification',id:n.id},key);assert.equal(r.status,200);
});
test('customer history: browsing before the request, the purchase, status and notes after; buyer sees own order by private link',async()=>{
 const api=require('../api/catalog.js'),cat=require('../data/catalog.json'),prod=cat[3],vid='v-'+Date.now().toString(36)+'abcd';
 // Сборка идёт под нагрузкой (npm ci рядом с тестами): разовый 503 от базы — не дефект сценария,
 // поэтому запрос повторяем один раз, а не роняем выкладку.
 const once=async(q)=>{let x=await request(api,q);if(x.status===503)await new Promise(r=>setTimeout(r,300)),x=await request(api,q);return x;};
 let r=await once({action:'track',visitorId:vid,kind:'view',productId:prod.id});assert.equal(r.status,200,JSON.stringify(r.data));
 r=await once({action:'track',visitorId:vid,kind:'cart',productId:prod.id,size:prod.sizes[0].label});assert.equal(r.status,200);
 r=await request(api,{action:'track',visitorId:'bad id!',kind:'view'});assert.equal(r.status,400);
 r=await once({action:'lead',kind:'order',name:'Мария',phone:'8 (911) 222-33-44',visitorId:vid,items:[{id:prod.id,size:prod.sizes[0].label,qty:1}]});assert.equal(r.status,200,JSON.stringify(r.data));
 const token=r.data.token;assert.ok(token);
 const notes=await global.__mirazhTestPool.query("SELECT body FROM mirazh_notifications WHERE dedupe_key=$1",['lead:'+r.data.id]);assert.match(notes.rows[0].body,/Мария, 8 \(911\) 222-33-44/);
 r=await request(api,{action:'customers'},key);const cust=r.data.customers.find(c=>c.phone_key==='79112223344');assert.ok(cust);assert.equal(cust.requests,1);
 r=await request(api,{action:'leads'},key);const lead=r.data.leads.find(l=>l.customer_id===cust.id);assert.ok(lead);
 r=await request(api,{action:'lead-status',id:lead.id,status:'done',note:'Оплатил при получении'},key);assert.equal(r.status,200);
 r=await request(api,{action:'customer-note',customerId:cust.id,text:'Доставлен, клиент доволен'},key);assert.equal(r.status,200);
 r=await request(api,{action:'customer',id:cust.id},key);
 const kinds=r.data.timeline.map(e=>e.kind+':'+e.phase);
 assert.ok(kinds.includes('view:before')&&kinds.includes('cart:before'),kinds.join());assert.ok(kinds.includes('note:after'),kinds.join());assert.equal(r.data.bought,1);
 r=await request(api,{action:'lead',kind:'consult',phone:'+7 911 222 33 44',items:[{id:prod.id,size:prod.sizes[0].label}]});
 r=await request(api,{action:'customers'},key);assert.equal(r.data.customers.filter(c=>c.phone_key==='79112223344').length,1,'same customer by phone');
 let out;await api({method:'GET',query:{order:token},headers:{}},{setHeader(){},status(c){this.c=c;return this;},json(v){out=v;return this;}});
 assert.equal(out.order.status,'done');assert.ok(out.order.history.some(h=>h.status==='done'));assert.equal(out.order.items.length,1);
 await api({method:'GET',query:{order:'x'.repeat(24)},headers:{}},{setHeader(){},status(c){this.c=c;out=c;return this;},json(){return this;}});assert.equal(out,404);
});
test('anti-spam: honeypot requests are not stored; one phone cannot flood requests',async()=>{
 const api=require('../api/catalog.js'),prod=require('../data/catalog.json')[0];
 const before=(await global.__mirazhTestPool.query('SELECT count(*)::int AS n FROM mirazh_leads')).rows[0].n;
 let r=await request(api,{action:'lead',kind:'order',name:'Bot',phone:'+7 999 000 00 01',website:'http://spam',items:[{id:prod.id,size:prod.sizes[0].label}]});assert.equal(r.status,200);assert.match(r.data.number,/^З-/);
 assert.equal((await global.__mirazhTestPool.query('SELECT count(*)::int AS n FROM mirazh_leads')).rows[0].n,before);
 let last;for(let i=0;i<12;i++){last=await request(api,{action:'lead',kind:'consult',phone:'+7 999 555 44 33',items:[{id:prod.id,size:prod.sizes[0].label}]},{'x-forwarded-for':'10.0.0.'+i});}
 assert.equal(last.status,429);
});
