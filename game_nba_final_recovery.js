'use strict';
// Bounded fallback for stale results, using only the immutable pilot cohort.
// No odds requests, database access, production feed changes, or re-simulation.
const fs=require('node:fs'),crypto=require('node:crypto');
const {verifyCohort,gradeCohort}=require('./game_nba_cohort_grading');
const {crosscheck}=require('./game_nba_final_score_gate');
const stamp=Date.parse,hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const MIN_AGE=120*60000,MAX_AGE=72*3600000,MAX_GAMES=4;
const points=x=>typeof x==='string'&&/^\d{1,3}$/.test(x)?Number(x):null;
const made=x=>{
 if(typeof x!=='string'||!/^\d{1,3}-\d{1,3}$/.test(x))return null;
 const [m,a]=x.split('-').map(Number);return m<=a?m:null;
};
const held=status=>({status,game:null});
function normalize(r,data){
 const h=data?.header,c=h?.competitions?.length===1?h.competitions[0]:null;
 if(!h||String(h.id)!==r.game_id||Number(h.season?.type)!==2||!c||String(c.id)!==r.game_id||stamp(c.date)!==stamp(r.starts_at))return held('SUMMARY_FIXTURE_MISMATCH');
 if(c.status?.type?.name!=='STATUS_FINAL'||c.status.type.completed!==true)return held('SUMMARY_NOT_FINAL');
 const teams=c.competitors;
 if(!Array.isArray(teams)||teams.length!==2)return held('SUMMARY_FIXTURE_MISMATCH');
 const home=teams.filter(t=>t.homeAway==='home'),away=teams.filter(t=>t.homeAway==='away');
 if(home.length!==1||away.length!==1||home[0].team?.displayName!==r.home_team||away[0].team?.displayName!==r.away_team)return held('SUMMARY_FIXTURE_MISMATCH');
 const ps=data.boxscore?.players;
 if(!Array.isArray(ps)||ps.length!==2)return held('SUMMARY_BOX_SCORE_INVALID');
 const players=[],ids=new Set();
 for(const side of [home[0],away[0]]){
  const matched=ps.filter(t=>String(t.team?.id)===String(side.team?.id)&&t.team?.displayName===side.team?.displayName);
  if(!side.team?.id||matched.length!==1)return held('SUMMARY_FIXTURE_MISMATCH');
  const groups=matched[0].statistics;
  if(!Array.isArray(groups)||groups.length!==1)return held('SUMMARY_BOX_SCORE_INVALID');
  const group=groups[0],labels=group.labels;
  if(!Array.isArray(labels)||new Set(labels).size!==labels.length||!['PTS','FG','3PT','FT'].every(k=>labels.includes(k))||!Array.isArray(group.athletes))return held('SUMMARY_BOX_SCORE_INVALID');
  let total=0,n=0;
  for(const p of group.athletes){
   if(p.didNotPlay===true)continue;
   const id=String(p.athlete?.id??'');
   if(!id||ids.has(id)||!Array.isArray(p.stats)||p.stats.length!==labels.length)return held('SUMMARY_BOX_SCORE_INVALID');
   const get=k=>p.stats[labels.indexOf(k)];
   const v=points(get('PTS')),fg=made(get('FG')),three=made(get('3PT')),ft=made(get('FT'));
   if([v,fg,three,ft].some(x=>x===null)||three>fg||v!==2*fg+three+ft)return held('SUMMARY_BOX_SCORE_INVALID');
   ids.add(id);n++;total+=v;
   players.push({id,team:side.team.displayName,didNotPlay:false,stats:{PTS:String(v)}});
  }
  if(n<7||total!==points(side.score)||total<75||total>170)return held('SUMMARY_BOX_SCORE_DISAGREEMENT');
 }
 if(points(home[0].score)===points(away[0].score))return held('SUMMARY_BOX_SCORE_INVALID');
 return {status:'SUMMARY_FINAL_VALIDATED',game:{id:r.game_id,date:r.starts_at,status:'STATUS_FINAL',season_type:2,home:r.home_team,away:r.away_team,players}};
}
async function loadSummary(id){
 if(!/^\d+$/.test(id))throw Error('Invalid game ID');
 const url='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event='+id;
 const res=await fetch(url,{signal:AbortSignal.timeout(20000),redirect:'error',headers:{accept:'application/json'}});
 if(!res.ok)throw Error('Summary unavailable');
 const body=await res.text();
 if(body.length>5000000)throw Error('Summary response exceeds limit');
 return {body,retrieved_at:new Date().toISOString()};
}
async function recoverSelection(all,{load=loadSummary,clock=Date.now,skip=new Set()}={}){
 if(!Array.isArray(all)||new Set(all.map(r=>r.game_id)).size!==all.length)throw Error('Invalid recovery scope');
 if(!(skip instanceof Set)||[...skip].some(id=>!all.some(r=>r.game_id===id)))throw Error('Invalid retained game scope');
 const started=clock(),games=[],evidence=[];
 let requests=0;
 for(const r of all){
  if(skip.has(r.game_id)){evidence.push({game_id:r.game_id,status:'RETAINED_VERIFIED_FINAL'});continue;}
  const age=started-stamp(r.starts_at);
  if(!Number.isFinite(age)||age<MIN_AGE||age>MAX_AGE){
   evidence.push({game_id:r.game_id,status:'OUTSIDE_RECOVERY_WINDOW'});continue;
  }
  const before=clock();requests++;
  try{
   const response=await load(r.game_id),after=clock(),at=stamp(response.retrieved_at);
   if(!Number.isFinite(at)||at<before||at>after||typeof response.body!=='string'||response.body.length>5000000)throw Error('Summary provenance invalid');
   const result=normalize(r,JSON.parse(response.body));
   evidence.push({game_id:r.game_id,status:result.status,retrieved_at:response.retrieved_at,response_sha256:hash(response.body)});
   if(result.game)games.push(result.game);
  }catch{evidence.push({game_id:r.game_id,status:'SUMMARY_UNAVAILABLE'});}
 }
 // Use explicit held placeholders only for coverage, never grade a nonfinal.
 const present=new Set(games.map(g=>g.id));
 for(const r of all)if(!present.has(r.game_id))games.push({id:r.game_id,date:r.starts_at,status:'STATUS_SCHEDULED',season_type:2,home:r.home_team,away:r.away_team,players:[]});
 const completed=clock();
 return {feed:{generated_at:new Date(completed).toISOString(),games},evidence:{source:'ESPN summary',started_at:new Date(started).toISOString(),completed_at:new Date(completed).toISOString(),requests,finals:present.size,games:evidence}};
}
// Keep the old pilot's exact four-fixture contract. A prospective slate may
// recover a bounded subset of up to 15 NBA games, never a historical sweep.
async function recover(all,opts={}){
 if(!Array.isArray(all)||all.length!==MAX_GAMES)throw Error('Invalid recovery scope');
 return recoverSelection(all,opts);
}
async function recoverProspective(all,opts={}){
 if(!Array.isArray(all)||all.length<1||all.length>15)throw Error('Invalid prospective recovery scope');
 return recoverSelection(all,opts);
}
function recoveryProvenance(preliminary,staleFeed,evidence){
 const {digest,...p}=preliminary;
 const enriched={...p,results_source:'ESPN_SUMMARY_STALE_FEED_RECOVERY',results_commit_role:'stale_feed_reference_only',
  stale_feed_generated_at:staleFeed.generated_at,result_recovery:evidence,
  games:p.games.map(g=>g.status==='GRADED'?{...g,actual:{...g.actual,source:'ESPN summary player box score'}}:g)};
 return {...enriched,digest:hash(JSON.stringify(enriched))};
}
// A feed generated after capture can still stop updating during games. Only
// recover an entirely unresolved, exact nonfinal subset from an aged feed;
// never substitute for a reported final, mismatched fixture or malformed feed.
function staleNonfinal(all,feed,now,retained=new Map()){
 const observed=stamp(feed?.generated_at);
 if(!Number.isFinite(now)||!Number.isFinite(observed)||now-observed<MIN_AGE||!Array.isArray(feed.games))return false;
 const pending=all.filter(r=>!retained.has(r.game_id));
 if(!pending.some(r=>{const age=now-stamp(r.starts_at);return age>=MIN_AGE&&age<=MAX_AGE;}))return false;
 const nonfinal=new Set(['STATUS_SCHEDULED','STATUS_IN_PROGRESS','STATUS_HALFTIME','STATUS_END_PERIOD']);
 return pending.every(r=>{
  const matches=feed.games.filter(g=>String(g.id)===r.game_id),g=matches[0];
  return matches.length===1&&g.home===r.home_team&&g.away===r.away_team&&stamp(g.date)===stamp(r.starts_at)&&Number(g.season_type)===2&&nonfinal.has(g.status);
 });
}
async function run(original,recovery,feed,commit,{clock=Date.now,load=loadSummary,scoreboardLoad,retained=new Map()}={}){
 const all=verifyCohort(original,recovery);
 if(!(retained instanceof Map)||[...retained].some(([id,g])=>!all.some(r=>r.game_id===id)||g.game_id!==id||g.status!=='GRADED'||g.scoreboard_status!=='VERIFIED'))throw Error('Invalid retained game scope');
 const now=clock(),baseline=gradeCohort(original,recovery,feed,commit,now);
 // Always reject a contradictory final for a retained fixture, even if
 // the outstanding subset qualifies for stale nonfinal recovery.
 for(const g of baseline.games)if(retained.has(g.game_id)&&g.status==='GRADED'){
  const a=retained.get(g.game_id).actual;
  if(a.home!==g.actual.home||a.away!==g.actual.away)throw Error('Fresh feed conflicts with retained verified final: '+g.game_id);
 }
 // A fresh or inconsistent fixture is held, not overwritten.
 if(baseline.coverage.awaiting_fresh_feed!==all.length&&!staleNonfinal(all,feed,now,retained)){
  const masked={...feed,games:[...feed.games.filter(g=>!retained.has(String(g.id))),...all.filter(r=>retained.has(r.game_id)).map(r=>({id:r.game_id,date:r.starts_at,status:'STATUS_SCHEDULED',season_type:2,home:r.home_team,away:r.away_team,players:[]}))]};
  return await crosscheck(retained.size?gradeCohort(original,recovery,masked,commit,now):baseline,{clock,...(scoreboardLoad?{load:scoreboardLoad}:{})});
 }
 const recovered=await recover(all,{load,clock,skip:new Set(retained.keys())});
 const preliminary=gradeCohort(original,recovery,recovered.feed,commit,clock());
 const checked=await crosscheck(recoveryProvenance(preliminary,feed,recovered.evidence),{clock,...(scoreboardLoad?{load:scoreboardLoad}:{})});
 return checked;
}
if(require.main===module){
 (async()=>{try{
 const [first,second,results,commit,out]=process.argv.slice(2),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
 const original=read(first),recovery=read(second),feed=read(results);
 const report=await run(original,recovery,feed,commit);
 fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 console.log('NBA_FINAL_RECOVERY',JSON.stringify({frozen:report.frozen,draws:report.draws,coverage:report.coverage,summary:report.summary,
  result_recovery:report.result_recovery??null,scoreboard:report.scoreboard,provider_requests:0,db_requests:0,promotion:false}));
 }catch(e){console.log('NBA_FINAL_RECOVERY_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}})();
}
module.exports={normalize,recover,run,recoveryProvenance,staleNonfinal,recoverProspective};
