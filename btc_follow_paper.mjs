// 가상 - 알트 추종 (user 2026-12-19 "비트코인이 반등하면 다른 종목들도 거의 오르는데 이것에 대한 눌림롱을 진행하고 싶어 물론
// 하락할 때는 반등숏을 하고 싶고", "한 번 테스트해보고 싶어 가상매매에 일단"): a paper ledger of the BTC-led alt follow
// (btc_follow.mjs) on Gate.io public data. Its own file, its own capital, its own Telegram tag. It receives only public reads
// (klines, tickers): no key, no account, no order client, no hook into the live scalp, the 가상 - Gate paper or the shadow runner.
//
// Each hour, a minute after the 1H close, it reads BTC's and the alts' closed 1H candles: a held position closes when BTC breaks
// the swing its move started from or the time cap is reached; a new one opens on an alt's pullback (one per alt, one per BTC
// swing per alt, at most maxOpen at once), filled at the Gate ticker then. Every few seconds the tickers check the held
// positions' stop and target (the observed price is the fill) and the funding times they are held over (Gate's funding rate).
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {BTC_FOLLOW_DEFAULTS,BTC_FOLLOW_ALTS,btcRegime,altPullback,rollingCorr,emaSeries} from './btc_follow.mjs';

export const BTC_FOLLOW_PAPER_FILE='btc-follow-paper.json';
export const BTC_FOLLOW_PAPER_VERSION=1;
export const BTC_FOLLOW_ALERT_LABEL='🧲 [가상 알트추종]';
/** The paper's settings, from the 2-year backtest (research/majors_follow.mjs FOLLOW_GRID, report research/results/majors/report.json):
 * BTC back 2.5% from its swing, half of the alt's move given back, take profit at the alt's move extreme, correlation 0.6 or more.
 * The only one of the 24 settings with a profit in both 2025 (+7.8%) and 2026 (+3.7%), small for the risk (drawdown about -24%). */
export const BTC_FOLLOW_PAPER_PARAMS=Object.freeze({rallyPct:2.5,depth:0.5,exit:'high',minCorr:0.6});
export const BTC_FOLLOW_PAPER_RULES=Object.freeze({capitalUSD:7544.04,notionalMult:1,leverage:10,maxOpen:3,takerRate:.0006,slippageBps:2,spreadBps:1});
const HOUR=3_600_000,KST=9*HOUR,FUND=8*HOUR,CLOSED_MAX=1000;
const kstDay=t=>new Date(Number(t)+KST).toISOString().slice(0,10);
const r2=v=>Math.round(Number(v||0)*100)/100;
const num=v=>{const x=Number(v);return v===null||v===undefined||v===''||!Number.isFinite(x)?null:x};
const gateOf=s=>String(s).replace(/USDT$/,'_USDT');
const SIDE_KO={1:'롱',[-1]:'숏'};
const REASON_KO={STOP:'손절 (눌림 저점 이탈)',TARGET:'익절 (직전 고점·저점 도달)',BTC_BREAK:'BTC 시작 저점·고점 이탈',TIME:'최대 보유 시간',MANUAL:'수동 청산'};
const px=v=>{const x=Number(v),a=Math.abs(x);return !Number.isFinite(x)?'—':a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:2}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const usd=v=>(Number(v)>=0?'+':'−')+'$'+Math.abs(Number(v)||0).toFixed(2);

export function btcFollowPaperConfig(env=process.env){
 const on=v=>!['off','false','0','no'].includes(String(v??'on').trim().toLowerCase());
 const optIn=v=>['on','true','1','yes'].includes(String(v??'off').trim().toLowerCase());
 const n=(k,d,lo,hi)=>{const v=Number(env[k]);return env[k]!==undefined&&env[k]!==''&&Number.isFinite(v)&&v>=lo&&v<=hi?v:d};
 const alts=String(env.BTC_FOLLOW_ALTS||'').split(',').map(s=>s.trim().toUpperCase()).filter(s=>/^[A-Z0-9]{2,15}USDT$/.test(s)&&s!=='BTCUSDT');
 return {enabled:optIn(env.BTC_FOLLOW_PAPER),telegram:on(env.BTC_FOLLOW_PAPER_TELEGRAM),alts:alts.length?alts:[...BTC_FOLLOW_ALTS],
  maxOpen:n('BTC_FOLLOW_MAX_OPEN',BTC_FOLLOW_PAPER_RULES.maxOpen,1,10),notionalMult:n('BTC_FOLLOW_NOTIONAL_X',BTC_FOLLOW_PAPER_RULES.notionalMult,0.1,3)};
}

