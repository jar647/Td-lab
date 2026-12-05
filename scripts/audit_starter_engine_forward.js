'use strict';
// Fixed chronological cohort, never select games according to their outcomes.
// Research replay only: no archived point-in-time lineup/injury inputs.
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict'),path=require('node:path');
const engine=require('../nba_possession_engine'),candidate=require('./starter_matchup_replay_engine'),challenger=require('./challenger_starter_average'),{audit}=require('./audit_leakline_paired'),{combine}=require('./compare_leakline_paired');
const [frozenFile,currentFile,baselinePath,outFile]=process.argv.slice(2);
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),frozenBytes=fs.readFileSync(frozenFile),currentBytes=fs.readFileSync(currentFile);
assert.equal(hash(frozenBytes),'2b6a277ababe7418f3c5e93b345619a6aa85c5b8cce925b8f8d1b3d5a61af338');
const frozen=JSON.parse(frozenBytes),current=JSON.parse(currentBytes);
const old=frozen.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2),known=new Set(old.map(g=>String(g.id))),cutoff=Math.max(...old.map(g=>Date.parse(g.date)));
assert(Number.isFinite(cutoff));
const next=engine.records(current,Date.parse(current.generated_at)).filter(g=>Date.parse(g.date)>cutoff&&!known.has(String(g.id))).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||String(a.id).localeCompare(String(b.id)));
const targets=next.slice(0,64),ids=new Set(targets.map(g=>String(g.id)));
const report={status:'INSUFFICIENT_NEW_GAMES',eligibleGames:next.length,required:64,selectedGameIds:[...ids],frozenLastTip:new Date(cutoff).toISOString(),feedGeneratedAt:current.generated_at,feedSha256:hash(currentBytes),limitations:['Chronological retrospective replay, not a prospectively recorded forecast','No archived official lineups or injuries; starter identities inferred from prior games','No odds or profitability assessment','A rolling feed cannot guarantee preservation of the first 64 future games if collection is delayed']};
if(ids.size===64){
 const baseline=require(path.resolve(baselinePath)),config={targetIds:ids,draws:1000,seed:6472026};
 const a=audit(current,config,baseline),b=audit(current,config,candidate);
 const key=r=>JSON.stringify([String(r.game_id),String(r.player_id)]);
 const projected=new Set();
 for(const game of targets){
  const prior=current.games.filter(g=>g.status==='STATUS_FINAL'&&Date.parse(g.date)+4*3600000<Date.parse(game.date));
  for(const p of challenger.predictGame(game,prior))if(p.projected_role==='starter')projected.add(key(p));
 }
 for(const m of [a,b]){m.meta={feed_sha256:hash(currentBytes),game_ids:m.game_ids,seed:m.seed,draws:m.draws,failures:m.failures};m.labels=m.labels.filter(l=>projected.has(key(l)));}
 const paired=combine(a,b);
 assert(paired.pairedCount>0,'No shared projected-starter observations');
 report.status='FORWARD_REPLAY_COMPLETE';
 report.projectedStarterSlots=projected.size;report.pairedCount=paired.pairedCount;report.excluded=paired.excluded;
 report.metrics=Object.fromEntries(Object.entries(paired.all).map(([market,m])=>[market,{oldEngine:m.main,newEngine:m.draft,last10:m.last10}]));
 report.promotionEligible=false;
 report.note='Accuracy evidence only; no automatic promotion.';
}
fs.writeFileSync(outFile,JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
