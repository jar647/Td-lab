'use strict';
// Read-only research; frozen pregame inputs, fixed simulation seed, separate final outcomes.
const assert=require('node:assert/strict'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),gf=require('../nba_game_first'),policy=require('../nba_prop_lines'),matchups=require('../nba_matchup_discovery');
// Direct signal audit: no alternate line, hit streak, or rating threshold enters
// this cohort. Use observed counts and paired neutral/shadow expectations.
const statFields={points:['PTS'],rebounds:['REB'],assists:['AST'],pr:['PTS','REB'],pa:['PTS','AST'],ra:['REB','AST'],pra:['PTS','REB','AST'],steals:['STL'],blocks:['BLK'],stocks:['STL','BLK']};
function observedProduction(player,market){
 if(!player||player.didNotPlay||!player.stats)return null;
 const raw=String(player.stats.MIN??'').trim();
 let min=NaN;
 if(/^\d+(?:\.\d+)?$/.test(raw))min=Number(raw);
 else if(/^\d+:\d{2}$/.test(raw)){const [m,s]=raw.split(':').map(Number);if(s<60)min=m+s/60;}
 if(!(Number.isFinite(min)&&min>0))return null;
 if(market==='threes'){const count=matchups.madeThrees(player.stats);return count===null?null:{minutes:min,count};}
 const fields=statFields[market];
 if(!fields||!fields.every(k=>player.stats[k]!=null&&String(player.stats[k]).trim()!==''&&Number.isInteger(Number(player.stats[k]))&&Number(player.stats[k])>=0))return null;
 return {minutes:min,count:fields.reduce((n,k)=>n+Number(player.stats[k]),0)};
}
function signalSummary(audit,finalGame){
 const by=new Map(),seen=new Set(),players=new Map((finalGame?.players||[]).map(p=>[String(p.id)+'|'+p.team,p]));
 let audited=0,observed=0,ungraded=0,invalid=0,actualNonstarter=0;
 for(const row of audit){
  const key=[String(row.playerId),row.team,row.market].join('|');
  assert(!seen.has(key),'Duplicate pre-line signal observation '+key);seen.add(key);audited++;
  if(![row.neutralProjection,row.minutes,row.adjustedAllowance,row.advantage,row.rawAllowed,row.rawLeagueAverage].every(Number.isFinite)||row.neutralProjection<0||row.minutes<=0||row.adjustedAllowance<0||row.rawAllowed<0||row.rawLeagueAverage<=0){invalid++;continue;}
  const p=players.get(String(row.playerId)+'|'+row.team),actual=observedProduction(p,row.market);
  if(!finalGame||finalGame.status!=='STATUS_FINAL'||!actual){ungraded++;continue;}
  observed++;if(p.starter!==true)actualNonstarter++;
  const bucket=row.advantage<.5||row.adjustedAllowance===1?'noise_or_neutral':row.adjustedAllowance>1?'adjusted_leak':'adjusted_suppression';
  // Pre-existing, fixed 25% shadow adjustment (no fitted coefficients).
  const neutral=row.neutralProjection,adjusted=matchups.matchupProjection(neutral,row.adjustedAllowance,1).projected,
   raw=matchups.matchupProjection(neutral,row.rawAllowed,row.rawLeagueAverage).projected;
  const scale=actual.minutes/row.minutes;
  const labels=[row.market+'|'+bucket,row.market+'|ALL'];
  for(const label of labels){
   const stats=by.get(label)||{market:row.market,bucket:label.split('|')[1],count:0,actual:0,observedMinutes:0,expectedMinutes:0,neutral:0,adjusted:0,raw:0,neutralAtActualMinutes:0,adjustedAtActualMinutes:0,rawAtActualMinutes:0,neutralAE:0,adjustedAE:0,rawAE:0,neutralRateAE:0,adjustedRateAE:0,rawRateAE:0};
   stats.count++;stats.actual+=actual.count;stats.observedMinutes+=actual.minutes;stats.expectedMinutes+=row.minutes;
   stats.neutral+=neutral;stats.adjusted+=adjusted;stats.raw+=raw;
   stats.neutralAtActualMinutes+=neutral*scale;stats.adjustedAtActualMinutes+=adjusted*scale;stats.rawAtActualMinutes+=raw*scale;
   stats.neutralAE+=Math.abs(actual.count-neutral);stats.adjustedAE+=Math.abs(actual.count-adjusted);stats.rawAE+=Math.abs(actual.count-raw);
   stats.neutralRateAE+=Math.abs(actual.count-neutral*scale);stats.adjustedRateAE+=Math.abs(actual.count-adjusted*scale);stats.rawRateAE+=Math.abs(actual.count-raw*scale);
   by.set(label,stats);
  }
 }
 assert.equal(audited,observed+ungraded+invalid);
 return {audited,observed,ungraded,invalid,actualNonstarter,buckets:[...by.values()].sort((a,b)=>a.market.localeCompare(b.market)||a.bucket.localeCompare(b.bucket))};
}
function signalSelfTest(){
 const a={playerId:'1',team:'A',market:'points',neutralProjection:20,minutes:30,adjustedAllowance:1.2,advantage:1,rawAllowed:11,rawLeagueAverage:10};
 const final={status:'STATUS_FINAL',players:[{id:'1',team:'A',starter:true,stats:{MIN:'36:00',PTS:24}}]};
 const s=signalSummary([a],final),p=s.buckets.find(x=>x.bucket==='adjusted_leak');
 assert.equal(s.observed,1);assert.equal(p.neutral,20);assert.equal(p.neutralAtActualMinutes,24);assert.equal(p.neutralRateAE,0);
 assert(Math.abs(p.adjustedAtActualMinutes-25.2)<1e-8);assert(Math.abs(p.rawAtActualMinutes-24.6)<1e-8);
 assert.equal(signalSummary([a],null).ungraded,1);
 assert.equal(signalSummary([{...a,team:'B'}],final).ungraded,1);
 assert.equal(signalSummary([{...a,neutralProjection:NaN}],final).invalid,1);
 assert.throws(()=>signalSummary([a,a],final),/Duplicate/);
 assert.equal(observedProduction({stats:{MIN:'10:90',PTS:5}},'points'),null);
 assert.equal(observedProduction({stats:{MIN:20,PTS:''}},'points'),null);
 assert.equal(observedProduction({stats:{MIN:20,'3PT':'2-5'}},'threes').count,2);
}
signalSelfTest();
if(process.argv.includes('--signal-self-test')){console.log('Direct defensive signal metric tests PASS');process.exit(0);}
const specs=process.argv.slice(2);if(!specs.length)specs.push('b8c316b9a08cec9d2d59bbcfc35c890aedbb4191,2026-12-06T00:57:38Z,401909453');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:128*1024*1024}).trim();
// Pin the grading dataset independently from the frozen pregame inputs.
const finalRef=process.env.REPLAY_FINAL_REF||'f7207cf09bb7fcc7e24b47bc4c7f6771f33b5831';
const finals=JSON.parse(git('show',finalRef+':data/nba_games.json'));
const finalBlob=git('rev-parse',finalRef+':data/nba_games.json');
const actual=(gameId,c)=>{
 const g=finals.games.find(g=>String(g.id)===String(gameId)&&g.status==='STATUS_FINAL');
 const p=g?.players?.find(p=>String(p.id)===String(c.playerId)&&p.team===c.team);
 if(!p||p.didNotPlay||!p.stats||!(parseFloat(p.stats.MIN)>0))return null;
 const fields={points:['PTS'],rebounds:['REB'],assists:['AST'],pr:['PTS','REB'],pa:['PTS','AST'],ra:['REB','AST'],pra:['PTS','REB','AST'],steals:['STL'],blocks:['BLK'],stocks:['STL','BLK']}[policy.canonical(c.market)];
 if(!fields||!fields.every(k=>p.stats[k]!=null&&String(p.stats[k]).trim()!==''&&Number.isFinite(Number(p.stats[k]))))return null;
 const value=fields.reduce((n,k)=>n+Number(p.stats[k]),0);
 return {actual:value,settlement:value===c.line?'push':(c.side==='under'?value<c.line:value>c.line)?'win':'loss'};
};
const identity=c=>[String(c.gameId),String(c.playerId),policy.canonical(c.market),c.side].join('|');
for(const spec of specs){
 const [snapshot,at,gameId]=spec.split(','),now=Date.parse(at);
 assert(Number.isFinite(now)&&snapshot&&gameId);
 assert(Date.parse(git('show','-s','--format=%cI',snapshot))<=now,'Snapshot commit must be pregame/as-of, not a later revision');
 const load=n=>JSON.parse(git('show',snapshot+':data/'+n+'.json'));
 const feed=load('nba_games'),rosters=load('nba_rosters'),injuries=load('nba_injuries'),context=load('nba_game_context');
 const games=feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now&&Date.parse(g.date)-now<=24*3600000&&(gameId==='ALL'||gameId==='MIA_MEM'&&[g.home,g.away].some(t=>/miami|^mia$/i.test(t))&&[g.home,g.away].some(t=>/memphis|^mem$/i.test(t))||String(g.id)===gameId));
 assert(games.length,'Must have frozen pregame fixture');
 for(const game of games){
 const fixtureId=String(game.id);
 const finalGame=finals.games.find(g=>String(g.id)===fixtureId&&g.status==='STATUS_FINAL');
 if(finalGame)assert.deepEqual([finalGame.home,finalGame.away],[game.home,game.away],'Final fixture teams must match archived fixture');
 const run=variant=>{
  const audit=[],result=gf.analyze(game,feed,injuries,rosters,context,now,{count:gf.BOARD_RUNS||2000,recommendationRowsOnly:true,overScoreResearch:variant,onOverScoreAudit:r=>audit.push(r)});
  assert(!result.reason,result.reason);
  const candidates=result.rows.map(r=>gf.candidate(r)).filter(Boolean).filter(r=>!policy.researchLineIssue(r.market,r.line,r.probability));
  const picks=candidates.map(c=>({key:identity(c),name:c.name,team:c.team,market:c.market,side:c.side,score:c.score,line:c.line,frequency:c.probability,actual:actual(fixtureId,c)}));
  assert(candidates.every(c=>String(c.gameId)===fixtureId&&[game.home,game.away].includes(c.team)&&c.roleEvidence?.eligible===true&&c.roleEvidence?.roleStatus==='SUPPORTED'&&c.roleEvidence?.team===c.team&&String(c.roleEvidence?.playerId)===String(c.playerId)),'Candidate must belong to the scheduled fixture and retain supported role');
  assert.equal(new Set(picks.map(p=>p.key)).size,picks.length,'Duplicate candidate identities');
  return {audit,picks,rows:result.rows};
 };
 const before=run(undefined);
 const signal=signalSummary(before.audit,finalGame);
 console.log('DEFENSE_SIGNAL '+JSON.stringify({snapshot,at,gameId:fixtureId,home:game.home,away:game.away,finalRef,finalBlob,finalAvailable:!!finalGame,...signal}));
 const under=r=>r.picks.filter(p=>p.side==='under');
 const over=r=>r.picks.filter(p=>p.side==='over');
 const grade=picks=>Object.fromEntries(['win','loss','push','ungraded'].map(k=>[k,picks.filter(p=>(p.actual?.settlement||'ungraded')===k).length]));
 const beforeRows=new Map(before.rows.map(r=>[identity(r),r]));
 assert.equal(beforeRows.size,before.rows.length,'Duplicate baseline row');
 const a=new Map(before.picks.map(p=>[p.key,p]));
 const baseline={over:grade(over(before)),under:grade(under(before)),overPlayers:new Set(over(before).map(p=>p.key.split('|')[1])).size};
 for(const variant of ['defense_first_v3','gated_balanced_v1']){
  const after=run(variant);
  assert.deepEqual(under(after),under(before),'UNDER selection must be unchanged');
  assert.equal(after.rows.length,before.rows.length,'Score changes must not alter simulated row universe');
  assert.equal(new Set(after.rows.map(identity)).size,after.rows.length,'Duplicate variant row');
  for(const r of after.rows){
   const p=beforeRows.get(identity(r));
   assert(p,'Unexpected simulation row identity');
   assert.deepEqual([r.team,r.opponent,r.forecast,r.outcomeSetId,r.minutes],[p.team,p.opponent,p.forecast,p.outcomeSetId,p.minutes],'Simulation context changed');
   assert.deepEqual(r.samples,p.samples,'Simulation draws changed');
   assert.deepEqual(r.roleEvidence,p.roleEvidence,'Role evidence changed');
  }
  const b=new Map(after.picks.map(p=>[p.key,p]));
  const kept=over(before).filter(p=>b.has(p.key)).map(p=>({before:p,after:b.get(p.key)}));
  const removed=over(before).filter(p=>!b.has(p.key)),added=over(after).filter(p=>!a.has(p.key));
  for(const {before:p,after:q} of kept)assert.deepEqual([p.team,p.line,p.frequency,p.actual],[q.team,q.line,q.frequency,q.actual],'Common OVER changed exact line or settlement');
  const audits=new Map(after.audit.map(r=>[String(r.playerId)+'|'+r.market,r]));
  const reasons={suppression_or_neutral:0,insufficient_defensive_signal:0,weak_exploitation:0,weak_opportunity:0,insufficient_minutes:0,missing_inputs:0,below_score_floor:0,other_selection:0};
  const reason=p=>{
   const [,playerId,market]=p.key.split('|'),r=audits.get(playerId+'|'+market);
   if(!r||[r.adjustedAllowance,r.advantage,r.production,r.opportunity,r.minutes].some(v=>!Number.isFinite(v)))return 'missing_inputs';
   if(r.adjustedAllowance<=1)return 'suppression_or_neutral';
   if(r.advantage<.5)return 'insufficient_defensive_signal';
   if(r.production<.8)return 'weak_exploitation';
   if(r.opportunity<.8)return 'weak_opportunity';
   if(r.minutes<20)return 'insufficient_minutes';
   if(Number.isFinite(r.score)&&r.score<policy.minimumScore(p.market,p.side))return 'below_score_floor';
   return 'other_selection';
  };
  for(const p of removed)reasons[reason(p)]++;
  const retained={over:grade(over(after)),under:grade(under(after)),overPlayers:new Set(over(after).map(p=>p.key.split('|')[1])).size};
  // Raw per-game rank is descriptive: flag any disagreement with the
  // direction of the normalized, schedule-adjusted defensive evidence.
  const rankDisagreements=over(after).map(p=>{
   const [,playerId,market]=p.key.split('|'),r=audits.get(playerId+'|'+market);
   return r&&r.defenseRank?.rank<=10&&r.adjustedAllowance>1?{key:p.key,name:p.name,market:p.market,score:p.score,rawRank:r.defenseRank.rank,adjustedAllowance:r.adjustedAllowance,advantage:r.advantage,actual:p.actual}:null;
  }).filter(Boolean);
  const focus=gameId==='MIA_MEM'?after.audit.filter(r=>String(r.playerId)==='4066261').map(r=>({...r,legacy:before.audit.find(p=>p.playerId===r.playerId&&p.market===r.market)?.score??null})):undefined;
  console.log('DEFENSE_REPLAY_V2 '+JSON.stringify({snapshot,at,gameId:fixtureId,home:game.home,away:game.away,finalRef,finalBlob,variant,finalAvailable:!!finalGame,baseline,retained,removedReasons:reasons,removedOutcomes:grade(removed),addedOutcomes:grade(added),keptOutcomes:grade(kept.map(p=>p.after)),kept:kept.length,removed:removed.length,added:added.length,rankDisagreements,focus}));
 }
}
}
