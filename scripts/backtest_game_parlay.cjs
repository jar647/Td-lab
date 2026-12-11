'use strict';
// Retrospective, unpriced diagnostic with fixed lines and prior-only features.
const fs=require('node:fs');
const engine=require('../game_odds_engine');
const parlay=require('../game_parlay');
const nba=process.argv[2]==='--nba';
if(nba&&!process.argv[3])throw Error('Pass the audited NBA archive JSON with official scores');
const input=process.argv[nba?3:2]||'data/game_picks_backtest.json';
const maxNBA=Number(process.argv[4]||8);
if(nba&&(!Number.isSafeInteger(maxNBA)||maxNBA<1))throw Error('Positive NBA sample size required');
const source=JSON.parse(fs.readFileSync(input,'utf8'));
const all=nba?source.games:source.records;
const spread=nba?-4.5:-3.5,total=nba?224.5:44.5;
const outcomes={ML:[],ATS:[],TOTAL:[],parlay:[]};
const failures=[];
const targets=nba?all.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2).slice()
 .sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)||String(a.id).localeCompare(String(b.id))).slice(0,maxNBA):all;
for(const row of targets){
 const id=String(nba?row.id:row.game_id);
 if(!row.home||!row.away)continue;
 let prepared, home, away;
 try{
  if(nba){
   const tip=Date.parse(row.date), cutoff=tip-4*3600000;
   const history=all.filter(g=>g.status==='STATUS_FINAL'&&Date.parse(g.date)<=cutoff&&Date.parse(g.date)>tip-90*86400000);
   if(!Number.isFinite(tip)||history.some(g=>String(g.id)===id))throw Error('Invalid NBA pregame feature window');
   const game={id,date:row.date,home:row.home,away:row.away,season_type:2,status:'STATUS_SCHEDULED'};
   prepared=engine.nbaGame(game,{games:history},{injuries:{injuries:[]},rosters:{},now:tip-1, historical:true,integrateStrength:true});
   if(!prepared.possessionModel||!prepared.possessionModel.strengthAnchor)throw Error('Historical NBA possession and strength model unavailable');
   home=row.official_home_score;
   away=row.official_away_score;
  }else{
   const prior=all.filter(p=>p.season<row.season||p.season===row.season&&p.week<row.week);
   if(prior.length<40)continue;
   if(prior.some(p=>String(p.game_id)===id))throw Error('Target game in historical residuals');
   prepared=engine.nflGame({game_id:id,home:row.home,away:row.away,projected_home_points:row.projected_home,
    projected_away_points:row.projected_away,model_inputs:{home:{games:Math.max(2,row.week-1)},away:{games:Math.max(2,row.week-1)}}},
    {records:prior},{season:row.season,week:row.week});
   home=row.actual_home;away=row.actual_away;
  }
  if(!Number.isSafeInteger(home)||!Number.isSafeInteger(away))throw Error('Verified final score missing');
  const result=engine.simulate(prepared,{},100000,6472026,{captureJointScores:true});
  const games=[{id,result}];
  const choices=[
   {market:'ML',side:'home'},{market:'ML',side:'away'},
   {market:'ATS',side:'home',line:spread},{market:'ATS',side:'away',line:-spread},
   {market:'TOTAL',side:'over',line:total},{market:'TOTAL',side:'under',line:total}
  ].map(leg=>({...leg,gameId:id}));
  const score=leg=>parlay.gradeLeg(leg,home,away);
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
 }catch(error){failures.push({game:id,reason:error.message});}
}
function summarize(rows){
 const n=rows.length, wins=rows.filter(r=>r.result===1).length, pushes=rows.filter(r=>r.result===0).length;
 const bins=Array.from({length:10},()=>({count:0,predicted:0,observed:0}));
 for(const row of rows){const b=bins[Math.min(9,Math.floor(10*row.p))];b.count++;b.predicted+=row.p;b.observed+=Number(row.result===1);}
 return {n,wins,pushes,losses:n-wins-pushes,meanPredicted:n?rows.reduce((s,r)=>s+r.p,0)/n:null,
  brier:n?rows.reduce((s,r)=>s+(r.p-Number(r.result===1))**2,0)/n:null,
  calibration:bins.filter(b=>b.count).map(b=>({count:b.count,predicted:b.predicted/b.count,observed:b.observed/b.count}))};
}
console.log(JSON.stringify({status:'RETROSPECTIVE_UNPRICED_DIAGNOSTIC',sport:nba?'NBA':'NFL',fixedLines:{homeSpread:spread,total},sourceGames:all.length,targetGames:targets.length,
 markets:Object.fromEntries(Object.entries(outcomes).map(([name,rows])=>[name,summarize(rows)])),failures,
 limitations:['Fixed research lines and unpriced picks. No historical offers or realized payout estimates.',
  nba?'Earlier finished box scores only. Historical pregame injuries and confirmed lineups are unavailable.':'Prior-week score errors and archived forecasts. Exact original capture timestamps and availability snapshots are unavailable.',
  'Same-game two-leg tickets only in this replay. No independent holdout or calibration claim.']},null,2));
if(outcomes.ML.length<(nba?maxNBA:30))process.exitCode=1;
