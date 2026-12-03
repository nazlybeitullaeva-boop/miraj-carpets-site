 'use strict';
const {randomUUID, createHash}=require('node:crypto');
// Append-only journal: stale request snapshots cannot overwrite another turn.
async function append(p,key,turns,legacy=false){
 for(const [index,h] of turns.entries()){
  const data={...h,text:String(h.text||'').slice(0,12000),at:h.at||new Date().toISOString()};
  const id=legacy ? createHash('sha256').update(key+'|'+index+'|'+JSON.stringify(h)).digest('hex') : randomUUID();
  await p.query('INSERT INTO mirazh_ai_messages(id,chat_key,role,data) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING',[id,key,h.role,JSON.stringify(data)]);
 }
}
async function load(p,key,limit=40){
 const rows=(await p.query('SELECT data FROM mirazh_ai_messages WHERE chat_key=$1 ORDER BY seq DESC LIMIT $2',[key,limit])).rows;
 return rows.reverse().map(r=>r.data);
}
async function relevantTurns(pool,key,query,recent) {
 const {stems}=require('./knowledge.cjs');
 const words=new Set(stems(query));
 if(words.size<2)return [];
 const visible=new Set(recent.map(turn=>turn.at+'|'+turn.text));
 return (await load(pool,key,140)).filter(turn=>!visible.has(turn.at+'|'+turn.text))
  .map(turn=>({turn,score:new Set(stems(turn.text).filter(word=>words.has(word))).size}))
  .filter(entry=>entry.score>=2).sort((a,b)=>b.score-a.score).slice(0,4).map(({turn})=>turn);
}
async function ownerReplies(pool,key,since){
 const rows=(await pool.query("SELECT data FROM mirazh_ai_messages WHERE chat_key=$1 AND data->>'owner'='true' ORDER BY seq DESC LIMIT 100",[key])).rows;
 return rows.reverse().map(row=>row.data).filter(turn=>Date.parse(turn.at)>since).map(({text,at})=>({text,at}));
}
module.exports={append,load,relevantTurns,ownerReplies};
