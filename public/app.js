import {notifyOn} from './notify_settings.js';
import {formatUpdateSchedule} from './update_schedule.js';
import {createLiveNoticeMerger} from './live_notice_merge.js';
const $=id=>document.getElementById(id);
let gitUpdate=false; // set once /api/update says this server updates from GitHub
const app={market:[],marketMap:new Map(),status:null,stream:null};
const fmt=(x)=>{const v=Number(x);if(!Number.isFinite(v)||v<=0)return '—';if(v>=1000)return v.toLocaleString('en-US',{maximumFractionDigits:2});if(v>=1)return v.toLocaleString('en-US',{maximumFractionDigits:4});if(v>=.01)return v.toFixed(5);return v>=.0001?v.toFixed(7):v.toFixed(Math.min(14,Math.max(8,Math.ceil(-Math.log10(v))+5))).replace(/0+$/,'').replace(/\.$/,'')};
const clock=t=>t?new Date(t).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';
// Claude's releases (user 2026-12-18 "큰 글씨, 굵게, 주황색으로 CL-만 해주면 돼"): only the CL- part is large, bold and orange.
function versionNodes(text){
 const parts=String(text??'').split(/(?<=^|\s)CL-/),out=[parts[0]];
 for(const rest of parts.slice(1)){const s=document.createElement('span');s.className='version-claude';s.textContent='CL-';out.push(s,rest)}
 return out.filter(x=>x!=='');
}
const isGeminiVersion=v=>{const s=String(v||'').trim();const tail=s.includes('→')?s.split('→').pop().trim():s;return tail.startsWith('G-')};
function setVersionMessage(node,message,version){
 const start=version?message.indexOf(version):-1;
 if(start<0){node.textContent=message;return}
 const strong=document.createElement('strong');
 strong.className='version-highlight'+(isGeminiVersion(version)?' version-gemini':'');strong.replaceChildren(...versionNodes(version));
 node.replaceChildren(message.slice(0,start),strong,message.slice(start+version.length));
}
function toast(message,error=false,version=''){const node=document.createElement('div');node.className='toast'+(error?' error':'');setVersionMessage(node,message,version);$('toastHolder').prepend(node);setTimeout(()=>node.remove(),6000)}
async function json(url,options){const res=await fetch(url,{cache:'no-store',...options});const data=await res.json().catch(()=>({}));if(!res.ok)throw Error(data.error||`HTTP ${res.status}`);return data}
function banner(title,detail){$('errorTitle').textContent=title;$('errorDetail').textContent=detail;$('connectBanner').classList.remove('hidden')}
function clearBanner(){$('connectBanner').classList.add('hidden')}
const appVersionText=info=>info?.displayVersion||(info?.version?'v'+info.version:'');
function setAppVersion(info){
 const version=appVersionText(info);
 const label=$('appVersion');
 if(!label||!version)return;
 label.replaceChildren(...versionNodes(version));label.classList.toggle('version-gemini',isGeminiVersion(version));label.hidden=false;
}
// Update state goes to the topbar update button's tooltip.
function updateStatusText(info){
 const el=$('updateButton');if(!el||gitUpdate)return;
 const current=$('appVersion')?.textContent;
 const state=info?.state||'unconfigured';
 const labels={unconfigured:'자동 업데이트 비활성 — 배포 서버 URL 미설정',checking:'새 버전 확인 중',current:'최신 버전 사용 중',staged:'새 버전 준비됨 — 서버를 재시작하면 설치',error:'업데이트 확인 오류'};
 el.title=(current?current+' · ':'')+(labels[state]||info?.message||'상태 확인 중')+(state==='staged'&&info?.version?' · 대상 '+info.version:'')+(state==='error'&&info?.message?' · '+info.message:'');
}
function setStatus(s){app.status=s;
 setAppVersion(s);
 if(s.update)updateStatusText(s.update);
 const tickerFresh=s.ws==='connected'&&s.lastTickerAt&&Date.now()-s.lastTickerAt<90000;
 const alive=Boolean(tickerFresh&&Date.now()-s.lastTickerAt<30000);
 $('socketStatus').innerHTML=`<i class="dot ${alive?'green':s.rest==='connected'?'amber':'red'}"></i><span>${alive?'실시간 연결':s.rest==='connected'?'주기 조회':'연결 대기'}</span>`;
 if(s.storage?.healthy===false)banner('기록 저장 실패 · 확인 필요',s.storage.error||'기록이 디스크에 저장되지 않았습니다. 데이터 경로와 저장 공간을 확인하세요.');
 else if(s.error && (!s.activeCount||s.rest==='offline'))banner('시장 데이터 접속 오류',s.error+' · 서버에서 자동 재시도 중입니다.');
 else if(s.rest==='connected')clearBanner();
}
// Binance listings (kept for the status refresh check below).
function applyMarket({markets}){
 if(!Array.isArray(markets))return;
 app.marketMap=new Map(markets.map(m=>[m.symbol,{...m}]));
 app.market=markets.map(m=>app.marketMap.get(m.symbol));
}
// Article body: fetched from the publisher when an item is opened, translated to Korean.
// Live (testnet) trade notices as Chrome / system notifications and an on-page toast.
const liveNoticeMerger=createLiveNoticeMerger();
function liveNotice(n){
 if(!n?.text||!notifyOn('liveScreen'))return;
 const {title,body,tag,merged,renotify,playSound}=liveNoticeMerger.merge(n,Date.now());
 if(!merged)toast(title);
 if('Notification' in window&&Notification.permission==='granted'){
  try{const x=new Notification(title,{body,tag,renotify,requireInteraction:/문제|긴급/.test(title)});x.onclick=()=>{window.focus();const targetHash=n.hash||(n.prefill&&n.prefill.symbol?'#livegate':n.type==='EXTERNAL_SIGNAL'?'#signals':'#livegate');if(n.prefill&&n.prefill.symbol){window.__signalLabPendingRealOrder=n.prefill;if(location.hash!==targetHash)location.hash=targetHash;window.dispatchEvent(new CustomEvent('signal-lab:prefill-real-trade',{detail:n.prefill}))}else{location.hash=targetHash}x.close()}}catch{}
 }
 if(playSound&&notifyOn('sound'))try{ping()}catch{}
}
function connectEvents(){let es=new EventSource('/events');app.stream=es;
 es.addEventListener('status',e=>{try{setStatus(JSON.parse(e.data))}catch{}});
 es.addEventListener('market',e=>{try{applyMarket(JSON.parse(e.data))}catch{}});
 es.addEventListener('live-notice',e=>{try{liveNotice(JSON.parse(e.data))}catch{}});
 es.addEventListener('update',e=>{try{updateStatusText(JSON.parse(e.data))}catch{}});
 es.addEventListener('update-progress',e=>{try{handleUpdateProgressEvent(JSON.parse(e.data))}catch{}});
 es.addEventListener('update-schedule',e=>{try{const d=JSON.parse(e.data);scheduledUpdate=d?.scheduled||null;renderUpdateSchedule()}catch{}});
 es.addEventListener('economic-calendar',e=>{try{window.dispatchEvent(new CustomEvent('signal-lab:econ-calendar',{detail:JSON.parse(e.data)}))}catch{}});
 es.addEventListener('external-signal',e=>{try{window.dispatchEvent(new CustomEvent('signal-lab:external-signal',{detail:JSON.parse(e.data)}))}catch{}});
 es.addEventListener('dominance',e=>{try{window.dispatchEvent(new CustomEvent('signal-lab:dominance',{detail:JSON.parse(e.data)}))}catch{}});
 es.onerror=()=>{if(es.readyState===EventSource.CLOSED)banner('서버 연결 종료','Node.js 서버를 다시 실행하세요.');$('socketStatus').innerHTML='<i class="dot red"></i><span>서버 재접속</span>'};
}
async function loadAll(){
 const [st,market]=await Promise.allSettled([json('/api/status'),json('/api/market')]);
 if(st.status==='fulfilled')setStatus(st.value);
 if(market.status==='fulfilled')applyMarket(market.value);
}
$('notificationButton').addEventListener('click',async()=>{
 if(!('Notification' in window)){toast('이 브라우저는 알림 기능을 지원하지 않습니다.',true);return}
 const r=await Notification.requestPermission();$('notificationButton').textContent=r==='granted'?'✓ 브라우저 알림 ON':'♧ 알림 권한 확인';toast(r==='granted'?'브라우저를 열어 둔 상태에서 실매매·카피 알림을 받습니다.':'알림 권한이 허용되지 않았습니다.',r!=='granted');if(r==='granted')ping();
});
// Cloud server: one tap fetches the GitHub version, lists the changes, applies and restarts.
let updateBoot=null,manualUpdate=false,activeUpdateWatch=false,pushUpdateProgress=null,scheduledUpdate=null;
const updateTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function renderUpdateSchedule(){
 const box=$('updateScheduleBanner');if(!box)return;
 if(!scheduledUpdate||activeUpdateWatch||manualUpdate){box.classList.add('hidden');return}
 const info=formatUpdateSchedule(scheduledUpdate,Date.now());
 if(!info){box.classList.add('hidden');return}
 $('updateScheduleTitle').textContent=info.title;
 setVersionMessage($('updateScheduleDetail'),info.detail,scheduledUpdate.latestDisplayVersion);
 box.classList.remove('hidden');
}
function setUpdateButtonBusy(busy,{source='button',pct=null}={}){
 const b=$('updateButton');
 if(busy){
  const tabTitle=Number.isFinite(pct)&&pct>0?`업데이트 중.. (${Math.floor(pct)}%) · Signal Lab`:'업데이트 중.. · Signal Lab';
  if(document.documentElement?.dataset)document.documentElement.dataset.updatingTitle=tabTitle;
  document.title=tabTitle;
  if(!b)return;
  b.disabled=true;
  const prefix=source==='auto'?'↻ 자동 업데이트':'↻ 업데이트';
  b.textContent=Number.isFinite(pct)&&pct>0?`${prefix} ${Math.floor(pct)}%`:`${prefix} 중…`;
  b.title='업데이트가 진행 중입니다. 중복 실행 방지를 위해 완료될 때까지 버튼이 잠깁니다.';
 }else{
  if(document.documentElement?.dataset)delete document.documentElement.dataset.updatingTitle;
  document.title=document.documentElement?.dataset?.baseTitle||'Signal Lab';
  if(!b)return;
  b.disabled=false;
  b.textContent=gitUpdate?'↻ 업데이트':'↻ 업데이트 확인';
  b.title=gitUpdate?'GitHub 최신 버전을 확인하고 적용합니다':'신뢰할 수 있는 업데이트 서버를 설정해야 작동합니다';
 }
}
function showCompletedUpdate(info){
 let done=null,auto=false;
 try{done=JSON.parse(sessionStorage.getItem('updateDone')||'null');
  auto=Boolean(sessionStorage.getItem('autoReloaded'));
  sessionStorage.removeItem('updateDone');sessionStorage.removeItem('autoReloaded');
 }catch{}
 if(!done&&!auto)return;
 const version=appVersionText(info)||done?.toDisplayVersion,at=Number(done?.appliedAt||info?.bootId);
 const runtime=info?.runtime;
 const state=runtime?[`카피 ${runtime.copy?'켜짐':'꺼짐'}`,`신호 전략 ${runtime.signal?'켜짐':'꺼짐'}`,`되돌림 단타 ${runtime.scalp?'켜짐':'꺼짐'}`].join(' · '):'';
 const versionLine=version?(done?.fromDisplayVersion&&done.fromDisplayVersion!==version?done.fromDisplayVersion+' → ':'')+version:'';
 const message=['✅ 업데이트 완료',versionLine,at>0&&Number.isFinite(at)?'서버 적용 '+updateTime.format(at)+' KST':'',state].filter(Boolean).join(' · ');
 toast(message,false,versionLine);
}
json('/api/update').then(u=>{
 updateBoot=u;setAppVersion(u);gitUpdate=u.git===true;
 scheduledUpdate=u.scheduledUpdate||null;renderUpdateSchedule();
 if(gitUpdate&&!activeUpdateWatch&&!manualUpdate){$('updateButton').textContent='↻ 업데이트';$('updateButton').title='GitHub 최신 버전을 확인하고 적용합니다'}
 showCompletedUpdate(u);
 if(u.updating&&u.updateJob&&!manualUpdate&&!activeUpdateWatch)void trackRunningUpdate({...u.updateJob,bootId:u.bootId});
}).catch(()=>showCompletedUpdate(null));
// Update progress: a centred popup with a 0.1 % progress bar fed by the server's own steps
// (SSE update-progress + /api/update/git/progress); while the server restarts the bar keeps moving until it is back.
function updateModal(){
 let m=document.getElementById('updateModal');
 if(!m){m=document.createElement('div');m.id='updateModal';m.className='update-modal';m.setAttribute('role','status');m.setAttribute('aria-live','polite');
  m.innerHTML='<div class="update-card"><b class="update-title"></b><p class="update-version" hidden></p><div class="update-bar"><i></i></div><div class="update-row"><span class="update-label"></span><strong class="update-pct"></strong></div><p class="update-note"></p><button type="button" class="outline-btn update-close" hidden>확인</button></div>';
  document.body.appendChild(m);m.querySelector('.update-close').addEventListener('click',()=>m.remove())}
 return m;
}
function setUpdate({title,version,label,pct,note,done=false,error=false}){
 const m=updateModal();m.classList.toggle('error',error);m.classList.toggle('done',done);
 if(title!==undefined)m.querySelector('.update-title').textContent=title;
 if(version!==undefined){const v=m.querySelector('.update-version');v.replaceChildren(...versionNodes(version));v.classList.toggle('version-gemini',isGeminiVersion(version));v.hidden=!version}
 if(label!==undefined)m.querySelector('.update-label').textContent=label;
 if(pct!==undefined){const v=Math.max(0,Math.min(100,pct));m.querySelector('.update-bar i').style.width=v.toFixed(1)+'%';m.querySelector('.update-pct').textContent=v.toFixed(1)+'%'}
 if(note!==undefined)m.querySelector('.update-note').textContent=note;
 m.querySelector('.update-close').hidden=!(done||error);
}
function handleUpdateProgressEvent(p){
 if(!p||typeof p!=='object')return;
 if(pushUpdateProgress)pushUpdateProgress(p);
 else if(p.active&&!manualUpdate&&!activeUpdateWatch)void trackRunningUpdate(p);
}
// Track an already-running auto (or other-tab) update with non-blocking progress banner and locked manual button.
async function trackRunningUpdate(initial={}){
 if(activeUpdateWatch||manualUpdate)return;
 activeUpdateWatch=true;
 renderUpdateSchedule();
 const source=initial.source||'auto';
 const originalBoot=initial.bootId||updateBoot?.bootId||null;
 let from=initial.fromDisplayVersion||appVersionText(updateBoot)||$('appVersion')?.textContent||'';
 let to=initial.toDisplayVersion||'';
 let shown=Math.max(0,Number(initial.pct)||0),target=Math.max(2,shown);
 let label=initial.label||(source==='auto'?'자동 업데이트 진행 중':'업데이트 진행 중');
 let down=false,finished=false,restartAt=0,terminalJob=null;
 const versionText=()=>[from,to&&to!==from?to:''].filter(Boolean).join(' → ');
 const title=source==='auto'?'자동 업데이트 중':'업데이트 중';
 const note='업데이트 준비 중에도 모든 화면과 기능을 그대로 사용할 수 있습니다.';
 setUpdateButtonBusy(true,{source,pct:shown});
 setUpdate({title,version:versionText(),label,pct:shown,note});
 const applySnap=p=>{
  if(!p||typeof p!=='object')return;
  if(p.fromDisplayVersion&&!from)from=p.fromDisplayVersion;
  if(p.toDisplayVersion&&p.toDisplayVersion!==to){to=p.toDisplayVersion;setUpdate({version:versionText()})}
  if(p.active){
   target=Math.max(target,Number(p.pct)||0);
   if(p.label)label=p.label;
  }else if(!down&&(!originalBoot||!p.bootId||p.bootId===originalBoot)){
   terminalJob=p;
  }
 };
 pushUpdateProgress=applySnap;
 const anim=setInterval(()=>{
  if(shown<target){shown=Math.min(target,shown+Math.max(0.1,(target-shown)*0.12))}
  setUpdate({pct:shown,label});
  setUpdateButtonBusy(true,{source,pct:shown});
 },100);
 try{
  for(let i=0;i<1400&&!finished;i++){
   await new Promise(r=>setTimeout(r,250));
   try{
    const r=await fetch('/api/update/git/progress',{cache:'no-store'});
    if(!r.ok)throw Error('down');
    const p=await r.json();
    const restarted=originalBoot&&p.bootId?originalBoot!==p.bootId:down;
    if(restarted){
     finished=true;target=100;label='완료';
     await new Promise(r=>setTimeout(r,600));
     clearInterval(anim);setUpdate({pct:100,label:'완료',done:true});
     const running=appVersionText(p);
     try{sessionStorage.setItem('updateDone',JSON.stringify({fromDisplayVersion:from||null,toDisplayVersion:running||to||null,appliedAt:p.bootId||null,auto:source==='auto'}))}catch{}
     location.reload();return;
    }
    applySnap(p);
    if(!p.active&&!down){
     const ended=terminalJob||p;
     finished=true;clearInterval(anim);
     if(ended.state==='applied'&&ended.noRestart){
      const running=ended.toDisplayVersion||appVersionText(p)||to;
      if(running)setAppVersion({displayVersion:running});
      if(ended.uiChanged){
       setUpdate({pct:100,label:'화면 갱신 중 (무중단)',done:true});
       try{sessionStorage.setItem('updateDone',JSON.stringify({fromDisplayVersion:from||null,toDisplayVersion:running||null,appliedAt:p.bootId||null,auto:source==='auto'}))}catch{}
       setTimeout(()=>location.reload(),400);
      }else{
       document.getElementById('updateModal')?.remove();
       toast(`✅ 무중단 업데이트 완료 (서버 재시작 없음)${running?' · '+running:''}`,false,running);
      }
     }else if(ended.state==='postponed'){
      document.getElementById('updateModal')?.remove();
      toast('⏳ 진행 중인 주문이 끝나는 대로 새 버전으로 자동 재시작됩니다.');
     }else if(ended.error||(ended.state&&!['current','applied'].includes(ended.state))){
      setUpdate({title:source==='auto'?'자동 업데이트 중단':'업데이트 중단',label:ended.error||ended.label||ended.state,pct:shown,note:'서버는 이전 버전으로 계속 동작합니다.',error:true});
     }else{
      document.getElementById('updateModal')?.remove();
     }
     return;
    }
   }catch{
    if(!down){down=true;restartAt=Date.now();label='서버 재시작 중'}
    const t=(Date.now()-restartAt)/1000;target=Math.max(target,92+7.9*(1-Math.exp(-t/20)));
   }
  }
 }finally{
  clearInterval(anim);
  if(pushUpdateProgress===applySnap)pushUpdateProgress=null;
  activeUpdateWatch=false;
  if(!finished)document.getElementById('updateModal')?.remove();
  setUpdateButtonBusy(false);
  renderUpdateSchedule();
 }
}
// After an automatic update, reload and use the running server's version for the completion toast.
setInterval(async()=>{if(manualUpdate||activeUpdateWatch)return;try{
 const u=await json('/api/update');
 if(manualUpdate||activeUpdateWatch)return;
 if(updateBoot?.bootId&&u.bootId&&u.bootId!==updateBoot.bootId){
  if(appVersionText(u)!==appVersionText(updateBoot))try{sessionStorage.setItem('autoReloaded','1')}catch{}
  location.reload();return;
 }
 if(u.bootId)updateBoot=u;
 scheduledUpdate=u.scheduledUpdate||null;renderUpdateSchedule();
 if(u.updating&&u.updateJob){void trackRunningUpdate({...u.updateJob,bootId:u.bootId});return}
 const job=await json('/api/update/git/progress');
 if(job?.active&&!manualUpdate&&!activeUpdateWatch)void trackRunningUpdate(job);
}catch{}},5000);
async function runGitUpdate(){
 if(activeUpdateWatch||manualUpdate)return;
 const check=await json('/api/update/git');
 if(check.state==='updating'){await trackRunningUpdate(check);return}
 if('scheduledUpdate' in check){scheduledUpdate=check.scheduledUpdate||null;renderUpdateSchedule()}
 const from=check.currentDisplayVersion||appVersionText(updateBoot)||$('appVersion')?.textContent;
 const to=check.latestDisplayVersion;
 if(check.state==='current'){toast(['최신 버전 사용 중',from].filter(Boolean).join(' · '),false,from);return}
 if(check.state!=='available'){setUpdate({title:'업데이트를 확인하지 못했습니다',version:from||'',label:'',pct:0,note:check.message||'',error:true});return}
 const list=check.changes.map(c=>'· '+c.subject).join('\n');
 const versionLine=[from,to].filter(Boolean).join(' → ');
 if(!confirm(`새 버전을 적용합니다.\n${versionLine?versionLine+'\n':''}\n${list}\n\n준비 중에는 모든 기능을 그대로 사용할 수 있으며, 백엔드 변경이 있을 때만 마지막 2~3초 재시작됩니다.`))return;
 manualUpdate=true;
 renderUpdateSchedule();
 let shown=0,target=1,label='업데이트 시작',down=false,applied=null,finished=false,restartAt=0,joinedExisting=false;
 setUpdateButtonBusy(true,{source:'button',pct:0});
 setUpdate({title:'업데이트 중',version:versionLine,label,pct:0,note:'업데이트 준비 중에도 모든 화면과 기능을 그대로 사용할 수 있습니다.'});
 const feedSnap=p=>{if(p?.active){target=Math.max(target,Number(p.pct)||0);if(p.label)label=p.label}};
 pushUpdateProgress=feedSnap;
 // Smooth 0.1 % steps toward the latest known progress.
 const anim=setInterval(()=>{if(shown<target){shown=Math.min(target,shown+Math.max(0.1,(target-shown)*0.08));setUpdate({pct:shown,label});setUpdateButtonBusy(true,{source:'button',pct:shown})}},100);
 // "주문 처리 중" (an order or position check running) is not a failure: tried again every 5 s for 2 minutes.
 const send=async()=>{for(let i=0;;i++){const r=await fetch('/api/update/git',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirm:'UPDATE'})});
   const x=await r.json().catch(()=>({}));if(r.ok&&x.ok)return x;
   // If an auto-update started in the exact moment confirm was clicked, attach smoothly instead of erroring.
   if(x.error==='UPDATE_IN_PROGRESS'){joinedExisting=true;return {ok:true,joinedExisting:true,fromDisplayVersion:from,toDisplayVersion:to}}
   if(x.error==='ORDER_IN_PROGRESS'&&i<24){label='진행 중인 주문 작업이 끝나기를 기다리는 중';await new Promise(w=>setTimeout(w,5000));continue}
   throw Error(x.message||x.error||'HTTP '+r.status)}};
 const post=send().then(x=>{applied=x}).catch(e=>{finished=true;clearInterval(anim);setUpdate({title:'업데이트 실패',label:e.message,pct:shown,note:'서버는 이전 버전으로 계속 동작합니다. 실매매 화면에서 활성화 상태를 확인해 주세요.',error:true})});
 // Up to 5 minutes for the restart; the page reloads by itself either way (user 2026-11-16).
 try{
  for(let i=0;i<1200&&!finished;i++){
   await new Promise(r=>setTimeout(r,250));
   try{
    if(applied?.noRestart){
     finished=true;clearInterval(anim);
     const running=applied.toDisplayVersion||to;
     if(running)setAppVersion({displayVersion:running});
     if(applied.uiChanged){
      setUpdate({pct:100,label:'화면 갱신 중 (무중단)',done:true});
      try{sessionStorage.setItem('updateDone',JSON.stringify({fromDisplayVersion:applied.fromDisplayVersion||from,toDisplayVersion:running||to,appliedAt:check.bootId||null}))}catch{}
      setTimeout(()=>location.reload(),400);
     }else{
      document.getElementById('updateModal')?.remove();
      toast(`✅ 무중단 업데이트 완료 (서버 재시작 없음)${running?' · '+running:''}`,false,running);
     }
     return;
    }
    const r=await fetch('/api/update/git/progress',{cache:'no-store'});
    if(!r.ok)throw Error('down');
    const p=await r.json();
    const originalBoot=check.bootId||updateBoot?.bootId;
    const restarted=originalBoot&&p.bootId?originalBoot!==p.bootId:down;
    const expected=applied?.toDisplayVersion||to,running=appVersionText(p);
    if(restarted&&(applied||joinedExisting)&&(!expected||!running||expected===running)){
     finished=true;target=100;label='완료';await new Promise(r=>setTimeout(r,600));clearInterval(anim);setUpdate({pct:100,label:'완료',done:true});
     try{sessionStorage.setItem('updateDone',JSON.stringify({fromDisplayVersion:applied?.fromDisplayVersion||from,
      toDisplayVersion:running||expected,appliedAt:p.bootId||null,
      rearm:applied?.rearm===true,rearmCopy:applied?.rearmCopy===true,rearmScalp:applied?.rearmScalp===true}))}catch{}
     location.reload();return;
    }
    if(p.active){target=Math.max(target,p.pct);label=p.label||label}
   }catch{
    if(!applied&&!down){continue} // the POST is still running
    if(!down){down=true;restartAt=Date.now();label='서버 재시작 중'}
    // While the server restarts: creep toward 99.9 %.
    const t=(Date.now()-restartAt)/1000;target=Math.max(target,92+7.9*(1-Math.exp(-t/20)));
   }
  }
  await post.catch(()=>{});
  if(!finished&&applied){clearInterval(anim);location.reload()}
 }finally{
  clearInterval(anim);
  if(pushUpdateProgress===feedSnap)pushUpdateProgress=null;
 }
}
$('updateNowButton')?.addEventListener('click',()=>$('updateButton')?.click());
$('updateButton').addEventListener('click',async()=>{if(activeUpdateWatch||manualUpdate)return;const b=$('updateButton');b.disabled=true;
 if(gitUpdate){try{await runGitUpdate()}catch(e){setUpdate({title:'업데이트 실패',label:e.message,pct:0,note:'',error:true})}finally{manualUpdate=false;if(!activeUpdateWatch)setUpdateButtonBusy(false);renderUpdateSchedule()}return}
 try{const x=await json('/api/update/check',{method:'POST'});updateStatusText(x);toast(x.message||'업데이트 확인 완료',x.state==='error')}catch(e){toast('업데이트 확인 실패: '+e.message,true)}finally{b.disabled=false}});
$('dismissError').addEventListener('click',clearBanner);
$('menuButton').addEventListener('click',()=>{$('sidebar').classList.toggle('open')});document.querySelectorAll('.navlink').forEach(a=>a.addEventListener('click',()=>{$('sidebar').classList.remove('open');document.querySelectorAll('.navlink').forEach(x=>x.classList.toggle('active',x===a))}));
setInterval(()=>{$('clock').textContent=clock(Date.now())+' KST';if(app.status)setStatus(app.status);if(scheduledUpdate)renderUpdateSchedule()},1000);
setInterval(async()=>{try{const st=await json('/api/status');const changed=st.lastMarketListings!==app.status?.lastMarketListings;setStatus(st);if(!app.market.length||changed)applyMarket(await json('/api/market'))}catch{}},18000);
if('Notification' in window&&Notification.permission==='granted')$('notificationButton').textContent='✓ 브라우저 알림 ON';
connectEvents();loadAll();
