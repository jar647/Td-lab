'use strict';
const fs=require('node:fs');
const engine=require('../nba_possession_engine');
const {games}=JSON.parse(fs.readFileSync('/tmp/prop-shop-nba-archive.json','utf8'));
const sorted=games.sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||String(a.id).localeCompare(String(b.id)));
const fields={minutes:'MIN',points:'PTS',rebounds:'REB',assists:'AST'};
const num=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
const usable=p=>p&&!p.didNotPlay&&num(p.stats?.MIN)>0&&Object.values(fields).every(k=>num(p.stats?.[k])!==null);
const mean=xs=>xs.length?xs.reduce((s,v)=>s+v,0)/xs.length:null;
const rows=[],gameRows=[],failures=[],coverage=[];
const draws=1000,seed=6472026;
const selected=[];
for(const season of new Set(sorted.map(g=>g.season))){
 const gs=sorted.filter(g=>g.season===season);
 for(let i=0;i<16;i++)selected.push(gs[Math.floor((.30+.69*i/15)*gs.length)]);
}
for(const g of selected){
 const tip=Date.parse(g.date),cutoff=tip-4*3600000;
 const prior=sorted.filter(x=>x.season===g.season&&Date.parse(x.date)<cutoff&&Date.parse(x.date)>=tip-90*86400000).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 const target={id:g.id,date:g.date,home:g.home,away:g.away,season_type:2,status:'STATUS_SCHEDULED'};
 try{
  if(prior.some(x=>x.id===g.id||Date.parse(x.date)>=cutoff))throw Error('Target leakage');
  const model=engine.build(target,{games:prior},{injuries:[]},{},tip-1,{historical:true});
  const forecast=engine.draws(model,draws,seed);
  const h=mean(forecast.home),a=mean(forecast.away),p=mean(forecast.home.map((v,i)=>Number(v>forecast.away[i])));
  if(![h,a,p].every(Number.isFinite))throw Error('Nonfinite forecast');
  const league=prior.flatMap(x=>[x.official_home_score,x.official_away_score]);
  const teamScores=team=>prior.filter(x=>x.home===team||x.away===team).slice(0,12).map(x=>x.home===team?[x.official_home_score,x.official_away_score]:[x.official_away_score,x.official_home_score]);
  const ht=teamScores(g.home),at=teamScores(g.away);
  const bh=mean([mean(ht.map(x=>x[0])),mean(at.map(x=>x[1]))])+1.25,ba=mean([mean(at.map(x=>x[0])),mean(ht.map(x=>x[1]))])-1.25;
  if(![bh,ba].every(Number.isFinite)||!league.length||!ht.length||!at.length)throw Error('Insufficient game baseline history');
  const am=g.official_home_score-g.official_away_score,st=g.official_home_score+g.official_away_score;
  gameRows.push({id:g.id,season:g.season,margin:h-a-am,total:h+a-st,baselineMargin:bh-ba-am,baselineTotal:bh+ba-st,brier:(p-Number(am>0))**2,homeProbability:p,homeWon:Number(am>0)});
  const projections=new Map(forecast.players.map(p=>[p.team+':'+p.id,p]));
  const starters=g.players.filter(p=>p.starter&&usable(p));
  let covered=0,paired=0;
  for(const player of starters){
   const projected=projections.get(player.team+':'+player.id);
   if(!projected)continue;
   covered++;
   const history=prior.flatMap(x=>x.players.filter(q=>q.id===player.id&&q.team===player.team&&usable(q))).slice(0,5);
   if(history.length<3)continue;
   const record={game:g.id,season:g.season,player:player.id};
   for(const [key,field] of Object.entries(fields)){
    if(!Number.isFinite(projected[key]))throw Error('Nonfinite player mean');
    record[key]=projected[key]-num(player.stats[field]);
    record['baseline_'+key]=mean(history.map(q=>num(q.stats[field])))-num(player.stats[field]);
   }
   rows.push(record);paired++;
  }
  coverage.push({game:g.id,season:g.season,actualStarters:starters.length,covered,paired});
 }catch(e){failures.push({game:g.id,season:g.season,reason:String(e.message||e)})}
}
const stats=(xs,k)=>({n:xs.length,bias:mean(xs.map(x=>x[k])),mae:mean(xs.map(x=>Math.abs(x[k]))),rmse:xs.length?Math.sqrt(mean(xs.map(x=>x[k]**2))):null});
const summarize=xs=>Object.fromEntries(Object.keys(fields).map(k=>[k,{engine:stats(xs,k),prior5:stats(xs,'baseline_'+k)}]));
const report={requested:selected.length,successful:gameRows.length,draws,playerPairs:rows.length,coverage,failures,player:summarize(rows),bySeason:Object.fromEntries([...new Set(sorted.map(g=>g.season))].map(s=>[s,summarize(rows.filter(r=>r.season===s))])),game:{margin:stats(gameRows,'margin'),total:stats(gameRows,'total'),baselineMargin:stats(gameRows,'baselineMargin'),baselineTotal:stats(gameRows,'baselineTotal'),brier:mean(gameRows.map(r=>r.brier))},limitations:['Retrospective exploratory stratified sample; not holdout','Actual starter labels used only for grading, not selection; conditional paired player coverage reported','Historical availability unknown; four-hour completion proxy','No historical market lines; no price-based validation','1000 research draws','Simple prior-score comparator, not the production score baseline']};
fs.writeFileSync('research_lab/local/nba_player_archive_replay.json',JSON.stringify({...report,rows,gameRows},null,2));
console.log(JSON.stringify({...report,coverage:undefined,failures:failures.slice(0,20)},null,2));
if(gameRows.length<.90*selected.length||rows.length<.65*10*selected.length)process.exitCode=1;
