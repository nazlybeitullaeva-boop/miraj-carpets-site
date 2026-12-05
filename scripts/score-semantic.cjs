'use strict';
const fs=require('node:fs');
const path=process.argv[2];
if(!path) {
  console.error('Usage: node scripts/score-semantic.cjs <reviewed evaluation.json>');
  process.exitCode=2;
} else {
  const report=JSON.parse(fs.readFileSync(path,'utf8'));
  const rows=report.rows;
  const pct=(hits,n)=>n?100*hits/n:null;
  const rate=field=>{
    const values=rows.map(r=>r.review?.[field]);
    return values.every(v=>typeof v==='boolean')?pct(values.filter(Boolean).length,values.length):null;
  };
  const counts=rows.map(r=>r.review?.criticalFactualErrors);
  const hallucinations=rows.map(r=>r.review?.hallucination);
  const escalated=rows.filter(r=>r.handoff);
  const reviewedEscalations=escalated.every(r=>typeof r.review?.necessaryEscalation==='boolean');
  const metrics={...report.metrics, responseRelevance:rate('relevant'),knowledgeGroundedness:rate('grounded'),taskCompletionRate:rate('taskCompleted'),
    unnecessaryEscalationRate:reviewedEscalations?pct(escalated.filter(r=>!r.review.necessaryEscalation).length,rows.length):null,
    hallucinationRate:hallucinations.every(v=>typeof v==='boolean')?pct(hallucinations.filter(Boolean).length,rows.length):null,
    criticalFactualErrors:counts.every(v=>Number.isInteger(v)&&v>=0)?counts.reduce((a,b)=>a+b,0):null};
  console.log(JSON.stringify({scenarios:rows.length,metrics},null,2));
}
