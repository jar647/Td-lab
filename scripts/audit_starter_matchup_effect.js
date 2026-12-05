'use strict';
// Isolate the opponent allowance lever, holding starter minutes and production fixed.
// The frozen boxes only carry G/F/C, so never infer historical PG/SG/SF/PF.
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const engine=require('../nba_possession_engine'),starter=require('./challenger_starter_average');
const matchup=require('../nba_matchup_discovery');
const FIELDS={points:'PTS',rebounds:'REB',assists:'AST'};
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const count=(p,k)=>{const v=p.stats?.[FIELDS[k]];return v!==null&&v!==undefined&&String(v).trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;};
function minutes(p){if(p.didNotPlay)return 0;const raw=p.stats?.MIN;if(raw==null||String(raw).trim()==='')return null;const a=String(raw).split(':').map(Number);const v=a.length===2?a[0]+a[1]/60:a[0];return Number.isFinite(v)&&v>=0?v:null;}
const pos=p=>['G','F','C'].includes(p.position)?p.position:null;
function allowanceSample(g,defender,position,market){
 const attacker=g.home===defender?g.away:g.home;
 const active=(g.players||[]).filter(p=>p.team===attacker&&minutes(p)>0);
 if(!active.length||active.some(p=>!pos(p)))return null;
 const rows=active.filter(p=>pos(p)===position);
 if(!rows.length||rows.some(p=>count(p,market)===null))return null;
 const exposure=rows.reduce((s,p)=>s+minutes(p),0);
 return exposure>0&&g.poss>0?rows.reduce((s,p)=>s+count(p,market),0)*4800/(exposure*g.poss):null;
}
function baseline(history,id,team,market,projectedMinutes){
 const rows=history.flatMap(g=>(g.players||[]).filter(p=>String(p.id)===id&&p.team===team&&minutes(p)>0&&count(p,market)!==null));
 const starts=rows.filter(p=>p.starter===true),used=(starts.length>=5?starts:rows).slice(0,10);
 if(used.length<5)return null;
 const rate=rs=>rs.reduce((s,p)=>s+count(p,market),0)/rs.reduce((s,p)=>s+minutes(p),0);
 const v=projectedMinutes*(used.length>=6?.7*rate(used)+.3*rate(used.slice(0,5)):rate(used));
 return {v,position:pos(rows[0]||{}),basis:starts.length>=5?'starts':'appearances',n:used.length};
}
function metrics(rows,field){const a=rows.map(r=>r[field]-r.actual);return {n:a.length,bias:mean(a),mae:mean(a.map(Math.abs)),rmse:a.length?Math.sqrt(mean(a.map(v=>v*v))):null};}
function compare(feed){
 const records=engine.records(feed,Date.parse(feed.generated_at)),targets=records.slice(0,64),rows=[],excluded={missingActual:0,history:0,position:0,defense:0};
 for(const g of targets){
  const cutoff=Date.parse(g.date)-4*3600000,history=records.filter(x=>Date.parse(x.date)<=cutoff);
  const picks=starter.predictGame(g,feed.games).filter(r=>r.projected_role==='starter');
  for(const p of picks){
   const actual=g.players.find(r=>String(r.id)===p.player_id&&r.team===p.team);
   if(!actual||!(minutes(actual)>0)){excluded.missingActual++;continue;}
   const opponent=g.home===p.team?g.away:g.home;
   for(const market of Object.keys(FIELDS)){
    const value=count(actual,market),base=baseline(history,p.player_id,p.team,market,p.projected_minutes);
    if(value===null||!base){excluded.history++;continue;}
    if(!base.position){excluded.position++;continue;}
    const samples=history.filter(x=>[x.home,x.away].includes(opponent)).slice(0,10).map(x=>allowanceSample(x,opponent,base.position,market)).filter(Number.isFinite);
    const league=history.flatMap(x=>[x.home,x.away].map(t=>allowanceSample(x,t,base.position,market))).filter(Number.isFinite);
    const reference=mean(league),allowed=mean(samples);
    if(samples.length<5||league.length<30||!(reference>0)){excluded.defense++;continue;}
    const shrunk=reference+(allowed-reference)*samples.length/(samples.length+8);
    const estimate=matchup.matchupProjection(base.v,shrunk,reference);
    rows.push({game:g.id,player:p.player_id,position:base.position,market,actual:value,baseline:base.v,adjusted:estimate.projected,allowanceRatio:shrunk/reference,rawAllowance:allowed,reference,minutes:p.projected_minutes,historyBasis:base.basis});
   }
  }
 }
 const summary={};
 for(const market of Object.keys(FIELDS)){
  const r=rows.filter(x=>x.market===market);
  const measure=rs=>({baseline:metrics(rs,'baseline'),adjusted:metrics(rs,'adjusted')});
  summary[market]={all:measure(r),favorable:measure(r.filter(x=>x.allowanceRatio>1)),unfavorable:measure(r.filter(x=>x.allowanceRatio<1)),byPosition:Object.fromEntries(['G','F','C'].map(p=>[p,measure(r.filter(x=>x.position===p))]))};
 }
 return {status:'DEVELOPMENT_ONLY',games:targets.length,scope:'pregame projected starters, observed positive minutes; G/F/C only',excluded,summary,rows};
}
function selfTest(){
 const game={home:'A',away:'B',poss:100,players:[{team:'B',position:'G',starter:true,stats:{MIN:24,AST:4}},{team:'B',position:'G',stats:{MIN:24,AST:6}},{team:'B',position:'C',stats:{MIN:30,AST:2}}]};
 assert.equal(allowanceSample(game,'A','G','assists'),10);
 assert.equal(allowanceSample({...game,players:[...game.players,{team:'B',stats:{MIN:1}}]},'A','G','assists'),null);
 assert.equal(matchup.matchupProjection(8,10,8).projected,8.5);
 assert.equal(matchup.matchupProjection(8,6,8).projected,7.5);
 assert.equal(minutes({stats:{MIN:'34:30'}}),34.5);
 console.log('5 matchup isolation fixtures passed');
}
if(require.main===module){selfTest();if(process.argv.includes('--self-test'))process.exit(0);const bytes=fs.readFileSync(process.argv[2]);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),'2b6a277ababe7418f3c5e93b345619a6aa85c5b8cce925b8f8d1b3d5a61af338');const {rows,...summary}=compare(JSON.parse(bytes));assert(rows.length>0);fs.writeFileSync(process.argv[3],JSON.stringify({rows,...summary},null,2));console.log(JSON.stringify(summary,null,2));}
module.exports={compare,baseline,allowanceSample};
