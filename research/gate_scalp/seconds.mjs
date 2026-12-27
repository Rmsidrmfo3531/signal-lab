// Order study built from previously replayed, time-stamped trades at Gate.
// The files only record durations. Use fixed slot counts, never infer an
// earlier "adding" flag from how many orders eventually filled.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {loadInput} from './catalogue.mjs';
import {normal,allocation,book,eventOrder,dayStr,kstDay} from './replay.mjs';
import {FILL_COST,FILL_LADDERS,FILL_EXITS} from '../../fill_study.mjs';

export function secondResult(w,k,x,extra=0) {
  const row=w.second?.rows?.[k];
  const spec=FILL_LADDERS[k];
  if(!row||row[1]!==k||!spec||!FILL_EXITS[x])throw Error('SECOND_ROW');
  const [, , reason, n, used, market, take, end, net, exits]=row;
  if(reason==='NONE')return {filled:0,net:0,exitAt:w.entryAt+1000*end,reason:'MISS'};
  if(!['TAKE','STOP','TIME'].includes(reason))return null;
  const result=reason==='TAKE'?exits?.[x]?.[0]:net;
  const duration=reason==='TAKE'?take+exits?.[x]?.[1]:end;
  if(!Number.isFinite(result)||!Number.isFinite(duration)||!(n>0)||!(used>0))return null;
  const entryAt=w.entryAt+1000*FILL_COST.delay;
  // Approximate turnover at the entry notional for the additional-cost check.
  // Base costs were charged in fill_study and must not be charged a second time.
  const turnover=used/100*w.lev*2;
  const full=n===spec.steps.length;
  return {entryAt,exitAt:entryAt+duration*1000, reason:reason==='STOP'&&full?'FINAL':reason,
    filled:n,held:used/100,market:market/100,turnover,lev:w.lev,net:result/100-turnover*extra/1e4,
    addAt:null,runnerAt:null,fees:0,impact:0,funding:0,timeline:null};
}

const sum=xs=>xs.reduce((a,b)=>a+b,0);
function summary(rows) {
  const net=rows.map(t=>t.net), n=net.length;
  const wins=net.filter(v=>v>0),profit=sum(wins),loss=-sum(net.filter(v=>v<0));
  const groups=Object.values(Object.groupBy(rows,r=>dayStr(kstDay(r.exitAt)).slice(0,7)))
    .map(s=>sum(s.map(x=>x.net)));
  return {n,wins:wins.length,wr:n?wins.length/n*100:null,pf:loss>0?profit/loss:null,net:sum(net),
    worst:Math.min(0,...net),stops:rows.filter(r=>['STOP','FINAL'].includes(r.reason)).length,
    finals:rows.filter(r=>r.reason==='FINAL').length,
    early:sum(rows.filter(r=>r.entryAt<Date.parse('2026-06-01T00:00:00+09:00')).map(x=>x.net)),
    positive:groups.filter(x=>x>0).length,months:groups.length,noBestMonth:sum(net)-Math.max(0,...groups)};
}

export function compareSeconds(data) {
  const matches=data.filter(w=>w.strict && w.second);
  const events=matches.map(w=>({w,t:w.entryAt+FILL_COST.delay*1000})).sort(eventOrder);
  const rows=[],trades={};
  for(const [k,p] of FILL_LADDERS.entries()){
    for(const [x] of FILL_EXITS.entries()){
      const rules={...normal,steps:p.steps};
      const direct=[];
      let missing=0,miss=0;
      for(const w of matches){
        const r=secondResult(w,k,x);
        if(!r){missing++;continue}
        if(!r.filled){miss++;continue}
        const b=allocation(w,rules);
        direct.push({...r,net:r.net*b,turnover:r.turnover*b,drawn:w.second.drawn,symbol:w.symbol,at:w.entryAt});
      }
      const turnover=sum(direct.map(t=>t.turnover)), stats=summary(direct);
      rows.push({k,x,slots:null,missing,miss,...stats,extra5:stats.net-turnover*0.0005,extra10:stats.net-turnover*0.001});
      if(p.entry!=='market'||![1,3].includes(x))continue;
      for(const slots of [2,3]) for(const extra of [0,5,10]) {
        const r=book(events,{...rules,maxOpen:slots,adding:slots},{
          trace:false, execution:e=>secondResult(e.w,k,x,extra),
        });
        const result=summary(r.trades);
        rows.push({k,x,slots,extra,...result,realizedDraw:r.summary.closedDraw,worstDay:r.summary.worstDay,
          miss:r.rejects.MISS??0,missing:r.rejects.UNAVAILABLE??0,skips:r.rejects});
        if(slots===3&&x===1&&extra===0)trades[k]=r.trades.map(t=>[t.signalAt,t.symbol,t.net,t.reason,t.filled]);
      }
    }
  }
  return {total:data.filter(w=>w.second).length,n:matches.length,rows,trades};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const dir=process.argv[2];
  const result=compareSeconds(loadInput(dir));
  fs.writeFileSync(path.join(dir,'seconds.json'),JSON.stringify(result));
}
