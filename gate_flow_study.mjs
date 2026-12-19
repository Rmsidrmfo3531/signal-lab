// Independent point-in-time observations. No requests or mutable score objects in the execution path.
import fs from 'node:fs';
import path from 'node:path';
import {buildWhaleZones,evaluateWhaleZoneBonus} from './whale_zones.mjs';
import {evaluateScalpSqueezeGuard} from './orderflow.mjs';
const BAR=300000,valid=s=>/^[A-Z0-9]{1,30}USDT$/.test(s);
const number=x=>x!=null&&String(x).trim()!==''&&Number.isFinite(Number(x))?Number(x):null;
const clamp=n=>Math.max(0,Math.min(100,n));
const key=r=>[r.symbol,r.direction,r.barAt].join('|');

// A forming candle only selects public data to prefetch. It never generates a signal.
export function activeMovers(forming,history,universe,now){
 const start=now-now%BAR,list=[];
 for(const {symbol} of universe||[]){
  const bar=forming?.get(symbol+'|5m');
  if(!valid(symbol)||!Array.isArray(bar?.row)||bar.openTime!==start)continue;
  const [,o,h,l,c]=bar.row;
  if(!(o>0&&l>0&&h>=o&&h>=c&&l<=o&&l<=c))continue;
  const prices=(history?.get(symbol)||[]).filter(r=>r.bucket>start/BAR-6&&r.bucket<=start/BAR&&r.p>0).map(r=>r.p);
  const swing=Math.max(h,...prices)/Math.min(l,...prices)-1;
  if(swing>=.015)list.push({symbol,priority:swing+(h/l-1)});
 }
 return list.sort((a,b)=>b.priority-a.priority).map(x=>x.symbol);
}

