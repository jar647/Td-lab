'use strict';
const fs=require('node:fs');
const engine=require('../nfl_game_engine');
const budgetEngine=require('./nfl_target_budget_engine');
const cases=JSON.parse(fs.readFileSync('research_lab/local/nfl_player_replay_inputs.json','utf8'));
const mean=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:null;
const fields={passYards:'passYards',rushYards:'rushYards',recYards:'recYards',receptions:'receptions',rushRecYards:'rushRecYards'};
const allowed=(pos,k)=>k==='passYards'?pos==='QB':k==='rushRecYards'?pos==='RB':k==='rushYards'?['QB','RB','WR'].includes(pos):['RB','WR','TE'].includes(pos);
const stats=a=>({n:a.length,bias:mean(a),mae:mean(a.map(Math.abs)),rmse:a.length?Math.sqrt(mean(a.map(x=>x*x))):null});
const rows=[],coverage=[],failures=[],budgetRows=[],budgetFailures=[];
for(const c of cases){
 try{
  const result=engine.simulate(c.records,1000,6472026);
  const predictions=new Map(result.markets.map(m=>[m.id+'|'+m.market,m.modeledMean]));
  const inputs=new Map(c.records.map(p=>[p.player_id,p]));
  let eligible=0,covered=0;
  let budgetPredictions=null;
  if(Object.keys(c.teamBudgets||{}).length===2){try{const x=budgetEngine.simulate(c.records,1000,6472026,[],{researchTeamBudgets:c.teamBudgets});budgetPredictions=new Map(x.markets.map(m=>[m.id+'|'+m.market,m.modeledMean]));}catch(e){budgetFailures.push({game:c.game,reason:String(e.message||e)})}}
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
    rows.push({game:c.game,season:c.season,player:actual.id,market:key,error:forecast-actual[key],baselineError:baseline-actual[key]});covered++;
    const bp=budgetPredictions?.get(actual.id+'|'+key);if(Number.isFinite(bp))budgetRows.push({game:c.game,season:c.season,player:actual.id,market:key,control:forecast-actual[key],candidate:bp-actual[key]});
   }
  }
  coverage.push({game:c.game,season:c.season,eligible,covered});
 }catch(e){failures.push({game:c.game,reason:String(e.message||e)})}
}
const markets=Object.fromEntries(Object.keys(fields).map(k=>{const a=rows.filter(r=>r.market===k);return [k,{engine:stats(a.map(r=>r.error)),prior5:stats(a.map(r=>r.baselineError))}]}));
const budget={games:new Set(budgetRows.map(r=>r.game)).size,matched:budgetRows.length,failures:budgetFailures,markets:Object.fromEntries(Object.keys(fields).map(k=>{const a=budgetRows.filter(r=>r.market===k);return [k,{control:stats(a.map(r=>r.control)),candidate:stats(a.map(r=>r.candidate))}]})),method:'Prior team target and reception budgets, isolate untracked and non-target attempts; paired historical forecasts only'};
const report={budget,requested:cases.length,successful:coverage.length,matched:rows.length,conditionalCoverage:coverage.reduce((s,r)=>s+r.covered,0)/Math.max(1,coverage.reduce((s,r)=>s+r.eligible,0)),markets,failures,limitations:['Retrospective prior-stat rows are not verified historical active rosters; missing rows are not zero outcomes','Grade matched actual player records only, disclose coverage','No target-game roster or injuries used','No historical weather, matchup ratios or score-script supplied; volume engine core only','1000 research draws; no independent holdout or market odds']};
fs.writeFileSync('research_lab/local/nfl_player_replay.json',JSON.stringify({...report,rows,coverage,budgetRows},null,2));
console.log(JSON.stringify(report,null,2));
if(coverage.length<.9*cases.length||rows.length<1000)process.exitCode=1;
