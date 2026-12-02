// Official monthly ADP report and the first complete minute after its scheduled release.
import {readStore,atomicWriteStore} from './persistence.mjs';

const minute=60_000;
const newsroom='https://mediacenter.adp.com/press-releases';
const kst=at=>new Date(at).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hourCycle:'h23'});
const jobs=n=>Number.isFinite(n)?n.toLocaleString('ko-KR')+'명':'미확인';
const number=s=>Number(s.replaceAll(',','').replace('−','-'));
const months=new Intl.DateTimeFormat('en-US',{month:'long',timeZone:'UTC'});

function reportingMonth(at,offset=1){
 const d=new Date(at);
 return new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()-offset,1));
}

export function parseAdpReport(html,at){
 const text=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ')
  .replace(/<[^>]+>|&nbsp;|&#160;/gi,' ').replace(/\s+/g,' ');
 const month=months.format(reportingMonth(at));
 const match=text.match(new RegExp('private[- ]sector employment (increased|decreased|rose|fell|declined)(?: by)? ([0-9,]+) jobs in '+month+'\\b','i'));
 const alternative=!match&&text.match(new RegExp('private (?:sector )?employers (added|shed|lost) ([0-9,]+) jobs in '+month+'\\b','i'));
 const value=match||alternative;
 const flat=text.match(new RegExp('private[- ]sector employment (?:was |remained )?unchanged in '+month+'\\b','i'));
 if(!value&&!flat)return null;
 const actual=value?number(value[2])*(/decreased|fell|declined|shed|lost/i.test(value[1])?-1:1):0;
 const prior=months.format(reportingMonth(at,2));
 const revision=text.match(new RegExp(prior+' (?:total )?number of jobs (added|lost) was revised from ([−+\\-]?[0-9,]+) to ([−+\\-]?[0-9,]+)','i'));
 const signed=s=>revision[1].toLowerCase()==='lost'?-Math.abs(number(s)):number(s);
 return {actual,previous:revision?signed(revision[2]):null,revised:revision?signed(revision[3]):null};
}

async function get(url,fetcher){
 const res=await fetcher(url,{signal:AbortSignal.timeout(4500),headers:{'Cache-Control':'no-cache'}});
 if(!res.ok)throw Error('HTTP_'+res.status);
 return res;
}

export async function fetchOfficialAdp(at,fetcher=fetch){
 const index=await (await get(newsroom,fetcher)).text();
 const day=new Date(at).toISOString().slice(0,10);
 for(const link of index.matchAll(/href\s*=\s*["']([^"']+)["']/gi)){
  let url;
  try{url=new URL(link[1],newsroom)}catch{continue}
  if(url.origin!=='https://mediacenter.adp.com'||!url.pathname.toLowerCase().startsWith('/'+day+'-adp-national-employment-report-')||
   /preliminary|weekly/i.test(url.pathname))continue;
  const report=parseAdpReport(await (await get(url.href,fetcher)).text(),at);
  if(report)return {...report,url:url.href};
 }
 return null;
}

export async function fetchYield(fetcher=fetch){
 const url='https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=US2Y&requestMethod=itv&output=json';
 const json=await (await get(url,fetcher)).json();
 const q=json?.FormattedQuoteResult?.FormattedQuote?.find(row=>row.symbol==='US2Y');
 if(!q)return null;
 const time=q.last_time_msec??q.last_time;
 let at=/^\d{10,13}$/.test(time)?Number(time)*(String(time).length===10?1000:1):NaN;
 if(typeof time==='string'&&/(?:Z|[+-]\d{2}:?\d{2})$/i.test(time))at=Date.parse(time);
 if(!Number.isFinite(at)&&q.last_timedate){
  const stamp=String(q.last_timedate).replace(/\bEST\b/,'GMT-0500').replace(/\bEDT\b/,'GMT-0400');
  const us=stamp.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)\s+GMT([+-]\d{4}),?\s+(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/i);
  if(us){
   const [,h,m,sec,ampm,offset,mo,d,y]=us;
   const hour=Number(h)%12+(ampm.toUpperCase()==='PM'?12:0);
   at=Date.parse(`${y.length===2?'20'+y:y}-${mo}-${d}T${String(hour).padStart(2,'0')}:${m}:${sec||'00'}${offset}`);
  }else if(/GMT[-+]\d{4}/.test(stamp))at=Date.parse(stamp);
 }
 const raw=String(q.last??'').trim().replace(/%$/,'');
 const value=Number(raw);
 return raw!==''&&Number.isFinite(value)&&Number.isFinite(at)?{at,value}:null;
}

