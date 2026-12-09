'use strict';
// Research only; no production writes or sportsbook features.
const fs=require('node:fs'),path=require('node:path');
function marginAudit(rows){
 const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
 const valid=rows.filter(r=>[r.season,r.week,r.actual_home,r.actual_away,r.baseline_home,r.baseline_away,r.candidate_home,r.candidate_away].every(Number.isFinite));
 if(new Set(valid.map(r=>r.game_id)).size!==valid.length)throw Error('Duplicate game');
 const margin=(r,m)=>r[m+'_home']-r[m+'_away'],actual=r=>r.actual_home-r.actual_away;
 const grid=[.75,1,1.125,1.25,1.375,1.5,1.75,2];
 const score=(rs,m,s)=>mean(rs.map(r=>Math.abs(s*margin(r,m)-actual(r))));
 const dev=valid.filter(r=>r.season===2022),evaluation=valid.filter(r=>r.season>=2023);
 const out={};
 for(const m of ['baseline','candidate']){
  const trials=grid.map(scale=>({scale,mae:score(dev,m,scale)})).sort((a,b)=>a.mae-b.mae||Math.abs(a.scale-1)-Math.abs(b.scale-1));
  const chosen=trials[0].scale;
  const evaluate=rs=>{
   const raw=score(rs,m,1),scaled=score(rs,m,chosen);
   const totalErrors=rs.map(r=>Math.abs(r[m+'_home']+r[m+'_away']-r.actual_home-r.actual_away));
   const weeks=new Map();for(const r of rs){const k=r.season+'-'+r.week;if(!weeks.has(k))weeks.set(k,[]);weeks.get(k).push(Math.abs(margin(r,m)-actual(r))-Math.abs(chosen*margin(r,m)-actual(r)));}
   const groups=[...weeks.values()];let state=6472026;const rng=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};const boots=[];
   for(let i=0;i<2000;i++){let sum=0,n=0;for(let k=0;k<groups.length;k++){const g=groups[Math.floor(rng()*groups.length)];sum+=g.reduce((s,x)=>s+x,0);n+=g.length;}boots.push(sum/n);}
   boots.sort((a,b)=>a-b);
   return {games:rs.length,rawMarginMAE:raw,scaledMarginMAE:scaled,relativeImprovement:(raw-scaled)/raw,paired95:[boots[50],boots[1949]],totalMAEUnchanged:mean(totalErrors),marketMarginMAE:mean(rs.filter(r=>Number.isFinite(r.market_margin)).map(r=>Math.abs(r.market_margin-actual(r)))),rawWinnerAccuracy:mean(rs.map(r=>Number(Math.sign(margin(r,m))===Math.sign(actual(r))))),scaledWinnerAccuracy:mean(rs.map(r=>Number(Math.sign(chosen*margin(r,m))===Math.sign(actual(r)))))};
  };
  out[m]={developmentGames:dev.length,trials,chosen,evaluation:evaluate(evaluation),bySeason:Object.fromEntries([...new Set(evaluation.map(r=>r.season))].map(y=>[y,evaluate(evaluation.filter(r=>r.season===y))]))};
 }
 return {status:'RETROSPECTIVE_RESEARCH_ONLY',method:'Choose positive margin multiplier by 2022 MAE, freeze for 2023-2026 evaluation; total held fixed; market not a feature; week-cluster paired bootstrap. No injury model included; these are not an untouched holdout.',models:out};
}
module.exports={marginAudit};
if(require.main===module){const input=JSON.parse(fs.readFileSync(path.join(__dirname,'data','nfl_score_model_audit.json'),'utf8'));console.log(JSON.stringify(marginAudit(input.records),null,2));}
