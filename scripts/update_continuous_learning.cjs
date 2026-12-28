'use strict';
const fs=require('node:fs'),path=require('node:path');
const dir=path.resolve(__dirname,'../data/recommendations');
const {activePicks}=require('../recommendation_ledger');
const {learn}=require('../continuous_learning');
const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
const stateFile=path.join(dir,'learning_state.json');
const {state,report}=learn(activePicks(read('ledger.json').picks),fs.existsSync(stateFile)?read('learning_state.json'):null,Date.now());
for(const [name,value] of [['learning_state.json',state],['learning_report.json',report]]) {
  const target=path.join(dir,name),tmp=target+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,target);
}
console.log('Learning report:',JSON.stringify(report.sports.map(s=>({sport:s.sport,tracked:s.tracked,probabilitySample:s.probabilitySample}))));

const calibration=require('../probability_calibration');
const candidateFile=path.join(dir,'nba_candidate_learning.json'),calibrationFile=path.join(dir,'calibration_state.json');
const inputs=[...(fs.existsSync(candidateFile)?read('nba_candidate_learning.json').rows:[]),...(fs.existsSync(path.join(dir,'nfl_candidate_learning.json'))?read('nfl_candidate_learning.json').rows:[]),...(fs.existsSync(path.join(dir,'full_scale_candidate_settlements.json'))?read('full_scale_candidate_settlements.json').rows:[])];
const advanced=calibration.run(activePicks(read('ledger.json').picks),inputs,fs.existsSync(calibrationFile)?read('calibration_state.json'):null,Date.now());
for(const [name,value] of [['calibration_state.json',advanced.state],['calibration_report.json',advanced.report]]) {
  const target=path.join(dir,name),tmp=target+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,target);
}
console.log('Prospective calibration:',JSON.stringify({usableRows:advanced.report.usableRows,groups:advanced.report.groups.length,frozen:advanced.state.forecasts.length,review:advanced.report.groups.filter(g=>g.status==='REVIEW_CANDIDATE').length}));

require('./update_hit_rate_records.cjs');
require('./update_closing_price_value.cjs');
