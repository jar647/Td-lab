/* Calibration helpers for the NFL drive-score draw.
 * One calibration round, fitted to measured league rates and the measured
 * spread of stored real games. Research only; this is not a betting model.
 * The helpers keep the main random stream call count unchanged so every
 * player-prop outcome already produced stays the same.
 */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory();
 if(common)module.exports=api;
 root.PropShopNFLScoreCalibration=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const CALIBRATION={
  version:'nfl-drive-score-calibration-v1',
  // NFL 2024: 0.94 rushing TD per team-game on about 26.6 rush attempts.
  rushingTdPerRush:0.0353,
  // NFL 2024: 2.05 field-goal attempts and 1.72 made per team-game (83.9%).
  fieldGoalAttemptsPerTeam:2.05,
  fieldGoalMakeRate:0.84,
  // NFL 2025/2026: about 95.5% to 95.9% of extra points made.
  extraPointMakeRate:0.96,
  // 2025 had 10.6 drives per team; 2026 is about 11.0. Use 10.8.
  drivesPerTeam:10.8,
  playsPerDrive:5.6,
  // Same 1.5-point home edge used by the old score baseline.
  homeFieldPoints:1.5,
  // Expected non-passing offensive points per team used to spread the edge.
  homeFieldScoringPoints:12,
  // The measured new-draw spread was too wide (total SD 16.9, margin 16.4)
  // against real games (14.5 and 13.9). Damp rushing-TD draw variance to 0.65
  // of binomial variance; passing-TD draws stay untouched because they are
  // player-prop outcomes.
  rushingTdVarianceScale:0.65,
  // Small non-offensive score rate per team (defensive/return TD proxy),
  // fitted with the event rates above so the mean total matches 46.0 points.
  otherTouchdownsPerTeam:0.245
 };
 const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
 function venueMultiplier(isHome,calibration=CALIBRATION){
  const half=calibration.homeFieldPoints/2;
  const points=calibration.homeFieldScoringPoints>0?calibration.homeFieldScoringPoints:1;
  return clamp(1+(isHome?1:-1)*half/points,.85,1.15);
 }
 function countRolls(rolls,p){
  let count=0;
  for(const roll of rolls)if(roll<p)count++;
  return count;
 }
 // Uses all supplied uniform rolls so the main random stream keeps the same
 // call count. At scale 1 it equals the original binomial count. At a lower
 // scale it keeps the same mean with a narrower integer distribution.
 function dampedCount(rolls,p,varianceScale=1){
  const n=rolls.length;
  if(!n)return 0;
  const probability=clamp(p,0,1);
  const mean=n*probability;
  const sd=Math.sqrt(n*probability*(1-probability));
  if(!(varianceScale<1)||sd===0)return countRolls(rolls,probability);
  let sum=0;
  for(const roll of rolls)sum+=roll;
  const z=(sum-n*.5)/Math.sqrt(n/12);
  return clamp(Math.round(mean+z*sd*Math.max(0,varianceScale)),0,n);
 }
 function fieldGoalAttemptAndMakes(attemptRolls,makeRolls,attemptRate,makeRate){
  const n=Math.min(attemptRolls.length,makeRolls.length);
  let attempts=0,made=0;
  for(let i=0;i<n;i++){
   if(attemptRolls[i]<attemptRate){
    attempts++;
    if(makeRolls[i]<makeRate)made++;
   }
  }
  return {attempts,made};
 }
 function extraPointsMade(rolls,attempts,makeRate){
  let made=0;
  const n=Math.max(0,Math.min(attempts,rolls.length));
  for(let i=0;i<n;i++)if(rolls[i]<makeRate)made++;
  // More than 14 tries in one team-game is vanishingly rare. Keep the
  // remaining tries at the fitted make rate without adding random calls.
  return made+Math.max(0,attempts-n)*(makeRate>=.5?1:0);
 }
 function driveCount(plays,noise,calibration=CALIBRATION){
  return clamp(Math.round(plays/calibration.playsPerDrive+noise*.8),5,15);
 }
 function otherTouchdown(roll,calibration=CALIBRATION){
  return roll<calibration.otherTouchdownsPerTeam?1:0;
 }
 return {CALIBRATION,venueMultiplier,dampedCount,fieldGoalAttemptAndMakes,extraPointsMade,driveCount,otherTouchdown};
});
