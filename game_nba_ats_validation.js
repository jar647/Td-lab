'use strict';
// In-memory evaluator for the existing PRIVATE game forward market ledger.
// Never log rows, lines, prices, game IDs, or individual predictions.
// No odds/provider calls, model changes, or betting recommendations.
const distribution=require('./game_nba_distribution_shadow');
const VERSION='nba-ats-calibration-research-v1',WINDOW=15*60000,AGE=5*60000,MAX_FORECAST_AGE=7*86400000;
const stamp=x=>typeof x==='string'?Date.parse(x):NaN;
const finite=Number.isFinite,mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const price=x=>Number.isInteger(x)&&Math.abs(x)>=100&&Math.abs(x)<=100000;
const implied=x=>x>0?100/(100+x):-x/(100-x);
const cohort=r=>r.mode==='ui-strength'?'scheduled_primary':r.mode==='candidate-shadow'?'scheduled_candidate':null;
const key=(...v)=>JSON.stringify(v);
function identity(r,e){
 return r.sport==='NBA'&&cohort(r)===e.cohort&&r.key===e.forecast_ref&&
  r.game_id===e.game_id&&r.model_version===e.model_version&&
  stamp(r.captured_at)===stamp(e.forecast_at)&&stamp(r.starts_at)===stamp(e.forecast_start)&&
  r.forecast?.margin===e.model_value;
}
function timing(e,asOf){
 const [f,s,t,b,o,l,x]=['forecast_at','forecast_start','tipoff','board_fetched_at','observed_at','last_observed_at','recorded_at'].map(k=>stamp(e[k]));
 return [f,s,t,b,o,l,x].every(finite)&&s===t&&f<t&&f<=x&&t>x&&b<=x&&o<=l&&l<=b&&
  x<=asOf&&x-o<=AGE&&l-o<=120000&&o>=f-WINDOW&&x-f<=MAX_FORECAST_AGE;
}
function paired(e){
 return typeof e.entry_key==='string'&&!!e.entry_key&&typeof e.provider_event_id==='string'&&!!e.provider_event_id&&
  finite(e.first_line)&&Number.isInteger(e.first_line*2)&&Math.abs(e.first_line)<=60&&
  e.second_line===-e.first_line&&e.market_value===-e.first_line&&price(e.first_price)&&price(e.second_price);
}
function summarize(samples){
 const directional=samples.filter(s=>s.side!==null),decisive=directional.filter(s=>s.actual!=='push'&&s.conditional!==null);
 const push=samples.filter(s=>s.actual==='push').length;
 return {graded_games:samples.length,pickem_games:samples.length-directional.length,push_games:push,
  favorite_more_likely:directional.filter(s=>s.side==='favorite').length,underdog_more_likely:directional.filter(s=>s.side==='underdog').length,
  equal_cover_probability:directional.filter(s=>s.side==='equal').length,decisive_favorite_games:decisive.length,
  predicted_favorite_cover_rate:mean(decisive.map(s=>s.conditional)),
  observed_favorite_cover_rate:mean(decisive.map(s=>Number(s.actual==='favorite'))),
  favorite_calibration_bias:mean(decisive.map(s=>s.conditional-Number(s.actual==='favorite'))),
  predicted_underdog_cover_rate:mean(decisive.map(s=>1-s.conditional)),
  observed_underdog_cover_rate:mean(decisive.map(s=>Number(s.actual==='underdog'))),
  model_conditional_brier:mean(decisive.map(s=>(s.conditional-Number(s.actual==='favorite'))**2)),
  market_conditional_brier:mean(decisive.map(s=>(s.market-Number(s.actual==='favorite'))**2)),
  three_outcome_brier:mean(samples.map(s=>s.brier)),
  status:'RESEARCH_ONLY',promotion:false};
}
function audit(forecasts,entries,{asOf,settlementVerified=false}={}){
 // asOf is explicit to make historical review reproducible. Settlement is an
 // external gate; the table's quote provenance must be independently verified.
 // In particular, do not confuse a saved pair with verified house rules.
 if(!finite(stamp(asOf))||!Array.isArray(forecasts)||!Array.isArray(entries))throw Error('Invalid audit inputs');
 const out={version:VERSION,status:'RESEARCH_ONLY',settlement_verified:settlementVerified===true,
  coverage:{spread_entries:0,duplicate_or_ambiguous:0,missing_forecast:0,forecast_mismatch:0,
   invalid_pair_or_timing:0,missing_distribution:0,awaiting_grade:0,invalid_grade:0,eligible:0},groups:[],promotion:false};
 const byRef=new Map(),gameFirst=new Map(),dupeRefs=new Set();
 for(const r of forecasts){
  if(r?.sport!=='NBA'||cohort(r)===null||typeof r.key!=='string'||!r.key)continue;
  if(byRef.has(r.key))dupeRefs.add(r.key);
  byRef.set(r.key,r);
  const k=key(cohort(r),r.game_id,r.starts_at),old=gameFirst.get(k);
  if(!old||stamp(r.captured_at)<stamp(old.captured_at))gameFirst.set(k,r);
  else if(stamp(r.captured_at)===stamp(old.captured_at)&&r.key!==old.key)dupeRefs.add(old.key),dupeRefs.add(r.key);
 }
 const eligible=entries.filter(e=>e?.sport==='NBA'&&e.market==='spreads'&&['scheduled_primary','scheduled_candidate'].includes(e.cohort));
 out.coverage.spread_entries=eligible.length;
 const multiplicity=new Map();
 for(const e of eligible){
  for(const k of [key('entry',e.entry_key),key('fixture',e.cohort,e.game_id),key('provider',e.cohort,e.provider_event_id)])multiplicity.set(k,(multiplicity.get(k)||0)+1);
 }
 const groups=new Map();
 for(const e of eligible){
  if([key('entry',e.entry_key),key('fixture',e.cohort,e.game_id),key('provider',e.cohort,e.provider_event_id)].some(k=>multiplicity.get(k)>1)||dupeRefs.has(e.forecast_ref)){out.coverage.duplicate_or_ambiguous++;continue;}
  const r=byRef.get(e.forecast_ref);
  if(!r){out.coverage.missing_forecast++;continue;}
  if(!identity(r,e)||gameFirst.get(key(e.cohort,r.game_id,r.starts_at))!==r){out.coverage.forecast_mismatch++;continue;}
  if(!paired(e)||!timing(e,stamp(asOf))){out.coverage.invalid_pair_or_timing++;continue;}
  if(!distribution.verified(r)){out.coverage.missing_distribution++;continue;}
  if(!r.grade){out.coverage.awaiting_grade++;continue;}
  const g=r.grade,t=stamp(g.graded_at),h=g.actual?.home,a=g.actual?.away;
  if(!finite(t)||t<=stamp(r.starts_at)||t>stamp(asOf)||![h,a].every(x=>Number.isSafeInteger(x)&&x>=0)||h===a){out.coverage.invalid_grade++;continue;}
  out.coverage.eligible++;
  if(settlementVerified!==true)continue;
  const {first,second,draws}=distribution.countsAtLine(r,'spread',e.first_line);
  const homeCover=h-a+e.first_line;
  const actualHome=homeCover>0?1:homeCover<0?-1:0;
  const brier=((first.win/draws-Number(actualHome===1))**2+(first.loss/draws-Number(actualHome===-1))**2+
               (first.push/draws-Number(actualHome===0))**2)/3;
  const favoriteHome=e.first_line<0;
  const favorite=favoriteHome?first:second,underdog=favoriteHome?second:first;
  const pFav=implied(favoriteHome?e.first_price:e.second_price),pDog=implied(favoriteHome?e.second_price:e.first_price);
  const side=e.first_line===0?null:favorite.win>underdog.win?'favorite':favorite.win<underdog.win?'underdog':'equal';
  const actual=actualHome===0?'push':(actualHome===1)===favoriteHome?'favorite':'underdog';
  const group={cohort:e.cohort,engine_version:r.engine_version,model_version:r.model_version,
   timing:Math.abs(stamp(e.board_fetched_at)-stamp(e.forecast_at))<=WINDOW?'near_forecast':'later_pregame'};
  const k=key(group);
  if(!groups.has(k))groups.set(k,{group,samples:[]});
  groups.get(k).samples.push({side,actual,brier,conditional:favorite.win+favorite.loss?favorite.win/(favorite.win+favorite.loss):null,market:pFav/(pFav+pDog)});
 }
 out.groups=[...groups.values()].map(({group,samples})=>({...group,...summarize(samples)}));
 if(settlementVerified!==true)out.status='SETTLEMENT_UNVERIFIED';
 else if(!out.coverage.eligible)out.status='NO_GRADED_VERIFIED_DISTRIBUTIONS';
 return out;
}
module.exports={VERSION,audit};
