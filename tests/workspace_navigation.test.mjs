import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const css=fs.readFileSync(new URL('../public/styles.css',import.meta.url),'utf8');
const script=fs.readFileSync(new URL('../public/workspace_nav.js',import.meta.url),'utf8');
const appJs=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');

test('the update completion popup uses the running server state rather than the restart request',()=>{
 const cached=new Map([['updateDone',JSON.stringify({rearmCopy:true})]]);
 const notices=[];
 const context=vm.createContext({Intl,toast:text=>notices.push(text),appVersionText:i=>i.displayVersion,
  sessionStorage:{getItem:k=>cached.get(k),removeItem:k=>cached.delete(k)}});
 vm.runInContext(appJs.slice(appJs.indexOf('const updateTime='),appJs.indexOf("json('/api/update').then")),context);
 context.showCompletedUpdate({displayVersion:'fixture',runtime:{copy:false,signal:true,scalp:false}});
 assert.match(notices[0],/카피 꺼짐 · 신호 전략 켜짐 · 되돌림 단타 꺼짐/);
});
// The release calendar occupies the former news position on desktop and mobile.
const routes=['livegate','gatepaper','gatecompare','gatenet','gateweak','gatelisting','gatedeep','gatescore','gatecrowd','orderflow','calendar','dominance','kimchi','signals'];

test('dashboard shows Gate 단타 / 가상 Gate / 가상 비교 / 호가·CVD·청산맵 / 발표 일정 / 도미넌스 / 김프 / 외부신호',()=>{
 const markers=[...html.matchAll(/<section\b[^>]*data-workspace-route="([^"]+)"/g)].map(x=>x[1]);
 assert.deepEqual(markers,routes);
 for(const id of ['gatepaper','livegate','orderflow','orderflowRoot','hyperliquidWhalesRoot','dominance','dominanceBar','kimchi','kimchiRoot','calendar','econCalendarBar','signals','externalSignalBar'])
  assert.match(html,new RegExp('id="'+id+'"'),'missing view '+id);
 // Removed pages: 대시보드 · 차트 (hero, metrics, chart, quote check, scanner), 알림 · 시스템, and retired 가상 - 알트 추종.
 for(const id of ['overview','scanner','workGrid','chartPanel','execution','matched','alerts','notifySettings','scanButton','refreshButton','testNotificationButton','journal','journalForm','closeTradeDialog',
   // BingX pages removed 2026-12-16 (Gate only), retired 가상 - 알트 추종 removed 2026-12-23.
   'real','realCopy','live','liveCopySection','liveScalpSection','crime','gatefollow','btcFollowRoot'])
  assert.doesNotMatch(html,new RegExp('id="'+id+'"'),'removed view still present: '+id);
 assert.doesNotMatch(html,/class="page-head"|class="metrics"|tradingview|href="#(?:overview|alerts|chartPanel|venues|scanner|journal|gatefollow)"/i);
 // Mobile bottom navigation: all current pages.
 const bottom=html.match(/<nav class="mobile-bottom-nav"[\s\S]*?<\/nav>/)[0];
 assert.deepEqual([...bottom.matchAll(/href="#([a-z]+)"/g)].map(x=>x[1]),routes);
 // Renamed section (user 2026-11-25 09:51): every label says 호가·CVD·청산맵 and the old 수급·청산 name is gone.
 assert.match(html,/<title>[^<]*호가·CVD·청산맵[^<]*<\/title>/);
 assert.match(html,/href="#orderflow" class="navlink">[\s\S]*?<span>호가·CVD·청산맵<\/span>/);
 assert.match(html,/href="#dominance" class="navlink">[\s\S]*?<span>도미넌스 · 주도권<\/span>/);
 assert.match(html,/href="#kimchi" class="navlink">[\s\S]*?<span>김프 모니터<\/span>/);
 assert.match(html,/href="#calendar" class="navlink">[\s\S]*?<span>주요 발표 일정<\/span>/);
 assert.match(html,/href="#signals" class="navlink">[\s\S]*?<span>외부 신호 · 수동<\/span>/);
 assert.match(bottom,/href="#orderflow"><span>◎<\/span>호가·CVD·청산맵<\/a>/);
 assert.match(html,/<h3 class="sr-only">호가·CVD·청산맵<\/h3>/);
 assert.match(html,/호가·CVD·청산맵 데이터를 불러오는 중입니다/);
 assert.doesNotMatch(html,/수급 ?· ?청산/);
 // Topbar keeps connection status, clock, browser-notification and update buttons.
 for(const id of ['socketStatus','clock','notificationButton','updateButton'])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(html,/<script type="module" src="\/workspace_nav\.js"><\/script>/);
 assert.match(html,/<script type="module" src="\/orderflow_ui\.js"><\/script>/);
 assert.match(html,/<script type="module" src="\/kimchi_ui\.js"><\/script>/);
 assert.match(html,/<script type="module" src="\/hyperliquid_whales_ui\.js"><\/script>/);
 assert.match(css,/\[data-workspace-route\]\[hidden\]\{display:none!important\}/);
});

