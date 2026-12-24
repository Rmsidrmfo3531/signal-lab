// A single definition for the forward simulation and the annual replay.
// The original V2 and live ledgers are never read as starting balances.
export const TRIAL_VARIANTS=Object.freeze({
 paper:{label:'가상 v2',gap:4,move:5,short:.75,depth:3,cap:10,rsi:true},
 live:{label:'실계좌형',gap:3,move:0,short:.5,depth:0,cap:10,rsi:true},
 A:{label:'A',gap:4,move:5,short:.5,depth:0,cap:10,rsi:true},
 B:{label:'B',gap:4,move:5,short:.5,depth:0,cap:10,rsi:false},
 C:{label:'C',gap:4,move:5,short:.5,depth:0,cap:5,rsi:false},
});
/** 단타 진입 조건 개선 (Sung 2026-12-22): the real-account rules with only the entry filter changed. `strict` is what the real
 * account uses now (gateio_scalp_adapter.mjs strictEntry), `live` what it used before. */
export const ENTRY_PROFILES=Object.freeze({
 live:{...TRIAL_VARIANTS.live,label:'이전 조건'},
 from75:{...TRIAL_VARIANTS.live,label:'75점부터',from75:true},
 strict:{...TRIAL_VARIANTS.live,label:'75점부터 + 4시간 횡보',from75:true,flat:true},
});
/** What the comparisons of today pay, and 가상 Gate with them (Sung 2026-12-25 07:22 "그렇게 해줘" to "가상 비교 표들도 실제 거래된 가격으로 체결을 세도록"): an order
 * is filled at the last traded price, not at the mark, and that many bp worse, as the real account's 118 trades to 2026-12-23 were
 * (research/scalp_fill_orders.md): the entry, an add, an exit by market, a final line. `fee`: REAL_FEE.paid. */
export const FILL_COSTS=Object.freeze({fee:.00047,entry:14,add:5,exit:12,stop:25});
/** 단타 추매 단계 비교 (2026-12-22, research/scalp_ladder_shape.md): the same coin limit split over other steps. Neon's check
 * found the advantage of the three-step shapes only in dear fills, so they are compared forward before the real account may
 * change. `strict` books take the real account's entries (a few a day), `wide` ones every signal from 75 points (more
 * trades, sooner). */
export const LADDER_PROFILES=Object.freeze(Object.fromEntries([['strict',true],['wide',false]].flatMap(([group,flat])=>
 [[4,2,4,6],[2,3,5],[1,3,5]].map(steps=>[`${group}-${steps.join('')}`,
  {...TRIAL_VARIANTS.live,label:steps.join('·'),group,from75:true,...(flat?{flat}:{}),steps,costs:FILL_COSTS}]))));
/** 추매 금액 늘리기 비교 (Sung 2026-12-24 "그럼 추매할 때마다 금액늘리기로 테스트해보자"; research/scalp_growing_adds.md): the real account's
 * entries and its coin limit, with a small first entry and every add bigger than the one before. Books and file of its own, so
 * the comparison above goes on undisturbed. The sixth step of grow6 lies about where the stop does (scalp_ladder.mjs caps the spacing for
 * four steps): one trade in two thousand fills it. */
export const GROW_PROFILES=Object.freeze(Object.fromEntries(Object.entries({now:[4,2,4,6],grow4:[1,2,4,9],grow6:[1,1,2,3,4,5]}).map(([id,steps])=>[id,
 {...TRIAL_VARIANTS.live,label:steps.join('·'),from75:true,flat:true,steps,costs:FILL_COSTS}])));
/** 추매 횟수 × 최대 포지션 (Sung 2026-12-24 14:05 "추매 횟수와 최대 포지션 개수도 각각 경우의 수 따져서 가상 비교에 넣어줘"; research/scalp_growing_adds.md): none to
 * five adds, each about twice the one before, on the same coin limit, and one, three, five or ten coins at once. One and three keep the
 * real account's 60 % of reserved margin (three also its two while a ladder adds); five and ten may reserve the whole account, no more. */
export const GRID_STEPS=Object.freeze([[1],[1,2],[1,2,4],[1,2,4,9],[1,2,4,8,16],[1,2,4,8,16,32]].map(Object.freeze)),GRID_OPEN=Object.freeze([1,3,5,10]);
export const gridId=(adds,open)=>`a${adds}m${open}`;
export const GRID_PROFILES=Object.freeze(Object.fromEntries(GRID_STEPS.flatMap((steps,adds)=>GRID_OPEN.map(open=>[gridId(adds,open),
 {...TRIAL_VARIANTS.live,label:`추매 ${adds}번 · 최대 ${open}개`,from75:true,flat:true,steps,costs:FILL_COSTS,coin:20,total:open>3?100:60,adds,open}]))));
/** The real account's Gate fees (its 100 trades to 2026-12-23: taker 0.05 %, maker 0.02 %; 0.047 % a fill on a trade that sells a fifth by
 * limit, 0.042-0.044 % over all of its fills): `paid` for every fill of the paper books, `plan` the rate the executor sets its take profit and breakeven stop with. The contract
 * list the books read before says 0.075 %. */
export const REAL_FEE=Object.freeze({plan:.0006,paid:.00047});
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

