// Keep each panel mounted while navigating the dashboard.
const workspaceRoutes = Object.freeze({
  livegate: 'Gate 단타',
  gatepaper: '가상 - Gate',
  gatecompare: '가상 비교',
  gatenet: '급락 그물',
  gateweak: '처진 알트 숏',
  gatelisting: '상장 뒤 숏',
  gatedeep: '깊은 지정가 단타',
  gatescore: '점수 단타',
  gatecrowd: '고래-개미 숏',
  orderflow: '호가·CVD·청산맵', // renamed from '수급 · 청산맵' (user 2026-11-25 09:51); the #orderflow hash stays
  calendar: '주요 발표 일정',
  dominance: '도미넌스 · 시장 주도권',
  kimchi: '김프 모니터',
  signals: '외부 신호 · 수동 매매'
});
const defaultRoute = 'livegate';
// BingX's 실계좌 · 카피 and 테스트넷 pages and 크라임 후보 were removed on 2026-12-16: their old bookmarks (#real, #live,
// #paper, #crime) and every other old or unknown hash (#overview, #alerts, #chartPanel, #venues, #scanner, #journal, ...)
// open Gate 단타.
// #firechart, #cvd and #liquidation also open 호가·CVD·청산맵 (its features' names); #orderflow keeps working.
const workspaceAliases = Object.freeze({
  firechart: 'orderflow',
  cvd: 'orderflow',
  liquidation: 'orderflow',
  dom: 'dominance',
  kimp: 'kimchi',
  premium: 'kimchi',
  econ: 'calendar',
  news: 'calendar',
  external: 'signals',
  gate: 'livegate',
  paper_gate: 'gatepaper'
});
const workspaceSections = [...document.querySelectorAll('.content > [data-workspace-route]')];

function workspaceRouteForHash(hash = window.location.hash) {
  const requested = String(hash).replace(/^#/, '');
  return Object.hasOwn(workspaceRoutes, requested) ? requested : (workspaceAliases[requested] || defaultRoute);
}

function showWorkspaceRoute() {
  const route = workspaceRouteForHash();
  // Keep the address bar on a real page so a reload or bookmark lands on what is shown.
  if (window.location.hash !== '#' + route) {
    try { window.history?.replaceState?.(null, '', (window.location.pathname || '') + (window.location.search || '') + '#' + route); } catch {}
  }
  for (const section of workspaceSections) {
    const active = section.dataset.workspaceRoute === route;
    section.hidden = !active;
    section.setAttribute('aria-hidden', String(!active));
  }
  for (const link of document.querySelectorAll('.navlink, .mobile-bottom-nav a')) {
    const destination = workspaceRouteForHash(link.getAttribute('href') || '');
    const active = destination === route;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const crumb = document.getElementById('crumbPage');
  if (crumb) crumb.textContent = workspaceRoutes[route];
  const baseTitle = 'Signal Lab · ' + workspaceRoutes[route];
  if (document.documentElement?.dataset) document.documentElement.dataset.baseTitle = baseTitle;
  document.title = document.documentElement?.dataset?.updatingTitle || baseTitle;
  document.getElementById('sidebar')?.classList.remove('open');
  window.requestAnimationFrame(() => window.scrollTo({top:0,behavior:'auto'}));
}
window.addEventListener('hashchange', showWorkspaceRoute);
showWorkspaceRoute();