test('every element app.js looks up by id exists on the page (no console errors from removed screens)',()=>{
 const ids=new Set([...appJs.matchAll(/\$\('([A-Za-z0-9_]+)'\)/g)].map(x=>x[1]));
 assert.ok(ids.size>10);
 for(const id of ids)assert.match(html,new RegExp('id="'+id+'"'),'app.js uses a missing element: '+id);
 // The update button's bootId auto-reload and ORDER_IN_PROGRESS retry are kept.
 assert.match(appJs,/u\.bootId!==updateBoot\.bootId/);assert.match(appJs,/ORDER_IN_PROGRESS/);
 for(const gone of ['renderSignals','renderTradingView','drawChart','loadExecution','renderAlerts','renderMatched','loadJournal','renderJournal','closeJournalTrade'])assert.doesNotMatch(appJs,new RegExp(gone));
});

function harness(hash){
 const sections=routes.map((route,i)=>({dataset:{workspaceRoute:route},id:'p'+i,hidden:false,attributes:{},
   setAttribute(k,v){this.attributes[k]=v}}));
 const mkLink=href=>({attributes:{},classList:{flags:new Set(),toggle(k,v){if(v)this.flags.add(k);else this.flags.delete(k)}},
  getAttribute(k){return k==='href'?href:null},setAttribute(k,v){this.attributes[k]=v},removeAttribute(k){delete this.attributes[k]}});
 const links=routes.map(r=>mkLink('#'+r));
 const crumb={textContent:''},sidebar={classList:{remove(){}}};
 const window={location:{hash,pathname:'/',search:''},handlers:{},scrollTo(){},requestAnimationFrame(fn){fn()},
  history:{replaceState(_s,_t,url){window.location.hash=url.slice(url.indexOf('#'))}},
  addEventListener(k,fn){this.handlers[k]=fn}};
 const document={title:'',querySelectorAll(s){if(s==='.content > [data-workspace-route]')return sections;
   if(s==='.navlink, .mobile-bottom-nav a')return links;throw Error(s)},
  getElementById(id){if(id==='sidebar')return sidebar;if(id==='crumbPage')return crumb;return null}};
 vm.runInNewContext(script,{document,window,Event:class{}});
 const shown=()=>sections.filter(s=>!s.hidden).map(s=>s.dataset.workspaceRoute);
 const go=h=>{window.location.hash=h;window.handlers.hashchange()};
 return {sections,links,crumb,window,document,shown,go};
}

