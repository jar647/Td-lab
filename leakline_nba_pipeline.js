(function(root,factory){const c=typeof module==='object'&&module.exports;const api=factory(c?require('./leakline_nba_engine'):root.LeakLineNBA,c?require('./leakline_nba_defense'):root.LeakLineDefense,c?require('./leakline_nba_context'):root.LeakLineContext,c?require('./leakline_nba_cards'):root.LeakLineCards);if(c)module.exports=api;else root.LeakLinePipeline=api;})(globalThis,function(engine,defense,context,cards){
'use strict';
function run(snapshot){if(!snapshot||snapshot.verified!==true||!Array.isArray(snapshot.candidates)||!Array.isArray(snapshot.defenseRows))return {plays:[],passes:[],blocked:'Verified data unavailable'};
const cache=new Map(),plays=[],passes=[];
for(const p of snapshot.candidates){
const key=JSON.stringify([p.market,p.position,p.profile]);
if(!cache.has(key))cache.set(key,defense.rank(snapshot.defenseRows,{market:p.market,position:p.position,profile:p.profile,asOf:snapshot.asOf,season:snapshot.season,regimes:snapshot.defensiveRegimes??{}}));
const d=cache.get(key)?.find(r=>r.team===p.opponent);
if(!d||p.verified!==true||!p.source||!p.quoteSource){passes.push({id:p.id,reason:'Missing verified defensive, player or quote evidence'});continue;}
const input=context.adjust({...p,...d,team:p.team},p.context);
if(!input){passes.push({id:p.id,reason:'Unverified lineup or workload context'});continue;}
const result=engine.evaluate(input);
if(result.eligible)plays.push({id:p.id,input,result,html:cards.render(input)});else passes.push({id:p.id,reason:result.reason||result.tier,score:result.score});
}
plays.sort((a,b)=>b.result.score-a.result.score);
return {plays,passes,bestSingle:plays.find(p=>p.result.score>=88)||null,asOf:snapshot.asOf};
}
function refreshController({load,publish,now=()=>Date.now()}){
let revision=0,lastStatus=null,locked=new Set();
async function refresh(reason){const token=++revision;try{const snapshot=await load();if(token!==revision)return null;const result=run(snapshot);publish(result,reason);return result;}catch(e){if(token===revision)publish({plays:[],passes:[],blocked:'Data refresh failed'},reason);return null;}}
async function tick(games,statusVersion){const due=games.filter(g=>{const t=Date.parse(g.tipoff),n=now();return Number.isFinite(t)&&n>=t-45*60000&&n<t&&!locked.has(g.id);});const changed=statusVersion!==lastStatus;if(!due.length&&!changed)return null;const result=await refresh(changed?'Official status update':'45-minute pre-tip refresh');if(result&&!result.blocked){lastStatus=statusVersion;due.forEach(g=>locked.add(g.id));}return result;}
return {refresh,tick};
}
return {run,refreshController};
});