'use strict';
const fs=require('node:fs');
const engine=require('../nfl_game_engine');
const budgetEngine=require('./nfl_target_budget_engine');
const cases=JSON.parse(fs.readFileSync('research_lab/local/nfl_player_replay_inputs.json','utf8'));
const mean=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:null;
const fields={passYards:'passYards',rushYards:'rushYards',recYards:'recYards',receptions:'receptions',rushRecYards:'rushRecYards'};
const allowed=(pos,k)=>k==='passYards'?pos==='QB':k==='rushRecYards'?pos==='RB':k==='rushYards'?['QB','RB','WR'].includes(pos):['RB','WR','TE'].includes(pos);
const stats=a=>({n:a.length,bias:mean(a),mae:mean(a.map(Math.abs)),rmse:a.length?Math.sqrt(mean(a.map(x=>x*x))):null});
const rows=[],coverage=[],failures=[],budgetRows=[],budgetFailures=[],receivingBudgets=[],receivingBudgetFailures=[],shareRows=[],shareFailures=[],probabilityRows=[];
const priorVolume=(p,key)=>mean(p.seasonGameStats.slice(-5).map(h=>key==='passYards'?h.passAttempts:key==='rushYards'?h.rushAttempts:key==='rushRecYards'?h.rushAttempts+h.targets:h.targets));
for(const c of cases){
 try{
  const result=engine.simulate(c.records,1000,6472026);
  const predictions=new Map(result.markets.map(m=>[m.id+'|'+m.market,m.modeledMean]));
  const inputs=new Map(c.records.map(p=>[p.player_id,p]));
  let eligible=0,covered=0;
  let budgetPredictions=null,budgetMarkets=null,shareMarkets=null;
  if(Object.keys(c.teamBudgets||{}).length===2){try{const x=budgetEngine.simulate(c.records,1000,6472026,[],{researchTeamBudgets:c.teamBudgets});budgetPredictions=new Map(x.markets.map(m=>[m.id+'|'+m.market,m.modeledMean]));budgetMarkets=new Map(x.markets.map(m=>[m.id+'|'+m.market+'|'+m.line,m]));}catch(e){budgetFailures.push({game:c.game,reason:String(e.message||e)})}}
  let sharePredictions=null;
  if(budgetPredictions&&Object.values(c.teamBudgets).every(b=>b.shareEvidence)){
   try{
    const x=budgetEngine.simulate(c.records,1000,6472026,[],{researchTeamBudgets:c.teamBudgets,researchObservedShares:true});
    sharePredictions=new Map(x.markets.map(m=>[m.id+'|'+m.market,m.modeledMean]));shareMarkets=new Map(x.markets.map(m=>[m.id+'|'+m.market+'|'+m.line,m]));
   }catch(e){shareFailures.push({game:c.game,reason:String(e.message||e)})}
  }
  // Post-forecast audit only. Never treat absence from target archive as zero.
  for(const t of result.teams){
   try{
    const actual=c.outcomes.filter(x=>x.team===t.team);
    const actualYards=actual.reduce((n,x)=>n+x.recYards,0);
    const actualPass=actual.reduce((n,x)=>n+x.passYards,0);
    const forecast=t.scenarioAvgPassYards;
    const cohort=actual.filter(x=>Number.isFinite(predictions.get(x.id+'|recYards')));
    const cohortYards=cohort.reduce((n,x)=>n+x.recYards,0);
    const cohortForecast=cohort.reduce((n,x)=>n+predictions.get(x.id+'|recYards'),0);
    if(![actualYards,actualPass,forecast,cohortYards,cohortForecast].every(Number.isFinite)||actualYards<=0||forecast<=0||Math.abs(actualYards-actualPass)>0)throw Error('Incomplete passing/receiving reconciliation');
    const share=cohortYards/actualYards,projectedShare=cohortForecast/forecast;
    const volume=share*(forecast-actualYards),allocation=forecast*(projectedShare-share);
    if(Math.abs(cohortForecast-cohortYards-volume-allocation)>1e-7)throw Error('Receiving allocation identity failed');
    receivingBudgets.push({game:c.game,season:c.season,team:t.team,teamError:forecast-actualYards,cohortError:cohortForecast-cohortYards,volume,allocation,shareError:projectedShare-share,cohortPlayers:cohort.length});
   }catch(e){receivingBudgetFailures.push({game:c.game,team:t.team,reason:String(e.message||e)})}
  }
  for(const actual of c.outcomes){
   const p=inputs.get(actual.id);
   for(const key of Object.keys(fields)){
    if(!allowed(actual.pos,key))continue;
    eligible++;
    const forecast=predictions.get(actual.id+'|'+key);
    if(!p||p.team!==actual.team||!Number.isFinite(forecast))continue;
    const history=p.seasonGameStats.slice(-5);
    const baseline=mean(history.map(h=>key==='rushRecYards'?h.rushYards+h.recYards:h[fields[key]]));
    if(!Number.isFinite(baseline)||!Number.isFinite(actual[key]))throw Error('Invalid paired outcome');
    rows.push({game:c.game,season:c.season,player:actual.id,market:key,position:actual.pos,priorVolume:priorVolume(p,key),error:forecast-actual[key],baselineError:baseline-actual[key]});covered++;
    const bp=budgetPredictions?.get(actual.id+'|'+key);if(Number.isFinite(bp))budgetRows.push({game:c.game,season:c.season,player:actual.id,market:key,control:forecast-actual[key],candidate:bp-actual[key]});
    const sp=sharePredictions?.get(actual.id+'|'+key);if(Number.isFinite(bp)&&Number.isFinite(sp))shareRows.push({game:c.game,season:c.season,player:actual.id,market:key,control:forecast-actual[key],budget:bp-actual[key],candidate:sp-actual[key]});
   }
  }
  if(budgetMarkets&&shareMarkets){
   const actualById=new Map(c.outcomes.map(x=>[x.id,x]));
   for(const m of result.markets){
    const actual=actualById.get(m.id);
    if(!actual||actual.team!==m.team||!allowed(actual.pos,m.market)||!Number.isFinite(actual[m.market]))continue;
    const key=m.id+'|'+m.market+'|'+m.line,b=budgetMarkets.get(key),s=shareMarkets.get(key);
    if(!b||!s)continue;
    const y=Number(actual[m.market]>=m.line);
    const row={game:c.game,season:c.season,player:m.id,market:m.market,line:m.line,outcome:y};
    for(const [name,x] of [['control',m],['budget',b],['shares',s]]){
     if(!Number.isFinite(x.hits)||x.hits<0||x.hits>1000)throw Error('Invalid simulation event counts');
     // Identical half-count smoothing avoids infinite log loss from finite draws.
     const p=(x.hits+.5)/1001;
     row[name]=p;
    }
    probabilityRows.push(row);
   }
  }
  coverage.push({game:c.game,season:c.season,eligible,covered});
 }catch(e){failures.push({game:c.game,reason:String(e.message||e)})}
}
const markets=Object.fromEntries(Object.keys(fields).map(k=>{const a=rows.filter(r=>r.market===k);return [k,{engine:stats(a.map(r=>r.error)),prior5:stats(a.map(r=>r.baselineError))}]}));
const budget={games:new Set(budgetRows.map(r=>r.game)).size,matched:budgetRows.length,failures:budgetFailures,markets:Object.fromEntries(Object.keys(fields).map(k=>{const a=budgetRows.filter(r=>r.market===k);return [k,{control:stats(a.map(r=>r.control)),candidate:stats(a.map(r=>r.candidate))}]})),method:'Prior team target and reception budgets, isolate untracked and non-target attempts; paired historical forecasts only'};
const receivingAllocation={teamGames:receivingBudgets.length,failures:receivingBudgetFailures,metrics:Object.fromEntries(['teamError','cohortError','volume','allocation','shareError'].map(k=>[k,stats(receivingBudgets.map(r=>r[k]))])),method:'Decompose matched actual receiving cohort error into team passing volume and allocation; target outcomes used only after forecasting; require exact recorded passing-receiving reconciliation.'};
const volumeTiers={passYards:20,rushYards:8,recYards:5,receptions:5,rushRecYards:10};
const byPriorVolume=Object.fromEntries(Object.entries(volumeTiers).map(([k,threshold])=>[k,Object.fromEntries(['lower','higher'].map(t=>{const a=rows.filter(r=>r.market===k&&(t==='higher'?r.priorVolume>=threshold:r.priorVolume<threshold));return [t,{threshold,engine:stats(a.map(r=>r.error)),prior5:stats(a.map(r=>r.baselineError))}]}))]));
const observedShares={games:new Set(shareRows.map(r=>r.game)).size,matched:shareRows.length,failures:shareFailures,markets:Object.fromEntries(Object.keys(fields).map(k=>{const a=shareRows.filter(r=>r.market===k);return [k,{control:stats(a.map(r=>r.control)),budget:stats(a.map(r=>r.budget)),candidate:stats(a.map(r=>r.candidate))}]})),method:'50% blend of conditional player workload with prior observed team-denominator target share; compare against production and passing-budget candidate on identical matched observations.'};
const probabilitySummary=(a,k)=>{
 const bins=Array.from({length:10},(_,i)=>({lo:i/10,n:0,p:0,y:0}));
 for(const r of a){const b=bins[Math.min(9,Math.floor(r[k]*10))];b.n++;b.p+=r[k];b.y+=r.outcome;}
 return {n:a.length,brier:mean(a.map(r=>(r[k]-r.outcome)**2)),logloss:mean(a.map(r=>-(r.outcome*Math.log(r[k])+(1-r.outcome)*Math.log(1-r[k])))),ece:a.length?bins.reduce((v,b)=>v+Math.abs(b.p-b.y),0)/a.length:null,calibration:bins.filter(b=>b.n).map(b=>({lo:b.lo,n:b.n,predicted:b.p/b.n,observed:b.y/b.n}))};
};
const probabilityCalibration={markets:Object.fromEntries(Object.keys(fields).map(k=>[k,Object.fromEntries(['control','budget','shares'].map(m=>[m,probabilitySummary(probabilityRows.filter(r=>r.market===k),m)]))])),matched:probabilityRows.length,method:'Identical fixed integer engine thresholds (at least), observed outcomes only after simulation; conditional matched cohort, half-count smoothing; correlated thresholds are not independent observations or historical sportsbook lines.'};
const report={probabilityCalibration,observedShares,receivingAllocation,byPriorVolume,budget,requested:cases.length,successful:coverage.length,matched:rows.length,conditionalCoverage:coverage.reduce((s,r)=>s+r.covered,0)/Math.max(1,coverage.reduce((s,r)=>s+r.eligible,0)),markets,failures,limitations:['Retrospective prior-stat rows are not verified historical active rosters; missing rows are not zero outcomes','Grade matched actual player records only, disclose coverage','No target-game roster or injuries used','No historical weather, matchup ratios or score-script supplied; volume engine core only','1000 research draws; no independent holdout or market odds']};
fs.writeFileSync('research_lab/local/nfl_player_replay.json',JSON.stringify({...report,rows,coverage,budgetRows,receivingBudgets,shareRows,probabilityRows},null,2));
console.log(JSON.stringify(report,null,2));
if(coverage.length<.9*cases.length||rows.length<1000||observedShares.games<.8*cases.length||observedShares.matched<1000||probabilityRows.length<1000)process.exitCode=1;
