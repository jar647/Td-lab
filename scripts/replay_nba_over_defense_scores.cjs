'use strict';
// Read-only research; frozen pregame inputs, fixed simulation seed, separate final outcomes.
const assert=require('node:assert/strict'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),gf=require('../nba_game_first'),policy=require('../nba_prop_lines');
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
