'use strict';
// Write a pregame batch once for external timestamping. Publish the resulting
// file to an independent append-only archive before kickoff to establish provenance.
const fs=require('node:fs');
const crypto=require('node:crypto');
const {comparison}=require('./compare_game_parlay.cjs');

function freeze(plan,predictions,now=Date.now()){
 if(!Number.isSafeInteger(now))throw Error('Invalid capture clock');
 if(!Array.isArray(predictions)||!predictions.length)throw Error('Forecast batch is empty');
 const capturedAt=new Date(now).toISOString();
 const rows=predictions.map(row=>{
  if(Object.hasOwn(row,'capturedAt'))throw Error('Existing captures cannot be timestamped again');
  return {...row,capturedAt};
 });
 // Reuse all prospective contracts with empty finals so labeling cannot
 // influence or leak into capture. The end time is a validator input only.
 comparison(plan,rows,{sport:plan.sport,source:plan.sport==='NFL'?'game_score_results':'nba_games',
  observedAt:plan.end,finals:{}});
 const json=JSON.stringify(rows,null,2)+'\n';
 return {json,sha256:crypto.createHash('sha256').update(json).digest('hex'),capturedAt};
}
if(require.main===module){
 const [planPath,predictionPath,outputPath]=process.argv.slice(2);
 if(!outputPath)throw Error('Usage: node scripts/freeze_game_parlay_forecasts.cjs plan.json predictions.json new-output.json');
 const [plan,predictions]=[planPath,predictionPath].map(path=>JSON.parse(fs.readFileSync(path,'utf8')));
 const {json,sha256,capturedAt}=freeze(plan,predictions);
 fs.writeFileSync(outputPath,json,{flag:'wx'});
 console.log(JSON.stringify({capturedAt,sha256,outputPath}));
}
module.exports={freeze};
