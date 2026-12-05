'use strict';
// Research only: compare rotation workload methods on identical historical windows.
// Never use target-game box scores as input to candidate weights.
const engine=require('../nba_possession_engine');
const audit=require('./audit_leakline_projections');
const avg=a=>a.reduce((s,v)=>s+v,0)/a.length;
function min(p){const x=p.stats?.MIN;if(x==null||x==='--'||x==='')return 0;return String(x).includes(':')?x.split(':').reduce((a,b,i)=>a+Number(b)/(i?60:1),0):Number(x);}
function priorRotations(records,game,team){
 return records.filter(h=>Date.parse(h.date)<Date.parse(game.date)&&[h.home,h.away].includes(team)).slice(0,8).map(h=>new Map(h.players.filter(p=>p.team===team&&!p.didNotPlay&&min(p)>0).map(p=>[String(p.id),min(p)*48/h.duration])));
}
function recencyWeight(id,weight,prior){
 if(prior.length<3)return weight;
 return .7*(.65*(prior[0].get(id)||0)+.25*(prior[1].get(id)||0)+.1*(prior[2].get(id)||0))+.3*weight;
}
// Stabilize the workload of players who appeared while preserving actual
// zero-minute observations in recent rotations. Use only earlier boxes.
function robustRecencyWeight(id,weight,prior){
 const observed=prior.flatMap(rotation=>rotation.has(id)?[rotation.get(id)]:[]).sort((a,b)=>a-b);
 if(observed.length<4)return recencyWeight(id,weight,prior);
 const middle=Math.floor(observed.length/2);
 const median=(observed[Math.floor((observed.length-1)/2)]+observed[middle])/2;
 const smoothed=prior.slice(0,3).map(rotation=>rotation.has(id)
  ?new Map([[id,(rotation.get(id)+median)/2]]):rotation);
 return recencyWeight(id,weight,smoothed);
}
function variants(t,rotations){
 const p=t.players.map(p=>({...p,recent:avg(rotations.slice(0,3).map(r=>r.get(p.id)||0)),prior5:avg(rotations.slice(0,5).map(r=>r.get(p.id)||0)),appear:avg(rotations.slice(0,3).map(r=>r.has(p.id)?1:0))}));
 const cap=engine.playerLimits(p),make=w=>engine.allocate(Object.fromEntries(w),240,cap),ordered=[...p].sort((a,b)=>b.prior5-a.prior5),n=Math.max(8,Math.min(12,Math.round(avg(rotations.slice(0,5).map(r=>r.size)))));
 return {baseline:t.minutes,recent3:make(p.map(x=>[x.id,.7*x.recent+.3*x.weight])),recent5:make(p.map(x=>[x.id,.8*x.prior5+.2*x.weight])),recent5_soft:make(p.map(x=>[x.id,(.8*x.prior5+.2*x.weight)*(x.appear===0?.2:1)])),topN:make(ordered.slice(0,n).map(x=>[x.id,.8*x.prior5+.2*x.weight])),topNsoft:make(ordered.map((x,i)=>[x.id,(.8*x.prior5+.2*x.weight)*(i<n?1:.15)])),lastGame:make(p.map(x=>[x.id,.6*(rotations[0].get(x.id)||0)+.4*x.prior5])),
  recency:make(p.map(x=>[x.id,.7*(.5*(rotations[0].get(x.id)||0)+.3*(rotations[1].get(x.id)||0)+.2*(rotations[2].get(x.id)||0))+.3*x.weight])),
  robustRecency:make(p.map(x=>[x.id,robustRecencyWeight(x.id,x.weight,rotations)])),
  lastHeavy:make(p.map(x=>[x.id,recencyWeight(x.id,x.weight,rotations)])),
  recencyStrong:make(p.map(x=>[x.id,.85*(.5*(rotations[0].get(x.id)||0)+.3*(rotations[1].get(x.id)||0)+.2*(rotations[2].get(x.id)||0))+.15*x.weight])),
  absenceSoft:make(p.map(x=>[x.id,(.7*x.recent+.3*x.weight)*(x.appear===0?.25:!rotations[0].has(x.id)&&!rotations[1].has(x.id)?.5:1)])),
  absenceGentle:make(p.map(x=>[x.id,(.7*x.recent+.3*x.weight)*(x.appear===0?.5:!rotations[0].has(x.id)&&!rotations[1].has(x.id)?.75:1)])),
  recentRole:make(p.map(x=>[x.id,.7*x.recent+.3*x.weight*(rotations[0].has(x.id)?1:.5)])),
  starterProtect:make(p.map(x=>[x.id,(.7*x.recent+.3*x.weight)*(x.stableStarter&&rotations[0].has(x.id)?1.1:1)]))};
}
function rotationAudit(feed,{offset=0,games=20}={}){
 const records=engine.records(feed,Date.parse(feed.generated_at)),acc={},failures=[];
 for(const g of records.slice(offset,offset+games)){
  try{
   const {id,date,home,away,season_type}=g;
   const now=Date.parse(date)-1;
   const prior={...feed,games:feed.games.filter(row=>row.status==='STATUS_FINAL'&&Date.parse(row.date)+4*3600000<=now)};
   const m=engine.build({id,date,home,away,season_type,status:'STATUS_SCHEDULED'},prior,{injuries:[]},{},now,
    {historical:true,propRecentRates:true,rotationAbsenceSensitivity:false});
   for(const team of [g.home,g.away]){
    const actual=new Map(g.players.filter(p=>p.team===team&&!p.didNotPlay&&min(p)>0).map(p=>[String(p.id),min(p)])),t=m.teams[team],rotations=priorRotations(engine.records(prior,now),g,team);
    if(rotations.length<3)throw Error('Insufficient prior rotations');
    for(const [name,v] of Object.entries(variants(t,rotations))){
     if(!v)throw Error('Unsupported allocation: '+name);
     const a=acc[name]??={teams:0,ghost:0,omitted:0,err:0,abs:0,sq:0,n:0,matched:0,actualN:0,starterAbs:0,starterN:0,modeledN:0,maxBudgetError:0};a.teams++;a.actualN+=actual.size;a.modeledN+=Object.values(v).filter(x=>x>0).length;
     a.maxBudgetError=Math.max(a.maxBudgetError,Math.abs(Object.values(v).reduce((s,x)=>s+x,0)-240));
     for(const id of new Set([...actual.keys(),...Object.keys(t.minutes)])){
      const pred=v[id]||0,obs=actual.get(id)||0,d=pred-obs;
      if(!obs)a.ghost+=pred;if(!pred)a.omitted+=obs;if(obs){a.err+=d;if(pred)a.matched++;}
      a.abs+=Math.abs(d);a.sq+=d*d;a.n++;
      if(obs>0&&g.players.some(r=>String(r.id)===id&&r.starter===true&&r.team===team)){a.starterAbs+=Math.abs(d);a.starterN++;}
     }
    }
   }
  }catch(err){failures.push({game:g.id,error:String(err.message||err)});}
 }
 return {offset,games,failures,variants:Object.fromEntries(Object.entries(acc).map(([k,a])=>[k,{teams:a.teams,ghostMinutes:a.ghost/a.teams,omittedMinutes:a.omitted/a.teams,actualRotation:a.actualN/a.teams,modeledRotation:a.modeledN/a.teams,actualBias:a.err/a.actualN,mae:a.abs/a.n,rmse:Math.sqrt(a.sq/a.n),coverage:a.matched/a.actualN,starterMAE:a.starterAbs/a.starterN,maxBudgetError:a.maxBudgetError}]))};
}
function makeCandidate(weightFn){return {...engine,build(g,f,i,r,n,o){
 const m=engine.build(g,f,i,r,n,o);
 if(!o?.historical)throw Error('Research candidate is historical only');
 const hist=engine.records(f,n);
 for(const [team,t] of Object.entries(m.teams)){
  const prior=priorRotations(hist,g,team);if(prior.length<3)continue;
  for(const p of t.players)p.weight=weightFn(p.id,p.weight,prior);
  t.minutes=engine.allocate(Object.fromEntries(t.players.map(p=>[p.id,p.weight])),240,engine.playerLimits(t.players));
  if(!t.minutes)throw Error('Candidate rotation allocation failed');
 }return m;
}};}
const candidate=makeCandidate((id,weight,prior)=>.7*avg(prior.slice(0,3).map(h=>h.get(id)||0))+.3*weight);
const recencyCandidate=makeCandidate(recencyWeight);
const robustRecencyCandidate=makeCandidate(robustRecencyWeight);
module.exports={rotationAudit,candidate,recencyCandidate,robustRecencyCandidate,recencyWeight,variants,priorRotations};
if(require.main===module){
 const fs=require('node:fs'),path=require('node:path'),feed=JSON.parse(fs.readFileSync(process.argv[2]||path.join(__dirname,'../data/nba_games.json'),'utf8'));
 const windows=[0,20,40,60,80].map(offset=>rotationAudit(feed,{offset,games:20}));
 const result={status:'RESEARCH_ONLY',windows,limitations:['No archived pregame injury/roster snapshots','Static allocation versus actual minutes includes overtime effects','Candidate selection windows are not a final untouched holdout']};
 if(process.argv.includes('--simulate')){const options={games:20,draws:1000,seed:6472026};result.baseline=audit.evaluate(feed,options,engine);result.candidate=audit.evaluate(feed,options,candidate);}
 if(process.argv.includes('--holdout')){const options={games:12,offset:100,draws:1000,seed:6472026};result.holdout={options,baseline:audit.evaluate(feed,options,engine),recencyCandidate:audit.evaluate(feed,options,recencyCandidate),robustRecencyCandidate:audit.evaluate(feed,options,robustRecencyCandidate)};}
 console.log(JSON.stringify(result,null,2));
 if(windows.some(w=>w.failures.length||Object.values(w.variants).some(v=>v.maxBudgetError>1e-6))||result.baseline?.failures.length||result.candidate?.failures.length||result.holdout?.baseline.failures.length||result.holdout?.recencyCandidate.failures.length||result.holdout?.robustRecencyCandidate.failures.length)process.exitCode=1;
}
