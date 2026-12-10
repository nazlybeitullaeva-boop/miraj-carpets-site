const test = require('node:test');
const assert = require('node:assert/strict');
const {approvedInterior, productGallery} = require('../assets/pricing.js');
const original={src:'https://carpet.msk.ru/a.jpg',label:'Фото поставщика 1'};
const detail={src:'https://carpet.msk.ru/b.jpg',label:'Фото поставщика 2'};
const legacy={src:'/assets/interiors/a/living.webp',label:'Интерьер: гостиная'};
const p={id:'a',sku:'SKU',shape:'прямоугольный',photos:[original,detail,legacy]};
const entry={approved:true,sku:'SKU',source:original.src,src:'/assets/curated-interiors/a/rect.webp'};
const manifest={a:{'прямоугольный':entry}};
test('only approved exact product and shape, after main original',()=>{
  const approved=approvedInterior(p,manifest);
  assert.ok(approved);
  assert.deepEqual(productGallery(p.photos,approved).map(x=>x.src),[original.src,entry.src,detail.src]);
  assert.equal(approvedInterior({...p,id:'a-oval',baseId:'a',shape:'овальный'},manifest),null);
  assert.equal(approvedInterior({...p,sku:'OTHER'},manifest),null);
});
test('unapproved, legacy, missing original and unrelated path are never promoted',()=>{
  assert.equal(approvedInterior(p,{}),null);
  assert.equal(approvedInterior(p,{a:{'прямоугольный':{...entry,approved:false}}}),null);
  assert.equal(approvedInterior({...p,photos:[detail]},manifest),null);
  assert.equal(approvedInterior(p,{a:{'прямоугольный':{...entry,src:legacy.src}}}),null);
  assert.deepEqual(productGallery(p.photos,null),[original,detail]);
});
