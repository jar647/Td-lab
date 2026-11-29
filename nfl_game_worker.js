/* Worker keeps 10k–100k correlated game simulations off the page thread. */
importScripts('./nfl_prop_weather.js?v=prop-weather-v2','./nfl_game_engine.js?v=prop-weather-v2');
self.onmessage=function(event){
 const {players,count,seed,selected,requestId,options}=event.data||{};
 try{
  const result=self.PropVaultGameEngine.simulate(players,count,seed,selected,options);
  self.postMessage({requestId,result});
 }catch(err){
  self.postMessage({requestId,error:String(err&&err.message||err)});
 }
};
