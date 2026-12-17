'use strict';
// Research only: freeze a single freshly observed revision before choosing a
// scheduled fixture. No final results source, scoring changes or data writes.
const assert=require('node:assert/strict'),path=require('node:path'),{execFileSync,spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const WINDOW_HOURS=4;
function upcoming(feed,now,hours=WINDOW_HOURS){
 assert(Number.isFinite(now)&&hours>0&&hours<=24,'Invalid observation window');
 const seen=new Set();return (feed.games||[]).filter(g=>{
  const tip=Date.parse(g.date),id=String(g.id);
  if(g.status!=='STATUS_SCHEDULED'||!Number.isFinite(tip)||tip<=now||tip-now>hours*3600000)return false;
  assert(/^\d+$/.test(id)&&!seen.has(id),'Duplicate or invalid scheduled fixture');seen.add(id);return true;
 }).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
}
function main(){
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:128*1024*1024}).trim();
 const revision=process.argv[2]||'origin/main',snapshot=git('rev-parse',revision+'^{commit}'),now=Date.now(),at=new Date(now).toISOString();
 assert(Date.parse(git('show','-s','--format=%cI',snapshot))<=now,'Source revision must exist at observation time');
 const feed=JSON.parse(git('show',snapshot+':data/nba_games.json'));
 const ageHours=(now-Date.parse(feed.generated_at))/3600000;
 const games=upcoming(feed,now);
 const status=!Number.isFinite(ageHours)||ageHours<0||ageHours>12?'HOLD_SOURCE_STALE':games.length?'READY':'HOLD_NO_GAMES_IN_WINDOW';
 console.log('FORWARD_WINDOW '+JSON.stringify({status,snapshot,at,feedGeneratedAt:feed.generated_at,windowHours:WINDOW_HOURS,scheduled:games.map(g=>({gameId:String(g.id),tipoff:g.date,home:g.home,away:g.away}))}));
 if(status!=='READY')return;
 for(const g of games){const spec=['prospective-forward',snapshot,at,String(g.id)].join(',');
  const r=spawnSync(process.execPath,[path.join(__dirname,'replay_nba_market_matchup_evidence.cjs'),spec],{cwd:root,stdio:'inherit',env:{...process.env,REPLAY_FINAL_REF:''}});if(r.error)throw r.error;assert.equal(r.status,0,'Forward capture did not complete');}
}
if(require.main===module)main();
module.exports={upcoming,WINDOW_HOURS};
