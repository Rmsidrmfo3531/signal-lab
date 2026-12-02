import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {AdpWatch,fetchOfficialAdp,fetchYield,minuteReturn,parseAdpReport} from '../adp_release.mjs';
import {activeAdpEvent,buildEconomicCalendarReport} from '../economic_calendar.mjs';

const at=Date.parse('2026-12-02T13:15:00Z');
const slug='/2026-12-02-ADP-National-Employment-Report-Private-Sector-Employment';
const url='https://mediacenter.adp.com'+slug;
const article='Private-sector employment decreased by 12,000 jobs in November. The October total number of jobs added was revised from 86,000 to 84,000.';
const report={actual:-12000,previous:86000,revised:84000,url};

test('ignores stale, weekly and off-site links and requires the reporting month',async()=>{
 const list=['https://example.org'+slug,slug.replace('12-02','11-04'),slug+'-Preliminary',slug];
 const fetched=[];
 const fetcher=async href=>{
  fetched.push(href);
  return new Response(href.endsWith('press-releases')?list.map(link=>`<a href="${link}">report</a>`).join(''):article);
 };
 assert.deepEqual(await fetchOfficialAdp(at,fetcher),report);
 assert.equal(fetched.length,2);
 assert.equal(parseAdpReport(article.replace('November','October'),at),null);
 assert.equal(parseAdpReport('Private-sector employment was unchanged in November.',at).actual,0);
});

test('official release appears once in recent results and retains forecast and revision',()=>{
 const event=activeAdpEvent([],at);
 assert.equal(event.at,at);
 assert.equal(activeAdpEvent([],at+31*60000),null);
 const provider={at,familyKey:'ADP',title:'ADP Employment Change',forecast:'15K'};
 assert.equal(activeAdpEvent([provider],at),provider);
 for(const events of [[],[provider]]){
  const calendar=buildEconomicCalendarReport({events,now:at+1000,officialAdp:{at,report,forecast:'15K'}});
  assert.equal(calendar.recent.length,1);
  const row=calendar.recent[0];
  assert.equal(row.actual,'-12K');
  assert.equal(row.previousBeforeRevision,'86K');
  assert.equal(row.previous,'84K');
  assert.equal(row.surprise.direction,'BELOW');
  assert.equal(row.officialUrl,url);
  assert.ok(!calendar.marketEvents.some(e=>e.family==='ADP'));
 }
});

test('requires timestamped yield and a finished target minute with an adjacent benchmark',async()=>{
 const json=v=>async()=>Response.json(v);
 const quote={last:'3.762%',symbol:'US2Y',last_timedate:'8:15:50 AM EST, 12/02/26'};
 const yieldData=()=>json({FormattedQuoteResult:{FormattedQuote:[quote]}});
 assert.deepEqual(await fetchYield(yieldData()),{at:at+50000,value:3.762});
 delete quote.last_timedate;
 assert.equal(await fetchYield(yieldData()),null);
 const row={meta:{symbol:'NQ=F'},timestamp:[at/1000-60,at/1000],indicators:{quote:[{close:[100,101]}]}};
 const bars=()=>json({chart:{result:[row]}});
 assert.equal(await minuteReturn('NQ=F',at,bars()),null);
 row.timestamp.push(at/1000+60);
 assert.ok(Math.abs(await minuteReturn('NQ=F',at,bars())-1)<1e-9);
 row.timestamp[0]-=60;
 assert.equal(await minuteReturn('NQ=F',at,bars()),null);
});

test('release, retry, restart, first minute and delayed quotes',async t=>{
 const dir=mkdtempSync(path.join(tmpdir(),'adp-watch-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 let now=at-61000,allowSend=false,haveDollar=false,officialCalls=0,published=0;
 const alerts=[];
 const create=()=>new AdpWatch({file:path.join(dir,'watch.json'),now:()=>now,
  official:async()=>{officialCalls++;return report},
  yieldQuote:async()=>({at:now,value:now<at?3.75:3.78}),
  barReturn:async symbol=>symbol==='NQ=F'?0.2:haveDollar?-0.05:null,
  send:async msg=>{if(allowSend)alerts.push(msg);return allowSend},publish:()=>published++});
 let watch=create();
 const tick=()=>watch.tick({at,forecast:'15K'});
 await tick();
 assert.equal(watch.state,null);
 now=at-10000;await tick();
 now=at;await tick();
 assert.equal(published,1);
 assert.equal(alerts.length,0);
 allowSend=true;now=at+15000;await tick();
 assert.equal(alerts.length,1);
 assert.match(alerts[0],/-12,000명/);
 watch=create();now=at+55000;await tick();
 now=at+60000;await tick();
 assert.equal(alerts.length,2);
 assert.match(alerts[1],/\+3.00bp/);
 assert.match(alerts[1],/미확인/);
 haveDollar=true;now=at+91000;await tick();
 watch=create();await tick();
 assert.equal(alerts.length,3);
 assert.match(alerts[2],/시세 보완/);
 assert.match(alerts[2],/-0.05%/);
 assert.equal(officialCalls,1);
});
