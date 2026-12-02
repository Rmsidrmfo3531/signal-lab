const kst=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function candidatePriority(row,minimum,{history=false,stale=false}={}){
 if(row.topWarning||row.stage==='TOP_WARNING')return ['danger','위험 경보 · 진입 보류'];
 if(history)return ['neutral','과거 감지'];
 if(stale)return ['neutral','갱신 대기 · 진입 보류'];
 if(row.stage==='OVERHEATED'||row.change24hPct>150)return ['caution','24시간 과열 · 진입 보류'];
 if(row.cvdWhale?.flag==='WHALE_DISTRIBUTION')return ['caution','고래 순매도 · 진입 보류'];
 if(Number.isFinite(minimum)&&Number.isFinite(row.score)&&row.score>=minimum)return ['ready','진입 검토 가능'];
 return row.score>=55?['watch','관찰'] : ['neutral','기준 미달'];
}

export function scanNeedsRefresh(data,now=Date.now()){
 const interval=Number(data.pollSec)*1000;
 return !data.ready||!data.enabled||Boolean(data.lastError)||!(data.lastScanAt>0)||
  (interval>0&&now-data.lastScanAt>=2*interval);
}

export function candidateCards(rows,minimum,{history=false,stale=false}={}){
 if(!rows?.length)return '<p class="muted">'+(history?'저장된 감지 기록이 없습니다.':'이번 스캔에서 감지된 후보가 없습니다.')+'</p>';
 return '<ul class="crime-list">'+rows.map(row=>{
  const [priority,label]=candidatePriority(row,minimum,{history,stale});
  return `<li class="crime-${priority}"><header><strong>${escape(row.symbol)}</strong><b>${escape(row.score)}점</b><span class="crime-priority">${label}</span></header>
   ${history&&row.detectedAt?`<small>최근 감지 ${kst.format(row.detectedAt)} KST</small>`:''}
   <p>${escape((row.reasons||[]).join(' · '))}</p></li>`;
 }).join('')+'</ul>';
}

export function holdingCards(holdings,{stale=false}={}){
 if(!holdings?.verified)return '<p class="muted">BingX 실계좌 보유 종목 확인 대기</p>';
 if(stale||!holdings.scannedAt)return '<p class="muted">보유 종목의 최신 위험 점검 대기</p>';
 if(!holdings.warnings?.length)return '<p class="muted">이번 스캔에 감지된 보유 롱 경보가 없습니다.</p>';
 return '<ul class="crime-list">'+holdings.warnings.map(row=>`
  <li class="crime-danger"><header><strong>${escape(row.symbol)}</strong><b>${row.inProfit?'익절 검토':'위험 점검'}</b></header>
  <p>${escape((row.reasons||[]).join(' · '))}</p></li>`).join('')+'</ul>';
}

function mount(){
 const status=document.getElementById('crimeStatus'),current=document.getElementById('crimeCandidates'),history=document.getElementById('crimeHistory');
 const threshold=document.getElementById('crimeThreshold'),holdings=document.getElementById('crimeHoldings');
 let busy=false,lastScan=null,lastData=null;
 async function refresh(){
  if(location.hash!=='#crime'||document.hidden||busy)return;
  busy=true;
  try{
   const res=await fetch('/api/onchain/crime-radar',{cache:'no-store',signal:AbortSignal.timeout(10000)});
   if(!res.ok)throw Error('조회 실패');
   const data=await res.json();
   lastData=data;
   lastScan=data.lastScanAt;
   const stale=scanNeedsRefresh(data);
   const minimum=data.alertMinScore;
   const liveEntryText=data.autoEntryEnabled?`실계좌 자동 진입 활성 (${data.autoEnteredActiveCount??0}/${data.maxAutoEntryOpen??3}종목)`:'실계좌 자동 진입 대기';
   const liveExitText=data.autoExitEnabled?'위험 경보 자동 청산 활성':'위험 경보 자동 청산 대기';
   threshold.textContent=Number.isFinite(minimum)?`진입 기준 ${minimum}점 이상 · ${liveEntryText} · ${liveExitText}`:'진입 검토 기준 확인 대기';
   const stamp=lastScan?`최근 스캔 ${kst.format(lastScan)} KST`:'첫 스캔 대기 중';
   status.textContent=[!data.ready?'레이더 준비 중':!data.enabled?'레이더 꺼짐':null,stamp,data.lastError?'스캔 실패 · 마지막 결과 표시':stale&&lastScan?'갱신 대기 · 마지막 결과 표시':null].filter(Boolean).join(' · ');
   const warnings=holdingCards(data.holdings,{stale});
   if(holdings.innerHTML!==warnings)holdings.innerHTML=warnings;
   current.innerHTML=lastScan?candidateCards(data.candidates,minimum,{stale}):'';
   history.innerHTML=candidateCards(data.detections,data.alertMinScore,{history:true});
  }catch{
   if(lastData?.lastScanAt)current.innerHTML=candidateCards(lastData.candidates,lastData.alertMinScore,{stale:true});
   holdings.innerHTML=holdingCards(null);
   status.textContent='후보 조회 실패'+(lastScan?` · 마지막 스캔 ${kst.format(lastScan)} KST`:'');
  }finally{busy=false}
 }
 window.addEventListener('hashchange',refresh);
 document.addEventListener('visibilitychange',refresh);
 setInterval(refresh,30000);
 void refresh();
}
if(typeof document!=='undefined')mount();
