const kst=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function candidateCards(rows,minimum,{history=false}={}){
 if(!rows?.length)return '<p class="muted">'+(history?'저장된 감지 기록이 없습니다.':'이번 스캔에서 감지된 후보가 없습니다.')+'</p>';
 return '<ul class="crime-list">'+rows.map(row=>{
  const label=row.topWarning?'고점 경보':(history||row.score>=minimum)?'알림 기준 충족':'관찰';
  return `<li><header><strong>${escape(row.symbol)}</strong><b>${escape(row.score)}점</b><span class="${row.topWarning?'crime-warning':'muted'}">${label}</span></header>
   ${history&&row.detectedAt?`<small>최근 감지 ${kst.format(row.detectedAt)} KST</small>`:''}
   <p>${escape((row.reasons||[]).join(' · '))}</p></li>`;
 }).join('')+'</ul>';
}

function mount(){
 const status=document.getElementById('crimeStatus'),current=document.getElementById('crimeCandidates'),history=document.getElementById('crimeHistory');
 let busy=false,lastScan=null;
 async function refresh(){
  if(location.hash!=='#crime'||document.hidden||busy)return;
  busy=true;
  try{
   const res=await fetch('/api/onchain/crime-radar',{cache:'no-store',signal:AbortSignal.timeout(10000)});
   if(!res.ok)throw Error('조회 실패');
   const data=await res.json();
   lastScan=data.lastScanAt;
   const stamp=lastScan?`최근 스캔 ${kst.format(lastScan)} KST`:'첫 스캔 대기 중';
   status.textContent=[!data.ready?'레이더 준비 중':!data.enabled?'레이더 꺼짐':null,stamp,data.lastError?'스캔 실패 · 마지막 결과 표시':null,Number.isFinite(data.alertMinScore)?`알림 기준 ${data.alertMinScore}점 또는 고점 경보`:null].filter(Boolean).join(' · ');
   current.innerHTML=lastScan?candidateCards(data.candidates,data.alertMinScore):'';
   history.innerHTML=candidateCards(data.detections,data.alertMinScore,{history:true});
  }catch{
   status.textContent='후보 조회 실패'+(lastScan?` · 마지막 스캔 ${kst.format(lastScan)} KST`:'');
  }finally{busy=false}
 }
 window.addEventListener('hashchange',refresh);
 document.addEventListener('visibilitychange',refresh);
 setInterval(refresh,30000);
 void refresh();
}
if(typeof document!=='undefined')mount();
