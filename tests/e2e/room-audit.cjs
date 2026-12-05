'use strict';
// 26 scenarios on each of desktop and touch mobile. Only the image provider is stubbed;
// catalog, storefront, compression, DOM, download and browser interactions are real.
const {chromium,devices}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),sharp=require('sharp');
const base=process.env.ROOM_TEST_URL||'http://localhost:4180',out=path.resolve(__dirname,'../../output/room-audit');
fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch(),results=[];
 const fixtures={};for(const format of ['jpeg','png','webp'])fixtures[format]=await sharp({create:{width:1800,height:1200,channels:3,background:'#be9470'}})[format]().toBuffer();
 const result='data:image/jpeg;base64,'+fixtures.jpeg.toString('base64');
 try{for(const [device,options] of [['desktop',{viewport:{width:1440,height:1000}}],['mobile',devices['iPhone 13']]]){
  const context=await browser.newContext(options),page=await context.newPage();page.setDefaultTimeout(8000);page.setDefaultNavigationTimeout(30000);
  let mode='ok',delay=0,sent=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/catalog',async route=>{
   const req=route.request();
   if(req.method()==='GET'){const response=await route.fetch();return route.fulfill({response,json:{...await response.json(),roomPreview:true}});}
   const body=req.postDataJSON();if(body?.action!=='room-preview')return route.continue();
   sent.push(body);const selected=mode;await new Promise(r=>setTimeout(r,delay));
   if(selected==='malformed')return route.fulfill({status:200,body:'not json'}).catch(()=>{});
   if(selected==='429'||selected==='503')return route.fulfill({status:Number(selected),json:{error:'Временно недоступно. Повторите позже.'}}).catch(()=>{});
   return route.fulfill({json:{image:selected==='bad-image'?'data:image/jpeg;base64,/9j/AAAA':result}}).catch(()=>{});
  });
  const visible=async id=>assert.equal(await page.locator(id).isVisible(),true,id);
  const hidden=async id=>assert.equal(await page.locator(id).isVisible(),false,id);
  const upload=async(format='jpeg')=>{await page.setInputFiles('#room-file',{name:'room.'+format,mimeType:'image/'+format,buffer:fixtures[format]});await page.waitForFunction(()=>!roomPreview.loading&&!!roomPreview.image);};
  const ready=async()=>{await upload();await page.check('#room-consent');};
  const generate=async()=>{await ready();await page.click('#room-generate');await page.waitForSelector('#room-after:not(.hidden)');};
  const busy=async()=>{delay=700;await ready();await page.click('#room-generate');await page.waitForSelector('#room-loading:not(.hidden)');};
  const settle=()=>page.waitForTimeout(900);
  const scenarios=[
   ['unconfigured service has visible explanation',async()=>{await page.evaluate(()=>{roomPreview.enabled=false;renderRoomPreview();});await visible('#room-error');await ready();assert.equal(await page.isDisabled('#room-generate'),true);await page.evaluate(()=>generateRoomPreview());assert.equal(sent.length,0);}],
   ['duplicate generate calls send only one request',async()=>{await busy();await page.evaluate(()=>generateRoomPreview());await settle();assert.equal(sent.length,1);await visible('#room-after');}],
   ['drag and drop photo',async()=>{await page.locator('#room-drop').evaluate((el,bytes)=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(bytes)],'room.png',{type:'image/png'}));el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));},[...fixtures.png]);await page.waitForSelector('#room-before:not(.hidden)');assert.equal(await page.isDisabled('#room-generate'),true);}],
   ['timeout releases controls and shows retry message',async()=>{await page.evaluate(()=>{const original=window.setTimeout;window.setTimeout=(fn,ms,...args)=>original(fn,ms===80000?30:ms,...args);});delay=700;await ready();await page.click('#room-generate');await page.waitForSelector('#room-error:not(.hidden)');assert.match(await page.textContent('#room-error'),/долго/);assert.equal(await page.isEnabled('#room-generate'),true);await hidden('#room-loading');}],
   ['open and close keeps parent card',async()=>{await visible('#room-modal');await page.click('#room-close');await hidden('#room-modal');await visible('#product-modal');assert.equal(await page.locator('#pm-room-preview').evaluate(el=>el===document.activeElement),true);}],
   ['keyboard focus trap and Escape',async()=>{await page.locator('#room-close').focus();await page.keyboard.press('Shift+Tab');assert.equal(await page.locator('#room-modal').evaluate(el=>el.contains(document.activeElement)),true);await page.keyboard.press('Escape');await hidden('#room-modal');await visible('#product-modal');}],
   ...['jpeg','png','webp'].map(format=>['upload and compress '+format,async()=>{await upload(format);const data=await page.locator('#room-before').getAttribute('src');assert.match(data,/^data:image\/jpeg;base64,/);const meta=await sharp(Buffer.from(data.split(',')[1],'base64')).metadata();assert.equal(meta.width,1536);assert.equal(meta.height,1024);assert.equal(meta.exif,undefined);}]),
   ['reject text upload',async()=>{await page.setInputFiles('#room-file',{name:'a.txt',mimeType:'text/plain',buffer:Buffer.from('test')});await visible('#room-error');assert.equal(await page.isDisabled('#room-generate'),true);}],
   ['reject corrupt photo',async()=>{await page.setInputFiles('#room-file',{name:'a.jpg',mimeType:'image/jpeg',buffer:Buffer.from('bad photo')});await page.waitForSelector('#room-error:not(.hidden)');assert.equal(await page.isDisabled('#room-generate'),true);}],
   ['reject over 25 MB',async()=>{await page.setInputFiles('#room-file',{name:'big.jpg',mimeType:'image/jpeg',buffer:Buffer.alloc(25*1024*1024+1)});await page.waitForSelector('#room-error:not(.hidden)');assert.match(await page.textContent('#room-error'),/25/);}],
   ['consent required even for direct handler',async()=>{await upload();assert.equal(await page.isDisabled('#room-generate'),true);await page.evaluate(()=>generateRoomPreview());assert.equal(sent.length,0);await page.check('#room-consent');assert.equal(await page.isEnabled('#room-generate'),true);}],
   ['generate correct request and download JPEG',async()=>{await generate();assert.equal(sent.length,1);assert.ok(sent[0].productId);assert.ok(sent[0].size);assert.match(sent[0].image,/^data:image\/jpeg/);const event=page.waitForEvent('download');await page.click('#room-download');const dl=await event;assert.equal(dl.suggestedFilename(),'mirazh-primerka.jpg');await dl.saveAs(path.join(out,device+'-download.jpg'));assert.equal((await sharp(path.join(out,device+'-download.jpg')).metadata()).format,'jpeg');await page.locator('#room-modal').screenshot({path:path.join(out,device+'.png')});}],
   ['before and after comparison',async()=>{await generate();await page.click('[data-room-view=before]');await visible('#room-before');await hidden('#room-after');assert.equal(await page.getAttribute('[data-room-view=before]','aria-pressed'),'true');await page.click('[data-room-view=after]');await visible('#room-after');await hidden('#room-before');}],
   ['size change clears old result and download',async()=>{await generate();const opts=await page.locator('#room-size option').count();assert.ok(opts>1);await page.selectOption('#room-size','1');await hidden('#room-after');await hidden('#room-download');assert.equal(await page.getAttribute('#room-download','href'),null);}],
   ['new room photo clears old result',async()=>{await generate();await upload('png');await hidden('#room-after');await hidden('#room-compare');await visible('#room-before');}],
   ['close during generation ignores stale answer',async()=>{await busy();await page.click('#room-close');await settle();await page.click('#pm-room-preview');await hidden('#room-after');await hidden('#room-loading');await hidden('#room-before');assert.equal(await page.isChecked('#room-consent'),false);}],
   ['size change during generation ignores stale answer',async()=>{await busy();await page.selectOption('#room-size','1');await settle();await hidden('#room-after');await hidden('#room-loading');assert.equal(await page.isEnabled('#room-generate'),true);}],
   ['photo change during generation ignores stale answer',async()=>{await busy();await upload('webp');await settle();await hidden('#room-after');await hidden('#room-loading');}],
   ['revoking consent cancels pending generation',async()=>{await busy();await page.uncheck('#room-consent');await settle();await hidden('#room-loading');await hidden('#room-after');assert.equal(await page.isDisabled('#room-generate'),true);}],
   ...['429','503','malformed','bad-image'].map(error=>['recover from '+error,async()=>{mode=error;await ready();await page.click('#room-generate');await page.waitForSelector('#room-error:not(.hidden)');await hidden('#room-after');await hidden('#room-loading');assert.equal(await page.isEnabled('#room-generate'),true);mode='ok';await page.click('#room-generate');await page.waitForSelector('#room-after:not(.hidden)');}]),
   ['viewport layout and browser errors',async()=>{for(const width of(device==='mobile'?[320,390,480]:[768,1024,1440])){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);const b=await page.locator('#room-close').boundingBox();assert.ok(b.width>=44&&b.height>=44);await page.locator('#room-generate').scrollIntoViewIfNeeded();const box=await page.locator('#room-generate').boundingBox();assert.ok(box.width>100&&box.x>=0&&box.x+box.width<=width);}assert.deepEqual(errors,[]);}]
  ];
  for(const [name,fn] of scenarios){if(process.env.ROOM_SCENARIO&&!name.includes(process.env.ROOM_SCENARIO))continue;mode='ok';delay=0;sent=[];errors=[];try{
   await page.goto(base+'/',{waitUntil:'domcontentloaded'});await page.waitForSelector('.rug-card');await page.locator('.rug-card').first().click();await page.waitForSelector('#pm-room-preview');await page.click('#pm-room-preview');await fn();
   results.push({device,name,pass:true});console.log('PASS',device,name);
  }catch(e){results.push({device,name,pass:false,error:e.message});console.log('FAIL',device,name,e.message);}}
  await context.close();
 }}finally{await browser.close();fs.writeFileSync(path.join(out,'browser-results.json'),JSON.stringify({total:results.length,passed:results.filter(x=>x.pass).length,results},null,2));}
 console.log(JSON.stringify({total:results.length,passed:results.filter(x=>x.pass).length}));if(results.some(x=>!x.pass))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
