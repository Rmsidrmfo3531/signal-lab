// A single definition for the forward simulation and the annual replay.
// The original V2 and live ledgers are never read as starting balances.
export const TRIAL_VARIANTS=Object.freeze({
 paper:{label:'가상 v2',gap:4,move:5,short:.75,depth:3,cap:10,rsi:true},
 live:{label:'실계좌형',gap:3,move:0,short:.5,depth:0,cap:10,rsi:true},
 A:{label:'A',gap:4,move:5,short:.5,depth:0,cap:10,rsi:true},
 B:{label:'B',gap:4,move:5,short:.5,depth:0,cap:10,rsi:false},
 C:{label:'C',gap:4,move:5,short:.5,depth:0,cap:5,rsi:false},
});
export const TRIAL_CAPITAL_KRW=9_000_000;
export const TRIAL_ENTRY_BPS=14;
export function trialCases(){
 // Additional annual controls separate the effects of leverage and removing the RSI points.
 const variants={...TRIAL_VARIANTS,A5:{...TRIAL_VARIANTS.A,cap:5},
  B7:{...TRIAL_VARIANTS.B,cap:7},B8:{...TRIAL_VARIANTS.B,cap:8}};
 return Object.entries(variants).map(([id,v])=>({id,change:{
  spacingMinPct:v.gap,shortMinMovePct:v.move,sideMult:{SHORT:v.short},deep:v.depth,
  ...(v.rsi?{}:{weights:{rsiExtreme:0}}),...(v.cap<10?{cap:v.cap}:{}),
  ...(id==='paper'?{closedSizing:true,availableCap:false}:{})
 }}));
}
