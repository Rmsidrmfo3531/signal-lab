// Bookmap-style Hyperliquid BTC perp L2 orderbook heatmap + multi-exchange BTC funding rate table.
// Mounted inside #orderflow (#hyperliquidBookRoot, #btcFundingRoot). Auto-polls only while #orderflow is visible.

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtUSD=v=>{
 const n=Number(v);if(!Number.isFinite(n))return '-';
 const a=Math.abs(n),sg=n<0?'-':'';
 if(a>=1e9)return `${sg}$${(a/1e9).toFixed(2)}B`;
 if(a>=1e6)return `${sg}$${(a/1e6).toFixed(2)}M`;
 if(a>=1e3)return `${sg}$${(a/1e3).toFixed(1)}K`;
 return `${sg}$${a.toFixed(0)}`;
};
const fmtPx=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?n.toLocaleString('en-US',{maximumFractionDigits:1}):'-'};
const fmtWallK=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?(n>=1000?(n/1000).toFixed(1)+'k':n.toFixed(0)):'-'};
const fmtPct=(v,d=4)=>{const n=Number(v);return Number.isFinite(n)?`${n>0?'+':''}${n.toFixed(d)}%`:'-'};
const fmtKST=ms=>{
 if(!Number.isFinite(Number(ms)))return '-';
 const d=new Date(Number(ms)+9*3600_000);
 return `${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
};

const hlState={hours:4,data:null,loading:false,hover:null};
const fundState={data:null,loading:false};

function isOrderflowVisible(){
 const sec=document.getElementById('orderflow');
 return Boolean(sec&&!sec.hidden);
}

/** Map normalized intensity [0..1] to Bookmap cyan -> ice blue -> bright white. */
function heatColor(norm){
 const t=Math.max(0,Math.min(1,norm));
 if(t<0.05)return null;
 if(t<0.45){
  const k=t/0.45;
  return `rgba(${Math.round(14+42*k)},${Math.round(70+125*k)},${Math.round(135+115*k)},${(0.18+0.52*k).toFixed(2)})`;
 }
 const k=(t-0.45)/0.55;
 return `rgba(${Math.round(56+199*k)},${Math.round(195+60*k)},${Math.round(250+5*k)},${(0.70+0.28*k).toFixed(2)})`;
}

function drawHyperliquidHeatmap(canvas,data){
 if(!canvas||!data?.ok)return;
 const dpr=Math.min(2,window.devicePixelRatio||1);
 const cssW=Math.max(320,canvas.parentElement?.clientWidth||800);
 const cssH=430;
 if(canvas.width!==Math.round(cssW*dpr)||canvas.height!==Math.round(cssH*dpr)){
  canvas.width=Math.round(cssW*dpr);
  canvas.height=Math.round(cssH*dpr);
  canvas.style.width=cssW+'px';
  canvas.style.height=cssH+'px';
 }
 const ctx=canvas.getContext('2d');
 ctx.save();
 ctx.scale(dpr,dpr);

 // Deep navy Bookmap canvas background
 ctx.fillStyle='#040b18';
 ctx.fillRect(0,0,cssW,cssH);

 const padT=16,padB=26,padL=8;
 const domW=Math.max(108,Math.min(170,Math.round(cssW*0.18)));
 const chartW=cssW-padL-domW;
 const chartH=cssH-padT-padB;

 const mark=Number(data.mark)||0;
 const candles=Array.isArray(data.candles)?data.candles:[];
 const snaps=Array.isArray(data.snapshots)?data.snapshots:[];
 const book=data.currentBook||{bids:[],asks:[]};

 // Determine Y price bounds around candles + nearby walls (clamped to +-14% of mark so chart stays readable)
 const prices=[];
 if(mark>0)prices.push(mark);
 for(const c of candles){if(c.h>0)prices.push(c.h);if(c.l>0)prices.push(c.l)}
 const loClamp=mark>0?mark*0.86:0,hiClamp=mark>0?mark*1.14:Infinity;
 for(const b of (book.bids||[]))if(b.px>=loClamp)prices.push(b.px);
 for(const a of (book.asks||[]))if(a.px<=hiClamp)prices.push(a.px);
 let minP=prices.length?Math.min(...prices):mark*0.95;
 let maxP=prices.length?Math.max(...prices):mark*1.05;
 if(!(maxP>minP)){minP=mark*0.97||1;maxP=mark*1.03||2}
 const span=maxP-minP;
 minP-=span*0.04;maxP+=span*0.04;

 const endT=data.updatedAt||Date.now();
 const startT=endT-Math.max(1,Number(data.hours)||4)*3600_000;
 const xOf=t=>padL+Math.max(0,Math.min(1,(t-startT)/Math.max(1,endT-startT)))*chartW;
 const yOf=p=>padT+(1-(p-minP)/Math.max(1e-9,maxP-minP))*chartH;

 // Subtle horizontal grid lines
 ctx.strokeStyle='rgba(148,163,184,0.08)';
 ctx.lineWidth=1;
 for(let i=0;i<=6;i++){
  const y=padT+(chartH*i)/6;
  ctx.beginPath();ctx.moveTo(padL,y);ctx.lineTo(padL+chartW,y);ctx.stroke();
 }

 // Compute 95th-percentile USD scale across snapshots + live book so major walls glow white
 const allUsd=[];
 for(const s of snaps){for(const [,u] of (s.b||[]))allUsd.push(u);for(const [,u] of (s.a||[]))allUsd.push(u)}
 for(const b of (book.bids||[]))allUsd.push(b.usd);
 for(const a of (book.asks||[]))allUsd.push(a.usd);
 allUsd.sort((a,b)=>a-b);
 const maxWallUsd=allUsd.length?Math.max(250_000,allUsd[Math.floor(allUsd.length*0.96)]||allUsd.at(-1)):1_000_000;

 // Draw time-series L2 liquidity bands
 const rowH=Math.max(2,Math.min(5,chartH/120));
 if(snaps.length>=2){
  for(let i=0;i<snaps.length;i++){
   const s=snaps[i];
   const x1=xOf(s.at);
   const x2=i<snaps.length-1?xOf(snaps[i+1].at):padL+chartW;
   const w=Math.max(2,x2-x1+0.6);
   for(const side of [s.b||[],s.a||[]]){
    for(const [px,usd] of side){
     if(px<minP||px>maxP)continue;
     const norm=Math.pow(Math.min(1,usd/maxWallUsd),0.65);
     const col=heatColor(norm);
     if(!col)continue;
     const y=yOf(px);
     ctx.fillStyle=col;
     ctx.fillRect(x1,y-rowH/2,w,rowH);
    }
   }
  }
 }else{
  // Right after boot (1 snapshot): extend live L2 levels across recent 18% width as live bands
  const bandW=Math.max(36,chartW*0.18);
  const x1=padL+chartW-bandW;
  for(const side of [book.bids||[],book.asks||[]]){
   for(const lv of side){
    if(lv.px<minP||lv.px>maxP)continue;
    const norm=Math.pow(Math.min(1,lv.usd/maxWallUsd),0.65);
    const col=heatColor(norm);
    if(!col)continue;
    ctx.fillStyle=col;
    ctx.fillRect(x1,yOf(lv.px)-rowH/2,bandW,rowH);
   }
  }
 }

 // Bottom volume histogram from Hyperliquid candles
 if(candles.length){
  const maxVol=Math.max(1e-9,...candles.map(c=>c.v||0));
  const bw=Math.max(1.5,chartW/Math.max(20,candles.length)*0.7);
  for(const c of candles){
   const x=xOf(c.t);
   const vh=((c.v||0)/maxVol)*(chartH*0.16);
   ctx.fillStyle=c.c>=c.o?'rgba(245,158,11,0.34)':'rgba(234,88,12,0.28)';
   ctx.fillRect(x-bw/2,padT+chartH-vh,bw,vh);
  }
  // Orange/gold candle wicks + price line overlay (Bookmap look)
  ctx.strokeStyle='rgba(251,146,60,0.65)';
  ctx.lineWidth=1;
  for(const c of candles){
   const x=xOf(c.t);
   ctx.beginPath();ctx.moveTo(x,yOf(c.h));ctx.lineTo(x,yOf(c.l));ctx.stroke();
  }
  ctx.strokeStyle='#fbbf24';
  ctx.lineWidth=1.7;
  ctx.beginPath();
  candles.forEach((c,idx)=>{
   const x=xOf(c.t),y=yOf(c.c);
   if(idx===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
  });
  ctx.stroke();
 }

 // Current mark dotted line + dark price pill (like 48460.00 in reference)
 if(mark>0&&mark>=minP&&mark<=maxP){
  const my=yOf(mark);
  ctx.save();
  ctx.setLineDash([3,3]);
  ctx.strokeStyle='rgba(251,191,36,0.45)';
  ctx.lineWidth=1;
  ctx.beginPath();ctx.moveTo(padL,my);ctx.lineTo(cssW,my);ctx.stroke();
  ctx.restore();
  const txt=mark.toFixed(1);
  ctx.font='700 11px ui-monospace, SFMono-Regular, monospace';
  const tw=ctx.measureText(txt).width+10;
  ctx.fillStyle='rgba(15,23,42,0.92)';
  ctx.fillRect(padL+chartW-tw-4,my-9,tw,18);
  ctx.strokeStyle='rgba(251,191,36,0.6)';
  ctx.strokeRect(padL+chartW-tw-4,my-9,tw,18);
  ctx.fillStyle='#fef3c7';
  ctx.fillText(txt,padL+chartW-tw+1,my+4);
 }

 // Right divider line
 ctx.strokeStyle='rgba(148,163,184,0.18)';
 ctx.lineWidth=1;
 ctx.beginPath();ctx.moveTo(padL+chartW,padT);ctx.lineTo(padL+chartW,padT+chartH);ctx.stroke();

 // Right-side live DOM horizontal depth bars (warm amber/orange/gold extending inward from right edge)
 const domLevels=[...(book.bids||[]),...(book.asks||[])].filter(l=>l.px>=minP&&l.px<=maxP);
 const maxDomUsd=Math.max(1,...domLevels.map(l=>l.usd));
 const domBarH=Math.max(3,Math.min(9,chartH/58));
 for(const lv of domLevels){
  const frac=Math.pow(lv.usd/maxDomUsd,0.75);
  const bw=Math.max(2,frac*(domW-18));
  const y=yOf(lv.px);
  const isAsk=mark>0?lv.px>=mark:false;
  ctx.fillStyle=frac>0.75?'#eab308':isAsk?'#c2410c':'#b45309';
  ctx.fillRect(cssW-bw,y-domBarH/2,bw,domBarH);
 }

 // Top ask/bid wall bold white labels in right margin (e.g. "54.2k", "49.5k")
 const notable=[...(book.topAskWalls||[]).slice(0,2),...(book.topBidWalls||[]).slice(0,2)]
  .filter(w=>w.px>=minP&&w.px<=maxP)
  .sort((a,b)=>b.px-a.px);
 const placedY=[];
 ctx.font='700 12px ui-sans-serif, system-ui, sans-serif';
 for(const w of notable){
  const y=yOf(w.px);
  if(placedY.some(py=>Math.abs(py-y)<18))continue;
  placedY.push(y);
  ctx.fillStyle='#f8fafc';
  ctx.fillText(`${fmtWallK(w.px)} (${fmtUSD(w.usd)})`,padL+chartW+6,y+4);
 }

 // Y-axis dim price labels where space allows
 ctx.font='10px ui-monospace, SFMono-Regular, monospace';
 ctx.fillStyle='rgba(148,163,184,0.65)';
 for(let i=0;i<=6;i++){
  const y=padT+(chartH*i)/6;
  if(placedY.some(py=>Math.abs(py-y)<14))continue;
  const p=maxP-(span*1.08*i)/6;
  ctx.fillText(fmtPx(p),padL+chartW+6,y+3);
 }

 // Bottom X-axis time ticks (KST)
 ctx.fillStyle='rgba(148,163,184,0.65)';
 ctx.font='10px ui-monospace, SFMono-Regular, monospace';
 for(let i=0;i<=4;i++){
  const t=startT+((endT-startT)*i)/4;
  const x=padL+(chartW*i)/4;
  const lbl=fmtKST(t).slice(6);
  ctx.fillText(lbl,Math.min(padL+chartW-34,x),cssH-8);
 }

 // Save geometry for hover tooltip
 canvas._hlGeom={padL,padT,chartW,chartH,minP,maxP,startT,endT,book};

 // Optional hover crosshair
 if(hlState.hover&&hlState.hover.x>=padL&&hlState.hover.x<=padL+chartW&&hlState.hover.y>=padT&&hlState.hover.y<=padT+chartH){
  const {x,y}=hlState.hover;
  ctx.strokeStyle='rgba(226,232,240,0.35)';
  ctx.lineWidth=1;
  ctx.beginPath();ctx.moveTo(x,padT);ctx.lineTo(x,padT+chartH);ctx.moveTo(padL,y);ctx.lineTo(padL+chartW,y);ctx.stroke();
 }
 ctx.restore();
}

function renderHyperliquidBook(){
 const root=document.getElementById('hyperliquidBookRoot');
 if(!root)return;
 const d=hlState.data;
 const hoursList=[1,4,12,24,48];
 const tabs=hoursList.map(h=>`<button type="button" class="hl-tab${hlState.hours===h?' active':''}" data-hl-hours="${h}">${h}H</button>`).join('');
 const imb=d?.currentBook?.imbalancePct;
 const imbCls=imb>5?'up':imb<-5?'down':'neutral';
 const askWalls=(d?.currentBook?.topAskWalls||[]).slice(0,3).map(w=>`<span class="hl-wall ask">매도벽 <b>$${fmtPx(w.px)}</b> ${fmtUSD(w.usd)}</span>`).join('');
 const bidWalls=(d?.currentBook?.topBidWalls||[]).slice(0,3).map(w=>`<span class="hl-wall bid">매수벽 <b>$${fmtPx(w.px)}</b> ${fmtUSD(w.usd)}</span>`).join('');
 const snapNote=d?.historyCount>1?`누적 스냅샷 ${d.historyCount}개 (${fmtKST(d.historySince)}~)`:'실시간 수집 시작 (15초마다 누적)';

 root.innerHTML=`
  <div class="hl-head">
   <div class="hl-title-group">
    <h4>하리(Hyperliquid) BTC 선물 오더북 히트맵</h4>
    ${d?.mark?`<span class="hl-pill mark">BTC $${fmtPx(d.mark)}</span>`:''}
    ${d?.funding1hPct!=null?`<span class="hl-pill ${d.funding1hPct<0?'up':'down'}">펀딩 ${fmtPct(d.funding1hPct,5)}/1H (8H ${fmtPct(d.funding8hPct,4)})</span>`:''}
    ${d?.dayVolUSD?`<span class="hl-pill">24H ${fmtUSD(d.dayVolUSD)}</span>`:''}
    ${imb!=null?`<span class="hl-pill ${imbCls}">호가 불균형 ${imb>0?'+':''}${imb}%</span>`:''}
   </div>
   <div class="hl-controls">
    ${tabs}
    <button type="button" class="hl-tab" id="hlRefreshBtn">새로고침</button>
   </div>
  </div>
  <div class="hl-canvas-wrap">
   <canvas id="hlBookCanvas"></canvas>
   <div id="hlTooltip" class="hl-tooltip" hidden></div>
  </div>
  <div class="hl-foot">
   <div class="hl-walls">${askWalls}${bidWalls}</div>
   <span class="hl-meta">${esc(snapNote)} · 갱신 ${d?.updatedAt?fmtKST(d.updatedAt):'-'} KST</span>
  </div>`;

 root.querySelectorAll('[data-hl-hours]').forEach(btn=>btn.addEventListener('click',()=>{
  const h=Number(btn.dataset.hlHours)||4;
  if(h!==hlState.hours){hlState.hours=h;void loadHyperliquidBook(true)}
 }));
 root.querySelector('#hlRefreshBtn')?.addEventListener('click',()=>void loadHyperliquidBook(true));

 const canvas=root.querySelector('#hlBookCanvas');
 const tip=root.querySelector('#hlTooltip');
 if(canvas&&d?.ok){
  drawHyperliquidHeatmap(canvas,d);
  canvas.addEventListener('mousemove',ev=>{
   const rect=canvas.getBoundingClientRect();
   const x=ev.clientX-rect.left,y=ev.clientY-rect.top;
   hlState.hover={x,y};
   drawHyperliquidHeatmap(canvas,d);
   const g=canvas._hlGeom;
   if(!g||x<g.padL||x>g.padL+g.chartW||y<g.padT||y>g.padT+g.chartH){if(tip)tip.hidden=true;return}
   const px=g.maxP-((y-g.padT)/g.chartH)*(g.maxP-g.minP);
   const t=g.startT+((x-g.padL)/g.chartW)*(g.endT-g.startT);
   const all=[...(g.book.bids||[]).map(l=>({...l,side:'매수'})),...(g.book.asks||[]).map(l=>({...l,side:'매도'}))];
   let near=null,bestD=Infinity;
   for(const lv of all){const dist=Math.abs(lv.px-px);if(dist<bestD){bestD=dist;near=lv}}
   if(tip){
    tip.hidden=false;
    tip.style.left=Math.min(rect.width-190,Math.max(8,x+12))+'px';
    tip.style.top=Math.max(8,y-28)+'px';
    tip.innerHTML=`<b>$${fmtPx(px)}</b> · ${fmtKST(t)} KST${near&&bestD<px*0.015?`<br>${near.side}벽 $${fmtPx(near.px)}: ${fmtUSD(near.usd)} (${near.sz} BTC · ${near.n}건)`:''}`;
   }
  });
  canvas.addEventListener('mouseleave',()=>{hlState.hover=null;if(tip)tip.hidden=true;drawHyperliquidHeatmap(canvas,d)});
 }
}

function renderBtcFunding(){
 const root=document.getElementById('btcFundingRoot');
 if(!root)return;
 const d=fundState.data;
 const biasLabel=d?.bias==='SHORT_CROWDED'?'숏 과밀 (롱 수취)':d?.bias==='LONG_CROWDED'?'롱 과밀 (숏 수취)':'중립';
 const biasCls=d?.bias==='SHORT_CROWDED'?'up':d?.bias==='LONG_CROWDED'?'down':'neutral';
 const rowsHtml=(d?.rows||[]).map((r,i)=>{
  const cls=r.funding8hPct<0?'up':r.funding8hPct>0.01?'down':'';
  const hlMark=r.id==='HYPERLIQUID'?' class="btcf-hl-row"':'';
  return `<tr${hlMark}>
   <td>${i+1}</td>
   <td><b>${esc(r.exchange)}</b> <small>${esc(r.labelKo)}</small></td>
   <td class="num">${fmtUSD(r.vol24hUSD)}</td>
   <td class="num ${cls}">${fmtPct(r.fundingPct,r.intervalH===1?5:4)} <small>(${r.intervalH}H)</small></td>
   <td class="num ${cls}"><b>${fmtPct(r.funding8hPct,4)}</b></td>
   <td class="num ${cls}">${fmtPct(r.aprPct,1)}</td>
   <td class="num">${r.mark?'$'+fmtPx(r.mark):'-'}</td>
  </tr>`;
 }).join('');

 root.innerHTML=`
  <div class="hl-head">
   <div class="hl-title-group">
    <h4>거래소별 BTC 선물 펀딩비 (24H 거래량 순)</h4>
    ${d?.weightedFunding8hPct!=null?`<span class="hl-pill ${biasCls}">가중평균 8H ${fmtPct(d.weightedFunding8hPct,4)} · ${biasLabel}</span>`:''}
    ${d?.totalVol24hUSD?`<span class="hl-pill">합산 24H ${fmtUSD(d.totalVol24hUSD)}</span>`:''}
   </div>
   <div class="hl-controls">
    <button type="button" class="hl-tab" id="btcfRefreshBtn">새로고침</button>
   </div>
  </div>
  ${rowsHtml?`
  <div class="btcf-table-wrap">
   <table class="btcf-table">
    <thead><tr><th>#</th><th>거래소</th><th class="num">24H 거래량</th><th class="num">현재 펀딩비</th><th class="num">8H 환산</th><th class="num">연환산(APR)</th><th class="num">마크가</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
   </table>
  </div>`:`<p class="empty-small" style="padding:14px">거래소별 BTC 펀딩비 불러오는 중…</p>`}
  ${d?.failed?.length?`<div class="hl-foot"><span class="hl-meta">일시 미응답: ${esc(d.failed.map(x=>x.exchange).join(', '))}</span><span class="hl-meta">갱신 ${d?.at?fmtKST(d.at):'-'} KST</span></div>`:`<div class="hl-foot"><span></span><span class="hl-meta">갱신 ${d?.at?fmtKST(d.at):'-'} KST</span></div>`}`;

 root.querySelector('#btcfRefreshBtn')?.addEventListener('click',()=>void loadBtcFunding(true));
}

async function loadHyperliquidBook(force=false){
 if(hlState.loading)return;
 hlState.loading=true;
 try{
  const r=await fetch(`/api/hyperliquid-book?hours=${hlState.hours}${force?'&force=1':''}`,{cache:'no-store'});
  if(r.ok){hlState.data=await r.json();renderHyperliquidBook()}
 }catch{}
 finally{hlState.loading=false}
}

async function loadBtcFunding(force=false){
 if(fundState.loading)return;
 fundState.loading=true;
 try{
  const r=await fetch(`/api/btc-funding${force?'?force=1':''}`,{cache:'no-store'});
  if(r.ok){fundState.data=await r.json();renderBtcFunding()}
 }catch{}
 finally{fundState.loading=false}
}

function boot(){
 renderHyperliquidBook();
 renderBtcFunding();
 const syncIfVisible=()=>{
  if(!isOrderflowVisible())return;
  if(!hlState.data)void loadHyperliquidBook(false);
  if(!fundState.data)void loadBtcFunding(false);
 };
 syncIfVisible();
 window.addEventListener('hashchange',()=>setTimeout(syncIfVisible,60));
 window.addEventListener('resize',()=>{if(isOrderflowVisible()&&hlState.data)drawHyperliquidHeatmap(document.getElementById('hlBookCanvas'),hlState.data)});
 setInterval(()=>{if(isOrderflowVisible())void loadHyperliquidBook(false)},15_000);
 setInterval(()=>{if(isOrderflowVisible())void loadBtcFunding(false)},30_000);
}

if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);
else boot();
