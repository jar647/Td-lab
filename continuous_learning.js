'use strict';
// Prospective probability calibration; never used by the live model.
function learn(picks, previous, now) {
  const iso=new Date(now).toISOString(), parse=x=>typeof x==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
  const finite=x=>typeof x==='number'&&Number.isFinite(x), mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
  const key=p=>JSON.stringify([p.sport,p.board,p.modelVersion,p.market,p.side]);
  const distinct=(a,f)=>new Set(a.map(f)).size;
  const settled=p=>['win','loss'].includes(p.outcome?.status)&&parse(p.outcome.checkedAt)<=now&&parse(p.outcome.checkedAt)>=parse(p.startsAt);
  const y=p=>Number(p.outcome.status==='win');
  const eligible=p=>finite(p.probability)&&p.probability>=0&&p.probability<=1&&(p.side==='at_least'||p.market==='anytime_td'||(['over','under'].includes(p.side)&&finite(p.line)&&Math.abs(p.line%1)===0.5));
  const clamp=p=>Math.max(0.001,Math.min(0.999,p));
  const band=p=>Math.min(9,Math.floor(p*10));
  const valid=p=>['NBA','NFL'].includes(p.sport)&&p.id&&p.gameId&&p.modelVersion&&p.market&&p.board&&p.side&&/^\d{4}-\d{2}-\d{2}$/.test(p.day)&&parse(p.capturedAt)<parse(p.startsAt)&&parse(p.capturedAt)<=now;
  const rows=picks.filter(valid), ids=new Set();
  for(const p of rows){if(ids.has(p.id))throw Error('Duplicate frozen ledger ID');ids.add(p.id);}
  const groups=new Map();for(const p of rows){const k=key(p);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(p);}
  const frozen=new Map();
  for(const f of previous?.forecasts||[]){if(frozen.has(f.id))throw Error('Duplicate shadow ID');frozen.set(f.id,f);}
  for(const [k,list] of groups){
    const history=list.filter(p=>eligible(p)&&settled(p));
    for(const p of list){
      if(!eligible(p)||parse(p.startsAt)<=now||frozen.has(p.id))continue;
      const train=history.filter(h=>h.day<p.day&&parse(h.startsAt)<now);
      if(train.length<100||distinct(train,h=>h.gameId)<20||distinct(train,h=>h.day)<7)continue;
      // Shrink residual toward zero; bounded correction; no score-based boosts.
      const residual=mean(train.map(h=>y(h)-h.probability));
      const adjustment=Math.max(-.10,Math.min(.10,residual*train.length/(train.length+100)));
      const calibrated=clamp(p.probability+adjustment);
      frozen.set(p.id,{id:p.id,key:k,day:p.day,gameId:p.gameId,startsAt:p.startsAt,lockedAt:iso,baseline:p.probability,challenger:calibrated,trainRows:train.length,trainGames:distinct(train,h=>h.gameId),trainDays:distinct(train,h=>h.day),adjustment});
    }
  }
  const summarize=list=>{
    const graded=list.filter(settled), probs=graded.filter(eligible);
    return {tracked:list.length,settled:graded.length,wins:graded.filter(p=>y(p)).length,probabilitySample:probs.length,missingOrUnsupportedProbability:graded.length-probs.length,meanEstimate:mean(probs.map(p=>p.probability)),observedWinRate:mean(probs.map(y)),brier:mean(probs.map(p=>(p.probability-y(p))**2)),games:distinct(graded,p=>p.gameId),days:distinct(graded,p=>p.day),
      bins:Array.from({length:10},(_,b)=>{const v=probs.filter(p=>band(p.probability)===b);return {band:b,n:v.length,meanEstimate:mean(v.map(p=>p.probability)),observedWinRate:mean(v.map(y))};}).filter(b=>b.n)};
  };
  const reportGroups=[];
  for(const [k,list] of groups){
    const trials=list.flatMap(p=>{const f=frozen.get(p.id);return f&&f.key===k&&f.startsAt===p.startsAt&&f.baseline===p.probability&&parse(f.lockedAt)<parse(p.startsAt)&&parse(f.lockedAt)>=parse(p.capturedAt)&&settled(p)&&eligible(p)?[{...f,y:y(p)}]:[];});
    const byGame=new Map();
    for(const t of trials){if(!byGame.has(t.gameId))byGame.set(t.gameId,[]);byGame.get(t.gameId).push((t.baseline-t.y)**2-(t.challenger-t.y)**2);}
    const base=mean(trials.map(t=>(t.baseline-t.y)**2)),challenger=mean(trials.map(t=>(t.challenger-t.y)**2)),gameDelta=mean([...byGame.values()].map(mean));
    const enough=trials.length>=200&&byGame.size>=30&&distinct(trials,t=>t.day)>=10;
    const status=!enough?'COLLECTING_EVIDENCE':base>0&&(base-challenger)/base>=.03&&gameDelta>0?'REVIEW_CANDIDATE':'REJECT_OR_CONTINUE';
    const scoreBands=new Map();
    for(const p of list){if(!settled(p)||!finite(p.score))continue;const b=JSON.stringify([p.scoreKind||'unknown',Math.floor(p.score/5)*5]);if(!scoreBands.has(b))scoreBands.set(b,[]);scoreBands.get(b).push(p);}
    reportGroups.push({key:k,...summarize(list),scoreBands:[...scoreBands].map(([band,v])=>({band,n:v.length,hitRate:mean(v.map(y))})),shadow:{status,frozen:list.filter(p=>frozen.has(p.id)).length,graded:trials.length,games:byGame.size,days:distinct(trials,t=>t.day),baselineBrier:base,challengerBrier:challenger,gameWeightedBrierImprovement:gameDelta}});
  }
  const daily=[];for(const sport of ['NBA','NFL']){const s=rows.filter(p=>p.sport===sport);for(const day of [...new Set(s.map(p=>p.day))].sort()){daily.push({sport,day,...summarize(s.filter(p=>p.day===day))});}}
  return {state:{schema:1,forecasts:[...frozen.values()]},report:{schema:1,generatedAt:iso,mode:'SHADOW_ONLY',automaticPromotion:false,source:'Frozen public recommendation ledger; active issued NBA/NFL picks only',sports:['NBA','NFL'].map(sport=>({sport,...summarize(rows.filter(p=>p.sport===sport))})),groups:reportGroups,daily,limits:['No retroactive shadow forecasts; only pre-start candidates trained using already graded earlier-day outcomes.','Integer strict lines excluded from calibration to avoid mixing push and conditional probability semantics.','Only actual captured estimates, never matchup scores, are treated as probabilities.','Score-band hit rates and pooled summaries are descriptive; selected lines and related games confound comparisons.','Review gate is not statistical proof or authorization to deploy. No engine, parlay, odds, or selection changes.']}};
}
module.exports={learn};