test('default landing is #livegate; old BingX, retired gatefollow and unknown hashes redirect to #livegate',()=>{
 const h=harness('');
 assert.deepEqual(h.shown(),['livegate']);assert.equal(h.window.location.hash,'#livegate');
 assert.equal(h.crumb.textContent,'Gate 단타');assert.equal(h.links[0].attributes['aria-current'],'page');
 // BingX 실계좌·카피 / 테스트넷 / 크라임 후보 (2026-12-16) and retired 가상 - 알트 추종 (2026-12-23) open Gate 단타.
 for(const old of ['#real','#live','#paper','#crime','#gatefollow','#journal','#overview','#alerts','#chartPanel','#venues','#scanner','#not-a-route']){
  h.go(old);assert.deepEqual(h.shown(),['livegate'],old);assert.equal(h.window.location.hash,'#livegate',old);
 }
 h.go('#gate');assert.deepEqual(h.shown(),['livegate']);assert.equal(h.window.location.hash,'#livegate');
 h.go('#gatepaper');assert.deepEqual(h.shown(),['gatepaper']);assert.equal(h.crumb.textContent,'가상 - Gate');assert.equal(h.links[1].attributes['aria-current'],'page');
 assert.equal(h.links[0].attributes['aria-current'],undefined);
 h.go('#gatecompare');assert.deepEqual(h.shown(),['gatecompare']);assert.equal(h.crumb.textContent,'가상 비교');
 assert.equal(h.links[2].attributes['aria-current'],'page');assert.equal(h.links[1].attributes['aria-current'],undefined);
 h.go('#gatenet');assert.deepEqual(h.shown(),['gatenet']);assert.equal(h.crumb.textContent,'급락 그물');assert.equal(h.links[3].attributes['aria-current'],'page');
 h.go('#gateweak');assert.deepEqual(h.shown(),['gateweak']);assert.equal(h.crumb.textContent,'처진 알트 숏');assert.equal(h.links[4].attributes['aria-current'],'page');
 h.go('#gatelisting');assert.deepEqual(h.shown(),['gatelisting']);assert.equal(h.crumb.textContent,'상장 뒤 숏');assert.equal(h.links[5].attributes['aria-current'],'page');
 h.go('#gatedeep');assert.deepEqual(h.shown(),['gatedeep']);assert.equal(h.crumb.textContent,'깊은 지정가 단타');assert.equal(h.links[6].attributes['aria-current'],'page');
 h.go('#gatescore');assert.deepEqual(h.shown(),['gatescore']);assert.equal(h.crumb.textContent,'점수 단타');assert.equal(h.links[7].attributes['aria-current'],'page');
 h.go('#gatecrowd');assert.deepEqual(h.shown(),['gatecrowd']);assert.equal(h.crumb.textContent,'고래-개미 숏');assert.equal(h.links[8].attributes['aria-current'],'page');
 h.go('#orderflow');assert.deepEqual(h.shown(),['orderflow']);assert.equal(h.crumb.textContent,'호가·CVD·청산맵');assert.equal(h.document.title,'Signal Lab · 호가·CVD·청산맵');
 assert.equal(h.links[9].attributes['aria-current'],'page');
 for(const alias of ['#firechart','#cvd','#liquidation']){h.go(alias);assert.deepEqual(h.shown(),['orderflow'],alias);assert.equal(h.window.location.hash,'#orderflow',alias);}
 h.go('#news');assert.deepEqual(h.shown(),['calendar']);assert.equal(h.window.location.hash,'#calendar');
 h.go('#dominance');assert.deepEqual(h.shown(),['dominance']);assert.equal(h.crumb.textContent,'도미넌스 · 시장 주도권');assert.equal(h.links[11].attributes['aria-current'],'page');
 h.go('#dom');assert.deepEqual(h.shown(),['dominance']);assert.equal(h.window.location.hash,'#dominance');
 h.go('#kimchi');assert.deepEqual(h.shown(),['kimchi']);assert.equal(h.crumb.textContent,'김프 모니터');assert.equal(h.links[12].attributes['aria-current'],'page');
 for(const alias of ['#kimp','#premium']){h.go(alias);assert.deepEqual(h.shown(),['kimchi'],alias);assert.equal(h.window.location.hash,'#kimchi',alias);}
 h.go('#calendar');assert.deepEqual(h.shown(),['calendar']);assert.equal(h.crumb.textContent,'주요 발표 일정');assert.equal(h.links[10].attributes['aria-current'],'page');
 h.go('#econ');assert.deepEqual(h.shown(),['calendar']);assert.equal(h.window.location.hash,'#calendar');
 h.go('#signals');assert.deepEqual(h.shown(),['signals']);assert.equal(h.crumb.textContent,'외부 신호 · 수동 매매');assert.equal(h.links[13].attributes['aria-current'],'page');
 h.go('#external');assert.deepEqual(h.shown(),['signals']);assert.equal(h.window.location.hash,'#signals');
 h.go('#journal');assert.equal(h.document.title,'Signal Lab · Gate 단타');
});

test('only the Codex letters are highlighted, including when the running version changes',()=>{
 const label={
  replaceChildren(...parts){this.parts=parts;this.textContent=parts.map(p=>p.textContent??p).join('')},
  marks(){return this.parts.filter(p=>p.className==='version-codex').map(p=>p.textContent)}
 };
 const ctx=vm.createContext({document:{createElement:()=>({})},$:()=>label});
 vm.runInContext(appJs.slice(appJs.indexOf('const VERSION_PREFIX_CLASS='),appJs.indexOf('function updateStatusText(')),ctx);
 const version='Co-2026-12-18 08:52 KST · 19d5536';
 ctx.setAppVersion({displayVersion:version});
 assert.equal(label.textContent,version);
 assert.deepEqual(label.marks(),['Co']);
 const line=version+' → '+version.replace('19d5536','123abcd');
 ctx.setVersionMessage(label,'새 버전 '+line,line);
 assert.deepEqual(label.marks(),['Co','Co']);
 assert.equal(label.textContent,'새 버전 '+line);
 const mixed=version+' → Ne-'+version.slice(3);
 ctx.setVersionMessage(label,mixed,mixed);
 assert.deepEqual(label.marks(),['Co']);
 assert.equal(label.parts.find(p=>p.className==='version-neon').textContent,'Ne-');
 ctx.setAppVersion({displayVersion:'CL-'+version.slice(3)});
 assert.equal(label.parts.find(p=>p.className==='version-claude').textContent,'CL-');
 assert.deepEqual(label.marks(),[]);
 ctx.setAppVersion({displayVersion:version.slice(3)});
 assert.deepEqual(label.marks(),[]);
 assert.equal(label.textContent,version.slice(3));
 assert.match(css,/\.version-codex\{[^}]*text-transform:uppercase/);
});
