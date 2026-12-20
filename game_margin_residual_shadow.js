'use strict';
// Same-engine, prior-only residual margin candidate. No odds, no live model
// changes, no player or parlay effects. All candidates are research-only.
const VERSION='team-residual-margin-v1',MIN_TRAIN=30,MIN_TRAIN_DAYS=6,MIN_HOLDOUT=40,MIN_HOLDOUT_DAYS=8,MAX_TRAIN=200;
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const stamp=x=>Date.parse(x),clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const day=r=>new Date(stamp(r.starts_at)).toISOString().slice(0,10);
const approvedMode=r=>r.sport==='NBA'&&r.mode==='ui-strength'||r.sport==='NFL'&&['matchup-lineup','matchup'].includes(r.mode);
function eligible(r){
 return approvedMode(r)&&r.group&&r.engine_version&&r.model_version&&r.game_id&&r.home_team&&r.away_team&&r.home_team!==r.away_team&&
  r.draws===100000&&r.forecast?.basis==='simulated-score-v1'&&Number.isFinite(r.forecast.margin)&&Number.isFinite(r.forecast.total)&&
  r.forecast.total>=Math.abs(r.forecast.margin)&&Number.isFinite(stamp(r.captured_at))&&stamp(r.captured_at)<stamp(r.starts_at);
}
function sameGroup(a,b){
 return ['group','sport','mode','engine_version','model_version'].every(k=>a[k]===b[k]);
}
function validGrade(r,cutoff=Infinity){
 return Number.isInteger(r.grade?.actual?.home)&&r.grade.actual.home>=0&&Number.isInteger(r.grade?.actual?.away)&&r.grade.actual.away>=0&&
  stamp(r.starts_at)<=stamp(r.grade.graded_at)&&stamp(r.grade.graded_at)<cutoff;
}
function firstGames(rows){
 const first=new Map();
 for(const r of rows){
  if(!eligible(r))continue;
  const key=JSON.stringify([r.sport,r.game_id]);
  const older=first.get(key);
  if(!older||stamp(r.captured_at)<stamp(older.captured_at))first.set(key,r);
 }
 return [...first.values()];
}
function trainingRows(rows,target,cutoff){
 if(!eligible(target)||!Number.isFinite(cutoff)||cutoff>stamp(target.captured_at))return [];
 // Choose first before checking its grade, so a later revision cannot replace it.
 return firstGames(rows.filter(r=>sameGroup(r,target)&&r.game_id!==target.game_id&&stamp(r.captured_at)<cutoff))
 .filter(r=>validGrade(r,cutoff))
 .sort((a,b)=>stamp(b.starts_at)-stamp(a.starts_at)||String(a.game_id).localeCompare(String(b.game_id)))
 .slice(0,MAX_TRAIN);
}
function fit(rows,sport){
 const scale=sport==='NFL'?10:15,responseCap=sport==='NFL'?28:40;
 const counts=new Map();
 for(const r of rows)for(const team of [r.home_team,r.away_team])counts.set(team,(counts.get(team)||0)+1);
 const teams=[...counts.keys()].filter(t=>counts.get(t)>=3).sort();
 const index=new Map(teams.map((t,i)=>[t,i+2]));
 const features=r=>{
  const x=Array(2+teams.length).fill(0);x[0]=1;x[1]=clamp(r.forecast.margin/scale,-3,3);
  if(index.has(r.home_team))x[index.get(r.home_team)]=1;
  if(index.has(r.away_team))x[index.get(r.away_team)]=-1;
  return x;
 };
 const X=rows.map(features),y=rows.map(r=>clamp(r.grade.actual.home-r.grade.actual.away-r.forecast.margin,-responseCap,responseCap));
 const beta=Array(2+teams.length).fill(0),penalties=[20,30,...teams.map(()=>12)];
 const errors=y.slice();
 // Deterministic ridge coordinate descent on clipped signed margin residuals.
 for(let iter=0;iter<80;iter++){
  let maxChange=0;
  for(let j=0;j<beta.length;j++){
   let numerator=0,denominator=penalties[j];
   for(let i=0;i<X.length;i++){const x=X[i][j];numerator+=x*(errors[i]+x*beta[j]);denominator+=x*x;}
   const next=numerator/denominator,delta=next-beta[j];
   for(let i=0;i<X.length;i++)errors[i]-=X[i][j]*delta;
   beta[j]=next;maxChange=Math.max(maxChange,Math.abs(delta));
  }
  if(maxChange<1e-8)break;
 }
 return {predict:r=>features(r).reduce((sum,x,j)=>sum+x*beta[j],0),teamTerms:teams.length};
}
function candidate(rows,target,cutoff){
 const prior=trainingRows(rows,target,cutoff),days=new Set(prior.map(day)).size;
 if(prior.length<MIN_TRAIN||days<MIN_TRAIN_DAYS)return null;
 const m=fit(prior,target.sport),cap=target.sport==='NFL'?4:6,raw=target.forecast.margin,total=target.forecast.total;
 const margin=clamp(raw+clamp(m.predict(target),-cap,cap),-total,total);
 return {version:VERSION,status:'RESEARCH_ONLY',source_group:target.group,engine_version:target.engine_version,model_version:target.model_version,source_mode:target.mode,recorded_at:target.captured_at,training_cutoff:new Date(cutoff).toISOString(),
  training_games:prior.length,training_days:days,team_terms:m.teamTerms,adjustment:margin-raw,
  margin,total,home:(total+margin)/2,away:(total-margin)/2};
}
function verifiedFrozen(r){
 const c=r.margin_residual_shadow;
 return c?.version===VERSION&&c.status==='RESEARCH_ONLY'&&c.source_group===r.group&&c.engine_version===r.engine_version&&c.model_version===r.model_version&&c.source_mode===r.mode&&c.recorded_at===r.captured_at&&Number.isFinite(stamp(c.training_cutoff))&&
  stamp(c.training_cutoff)<=stamp(r.captured_at)&&Number.isInteger(c.training_games)&&c.training_games>=MIN_TRAIN&&c.training_days>=MIN_TRAIN_DAYS&&
  Number.isFinite(c.margin)&&c.total===r.forecast.total&&Math.abs(c.margin-r.forecast.margin)<=(r.sport==='NFL'?4:6)+1e-9;
}
function comparison(pairs){
 const m=pairs.map(({r,c})=>{const actual=r.grade.actual.home-r.grade.actual.away;return {date:day(r),raw:Math.abs(r.forecast.margin-actual),candidate:Math.abs(c.margin-actual),rawSigned:r.forecast.margin-actual,newSigned:c.margin-actual};});
 const days=new Map();for(const x of m){if(!days.has(x.date))days.set(x.date,[]);days.get(x.date).push(x);}
 const raw=mean(m.map(x=>x.raw)),adjusted=mean(m.map(x=>x.candidate));
 let lower=null;
 if(days.size>=MIN_HOLDOUT_DAYS){
  // Resample game-day clusters rather than treat correlated slate games independently.
  const blocks=[...days.values()];let seed=6472026;const values=[];
  for(let i=0;i<2000;i++){let n=0,sum=0;for(let j=0;j<blocks.length;j++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const block=blocks[Math.floor(seed/4294967296*blocks.length)];n+=block.length;sum+=block.reduce((s,x)=>s+x.raw-x.candidate,0);}values.push(sum/n);}
  values.sort((a,b)=>a-b);lower=values[Math.floor(values.length*.025)];
 }
 const gain=raw===null?null:raw-adjusted;
 return {games:m.length,days:days.size,raw_mae:raw,candidate_mae:adjusted,raw_bias:mean(m.map(x=>x.rawSigned)),candidate_bias:mean(m.map(x=>x.newSigned)),
  paired_lower_95:lower,improvement:gain,
  status:m.length<MIN_HOLDOUT||days.size<MIN_HOLDOUT_DAYS?'INSUFFICIENT_PROSPECTIVE_GAMES':gain>=Math.max(.15,raw*.05)&&lower>0?'READY_FOR_MANUAL_REVIEW':'NO_SUPPORTED_IMPROVEMENT'};
}
function report(rows){
 const unique=firstGames(rows),graded=unique.filter(r=>validGrade(r));
 const future=unique.filter(verifiedFrozen).sort((a,b)=>stamp(a.captured_at)-stamp(b.captured_at)||String(a.game_id).localeCompare(String(b.game_id)));
 const prefix=[];
 for(const r of future){prefix.push(r);if(prefix.length>=MIN_HOLDOUT&&new Set(prefix.map(day)).size>=MIN_HOLDOUT_DAYS)break;}
 const prospective=prefix.filter(r=>validGrade(r)).map(r=>({r,c:r.margin_residual_shadow}));
 const validation={...comparison(prospective),captured:prefix.length,captured_days:new Set(prefix.map(day)).size};
 if(prefix.length>=MIN_HOLDOUT&&validation.captured_days>=MIN_HOLDOUT_DAYS&&prospective.length!==prefix.length)validation.status='AWAITING_FIXED_HOLDOUT_RESULTS';
 if(prefix.length<MIN_HOLDOUT||validation.captured_days<MIN_HOLDOUT_DAYS)validation.status='INSUFFICIENT_PROSPECTIVE_GAMES';
 const recent=graded.slice().sort((a,b)=>stamp(a.captured_at)-stamp(b.captured_at)||String(a.game_id).localeCompare(String(b.game_id))).slice(-120);
 const replay=recent.flatMap(r=>{const c=candidate(rows,r,stamp(r.captured_at));return c?[{r,c}]:[];});
 return {version:VERSION,status:'RESEARCH_ONLY_NO_AUTOMATIC_PROMOTION',prospective:validation,
  retrospective:{...comparison(replay),status:'RETROSPECTIVE_DIAGNOSTIC_ONLY'},minimum_training:MIN_TRAIN,minimum_training_days:MIN_TRAIN_DAYS,
  minimum_prospective:MIN_HOLDOUT,minimum_prospective_days:MIN_HOLDOUT_DAYS,
  limits:'Exact source mode and engine; only grades available before capture; retrospective replay capped at the most recent 120 graded fixtures by capture time; total unchanged; no probability adjustment or ATS eligibility. Market comparison required separately before production.'};
}
module.exports={VERSION,eligible,trainingRows,fit,candidate,verifiedFrozen,report};
