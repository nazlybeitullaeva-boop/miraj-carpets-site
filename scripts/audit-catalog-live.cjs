'use strict';
// Read-only audit. At most three simultaneous requests; no image retries in the same run.
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const sharp=require('sharp');
const P=require('../assets/pricing.js');
const origin=(process.env.SITE_URL||'https://kilim.site').replace(/\/$/,'');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function get(path,opts={}){
 const r=await fetch(new URL(path,origin),{...opts,signal:AbortSignal.timeout(25000)});
 if(!r.ok)throw Error('HTTP '+r.status); return r;
}
async function main(){
 const catalog=await (await get('/data/catalog.json')).json();
 const extras=await (await get('/api/catalog')).json();
 const pricing=extras.pricing || await (await get('/data/pricing.json')).json();
 const prepared=P.prepare(catalog,pricing);
 const results=new Map(), report={at:new Date().toISOString(),products:catalog.length,variants:catalog.reduce((n,p)=>n+p.sizes.length,0),photoErrors:[],withoutOriginals:[],badPrimary:[],duplicates:[],sizeLabelCollisions:[],stockDifferences:[],priceDifferences:[],dbMissing:0};
 const sources=new Map();
 for(const p of catalog){
  const ph=[...(extras.photos?.[p.id]||[]).filter(x=>!/интерьер|ai-визуализац/i.test(x.label||'')).map(x=>({src:'/api/catalog?photo='+encodeURIComponent(x.id)})),...(p.photos||[])].filter(x=>x?.src&&!x.src.includes('photo-unavailable')&&!/интерьер/i.test(x.label||''));
  sources.set(p.id,ph.map(x=>x.src));
  const labels=new Set();for(const s of p.sizes){if(labels.has(s.label))report.sizeLabelCollisions.push({id:p.id,size:s.label});labels.add(s.label);}
 }
 const urls=[...new Set([...sources.values()].flat())];
 const limit=Number(process.env.AUDIT_LIMIT||0);const queue=limit?urls.slice(0,limit):urls;
 let cursor=0;
 await Promise.all(Array.from({length:3},async()=>{
  while(cursor<queue.length){
   const src=queue[cursor++];try{
    const url=/^https:\/\/(carpet\.msk\.ru|kovry-opt\.ru)\//.test(src)?'/api/product?img='+encodeURIComponent(src)+'&w=320':src;
    if(new URL(url,origin).origin!==origin)throw Error('non-authorized source');
    const r=await get(url,{headers:{Accept:'image/webp,image/jpeg'}});
    if(!/^image\/(webp|jpeg|png)/i.test(r.headers.get('content-type')||''))throw Error('invalid MIME');
    const bytes=Buffer.from(await r.arrayBuffer());
    if(bytes.length>10000000)throw Error('image too large');
    const pix=await sharp(bytes,{failOn:'error',limitInputPixels:40000000}).resize(64,64,{fit:'inside'}).removeAlpha().raw().toBuffer();
    results.set(src,{ok:true,hash:createHash('sha256').update(pix).digest('hex')});
   }catch(e){results.set(src,{ok:false,error:String(e.message)});report.photoErrors.push({src,error:String(e.message)});}
   await pause(500);
  }
 }));
 for(const [id,urls] of sources){
  if(urls.some(src=>!results.has(src)))continue;
  const good=urls.filter(s=>results.get(s)?.ok);
  if(!good.length)report.withoutOriginals.push(id);
  else if(!results.get(urls[0])?.ok)report.badPrimary.push({id,replacement:good[0]});
  const hashes=new Set();for(const src of good){const hash=results.get(src).hash;if(hashes.has(hash))report.duplicates.push({id,src});hashes.add(hash);}
 }
 for(let i=0;i<catalog.length;i+=60){
  const products=catalog.slice(i,i+60);
  try{
   const r=await get('/api/catalog',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'Mirazh'},body:JSON.stringify({action:'stock-db',ids:products.map(p=>p.id)})});
   const d=await r.json();if(d.source!=='db')throw Error('DB unavailable');
   const map=new Map(d.variants.map(s=>[s.productId+'::'+s.size,s]));
   for(const p of products)for(const s of p.sizes){
    if(p.sizes.filter(x=>x.label===s.label).length!==1)continue;
    const row=map.get(p.id+'::'+s.label);
    if(!row){report.dbMissing++;continue;}
    const snapshot=P.honestStatus(s),db=({in:'В наличии',low:'Осталось мало',order:'Под заказ',out:'Нет в наличии',unknown:'Наличие уточняется'})[row.status];
    if(db!==snapshot)report.stockDifferences.push({id:p.id,size:s.label,snapshot,db,snapshotAt:s.stockCheckedAt,dbAt:row.checkedAt});
   }
  }catch(e){report.stockDifferences.push({batch:i,error:String(e.message)});}
  await pause(500);
 }
 for(const p of prepared)for(const s of p.sizes)if(s.retailPrice!==P.sizePrice(s.label,p.pricePerM2))report.priceDifferences.push({id:p.id,size:s.label});
 report.checkedImages=results.size;report.totalImages=urls.length;report.complete=queue.length===urls.length;
 await fs.writeFile(process.env.AUDIT_REPORT||'catalog-audit.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify({products:report.products,variants:report.variants,checkedImages:report.checkedImages,totalImages:report.totalImages,complete:report.complete,photoErrors:report.photoErrors.length,withoutOriginals:report.withoutOriginals.length,badPrimary:report.badPrimary.length,duplicates:report.duplicates.length,stockDifferences:report.stockDifferences.length,dbMissing:report.dbMissing,priceDifferences:report.priceDifferences.length}));
 if(report.priceDifferences.length)process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
