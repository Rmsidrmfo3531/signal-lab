// Concurrency / sizing grid of the multi-year study (user 2026-12-15 "추매중일 때 동시 2종목 하면 너무 순환이 없지 않나",
// "먼저 돌리기", "최대한 경우의 수를 생각해서 알려줘 정말 생각할 수 있는 최대한의 경우의 수"). Backtest only: nothing live
// reads this. Each ladder replay (one per size / line / step set) is picked again under many entry rules, so the grid costs
// a few replays and a few hundred cheap picks per quarter.
import {kstDay} from './long_backtest.mjs';

const MIN=60_000;

/**
 * The trades an entry rule takes from replayed rows, the same as daily_backtest's applyPortfolioRules (portfolioSkipReason)
 * with the rule's limits in place of the package's, plus:
 *  maxOpen (0 = none), whenAdding (cap while a ladder is adding; 0 = none), deepStep (the fill that makes a ladder "adding",
 *  2 = the package), maxSameSide (0 = none, also lowered to whenAdding while adding, as the package), maxLong / maxShort (per
 *  side, also lowered while adding), runnersCount (a runner keeps its slot), priority 'score' (signals of the same bar by
 *  score, highest first; else their order), and the package's loss cooldown / daily losses per coin (cfg).
 * Kept linear: the open trades only, losses per coin as they close.
 * @param {Array<object>} rows replayed trades ({symbol, direction, at, exitAt, fillTimes, runnerAt, net, open, score?})
 * @param {object} rule
 * @param {object} cfg the replay config (symbolLossCooldownMin, symbolDailyMaxLosses)
 */
export function gridPick(rows,rule,cfg={}){
 const prio=rule.priority==='score';
 const idx=rows.map((r,i)=>[r,i]);
 idx.sort((a,b)=>a[0].at-b[0].at||(prio?(Number(b[0].score)||0)-(Number(a[0].score)||0):0)||a[1]-b[1]);
 const maxOpen=Number(rule.maxOpen)||0,deepCap=Number(rule.whenAdding)||0,deepStep=Math.max(1,Number(rule.deepStep)||2);
 const maxSide=Number(rule.maxSameSide)||0,maxL=Number(rule.maxLong)||0,maxS=Number(rule.maxShort)||0,runners=Boolean(rule.runnersCount);
 const coolMin=Number(cfg.symbolLossCooldownMin)||0,maxDay=Number(cfg.symbolDailyMaxLosses)||0;
 const taken=[],losses=new Map();let open=[];
 for(const [r] of idx){
  const t=r.at;
  if(open.length){
   const keep=[];
   for(const x of open){if(t<x.exitAt){keep.push(x);continue}
    if(!x.open&&x.net<0){let l=losses.get(x.symbol);if(!l){l=[];losses.set(x.symbol,l)}l.push(x.exitAt)}}
   open=keep;
  }
  if(open.some(x=>x.symbol===r.symbol))continue;
  const active=runners?open:open.filter(x=>!(x.runnerAt!=null&&x.runnerAt<=t));
  const deep=active.some(x=>Array.isArray(x.fillTimes)&&x.fillTimes.length>=deepStep&&x.fillTimes[deepStep-1]<=t);
  const cap=v=>deep&&deepCap>0?Math.min(v,deepCap):v;
  if(maxOpen>0&&active.length>=cap(maxOpen))continue;
  const same=active.filter(x=>x.direction===r.direction).length;
  if(maxSide>0&&same>=cap(maxSide))continue;
  const sideMax=r.direction==='LONG'?maxL:maxS;
  if(sideMax>0&&same>=cap(sideMax))continue;
  if(coolMin>0||maxDay>0){
   const l=losses.get(r.symbol);
   if(l&&l.length){
    const day=kstDay(t);let dayLosses=0,last=0;
    for(const e of l){if(e>t)continue;if(kstDay(e)===day)dayLosses++;if(e>last)last=e}
    if(maxDay>0&&dayLosses>=maxDay)continue;
    if(coolMin>0&&last>0&&t-last<coolMin*MIN)continue;
   }
  }
  taken.push(r);open.push(r);
 }
 return taken;
}

const SIZES=[1,0.85,0.75,0.6,0.5];
const sizeTag=z=>`${Math.round(z*100)}`;
const sizeLabel=z=>z===1?'크기 1배':`크기 ${z}배`;
/** The rule of a total cap T and an adding cap W, same side at most min(3, T) (the package) or T. */
const capRule=(T,W,side)=>({maxOpen:T,whenAdding:W,deepStep:2,maxSameSide:side});

/**
 * The grid's replay settings (each a long-study spec with its rules in .grid) from the package's params B.
 * The base spec is the package (3 at once, 2 while adding, size 1) and carries the size-1 rules.
 */
