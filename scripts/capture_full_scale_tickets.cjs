'use strict';
const fs=require('node:fs'),path=require('node:path'),sources=require('./recommendation_sources.cjs'),ledger=require('../recommendation_ledger'),learning=require('../parlay_ticket_learning'),full=require('../full_scale_ticket_capture');
const dir=path.resolve(__dirname,'../data/recommendations'),stateFile=path.join(dir,'full_scale_ticket_learning.json');
fs.mkdirSync(dir,{recursive:true});
const previous=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):null;
const startedAt=new Date().toISOString(),{tickets,coverage}=full.capture(sources.captureSources),now=Date.now(),state=learning.update(previous,tickets,sources.resultSources(),ledger.gradeOne,now);
for(const [name,value] of [['full_scale_ticket_learning.json',state],['full_scale_ticket_capture.json',{schema:1,startedAt,generatedAt:new Date(now).toISOString(),draws:full.COUNT,captured:tickets.length,coverage}]]){const file=path.join(dir,name);fs.writeFileSync(file+'.tmp',JSON.stringify(value,null,2)+'\n');fs.renameSync(file+'.tmp',file);}
console.log(JSON.stringify({draws:full.COUNT,captured:tickets.length,tracked:state.tickets.length,coverage}));
