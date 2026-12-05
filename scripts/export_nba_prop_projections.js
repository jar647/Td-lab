'use strict';
const {analyze,BOARD_RUNS}=require('../nba_game_first');

// Use the same snapshot, draw count and simulator as the live prop board.
// Fail closed when the board would withhold its projections.
function exportProjections({game,feed,injuries,rosters,context,now}){
 const result=analyze(game,feed,injuries,rosters,context,now,{count:BOARD_RUNS});
 if(result.reason)throw Error(result.reason);
 return {
  gameId:String(game.id),model:result.model,inputTimes:result.inputTimes,
  players:result.players.map(({id,team,points,rebounds,assists,minutes})=>({id,team,points,rebounds,assists,minutes}))
 };
}
if(require.main===module){
 const fs=require('node:fs');
 console.log(JSON.stringify(exportProjections(JSON.parse(fs.readFileSync(0,'utf8')))));
}
module.exports={exportProjections};
