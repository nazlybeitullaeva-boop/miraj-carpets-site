'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const path=require('node:path');
const P=require('../assets/pricing.js'), inv=require('../lib/inventory.cjs');
const source=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const js=[...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes('const PRODUCTS'));
function app(){
 const c=vm.createContext({document:{addEventListener(){}},MirazhPricing:P,console});
 vm.runInContext(js,c);return code=>vm.runInContext(code,c);
}
test('Paris: price, stock and cart refer to the displayed size, not another variant',()=>{
 const run=app();
 run(`globalThis.p={id:'p',sizes:[{label:'2,5x3,5 м · прямоугольный',retailPrice:7000,stockQty:4,stockCheckedAt:new Date().toISOString(),stockStatus:'В наличии'},{label:'0,8x1,5 м · прямоугольный',retailPrice:1000,stockQty:0,stockCheckedAt:new Date().toISOString(),stockStatus:'Нет в наличии'}]};PRODUCTS.push(p)`);
 assert.equal(run('shownPrice(p).first'),1);
 assert.equal(run('stockSummary(p)'),'Нет в наличии');
 assert.match(source,/addToCart\(b\.dataset\.add, firstMatch\(b\.dataset\.add\)\)/);
 run('state.inStockOnly=true');assert.equal(run('shownPrice(p).first'),0);
 assert.equal(run('stockSummary(p)'),'В наличии');
});
test('newer DB stock for exact size, ambiguous/stale rows do not override supplier evidence',()=>{
 const run=app();
 run(`globalThis.p={id:'p',sizes:[{label:'0,8x1,5 м',retailPrice:1000,stockQty:0,stockCheckedAt:new Date(Date.now()-10000).toISOString(),stockStatus:'Нет в наличии'}]};LIVE.set('p',[{size:p.sizes[0].label,status:'in',qty:5,checkedAt:new Date().toISOString()}]);`);
 assert.equal(run('stockSummary(p)'),'В наличии');
 run('p.sizes.push({...p.sizes[0]})');assert.equal(run('stockSummary(p)'),'Нет в наличии');
 run('p.sizes.pop();p.sizes[0].ownerStock=true');assert.equal(run('stockSummary(p)'),'Нет в наличии');
});
test('missing timestamp and stale low quantities cannot claim availability',()=>{
 assert.equal(inv.statusOf({qty:1,supplierStatus:'В наличии',checkedAt:new Date(Date.now()-48*3600e3).toISOString()}),'unknown');
 assert.equal(inv.statusOf({qty:8}),'unknown');
 assert.equal(P.honestStatus({stockStatus:'Осталось мало'}),'Наличие уточняется');
});
test('only original unfailed and unique images are shown, fallback has stable geometry',()=>{
 const run=app();
 run("globalThis.p={photos:[{src:'bad.jpg'},{src:'good.jpg'},{src:'good.jpg'},{src:'other.jpg'}]};markFailed('bad.jpg')");
 assert.equal(run('primaryPhoto(p)'),'good.jpg');
 assert.equal(run('cardPhotos(p).length'),2);
 run("markFailed('good.jpg');markFailed('other.jpg')");
 assert.equal(run('primaryPhoto(p)'),'/assets/photo-unavailable.svg');
 assert.equal(run('cardPhotos(p).length'),0);
 assert.match(source,/aspect-ratio:3\/4!important/);
 assert.doesNotMatch(source,/rug-card-arch-media>img[^}]*height:auto/);
});
test('public stock endpoint queries product IDs and proxy validates decoded payload',()=>{
 const api=fs.readFileSync(path.join(__dirname,'..','api','catalog.js'),'utf8');
 const product=fs.readFileSync(path.join(__dirname,'..','api','product.js'),'utf8');
 assert.match(api,/inv\.availability\(await db\(\),\{productIds:ids\}\)/);
 assert.match(product,/failOn:'error'/);
 assert.match(product,/setHeader\('Vary','Accept'\)/);
});

test('supplier sync restores same item originals without replacing existing photographs',()=>{
 const S=require('../lib/supplier-sync.cjs');
 const item={preview:{SRC:'/upload/product/a.jpg'},gallery:[{src:'/upload/product/b.jpg'},{src:'/upload/product/a.jpg'},{src:'https://other.invalid/upload/x.jpg'}]};
 const photos=S.originalPhotos(item,'https://kovry-opt.ru');
 assert.equal(photos.length,2);
 const catalog=[{id:'p',supplier:'kovry-opt.ru',photos:[{src:'/assets/photo-unavailable.svg'}]},{id:'other',supplier:'kovry-opt.ru',photos:[]}];
 const r=S.recoverOriginalPhotos(catalog,{'kovry-opt.ru':{products:[{id:'p',photos}]}});
 assert.equal(r.candidateOriginalsAdded,2);assert.equal(catalog[0].photos.length,2);assert.equal(catalog[1].photos.length,0);
 assert.equal(S.recoverOriginalPhotos(catalog,{'kovry-opt.ru':{products:[{id:'p',photos}]}}).candidateOriginalsAdded,0);
});
