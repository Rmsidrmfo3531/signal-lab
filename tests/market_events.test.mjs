import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {MarketEventWatch,nyTime,parseIndexNotice,parseIpoCalendar,parseEarningsCalendar,parseHearingNotice} from '../market_events.mjs';
import {buildEconomicCalendarReport} from '../economic_calendar.mjs';
import {renderEconomicCalendarHTML} from '../public/econ_calendar_ui.js';

const published=Date.parse('2026-12-11T20:00:00-05:00');
const effective=Date.parse('2026-12-21T09:30:00-05:00');
const ir={key:'NDX',source:'Nasdaq',title:'Annual Changes to the Nasdaq-100 Index®',published,
 link:'https://ir.nasdaq.com/news-releases/news-release-details/annual-changes-nasdaq-100'};
function annual({company='Anthropic PBC (Nasdaq: ANT)',count='two',year=2026}={}){
 return `<article><p>Nasdaq today announced the annual reconstitution, which will become effective prior to market open on Monday, December 21, ${year}.</p>
 <p>The following ${count} companies will be added to the Index: ${company}, Example Corp. (Nasdaq: EXM).</p>
 <p>The following two companies will be removed from the Index: CoreWeave, Inc. (Nasdaq: CRWV), Old Inc. (Nasdaq: OLD).</p></article>`;
}

test('official matching-year Nasdaq release resolves ANT only from its additions list',()=>{
 const [yes]=parseIndexNotice(ir,annual(),published);
 assert.equal(yes.status,'편입 확정');
 assert.equal(yes.at,effective);
 assert.equal(yes.remind,true);
 assert.match(yes.detail,/편입 ANT, EXM · 편출 CRWV, OLD/);
 const [no]=parseIndexNotice(ir,annual({company:'Other Inc. (Nasdaq: OTH)'})+' Related reading: Anthropic.',published);
 assert.equal(no.status,'이번 정기 편입 명단에 없음');
 assert.equal(no.remind,false);
 const [incomplete]=parseIndexNotice(ir,annual({company:'Other Inc. (Nasdaq: OTH)',count:'three'}),published);
 assert.notEqual(incomplete.id,yes.id);
 assert.deepEqual(parseIndexNotice(ir,annual({year:2025}),published),[]);
});

test('S&P index changes and hearings preserve verified dates and respect Eastern daylight time',()=>{
 const sp={key:'SPX',source:'S&P DJI',title:'Example Set to Join S&P 500',published,link:'https://press.spglobal.com/2026-12-11-example'};
 const [row]=parseIndexNotice(sp,'<p>Example will join the S&P 500 effective prior to the open of trading on Monday, December 21, 2026.</p>',published);
 assert.equal(row.at,effective);
 assert.equal(row.status,'공식 발표');
 assert.equal(nyTime('2026-07-14',9,30),Date.parse('2026-07-14T13:30:00Z'));
 const notice=parseHearingNotice({title:'Media Advisory: Jensen Huang to Appear Before House Committee',
  link:'https://foreignaffairs.house.gov/news/press-releases/hearing'},'<time>December 8, 2026</time><p>Date: Monday, December 14, 2026</p><p>Time: 9:00 am ET</p>',published);
 assert.equal(notice.at,Date.parse('2026-12-14T14:00:00Z'));
 assert.equal(notice.status,'공식 일정');
});

test('earnings and IPO estimates remain distinct from official pricing or earnings results',()=>{
 const earnings=parseEarningsCalendar({data:{rows:[{symbol:'AVGO',name:'Broadcom',time:'time-after-hours'},{symbol:'XXZ'}]}},'2026-12-09');
 assert.equal(earnings.length,1);
 assert.equal(earnings[0].status,'집계 일정');
 assert.equal(earnings[0].at,undefined);
 const offer={proposedTickerSymbol:'ANT',companyName:'Anthropic PBC',proposedSharePrice:'$15.00 - $20.00',sharesOffered:'100,000,000',proposedOfferDate:'12/9/2026'};
 const forecast=parseIpoCalendar({data:{upcoming:{rows:[offer,{...offer,companyName:'Blank Check Acquisition Corp'}]}}});
 assert.equal(forecast.length,1);assert.equal(forecast[0].confirmed,false);
 const priced=parseIpoCalendar({data:{upcoming:{rows:[offer]},priced:{rows:[{...offer,pricedDate:'12/9/2026'}]}}});
 assert.equal(priced.length,1);assert.equal(priced[0].status,'공모가 공개');
});

