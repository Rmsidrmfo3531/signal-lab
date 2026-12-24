// The study of the scalp's order types reads public files only (fill_study.mjs): an order that rests is filled at its own price once a trade goes beyond
// it, a market order two seconds later at what is there; and all of it runs over the signals and files of scalp_study.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {fillReplay,fillMonth,runFillStudy,FILL_LADDERS,FILL_EXITS,FILL_COLUMNS,FILL_COST,FILL_OUTPUTS} from '../fill_study.mjs';
import {scalpItems} from '../scalp_study.mjs';
import {ladderTpPrice} from '../scalp_ladder.mjs';
const T=Date.UTC(2026,9,5,3)/1000,free={...FILL_COST,market:0,stop:0,taker:0,maker:0,funding:0},col=k=>FILL_COLUMNS.indexOf(k),near=(a,b,e=.01)=>assert.ok(Math.abs(a-b)<=e,`${a} / ${b}`);
const long={at:T,d:1,lev:10,atr:null},tp=(avg,d=1)=>ladderTpPrice({direction:d>0?'LONG':'SHORT',avg,takerRate:.0006,tpNetPct:.8,reservePct:.0004});
const id=(steps,adds,entry='market')=>FILL_LADDERS.findIndex(l=>l.steps.join('')===steps&&l.adds===adds&&l.entry===entry),way=(kind,x)=>FILL_EXITS.findIndex(e=>e[0]===kind&&(x===undefined||e[1]===x));
/** rows: [seconds after T, mark, last]; a price every five minutes at least. */
const play=(s,rows,cost={})=>{const b=fillReplay([s],{cost:{...free,...cost}});rows.forEach((x,i)=>{b.feed(T+x[0],100,x[1],x[2]);const to=rows[i+1]?.[0];for(let t=x[0]+300;t<to;t+=300)b.feed(T+t,100,x[1],x[2])});return b.done()};