export function slotGridSpecs(B){
 const out=[];
 const spec=(id,label,params,grid)=>({id,kind:'grid',label,type:'grid',detect:'base',params,filters:[],grid});
 const rule=(id,label,r,extra={})=>({id,label,rule:r,...extra});
 const pairs=[];for(let T=2;T<=6;T++)for(let W=1;W<=Math.min(T,5);W++)pairs.push([T,W]);
 const live=[[3,2],[4,3],[5,3]];
 for(const z of SIZES){
  const g=[],zt=sizeTag(z),zl=sizeLabel(z);
  for(const [T,W] of pairs){
   const sides=[...new Set([Math.min(3,T),T])];
   for(const S of sides){
    const sl=S===T?(T>3?' · 같은 방향 제한 없음':''):' · 같은 방향 3';
    g.push(rule(`g:${T}/${W}s${S}x${zt}`,`동시 ${T} · 추매 중 ${W}${sl} · ${zl}`,capRule(T,W,S),{group:'caps',size:z}));
   }
  }
  if(z>=0.75)for(const [T,W] of [[3,2],[4,2],[4,3],[5,3]])for(const d of [3,4])
   g.push(rule(`g:${T}/${W}d${d}x${zt}`,`동시 ${T} · 추매 중 ${W} (${d}단계 체결부터 추매 중) · ${zl}`,{...capRule(T,W,Math.min(3,T)),deepStep:d},{group:'deepStep',size:z}));
  if(z===1||z===0.75){
   for(const [T,W] of live){
    g.push(rule(`g:${T}/${W}rnx${zt}`,`동시 ${T} · 추매 중 ${W} · 러너도 보유 수에 셈 · ${zl}`,{...capRule(T,W,Math.min(3,T)),runnersCount:true},{group:'runners',size:z}));
    g.push(rule(`g:${T}/${W}scx${zt}`,`동시 ${T} · 추매 중 ${W} · 같은 봉 신호는 점수 순 · ${zl}`,{...capRule(T,W,Math.min(3,T)),priority:'score'},{group:'priority',size:z}));
   }
   for(const [T,W,L,S] of [[3,2,2,1],[3,2,3,1],[3,2,2,2],[4,3,3,1],[4,3,3,2],[4,3,2,2]])
    g.push(rule(`g:${T}/${W}L${L}S${S}x${zt}`,`동시 ${T} · 추매 중 ${W} · 롱 최대 ${L} · 숏 최대 ${S} · ${zl}`,{maxOpen:T,whenAdding:W,deepStep:2,maxSameSide:0,maxLong:L,maxShort:S},{group:'sides',size:z}));
  }
  out.push(spec(z===1?'base':`g:size${zt}`,z===1?'지금 설정':`${zl} (동시 3 · 추매 중 2)`,z===1?{...B}:{...B,budgetMult:z},g));
 }
 const other=[
  ['g:line60','최종선 −60%',{...B,fullStepLine:60}],['g:line90','최종선 −90%',{...B,fullStepLine:90}],
  ['g:steps224','사다리 2-2-4 (3단계)',{...B,steps:'2-2-4'}],['g:steps1236','사다리 1-2-3-6',{...B,steps:'1-2-3-6'}],
 ];
 for(const [id,label,params] of other)
  out.push(spec(id,`${label} (동시 3 · 추매 중 2)`,params,live.slice(1).map(([T,W])=>rule(`${id}|${T}/${W}`,`${label} · 동시 ${T} · 추매 중 ${W}`,capRule(T,W,3),{group:'withLadder',size:1}))));
 out.push(...holdGridSpecs(B));
 out.push(...comboGridSpecs(B));
 out.push(...sideSizeGridSpecs(B));
 return out;
}

/** Hold-time settings (user 2026-12-15 "유지 시간도 따져서 얼마나 포지션을 유지하는 게 제일 최적일지도"): the whole-ladder
 * cap (지금 16시간), the cap after the 4th fill (지금 4시간, from the last fill) and the runner's own cap after the partial
 * take-profit (지금 2시간), one at a time, the rest as they are. 0 = no such cap (the 16-hour cap still holds). The replay
 * reads bars to 25 hours after a signal, so no cap goes past 24 hours. */
