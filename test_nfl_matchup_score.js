/* Run: node test_nfl_matchup_score.js */
'use strict';
const assert=require('node:assert/strict');
const score=require('./nfl_goal1.js');

assert.equal(score.MIN_SCORE,60);
for(const value of [60,60.001,69.999,70,85,100,'60'])assert.equal(score.qualifies(value),true);
for(const value of [59,59.99,59.999,100.001,-1,null,undefined,'',NaN,Infinity,'garbage',true,[60]])
 assert.equal(score.qualifies(value),false,'reject invalid or below-minimum score '+value);

const runner={defRushYardsAllowed:100,defRushAttemptsAllowed:20,playerRushYards:100,playerCarries:20,defenseOpponentRatio:{RUSH:1}};
const rank=(n,games=17)=>({rank:n,total:32,tied:1,games,lookback:17,scope:'full_season',value:100});
const elite={...runner,defenseLeagueRanks:{RUSH:rank(5)},defenseOpponentRatio:{RUSH:.9}};
const weak={...runner,defenseLeagueRanks:{RUSH:rank(30)},defenseOpponentRatio:{RUSH:1.15}};
assert.equal(score.matchupRating(elite,'RUSH').defensiveRank,5);
assert(score.matchupScore(elite,'RUSH')<75);
assert(score.matchupScore(weak,'RUSH')>score.matchupScore(elite,'RUSH'));
assert(score.matchupScore(runner,'RUSH')<90,'unknown league coverage cannot produce a perfect matchup');
assert.equal(Object.values(score.MATCHUP_WEIGHTS).reduce((a,b)=>a+b,0),100);
const breakdown=score.matchupRating(weak,'RUSH');assert.equal(breakdown.score,Math.round(Object.values(breakdown.points).reduce((a,b)=>a+b,0)));
assert.equal(score.matchupScore({...runner,defRushAttemptsAllowed:undefined},'RUSH'),null);
assert.equal(score.matchupScore({...runner,playerCarries:Infinity},'RUSH'),null);
assert.equal(score.matchupScore({...runner,playerRushYards:-1},'RUSH'),null);
assert.equal(score.matchupScore(runner,'unsupported'),null);
assert.equal(score.matchupScore(null,'RUSH'),null);
assert.equal(score.matchupScore({...weak,scenarioRate:.01,hitRate:0,line:200},'RUSH'),score.matchupScore({...weak,scenarioRate:.99,hitRate:1,line:20},'RUSH'));
assert.equal(score.matchupRating({...weak,defenseLeagueRanks:{RUSH:{...rank(30),value:999}}},'RUSH').defensiveRank,null);
assert.equal(score.matchupRating({...weak,defenseLeagueRanks:{RUSH:{...rank(30),scope:'last_five'}}},'RUSH').defensiveRank,null,'last-five rank cannot enter the full-season rating');
assert(score.matchupRating({...weak,defenseLeagueRanks:{RUSH:rank(30,1)}},'RUSH').defense<breakdown.defense,'small samples shrink to neutral');
const lamb={pos:'WR',team:'DAL',opp:'SEA',defRecYardsAllowed:108.25,defTargetsAllowed:17,playerRecYards:103.5,playerTargets:11.917,recent3Targets:11.667,defenseOpponentRatio:{REC:.907},defenseLeagueRanks:{REC:{rank:5,total:32,tied:1,games:4,lookback:17,scope:'full_season',value:108.25}}};
assert(score.matchupScore(lamb,'REC')<75,'elite WR does not erase fifth-ranked defense');
const now=Date.parse('2026-12-07T20:00:00Z'),fixture={home:'SEA',away:'DAL',kickoff_at:'2026-12-08T01:15:00Z',model_version:'score-baseline-trust-v3',projected_home_points:35,projected_away_points:14};
assert(score.matchupRating(lamb,'REC',{fixture,now}).points.context>score.matchupRating(lamb,'REC',{fixture:{...fixture,projected_home_points:14,projected_away_points:35},now}).points.context);
assert(score.matchupScore({...lamb,injuryReportStatus:'QUESTIONABLE'},'REC')<score.matchupScore(lamb,'REC'));
const candidate=(id,researchScore,rawRank)=>({p:{player_id:id},d:{key:'rushYards'},researchScore,score:rawRank});
const candidates=[candidate('weak',59.99,999),candidate('boundary',60,100),candidate('strong',100,90),candidate('unrated',undefined,1000)];
assert.deepEqual(score.rankPlayers(candidates,3).map(c=>c.p.player_id),['strong','boundary'],
 'high raw rank cannot bypass the independent matchup-score requirement');
assert.deepEqual(score.buildTicket(candidates,10).map(c=>c.p.player_id),['strong','boundary']);
assert.equal(score.eligibleCandidate(null),false);
console.log('NFL shared matchup rating and minimum-score gate passed');

const underPlayer={...lamb,games:8,availability:'ROSTER_ACTIVE',recent3RecYards:62,recent3Targets:8};
const underFixture={...fixture,projected_home_points:14,projected_away_points:35};
const underContext={fixture:underFixture,now};
const under=score.underMatchupRating(underPlayer,'REC',underContext);
assert(under&&under.score>=60);
assert.equal(under.side,'under');
assert.equal(under.defensiveRank,5);
assert.deepEqual(under,score.underMatchupRating({...underPlayer,hitRate:1,line:200,scenarioRate:0},'REC',underContext));
assert.equal(score.underMatchupRating({...underPlayer,defenseLeagueRanks:{REC:{...underPlayer.defenseLeagueRanks.REC,rank:30}}},'REC',underContext),null);
assert.equal(score.underMatchupRating({...underPlayer,injuryReportStatus:'QUESTIONABLE'},'REC',underContext),null);
assert.equal(score.underMatchupRating({...underPlayer,recent3RecYards:undefined},'REC',underContext),null);
assert.equal(score.underMatchupRating(underPlayer,'REC',{}),null);
assert(under.score>score.underMatchupRating(underPlayer,'REC',{fixture,now}).score);
