// The opening handshake can stall before the idle watchdog starts. Some
// implementations emit only error, others emit error followed by close.
export function watchGateSocket(ws,owner,{setTimer,clearTimer,o},fail){
 let timer=setTimer(()=>{
  timer=null;
  if(owner.ws===ws&&owner.state==='CONNECTING')fail('CONNECT_TIMEOUT');
 },o.connectMs);
 const cancel=()=>{
  if(timer!=null)clearTimer(timer);
  timer=null;
 };
 ws.addEventListener('open',cancel);
 ws.addEventListener('error',e=>{if(owner.ws===ws)fail(e?.error||e)});
 ws.addEventListener('close',e=>{if(owner.ws===ws)fail(e)});
 return cancel;
}

// One incident per feed. Poll outside the trading and socket callbacks.
// Recovery requires actual prices on the new connection, not just an open
// event, subscription requests or pongs.
export class GateStreamAlerts{
 constructor({notify,now=Date.now,delayMs=60_000,stableMs=20_000}){
  Object.assign(this,{notify,now,delayMs,stableMs});
  this.incidents=new Map();
 }
 async check(feed,s){
  if(!s?.enabled||!s.contracts||s.state==='OFF'||s.state==='IDLE'){
   this.incidents.delete(feed);
   return;
  }
  const ticker=feed==='ticker',name=ticker?'실시간 가격':'5분봉';
  const ok=s.state==='OPEN'&&s.subscribed===s.contracts&&
   (ticker?s.live>0:s.connections>0&&s.receivingConnections===s.connections);
  const now=this.now();
  let info=this.incidents.get(feed);
  if(!info){
   if(ok)return;
   info={since:now,reported:false,busy:false,retryAt:0};
   this.incidents.set(feed,info);
  }
  if(ok)info.healthySince??=now;
  else info.healthySince=null;
  if(info.busy)return;
  if(ok){
   if(!info.reported){this.incidents.delete(feed);return}
   if(now-info.healthySince<this.stableMs)return;
  }else if(info.reported||now-info.since<this.delayMs)return;
  if(now<info.retryAt)return;
  const detail=ticker?'최근 표시가격 수신 '+s.live+'/'+s.contracts+'종목':
   '시세 수신 연결 '+s.receivingConnections+'/'+s.connections+'개';
  const text=(ok?'✅':'⚠️')+' Gate.io '+name+(ok?' 수신 복구':' 수신 장애')+
   '\n구독 요청 '+s.subscribed+'/'+s.contracts+'종목 · '+detail+
   '\n'+(ok?'정상 수신을 다시 확인했습니다.':'자동 재연결을 감시 중입니다. 시세가 지연될 수 있습니다.');
  info.busy=true;
  try{
   const sent=await this.notify(text);
   if(sent===false){info.retryAt=this.now()+60_000;return}
   if(ok||sent!==true){
    if(this.incidents.get(feed)===info)this.incidents.delete(feed);
   }else info.reported=true;
  }catch(e){
   info.retryAt=this.now()+60_000;
   throw e;
  }finally{info.busy=false}
 }
}
