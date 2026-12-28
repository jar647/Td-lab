'use strict';
const cp=require('node:child_process');
function loadSnapshots(root){
 let commits;
 try{
  commits=cp.execFileSync('git',['log','--all','--format=%H','--','data/nba_market_odds.json'],{cwd:root,encoding:'utf8',maxBuffer:20e6}).trim().split(/\r?\n/).filter(Boolean);
 }catch(_){return []}
 const snapshots=[];
 for(const commit of commits){
  try{
   const data=JSON.parse(cp.execFileSync('git',['show',commit+':data/nba_market_odds.json'],{cwd:root,encoding:'utf8',maxBuffer:100e6}));
   if(data&&Array.isArray(data.markets))snapshots.push({commit,generated_at:data.generated_at,markets:data.markets});
  }catch(_){}
 }
 return snapshots;
}
module.exports={loadSnapshots};
