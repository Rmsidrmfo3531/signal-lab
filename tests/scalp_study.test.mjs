// The second-by-second scalp study reads public files only (scalp_study.mjs): its signals, one trade through index, mark and last prices under
// several ways of selling the rest, and the run over all of it, the newest month first.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {scalpItems,scalpReplay,scalpMonth,runScalpStudy,SCALP_LADDERS,SCALP_RUNNERS,SCALP_COLUMNS,SCALP_COST,SCALP_MONTHS,SCALP_OUTPUTS} from '../scalp_study.mjs';
import {archiveUrl} from '../gate_archives.mjs';
import {ladderTpPrice} from '../scalp_ladder.mjs';
const T=Date.UTC(2026,9,5,3)/1000,free={delay:0,entry:0,add:0,exit:0,stop:0,taker:0,maker:0,funding:0},col=k=>SCALP_COLUMNS.indexOf(k),near=(a,b,e=.02)=>assert.ok(Math.abs(a-b)<=e,`${a} / ${b}`);
const long={at:T,d:1,lev:10,atr:null},short={...long,d:-1},tp=(avg,d=1)=>ladderTpPrice({direction:d>0?'LONG':'SHORT',avg,takerRate:.0006,tpNetPct:.8,reservePct:.0004});
/** rows: [seconds after T, mark, last], a price every five minutes at least; the row of the first ladder unless another is asked for. */
const filled=rows=>rows.flatMap((x,i)=>{const out=[x],to=rows[i+1]?.[0];for(let t=x[0]+300;t<to;t+=300)out.push([t,x[1],x[2]]);return out});
const play=(s,rows,o={},ladder=0)=>{const b=scalpReplay([s],{cost:{...free,...o}});for(const [t,m,l] of filled(rows))b.feed(T+t,100,m,l);return b.done().find(x=>x[1]===ladder)};

