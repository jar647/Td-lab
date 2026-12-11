'use strict';
// Retrospective, unpriced diagnostic using prior-week NFL residuals and fixed lines.
const fs=require('node:fs');
const engine=require('../game_odds_engine');
const parlay=require('../game_parlay');
const input=process.argv[2]||'data/game_picks_backtest.json';
const {records}=JSON.parse(fs.readFileSync(input,'utf8'));
const outcomes={ML:[],ATS:[],TOTAL:[],parlay:[]};
const failures=[];
for(const row of records){
 if(!row.game_id||!row.home||!row.away||!Number.isSafeInteger(row.actual_home)||!Number.isSafeInteger(row.actual_away))continue;
 const prior=records.filter(p=>p.season<row.season||p.season===row.season&&p.week<row.week);
 if(prior.length<40)continue;
 if(prior.some(p=>p.game_id===row.game_id))throw Error('Target game in historical residuals');
 try{
  const prepared=engine.nflGame({game_id:row.game_id,home:row.home,away:row.away,projected_home_points:row.projected_home,
   projected_away_points:row.projected_away,model_inputs:{home:{games:Math.max(2,row.week-1)},away:{games:Math.max(2,row.week-1)}}},
   {records:prior},{season:row.season,week:row.week});
  const result=engine.simulate(prepared,{},100000,6472026,{captureJointScores:true});
  const games=[{id:row.game_id,result}];
  const choices=[
   {market:'ML',side:'home'},{market:'ML',side:'away'},
   {market:'ATS',side:'home',line:-3.5},{market:'ATS',side:'away',line:3.5},
   {market:'TOTAL',side:'over',line:44.5},{market:'TOTAL',side:'under',line:44.5}
  ].map(leg=>({...leg,gameId:row.game_id}));
  const score=leg=>parlay.gradeLeg(leg,row.actual_home,row.actual_away);
  for(const market of ['ML','ATS','TOTAL']){
   const selections=choices.filter(l=>l.market===market).map(l=>({l,p:parlay.evaluate(games,[l]).allWin}));
   const {l,p}=selections.sort((a,b)=>b.p-a.p)[0];
   outcomes[market].push({p,result:score(l)});
  }
  const {best}=parlay.generate(games,choices,{size:2,mode:'same'});
  if(best){
   const legs=best.legs.map(score);
   outcomes.parlay.push({p:best.allWin,result:legs.includes(-1)?-1:legs.includes(0)?0:1});
  }
 }catch(error){failures.push({game:row.game_id,reason:error.message});}
}
function summarize(rows){
 const n=rows.length, wins=rows.filter(r=>r.result===1).length, pushes=rows.filter(r=>r.result===0).length;
 const bins=Array.from({length:10},()=>({count:0,predicted:0,observed:0}));
 for(const row of rows){const b=bins[Math.min(9,Math.floor(10*row.p))];b.count++;b.predicted+=row.p;b.observed+=Number(row.result===1);}
 return {n,wins,pushes,losses:n-wins-pushes,meanPredicted:n?rows.reduce((s,r)=>s+r.p,0)/n:null,
  brier:n?rows.reduce((s,r)=>s+(r.p-Number(r.result===1))**2,0)/n:null,
  calibration:bins.filter(b=>b.count).map(b=>({count:b.count,predicted:b.predicted/b.count,observed:b.observed/b.count}))};
}
console.log(JSON.stringify({status:'RETROSPECTIVE_UNPRICED_DIAGNOSTIC',fixedLines:{homeSpread:-3.5,total:44.5},sourceGames:records.length,
 markets:Object.fromEntries(Object.entries(outcomes).map(([name,rows])=>[name,summarize(rows)])),failures,
 limitations:['Fixed research lines and unpriced picks. No historical offers or realized payout estimates.',
  'Prior-week score errors and archived forecasts. Original exact pregame capture timestamps and availability snapshots are unavailable.',
  'Same-game two-leg tickets only in this replay. No independent holdout or calibration claim.']},null,2));
if(outcomes.ML.length<30)process.exitCode=1;
