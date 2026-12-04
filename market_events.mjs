import {createHash} from 'node:crypto';
import {readStore,atomicWriteStore} from './persistence.mjs';
import {parseRSS} from './news.mjs';

const MINUTE=60_000,HOUR=60*MINUTE,DAY=24*HOUR;
const NDX_FEED='https://ir.nasdaq.com/rss/news-releases.xml?items=15';
const NDX_PRESS='https://ir.nasdaq.com/news-and-events/press-releases';
const SP_FEED='https://www.spglobal.com/spdji/en/rss/rss-details/?rssFeedName=index-news-announcements';
const SP_PRESS='https://press.spglobal.com/index.php?keywords=S%26P+500&l=25';
const HOUSE='https://foreignaffairs.house.gov/news/press-releases';
const NASDAQ_API='https://api.nasdaq.com';
const ANT_ID='ndx-2026-ant';
const ANT_REVIEW=Date.parse('2026-12-11T16:00:00-05:00');
const ANT_EFFECTIVE='2026-12-21';
const LAUNCHED=Date.parse('2026-12-04T00:00:00+09:00');
const WATCH_EARNINGS=new Set('ANT NVDA AVGO AMD ORCL ADBE MSFT META GOOGL AMZN TSLA AAPL PLTR MU TSM COIN MSTR'.split(' '));
const kst=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const marketDate=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const etOffset=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'});
const month='Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
const namedDate=new RegExp('\\b(?:'+month+')\\.?\\s+\\d{1,2},\\s+20\\d{2}','i');
const dayString=s=>/^20\d\d-\d\d-\d\d$/.test(String(s))&&Number.isFinite(Date.parse(s))&&new Date(Date.parse(s)).toISOString().startsWith(s)?s:null;
const dayOf=at=>marketDate.format(at);
const monthKey=now=>dayOf(now).slice(0,7);
const digest=str=>createHash('sha256').update(str).digest('hex').slice(0,18);

export function nyTime(date,hour,minute=0){
 if(!dayString(date)||!Number.isInteger(hour)||hour<0||hour>23||!Number.isInteger(minute)||minute<0||minute>59)return null;
 const guess=Date.parse(date+'T12:00:00Z');
 const zone=etOffset.formatToParts(guess).find(p=>p.type==='timeZoneName')?.value;
 const offset=Number(zone?.match(/GMT(-\d+)/)?.[1]);
 return Number.isFinite(offset)?Date.parse(date)+(hour-offset)*HOUR+minute*MINUTE:null;
}
function dateValue(value){
 const s=String(value??'').trim();
 const direct=dayString(s);
 if(direct)return direct;
 const m=s.match(/^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/);
 if(m)return dayString([m[3],m[1].padStart(2,'0'),m[2].padStart(2,'0')].join('-'));
 const named=s.match(namedDate)?.[0];
 const t=named?Date.parse(named.replace('.','')+' 12:00 GMT'):NaN;
 return Number.isFinite(t)?new Date(t).toISOString().slice(0,10):null;
}

const curated=[
 {id:'avgo-2026-q4',category:'실적',date:'2026-12-09',status:'회사 일정 확정',confirmed:true,symbol:'AVGO',
  title:'브로드컴(AVGO) 4분기 실적',detail:'미국 장 마감 후 발표. 정확한 공개 시각은 지정되지 않았습니다.',source:'Broadcom IR',
  url:'https://investors.broadcom.com/news-releases/news-release-details/broadcom-inc-announce-fourth-quarter-and-fiscal-year-2026'},
 {id:'orcl-2027-q2',category:'실적',date:'2026-12-14',status:'회사 일정 확정',confirmed:true,symbol:'ORCL',
  title:'오라클(ORCL) 2분기 실적',detail:'회계연도 2027년 2분기. 회사 IR에서 날짜를 공지했습니다.',source:'Oracle IR',
  url:'https://investor.oracle.com/faq/default.aspx?print=1'},
];
const antForecast={id:ANT_ID,category:'지수 변경',status:'편입 전망',title:'앤트로픽(ANT) · 나스닥100 편입 여부',
 date:dayOf(ANT_REVIEW),at:ANT_REVIEW,after:true,detail:'미국 12/11 장 마감 이후 명단 발표 예상. 편입 시 12/21 23:30 KST 반영 예정.',source:'Reuters',
 url:'https://www.reuters.com/business/anthropic-seen-joining-nasdaq-100-annual-reshuffle-jp-morgan-says-2026-12-01/'};

