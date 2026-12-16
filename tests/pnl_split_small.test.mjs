import test from 'node:test';
import assert from 'node:assert/strict';
import {pnlSplitSmallHTML} from '../public/live_control.js';
import {paperClosedHTML} from '../public/gate_virtual_ui.js';
import {paperPartialNetUSD} from '../gate_paper.mjs';
import {simulateLadderReplay} from '../daily_backtest.mjs';
import {ladderTpPrice} from '../scalp_ladder.mjs';

test('pnlSplitSmallHTML: 부분 익절 and the runner part, by close kind',()=>{
 assert.equal(pnlSplitSmallHTML(null),'');
 const h=pnlSplitSmallHTML({partialUSD:2.7,runnerUSD:17.2,runnerKind:'RUNNER_TRAIL'});
 assert.match(h,/부분 익절 <b class="paper-profit">\+\$2\.70<\/b> · 러너 트레일링 <b class="paper-profit">\+\$17\.20<\/b>/);
 assert.match(pnlSplitSmallHTML({partialUSD:2,runnerUSD:-0.1,runnerKind:'breakeven'}),/러너 본전 <b class="paper-loss">−\$0\.10/);
});

test('paper closed table shows the split under 손익 only for partial trades',()=>{
 const base={symbol:'AUSDT',direction:'LONG',at:1,exitAt:2,reason:'RUNNER_TRAIL',marginUSD:100,pnlUSD:12,pnlKRW:16000,feeUSD:1,leverage:10,steps:'1/4'};
 const html=paperClosedHTML([{...base,partialUSD:3.5,runnerUSD:8.5},{...base,symbol:'BUSDT',reason:'TP'}],{page:0});
 assert.match(html,/부분 익절 <b class="paper-profit">\+\$3\.50<\/b> · 러너 트레일링 <b class="paper-profit">\+\$8\.50<\/b>/);
 assert.equal((html.match(/gp-pnl-split/g)||[]).length,2); // desktop + phone for AUSDT only
});

test('paperPartialNetUSD: new rows carry it, old rows use the TP arithmetic',()=>{
 assert.equal(paperPartialNetUSD({partial:false},{}),null);
 assert.equal(paperPartialNetUSD({partial:true,partialNetUSD:1.23},{}),1.23);
 const cfg={partialPct:20,tpNetPct:0.5,reservePct:0.0004,takerRate:0.0005};
 const long=paperPartialNetUSD({partial:true,direction:'LONG',leverage:10,marginUSD:100},cfg,0.0005);
 const ratio=ladderTpPrice({direction:'LONG',avg:1,takerRate:0.0005,tpNetPct:0.5,reservePct:0.0004});
 assert.ok(Math.abs(long-((ratio-1)*200-(1+ratio)*200*0.0005))<1e-9);
 assert.ok(long>0);
 assert.ok(paperPartialNetUSD({partial:true,direction:'SHORT',leverage:10,marginUSD:100},cfg,0.0005)>0);
});

test('replay rows with a partial take carry partialNetUSD that matches the TP arithmetic',()=>{
 const t0=Date.UTC(2026,0,1);
 const bars=[{t:t0,o:100,h:100.1,l:99.9,c:100},{t:t0+300000,o:100,h:102,l:100,c:101.9},{t:t0+600000,o:101.9,h:101.9,l:99,c:99}];
 const r=simulateLadderReplay({symbol:'XUSDT',direction:'LONG',at:t0,entry:100,leverage:10,score:80},bars,{partialPct:20,partialTrail:true,openView:true});
 assert.equal(r.partial,true);
 assert.ok(r.partialNetUSD>0&&r.partialNetUSD<r.net);
});
