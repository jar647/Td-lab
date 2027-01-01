'use strict';
// Shared same-outcome scoring: candidate review is never production promotion.
const finite=Number.isFinite,mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
function pairedErrors(forecast,candidate,actual){
 if(!candidate||candidate.method!=='frozen-shrunk-score-bias-v1'||!Number.isInteger(candidate.training_games)||candidate.training_games<30||candidate.training_games>100||
 ![forecast.home,forecast.away,forecast.margin,forecast.total,candidate.home,candidate.away,candidate.margin,candidate.total,actual.home,actual.away].every(finite)||
 !Number.isInteger(actual.home)||!Number.isInteger(actual.away)||actual.home===actual.away||
 Math.abs(candidate.home-forecast.home)>3.000000001||Math.abs(candidate.away-forecast.away)>3.000000001||
 Math.abs(candidate.margin-(candidate.home-candidate.away))>1e-8||Math.abs(candidate.total-(candidate.home+candidate.away))>1e-8)throw Error('Invalid paired candidate');
 const err=f=>({home:f.home-actual.home,away:f.away-actual.away,margin:f.margin-(actual.home-actual.away),total:f.total-(actual.home+actual.away)});
 return {baseline:err(forecast),candidate:err(candidate)};
}
function aggregate(pairs){
 if(new Set(pairs.map(p=>p.game_id)).size!==pairs.length)throw Error('Duplicate paired game');
 const metrics=k=>Object.fromEntries(['home','away','margin','total'].map(m=>[m,{mae:mean(pairs.map(p=>Math.abs(p[k][m]))),bias:mean(pairs.map(p=>p[k][m]))}]));
 const baseline=metrics('baseline'),candidate=metrics('candidate');
 const improvement=k=>baseline[k].mae>0?(baseline[k].mae-candidate[k].mae)/baseline[k].mae:null;
 const margin=improvement('margin'),total=improvement('total');
 return {paired_games:pairs.length,baseline,candidate,margin_improvement:margin,total_improvement:total,
  status:pairs.length>=100&&margin>=.05&&total>=.05?'REVIEW_ONLY':'INSUFFICIENT_OR_NO_IMPROVEMENT',promotion:false};
}

function grouped(groups,pairs){
 if(new Set(groups).size!==groups.length||new Set(pairs.map(p=>p.game_id)).size!==pairs.length||
 pairs.some(p=>!groups.includes(p.group)))throw Error('Invalid cumulative paired scope');
 return groups.map(group=>({group,...aggregate(pairs.filter(p=>p.group===group))}));
}
function cumulative(groups,pairs){
 return {schema:'nba-cumulative-paired-score-review-v1',status:'RESEARCH_ONLY',
  paired_games:pairs.length,pairs,groups:grouped(groups,pairs),review_gate:{minimum_paired_games:100,minimum_margin_improvement:.05,minimum_total_improvement:.05},
  probability_calibration:'NOT_EVALUATED',market_settlement:'NOT_EVALUATED',promotion:false};
}
module.exports={pairedErrors,aggregate,grouped,cumulative};
