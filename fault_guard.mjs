// A background job that fails must not take the whole server down. Node ends the process on a promise that nobody caught: one unforeseen error in a paper
// ledger, an alert or a study, and the real account's runners are gone with it until the service has started the server again (audit 2026-12-25). Such a
// failure is written down instead (log, and `memory.faults` of the report), and everything else goes on.
//
// Only for promises. An error thrown outside of one, or while the server starts, still ends the process as before: what state it is in is not known then.
const KEEP=20,LOG_AGAIN=10*60_000;
/** Never a key, a token or a chat's address: what may be one is left out. */
const clean=v=>String(v??'').replace(/bot\d+:[\w-]+/g,'bot#').replace(/https?:\/\/\S+/g,'url#').replace(/[A-Za-z0-9_-]{24,}/g,'#').replace(/\s+/g,' ').trim();

/** The first place of our own code in a stack: "gate_listing_paper.mjs:143". */
export function faultPlace(error){
 for(const line of String(error?.stack??'').split('\n').slice(1)){
  const m=/([^\s()/\\]+\.m?js):(\d+):\d+\)?$/.exec(line);
  if(m&&!/node:|node_modules/.test(line))return `${m[1]}:${m[2]}`;
 }
 return null;
}

export class FaultGuard{
 constructor({now=Date.now,log=(...a)=>console.error(...a)}={}){Object.assign(this,{now,log});this.startedAt=now();this.count=0;this.list=[]}
 /** The process keeps running once this is installed. */
 install(target=process){target.on('unhandledRejection',e=>{try{this.note(e)}catch{}});return this}
 note(error){
  const at=this.now(),what=clean(error?.code||error?.name||typeof error).slice(0,60),message=clean(error?.message??error).slice(0,160),place=faultPlace(error);
  this.count++;
  let x=this.list.find(f=>f.what===what&&f.message===message&&f.place===place);
  if(x){x.n++;x.at=at}else{x={at,firstAt:at,what,message,place,n:1};this.list.push(x);if(this.list.length>KEEP)this.list.sort((a,b)=>a.at-b.at).shift()}
  // The same one over and over (a job of every five seconds, say) does not fill the log.
  if(!(at-(x.loggedAt??-Infinity)<LOG_AGAIN)){x.loggedAt=at;this.log('[FAULT] 배경 작업 실패 (서버는 계속 동작):',what,message,place??'',x.n>1?`· ${x.n}번째`:'')}
  return x;
 }
 status(){return {since:this.startedAt,count:this.count,last:[...this.list].sort((a,b)=>b.at-a.at).slice(0,10).map(({loggedAt,...f})=>f)}}
}
