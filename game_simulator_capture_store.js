'use strict';
// Server only. Never bundle into GitHub Pages or accept browser-supplied forecasts.
const RUNS=100000;
function createStore({url,key,fetchImpl=globalThis.fetch}){
 if(!url||!key||typeof fetchImpl!=='function')throw Error('Server storage configuration missing');
 const base=new URL(url);
 if(base.protocol!=='https:')throw Error('HTTPS required');
 async function insert(table,row){
  const response=await fetchImpl(new URL('/rest/v1/'+table,base),{method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',Prefer:'return=representation'},body:JSON.stringify(row)});
  if(!response.ok)throw Error('Forecast storage HTTP '+response.status);
  const rows=await response.json();
  if(!Array.isArray(rows)||rows.length!==1)throw Error('Missing storage receipt');
  return rows[0];
 }
 return {async save({sport,gameId,startsAt,modelVersion,model,result,source='interactive'}){
  if(!['NBA','NFL'].includes(sport)||!gameId||!modelVersion||!model||!Number.isFinite(Date.parse(startsAt))||Date.now()>=Date.parse(startsAt))throw Error('Invalid pregame capture');
  if(result?.runCount!==RUNS||result?.detailedGameCount!==RUNS||result?.audit?.passed!==true)throw Error('Simulation integrity failure');
  const p=result.simulated;
  if(!p||![p.home,p.away,p.homeWin,p.awayWin,p.tie].every(Number.isFinite)||[p.homeWin,p.awayWin,p.tie].some(x=>x<0||x>1)||Math.abs(p.homeWin+p.awayWin+p.tie-1)>1e-8)throw Error('Invalid simulated scores or probabilities');
  return insert('game_simulator_forecasts',{sport,game_id:String(gameId),tipoff:startsAt,model_version:modelVersion,draws:RUNS,source,input_snapshot:model,forecast:{home:p.home,away:p.away,margin:Number((p.home-p.away).toFixed(1)),total:Number((p.home+p.away).toFixed(1)),probabilities:{home:p.homeWin,away:p.awayWin,tie:p.tie},margin_interval:p.margin,total_interval:p.total,pace:model.possessionModel?.pace??null}});
 }};
}
module.exports={createStore};
