 'use strict';
const {randomUUID,createHash}=require('node:crypto');
const fail=(status,message)=>Object.assign(new Error(message),{status});
const hash=t=>createHash('sha256').update(t).digest('hex');
async function order(p,token){
 if(!/^[A-Za-z0-9_-]{20,40}$/.test(String(token||'')))throw fail(404,'Заказ не найден');
 const link=(await p.query('SELECT lead_id FROM mirazh_lead_tokens WHERE token_hash=$1',[hash(token)])).rows[0];
 const row=link&&(await p.query("SELECT * FROM mirazh_leads WHERE id=$1 AND kind='order'",[link.lead_id])).rows[0];
 if(!row)throw fail(404,'Заказ не найден');return row;
}
async function event(p,id,kind,source,data){await p.query('INSERT INTO mirazh_cx_events(id,order_id,kind,source,data) VALUES($1,$2,$3,$4,$5)',[randomUUID(),id,kind,source,JSON.stringify(data)]);}
async function submit(p,b){
 return save(p,await order(p,b.token),b);
}
async function save(p,o,b){
 if(o.status!=='done')throw fail(409,'Отзывы доступны после завершения заказа');
 if(!(o.details.items||[]).some(i=>i.id===b.productId))throw fail(400,'Товар не относится к заказу');
 if(typeof b.text!=='string'||!b.text.trim()||b.text.length>5000)throw fail(400,'Напишите отзыв до 5000 символов');
 if(b.rating!==undefined && b.rating!==null && (!Number.isInteger(b.rating)||b.rating<1||b.rating>5))throw fail(400,'Оценка должна быть от 1 до 5');
 if(b.displayName!==undefined && (typeof b.displayName!=='string'||b.displayName.length>80))throw fail(400,'Имя должно быть до 80 символов');
 const id=randomUUID(),consent=b.consent===true,text=b.text,name=b.displayName?.trim()||'Анонимно';
 const contentHash=hash(JSON.stringify({text,rating:b.rating??null,name}));
 const row=(await p.query('SELECT id,state FROM mirazh_feedback WHERE order_id=$1 AND product_id=$2 AND content_hash=$3',[o.id,b.productId,contentHash])).rows[0];
 if(row)return row;
 await p.query('INSERT INTO mirazh_feedback(id,order_id,product_id,original_text,rating,display_name,consent,consent_at,content_hash,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(order_id,product_id,content_hash) DO NOTHING',[id,o.id,b.productId,text,b.rating??null,name,consent,consent?new Date():null,contentHash,consent?'pending':'private']);
 const saved=(await p.query('SELECT id,state FROM mirazh_feedback WHERE order_id=$1 AND product_id=$2 AND content_hash=$3',[o.id,b.productId,contentHash])).rows[0];
 await event(p,o.id,'feedback','customer',{feedbackId:saved.id,consent,contentHash});return saved;
}
async function withdraw(p,b){const o=await order(p,b.token);const r=await p.query("UPDATE mirazh_feedback SET consent=false,state='withdrawn' WHERE id=$1 AND order_id=$2 RETURNING id",[b.id,o.id]);if(!r.rows.length)throw fail(404,'Отзыв не найден');await event(p,o.id,'withdrawal','customer',{feedbackId:b.id});return {ok:true};}
async function moderate(p,user,b){
 const r=(await p.query('SELECT * FROM mirazh_feedback WHERE id=$1',[b.id])).rows[0];if(!r)throw fail(404,'Отзыв не найден');
 if(!['publish','reject'].includes(b.decision))throw fail(400,'Выберите действие');
 if(b.decision==='publish'&&(!r.consent||r.state==='withdrawn'))throw fail(409,'Нет согласия на публикацию');
 const reasons=['personal_data','spam','unrelated','duplicate'];
 if(b.decision==='reject'&&!reasons.includes(b.reason))throw fail(400,'Укажите причину модерации; отрицательная оценка не является причиной отказа');
 const result=await p.query('UPDATE mirazh_feedback SET state=$1,reason=$2,published_at=$3 WHERE id=$4 AND consent=$5 RETURNING id',[b.decision==='publish'?'published':'rejected',b.decision==='reject'?b.reason:null,b.decision==='publish'?new Date():null,b.id,r.consent]);
 if(!result.rows.length)throw fail(409,'Согласие изменилось, обновите страницу');
 await event(p,r.order_id,'moderation','owner',{feedbackId:r.id,decision:b.decision,reason:b.reason||null,actor:user.id});return {ok:true};
}
async function list(p){return (await p.query('SELECT id,order_id,product_id,original_text,rating,display_name,consent,state,reason,created_at FROM mirazh_feedback ORDER BY created_at DESC LIMIT 200')).rows;}
async function published(p,product){return (await p.query("SELECT id,original_text,rating,display_name,published_at FROM mirazh_feedback WHERE product_id=$1 AND state='published' AND consent=true ORDER BY published_at DESC LIMIT 100",[product])).rows;}
// Explicit commands are processed locally. No model output can imply consent.
async function fromChat(p, key, text, limit) {
 const input = String(text || '').trim();
 const review = /^отзыв(?:\s+(публично|лично))?(?:\s+№?(\d{1,2}))?\s*:\s*([\s\S]+)$/i.exec(input);
 const wantsReview = /^(?:хочу |как )?оставить отзыв[?.!]*$/i.test(input);
 const interview = /^обратная связь\s*:\s*([\s\S]+)$/i.exec(input);
 if (!review && !wantsReview && !interview) return null;
 const visitor = key.startsWith('web:') ? key.slice(4) : null;
 const orders = (await p.query(
   "SELECT * FROM mirazh_leads WHERE kind='order' AND status='done' AND (details->>'chatKey'=$1 OR details->>'visitorId'=$2) ORDER BY created_at DESC LIMIT 2",
   [key, visitor]
 )).rows;
 if (!orders.length) return 'Для отзыва нужен завершённый заказ. Откройте его по вашей ссылке и оставьте отзыв там.';
 if (orders.length > 1) return 'В этом чате несколько завершённых заказов. Откройте нужный заказ по вашей ссылке, чтобы отзыв попал к правильному товару.';
 const order = orders[0], items = order.details.items || [];
 if (wantsReview || (review && items.length > 1 && !review[2])) {
   const choices = items.map((item, index) => (index + 1) + '. ' + item.name).join('\n');
   return 'Напишите «Отзыв лично: ваш текст». Для анонимной публикации после проверки напишите «Отзыв публично: ваш текст».' +
     (items.length > 1 ? '\nУкажите номер товара перед двоеточием.\n' + choices : '');
 }
 await limit('cx:' + key, 6, 60);
 if (interview) {
   await event(p, order.id, 'custdev-answer', 'customer', { text: interview[1].slice(0, 5000) });
   return 'Спасибо, передал ваш ответ магазину.';
 }
 const item = items[Number(review[2] || 1) - 1];
 if (!item) return 'Такого номера товара нет в заказе.';
 const saved = await save(p, order, {productId:item.id,text:review[3],consent:review[1]?.toLowerCase()==='публично'});
 return saved.state === 'pending' ? 'Спасибо! Отзыв отправлен на проверку перед публикацией.' :
   saved.state === 'published' ? 'Этот отзыв уже опубликован.' : 'Спасибо! Отзыв сохранён для магазина.';
}
module.exports={order,event,submit,withdraw,moderate,list,published,fromChat};
