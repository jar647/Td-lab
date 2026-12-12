'use strict';
// Capture one predetermined, unpriced research ticket per sport using the
// existing 100k engine. Never send betting recommendations or place wagers.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const engine=require('../game_odds_engine');
const {evaluate,generateResearchSlate}=require('../game_parlay');

const HOUR=3600000;
const files={
 NFL:['game_picks','game_picks_backtest'],
 NBA:['nba_games','nba_injuries','nba_rosters','nba_game_context']
};
function hash(contents){return crypto.createHash('sha256').update(contents).digest('hex');}
function capture(sport,feeds,{now=Date.now,api=engine,settings=null}={}){
 if(!Object.hasOwn(files,sport))throw Error('Choose NFL or NBA');
 const nba=sport==='NBA',opened=now(),[slate,history,rosters,gameContext]=feeds;
 const freshLimit=nba?12:24;
 const published=Date.parse(slate?.generated_at);
 const base={schema:settings?2:1,sport,openedAt:new Date(opened).toISOString(),
  scope:settings?'APP_SIMULATION_ONLY':'PREDECLARED_UNPRICED_RESEARCH',
  ...(settings?{settings}:{}),sourceTimestamps:feeds.map(f=>f?.generated_at??null)};
 if(!Number.isFinite(published)||published>opened||opened-published>freshLimit*HOUR)
  return {...base,status:'SKIP_STALE_SLATE'};
 const tip=g=>Date.parse(nba?g.date:g.kickoff_at),id=g=>String(nba?g.id:g.game_id);
 const candidates=(slate.games||[]).filter(g=>(nba?g.id:g.game_id)&&g.home&&g.away&&
   (!nba||g.status==='STATUS_SCHEDULED')&&tip(g)>=opened+30*60000&&tip(g)<=opened+(nba?24:72)*HOUR)
  .sort((a,b)=>tip(a)-tip(b)||id(a).localeCompare(id(b)));
 if(!candidates.length)return {...base,status:'SKIP_NO_UPCOMING_GAME'};
 const skipped=[],sims=[];
 let next,game;
 for(const target of candidates){
  if(tip(target)<=now()){skipped.push({gameId:id(target),reason:'Game already started'});continue;}
  try{
   const prepared=nba?api.nbaGame(target,slate,{injuries:history,rosters,gameContext,integrateStrength:true}):
    api.nflGame(target,history,{season:slate.season,week:slate.week,generatedAt:slate.generated_at,live:true});
   if(nba&&(!prepared.possessionModel?.strengthAnchor||prepared.rotationFallback||prepared.possessionModel.uncertain?.length)){
    const reason=prepared.rotationFallback?.reason||prepared.strengthError||
     (prepared.possessionModel?.uncertain?.length?'Uncertain rotation: '+prepared.possessionModel.uncertain.join(', '):'Strength anchor unavailable');
    skipped.push({gameId:id(target),reason});continue;
   }
   if(!settings){next=target;game=prepared;break;}
   const result=api.simulate(prepared,{},100000,6472026,{captureJointScores:true});
   // Validate paired bins now so a failed fixture does not invalidate the slate.
   evaluate([{id:id(target),result}],[{gameId:id(target),market:'ML',side:'home'}]);
   sims.push({id:id(target),result,kickoff:tip(target)});
  }catch(error){skipped.push({gameId:id(target),reason:String(error.message||error)});}
 }
 if(settings){
  const finished=now();
  const eligible=sims.filter(g=>{
   if(g.kickoff>finished)return true;
   skipped.push({gameId:g.id,reason:'Game started before ticket could be frozen'});
   return false;
  });
  const best=eligible.length?generateResearchSlate(eligible,settings).best:null;
  if(!best)return {...base,status:'SKIP_NO_COMPATIBLE_APP_TICKET',skipped,
   simulations:eligible.map(g=>({gameId:g.id,runs:g.result.runCount,model:g.result.simulationMethod}))};
  const byId=new Map(eligible.map(g=>[g.id,g]));
  const legs=best.legs.map(l=>({...l,p:l.win,kickoff:new Date(byId.get(l.gameId).kickoff).toISOString()}));
  return {...base,status:'CAPTURED',skipped,capturedAt:new Date(finished).toISOString(),legs,
   simulations:eligible.map(g=>({gameId:g.id,runs:g.result.runCount,model:g.result.simulationMethod})),
   joint:best.allWin,independenceControl:legs.reduce((p,l)=>p*l.p,1),
   limitations:['Research lines are derived from the simulated scores. No sportsbook offers.',
    'The independence control uses these same selected legs; it does not select a competing ticket.',
    'Collection is limited to the upcoming capture window and supported pregame inputs.']};
 }
 if(!game)return {...base,status:nba?'SKIP_NBA_ROTATION_OR_STRENGTH_UNAVAILABLE':'SKIP_NFL_MODEL_UNAVAILABLE',skipped};
 const kickoff=new Date(tip(next)).toISOString();
 const trials=api.simulate(game,{},100000,6472026,{captureJointScores:true});
 const finished=now();
 if(finished>=tip(next))return {...base,status:'SKIP_GAME_STARTED_BEFORE_CAPTURE',gameId:id(next),kickoff};
 const pair=[{gameId:id(next),kickoff,market:'ATS',side:'home',line:nba?-4.5:-3.5},
  {gameId:id(next),kickoff,market:'TOTAL',side:'over',line:nba?224.5:44.5}];
 const fixed=[{id:id(next),result:trials}];
 const legs=pair.map(l=>({...l,p:evaluate(fixed,[l]).allWin}));
 return {...base,status:'CAPTURED',skipped,capturedAt:new Date(finished).toISOString(),gameId:id(next),kickoff,
  runs:trials.runCount,model:trials.simulationMethod,legs,
  joint:evaluate(fixed,legs).allWin,independenceControl:legs.reduce((p,l)=>p*l.p,1),
  limitations:['Fixed research lines without a verified sportsbook offer.',
   'NFL baseline may miss lineup changes. NBA requires supported possession and strength inputs.',
   'Compares paired-score dependence with independent marginals on the same predeclared ticket.']};
}
if(require.main===module){
 const [sport,out,dir='data',policy]=process.argv.slice(2);
 if(!Object.hasOwn(files,sport)||!out)throw Error('Usage: node scripts/capture_game_parlay_research.cjs NFL|NBA new-report.json [data directory] [--app]');
 const inputs=files[sport].map(name=>{const file=path.join(dir,name+'.json');
  if(!fs.existsSync(file)&&name==='nba_game_context')return null;
  return fs.readFileSync(file,'utf8');
 });
 if(policy&&policy!=='--app')throw Error('Unknown capture policy');
 const settings=policy==='--app'?{size:3,mode:'mixed',markets:['ML','ATS','TOTAL']}:null;
 const report=capture(sport,inputs.map(x=>x===null?null:JSON.parse(x)),{settings});
 report.inputHashes=Object.fromEntries(files[sport].map((name,i)=>[name,inputs[i]===null?null:hash(inputs[i])]));
 const code=['game_odds_engine.js','game_parlay.js','scripts/capture_game_parlay_research.cjs',
  ...(sport==='NBA'?['nba_possession_engine.js','nba_spread_strength.js','nba_game_context.js']:[])];
 report.codeHashes=Object.fromEntries(code.map(file=>[file,hash(fs.readFileSync(path.join(__dirname,'..',file)))]));
 fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 console.log(sport+' '+report.status);
}
module.exports={capture};
