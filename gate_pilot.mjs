// Optional Gate live controls. The profile cannot arm the executor. Keep the
// base scanner, all replay profiles and manual trading independent of it.
import {roundDecimalToStep} from './decimal_grid.mjs';
const positive=x=>Number.isFinite(x)&&x>0;
const kst=t=>new Date(t+32400000).toISOString().slice(0,10);
export function pilotConfig(base,env){
 const name=env.SCALP_GATE_PILOT;
 if(base.mode!=='LIVE'||base.venue!=='GATEIO'||name==null||name==='off')return base;
 const cap=Number(env.SCALP_GATE_PILOT_CAP_USD);
 if(!['C-3','C-5'].includes(name)||!positive(cap)||cap>1e7||base.management!=='TRADER_LADDER'||
    base.stopLossEnabled!==false||base.ownSizeStops!==true||!positive(base.hardStopRoePct))
  return {...base,pilot:{invalid:true}};
 return {...base,pilot:{name,drift:name==='C-3'?10:15},capitalBasis:'AVAILABLE',
  balanceCapUSD:cap,maxMarginPct:Math.min(5,base.maxMarginPct),maxTotalMarginPct:Math.min(15,base.maxTotalMarginPct),
  maxSpreadPct:Math.min(.25,base.maxSpreadPct||.25),maxOpen:Math.min(3,base.maxOpen||3),maxOpenWhenAdding:Math.min(2,base.maxOpenWhenAdding||2),
  dailyRealizedLossPct:Math.min(2,base.dailyRealizedLossPct),leverage:Math.min(5,base.leverage),
  blockBShort:true,shortMinMovePct:5,ladderSpacingMinPct:4,minScore:Math.max(70,base.minScore),
  ladderShortSizeMult:Math.min(.5,base.ladderShortSizeMult),ladderSteps:[4,2,4,6],ladderMaxHoldMin:360,
  ladderFullStepMaxHoldMin:180,ladderFullStepFinalLineRoePct:60,btcGuard:true,makerEntry:true,
  scaleInMarketFallback:false,pumpAlerts:false,pumpQuick:false,sweepDivTrade:false};
}

// The exposure check applies to scalp-owned size only. Use the first observed
// KST-day equity (limited by the explicit pilot allocation). Carry overnight
// losses conservatively until settled, and never offset losses by manual PnL.
export function pilotRisk({previous,now,closed,open,funds,cap,ignoreId}){
 const day=kst(now);
 const fail=()=>({reason:'PILOT_UNVERIFIED'});
 if(previous?.day===day&&previous.stopped)return {state:previous,reason:'PILOT_STOP'};
 if(!positive(cap)||!positive(funds?.accountEquity)||!(now>=funds.at&&now-funds.at<=30000))return fail();
 const basis=Math.min(cap,previous?.day===day?previous.basis:funds.accountEquity);
 if(!positive(basis))return fail();
 let realized=0,floating=0,unprotected=false,unknown=false;
 for(const r of closed){
  if(!positive(r.closedAt)||kst(r.closedAt)!==day)continue;
  if(!Number.isFinite(r.netUSD)){unknown=true;continue}
  realized+=r.netUSD;
 }
 for(const p of open){
  if(ignoreId&&p.id===ignoreId&&p.status==='SUBMITTING')continue;
  const x=p.exchangePosition;
  if(p.status!=='OPEN'||!positive(p.size)||!positive(p.avg)||!positive(x?.markPrice)||
     !(now>=x.at&&now-x.at<=25000)||p.manualQty>0||p.manualSeen||!['LONG','SHORT'].includes(p.direction)){
   unknown=true;continue;
  }
  // Do not count a previous day's open profit as a new day's gain.
  const pnl=(p.direction==='LONG'?1:-1)*(x.markPrice-p.avg)*p.size;
  floating+=p.openedAt&&kst(p.openedAt)===day?pnl:Math.min(0,pnl);
  if(!p.hardStopOrderId||!positive(p.hardStopPrice)||!(now>=p.hardStopVerifiedAt&&now-p.hardStopVerifiedAt<=60000)||
     !positive(p.hardStopQty)||Math.abs(p.hardStopQty-p.size)>1e-9||p.pilotStopFault)unprotected=true;
 }
 const net=realized+floating;
 const stopped=net<=-basis*.02||realized<=-basis*.02;
 const state={day,basis,realized,floating,net,at:now,stopped};
 return {state,reason:stopped?'PILOT_STOP':unknown?'PILOT_UNVERIFIED':unprotected?'PILOT_PROTECTION':
  net<=-basis*.01?'PILOT_PAUSE':null};
}

// Strict top-of-book and cumulative contract depth. Fail closed before
// increasing exposure. Closing and reducing orders never use this function.
/** Cost of taking `qty` coins from the book, in bps from its middle: {bps}, or {why} when the book is unusable, older than
 * 3 s or holds less than that. levels: [[price, contracts]], best first (venue_market_data normalizeBook). */
export function bookImpact({book,now,side,qty,multiplier}){
 if(!book?.ok||book.levels?.sizeUnit!=='CONTRACT'||!positive(book.bid)||!(book.ask>book.bid)||!(now-book.receivedAt<=3000)||
    !positive(qty)||!positive(multiplier))return {why:'BOOK'};
 const mid=(book.ask+book.bid)/2,levels=side==='BUY'?book.levels.asks:book.levels.bids;
 let left=qty,paid=0;
 for(const [price,contracts] of Array.isArray(levels)?levels:[]){
  if(!positive(price)||!positive(contracts))return {why:'BOOK'};
  const take=Math.min(left,contracts*multiplier);paid+=take*price;left-=take;
  if(left<=qty*1e-9)return {bps:Math.abs(paid/(qty-left)/mid-1)*1e4};
 }
 return {why:'SHORT'};
}
export function pilotQuote({book,now,side,reference,qty,multiplier,bps,tick,checked}){
 const no={reason:'PILOT_DEPTH'};
 if(!book?.ok||book.levels?.sizeUnit!=='CONTRACT'||!positive(book.bid)||!(book.ask>book.bid)||
   !(now-book.sourceTime>=-150&&now-book.sourceTime<=1000&&now>=book.receivedAt&&now-book.receivedAt<=1000)||
   (book.ask-book.bid)*20000/(book.ask+book.bid)>25+1e-8||
   ![reference,qty,multiplier,bps,Number(tick),checked].every(positive)||!['LONG','SHORT'].includes(side))return no;
 const d=side==='LONG'?1:-1;
 const limit=Number(roundDecimalToStep((reference*(1+d*bps/10000)).toPrecision(15),tick,d>0?'DOWN':'UP'));
 if(!positive(limit)||d*(checked-limit)>0)return {reason:'PILOT_DRIFT'};
 const levels=d>0?book.levels.asks:book.levels.bids;
 if(!Array.isArray(levels)||levels[0]?.[0]!== (d>0?book.ask:book.bid))return no;
 let depth=0,last;
 for(const level of levels){
  if(!Array.isArray(level))return no;
  const [price,n]=level;
  if(!positive(price)||!positive(n)||(last&&d*(price-last)<=0))return no;
  if(d*(price-limit)>0)break;
  depth+=n*multiplier;last=price;
  if(depth>=qty-qty*1e-10)return {limit,at:book.sourceTime};
 }
 return no;
}
