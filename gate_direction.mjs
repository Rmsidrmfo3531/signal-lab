// Gate scalp entry preference. The mode does not arm a strategy or change position management.
export const GATE_DIRECTIONS=Object.freeze(['AUTO','LONG','SHORT']);
export function currentPreference(store){
 const row=store?.directionPreference;
 return row&&GATE_DIRECTIONS.includes(row.mode)?{mode:row.mode,revision:row.revision,at:row.at}:{mode:'AUTO',revision:0,at:0};
}
export function changePreference(store,{mode,revision}={},now,save){
 const previous=currentPreference(store);
 if(!GATE_DIRECTIONS.includes(mode)||!Number.isSafeInteger(revision)||revision<0)return {status:400,error:'INVALID_DIRECTION'};
 if(previous.revision!==revision)return {status:409,error:'STALE_DIRECTION',preference:previous};
 if(mode===previous.mode)return {ok:true,preference:previous};
 const preference={mode,revision:revision+1,at:Math.max(now,previous.at)};
 const old=store.directionPreference;
 store.directionPreference=preference;
 try{save()}catch{
  store.directionPreference=old;
  return {status:500,error:'DIRECTION_WRITE_FAILED',preference:previous};
 }
 return {ok:true,preference};
}
export function entryDirectionSkip(mode,direction){
 return (mode==='LONG'||mode==='SHORT')&&mode!==direction?'DIRECTION_PREFERENCE':null;
}