test('ladders and exits: the real account as it is comes first',()=>{
 assert.equal(FILL_LADDERS.length,18);assert.deepEqual(FILL_LADDERS[0],{steps:[4,2,4,6],adds:'wait',entry:'market'});assert.deepEqual(FILL_EXITS[0],['both',0]);
 for(const s of ['4246','1249','124816'])for(const a of ['wait','market','limit'])for(const e of ['market','limit'])assert.ok(id(s,a,e)>=0);
});
test('the entry: by market ten seconds after the bar opened, or at its first price once a trade is below it, or not at all',()=>{
 for(const [s,f] of [[long,x=>x],[{...long,d:-1},x=>200-x]]){
  const near1=play(s,[[0,100,100],[10,100,f(100.2)],[40,100,f(99.98)],[60,100,f(103)],[70,100,f(103)]]),m=near1.trades[id('4246','wait')],l=near1.trades[id('4246','wait','limit')];
  assert.deepEqual([m[col('why')],m[col('takeAfter')],l[col('why')],l[col('takeAfter')]],['TAKE',50,'TAKE',20]);assert.ok(l[col('exits')][0][0]>m[col('exits')][0][0]+.35,'bought 0.2 % cheaper');assert.deepEqual([m[col('market')]>0,l[col('market')]],[true,0]);
  assert.deepEqual(JSON.parse(JSON.stringify(near1.opens)),[[0,20,20,20,-2,300,null]]);
 }
 const away=play(long,[[0,100,100],[10,100,100.2],[60,100,101.5],[320,100,100.5],[330,100,99]]).trades;assert.deepEqual([away[id('4246','wait','limit')][col('why')],away[id('4246','wait','limit')][col('net')]],['NONE',0]);
 const better=play(long,[[0,100,100],[10,100,99.9],[20,99.9,100.86]]).trades[id('4246','wait','limit')];assert.equal(better[col('market')]>0,true,'below its limit already: filled at once');
});
test('adds: by the mark price two seconds later, held back in a falling candle, or resting at the level for whoever trades through it',()=>{
 // 4246 at ten times: 3 % apart. The last price dips through the first add for a moment, the mark price does not.
 const wick=play(long,[[0,100,100],[10,100,100],[20,99.5,96.9],[30,99.5,99.5],[21700,99.5,99.5],[21710,99.5,99.5]]).trades;
 assert.deepEqual(['wait','market','limit'].map(a=>wick[id('4246',a)][col('steps')]),[1,1,2]);assert.deepEqual(['wait','limit'].map(a=>wick[id('4246',a)][col('why')]),['TIME','TIME']);
 near(wick[id('4246','limit')][col('net')],10*(25*(99.5/100-1)+12.5*(99.5/97-1)),.02);
 // One falling candle down to the third level: held back, by market where the price is two seconds later, or at the level itself.
 const fall=play(long,[[0,100,100],[10,100,100],[310,100,100],[320,96.9,96.9],[325,96.8,96.8],[330,93.8,93.8],[333,93.5,93.5],[340,93.9,93.9]]).trades,get=a=>fall[id('1249',a)];
 assert.deepEqual([get('wait')[col('steps')],get('market')[col('steps')],get('limit')[col('steps')]],[2,3,3]);assert.equal(get('wait')[col('why')],'CUT');
 const one=6.25*10;near(get('market')[col('market')],one*7,.1);near(get('limit')[col('market')],one,.1);
});
test('a stop goes by the mark price and is sold two seconds later; the take-profit needs a trade beyond it',()=>{
 const stop=play(long,[[0,100,100],[10,100,100],[600,96.9,96.9],[1200,93.9,93.9],[1210,93.9,93.9],[1800,91,91],[1810,90.5,90.5],[2400,86,90],[2401,86,89.9],[2402,86,88]]).trades[id('4246','market')];assert.equal(stop[col('why')],'STOP');assert.equal(stop[col('endAfter')],2392);
 const g=tp(100),touch=play(long,[[0,100,100],[10,100,100],[20,100,g],[30,100,99.5],[40,100,g*1.0002],[50,100,g*1.0002]]).trades[0];assert.equal(touch[col('takeAfter')],30);
});
test('the rest after the take-profit: at once, two seconds later, all of it at the take-profit, or an order above it with breakeven under it',()=>{
 for(const [s,f] of [[long,x=>x],[{...long,d:-1},x=>200-x]]){
  const d=s.d,g=tp(100,d),up=x=>g*(1+d*x/100),q=play(s,[[0,100,100],[10,100,100],[60,f(100.5),f(101.5)],[61,f(100.6),f(101.3)],[62,f(100.7),f(101.2)],[80,f(101),f(101.7)],[90,f(100.2),f(100.1)],[92,f(100.1),f(100.05)]]).trades[0][col('exits')];
  const net=p=>25*10*(.2*d*(g/100-1)+.8*d*(p/100-1)),want=[[f(101.5),0,0],[f(101.2),2,0],[f(100.05),32,0],[g,0,1],[up(.3),0,1],[up(.6),20,1],[f(100.05),32,0]];
  want.forEach(([p,after,limit],k)=>{near(q[k][0],net(p),.011);assert.deepEqual(q[k].slice(1),[after,limit],FILL_EXITS[k].join(' '))});
 }
 const rest=play(long,[[0,100,100],[10,100,100],[60,101,101],...Array.from({length:900},(_,i)=>[70+i*10,101,101])]).trades[0][col('exits')];assert.equal(rest[way('up',1)][1],7210);assert.equal(rest[way('up',1)][2],0);
});
test('costs: a market fill costs its distance and the taker fee, a resting one the maker fee; a hole, the end, no price',()=>{
 const rows=[[0,100,100],[10,100,100],[60,100.5,101.2],[70,101,101.2],[80,100,100],[90,100,100]],x=play(long,rows,FILL_COST).trades[0],e=100*(1+FILL_COST.market),g=tp(e),q=250/e,fee=q*e*FILL_COST.taker,all=x[col('exits')][way('all')];
 near(all[0],q*(g-e)-fee-q*g*FILL_COST.maker);near(x[col('exits')][0][0],.2*q*(g-e)+.8*q*(101.2*(1-FILL_COST.market)-e)-fee-.2*q*g*FILL_COST.maker-.8*q*101.2*(1-FILL_COST.market)*FILL_COST.taker);
 const b=fillReplay([long,{...long,at:T+900}]);for(const t of [0,10,20,700,1000])b.feed(T+t,100,100,100);const r=b.done().trades;assert.deepEqual([r.length,r[0][col('why')],r[18][col('why')]],[36,'GAP','NO_PRICE']);
 assert.equal(play(long,[[0,100,100],[10,100,100],[20,100,100.1]]).trades[0][col('why')],'CUT');assert.equal(fillReplay([long]).done().trades.length,18);
});
const file=from=>{let s='';for(let i=0;i<=2000;i++)s+=`${from/1000+i*10}.5,100,${i>400?102:100},${i>400?102:100}\n`;return gzipSync(s)};
const fetcher=asked=>async url=>{asked.push(url);const ym=url.match(/-(\d{6})\./)[1],b=file(Date.UTC(+ym.slice(0,4),+ym.slice(4)-1,1));return {ok:true,status:200,headers:new Map([['content-length',String(b.length)]]),body:new ReadableStream({start(c){c.enqueue(new Uint8Array(b));c.close()}})}};
test('all of it: the same coins and months, a file a month, what it is written with; no key and no order anywhere',async()=>{
 const items=scalpItems(['202611:*A|1L10a2,2S10a2','202610:C|1L10a']),dir=fs.mkdtempSync(path.join(os.tmpdir(),'fill-')),asked=[],one=await fillMonth(items[0],{fetcher:fetcher([])});
 assert.deepEqual([one.contract,one.drawn,one.signals,one.trades.length,one.opens.length],['A_USDT',true,2,36,2]);
 const r=await runFillStudy({dir,items,gapMs:0,sleep:async()=>{},fetcher:fetcher(asked)});assert.deepEqual([r.ok,r.items,r.trades,asked.length],[true,2,54,2]);
 const info=JSON.parse(fs.readFileSync(path.join(dir,'info.json'),'utf8'));assert.deepEqual([info.version,info.ladders.length,info.exits.length,info.columns],[1,18,7,[...FILL_COLUMNS]]);
 assert.deepEqual(fs.readdirSync(dir).filter(f=>f.endsWith('.jsonl')).sort(),['trades-2026-10.jsonl','trades-2026-11.jsonl']);assert.equal(Object.keys(FILL_OUTPUTS)[1],'scalp-gate/fill-study/trades-2026-11.jsonl');assert.equal(Object.keys(FILL_OUTPUTS).length,13);
 for(const f of ['fill_study.mjs','scripts/fill-study.mjs'])assert.doesNotMatch(fs.readFileSync(new URL('../'+f,import.meta.url),'utf8'),/process\.env|placeOrder|API_KEY|SECRET/);
 assert.match(fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8'),/\['fill-study',FILL_STUDY_VERSION,FILL_OUTPUTS\]/);
});