function textOf(html){
 return String(html).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ')
  .replace(/<[^>]*>/g,' ').replace(/&(#\d+|#x[0-9a-f]+|amp|nbsp|quot|apos|lt|gt|ndash|mdash|reg);/gi,(whole,e)=>{
   if(e[0]==='#'){
    const code=e[1].toLowerCase()==='x'?parseInt(e.slice(2),16):Number(e.slice(1));
    return code>31&&code<=0x10ffff?String.fromCodePoint(code):' ';
   }
   return ({amp:'&',nbsp:' ',quot:'"',apos:"'",lt:'<',gt:'>',ndash:'–',mdash:'—',reg:'®'})[e.toLowerCase()]??whole;
  }).replace(/\s+/g,' ').trim();
}
function urlOn(value,base,hosts){
 try{
  const u=new URL(value,base);
  if(u.protocol==='https:'&&!u.username&&!u.password&&hosts.includes(u.hostname)){u.hash='';return u.href}
 }catch{}
 return null;
}
function htmlLinks(html,base,hosts,match){
 const items=new Map();
 for(const entry of html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)){
  const url=urlOn(textOf(entry[1]),base,hosts),title=textOf(entry[2]);
  if(url&&title&&match(title,url))items.set(url,{title,link:url});
 }
 return [...items.values()];
}
async function response(url,fetcher){
 const origin=new URL(url);
 const res=await fetcher(url,{signal:AbortSignal.timeout(6500),redirect:'follow',
  headers:{Accept:'application/json,application/rss+xml,text/html,*/*','User-Agent':'Mozilla/5.0 (compatible; SignalLab calendar)',
   ...(origin.origin===NASDAQ_API?{Referer:'https://www.nasdaq.com/',Origin:'https://www.nasdaq.com'}:{})}});
 if(!res.ok)throw Error('HTTP_'+res.status);
 if(res.url){
  const target=new URL(res.url);
  if(target.protocol!=='https:'||target.hostname.replace(/^www\./,'')!==origin.hostname.replace(/^www\./,''))throw Error('UNEXPECTED_REDIRECT');
 }
 return res;
}
async function publishedLinks({feed,press,hosts,match},now,fetcher){
 try{
  const res=await response(feed,fetcher);
  const xml=await res.text();
  if(!/<(?:rss|channel)[\s>]/i.test(xml))throw Error('RSS_INVALID');
  return parseRSS(xml,'',now).filter(item=>urlOn(item.link,feed,hosts)&&match(item.title,item.link));
 }catch{
  const html=await (await response(press,fetcher)).text();
  if(!/<(?:html|main|body)\b/i.test(html))throw Error('PRESS_INVALID');
  return htmlLinks(html,press,hosts,match);
 }
}
const ndxTitle=t=>/nasdaq[\s\-–‑]*100\b/i.test(t)&&/changes?|reconstitution|add(?:ed|s|ition)?|replace|remov|join/i.test(t);
const spTitle=t=>/\bS\s*&\s*P\s*500\b/i.test(t)&&/join|added|addition|replac|chang|remov|deleted/i.test(t);
const HOUSE_HOST=['foreignaffairs.house.gov'];
const indexSources=[
 {key:'NDX',source:'Nasdaq',feed:NDX_FEED,press:NDX_PRESS,hosts:['ir.nasdaq.com','www.nasdaq.com'],match:(title,url)=>ndxTitle(title)&&/\/news-releases\/news-release-details\/|\/press-release\//.test(new URL(url).pathname)},
 {key:'SPX',source:'S&P DJI',feed:SP_FEED,press:SP_PRESS,hosts:['www.spglobal.com','press.spglobal.com'],match:spTitle},
];
function postedDate(html,url){
 const meta=html.match(/(?:article:published_time|datePublished)\s*["']?\s*(?:content\s*=|:)\s*["']([^"']+)/i)?.[1];
 const stamp=Date.parse(meta||'');
 if(Number.isFinite(stamp))return stamp;
 const iso=String(url).match(/\b20\d{2}-\d{2}-\d{2}\b/)?.[0];
 const explicit=html.match(/<time\b[^>]*\bdatetime=["']([^"']+)/i)?.[1];
 const date=iso||dateValue(explicit?.slice(0,10))||dateValue(textOf(html).match(namedDate)?.[0]);
 return date?nyTime(date,0):null;
}

function tickers(text){
 return [...new Set([...text.matchAll(/\((?:Nasdaq|NYSE|Cboe)\s*:\s*([A-Z][A-Z0-9.\-]{0,9})\)/gi)].map(m=>m[1].toUpperCase()))];
}
function listBlock(text,verb){
 const match=text.match(new RegExp('will be '+verb+' (?:to|from) the (?:Index|Nasdaq[ -]?100(?: Index)?)\\s*[:：]\\s*(.{1,2000}?\\))(?=\\s*\\.(?:\\s|$))','i'));
 return match?.[1]??null;
}
const wordCounts={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12};
function expectedAdditions(text){
 const declared=text.match(/following\s+(\w+)\s+(?:companies|securities)\s+will be added/i)?.[1]?.toLowerCase();
 return Number(declared)||wordCounts[declared]||null;
}

function spxChanges(html){
 const groups=new Map();
 for(const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
  const cells=[...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m=>textOf(m[1]));
  const index=cells.findIndex(cell=>/^S\s*&\s*P\s*500[®™]?$/i.test(cell));
  if(index<0)continue;
  const action=cells[index+1],ticker=cells[index+3],date=cells.slice(0,index).map(dateValue).find(Boolean)||null;
  if(!/^(?:Addition|Deletion)$/i.test(action||'')||!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(ticker||''))continue;
  const group=groups.get(date)||{add:new Set(),remove:new Set()};
  (/^Addition$/i.test(action)?group.add:group.remove).add(ticker);
  groups.set(date,group);
 }
 return groups;
}
export function parseIndexNotice({title,link,source,key,published},html,now){
 if(!(key==='NDX'?ndxTitle(title):spTitle(title)))return [];
 const plain=textOf(html),prefix=plain.match(/\beffective\b.{0,115}/gi)||[];
 const headlineDate=prefix.map(x=>dateValue(x)).find(Boolean);
 const publishedAt=Number.isFinite(published)?published:postedDate(html,link);
 const earliest=dayOf(now-7*DAY),latest=dayOf(now+60*DAY);
 const annual=key==='NDX'&&/annual|연례/i.test(title);
 const indexLabel=key==='NDX'?'나스닥100':'S&P 500';
 const build=(date,additions,deletions)=>{
  if(!date||date<earliest||date>latest)return null;
  const open=/prior to (?:the )?(?:market open|open of trading)|before (?:the )?(?:market open|opening bell)|at (?:the )?(?:market open|open of trading)/i.test(prefix.find(x=>dateValue(x)===date)||'');
  const names=[additions.length?'편입 '+additions.join(', '):'',deletions.length?'편출 '+deletions.join(', '):''].filter(Boolean);
  return {id:annual?'ndx-annual-'+date:'index-'+digest(key+'|'+date+'|'+title.toLowerCase().replace(/[^a-z0-9]+/g,' ')),
   category:'지수 변경',date,at:open?nyTime(date,9,30):null,source,url:link,publishedAt,confirmed:true,status:'공식 발표',
   title:indexLabel+(annual?' 정기 변경':' 구성 종목 변경'),detail:(names.join(' · ')||title).slice(0,380),
   notify:true,remind:open,revision:digest(date+'|'+(names.join('|')||title))};
 };
 if(key==='SPX'){
  const table=spxChanges(html);
  if(table.size)return [...table].map(([date,g])=>build(date||headlineDate,[...g.add],[...g.remove])).filter(Boolean);
 }
 const added=listBlock(plain,'added'),removed=listBlock(plain,'removed');
 const additions=added?tickers(added):[],deletions=removed?tickers(removed):[];
 const notice=build(headlineDate,additions,deletions);
 if(!notice)return [];
 const {date,at,remind:open}=notice;
 const names=[additions.length?'편입 '+additions.join(', '):'',deletions.length?'편출 '+deletions.join(', '):''].filter(Boolean);
 if(key!=='NDX')return [notice];
 const inList=Boolean(added&&(/\banthropic\b/i.test(added)||additions.includes('ANT'))||
  /\bAnthropic(?:\s+PBC)?(?:\s*\([^)]{1,30}\))?\s+will be added to the Nasdaq[ -]?100/i.test(plain));
 // An incomplete list does not settle an unlisted ticker. An off-cycle inclusion must explicitly name ANT.
 const expected=expectedAdditions(plain);
 const complete=annual&&date===ANT_EFFECTIVE&&added&&expected&&additions.length===expected;
 if(inList&&date>=dayOf(LAUNCHED)||complete){
  const status=inList?'편입 확정':'이번 정기 편입 명단에 없음';
  return [{...notice,id:ANT_ID,status,title:'앤트로픽(ANT) · 나스닥100 정기 변경',
   date:inList?date:dayOf(publishedAt??now),at:inList?at:publishedAt??null,
   detail:[status,names.join(' · ')].filter(Boolean).join(' · ').slice(0,380),
   remind:Boolean(inList&&open),revision:digest(status+'|'+date+'|'+names.join('|'))}];
 }
 return [notice];
}

async function indexEvents(config,now,fetcher){
 const links=await publishedLinks(config,now,fetcher);
 const result=await Promise.allSettled(links.slice(0,12).map(async row=>{
  const html=await (await response(row.link,fetcher)).text();
  return parseIndexNotice({...config,...row},html,now);
 }));
 if(result.length&&result.every(r=>r.status==='rejected'))throw Error('INDEX_NOTICE_READ_FAILED');
 return result.flatMap(r=>r.status==='fulfilled'?r.value:[]);
}

function hearingTitle(t){
 return /\b(?:nvidia|jensen huang|tim teter|advanced computing|semiconductor|AI chip|export controls?)\b/i.test(t)&&
 /hearing|testif|interview|appear|roundtable|briefing|transcript|takeaways/i.test(t);
}
export function parseHearingNotice({title,link},html,now){
 if(!hearingTitle(title))return null;
 const plain=textOf(html),advisory=/advisory|appear|will (?:testif|hold)|announces? (?:a )?hearing/i.test(title);
 const publishedAt=postedDate(html,link);
 const when=plain.match(/\bDate\s*:\s*(.{8,85}?)(?=\s+Time\s*:)/i)?.[1];
 const hm=plain.match(/\bTime\s*:\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
 const date=advisory?(dateValue(when)||null):(publishedAt?dayOf(publishedAt):null);
 if(!date||date<dayOf(now-7*DAY)||date>dayOf(now+60*DAY))return null;
 const h=hm?(Number(hm[1])%12+(/^p/i.test(hm[3])?12:0)):null;
 const at=advisory&&hm?nyTime(date,h,Number(hm[2]||0)):null;
 return {id:'house-'+digest(link),category:'청문회·정책',title:advisory?'미 하원 · 청문회·면담 일정':'미 하원 · 청문회·면담 후속 공개',
  date,at,source:'미 하원 외교위',url:link,publishedAt,status:advisory?'공식 일정':'결과 공개',confirmed:true,
  detail:title.slice(0,260),notify:true};
}
async function hearings(now,fetcher){
 const page=await (await response(HOUSE,fetcher)).text();
 const links=htmlLinks(page,HOUSE,HOUSE_HOST,(title,url)=>hearingTitle(title)&&/\/news\/press-releases\//.test(new URL(url).pathname));
 const rows=await Promise.all(links.slice(0,5).map(async row=>parseHearingNotice(row,await (await response(row.link,fetcher)).text(),now)));
 return rows.filter(Boolean);
}
const dollars=v=>Number(String(v??'').replace(/[$,\s]/g,''));
export function parseIpoCalendar(payload){
 const data=payload?.data;
 if(!data||(!Array.isArray(data.upcoming?.rows)&&!Array.isArray(data.priced?.rows)))throw Error('IPO_CALENDAR_INVALID');
 const out=[];
 for(const [kind,group] of [['priced',data.priced],['upcoming',data.upcoming]]){
  for(const row of group?.rows??[]){
   const symbol=String(row.proposedTickerSymbol??row.symbol??'').toUpperCase();
   const date=dateValue(kind==='priced'?(row.pricedDate??row.proposedOfferDate):(row.proposedOfferDate??row.expectedPriceDate));
   const prices=String(row.sharePrice??row.proposedSharePrice??'').split(/\s*[-–]\s*/).map(dollars);
   const amount=dollars(row.dollarValueOfSharesOffered??row.offerAmount)||Math.min(...prices)*dollars(row.sharesOffered);
   if(!/^[A-Z][A-Z0-9.]{0,9}$/.test(symbol)||!date||!Number.isFinite(amount)||amount<1e9||
      /acquisition corp|blank.check|special purpose/i.test(row.companyName||''))continue;
   const priced=kind==='priced';
   out.push({id:'ipo-'+symbol+(priced?'-priced':'-expected'),category:'대형 IPO',date,source:'Nasdaq IPO Calendar',
    status:priced?'공모가 공개':'예상 일정',confirmed:priced,title:(row.companyName||symbol)+' ('+symbol+') · IPO',
    detail:'공모 규모 약 '+(amount/1e8).toLocaleString('ko-KR',{maximumFractionDigits:1})+'억 달러'+(priced?' · 공모가 공개일':' · 공모 일정 추정'),
    url:'https://www.nasdaq.com/market-activity/ipos',publishedAt:priced?nyTime(date,0):null,notify:priced,symbol});
  }
 }
 const priced=new Set(out.filter(r=>r.confirmed).map(r=>r.symbol));
 return out.filter(r=>r.confirmed||!priced.has(r.symbol));
}

export function parseEarningsCalendar(payload,date){
 const rows=payload?.data?.rows;
 if(!Array.isArray(rows))throw Error('EARNINGS_CALENDAR_INVALID');
 return rows.flatMap(row=>{
  const symbol=String(row.symbol??'').toUpperCase();
  if(!WATCH_EARNINGS.has(symbol))return [];
  return [{id:'earnings-'+symbol+'-'+date,symbol,category:'실적',date,source:'Nasdaq Earnings Calendar',status:'집계 일정',
   title:(row.name||symbol)+' ('+symbol+') · 실적',detail:row.time==='time-pre-market'?'미국 장 시작 전':row.time==='time-after-hours'?'미국 장 마감 후':'발표 시각 미정',
   url:'https://www.nasdaq.com/market-activity/earnings'}];
 });
}
async function earnings(now,fetcher){
 const days=Array.from({length:10},(_,i)=>dayOf(now+i*DAY)).filter(date=>![0,6].includes(new Date(date+'T12:00Z').getUTCDay()));
 const rows=[];
 // Avoid a parallel burst of ten calendar API requests.
 for(const date of days){
  const data=await (await response(NASDAQ_API+'/api/calendar/earnings?date='+date,fetcher)).json();
  if(data?.data?.rows===null)continue;
  rows.push(...parseEarningsCalendar(data,date));
 }
 return rows;
}
async function ipos(now,fetcher){
 const months=[...new Set([monthKey(now),monthKey(now+10*DAY)])];
 const pages=await Promise.all(months.map(async m=>parseIpoCalendar(await (await response(NASDAQ_API+'/api/ipo/calendar?date='+m,fetcher)).json())));
 return pages.flat();
}

const resultFeeds=[
 {key:'avgo',seed:curated[0],feed:'https://investors.broadcom.com/rss/news-releases.xml?items=15',
  hosts:['investors.broadcom.com'],match:t=>/Broadcom(?: Inc\.?)? (?:announces|reports) (?:its )?fourth quarter/i.test(t)&&/financial results/i.test(t)},
 {key:'orcl',seed:curated[1],feed:'https://investor.oracle.com/rss/pressrelease.aspx',
  hosts:['investor.oracle.com','www.oracle.com'],match:t=>/Oracle (?:announces|reports) (?:its )?(?:fiscal (?:year )?2027 )?second quarter/i.test(t)&&/results/i.test(t)},
];
async function earningsResult(config,now,fetcher){
 const xml=await (await response(config.feed,fetcher)).text();
 if(!/<(?:rss|channel)[\s>]/i.test(xml))throw Error('EARNINGS_IR_INVALID');
 return parseRSS(xml,config.seed.source,now).filter(item=>config.match(item.title)&&urlOn(item.link,config.feed,config.hosts)&&
  dayOf(item.published)>=config.seed.date&&item.published<=now).map(item=>({...config.seed,status:'실적 발표',date:dayOf(item.published),
   at:item.published,publishedAt:item.published,url:item.link,detail:item.title,notify:true}));
}

export function marketNoticeText(event,stage){
 const headline=stage==='reminder'?'🔔 시장 이벤트 · 지수 반영 전':'📌 시장 이벤트 · '+event.status;
 const when=Number.isFinite(event.at)?kst.format(event.at)+' KST':event.date+' 미국 현지일';
 return [headline,event.title,when,event.detail,event.url].filter(Boolean).join('\n');
}

const jobs=[
 {key:'nasdaq',interval:5*MINUTE,fetch:(now,p)=>indexEvents(indexSources[0],now,p)},
 {key:'sp500',interval:5*MINUTE,fetch:(now,p)=>indexEvents(indexSources[1],now,p)},
 {key:'hearings',interval:20*MINUTE,fetch:hearings},
 {key:'earnings',interval:6*HOUR,fetch:earnings},
 {key:'ipo',interval:6*HOUR,fetch:ipos},
 ...resultFeeds.map(config=>({key:config.key,interval:5*MINUTE,fetch:(now,fetcher)=>earningsResult(config,now,fetcher)})),
];
const recentEnough=(e,now)=>e.date>=dayOf(now-7*DAY)&&e.date<=dayOf(now+60*DAY);
export class MarketEventWatch{
 constructor({file,send,publish=()=>{},now=Date.now,fetcher=fetch,sources=jobs}){
  Object.assign(this,{file,send,publish,now,fetcher,sources});
  const saved=readStore(file);
  this.state={events:saved?.events??{},sent:saved?.sent??{}};
  this.next=new Map();this.errors=new Set();this.inflight=new Map();this.sending=false;
 }
 save(){atomicWriteStore(this.file,this.state)}
 events(){
  const now=this.now(),known=Object.values(this.state.events).filter(e=>recentEnough(e,now));
  const applyAt=nyTime(ANT_EFFECTIVE,9,30);
  const forecast=now>=ANT_REVIEW&&now<applyAt?{...antForecast,date:ANT_EFFECTIVE,at:applyAt,after:false,
   status:'공식 명단 확인 중',detail:'예상 반영 시각. 나스닥 공식 편입 여부를 확인 중입니다.'}:antForecast;
  const seed=[...curated,forecast].filter(e=>recentEnough(e,now)&&!known.some(x=>x.id===e.id));
  return [...seed,...known.filter(e=>e.via!=='earnings'||![...seed,...known].some(x=>
   x.confirmed&&x.symbol===e.symbol&&Math.abs(Date.parse(x.date)-Date.parse(e.date))<=7*DAY))];
 }
 absorb(events,source){
  const now=this.now();
  let changed=false;
  if(source==='ipo'||source==='earnings'){
   const fetched=new Set(events.map(event=>event.id));
   for(const [id,previous] of Object.entries(this.state.events)){
    if(previous.via===source&&!previous.confirmed&&!fetched.has(id)){delete this.state.events[id];changed=true}
   }
  }
  for(const event of events){
   if(!event?.id||!recentEnough(event,now))continue;
   const previous=this.state.events[event.id];
   const row={...event,via:source};
   if(JSON.stringify(previous)===JSON.stringify(row))continue;
   this.state.events[event.id]=row;changed=true;
  }
  // Published notices and alert receipts live past all alert windows, but not forever.
  for(const [id,row] of Object.entries(this.state.events))if(!recentEnough(row,now)){delete this.state.events[id];changed=true}
  for(const [key,at] of Object.entries(this.state.sent))if(now-at>90*DAY){delete this.state.sent[key];changed=true}
  if(changed){this.save();this.publish()}
 }
 async refresh({force=false}={}){
  const now=this.now();
  await Promise.all(this.sources.map(job=>{
   if(this.inflight.has(job.key))return this.inflight.get(job.key);
   const fast=job.key==='nasdaq'&&now>=ANT_REVIEW&&now<ANT_REVIEW+8*HOUR;
   if(now<(this.next.get(job.key)||0)&&!(fast&&now<ANT_REVIEW+MINUTE)&&!force)return;
   const task=Promise.resolve().then(()=>job.fetch(now,this.fetcher)).then(events=>{
    const recovered=this.errors.delete(job.key);
    this.absorb(events,job.key);
    if(recovered)this.publish();
    this.next.set(job.key,now+(fast?45_000:job.interval));
   }).catch(()=>{
    if(!this.errors.has(job.key)){this.errors.add(job.key);this.publish()}
    this.next.set(job.key,now+(fast?60_000:Math.min(job.interval,10*MINUTE)));
   }).finally(()=>this.inflight.delete(job.key));
   this.inflight.set(job.key,task);
   return task;
  }));
 }
 async notify(){
  if(this.sending)return;
  this.sending=true;
  try{
   const now=this.now();
   for(const event of this.events()){
    if(event.confirmed!==true)continue;
    const canAnnounce=event.notify===true&&Number.isFinite(event.publishedAt)&&event.publishedAt>=Math.max(LAUNCHED,now-DAY)&&event.publishedAt<=now;
    const soon=event.remind===true&&event.at>now&&event.at-now<=HOUR;
    for(const [stage,due] of [['notice',canAnnounce],['reminder',soon]]){
     const key=event.id+':'+stage+':'+(stage==='notice'?(event.revision||'original'):event.at);
     if(!due||this.state.sent[key])continue;
     if(await this.send(marketNoticeText(event,stage))){this.state.sent[key]=this.now();this.save()}
    }
   }
  }finally{this.sending=false}
 }
}
