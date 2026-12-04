const {createHash,randomUUID}=require('node:crypto');
const {db,tx}=require('./db.cjs');
const a=require('./auth.cjs');
const catalog=require('../data/catalog.json');
const seed=require('../data/reviews.json');
const hash=r=>createHash('sha256').update([r.author,r.dateLabel,r.text].map(x=>(x||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase()).join('|')).digest('hex');
const selectedFromImport=new Set(require('../data/review-selection.json'));
const hiddenFromImport=new Set(seed.filter(r=>!selectedFromImport.has(r.id)).map(r=>r.id));
let ready;
async function initialize(){if(!ready)ready=(async()=>{const p=await db();if(!seed.length)return;const args=[];const values=seed.map(r=>{const n=args.length;args.push(r.id,hash(r),JSON.stringify(r),hiddenFromImport.has(r.id)?'hidden':'published','pdf-import');return `($${n+1},$${n+2},$${n+3},$${n+4},1,$${n+5})`;});await p.query('INSERT INTO mirazh_reviews(id,fingerprint,content,status,revision,updated_by) VALUES '+values.join(',')+' ON CONFLICT DO NOTHING',args);
 const hidden=[...hiddenFromImport];await p.query("UPDATE mirazh_reviews SET status='hidden' WHERE updated_by='pdf-import' AND status='published' AND id IN ("+hidden.map((_,i)=>'$'+(i+1)).join(',')+')',hidden);
})().catch(e=>{ready=null;throw e;});await ready;}
function safeUrl(s,photo=false){if(typeof s!=='string')return false;if(photo&&(/^\/assets\/reviews\/[a-zA-Z0-9._/-]+$/.test(s)&&!s.includes('..')||/^\/api\/review-media\?id=[a-f0-9-]{36}$/.test(s)))return true;try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}}
function validate(r){
 if(!r||typeof r!=='object'||Array.isArray(r))throw a.fail(400,'Некорректный отзыв');
 const out={};for(const [k,max] of Object.entries({author:160,text:15000,dateLabel:100,source:40,sourceUrl:1000,sourceDocument:200,sourceTitle:300,reply:5000,productId:180,consentEvidence:1000})){if(r[k]!=null&&typeof r[k]!=='string')throw a.fail(400,'Некорректное поле '+k);out[k]=(r[k]||'').trim();if(out[k].length>max)throw a.fail(400,'Слишком длинное поле '+k);}
 if(!out.text)throw a.fail(400,'Введите текст отзыва');
 if(/[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d[\s()-]*){10,}/i.test(out.text+' '+out.author+' '+out.reply))throw a.fail(400,'Удалите контактные данные из публичного текста');
 out.rating=r.rating==null||r.rating===''?null:Number(r.rating);if(out.rating!==null&&(!Number.isInteger(out.rating)||out.rating<1||out.rating>5))throw a.fail(400,'Оценка должна быть от 1 до 5 или отсутствовать');
 out.date=r.date||null;if(out.date&&(!/^\d{4}-\d{2}-\d{2}$/.test(out.date)||!Number.isFinite(Date.parse(out.date))||new Date(out.date).toISOString().slice(0,10)!==out.date))throw a.fail(400,'Некорректная дата');
 if(out.sourceUrl&&!safeUrl(out.sourceUrl))throw a.fail(400,'Источник должен быть HTTPS-ссылкой');
 if(out.productId&&!catalog.some(p=>p.id===out.productId))throw a.fail(400,'Товар не найден');
 out.incomplete=r.incomplete===true;out.ratingUnavailable=r.ratingUnavailable===true&&out.rating===null;out.consent=r.consent===true;out.photoConsent=r.photoConsent===true;out.sourcePage=Number.isInteger(r.sourcePage)?r.sourcePage:null;
 out.photos=r.photos||[];if(!Array.isArray(out.photos)||out.photos.length>12||out.photos.some(p=>!p||!safeUrl(p.src,true)||typeof p.alt!=='string'||p.alt.length>300))throw a.fail(400,'Проверьте фотографии: максимум 12 HTTPS-ссылок или файлов /assets/reviews/');
 out.photos=out.photos.map(p=>({src:p.src,alt:p.alt}));return out;
}
function publicRecord(row){const r=row.content;return {id:row.id,author:r.author,text:r.text,rating:r.rating,ratingUnavailable:r.ratingUnavailable,date:r.date,dateLabel:r.dateLabel,source:r.source,sourceUrl:r.sourceUrl,sourceTitle:r.sourceTitle,incomplete:r.incomplete,reply:r.reply,productId:r.productId,photos:r.photoConsent?r.photos:[]};}
async function list(admin=false){await initialize();const rows=(await(await db()).query(admin?'SELECT * FROM mirazh_reviews ORDER BY updated_at DESC':"SELECT * FROM mirazh_reviews WHERE status='published'")).rows;if(admin)return rows;const imported=rows.map(publicRecord);const customer=(await(await db()).query("SELECT id,original_text,rating,display_name,published_at,product_id FROM mirazh_feedback WHERE state='published' AND consent=true")).rows.map(r=>({id:'customer-'+r.id,author:r.display_name,text:r.original_text,rating:r.rating,date:r.published_at?new Date(r.published_at).toISOString().slice(0,10):null,source:'customer',photos:[],productId:r.product_id,reply:'',incomplete:false}));return [...imported,...customer];}
function stats(rows){const counts={1:0,2:0,3:0,4:0,5:0};for(const r of rows)if(r.rating)counts[r.rating]++;const rated=Object.values(counts).reduce((a,b)=>a+b,0);return {total:rows.length,rated,unrated:rows.length-rated,average:rated?Object.entries(counts).reduce((s,[r,n])=>s+Number(r)*n,0)/rated:null,counts,withPhotos:rows.filter(r=>r.photos?.length).length};}
async function save(input,user){await initialize();return tx(async c=>{
 const action=input.action||'save';if(!['save','import','ai-submit'].includes(action))throw a.fail(400,'Неизвестное действие');
 a.permit(user,['owner','editor']);const items=action==='import'?input.reviews:[input.review];if(!Array.isArray(items)||!items.length||items.length>200)throw a.fail(400,'Импорт: от 1 до 200 отзывов');
 // Validate the entire batch before performing writes, including on test adapters without rollback.
 const prepared=items.map(item=>({item,content:validate(item.content||item)}));
 let saved=0,duplicates=0;const ids=[];
 for(const {item,content} of prepared){
  const status=action==='save'?(input.status||'draft'):'draft';if(!['draft','published','hidden'].includes(status))throw a.fail(400,'Неизвестный статус');
  const current=item.id?(await c.query('SELECT * FROM mirazh_reviews WHERE id=$1 FOR UPDATE',[item.id])).rows[0]:null;
  if(current&&action!=='save'){duplicates++;continue;}
  if((status==='published'||current?.status==='published')&&user.role!=='owner')throw a.fail(403,'Публикацией управляет владелец');
  if(status==='published'&&(!content.consent||!content.consentEvidence))throw a.fail(400,'Подтвердите основание для публикации');
  if(action==='ai-submit'&&(!content.consent||!content.consentEvidence))throw a.fail(400,'Для ИИ-импорта требуется согласие покупателя');
  if(current&&input.revision!==current.revision)throw a.fail(409,'Отзыв изменён. Обновите список перед сохранением');
  const fingerprint=hash(content),duplicate=(await c.query('SELECT id FROM mirazh_reviews WHERE fingerprint=$1',[fingerprint])).rows[0];if(duplicate&&duplicate.id!==current?.id){duplicates++;continue;}
  const id=current?.id||randomUUID(),revision=(current?.revision||0)+1;
  if(current){const result=await c.query('UPDATE mirazh_reviews SET content=$1,status=$2,revision=$3,fingerprint=$4,updated_by=$5,updated_at=now() WHERE id=$6 AND revision=$7 RETURNING id',[JSON.stringify(content),status,revision,fingerprint,user.id,id,input.revision]);if(!result.rows.length)throw a.fail(409,'Отзыв изменён. Обновите список');}
  else await c.query('INSERT INTO mirazh_reviews(id,fingerprint,content,status,revision,updated_by) VALUES($1,$2,$3,$4,$5,$6)',[id,fingerprint,JSON.stringify(content),status,revision,user.id]);
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),user.id,'review-'+action,content.productId||null,JSON.stringify(current||null),JSON.stringify({id,content,status,revision})]);saved++;ids.push(id);
 }return {saved,duplicates,ids};});}
module.exports={list,save,validate,stats,hash,publicRecord};