test('signals: coins and months once, inside their month, files that can be asked for, some drawn at random',()=>{
 const items=scalpItems();assert.equal(items.length,732);assert.equal(new Set(items.map(x=>x.contract+x.month)).size,732);assert.equal(items.filter(x=>x.drawn).length,350);assert.equal(items.reduce((a,x)=>a+x.signals.length,0),2829);
 assert.deepEqual(SCALP_MONTHS,['2026-11','2026-10','2026-09','2026-08','2026-07','2026-06','2026-05','2026-04','2026-03','2026-02','2026-01','2025-12']);
 for(const x of items){assert.match(archiveUrl(x.contract,'mark_prices',x.month),/_USDT-202[56]\d\d\.csv\.gz$/);const d=new Date(x.month),end=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)/1000;for(const s of x.signals)assert.ok(s.at>=x.month/1000&&s.at<end&&s.at%300===0&&[1,-1].includes(s.d)&&[5,7,10].includes(s.lev)&&(s.atr===null||s.atr>=0))}
 assert.deepEqual(scalpItems(['202611:*A|0L10a2.5,3S5a;B|8927L7a1']),[{contract:'A_USDT',month:Date.UTC(2026,10,1),drawn:true,signals:[{at:Date.UTC(2026,10,1)/1000,d:1,lev:10,atr:2.5},{at:Date.UTC(2026,10,1)/1000+900,d:-1,lev:5,atr:null}]},{contract:'B_USDT',month:Date.UTC(2026,10,1),drawn:false,signals:[{at:Date.UTC(2026,10,1)/1000+8927*300,d:1,lev:7,atr:1}]}]);
 assert.throws(()=>scalpItems(['202611:A|5X10a1']),/SCALP_SIGNAL/);
});
test('the rest: last ahead of mark by 0.5 % ends the real account\'s way at once; mark alone or last alone waits for the price to come back',()=>{
 for(const [s,f] of [[long,x=>x],[short,x=>200-x]]){
  const at=play(s,[[0,100,100],[60,100,100],[120,f(101),f(101.5)],[130,f(102),f(102)],[140,f(103),f(103)],[150,f(102.6),f(102.55)],[160,f(101.2),f(101.2)],[170,f(100.05),f(100.05)]]),q=at[col('runners')],k=(kind,back)=>q[SCALP_RUNNERS.findIndex(x=>x[0]===kind&&x[1]===back)],goal=tp(100,s.d),bp=x=>1e4*s.d*(f(x)/goal-1);
  assert.equal(at[col('why')],'TAKE');assert.equal(at[col('takeAfter')],120);assert.equal(at[col('steps')],1);near(at[col('basis')],1e4*s.d*(f(101.5)/f(101)-1),.1);
  near(k('both',.3)[0],bp(101.5),.1);assert.equal(k('both',.3)[1],0);
  for(const kind of ['mark','last']){near(k(kind,.3)[0],bp(102.55),.1);assert.equal(k(kind,.3)[1],30);assert.deepEqual([.6,1,2].map(b=>k(kind,b)[1]),[40,40,50])}
  assert.equal(k('last',99)[1],50,'the breakeven floor');near(k('last',99)[0],bp(100.05),.1);
  // 20 % at the take-profit and 80 % where it was sold, on a quarter of the money at ten times.
  near(k('mark',.3)[2],25*10*(.2*s.d*(goal/100-1)+.8*s.d*(f(102.55)/100-1)),.01);
 }
});
test('adds and the final line go by the mark price; the take-profit by the last one, once and for a fifth',()=>{
 const wick=play(long,[[0,100,100],[10,99.9,90],[20,99.9,99.9],[30,99.9,tp(100)-.001],[21600,99.9,99.9]]);assert.deepEqual([wick[col('why')],wick[col('steps')],wick[col('takeAfter')]],['TIME',1,null]);near(wick[col('net')],25*10*-.001,.01);
 // Four steps 3 % apart, slowly (a sharp five-minute candle would hold the third and fourth), then 6 % below the average: −60 % of the money.
 const rows=[[0,100,100]];let p=100;for(let i=1;p>86;i++){p-=.05;rows.push([i*20,p,p])}
 const down=play(long,rows);assert.equal(down[col('why')],'STOP');assert.equal(down[col('steps')],4);near(down[col('used')],100);near(down[col('net')],-60,.8);
 const fast=play(long,[[0,100,100],[300,100,100],[310,96.9,96.9],[320,93.8,93.8],[330,93.7,93.7],[340,91.5,91.5]]);assert.deepEqual([fast[col('why')],fast[col('steps')]],['STOP',2],'the third step waits in a falling candle, and −75 % comes first');
 const two=play({...long,lev:5},[[0,100,100],[300,96,96],[600,98,98],[700,96.7,tp((4*100+2*96)/6*1.0003)]]);assert.equal(two[col('why')],'CUT');assert.equal(two[col('steps')],2);assert.equal(two[col('takeAfter')],700);
});
test('time: six hours, three after the last step, two for the rest; costs; the paper book is paid the mark price',()=>{
 const six=play(long,[[0,100,100],[21599,100,100],[21600,100.2,100.2]]);assert.equal(six[col('why')],'TIME');near(six[col('net')],25*10*.002,.01);
 const full=[[0,100,100]];let p=100;for(let i=1;p>89.4;i++){p-=.05;full.push([i*20,p,p])}const last=full.at(-1)[0],three=play(long,[...full,[last+10700,p,p],[last+20000,p,p]]);assert.deepEqual([three[col('why')],three[col('steps')]],['TIME',4]);assert.ok(three[col('endAfter')]<last+10900&&three[col('endAfter')]>9000,'three hours after the last step');
 const rest=play(long,[[0,100,100],[60,101.2,101.2],...Array.from({length:800},(_,i)=>[70+i*10,101.2,101.2])]);for(const q of rest[col('runners')])assert.equal(q[1],7200);
 const paid=scalpReplay([long]);for(const [t,m,l] of [[0,100,100],[5,100,100],[10,100,100],[400,102,102],[410,100,100]])paid.feed(T+t,100,m,l);const x=paid.done()[0],e=100*(1+SCALP_COST.entry),q=25*10/e,g=tp(e);
 assert.equal(x[col('takeAfter')],390);near(x[col('runners')][2][2],.2*q*(g-e)+.8*q*(102*0+100*(1-SCALP_COST.exit)-e)-(q*e*SCALP_COST.taker+.2*q*g*SCALP_COST.maker+.8*q*100*(1-SCALP_COST.exit)*SCALP_COST.taker),.01);
 const paper=play(long,[[0,100,100],[60,100.5,101.5],[70,101.2,101],[80,101.6,100.9],[90,101.2,100.2]],{},4);assert.equal(SCALP_LADDERS[4].paper,true);assert.equal(paper[col('takeAfter')],70);assert.equal(paper[col('runners')].filter(q=>q[0]!==null).length,1);near(paper[col('runners')][1][0],1e4*(101.2/tp(100)-1),.1);
});
test('a hole in the prices, the end of the file, no price at the entry',()=>{
 const o={delay:10},why=rows=>play(long,rows,o)[col('why')];{const b=scalpReplay([long],{cost:{...free,...o}});for(const t of [0,10,700])b.feed(T+t,100,100,100);assert.equal(b.done()[0][col('why')],'GAP')}assert.equal(why([[0,100,100],[10,100,100],[20,100,100]]),'CUT');assert.equal(why([[0,100,100],[80,100,100]]),'NO_PRICE');assert.equal(why([[-20,100,100]]),'NO_PRICE');
 assert.equal(play(long,[[0,100,100],[10,0,100],[12,100,0],[9,1,1],[15,100,100],[20,99,99]],o)[col('why')],'CUT','rows without a price or out of order are passed over');
 assert.equal(scalpReplay([long,short]).done().length,2*SCALP_LADDERS.length);
});
const file=from=>{let s='';for(let i=0;i<=2000;i++)s+=`${from/1000+i*10}.5,100,${i>400?102:100},${i>400?102:100}\n`;return gzipSync(s)};
const fetcher=(asked,fail=()=>null)=>async url=>{asked.push(url);const code=fail(url);if(code)return {ok:false,status:code,body:null,headers:new Map()};const ym=url.match(/-(\d{6})\./)[1],b=file(Date.UTC(+ym.slice(0,4),+ym.slice(4)-1,1));return {ok:true,status:200,headers:new Map(),body:new ReadableStream({start(c){c.enqueue(new Uint8Array(b));c.close()}})}};
test('all of it: the newest month is there first, a restart reads only what is missing, no key and no order anywhere',async()=>{
 const items=scalpItems(['202611:*A|1L10a2,2S10a2;B|1L5a','202610:C|1L10a;D|3S7a1']),dir=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-')),o={dir,items,gapMs:0,sleep:async()=>{}};
 const one=await scalpMonth(items[0],{fetcher:fetcher([])});assert.deepEqual([one.contract,one.drawn,one.rows,one.signals,one.trades.length],['A_USDT',true,2001,2,10]);assert.equal(one.trades[0][col('why')],'TAKE');assert.ok(one.trades[0][col('runners')].every(q=>q[1]>=7200-10&&q[1]<=7210));assert.equal(one.trades[0][col('takeAfter')],4010-300-10);assert.equal(one.trades[4][col('takeAfter')],4010-300);
 await assert.rejects(runScalpStudy({...o,fetcher:fetcher([],u=>u.includes('D_USDT')?503:0)}),/MONTHS_NOT_READ 1/);assert.deepEqual(fs.readdirSync(dir).filter(f=>f.endsWith('.jsonl')),['trades-2026-11.jsonl']);
 const later=[],r=await runScalpStudy({...o,fetcher:fetcher(later)});assert.equal(later.length,1);assert.deepEqual([r.ok,r.items,r.trades,r.missing],[true,4,25,0]);
 const lines=fs.readFileSync(path.join(dir,'trades-2026-10.jsonl'),'utf8').split('\n').filter(Boolean).map(x=>JSON.parse(x));assert.deepEqual(lines.map(x=>x.contract),['C_USDT','D_USDT']);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'info.json'),'utf8')).columns,[...SCALP_COLUMNS]);
 const gone=await runScalpStudy({...o,dir:fs.mkdtempSync(path.join(os.tmpdir(),'scalp-')),fetcher:fetcher([],u=>u.includes('A_USDT')?404:0)});assert.equal(gone.missing,1);
 assert.deepEqual(Object.keys(SCALP_OUTPUTS).slice(0,2),['scalp-gate/scalp-study/info.json','scalp-gate/scalp-study/trades-2026-11.jsonl']);assert.equal(Object.keys(SCALP_OUTPUTS).length,13);
 for(const f of ['scalp_study.mjs','scripts/scalp-study.mjs'])assert.doesNotMatch(fs.readFileSync(new URL('../'+f,import.meta.url),'utf8'),/process\.env|placeOrder|API_KEY|SECRET/);
});
