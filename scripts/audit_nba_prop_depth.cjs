/* Paired walk-forward prop projection diagnostic; no target-game inputs. */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),engine=require('../nba_possession_engine');
const HOUR=3600000,markets={points:['PTS'],rebounds:['REB'],assists:['AST'],pr:['PTS','REB'],pa:['PTS','AST'],ra:['REB','AST'],pra:['PTS','REB','AST']};
const fields={PTS:'points',REB:'rebounds',AST:'assists'};
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const minutes=p=>{const v=String(p?.stats?.MIN??'').split(':').map(Number);return v[0]+(v[1]||0)/60;};
const stat=(p,k)=>{const v=p?.stats?.[k];return v==null||String(v).trim()===''?NaN:Number(v);};
function audit(feed,{limit=24,runs=1000}={}){
 const finals=feed.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&Number.isFinite(Date.parse(g.date))).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
 const targets=finals.slice(-limit),rows=[],failures=[];let modeled=0,dnp=0;
 for(const actual of targets){
  const now=Date.parse(actual.date)-2*HOUR,stamp=new Date(now).toISOString();
  const earlier=finals.filter(g=>Date.parse(g.date)+4*HOUR<=now);
  const game={id:actual.id,date:actual.date,home:actual.home,away:actual.away,status:'STATUS_SCHEDULED',season_type:2};
  const safe={games:earlier,generated_at:stamp};
  assert(earlier.every(g=>Date.parse(g.date)+4*HOUR<=now&&String(g.id)!==String(game.id)));
  try{
   const common={historical:true};
   const base=engine.draws(engine.build(game,safe,{injuries:[]},{},now,common),runs,6472026);
   const prop=engine.draws(engine.build(game,safe,{injuries:[]},{},now,{...common,propRecentRates:true}),runs,6472026,{collectPlayerOutcomes:true,playerWorkloadVariation:true});
   modeled++;
   const baseline=new Map(base.players.map(p=>[String(p.id),p]));
   for(const p of prop.players){
    const b=baseline.get(String(p.id));if(!b||b.team!==p.team)continue;
    const observed=actual.players?.find(x=>String(x.id)===String(p.id)&&x.team===p.team);
    if(!observed||observed.didNotPlay||!(minutes(observed)>0)){dnp++;continue;}
    const prior=earlier.slice().reverse().flatMap(g=>(g.players||[]).filter(x=>String(x.id)===String(p.id)&&x.team===p.team&&!x.didNotPlay&&minutes(x)>0)).slice(0,5);
    if(prior.length<3)continue;
    for(const [market,keys] of Object.entries(markets)){
     const values=keys.map(k=>stat(observed,k)),previous=prior.map(x=>keys.map(k=>stat(x,k))).filter(xs=>xs.every(Number.isFinite)).map(xs=>xs.reduce((a,b)=>a+b,0));
     const ks=keys.map(k=>fields[k]),ps=ks.map(k=>p[k]),bs=ks.map(k=>b[k]);
     if(!values.every(Number.isFinite)||previous.length<3||!ps.every(Number.isFinite)||!bs.every(Number.isFinite))continue;
     const truth=values.reduce((a,b)=>a+b,0),projection=ps.reduce((a,b)=>a+b,0),baseProjection=bs.reduce((a,b)=>a+b,0);
     const samples=prop.playerOutcomes?.[p.id];
     if(!ks.every(k=>Array.isArray(samples?.[k])&&samples[k].length===runs))continue;
     const recent=mean(previous),line=Math.floor(recent)+.5;
     let wins=0;for(let i=0;i<runs;i++)if(ks.reduce((s,k)=>s+samples[k][i],0)>line)wins++;
     rows.push({market,actual:truth,projection,baseProjection,recent,frequency:wins/runs,hit:Number(truth>line)});
    }
   }
  }catch(e){failures.push({gameId:String(game.id),reason:e.message});}
 }
 const metrics={};for(const market of Object.keys(markets)){
  const xs=rows.filter(r=>r.market===market);
  metrics[market]={observations:xs.length,propMAE:mean(xs.map(r=>Math.abs(r.projection-r.actual))),baseMAE:mean(xs.map(r=>Math.abs(r.baseProjection-r.actual))),recentMAE:mean(xs.map(r=>Math.abs(r.recent-r.actual))),propBias:mean(xs.map(r=>r.projection-r.actual)),syntheticLineBrier:mean(xs.map(r=>(r.frequency-r.hit)**2)),meanFrequency:mean(xs.map(r=>r.frequency)),observedClearRate:mean(xs.map(r=>r.hit))};
 }
 return {targetGames:targets.length,modeledGames:modeled,activeMarketObservations:rows.length,ungradedInactivePlayers:dnp,runs,metrics,failures,validatedForBetting:false,limitations:'Retrospective paired diagnostic; historical availability and tracking unavailable. Tests historical role/rate and workload path only; not live selection, price edge, or teammate absence accuracy. Synthetic lines are not book quotes.'};
}
if(require.main===module){
 const feed=JSON.parse(fs.readFileSync(require('node:path').join(__dirname,'../data/nba_games.json'),'utf8')),report=audit(feed);
 console.log(JSON.stringify(report,null,2));
 assert(report.modeledGames>0&&report.activeMarketObservations>0,'No usable prior-only prop observations; audit cannot certify coverage.');
}
module.exports={audit};