test('the same calendar and Telegram route receive one official announcement and one reminder across restarts',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'market-events-')),file=join(dir,'events.json');
 const delivered=[];
 let now=Date.parse('2026-12-04T12:00:00Z'),permit=false;
 const make=()=>new MarketEventWatch({file,now:()=>now,sources:[],send:async text=>{if(!permit)return false;delivered.push(text);return true}});
 try{
  let watch=make();
  const forecastReport=buildEconomicCalendarReport({now,scheduledMarketEvents:watch.events()});
  assert.match(renderEconomicCalendarHTML(forecastReport),/시장 이벤트 · 지수 변경[\s\S]*?편입 전망/);
  await watch.notify();
  assert.equal(delivered.length,0);
  now=published;
  assert.ok(watch.events().some(e=>e.status==='공식 명단 확인 중'));
  const notice=parseIndexNotice(ir,annual(),now);
  watch.absorb(notice,'nasdaq');
  await watch.notify();
  assert.equal(delivered.length,0);
  permit=true;
  watch=make();
  await Promise.all([watch.notify(),watch.notify()]);
  assert.equal(delivered.length,1);
  assert.match(delivered[0],/편입 확정/);
  watch=make();
  watch.absorb(notice,'nasdaq');
  await watch.notify();
  assert.equal(delivered.length,1);
  now=effective-30*60_000;
  await watch.notify();
  assert.equal(delivered.length,2);
  assert.match(delivered[1],/지수 반영 전/);
  watch=make();
  await watch.notify();
  assert.equal(delivered.length,2);
 }finally{rmSync(dir,{force:true,recursive:true})}
});

test('a failed provider retains its last verified event and independent feeds still refresh',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'market-events-')),file=join(dir,'events.json');
 let now=published,fail=false;
 const watch=new MarketEventWatch({file,now:()=>now,send:async()=>true,sources:[
  {key:'nasdaq',interval:300_000,fetch:async()=>{if(fail)throw Error('HTTP_403');return parseIndexNotice(ir,annual(),now)}},
  {key:'ipo',interval:300_000,fetch:async()=>[]},
 ]});
 try{
  await watch.refresh();fail=true;now+=6*60_000;
  await watch.refresh();
  assert.ok(watch.events().some(e=>e.status==='편입 확정'));
  assert.deepEqual([...watch.errors],['nasdaq']);
 }finally{rmSync(dir,{force:true,recursive:true})}
});

test('the official RSS watcher follows provider-owned links and ignores a third-party forecast',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'market-events-')),file=join(dir,'events.json');
 const sent=[],fetched=[];
 const item=(title,link)=>`<item><title>${title}</title><link>${link}</link><pubDate>${new Date(published).toUTCString()}</pubDate></item>`;
 const watch=new MarketEventWatch({file,now:()=>published,send:async text=>{sent.push(text);return true},
  fetcher:async url=>{
   fetched.push(url);
   if(url.startsWith('https://ir.nasdaq.com/rss/'))return new Response('<rss><channel>'+
    item(ir.title,ir.link)+item(ir.title,'https://unofficial.example/press-release/forecast')+'</channel></rss>');
   if(url===ir.link)return new Response(annual());
   return new Response('Not available',{status:503});
  }});
 try{
  await watch.refresh();
  await watch.notify();
  assert.equal(fetched.includes(ir.link),true);
  assert.equal(fetched.some(url=>url.includes('unofficial.example')),false);
  assert.equal(sent.length,1);
  assert.match(sent[0],/편입 확정/);
 }finally{rmSync(dir,{force:true,recursive:true})}
});

test('only S&P 500 table entries trigger its constituent announcement',()=>{
 const sp={key:'SPX',source:'S&P DJI',title:'Bloom Energy Set to Join S&P 500; Others to Join S&P 100',published,
  link:'https://press.spglobal.com/2026-12-11-example'};
 const tr=(index,action,ticker,date='Dec. 21, 2026')=>'<tr>'+[date,index,action,'Example',ticker].map(value=>'<td>'+value+'</td>').join('')+'</tr>';
 const rows=parseIndexNotice(sp,'<p>Changes are effective prior to the open of trading on December 21, 2026.</p><table>'+
  tr('S&amp;P 500','Addition','BE')+tr('S&amp;P 500','Deletion','TAP')+tr('S&amp;P 100','Addition','DELL')+'</table>',published);
 assert.equal(rows.length,1);
 assert.equal(rows[0].at,effective);
 assert.equal(rows[0].detail,'편입 BE · 편출 TAP');
});
