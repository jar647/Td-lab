'use strict';
const assert=require('node:assert/strict');
const {nbaJoint}=require('./research_slip');
const {mount}=require('./quick_slip_smart');
const now=Date.parse('2026-12-01T20:00:00Z'),stamp=new Date(now).toISOString();
function candidate(id,gameId='g',wins=600,offset=0){
 const game={id:gameId,home:gameId==='g'?'A':'C',away:gameId==='g'?'B':'D',date:new Date(now+3*3600000).toISOString(),status:'STATUS_SCHEDULED'};
 return {key:id,playerId:id,name:id,gameId,game,team:game.home,opponent:game.away,market:'points',side:'over',eligible:true,score:90,line:14.5,
 samples:Array.from({length:1000},(_,i)=>((i+offset)%1000)<wins?20:10),outcomeSetId:gameId+'-batch',
 inputTimes:{games:stamp,injuries:stamp,rosters:stamp},roleEvidence:{playerId:id,team:game.home,eligible:true,roleStatus:'SUPPORTED',status:'ACTIVE',projectedMinutes:30,minutesLow:29,minutesHigh:31,historyGames:10,holdReasons:[]}};
}
const a=candidate('a'),b=candidate('b','g',550),c=candidate('c','h',600);
const pick=c=>({key:c.key,sport:'NBA',player:c.name,playerId:c.playerId,team:c.team,opponent:c.opponent,gameId:c.gameId,market:c.market,marketKey:c.market,side:'over',line:c.line,recommendationLine:c.line,researchScore:c.score,recommendation:'OVER '+c.line+' points'});
const rows=[a,b,c],picks=rows.map(pick),payload={ready:true,candidates:rows};
let r=nbaJoint(picks.slice(0,2),payload,now);assert.equal(r.win,.55);assert.equal(r.groups[0].sampleCount,1000);assert.equal(r.independentGames,false);assert.equal(r.expires,now+90*60000);
r=nbaJoint(picks,payload,now);assert.equal(r.win,.55*.6);assert.equal(r.independentGames,true);
assert.equal(nbaJoint([{...picks[0],recommendationLine:19.5},picks[1]],payload,now).win,.55);
assert.equal(nbaJoint([{...picks[0],recommendationLine:20.5},picks[1]],payload,now).win,0);
assert.equal(nbaJoint([{...picks[0],recommendationLine:20},picks[1]],payload,now).push,.55);
assert.throws(()=>nbaJoint([picks[0],{...picks[1],playerId:'wrong'}],payload,now));
assert.throws(()=>nbaJoint(picks,{...payload,ready:false},now));
assert.throws(()=>nbaJoint(picks,payload,now+100*60000));
assert.throws(()=>nbaJoint(picks,{...payload,candidates:[a,{...b,outcomeSetId:'wrong'},c]},now));
function fakeNode(){return {innerHTML:'',textContent:'',listeners:{},addEventListener(k,fn){this.listeners[k]=fn;}}}
async function ui(){
 let current=picks.slice(0,2),changed,resolve;const nodes={};
 const joint=fakeNode(),out=fakeNode();out.querySelector=()=>joint;
 const host=fakeNode();host.querySelector=k=>k==='[data-smart-results]'?out:(nodes[k]??=fakeNode());
 const slip={getPicks:()=>current,onChange:fn=>{changed=fn}};
 const view=mount({host,slip,sport:'NBA',now:()=>now,getJoint:()=>new Promise(r=>{resolve=r})});
 nodes['[data-smart-build]'].listeners.click();
 assert(out.innerHTML.indexOf('data-smart-joint')<out.innerHTML.indexOf('Why these marks?'));
 assert.match(joint.textContent,/Calculating/);
 resolve(nbaJoint(current,payload,now));await Promise.resolve();
 assert.match(joint.innerHTML,/55\.0%/);assert.match(joint.innerHTML,/Shared game outcomes/);
 view.invalidate();assert.match(joint.textContent,/expired/);
 view.analyze();const old=resolve;current=[picks[0]];changed();joint.innerHTML='';old(nbaJoint(picks.slice(0,2),payload,now));await Promise.resolve();assert.equal(joint.innerHTML,'');
 console.log('Inline Smart Slip exact joint rate: same-game dependence, independent groups, changed lines, pushes, stale sources, missing legs, placement, and async invalidation PASS');
}
ui().catch(e=>{console.error(e);process.exitCode=1;});
