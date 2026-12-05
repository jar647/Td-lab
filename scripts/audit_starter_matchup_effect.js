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
// Earlier opposing player performance relative to their own pregame rates.
// Actual minutes are used ONLY for completed historical defensive observations,
// not for the forecast target. This separates opponent effect from opponent talent.
function residualSample(g,defender,position,market,records,cache){
 const key=[g.id,defender,position,market].join('|');
 if(cache.has(key))return cache.get(key);
 const attacker=g.home===defender?g.away:g.home,earlier=records.filter(x=>Date.parse(x.date)+4*3600000<=Date.parse(g.date));
 const active=(g.players||[]).filter(p=>p.team===attacker&&pos(p)===position&&minutes(p)>0);
 let expected=0,observed=0,covered=0,total=0;
 for(const p of active){
  const m=minutes(p),v=count(p,market);total+=m;
  if(v===null)continue;
  const e=baseline(earlier,String(p.id),attacker,market,m);
  if(!e)continue;
  covered+=m;expected+=e.v;observed+=v;
 }
 const sample=total>0&&covered/total>=.70&&expected>0?{observed,expected,covered}:null;
 cache.set(key,sample);return sample;
}
function residualProjection(base,opponent,position,market,history,records,cache){
 const samples=history.filter(g=>[g.home,g.away].includes(opponent)).slice(0,10).map(g=>residualSample(g,opponent,position,market,records,cache)).filter(Boolean);
 if(samples.length<5)return null;
 const observed=samples.reduce((n,x)=>n+x.observed,0),expected=samples.reduce((n,x)=>n+x.expected,0);
 if(!(expected>0))return null;
 const raw=observed/expected,shrunk=1+(raw-1)*samples.length/(samples.length+8);
 return {...matchup.matchupProjection(base,shrunk,1),samples:samples.length,rawRatio:raw};
}
// Opportunity volume is measured from completed team boxes, not invented
// tracking chances. Use the same minutes baseline across all comparisons.
function eventSupply(g,team,market){
 const own=g.home===team?g.h:g.a,opp=g.home===team?g.a:g.h;
 if(!own||!opp||!(g.duration>0))return null;
 const missed=b=>b.fga-b.fgm+.5*(b.fta-b.ftm);
 const volume=market==='points'?g.poss*g.duration/48:market==='assists'?own.fgm:missed(own)+missed(opp);
 return Number.isFinite(volume)&&volume>0?volume*48/g.duration:null;
}
function supplyProjection(base,history,team,opponent,market){
 const home=history.filter(g=>[g.home,g.away].includes(team)).slice(0,10).map(g=>eventSupply(g,team,market)).filter(Number.isFinite);
 const allowed=history.filter(g=>[g.home,g.away].includes(opponent)).slice(0,10).map(g=>eventSupply(g,g.home===opponent?g.away:g.home,market)).filter(Number.isFinite);
 if(home.length<5||allowed.length<5)return null;
 const own=mean(home),against=mean(allowed);
 const weight=.5*allowed.length/(allowed.length+8),ratio=1+weight*(against/own-1);
 return {projected:base*Math.max(.9,Math.min(1.1,ratio)),own,against,ratio,ownGames:home.length,opponentGames:allowed.length};
}
// Separate individual opportunity share from expected team event volume.
// Box-score exposure proxy, not on-court tracking or actual potential assists.
// Forecast uses only completed earlier games and the same starter-minute plan.
function playerOpportunityProjection(history,id,team,opponent,market,planned){
 const teamGames=history.filter(g=>[g.home,g.away].includes(team));
 const rows=teamGames.flatMap(g=>(g.players||[]).filter(p=>String(p.id)===id&&p.team===team&&minutes(p)>0&&count(p,market)!==null).map(p=>({g,p})));
 const starts=rows.filter(x=>x.p.starter===true),used=(starts.length>=5?starts:rows).slice(0,10);
 const rate=rs=>{
  let n=0,d=0;
  for(const {g,p} of rs){
   const own=g.home===team?g.h:g.a,opp=g.home===team?g.a:g.h;
   const fg=String(p.stats?.FG||'').split('-').map(Number);
   const made=fg.length===2&&fg.every(Number.isFinite)?fg[0]:null;
   const m=minutes(p),v=count(p,market);
   const available=market==='assists'?(made===null?null:Math.max(0,own.fgm-made)*m/g.duration):eventSupply(g,team,market)*m/48;
   if(!(available>0)||v===null)continue;
   n+=v;d+=available;
  }
  return d>0?n/d:null;
 };
 if(used.length<5)return null;
 const long=rate(used),recent=rate(used.slice(0,5));
 if(!Number.isFinite(long)||!Number.isFinite(recent))return null;
 const share=used.length>=6?.7*long+.3*recent:long;
 const own=teamGames.slice(0,10).map(g=>eventSupply(g,team,market)).filter(Number.isFinite);
 const allowed=history.filter(g=>[g.home,g.away].includes(opponent)).slice(0,10).map(g=>eventSupply(g,g.home===opponent?g.away:g.home,market)).filter(Number.isFinite);
 if(own.length<5||allowed.length<5)return null;
 const supply=mean(own),defense=mean(allowed),expected=supply+.35*(defense-supply);
 const ownMade=market==='assists'?mean(used.map(({p})=>{const fg=String(p.stats?.FG||'').split('-').map(Number);return fg.length===2&&fg.every(Number.isFinite)?fg[0]*48/minutes(p):null;}).filter(Number.isFinite)):0;
 if(!Number.isFinite(ownMade))return null;
 const exposure=market==='assists'?Math.max(0,expected-ownMade*planned/48)*planned/48:expected*planned/48;
 return {projected:share*exposure,share,expected,exposure,basis:starts.length>=5?'starts':'appearances'};
}
function metrics(rows,field){const a=rows.map(r=>r[field]-r.actual);return {n:a.length,bias:mean(a),mae:mean(a.map(Math.abs)),rmse:a.length?Math.sqrt(mean(a.map(v=>v*v))):null};}
function compare(feed,options={}){
 const records=engine.records(feed,Date.parse(feed.generated_at)),targets=options.targetIds?records.filter(g=>options.targetIds.has(String(g.id))):records.slice(0,64),rows=[],cache=new Map(),excluded={missingActual:0,history:0,position:0,defense:0,residualDefense:0};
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
    const residual=residualProjection(base.v,opponent,base.position,market,history,records,cache);
    if(!residual)excluded.residualDefense++;
    const supply=supplyProjection(base.v,history,p.team,opponent,market);
    const opportunity=playerOpportunityProjection(history,p.player_id,p.team,opponent,market,p.projected_minutes);
    rows.push({opportunity:opportunity?.projected??null,opportunityShare:opportunity?.share??null,opportunityVolume:opportunity?.expected??null,supply:supply?.projected??null,supplyRatio:supply?.ratio??null,supplyOwn:supply?.own??null,supplyAllowed:supply?.against??null,residual:residual?.projected??null,residualRatio:residual?.ratio??null,residualGames:residual?.samples??0,game:g.id,player:p.player_id,position:base.position,market,actual:value,baseline:base.v,adjusted:estimate.projected,allowanceRatio:shrunk/reference,rawAllowance:allowed,reference,minutes:p.projected_minutes,historyBasis:base.basis});
   }
  }
 }
 const summary={};
 const exceed=rs=>({n:rs.length,aboveBaseline:rs.length?rs.filter(x=>x.actual>x.baseline).length/rs.length:null,meanResidual:mean(rs.map(x=>x.actual-x.baseline))});
 for(const market of Object.keys(FIELDS)){
  const r=rows.filter(x=>x.market===market);
  const measure=rs=>({baseline:metrics(rs,'baseline'),adjusted:metrics(rs,'adjusted')});
  const residualRows=r.filter(x=>Number.isFinite(x.residual));
  const supplyRows=r.filter(x=>Number.isFinite(x.supply));
  const opportunityRows=r.filter(x=>Number.isFinite(x.opportunity));
  summary[market]={opportunityPaired:{baseline:metrics(opportunityRows,'baseline'),opportunity:metrics(opportunityRows,'opportunity')},directionalEvidence:{rawFavorable:exceed(r.filter(x=>x.allowanceRatio>1)),rawUnfavorable:exceed(r.filter(x=>x.allowanceRatio<1)),residualFavorable:exceed(residualRows.filter(x=>x.residualRatio>1)),residualUnfavorable:exceed(residualRows.filter(x=>x.residualRatio<1)),supplyFavorable:exceed(supplyRows.filter(x=>x.supplyRatio>1)),supplyUnfavorable:exceed(supplyRows.filter(x=>x.supplyRatio<1))},supplyPaired:{baseline:metrics(supplyRows,'baseline'),supply:metrics(supplyRows,'supply'),favorable:{baseline:metrics(supplyRows.filter(x=>x.supplyRatio>1),'baseline'),supply:metrics(supplyRows.filter(x=>x.supplyRatio>1),'supply')}},residualPaired:{baseline:metrics(residualRows,'baseline'),raw:metrics(residualRows,'adjusted'),residual:metrics(residualRows,'residual'),favorable:{baseline:metrics(residualRows.filter(x=>x.residualRatio>1),'baseline'),residual:metrics(residualRows.filter(x=>x.residualRatio>1),'residual')}},all:measure(r),favorable:measure(r.filter(x=>x.allowanceRatio>1)),unfavorable:measure(r.filter(x=>x.allowanceRatio<1)),byPosition:Object.fromEntries(['G','F','C'].map(p=>[p,measure(r.filter(x=>x.position===p))]))};
 }
 return {status:options.targetIds?'FORWARD_REPLAY':'DEVELOPMENT_ONLY',gameIds:targets.map(g=>String(g.id)),games:targets.length,scope:'pregame projected starters, observed positive minutes; G/F/C only',excluded,summary,rows};
}
function selfTest(){
 const game={home:'A',away:'B',poss:100,players:[{team:'B',position:'G',starter:true,stats:{MIN:24,AST:4}},{team:'B',position:'G',stats:{MIN:24,AST:6}},{team:'B',position:'C',stats:{MIN:30,AST:2}}]};
 assert.equal(allowanceSample(game,'A','G','assists'),10);
 assert.equal(allowanceSample({...game,players:[...game.players,{team:'B',stats:{MIN:1}}]},'A','G','assists'),null);
 assert.equal(matchup.matchupProjection(8,10,8).projected,8.5);
 assert.equal(matchup.matchupProjection(8,6,8).projected,7.5);
 assert.equal(minutes({stats:{MIN:'34:30'}}),34.5);
 const fixture={home:'A',away:'B',duration:48,poss:100,h:{fgm:40,fga:90,ftm:15,fta:20},a:{fgm:35,fga:85,ftm:10,fta:12}};
 assert.equal(eventSupply(fixture,'A','assists'),40);
 assert.equal(eventSupply(fixture,'B','rebounds'),103.5);
 assert.equal(eventSupply(fixture,'A','points'),100);
 console.log('8 matchup isolation fixtures passed');
}
if(require.main===module){selfTest();if(process.argv.includes('--self-test'))process.exit(0);const bytes=fs.readFileSync(process.argv[2]);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),'2b6a277ababe7418f3c5e93b345619a6aa85c5b8cce925b8f8d1b3d5a61af338');const {rows,...summary}=compare(JSON.parse(bytes));assert(rows.length>0);fs.writeFileSync(process.argv[3],JSON.stringify({rows,...summary},null,2));console.log(JSON.stringify(summary,null,2));}
module.exports={compare,baseline,allowanceSample};
