'use strict';
const fs=require('node:fs'),path=require('node:path');
function buildBundle(sources){
 const engineFiles=['game_odds_engine.js','nba_possession_engine.js','nba_game_context.js','nba_spread_strength.js','nba_game_candidate.js','nfl_matchup_scenario.js'];
 const learning=sources['game_simulator_learning.js'],replay=sources['game_simulator_capture_replay.js'];
 const select=learning.slice(learning.indexOf('function selectNFL('),learning.indexOf('function grade('));
 const fingerprint=replay.slice(replay.indexOf('function canonical('),replay.indexOf('function forecast('));
 if(!select.includes('return {model:baseline,mode,errors}')||!fingerprint.includes("createHash('sha256')"))throw Error('Unexpected source layout');
 const modules=Object.fromEntries(engineFiles.map(p=>[p,sources[p]]));
 modules['game_simulator_learning.js']="const engine=require('./game_odds_engine');const MODES=['matchup-lineup','matchup','lineup','baseline'];\n"+select+"\nmodule.exports={selectNFL};";
 modules['game_simulator_capture_replay.js']="const {createHash}=require('node:crypto');\n"+fingerprint+"\nmodule.exports={fingerprint};";
 for(const p of ['game_simulator_capture_gateway.js','game_simulator_capture_gateway_store.js'])modules[p]=sources[p];
 let out="import * as nodeCrypto from 'node:crypto';\nconst factories=Object.create(null),cache=Object.create(null);\n";
 for(const [name,source] of Object.entries(modules)){if(!source)throw Error('Missing '+name);out+="factories["+JSON.stringify(name)+"]=function(module,exports,require){\n"+source+"\n};\n";}
 out+=`function require(name){if(name==='node:crypto')return nodeCrypto;let n=name.replace(/^\\.\\//,'');if(!n.endsWith('.js'))n+='.js';if(cache[n])return cache[n].exports;if(!factories[n])throw Error('Unknown bundled module '+n);const m={exports:{}};cache[n]=m;factories[n](m,m.exports,require);return m.exports;}
const {createGateway}=require('./game_simulator_capture_gateway');
const {createGatewayStore}=require('./game_simulator_capture_gateway_store');
const digest=nodeCrypto.createHash('sha256');
`;
 for(const name of engineFiles)out+="digest.update("+JSON.stringify(name+"\n")+").update("+JSON.stringify(sources[name])+").update('\\n');\n";
 return out+"const engineVersion=digest.digest('hex');\nexport {createGateway,createGatewayStore,engineVersion};\n";
}
const files=["game_odds_engine.js","nba_possession_engine.js","nba_game_context.js","nba_spread_strength.js","nba_game_candidate.js","nfl_matchup_scenario.js","game_simulator_learning.js","game_simulator_capture_replay.js","game_simulator_capture_gateway.js","game_simulator_capture_gateway_store.js"];
if(require.main===module){const root=path.join(__dirname,'..'),sources=Object.fromEntries(files.map(f=>[f,fs.readFileSync(path.join(root,f),'utf8')]));fs.writeFileSync(path.join(root,'supabase/functions/game-simulator-capture/capture_bundle.js'),buildBundle(sources));}
module.exports={buildBundle};