export const HOLD_GRID=Object.freeze({
 maxHoldMin:Object.freeze([240,360,480,600,720,840,1080,1200,1440]),
 fullHoldMin:Object.freeze([60,120,180,360,480,0]),
 runnerHoldMin:Object.freeze([30,60,90,180,240,0]),
});
const hm=m=>m%60?`${Math.floor(m/60)?`${Math.floor(m/60)}시간 `:''}${m%60}분`:`${m/60}시간`;
export function holdGridSpecs(B){
 const spec=(id,label,params)=>({id,kind:'grid',group:'hold',label,type:'grid',detect:'base',params,filters:[],grid:[]});
 const out=[];
 for(const m of HOLD_GRID.maxHoldMin)if(m!==Number(B.maxHoldMin))out.push(spec(`g:hold${m}`,`최대 보유 ${hm(m)}`,{...B,maxHoldMin:m}));
 for(const m of HOLD_GRID.fullHoldMin)out.push(spec(`g:full${m}`,m?`4단계 체결 후 보유 ${hm(m)}`:'4단계 체결 후 보유 제한 없음 (최대 보유만)',{...B,fullHoldMin:m}));
 for(const m of HOLD_GRID.runnerHoldMin)out.push(spec(`g:runner${m}`,m?`러너 보유 ${hm(m)}`:'러너 보유 제한 없음 (최대 보유만)',{...B,runnerHoldMin:m}));
 return out;
}

/** The combination check (user 2026-12-16 "함께 시험하기"): part 1's pick (first entry 2x, steps 4·2·4·6), the final line
 * −60% after the 4th step and the 3-hour cap after the 4th fill were each better alone and never run together. Each pair, all
 * three, all three with a 6-hour whole-ladder cap, and all three under the 4/2 · same side 3 caps. Backtest only. */
export const COMBO_GRID=Object.freeze([
 {id:'c:first2',label:'첫 진입 2배 (4·2·4·6)',change:{steps:'4-2-4-6'}},
 {id:'c:first2+line60',label:'첫 진입 2배 + 최종선 −60%',change:{steps:'4-2-4-6',fullStepLine:60}},
 {id:'c:first2+full180',label:'첫 진입 2배 + 4단계 후 보유 3시간',change:{steps:'4-2-4-6',fullHoldMin:180}},
 {id:'c:line60+full180',label:'최종선 −60% + 4단계 후 보유 3시간',change:{fullStepLine:60,fullHoldMin:180}},
 {id:'c:all3',label:'첫 진입 2배 + 최종선 −60% + 4단계 후 보유 3시간',change:{steps:'4-2-4-6',fullStepLine:60,fullHoldMin:180}},
 {id:'c:all3+hold360',label:'위 3가지 + 최대 보유 6시간',change:{steps:'4-2-4-6',fullStepLine:60,fullHoldMin:180,maxHoldMin:360}},
 // The best combination with the long and short sizes at one ratio (user 2026-12-16 "같이 돌려줘").
 {id:'c:best+L75S75',label:'최고 조합 (3가지 + 보유 6시간) · 롱·숏 0.75배',change:{steps:'4-2-4-6',fullStepLine:60,fullHoldMin:180,maxHoldMin:360,longMult:0.75,shortMult:0.75}},
 {id:'c:best+L100S100',label:'최고 조합 (3가지 + 보유 6시간) · 롱·숏 1배',change:{steps:'4-2-4-6',fullStepLine:60,fullHoldMin:180,maxHoldMin:360,longMult:1,shortMult:1}},
 // Short 0.5 / 0.75 / 1x on the best combination, with the long as it is (1x) and at 1.25x (user 2026-12-16 "롱 크기 시험 +
 // 최고 조합 추가 시험 때 같이 비교를 해"). Backtest only; live sizes unchanged.
 {id:'c:best+S75',label:'최고 조합 · 롱 1배 · 숏 0.75배',change:{steps:'4-2-4-6',fullStepLine:60,fullHoldMin:180,maxHoldMin:360,shortMult:0.75}},
 {id:'c:best+L125',label:'최고 조합 · 롱 1.25배 · 숏 0.5배',change:{steps:'4-2-4-6',fullStepLine:60,fullHoldMin:180,maxHoldMin:360,longMult:1.25}},
 {id:'c:best+L125S75',label:'최고 조합 · 롱 1.25배 · 숏 0.75배',change:{steps:'4-2-4-6',fullStepLine:60,fullHoldMin:180,maxHoldMin:360,longMult:1.25,shortMult:0.75}},
 {id:'c:best+L125S100',label:'최고 조합 · 롱 1.25배 · 숏 1배',change:{steps:'4-2-4-6',fullStepLine:60,fullHoldMin:180,maxHoldMin:360,longMult:1.25,shortMult:1}},
]);
export function comboGridSpecs(B){
 return COMBO_GRID.map(c=>({id:c.id,kind:'grid',group:'combo',label:c.label,type:'grid',detect:'base',params:{...B,...c.change},filters:[],
  grid:c.id==='c:all3'?[{id:'c:all3|4/2s3',label:`${c.label} · 동시 4 · 추매 중 2 · 같은 방향 3`,rule:capRule(4,2,3),group:'combo',size:1}]
   // The best combination with the caps that were better alone (4 at once, 3 while adding, long / short at most 2 each).
   :c.id==='c:all3+hold360'?[{id:'c:best|4/3L2S2',label:`${c.label} · 동시 4 · 추매 중 3 · 롱·숏 각 최대 2`,rule:{maxOpen:4,whenAdding:3,deepStep:2,maxSameSide:0,maxLong:2,maxShort:2},group:'combo',size:1}]
   // The paper's pick (short 0.75x) with the same caps (user 2026-12-16 "둘 다 지금 하고 … 최종 판단"), for the live recommendation.
   :c.id==='c:best+S75'?[{id:'c:best+S75|4/3L2S2',label:`${c.label} · 동시 4 · 추매 중 3 · 롱·숏 각 최대 2`,rule:{maxOpen:4,whenAdding:3,deepStep:2,maxSameSide:0,maxLong:2,maxShort:2},group:'combo',size:1}]:[]}));
}

