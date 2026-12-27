// Locked after discovery through 2025-12. Pure definitions shared by history & paper research.
// A percentage is in units of 1%, an execution offset in units of one basis point.
const value = x => Number.isFinite(x) && x > 0;
export const eitherRange = w => w.x?.trend === 'range' || w.btc?.trend === 'range';
export const tierTarget = (_, filled) => Math.min(3, 0.8 * filled);
export const recoveryTarget = (_, filled) => filled === 1 ? 1.2 : 3;
export const rangeTarget = w => Math.max(0.8, Math.min(3, 0.3 * w.movePct));
// Approximate the distance to the reversal candle's extreme. This is a percentage
// of the closing price. Use the same formula on the tape and on new observations.
export const retestDistance = w => Number.isFinite(w.retracedPct) && value(w.movePct)
  ? Math.max(0.4, Math.min(4, w.retracedPct * w.movePct / 100)) : NaN;
const basis = {
  steps: Object.freeze([1,3,5]), gap: 4, cap: 5, partial: 100, patience: 30,
  entry: 'limit', offset: 2,
};
const broader = {trend: 'known', filter: eitherRange};
const step = {...basis, ...broader, target: tierTarget};
const retest = {...basis, limitDistance: retestDistance, filter: w => value(retestDistance(w)), target: rangeTarget};

export const finalists = Object.freeze({
  current: {},
  half: {coin: 10},
  grow: {steps: Object.freeze([1,2,4,9])},
  step,
  recover: {...step, target: recoveryTarget},
  retest,
  stepFlat: {...basis, target: tierTarget},
  // Keep the narrower condition for the highest-conviction signal, otherwise
  // use a deeper order. This combination is an additional prospective test.
  blend: {...step,
    filter: w => eitherRange(w) && (w.x.trend !== 'range' || value(retestDistance(w))),
    limitDistance: w => w.x.trend === 'range' ? retestDistance(w) : 2,
    target: (w,n) => w.x.trend === 'range' ? rangeTarget(w) : tierTarget(w,n)},
});
export const diagnostics = {
  legacy: {trend: 'legacy'},
  ...Object.fromEntries([1.5,2.5,3].map(offset => ['distance'+offset, {...step, offset}])),
  ...Object.fromEntries([15,60].map(patience => ['wait'+patience, {...step, patience}])),
  ...Object.fromEntries([0.2,0.4].map(mult => ['take'+mult, {...retest, target:w => Math.max(0.8,Math.min(3,w.movePct*mult))}])),
  ...Object.fromEntries([3,7].map(cap => ['cap'+cap, {...step,cap}])),
  direct: {...step,entry:'market'},
  baselineOrderOnly: {entry:'limit',offset:2,patience:30},
  stepsOnly: {steps:basis.steps},
  stepOldMix: {...step,steps:[4,2,4,6]},
  stepOriginalExit: {...step,partial:20,target:null},
  stepFixedExit: {...step,target:null},
  stepAny: {...step,filter:null},
  stepKnownBtc: {...step,filter:w => w.btc?.trend === 'range'},
  stepCrisis: {...step,filter:w => eitherRange(w) && (w.d < 0 ||
    (Number.isFinite(w.dd48h) && w.dd48h > -50 && w.retracedPct >= 12))},
  stepHalf: {...step,coin:10},
  stepSmall: {...step,coin:15},
  stepBtcHalf: {...step,size:w => w.x.trend === 'range' ? 1 : 0.5},
  stepNoRsi: {...step,noRsi:true},
  stepOneSide: {...step,sideLimit:1},
  stepNoAdds: {...step,adds:'none'},
  stepLimitAdds: {...step,adds:'limit'},
  stepNoDelay: {...step,adds:'market'},
  retestFixedExit: {...retest,target:null},
  retestOriginalExit: {...retest,partial:20,target:null},
  retestSmall: {...retest,coin:15},
  retestWide: {...retest,trend:'known',filter:w => eitherRange(w) && value(retestDistance(w))},
  retestQuick: {...retest,target: tierTarget},
  retestFixedDistance: {...basis,target:rangeTarget},
  retestDirect: {...retest,entry:'market'},
};

export const stresses = {
  standard: {},
  compound: {compound:true},
  extra10: {costs:{extra:10}},
  rough: {costs:{entry:25, add:15, stop:60, tradeThrough:10, exit:20}},
  skipBar: {deferFirstFill:true, deferFirstTake:true},
  delayed: {delay:5},
  runner: {carryRunner:true},
  taker: {costs:{maker:0.0005, tradeThrough:15}},
};