export async function minuteReturn(symbol,at,fetcher=fetch){
 const url='https://query1.finance.yahoo.com/v8/finance/chart/'+encodeURIComponent(symbol)+'?interval=1m&range=1d';
 const json=await (await get(url,fetcher)).json();
 const chart=json.chart?.result?.[0];
 if(chart?.meta?.symbol!==symbol)return null;
 const start=chart.timestamp?.indexOf(at/1000);
 if(!(start>0)||chart.timestamp[start-1]!==at/1000-60)return null;
 if(!(chart.timestamp[start+1]>=at/1000+60||chart.meta.regularMarketTime>=at/1000+60))return null;
 const close=chart.indicators?.quote?.[0]?.close||[];
 return close[start]>0&&close[start-1]>0?(close[start]/close[start-1]-1)*100:null;
}

export function releaseText(s){
 return [`📢 미국 ADP 민간고용 · ${reportingMonth(s.at).getUTCMonth()+1}월 · ${kst(s.at)} KST`,
  `실제 ${jobs(s.report.actual)} · 시장 예상 ${s.forecast||'미확인'}`,
  s.report.revised==null?`전월 ${s.previous||'미확인'} · 수정치 미확인`:`전월 수정 ${jobs(s.report.previous)} → ${jobs(s.report.revised)}`,
  `공식 원문 확인 ${kst(s.observedAt)} KST`,s.report.url].join('\n');
}
function change(n,unit){return Number.isFinite(n)?(n>0?'+':'')+n.toFixed(2)+unit:'해당 시각 시세 미확인'}
function reactionText(s){
 const r=s.reaction;
 return [`${s.followed?'시세 보완 · ':''}미국 ADP 발표 후 첫 1분 · ${kst(s.at)}~${kst(s.at+minute)} KST`,
  '미국 2년물 금리 '+change(r.yieldBp,'bp')+(r.yieldBp!=null?` (${kst(s.before.at)} → ${kst(s.after.at)} KST)`:''),
  '달러지수(DXY) '+change(r.dollar,'%'),'나스닥100 선물(NQ) '+change(r.nasdaq,'%')].join('\n');
}

export class AdpWatch{
 constructor({file,official=fetchOfficialAdp,yieldQuote=fetchYield,barReturn=minuteReturn,send,publish=()=>{},now=Date.now}){
  Object.assign(this,{file,official,yieldQuote,barReturn,send,publish,now});
  this.state=readStore(file);
 }
 save(){atomicWriteStore(this.file,this.state)}
 async sample(at){
  const s=this.state,now=this.now();
  if((now<at-minute||now>at+minute+8000)||now<(this.nextQuote||0))return;
  this.nextQuote=now+5000;
  const q=await this.yieldQuote().catch(()=>null);
  if(!q||q.at>this.now())return;
  const slot=q.at>=at-minute&&q.at<at?'before':q.at>=at+45000&&q.at<=at+minute?'after':null;
  if(slot&&(!s[slot]||q.at>s[slot].at)){s[slot]=q;this.save()}
 }
 async tick(event){
  const now=this.now(),at=event?.at;
  if(!at||this.busy||now<at-minute||now>at+30*minute)return;
  this.busy=true;
  try{
   if(this.state?.at!==at){this.state={at,forecast:event.forecast||null,previous:event.previous||null};this.save()}
   const s=this.state;
   if(!s.report&&now<=at){
    s.forecast=event.forecast||s.forecast;
    s.previous=event.previous||s.previous;
   }
   const work=async()=>{
    if(now<at)return;
    if(!s.report){
     if(now<(this.nextOfficial||0))return;
     this.nextOfficial=now+(now<at+2*minute?3000:15000);
     const report=await this.official(at);
     if(!report)return;
     Object.assign(s,{report,observedAt:this.now()});this.save();this.publish();
    }
    if(!s.sent){
     if(now<(this.nextSend||0))return;
     this.nextSend=now+15000;
     if(await this.send(releaseText(s))){s.sent=true;this.save()}
    }
   };
   const results=await Promise.allSettled([work(),this.sample(at)]);
   if(results[0].status==='rejected')throw results[0].reason;
   if(!s.sent||this.now()<at+minute||this.now()<(this.nextReaction||0))return;
   const prior=s.reaction||{};
   if(s.followed&&prior.dollar!=null&&prior.nasdaq!=null&&(prior.yieldBp!=null||(!s.after&&this.now()>at+minute+8000)))return;
   this.nextReaction=this.now()+(s.followed?30000:15000);
   const getBar=symbol=>this.barReturn(symbol,at).catch(()=>null);
   const [dollar,nasdaq]=await Promise.all([prior.dollar??getBar('DX-Y.NYB'),prior.nasdaq??getBar('NQ=F')]);
   const yieldBp=s.before&&s.after?(s.after.value-s.before.value)*100:null;
   const reaction={dollar,nasdaq,yieldBp};
   if(s.followed&&JSON.stringify(prior)===JSON.stringify(reaction))return;
   const delivered=await this.send(reactionText({...s,reaction}));
   if(delivered){s.reaction=reaction;s.followed=true;this.save()}
  }finally{this.busy=false}
 }
}
