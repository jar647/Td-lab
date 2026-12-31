'use strict';
// Freeze the opponent-strength rating that already existed before the 100k
// simulation. It is a margin-only comparator, not a replacement forecast.
const VERSION='nba-opponent-strength-margin-shadow-v1',ANCHOR='nba-possession-strength-events-v3';
const MIN_GAMES=40,MIN_DAYS=10,finite=Number.isFinite,stamp=x=>Date.parse(x);
const day=r=>new Date(stamp(r.starts_at)).toISOString().slice(0,10);
const mean=xs=>xs.length?xs.reduce((n,x)=>n+x,0)/xs.length:null;
function eligible(r){
 return r?.sport==='NBA'&&r.mode==='ui-strength'&&r.draws===100000&&r.forecast?.basis==='simulated-score-v1'&&
   !!r.game_id&&!!r.group&&!!r.engine_version&&!!r.model_version&&finite(r.forecast.margin)&&finite(r.forecast.total)&&
   r.forecast.total>=Math.abs(r.forecast.margin)&&finite(stamp(r.captured_at))&&stamp(r.captured_at)<stamp(r.starts_at);
}
function validAnchor(a,total){
 return a?.version===ANCHOR&&Number.isInteger(a.historyGames)&&a.historyGames>=40&&
   [a.ratingMargin,a.referenceMargin,a.originalMargin,a.targetMargin,a.pilotMargin].every(finite)&&Math.abs(a.ratingMargin)<=total&&
   Math.abs(a.targetMargin-(a.originalMargin+Math.max(-8,Math.min(8,a.ratingMargin-a.referenceMargin))))<1e-8;
}
function freeze(r,a){
 if(!eligible(r)||!validAnchor(a,r.forecast.total))return null;
 return {version:VERSION,status:'RESEARCH_ONLY',source_group:r.group,engine_version:r.engine_version,model_version:r.model_version,
   recorded_at:r.captured_at,anchor_version:a.version,history_games:a.historyGames,
   margin:a.ratingMargin,original_margin:a.originalMargin,reference_margin:a.referenceMargin,target_margin:a.targetMargin,pilot_margin:a.pilotMargin,
   total:r.forecast.total,home:(r.forecast.total+a.ratingMargin)/2,away:(r.forecast.total-a.ratingMargin)/2};
}
function verified(r){
 const c=r?.opponent_strength_margin_shadow;
 if(!eligible(r)||!c||c.version!==VERSION||c.status!=='RESEARCH_ONLY'||c.source_group!==r.group||c.engine_version!==r.engine_version||
   c.model_version!==r.model_version||c.recorded_at!==r.captured_at||c.total!==r.forecast.total)return false;
 const anchor={version:c.anchor_version,historyGames:c.history_games,ratingMargin:c.margin,originalMargin:c.original_margin,referenceMargin:c.reference_margin,targetMargin:c.target_margin,pilotMargin:c.pilot_margin};
 return validAnchor(anchor,r.forecast.total)&&c.home===(c.total+c.margin)/2&&c.away===(c.total-c.margin)/2;
}
function report(rows){
 // Caller normally supplies a single engine group; reject accidental pooling.
 if(new Set(rows.filter(eligible).map(r=>JSON.stringify([r.group,r.engine_version,r.model_version]))).size>1)throw Error('Mixed engine groups');
 const first=new Map();
 for(const r of rows.filter(eligible)){
   if(!first.has(r.game_id)||stamp(r.captured_at)<stamp(first.get(r.game_id).captured_at))first.set(r.game_id,r);
 }
 const observed=[...first.values()].filter(verified).sort((a,b)=>stamp(a.captured_at)-stamp(b.captured_at)||String(a.game_id).localeCompare(String(b.game_id)));
 const prefix=[];
 for(const r of observed){prefix.push(r);if(prefix.length>=MIN_GAMES&&new Set(prefix.map(day)).size>=MIN_DAYS)break;}
 const graded=prefix.filter(r=>finite(stamp(r.grade?.graded_at))&&stamp(r.grade.graded_at)>=stamp(r.starts_at)&&[r.grade.actual?.home,r.grade.actual?.away].every(v=>Number.isInteger(v)&&v>=0));
 const pairs=graded.map(r=>{const a=r.grade.actual.home-r.grade.actual.away,c=r.opponent_strength_margin_shadow;return {day:day(r),raw:Math.abs(r.forecast.margin-a),candidate:Math.abs(c.margin-a)};});
 const raw=mean(pairs.map(x=>x.raw)),candidate=mean(pairs.map(x=>x.candidate)),days=new Set(prefix.map(day)).size;
 const enough=prefix.length>=MIN_GAMES&&days>=MIN_DAYS;
 let lower=null;
 if(enough&&graded.length===prefix.length){
   const byDay=new Map();for(const p of pairs){if(!byDay.has(p.day))byDay.set(p.day,[]);byDay.get(p.day).push(p.raw-p.candidate);}
   const blocks=[...byDay].sort(([a],[b])=>a.localeCompare(b)).map(([,v])=>v),samples=[];let seed=6472026;
   for(let i=0;i<2000;i++){let n=0,sum=0;for(let j=0;j<blocks.length;j++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const b=blocks[Math.floor(seed/4294967296*blocks.length)];n+=b.length;sum+=b.reduce((s,x)=>s+x,0);}samples.push(sum/n);}
   lower=samples.sort((a,b)=>a-b)[50];
 }
 return {version:VERSION,captured:prefix.length,days,graded:graded.length,raw_margin_mae:raw,rating_margin_mae:candidate,paired_lower_95:lower,
   mean_abs_rating_gap:mean(prefix.map(r=>Math.abs(r.forecast.margin-r.opponent_strength_margin_shadow.margin))),
   status:!enough?'INSUFFICIENT_PROSPECTIVE_GAMES':graded.length!==prefix.length?'AWAITING_FIXED_HOLDOUT_RESULTS':raw-candidate>=Math.max(.15,raw*.05)&&lower>0?'MARKET_COMPARISON_REQUIRED':'NO_SUPPORTED_IMPROVEMENT',
   promotion:false};
}
module.exports={VERSION,freeze,verified,report};