// Offline only. Do not change the live or forward ledgers when testing defenses.
export function defenseCases(){
 const controls=trialCases().filter(x=>['live','C'].includes(x.id));
 const base=controls[0].change;
 const add=(id,change)=>({id,change:{...base,...change}});
 return [...controls,
  ...[15,20,25,35,50].map(n=>add('stop'+n,{firstStopRoe:n})),
  ...[10,15,25,50].map(n=>add('drift'+n,{entryDriftBps:n})),
  add('halfFirst',{steps:[2,2,4,6],unitDivisor:16}),
  add('halfAll',{scale:.5}),
  add('wait5',{firstWaitMin:5}),
  add('wait5stop25',{firstWaitMin:5,firstStopRoe:25}),
  add('wait5stop35',{firstWaitMin:5,firstStopRoe:35}),
  add('wait5stop35stress',{firstWaitMin:5,firstStopRoe:35,firstStopExtraBps:300}),
  add('halfFirstStop25',{steps:[2,2,4,6],unitDivisor:16,firstStopRoe:25}),
  add('combo',{steps:[2,2,4,6],unitDivisor:16,firstStopRoe:25,entryDriftBps:15}),
  add('L5',{cap:5}),add('L5stop25',{cap:5,firstStopRoe:25}),
  add('L5wait5stop25',{cap:5,firstWaitMin:5,firstStopRoe:25})];
}

// Cache-only factorial comparison. The first seven IDs follow the proposed C
// comparisons. Fill the other two cells before repeating with half a first leg.
export function comboCases(){
 const base=trialCases().find(x=>x.id==='C').change;
 const grid=[[20,0],[10,0],[20,10],[10,10],[15,10],[10,15],[15,15],[15,0],[20,15]];
 return [false,true].flatMap(half=>grid.map(([maxMarginPct,entryDriftBps],i)=>({
  id:(i?'C-'+i:'C')+(half?'-H':''),
  change:{...base,maxMarginPct,...(entryDriftBps?{entryDriftBps}:{}),
   // Keep the original denominator. Later legs do not absorb the saved margin.
   ...(half?{steps:[2,2,4,6],unitDivisor:16}:{})}
 })));
}

// Reference arms keep their original portfolio caps. Paired guarded arms
// change only the daily loss rule, never the signal, fees or size grid.
export function preparationCases(){
 const c=comboCases().filter(x=>['C-3','C-5'].includes(x.id));
 const cases=[...c,...defenseCases().filter(x=>x.id==='halfAll')];
 for(const {id,change} of c)for(const pct of [5,7.5,10]){
  const name=id+'@'+pct;
  const settings={...change,maxMarginPct:pct,maxTotalMarginPct:15};
  cases.push({id:name,change:settings},{id:name+'G',change:{...settings,
   combinedPausePct:1,dayLimit:2,gateAddsHard:true,dailyRealizedLossPct:2}});
 }
 return cases;
}

// Historical C-4 comparison only. Use the same 15% coin budget and 10bp
// signal-close screen for every C-4 arm. The suffix changes one gate at a time.
// V measures participation in recent turnover, not historical order book depth.
export function c4Cases(){
 const live=trialCases().find(c=>c.id==='live');
 const original=comboCases().find(c=>c.id==='C-4');
 const rows=[live,...preparationCases().filter(c=>['C-3@5G','C-3@10G'].includes(c.id))];
 for(const total of [60,30,37.5,45]){
  const base=total===60?original:{id:'C-4@'+total,change:{...original.change,maxTotalMarginPct:total}};
  const daily={...base.change,combinedPausePct:1,dayLimit:2,dailyRealizedLossPct:2};
  const protectedCase={...daily,gateAddsHard:true};
  rows.push(base,
   {id:base.id+'E',change:daily},
   {id:base.id+'G',change:protectedCase},
   {id:base.id+'R',change:{...protectedCase,combinedPausePct:2,dayLimit:3,dailyRealizedLossPct:3}},
   {id:base.id+'V',change:{...protectedCase,turnShare:.01}});
 }
 return rows;
}

// Only lower the leverage selected from the original 5m signal. Unknown ATR
// leaves the historical control unchanged and is counted in the study.
export function hourlyCap(mode,atr){
 if(!Number.isFinite(atr)||atr<6)return Infinity;
 if(mode==='G'&&atr>=8)return 5;
 return mode==='A'||mode==='G'?7:Infinity;
}
export function atrCases(){
 const live=trialCases().find(x=>x.id==='live').change;
 return ['BASE','A','G'].map(id=>({id,change:id==='BASE'?live:{...live,hourly:id}}));
}

const c4={...TRIAL_VARIANTS.C,coin:15,total:30,drift:10};
const c4R={...c4,protect:true,pause:2,stop:3};
export const SEVEN_PROFILES={
 BASE:{...TRIAL_VARIANTS.live,label:'현행 실계좌형'},
 'C-4@30':{...c4,label:'C-4@30'},
 'C-4@30G':{...c4,protect:true,pause:1,stop:2,label:'C-4@30G'},
 'C-4@30R':{...c4R,label:'C-4@30R'},
 noDrift:{...c4R,drift:0,label:'30R · 이탈 허용'},
 liveATR:{...TRIAL_VARIANTS.live,hourly:'G',label:'현행 · ATR 차등'},
 rATR:{...c4R,cap:10,hourly:'G',label:'30R · ATR 차등'}
};
