import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openCache,select,valid} from './scripts/leakline_season_cache.mjs';
const dir=await mkdtemp(join(tmpdir(),'leakline-cache-'));
try{
const season='2026-27',schedule=['0022600001','0022600002'].map(gameId=>({gameId,gameDateTimeUTC:'2026-11-01T00:00:00Z'}));
const g=schedule[0],id=g.gameId;
const entry={season,gameId:id,date:g.gameDateTimeUTC,game:{gameId:id,gameStatus:3},boxSource:'https://cdn.nba.com/static/json/liveData/boxscore/boxscore_'+id+'.json',pbpSource:'https://cdn.nba.com/static/json/liveData/playbyplay/playbyplay_'+id+'.json',actions:[{actionNumber:1}],mapped:{}};
assert.equal(valid(entry,g,season),true);
assert.equal(valid({...entry,season:'2025-26'},g,season),false);
assert.equal(valid({...entry,pbpSource:'https://invalid.example'},g,season),false);
let cache=await openCache(dir,season,schedule);assert.equal(select(schedule,cache.records,1)[0].gameId,id);
await cache.save(entry,g);cache=await openCache(dir,season,schedule);assert.equal(cache.records.size,1);
assert.equal(select(schedule,cache.records,1)[0].gameId,schedule[1].gameId);
await writeFile(join(dir,season,schedule[1].gameId+'.json'),'invalid');
assert.equal((await openCache(dir,season,schedule)).records.size,1);
await assert.rejects(()=>cache.save({...entry,date:'wrong'},g));
console.log('LeakLine incremental season cache fixtures passed');
}finally{await rm(dir,{recursive:true,force:true});}
