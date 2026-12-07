'use strict';
// Isolated prospective calibration; never called by production prediction engines.
function calibrationModule(){
 const LIMITS=Object.freeze({trainRows:500,trainGames:50,trainDays:10,trainEachOutcome:50,reviewRows:200,reviewGames:30,reviewDays:10,relativeBrierGain:.03,bootstrapReplicates:1000});
 const METHOD='logistic-game-balanced-v1',finite=x=>typeof x==='number'&&Number.isFinite(x),mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
 const parse=x=>typeof x==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
 const day=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
 const clip=p=>Math.max(.001,Math.min(.999,p)),logit=p=>Math.log(clip(p)/(1-clip(p))),sigmoid=x=>1/(1+Math.exp(-x)),predict=(fit,p)=>clip(sigmoid(fit.intercept+fit.slope*logit(p)));
 const binary=r=>['win','loss'].includes(r.outcome?.status);
 const resultKnown=(r,now)=>binary(r)&&parse(r.outcome.checkedAt)>=parse(r.startsAt)&&parse(r.outcome.checkedAt)<=now;
 function normalize(publicRows,candidateRows,now){
  const rows=[],seen=new Set(),inventory={public:0,candidates:0,invalid:0,unsupported:0,held:0,duplicate:0};
  for(const [source,list] of [['public',publicRows],['candidate',candidateRows]]){
   for(const r of list||[]){
    if(!['NBA','NFL'].includes(r.sport))continue;
    inventory[source==='public'?'public':'candidates']++;
    if(!r.id||!r.gameId||!r.playerId||!r.market||!r.modelVersion||!finite(parse(r.startsAt))||!finite(parse(r.capturedAt))||parse(r.capturedAt)>=parse(r.startsAt)||parse(r.capturedAt)>now){inventory.invalid++;continue;}
    // TD ranking, integer strict lines and unknown probability semantics are out of scope.
    if(r.market==='anytime_td'||r.market==='first_basket'||!finite(r.line)||!finite(r.probability)||r.probability<0||r.probability>1||!(r.side==='at_least'&&Number.isInteger(r.line)||['over','under'].includes(r.side)&&Math.abs(r.line%1)===.5)){inventory.unsupported++;continue;}
    if(source==='candidate'&&(r.eligible!==true||r.reviewRequired===true||!Number.isInteger(r.simulationDraws)||r.simulationDraws<1000||r.simulationDraws>100000)){inventory.held++;continue;}
    if(source==='public'&&!r.board){inventory.invalid++;continue;}
    const scope=source==='candidate'?(r.issuedBoard?'issued':'unissued'):r.board;
    const key=JSON.stringify([r.sport,source,scope,r.modelVersion,r.market,r.side,Number.isInteger(r.simulationDraws)?r.simulationDraws:null]);
    const id=JSON.stringify([source,r.id]);
    if(seen.has(id)){inventory.duplicate++;continue;}seen.add(id);
    rows.push({...r,id,key,source,day:day(parse(r.startsAt)),y:resultKnown(r,now)?Number(r.outcome.status==='win'):null});
   }
  }
  return {rows,inventory};
 }
 function gameGroups(rows){const groups=new Map();for(const r of rows){if(!groups.has(r.gameId))groups.set(r.gameId,[]);groups.get(r.gameId).push(r);}return groups;}
 function counts(rows){return {rows:rows.length,games:new Set(rows.map(r=>r.gameId)).size,days:new Set(rows.map(r=>r.day)).size,wins:rows.filter(r=>r.y===1).length,losses:rows.filter(r=>r.y===0).length};}
 function trainReady(c){return c.rows>=LIMITS.trainRows&&c.games>=LIMITS.trainGames&&c.days>=LIMITS.trainDays&&Math.min(c.wins,c.losses)>=LIMITS.trainEachOutcome;}
 function fit(rows){
  const grouped=gameGroups(rows),n=grouped.size;if(!n)return null;
  // Equal weight per game; L2 prior centered on the identity map.
  const weighted=[...grouped.values()].flatMap(g=>g.map(r=>({x:logit(r.probability),y:r.y,w:1/g.length})));
  const lambda=8;let a=0,b=1;
  const objective=(a,b)=>weighted.reduce((s,r)=>{const z=a+b*r.x;return s+r.w*(Math.max(0,z)+Math.log1p(Math.exp(-Math.abs(z)))-r.y*z);},0)+.5*lambda*(a*a+(b-1)**2);
  for(let iter=0;iter<40;iter++){
   let ga=lambda*a,gb=lambda*(b-1),haa=lambda,hab=0,hbb=lambda;
   for(const r of weighted){const p=sigmoid(a+b*r.x),d=r.w*(p-r.y),v=r.w*p*(1-p);ga+=d;gb+=d*r.x;haa+=v;hab+=v*r.x;hbb+=v*r.x*r.x;}
   const det=haa*hbb-hab*hab;if(!finite(det)||det<=0)return null;
   const da=(hbb*ga-hab*gb)/det,db=(haa*gb-hab*ga)/det;if(Math.abs(da)+Math.abs(db)<1e-8)break;
   const old=objective(a,b);let moved=false;
   for(let step=1;step>=1/1024;step/=2){const na=Math.max(-2,Math.min(2,a-step*da)),nb=Math.max(.1,Math.min(3,b-step*db));if(objective(na,nb)<old-1e-10){a=na;b=nb;moved=true;break;}}
   if(!moved)break;
  }
  return {method:METHOD,intercept:a,slope:b,lambda};
 }
 const loss=(p,y)=>-(y*Math.log(clip(p))+(1-y)*Math.log(1-clip(p)));
 function metrics(rows,field){
  if(!rows.length)return {brier:null,logLoss:null,ece:null,gameBrier:null,gameLogLoss:null,bins:[]};
  const grouped=gameGroups(rows),brier=r=>(r[field]-r.y)**2,ll=r=>loss(r[field],r.y);
  const bins=Array.from({length:10},(_,i)=>{const bin=rows.filter(r=>Math.min(9,Math.floor(r[field]*10))===i);return {bucket:i,n:bin.length,predicted:mean(bin.map(r=>r[field])),observed:mean(bin.map(r=>r.y))};}).filter(b=>b.n);
  return {brier:mean(rows.map(brier)),logLoss:mean(rows.map(ll)),ece:bins.reduce((s,b)=>s+b.n*Math.abs(b.predicted-b.observed),0)/rows.length,gameBrier:mean([...grouped.values()].map(g=>mean(g.map(brier)))),gameLogLoss:mean([...grouped.values()].map(g=>mean(g.map(ll)))),bins};
 }
 function clusterInterval(rows){
  // Bootstrap game-day blocks to preserve all dependence within the same slate.
  const blocks=new Map();for(const r of rows){if(!blocks.has(r.day))blocks.set(r.day,[]);blocks.get(r.day).push(r);}
  if(blocks.size<LIMITS.reviewDays)return null;
  const vals=[...blocks.values()].map(v=>{const games=gameGroups(v);return mean([...games.values()].map(g=>mean(g.map(r=>(r.raw-r.y)**2-(r.adjusted-r.y)**2))));});
  let seed=246813579;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const samples=[];for(let b=0;b<LIMITS.bootstrapReplicates;b++){let sum=0;for(let i=0;i<vals.length;i++)sum+=vals[Math.floor(rand()*vals.length)];samples.push(sum/vals.length);}samples.sort((a,b)=>a-b);
  return [samples[Math.floor(.025*(samples.length-1))],samples[Math.floor(.975*(samples.length-1))]];
 }
 function run(publicRows,candidateRows,previous,now){
  if(!finite(now))throw Error('Invalid calibration clock');
  const normalized=normalize(publicRows,candidateRows,now),groups=new Map(),frozen=new Map();
  for(const r of normalized.rows){if(!groups.has(r.key))groups.set(r.key,[]);groups.get(r.key).push(r);}
  for(const f of previous?.forecasts||[]){if(frozen.has(f.id))throw Error('Duplicate shadow forecast');frozen.set(f.id,f);}
  const reports=[];
  for(const [key,list] of groups){
   const history=list.filter(r=>r.y!==null),training=counts(history),eligibleGroups=new Map();
   for(const r of list){
    if(parse(r.startsAt)<=now||frozen.has(r.id)||r.y!==null)continue;
    // At each actual pregame run, only earlier Eastern game-days with
    // verified outcomes already known at this instant can enter the fit.
    if(!eligibleGroups.has(r.day)){const prior=history.filter(h=>h.day<r.day),c=counts(prior);eligibleGroups.set(r.day,trainReady(c)?{model:fit(prior),counts:c}:null);}
    const trained=eligibleGroups.get(r.day);if(!trained?.model)continue;
    frozen.set(r.id,{id:r.id,key,day:r.day,gameId:r.gameId,startsAt:r.startsAt,capturedAt:r.capturedAt,lockedAt:new Date(now).toISOString(),raw:r.probability,adjusted:predict(trained.model,r.probability),fit:trained.model,training:trained.counts});
   }
   const paired=list.flatMap(r=>{const f=frozen.get(r.id);return f&&r.y!==null&&f.key===key&&f.raw===r.probability&&f.startsAt===r.startsAt&&f.capturedAt===r.capturedAt&&parse(f.lockedAt)>=parse(r.capturedAt)&&parse(f.lockedAt)<parse(r.startsAt)&&finite(f.adjusted)&&f.adjusted>=0&&f.adjusted<=1?[{...f,y:r.y}]:[];});
   const validation=counts(paired),raw=metrics(paired,'raw'),adjusted=metrics(paired,'adjusted'),gain=raw.gameBrier>0?(raw.gameBrier-adjusted.gameBrier)/raw.gameBrier:null;
   const enough=validation.rows>=LIMITS.reviewRows&&validation.games>=LIMITS.reviewGames&&validation.days>=LIMITS.reviewDays&&validation.wins>0&&validation.losses>0;
   const interval=enough?clusterInterval(paired):null;
   const passed=enough&&gain!==null&&gain>=LIMITS.relativeBrierGain&&interval?.[0]>0&&adjusted.gameLogLoss<=raw.gameLogLoss&&adjusted.ece<=raw.ece;
   reports.push({key,tracked:list.length,training,trainingReady:trainReady(training),frozen:list.filter(r=>frozen.has(r.id)).length,validation,raw,adjusted,relativeGameBrierGain:gain,slateBootstrapBrierGain95:interval,status:passed?'REVIEW_CANDIDATE':enough?'REJECT_OR_CONTINUE':trainReady(training)?'PROSPECTIVE_VALIDATION':'COLLECTING_EVIDENCE'});
  }
  return {state:{schema:1,method:METHOD,forecasts:[...frozen.values()]},report:{schema:1,method:METHOD,generatedAt:new Date(now).toISOString(),mode:'SHADOW_ONLY',automaticPromotion:false,thresholds:LIMITS,inventory:normalized.inventory,usableRows:normalized.rows.length,groups:reports,limits:['Source/selection scope, sport, model, market, direction and draw count remain separate. Unknown public draw count is not equivalent to 100k.','Only supported binary milestones or half-lines enter calibration. TDs and held NBA rows are excluded.','Game-balanced regularized logistic fit; actual pregame rolling folds only. No retrospective forecasts or odds.','Slate-block interval is exploratory and review eligibility is not deployment approval; require independent prospective evidence.','Does not change individual or joint production probabilities. Joint ticket calibration and rollback registry are separate work.']}};
 }
 return {LIMITS,normalize,fit,predict,metrics,run};
}
module.exports=calibrationModule();