export class BtcFollowPaper{
 constructor({directory,market,params=BTC_FOLLOW_PAPER_PARAMS,alts=BTC_FOLLOW_ALTS,maxOpen=BTC_FOLLOW_PAPER_RULES.maxOpen,notionalMult=BTC_FOLLOW_PAPER_RULES.notionalMult,
  capitalUSD=BTC_FOLLOW_PAPER_RULES.capitalUSD,notify=null,now=()=>Date.now(),log=()=>{}}){
  if(!market||typeof market.klines!=='function'||typeof market.tickers!=='function')throw Error('BTC_FOLLOW_MARKET_REQUIRED');
  // Public reads only: anything else handed in is dropped.
  this.market={klines:(s,i,l)=>market.klines(s,i,l),tickers:()=>market.tickers()};
  this.file=path.join(directory,BTC_FOLLOW_PAPER_FILE);
  this.params={...BTC_FOLLOW_DEFAULTS,...params};this.alts=[...alts];this.maxOpen=maxOpen;this.notionalMult=notionalMult;
  this.notify=typeof notify==='function'?notify:null;this.now=now;this.log=log;
  const c=BTC_FOLLOW_PAPER_RULES;this.sideRate=c.takerRate+(c.slippageBps+c.spreadBps/2)/1e4;
  let s=null;try{s=readStore(this.file)}catch(e){log('[BTC_FOLLOW] store',e.message)}
  this.state=s&&s.v===BTC_FOLLOW_PAPER_VERSION?s:{v:BTC_FOLLOW_PAPER_VERSION,startedAt:now(),capitalUSD,realizedUSD:0,feesUSD:0,fundingUSD:0,
   positions:[],closed:[],used:{},daily:{},lastScan:null,lastRegime:null,marks:{}};
  this.scanning=false;
 }
 save(){try{atomicWriteStore(this.file,this.state)}catch(e){this.log('[BTC_FOLLOW] save',e.message)}}
 notional(){return this.state.capitalUSD*this.notionalMult}
 #closedRows(rows,now){return (rows||[]).filter(r=>Number(r[6])<now)}
 #say(text){if(this.notify)try{void Promise.resolve(this.notify(text)).catch(()=>{})}catch{}}
 /** The hourly decision, a minute after each 1H close. */
 async scan(){
  if(this.scanning)return {ok:false,reason:'BUSY'};
  this.scanning=true;
  try{
   const now=this.now(),P=this.params,lim=Math.min(2000,P.corrBars+P.lookback+40);
   const btc=this.#closedRows(await this.market.klines('BTCUSDT','1h',lim),now);
   if(btc.length<P.lookback+P.emaLen)return {ok:false,reason:'BTC_CANDLES'};
   const ema=emaSeries(btc.map(r=>r[4]),P.emaLen),b=btc.length-1,reg=btcRegime(btc,b,P,ema);
   this.state.lastRegime={at:btc[b][0]+HOUR,side:reg.side,swing:reg.swing??null,swingAt:reg.swingAt??null,close:btc[b][4]};
   const tickers=await this.#tickerMap();
   const events=[];
   // exits on BTC breaking its swing / the time cap
   for(const p of [...this.state.positions]){
    const c=btc[b][4];
    if(p.side>0?c<p.btcSwing:c>p.btcSwing){events.push(this.#close(p,tickers.get(p.symbol)?.last,now,'BTC_BREAK'));continue}
    if(now-p.entryAt>=P.maxBars*HOUR)events.push(this.#close(p,tickers.get(p.symbol)?.last,now,'TIME'));
   }
   const decisions=[];
   if(reg.side){
    for(const s of this.alts){
     if(this.state.positions.some(p=>p.symbol===s))continue;
     const key=`${s}|${reg.side}|${reg.swingAt}`;if(this.state.used[key])continue;
     let rows;try{rows=this.#closedRows(await this.market.klines(s,'1h',lim),now)}catch{continue}
     if(rows.length<P.corrBars/2)continue;
     const corr=rollingCorr(rows,btc,Math.min(P.corrBars,rows.length-2)).at(-1);
     if(corr===null||corr<P.minCorr){decisions.push({symbol:s,skip:'CORR',corr});continue}
     const sig=altPullback(rows,rows.length-1,reg,P);
     if(!sig)continue;
     if(this.state.positions.length>=this.maxOpen){decisions.push({symbol:s,skip:'MAX_OPEN'});continue}
     const last=num(tickers.get(s)?.last);if(!(last>0)){decisions.push({symbol:s,skip:'NO_TICKER'});continue}
     // the ticker may already be past the stop or the target: no entry then
     if(sig.side>0?(last<=sig.stop||last>=sig.target):(last>=sig.stop||last<=sig.target)){decisions.push({symbol:s,skip:'PRICE_MOVED'});continue}
     this.state.used[key]=now;
     events.push(this.#open(s,sig,last,corr,now));
    }
   }
   // forget swings older than 3 days
   for(const [k,t] of Object.entries(this.state.used))if(now-t>3*86400000)delete this.state.used[k];
   this.state.lastScan={at:now,regime:reg.side,decisions:decisions.slice(0,20)};
   this.save();
   for(const e of events)if(e)this.#say(e);
   return {ok:true,regime:reg.side,events:events.length};
  }finally{this.scanning=false}
 }
 async #tickerMap(){
  const out=new Map();
  try{for(const t of await this.market.tickers()){const s=String(t?.contract||'').replace('_','');out.set(s,{last:num(t.last),mark:num(t.mark_price)??num(t.last),funding:num(t.funding_rate)})}}catch{}
  return out;
 }
 /** Every few seconds: stops, targets and funding on the tickers. */
 async check(){
  if(!this.state.positions.length)return {ok:true,checked:0};
  const now=this.now(),tickers=await this.#tickerMap(),events=[];
  for(const p of [...this.state.positions]){
   const t=tickers.get(p.symbol);const last=t?.last;if(!(last>0))continue;
   this.state.marks[p.symbol]={mark:t.mark??last,at:now};
   // funding times held over since the last check (Gate: every 8h at 00 / 08 / 16 UTC)
   for(let f=Math.floor((p.fundedTo??p.entryAt)/FUND)*FUND+FUND;f<=now;f+=FUND){if(t.funding!==null){const cost=p.side*t.funding*p.qty*last;p.fundingUSD+=cost}p.fundedTo=f}
   if(p.side>0?last<=p.stop:last>=p.stop){events.push(this.#close(p,last,now,'STOP'));continue}
   if(p.side>0?last>=p.target:last<=p.target)events.push(this.#close(p,last,now,'TARGET'));
  }
  if(events.length||now-(this.savedAt||0)>60000){this.save();this.savedAt=now}
  for(const e of events)if(e)this.#say(e);
  return {ok:true,checked:this.state.positions.length,closed:events.length};
 }
 #open(symbol,sig,price,corr,now){
  const notional=this.notional(),qty=notional/price,fee=notional*this.sideRate;
  const p={key:`${symbol}|${sig.side}|${now}`,symbol,side:sig.side,entryAt:now,entry:price,qty,notionalUSD:r2(notional),marginUSD:r2(notional/BTC_FOLLOW_PAPER_RULES.leverage),
   stop:sig.stop,target:sig.target,btcSwing:sig.btcSwing,btcSwingAt:sig.btcSwingAt,corr:+corr.toFixed(2),feeUSD:fee,fundingUSD:0,fundedTo:now};
  this.state.positions.push(p);
  return `${BTC_FOLLOW_ALERT_LABEL} 진입\n${symbol} ${SIDE_KO[sig.side]} · ${px(price)}\n손절 ${px(sig.stop)} · 익절 ${px(sig.target)}\nBTC 기준 ${sig.side>0?'저점':'고점'} ${px(sig.btcSwing)} · 상관 ${p.corr}\n명목 $${r2(notional)} (증거금 $${p.marginUSD}, 10배)\n실제 주문 없음`;
 }
 #close(p,price,now,reason){
  const px0=num(price)>0?Number(price):(this.state.marks[p.symbol]?.mark??p.entry);
  const gross=p.side*(px0-p.entry)*p.qty,fee=p.feeUSD+px0*p.qty*this.sideRate,net=gross-fee-p.fundingUSD;
  this.state.positions=this.state.positions.filter(x=>x.key!==p.key);
  const row={key:p.key,symbol:p.symbol,side:p.side,entryAt:p.entryAt,entry:p.entry,exitAt:now,exit:px0,qty:p.qty,notionalUSD:p.notionalUSD,
   grossUSD:r2(gross),feeUSD:r2(fee),fundingUSD:r2(p.fundingUSD),netUSD:r2(net),reason,holdMin:Math.round((now-p.entryAt)/60000)};
  this.state.closed.push(row);if(this.state.closed.length>CLOSED_MAX)this.state.closed.splice(0,this.state.closed.length-CLOSED_MAX);
  this.state.realizedUSD=r2(this.state.realizedUSD+net);this.state.feesUSD=r2(this.state.feesUSD+fee);this.state.fundingUSD=r2(this.state.fundingUSD+p.fundingUSD);
  const d=kstDay(now),x=this.state.daily[d]||{netUSD:0,trades:0,wins:0};x.netUSD=r2(x.netUSD+net);x.trades++;if(net>0)x.wins++;this.state.daily[d]=x;
  delete this.state.marks[p.symbol];
  return `${BTC_FOLLOW_ALERT_LABEL} 청산 · ${REASON_KO[reason]||reason}\n${p.symbol} ${SIDE_KO[p.side]} · ${px(p.entry)} → ${px(px0)}\n손익 ${usd(net)} (수수료 $${r2(fee).toFixed(2)})\n누적 ${usd(this.state.realizedUSD)}\n실제 주문 없음`;
 }
 /** Close one held position at the next ticker (the page's 전량 청산). */
 async closeManual(key){
  const p=this.state.positions.find(x=>x.key===key);if(!p)return {ok:false,error:'POSITION_NOT_FOUND'};
  const t=(await this.#tickerMap()).get(p.symbol);const e=this.#close(p,t?.last,this.now(),'MANUAL');this.save();this.#say(e);return {ok:true};
 }
 status(){
  const s=this.state,now=this.now();
  const unreal=s.positions.reduce((a,p)=>{const m=s.marks[p.symbol]?.mark??p.entry;return a+p.side*(m-p.entry)*p.qty-p.feeUSD-p.fundingUSD},0);
  const closed=s.closed,wins=closed.filter(r=>r.netUSD>0);
  const by=side=>{const r=closed.filter(x=>x.side===side);return {trades:r.length,wins:r.filter(x=>x.netUSD>0).length,netUSD:r2(r.reduce((a,x)=>a+x.netUSD,0))}};
  return {ok:true,enabled:true,v:s.v,label:'가상 - 알트 추종',startedAt:s.startedAt,capitalUSD:s.capitalUSD,equityUSD:r2(s.capitalUSD+s.realizedUSD+unreal),
   realizedUSD:s.realizedUSD,unrealizedUSD:r2(unreal),feesUSD:s.feesUSD,fundingUSD:s.fundingUSD,trades:closed.length,winRatePct:closed.length?r2(wins.length/closed.length*100):null,
   bySide:{LONG:by(1),SHORT:by(-1)},positions:s.positions.map(p=>({...p,mark:s.marks[p.symbol]?.mark??null,
    unrealizedUSD:r2(p.side*((s.marks[p.symbol]?.mark??p.entry)-p.entry)*p.qty-p.feeUSD-p.fundingUSD),heldMin:Math.round((now-p.entryAt)/60000)})),
   recent:closed.slice(-200).reverse(),daily:s.daily,lastScan:s.lastScan,lastRegime:s.lastRegime,
   rules:{...this.params,alts:this.alts,maxOpen:this.maxOpen,notionalMult:this.notionalMult,leverage:BTC_FOLLOW_PAPER_RULES.leverage,costsPerSidePct:r2(this.sideRate*100*1000)/1000}};
 }
}
