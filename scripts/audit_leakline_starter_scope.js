'use strict';
// Evaluate what the user will actually see: the PRE-GAME projected starting five.
// Actual starting status is a diagnostic label, never an eligibility input.
const fs=require('node:fs'),assert=require('node:assert/strict');
const key=r=>JSON.stringify([String(r.game_id),String(r.player_id)]);
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const metrics=a=>({n:a.length,bias:mean(a),mae:mean(a.map(Math.abs)),rmse:a.length?Math.sqrt(mean(a.map(x=>x*x))):null});
function audit(predictions,labels,main,draft,control){
 const idx=rows=>new Map(rows.map(r=>[key(r),r]));
 const actual=idx(labels),m=idx(main),d=idx(draft),c=idx(control);
 const selected=predictions.filter(r=>r.projected_role==='starter');
 const teams=new Map();
 for(const r of selected){const k=JSON.stringify([r.game_id,r.team]);teams.set(k,(teams.get(k)||0)+1);}
 assert(teams.size===128&&[...teams.values()].every(n=>n===5),'Expected exactly five forecast starters per team-game');
 const rows=[],counts={projected:selected.length,actualStarter:0,actualBench:0,recordedNonparticipant:0,missingOrUnknown:0,unpaired:0};
 for(const p of selected){
  const k=key(p),l=actual.get(k);
  if(!l||l.team!==p.team||!['played','recorded_nonparticipant'].includes(l.state)){counts.missingOrUnknown++;continue;}
  if(l.state==='recorded_nonparticipant')counts.recordedNonparticipant++;else if(l.actual_starter)counts.actualStarter++;else counts.actualBench++;
  const a=m.get(k),b=d.get(k),q=c.get(k);
  const v=[p.projected_minutes,a?.engine?.minutes,b?.engine?.minutes,a?.last10?.minutes,q?.projected_minutes,l.actual?.minutes];
  if(!v.every(Number.isFinite)||[a,b,q].some(x=>x.team!==p.team)){counts.unpaired++;continue;}
  rows.push({state:l.state,actualStarter:l.actual_starter,errors:v.slice(0,5).map(x=>x-v[5])});
 }
 const segment=rs=>Object.fromEntries(['starterFirst','main','draft','last10','control'].map((k,i)=>[k,metrics(rs.map(r=>r.errors[i]))]));
 return {counts,knownPaired:segment(rows),playedPaired:segment(rows.filter(r=>r.state==='played')),actualStarterPaired:segment(rows.filter(r=>r.state==='played'&&r.actualStarter)),limitations:['Missing/unknown actual rows are not confirmed absences','Projected lineups inferred from earlier boxes, not archived official lineups','Last-10 baseline is conditional on playing; nonparticipant-inclusive comparison is diagnostic only']};
}
if(require.main===module){
 const [p,l,m,d,c,o]=process.argv.slice(2),read=x=>JSON.parse(fs.readFileSync(x,'utf8'));
 const report=audit(...[p,l,m,d,c].map(read));fs.writeFileSync(o,JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}
module.exports={audit};
