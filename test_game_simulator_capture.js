'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCaptureService}=require('./game_simulator_capture_service');
const {createStore}=require('./game_simulator_capture_store');
const future=new Date(Date.now()+3600000).toISOString();
const result={runCount:100000,detailedGameCount:100000,audit:{passed:true},simulated:{home:110,away:105,homeWin:.6,awayWin:.4,tie:0}};
function fixture(){
 let calls=0,saves=0;
 const service=createCaptureService({loadFeeds:async()=>({games:{games:[{id:'1',status:'STATUS_SCHEDULED',date:future}]},injuries:{status:'ok',generated_at:new Date().toISOString()}}),version:async()=> 'test',api:{nbaGame:()=>({home:'A',away:'B'}),simulate:(m,market,n,seed)=>{assert.equal(n,100000);assert.deepEqual(market,{});calls++;return result;}},seed:()=>calls+1,store:{save:async x=>{saves++;assert.equal(x.result,result);return {id:String(saves)};}}});
 return {service,counts:()=>[calls,saves]};
}
test('each press runs and saves a fresh forecast',async()=>{const f=fixture();const a=await f.service({sport:'NBA',gameId:'1'}),b=await f.service({sport:'NBA',gameId:'1'});assert.notEqual(a.seed,b.seed);assert.notEqual(a.captureId,b.captureId);assert.deepEqual(f.counts(),[2,2]);});
test('client cannot submit a forecast or model',async()=>{const f=fixture();await assert.rejects(f.service({sport:'NBA',gameId:'1',forecast:{}}));assert.deepEqual(f.counts(),[0,0]);});
test('unknown matchup rejected',async()=>{const f=fixture();await assert.rejects(f.service({sport:'NBA',gameId:'2'}));assert.deepEqual(f.counts(),[0,0]);});
test('store rejects incomplete simulation and postgame capture',async()=>{const store=createStore({url:'https://example.com',key:'test',fetchImpl:async()=>{throw Error('unexpected write');}});const input={sport:'NBA',gameId:'1',startsAt:future,modelVersion:'test',model:{},result};await assert.rejects(store.save({...input,result:{...result,runCount:99999}}),/integrity/);await assert.rejects(store.save({...input,startsAt:'2000-01-01'}),/pregame/);});
test('store persists displayed means and requires receipt',async()=>{const store=createStore({url:'https://example.com',key:'test',fetchImpl:async(url,opts)=>{const row=JSON.parse(opts.body);assert.equal(row.forecast.margin,5);assert.equal(row.forecast.total,215);assert.equal(row.draws,100000);return {ok:true,json:async()=>[{id:'saved'}]};}});assert.equal((await store.save({sport:'NBA',gameId:'1',startsAt:future,modelVersion:'test',model:{},result})).id,'saved');});

test('NFL uses trusted slate and saves full new simulation',async()=>{
 const model={home:'A',away:'B'},game={game_id:'n1',kickoff_at:future};
 let saved=0;
 const service=createCaptureService({loadFeeds:async sport=>{assert.equal(sport,'NFL');return {slate:{games:[game],season:2026,week:14},history:[],lineupHistory:[]};},version:async()=> 'nfl-test',api:{nflGame:(g)=>{assert.equal(g,game);return model;},simulate:(m,market,n)=>{assert.equal(m,model);assert.deepEqual(market,{});assert.equal(n,100000);return result;}},store:{save:async x=>{assert.equal(x.sport,'NFL');assert.equal(x.result,result);saved++;return {id:'nfl-save'};}}});
 assert.equal((await service({sport:'NFL',gameId:'n1'})).captureId,'nfl-save');assert.equal(saved,1);
});
test('storage failure cannot produce a successful receipt',async()=>{
 const store=createStore({url:'https://example.com',key:'test',fetchImpl:async()=>({ok:false,status:503})});
 await assert.rejects(store.save({sport:'NBA',gameId:'1',startsAt:future,modelVersion:'test',model:{},result}),/503/);
});
