const {randomUUID}=require('node:crypto');const {db,tx}=require('../lib/db.cjs');const a=require('../lib/auth.cjs');const catalog=require('../data/catalog.json');
const fields={title:180,description:5000,seoTitle:180,seoDescription:500};
function validate(value){if(!value||typeof value!=='object'||Array.isArray(value))throw a.fail(400,'Некорректный черновик');if(Object.keys(value).some(k=>!(k in fields)))throw a.fail(400,'Изменять цены, остатки и другие поля этим запросом нельзя');const out={};for(const [k,max] of Object.entries(fields)){if(typeof value[k]!=='string'||!value[k].trim()||value[k].length>max)throw a.fail(400,'Заполните все текстовые поля в пределах допустимой длины');out[k]=value[k].trim();}return out;}
module.exports=async(req,res)=>{res.setHeader('Cache-Control','no-store');try{
 if(!['GET','POST'].includes(req.method))throw a.fail(405,'Метод не поддерживается');a.safeRequest(req);const user=await a.actor(req);
 if(req.method==='GET'){const p=await db();return res.json({drafts:(await p.query('SELECT * FROM mirazh_drafts ORDER BY updated_at DESC')).rows,publications:(await p.query('SELECT * FROM mirazh_publications ORDER BY updated_at DESC')).rows,history:(await p.query('SELECT id,actor,action,product_id,created_at FROM mirazh_audit ORDER BY created_at DESC LIMIT 200')).rows});}
 const b=req.body||{};if(!catalog.some(p=>p.id===b.productId))throw a.fail(404,'Товар не найден');
 const result=await tx(async c=>{
  a.permit(user,b.action==='save'?['owner','editor']:['owner']);
  const table=b.action==='save'?'mirazh_drafts':'mirazh_publications';
  const current=(await c.query(`SELECT * FROM ${table} WHERE product_id=$1 FOR UPDATE`,[b.productId])).rows[0];
  if(!Number.isInteger(b.revision)||b.revision!==(current?.revision||0))throw a.fail(409,'Товар изменён в другой сессии. Обновите кабинет перед сохранением');
  let content;
  if(b.action==='save')content=validate(b.content);
  else if(b.action==='publish'){
   if(b.confirm!==true)throw a.fail(400,'Публикация требует подтверждения владельца');
   const draft=(await c.query('SELECT * FROM mirazh_drafts WHERE product_id=$1 FOR UPDATE',[b.productId])).rows[0];if(!draft||draft.revision!==b.draftRevision)throw a.fail(409,'Черновик изменился. Обновите кабинет и проверьте текст');content=validate(draft.content);
  }else if(b.action==='undo-publication'){
   if(b.confirm!==true)throw a.fail(400,'Отмена требует подтверждения');
   const previous=(await c.query('SELECT before_content FROM mirazh_audit WHERE product_id=$1 AND action IN ($2,$3) ORDER BY created_at DESC LIMIT 1',[b.productId,'publish','undo-publication'])).rows[0];if(!previous||!current)throw a.fail(409,'Нет публикации для отмены');content=previous.before_content;
  }else throw a.fail(400,'Неизвестное действие');
  const revision=(current?.revision||0)+1;
  // Empty content reverts to the supplier text while preserving the revision against stale writes.
  const saved=await c.query(`INSERT INTO ${table}(product_id,content,revision,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT(product_id) DO UPDATE SET content=EXCLUDED.content,revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_at=now() WHERE ${table}.revision=$5 RETURNING revision`,[b.productId,JSON.stringify(content||{}),revision,user.id,b.revision]);
  if(!saved.rows.length)throw a.fail(409,'Товар изменён в другой сессии. Обновите кабинет');
  await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),user.id,b.action,b.productId,JSON.stringify(current?.content||null),JSON.stringify(content||null)]);
  return {revision,content:content||{}};
 });return res.json(result);
 }catch(e){return a.respondError(res,e);}};
module.exports.validate=validate;
