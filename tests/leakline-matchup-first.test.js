const test=require('node:test');
const assert=require('node:assert/strict');
const {matchupFirstScore:score}=require('../nba_matchup_discovery');
const base={production:1.3,opportunity:1.3,allowance:1.15,advantage:1.8,minutes:34,scenarioSpread:4,paceEstimate:100,restDays:1};
test('hot shooter cannot override strong defense; capable exploiter qualifies',()=>{
 assert.equal(score({...base,allowance:.85,last5:1,last10:1}),null);
 assert.ok(score({...base,last5:.5,last10:.5}).score>=80);
});
test('neutral, weak exploiter and missing evidence are rejected',()=>{
 assert.equal(score({...base,allowance:1}),null);
 assert.equal(score({...base,production:.5}),null);
 assert.equal(score({...base,opportunity:.5}),null);
 assert.equal(score({...base,paceEstimate:null}),null);
});
test('rank independent of alternate line and historical clear rate',()=>{
 assert.deepEqual(score({...base,line:8.5,last5:1}),score({...base,line:12.5,last5:.2}));
});

test('historical projection replay keeps target results and unfinished games out of build',()=>{
 const engine=require('../nba_possession_engine');
 const {evaluate}=require('../scripts/audit_leakline_projections');
 const feed=require('../data/nba_games.json');
 let inspected=false;
 const instrumented={...engine,build(game,source,injuries,rosters,now,options){
  inspected=true;
  assert.equal(game.status,'STATUS_SCHEDULED');
  assert.equal(game.players,undefined);
  assert.equal(game.h,undefined);
  assert(!source.games.some(row=>String(row.id)===String(game.id)));
  assert(source.games.every(row=>Date.parse(row.date)+4*3600000<=now));
  return engine.build(game,source,injuries,rosters,now,options);
 }};
 const result=evaluate(feed,{games:1},instrumented);
 assert(inspected);
 assert.deepEqual(result.failures,[]);
 assert(result.teams.maxMinuteBudgetError<1e-6);
});

const {underMatchupScore}=require('../nba_matchup_discovery');
test('NBA under rating requires defensive suppression and independent role evidence',()=>{
 const base={allowance:.8,advantage:1.8,rank:{rank:4,total:30},production:.75,opportunity:.75,minutesRatio:.9,scenarioSpread:3,paceRatio:.94};
 const supported=underMatchupScore(base);
 assert(supported&&supported.score>=80);
 assert.deepEqual(supported,underMatchupScore({...base,last5:1,line:100,scenarioRate:0}));
 assert.equal(underMatchupScore({...base,allowance:1}),null);
 assert.equal(underMatchupScore({...base,rank:{rank:24,total:30}}),null);
 assert.equal(underMatchupScore({...base,rank:{rank:1,total:12}}),null);
 assert.equal(underMatchupScore({...base,minutesRatio:null}),null);
 assert(underMatchupScore({...base,opportunity:1.2,production:1.15}).score<supported.score);
});
