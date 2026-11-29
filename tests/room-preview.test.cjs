const test=require('node:test');const assert=require('node:assert/strict');
const room=require('../lib/room-preview.cjs');
const catalog=require('../data/catalog.json');
const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0,0x10,0x4a,0x46,0x49,0x46,0,1]);
const png=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(16)]);
const roomUrl='data:image/jpeg;base64,'+jpeg.toString('base64');
const ORIGIN='https://uzor-doma.vercel.app';
function call(body,headers={origin:ORIGIN,'x-requested-with':'Mirazh'},method='POST'){
 delete require.cache[require.resolve('../api/room-preview.js')];
 return new Promise(done=>{const res={code:200,setHeader(){},status(c){this.code=c;return this;},json(b){done({code:this.code,body:b});return this;}};
 require('../api/room-preview.js')({method,headers,body,socket:{remoteAddress:'198.51.100.'+Math.random()}},res);});
}
function clearEnv(){for(const k of ['ROOM_PREVIEW_PROVIDER','ROOM_PREVIEW_MODEL','GEMINI_API_KEY','OPENAI_API_KEY','DATABASE_URL','POSTGRES_URL','SITE_URL'])delete process.env[k];}

test('room preview is disabled until a provider and key are configured',async()=>{
 clearEnv();assert.equal(room.settings().enabled,false);
 assert.deepEqual((await call(undefined,{},'GET')).body,{enabled:false});
 assert.equal((await call({productId:catalog[0].id,image:roomUrl})).code,503);
 process.env.ROOM_PREVIEW_PROVIDER='gemini';assert.equal(room.settings().enabled,false);
 process.env.GEMINI_API_KEY='k';assert.equal(room.settings().model,'gemini-2.5-flash-image');
 process.env.ROOM_PREVIEW_MODEL='../evil';assert.equal(room.settings().enabled,false);clearEnv();
});
test('room preview rejects cross-site requests and non-image uploads',async()=>{
 clearEnv();process.env.ROOM_PREVIEW_PROVIDER='gemini';process.env.GEMINI_API_KEY='k';
 assert.equal((await call({productId:catalog[0].id,image:roomUrl},{origin:'https://evil.example'})).code,403);
 assert.equal((await call({productId:'missing',image:roomUrl})).code,400);
 assert.throws(()=>room.parseRoomImage('data:image/jpeg;base64,'+Buffer.from('<svg/>').toString('base64')),/не похож/);
 assert.throws(()=>room.parseRoomImage('data:image/svg+xml;base64,AAAA'),/JPEG/);
 assert.throws(()=>room.parseRoomImage('data:image/jpeg;base64,'+'A'.repeat(5e6)),/слишком/);
 clearEnv();
});
test('carpet photos are only loaded from known supplier hosts',async()=>{
 await assert.rejects(room.loadCarpetPhoto({photos:[{src:'https://169.254.169.254/x.jpg'}]},async()=>{throw Error('must not fetch');}),/недоступно/);
 await assert.rejects(room.loadCarpetPhoto({photos:[{src:'/assets/../package.json'}]}),/недоступно/);
 const got=await room.loadCarpetPhoto({photos:[{src:'https://kovry-opt.ru/a.jpg'}]},async()=>({ok:true,arrayBuffer:async()=>jpeg}));
 assert.equal(got.mime,'image/jpeg');
});
test('gemini adapter sends room and carpet and returns a validated image',async()=>{
 clearEnv();process.env.ROOM_PREVIEW_PROVIDER='gemini';process.env.GEMINI_API_KEY='test-key';
 const p=catalog.find(x=>/^https:\/\/kovry-opt\.ru\//.test(x.photos[0].src));const oldFetch=global.fetch;const sent=[];
 global.fetch=async(url,opt)=>{sent.push([String(url),opt]);if(String(url).includes('kovry-opt'))return {ok:true,arrayBuffer:async()=>jpeg};
  return {ok:true,json:async()=>({candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:png.toString('base64')}}]}}]})};};
 try{const r=await call({productId:p.id,sizeIdx:0,image:roomUrl});assert.equal(r.code,200);assert.match(r.body.image,/^data:image\/png;base64,/);
  const [url,opt]=sent.find(([u])=>u.includes('generativelanguage'));assert.match(url,/gemini-2\.5-flash-image:generateContent$/);assert.equal(opt.headers['x-goog-api-key'],'test-key');
  const parts=JSON.parse(opt.body).contents[0].parts;assert.equal(parts.length,3);assert.match(parts[0].text,new RegExp(p.sizes[0].label.split(' ')[0].replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));}
 finally{global.fetch=oldFetch;clearEnv();}
});
test('provider output that is not an image is refused',async()=>{
 clearEnv();process.env.ROOM_PREVIEW_PROVIDER='openai';process.env.OPENAI_API_KEY='test-key';
 const p=catalog.find(x=>/^https:\/\/kovry-opt\.ru\//.test(x.photos[0].src));const oldFetch=global.fetch;
 global.fetch=async url=>String(url).includes('kovry-opt')?{ok:true,arrayBuffer:async()=>jpeg}:{ok:true,json:async()=>({data:[{b64_json:Buffer.from('<html>').toString('base64')}]})};
 try{const r=await call({productId:p.id,image:roomUrl});assert.equal(r.code,502);}finally{global.fetch=oldFetch;clearEnv();}
});
test('visitors are rate limited',async()=>{
 clearEnv();process.env.ROOM_PREVIEW_PROVIDER='gemini';process.env.GEMINI_API_KEY='k';process.env.ROOM_PREVIEW_LIMIT_PER_IP='1';
 const p=catalog.find(x=>/^https:\/\/kovry-opt\.ru\//.test(x.photos[0].src));const oldFetch=global.fetch;
 global.fetch=async url=>String(url).includes('kovry-opt')?{ok:true,arrayBuffer:async()=>jpeg}:{ok:true,json:async()=>({candidates:[{content:{parts:[{inlineData:{data:png.toString('base64')}}]}}]})};
 const handler=require('../api/room-preview.js');const headers={origin:ORIGIN,'x-requested-with':'Mirazh','x-real-ip':'203.0.113.9'};
 const run=()=>new Promise(done=>handler({method:'POST',headers,body:{productId:p.id,image:roomUrl}},{code:200,setHeader(){},status(c){this.code=c;return this;},json(){done(this.code);return this;}}));
 try{assert.equal(await run(),200);assert.equal(await run(),429);}finally{global.fetch=oldFetch;delete process.env.ROOM_PREVIEW_LIMIT_PER_IP;clearEnv();}
});