/** The loss-budget entry caps (runExposureReplay's budgetPct) in place of the count caps: the package as it is, then each
 * budget with no count cap (6 at once, no adding cap, same side 6) and with the package's counts. */
export const SLOT_GRID_BUDGETS=Object.freeze([10,15,25,40]);
export function slotGridBudgetRuns(){
 const out=[{key:'live',label:'지금 설정 (종목 수 한도)',over:{},rule:{}}];
 for(const p of SLOT_GRID_BUDGETS){
  out.push({key:`budget${p}`,label:`손실 예산 ${p}% · 종목 수 한도 없음`,over:{maxOpen:6,maxOpenWhenAdding:0,maxSameSide:6},rule:{budgetPct:p}});
  out.push({key:`budget${p}live`,label:`손실 예산 ${p}% · 지금 종목 수 한도`,over:{},rule:{budgetPct:p}});
 }
 // The best combination under the 10% day stop (user 2026-12-16 "같이 돌려줘"), as it is and with 4 at once, 3 while adding,
 // at most 2 on one side.
 out.push({key:'best',label:'최고 조합 (3가지 + 보유 6시간) · 하루 10% 정지',spec:'c:all3+hold360',over:{},rule:{}});
 out.push({key:'best4L2S2',label:'최고 조합 · 동시 4 · 추매 중 3 · 롱·숏 각 최대 2 · 하루 10% 정지',spec:'c:all3+hold360',over:{maxOpen:4,maxOpenWhenAdding:3,maxSameSide:2},rule:{}});
 return out;
}

/** The long-size check (user 2026-12-16 "그럼 롱은? 롱은 결과가 달라져?", "지금 당장해줘 2부에 넣지 말고 왜냐면 둘 다 비슷하면
 * 증거금도 똑같은 비율도 넣는 게 더 좋으니까"): the LONG budget multiplier with the SHORT one as it is (0.5), long and short at
 * one ratio, and each side alone. The multiplier goes on the grade x session size before the 1 / capShare cap, as in the replay,
 * so a high grade at 1.25x / 1.5x is clipped at that cap. Backtest only. */
export const SIDE_SIZE_GRID=Object.freeze([
 {id:'s:L50',label:'롱 0.5배 · 숏 0.5배 (같은 비율)',change:{longMult:0.5}},
 {id:'s:L75',label:'롱 0.75배 · 숏 0.5배',change:{longMult:0.75}},
 {id:'s:L125',label:'롱 1.25배 · 숏 0.5배',change:{longMult:1.25}},
 {id:'s:L150',label:'롱 1.5배 · 숏 0.5배',change:{longMult:1.5}},
 {id:'s:L75S75',label:'롱 0.75배 · 숏 0.75배 (같은 비율)',change:{longMult:0.75,shortMult:0.75}},
 {id:'s:L100S100',label:'롱 1배 · 숏 1배 (같은 비율)',change:{longMult:1,shortMult:1}},
 {id:'s:S75',label:'롱 1배 · 숏 0.75배',change:{shortMult:0.75}},
 {id:'s:longOnly',label:'롱만 매매 (숏 끔)',change:{longOnly:true}},
 {id:'s:shortOnly',label:'숏만 매매 (롱 끔)',change:{shortOnly:true}},
]);
export function sideSizeGridSpecs(B){
 return SIDE_SIZE_GRID.map(c=>({id:c.id,kind:'grid',group:'sideSize',label:c.label,type:'grid',detect:'base',params:{...B,...c.change},filters:[],grid:[]}));
}
