(function(root,factory){const c=typeof module==='object'&&module.exports;const api=factory(c?require('./leakline_nba_engine'):root.LeakLineNBA);if(c)module.exports=api;else root.LeakLineDefenseData=api;})(globalThis,function(engine){
'use strict';
const finite=Number.isFinite;
const markets=engine.markets,positions=engine.positions;
function build(games,{season,asOf,profiles=['all']}={}){
 const cutoff=Date.parse(asOf);
 if(!Array.isArray(games)||!season||!finite(cutoff)||!Array.isArray(profiles)||!profiles.length||new Set(profiles).size!==profiles.length||profiles.some(p=>typeof p!=='string'||!p))throw Error('Invalid defensive data request');
 const rows=[],rejected=[],seen=new Set();
 for(const g of games){
 if(g.season!==season)continue;
 const date=Date.parse(g.date);
 if(!finite(date)||date>=cutoff)continue;
 const key=JSON.stringify([g.team,g.gameId]);
 if(seen.has(key))throw Error('Duplicate defensive game: '+key);seen.add(key);
 if(g.verified!==true||!g.team||!g.gameId||!g.source||!g.possessionSource||!finite(g.possessions)||g.possessions<=0||!Array.isArray(g.buckets)){rejected.push({key,reason:'Missing verified team-game possessions or evidence'});continue;}
 const buckets=new Map();
 for(const b of g.buckets){
 const k=JSON.stringify([b.position,b.profile]);
 if(buckets.has(k))throw Error('Duplicate positional/profile bucket: '+key+' '+k);
 buckets.set(k,b);
 }
 for(const profile of profiles){
 // Zero events must be explicitly supplied by the source, never inferred from missing rows.
 const group=positions.map(position=>buckets.get(JSON.stringify([position,profile])));
 if(group.some(b=>!b||b.verified!==true||!b.source||!['PTS','REB','AST','3PM'].every(m=>finite(b[m])&&b[m]>=0))){rejected.push({key,profile,reason:'Incomplete verified position/profile coverage'});continue;}
 for(const b of group){
 const values={PTS:b.PTS,REB:b.REB,AST:b.AST,'3PM':b['3PM'],PRA:b.PTS+b.REB+b.AST};
 for(const market of markets)rows.push({team:g.team,gameId:g.gameId,date:g.date,season,position:b.position,profile,market,allowed:values[market],possessions:g.possessions,positionMethod:g.positionMethod??null,possessionMethod:g.possessionMethod??null,verified:true,source:[g.source,g.possessionSource,b.source]});
 }
 }
 }
 return {rows,rejected,asOf,season};
}
return {build};
});