export class GateFlowStudy{
 constructor({directory=null,now=Date.now}={}){
  this.file=directory&&path.join(directory,'gate-flow-observations.json');
  this.now=now;this.ready=new Map();this.pending=false;this.error=null;
  this.state={version:1,startedAt:now(),rows:[]};
  if(this.file&&fs.existsSync(this.file)){
   const s=JSON.parse(fs.readFileSync(this.file,'utf8'));
   if(s?.version!==1||!Array.isArray(s.rows)||s.rows.some(r=>!valid(r?.symbol)||!(r.at>0)))throw Error('FLOW_STATE');
   this.state=s;
  }
  this.reads=0;this.success=0;
 }
 async warm(symbols,read,busy){
  const now=this.now(),remaining=BAR-now%BAR;
  if(this.pending||remaining>55000||remaining<7000||busy())return;
  this.pending=true;
  try{
   for(const [symbol,x] of this.ready)if(now-x.at>BAR)this.ready.delete(symbol);
   for(const symbol of symbols.filter(valid).slice(0,3)){
    if(busy()||this.now()-now>10000||BAR-this.now()%BAR<6000)break;
    if(now-(this.ready.get(symbol)?.at??-Infinity)<45000)continue;
    this.reads++;
    const snap=await Promise.resolve().then(()=>read(symbol)).catch(()=>null);
    if(snap?.ok&&snap.symbol===symbol){
     this.ready.set(symbol,{at:this.now(),snap});
     this.success++;
    }
   }
  }finally{this.pending=false}
 }
 // Inputs copied while the actual strategy decided. Never consult a subsequent snapshot for this signal.
 record(e){
  const {symbol,direction,barAt,at,step}=e;
  if(!valid(symbol)||!['SHORT','LONG'].includes(direction)||!(barAt>0&&at>=barAt)||![1,3,4].includes(step))return;
  const prior=this.state.rows.findLast(r=>key(r)===key(e)&&r.step===step);
  if(prior&&(step===1||at-prior.at<60000))return;
  const oi=number(e.oi),cvd=number(e.cvd),funding=number(e.funding);
  const squeeze=oi===null||funding===null?null:evaluateScalpSqueezeGuard({ok:true,oi:{change30mPct:oi},funding:{ratePct:funding}},direction,
   {fundingPct:e.fundingLimit,oiChange30mPct:e.oiLimit}).blocked;
  const row={at,symbol,direction,barAt,step,oi,cvd,funding,squeeze,source:e.source};
  if(step===1){
   const sample=this.ready.get(symbol);
   const snap=sample&&sample.at<=at&&sample.snap.endMs<=at&&sample.snap.coveredToMs<=sample.snap.endMs
    &&sample.snap.endMs>sample.snap.startMs&&Array.isArray(sample.snap.whaleTrades)?sample.snap:null;
   const current=snap?{...snap,endMs:at,coveragePct:Math.min(snap.coveragePct,
    Math.max(0,(snap.coveredToMs-Math.max(snap.coveredFromMs,at-(snap.endMs-snap.startMs)))/(snap.endMs-snap.startMs)*100))}:null;
   if(current){
    current.whaleTrades=current.whaleTrades.filter(x=>x.at>=at-(snap.endMs-snap.startMs)&&x.at<=snap.endMs);
    current.whaleCount=current.whaleTrades.length;
   }
   const zones=buildWhaleZones(current,{price:e.entry,atrPct:e.atr});
   const bonus=evaluateWhaleZoneBonus(current,zones,{direction,entry:e.entry,atrPct:e.atr,bonus:e.whalePoints});
   const total=number(e.rawScore),score=number(e.score);
   if(total===null||score===null)return;
   const flowReady=oi!==null&&cvd!==null;
   const oiBonus=number(e.oiBonus)??0,cvdBonus=number(e.cvdBonus)??0;
   const scoreFlow=flowReady?clamp(total+oiBonus+cvdBonus):null;
   const scoreFull=flowReady&&bonus.available?clamp(total+oiBonus+cvdBonus+bonus.bonus):null;
   const threshold=number(e.threshold);
   if(threshold===null)return;
   // Move 5 of the 25 move points to the 5-point volume item. Never change the real score.
   const scoreVolume=number(e.volume)!==null&&number(e.volumePoints)!==null&&number(e.movePoints)!==null?
    clamp(total+oiBonus+cvdBonus+(number(e.liveWhaleBonus)??0)+Number(e.volumePoints)-Math.round(e.movePoints/5)):null;
   Object.assign(row,{score,rawScore:total,scoreFlow,scoreFull,scoreVolume,oiBonus,cvdBonus,threshold,whale:bonus.code,
    whaleBonus:bonus.available?bonus.bonus:null,coverage:current?.coveragePct??null,
    gateChanged:scoreFull==null?null:(scoreFull>=threshold)!==(score>=threshold),
    entry:number(e.entry),liveWhaleBonus:number(e.liveWhaleBonus),movePct:e.movePct,moveAtr:e.moveAtr,volume:e.volume});
  }
  this.state.rows=[...this.state.rows,row].slice(-1000);
  this.dirty=true;
 }
 flush(){
  if(!this.file||!this.dirty)return;
  try{
   fs.writeFileSync(this.file+'.tmp',JSON.stringify(this.state));
   fs.renameSync(this.file+'.tmp',this.file);this.error=null;this.dirty=false;
  }catch{this.error='STORAGE'}
 }
 status(){
  const rows=this.state.rows,signals=rows.filter(x=>x.step===1),adds=rows.filter(x=>x.step>1);
  return {startedAt:this.state.startedAt,reads:this.reads,success:this.success,error:this.error,
   signals:signals.length,flow:signals.filter(x=>x.scoreFlow!=null).length,full:signals.filter(x=>x.scoreFull!=null).length,
   changed:signals.filter(x=>x.gateChanged).length,adds:adds.length,unknown:adds.filter(x=>x.squeeze===null).length,
   squeezes:adds.filter(x=>x.squeeze).length,recent:rows.slice(-30).reverse()};
 }
}
