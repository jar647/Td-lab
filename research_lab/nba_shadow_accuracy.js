'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const engine=require('../nba_possession_engine');
const odds=require('../game_odds_engine');
const shadow=require('./nba_shadow_adapter');
const {games}=JSON.parse(fs.readFileSync('/tmp/prop-shop-nba-archive.json','utf8'));
const reference=JSON.parse(fs.readFileSync('research_lab/local/nba_player_archive_replay_pace-validation.json','utf8'));
const ids=reference.paceGames.map(x=>String(x.game));
assert.equal(new Set(ids).size,ids.length);
const byId=new Map(games.map(g=>[String(g.id),g]));
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const rows=[],markets=[],players=[],failures=[];
const n=1000,seed=6472026;
for(const id of ids){
 try{
  const g=byId.get(id),tip=Date.parse(g.date),cutoff=tip-4*3600000;
  const prior=games.filter(x=>x.season===g.season&&Date.parse(x.date)<cutoff&&Date.parse(x.date)>=tip-90*86400000).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
  assert.ok(prior.every(x=>String(x.id)!==id&&Date.parse(x.date)<cutoff));
  const target={id,date:g.date,home:g.home,away:g.away,season_type:2,status:'STATUS_SCHEDULED'};
  const feed={games:prior};
  const base=odds.nbaGame(target,feed,{historical:true,injuries:{injuries:[]},rosters:{},now:tip-1});
  assert.ok(base.possessionModel&&!base.rotationFallback);
  const sig=shadow.rotationSignature(base.possessionModel);
  const adjusted=shadow.prepare(target,feed,engine,base.possessionModel,tip-1);
  assert.equal(shadow.rotationSignature(adjusted.model),sig);
  const a=engine.draws(base.possessionModel,n,seed,{collectPlayerOutcomes:true});
  const b=engine.draws(adjusted.model,n,seed,{collectPlayerOutcomes:true});
  const actualMargin=g.official_home_score-g.official_away_score,actualTotal=g.official_home_score+g.official_away_score;
  const row={game:id,season:g.season,paceChange:adjusted.diagnostics.paceChange,controlMargin:mean(a.home)-mean(a.away)-actualMargin,candidateMargin:mean(b.home)-mean(b.away)-actualMargin,controlTotal:mean(a.home)+mean(a.away)-actualTotal,candidateTotal:mean(b.home)+mean(b.away)-actualTotal};
  const m=[];
  for(const [market,lines,fn,actual] of [['moneyline',[0],(h,a)=>h-a,actualMargin],['spread',[-12,-6,0,6,12],(h,a)=>h-a,actualMargin],['total',[200,215,230,245,260],(h,a)=>h+a,actualTotal],['homeTotal',[95,105,115,125,135],h=>h,g.official_home_score],['awayTotal',[95,105,115,125,135],(h,a)=>a,g.official_away_score]])for(const line of lines){
   const threshold=market==='moneyline'?0:line+.5;
   const prob=f=>(f.home.reduce((s,h,i)=>s+Number(fn(h,f.away[i])>threshold),0)+.5)/(n+1);
   m.push({game:id,season:g.season,market,line,outcome:Number(actual>threshold),control:prob(a),candidate:prob(b)});
  }
  const pa=new Map(a.players.map(x=>[x.team+':'+x.id,x])),pb=new Map(b.players.map(x=>[x.team+':'+x.id,x])),local=[];
  for(const p of g.players.filter(p=>p.starter&&!p.didNotPlay&&Number(p.stats?.MIN)>0)){
   const key=p.team+':'+p.id,x=pa.get(key),y=pb.get(key);
   if(!x||!y)continue;
   const r={game:id,season:g.season,player:p.id};
   for(const [k,v] of Object.entries({minutes:'MIN',points:'PTS',rebounds:'REB',assists:'AST'})){
    const actual=Number(p.stats[v]);
    assert.ok([actual,x[k],y[k]].every(Number.isFinite));
    r['control_'+k]=x[k]-actual;r['candidate_'+k]=y[k]-actual;
   }
   local.push(r);
  }
  rows.push(row);markets.push(...m);players.push(...local);
 }catch(e){failures.push({game:id,reason:String(e.message||e)});}
}
const report={requested:ids.length,successful:rows.length,rows,markets,players,failures,limitations:['Reuses previously inspected pace-confirmation target games; evaluates integration change, not independent holdout','Historical model lacks verified historical injuries and lineups; no production recommendations changed','1000 research trials; compare existing rotation path against shadow adapter with identical game inputs and seed']};
fs.writeFileSync('research_lab/local/nba_shadow_accuracy.json',JSON.stringify(report));
console.log(JSON.stringify({requested:ids.length,successful:rows.length,players:players.length,markets:markets.length,failures:failures.slice(0,20)},null,2));
if(rows.length<.90*ids.length||players.length<2500||markets.length!==21*rows.length)process.exitCode=1;
