import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
const validId=id=>typeof id==='string'&&/^002\d{7}$/.test(id);
export function valid(entry,g,season){
 const id=g?.gameId;
 return validId(id)&&entry?.season===season&&entry?.gameId===id&&entry.date===g.gameDateTimeUTC&&entry.game?.gameId===id&&entry.game.gameStatus===3&&entry.boxSource==='https://cdn.nba.com/static/json/liveData/boxscore/boxscore_'+id+'.json'&&entry.pbpSource==='https://cdn.nba.com/static/json/liveData/playbyplay/playbyplay_'+id+'.json'&&Array.isArray(entry.actions)&&entry.actions.length>0;
}
export async function openCache(dir,season,schedule){
 const records=new Map();
 if(!dir)return {records,save:async()=>{}};
 const root=join(dir,season);await mkdir(root,{recursive:true});
 for(const g of schedule){
 if(!validId(g.gameId))continue;
 try{const entry=JSON.parse(await readFile(join(root,g.gameId+'.json'),'utf8'));if(valid(entry,g,season))records.set(g.gameId,entry);}
 catch(e){if(e.code!=='ENOENT')console.warn('Ignoring unreadable cache '+g.gameId+': '+e.message);}
 }
 return {records,async save(entry,g){
 if(!valid(entry,g,season))throw Error('Invalid cache record');
 const target=join(root,g.gameId+'.json'),tmp=target+'.'+process.pid+'.tmp';
 await writeFile(tmp,JSON.stringify(entry));await rename(tmp,target);records.set(g.gameId,entry);
 }};
}
export function select(schedule,records,limit){return schedule.filter(g=>!records.has(g.gameId)).slice(0,limit);}
