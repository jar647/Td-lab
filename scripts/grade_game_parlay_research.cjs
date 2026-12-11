'use strict';
// Grade an archived workflow capture against a later official results feed.
// The capture is read-only. Output belongs in a separate results archive.
const fs=require('node:fs');
const crypto=require('node:crypto');
const {gradeLeg}=require('../game_parlay');
const {gamePoints}=require('../game_odds_engine');

function grade(capture,results){
 if(capture?.schema!==1||!['NFL','NBA'].includes(capture.sport))throw Error('Invalid prospective capture');
 if(capture.status!=='CAPTURED')return {status:'NOT_CAPTURED',sport:capture.sport,reason:capture.status};
 const tip=Date.parse(capture.kickoff),seen=Date.parse(capture.capturedAt),published=Date.parse(results.generated_at);
 if(!Number.isFinite(tip)||!Number.isFinite(seen)||seen>=tip||capture.runs!==100000||
    !Array.isArray(capture.legs)||capture.legs.length!==2||
    capture.legs.some(l=>l.gameId!==capture.gameId||l.kickoff!==capture.kickoff))
  throw Error('Malformed or late pregame capture');
 const p=[capture.joint,capture.independenceControl];
 if(p.some(v=>!Number.isFinite(v)||v<0||v>1))throw Error('Invalid captured probability');
 if(!Number.isFinite(published)||published<=tip)return {status:'PENDING_RESULTS',sport:capture.sport,gameId:capture.gameId};
 let scores;
 if(capture.sport==='NFL'){
  const row=results.games?.[capture.gameId];
  if(row)scores=[row.home,row.away];
 }else{
  const row=results.games?.find(game=>String(game.id)===capture.gameId);
  if(row&&Date.parse(row.date)!==tip)throw Error('NBA final kickoff differs from pregame record');
  const final=gamePoints(row);
  if(final)scores=[final.homePoints,final.awayPoints];
 }
 if(!scores)return {status:'PENDING_RESULTS',sport:capture.sport,gameId:capture.gameId};
 const legs=capture.legs.map(l=>gradeLeg(l,...scores)),allWin=Number(legs.every(g=>g===1));
 return {status:'SETTLED_RESEARCH',sport:capture.sport,gameId:capture.gameId,kickoff:capture.kickoff,
  capturedAt:capture.capturedAt,observedAt:results.generated_at,scores,legs,allWin,
  probabilities:{joint:p[0],independenceControl:p[1]},
  brier:{joint:(p[0]-allWin)**2,independenceControl:(p[1]-allWin)**2}};
}
if(require.main===module){
 const [snapshot,resultFile,out]=process.argv.slice(2);
 if(!out)throw Error('Usage: node scripts/grade_game_parlay_research.cjs capture.json official-results.json new-grade.json');
 const capture=fs.readFileSync(snapshot),result=fs.readFileSync(resultFile);
 const output=grade(JSON.parse(capture),JSON.parse(result));
 output.sources={captureSha256:crypto.createHash('sha256').update(capture).digest('hex'),
  resultSha256:crypto.createHash('sha256').update(result).digest('hex')};
 fs.writeFileSync(out,JSON.stringify(output,null,2)+'\n',{flag:'wx'});
 console.log(output.status);
}
module.exports={grade};
