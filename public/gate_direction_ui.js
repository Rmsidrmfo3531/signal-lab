// These controls only restrict new automated entries. Arming is a separate action.
const labels={AUTO:'자동',LONG:'롱 우선',SHORT:'숏 우선'};
const note={
 AUTO:'롱·숏 모두 기존 진입 조건 적용',
 LONG:'신규 롱만 허용',
 SHORT:'신규 숏만 허용'
};
export function directionHTML(){
 return '<strong>신규 진입 방향</strong><div class="gd-options" role="group" aria-label="실계좌 신규 진입 방향">'+
  Object.entries(labels).map(([mode,text])=>'<button type="button" data-gd-mode="'+mode+'" aria-pressed="false">'+text+'</button>').join('')+
  '</div><span class="gd-info"></span><span class="gd-result" role="status" aria-live="polite"></span>';
}
const controls=new WeakMap();
export function showDirection(root,preference){
 if(!root)return;
 if(!preference||!Object.hasOwn(labels,preference.mode)||!Number.isSafeInteger(preference.revision)){root.hidden=true;return}
 root.hidden=false;
 if(!controls.has(root)){
  root.innerHTML=directionHTML();
  const buttons=[...root.querySelectorAll('[data-gd-mode]')];
  const msg=root.querySelector('.gd-result');
  let current=null,busy=false;
  function draw(next){
   if(next&&(!current||next.revision>=current.revision)&&Object.hasOwn(labels,next.mode))current=next;
   if(!current)return;
   for(const btn of buttons){
    const selected=btn.dataset.gdMode===current.mode;
    btn.setAttribute('aria-pressed',String(selected));
    btn.disabled=busy||selected;
   }
   root.querySelector('.gd-info').textContent=note[current.mode]+(current.mode==='AUTO'?'':' · 해제 전까지 유지');
  }
  controls.set(root,draw);
  root.addEventListener('click',async e=>{
   const btn=e.target.closest('button[data-gd-mode]');
   if(!btn||busy||!current||btn.disabled)return;
   const mode=btn.dataset.gdMode,revision=current.revision;
   if(!Object.hasOwn(labels,mode)||mode===current.mode)return;
   if(!window.confirm('실계좌 신규 진입을 ‘'+labels[mode]+'’ 모드로 변경할까요?\n'+note[mode]+'\n보유 포지션과 주문 금액, 매매 ON/OFF는 유지됩니다.'))return;
   busy=true;draw();msg.textContent='저장 중';
   try{
    const res=await fetch('/api/scalp/gate/direction',{
     method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),
     body:JSON.stringify({mode,revision,confirm:'GATE_LIVE_DIRECTION'})
    });
    const data=await res.json();
    if(data.preference)draw(data.preference);
    msg.textContent=res.ok&&data.ok?'저장됨':data.error==='STALE_DIRECTION'?'다른 화면에서 변경됨 · 다시 선택하세요':'설정 저장 실패';
   }catch{msg.textContent='저장 여부 미확인 · 새로고침하세요'}
   finally{busy=false;draw()}
  });
 }
 controls.get(root)(preference);
}
