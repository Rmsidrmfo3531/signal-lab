// Long study part 2 zone adds (user 2026-12-16 "진행해", after "그럼 추매하는 구간이 어떤 게 좋은 거지"): the replay adds at a
// strong 4H / 1D zone between half the spacing and the spacing, at double units (live) or the same units.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ladderReplayStepper,defaultReplayPackages} from '../daily_backtest.mjs';
import {dailyFrom4h,studyZoneReader,zoneAddSpecs,ZONE_ADD_SPECS} from '../long_study.mjs';

const BAR=300000,H4=4*3600000,D=86400000,t0=Date.parse('2026-06-01T00:00:00Z');

test('replay: an add at a strong zone fills at the zone, boosts its units (live) or keeps them; no zones = fixed spacing', () => {
 const B=[];
 for(let i=0;i<60;i++){const p=i<3?100:i<6?98.4:i<13?97-(i-6)*0.3:94;B.push({t:t0+i*BAR,o:p,h:p+0.05,l:p-0.6,c:p})}
 const s={symbol:'X',direction:'LONG',at:t0+5000,entry:100,leverage:10,spacingPct:3,spacingSource:'TEST',sizeMult:1,score:82,grade:'A'};
 const cfg=defaultReplayPackages().live;
 const run=o=>{const st=ladderReplayStepper(s,B,{...cfg,...o});let r=null;while(st.hasNext()&&!(r=st.step()));return r??st.finish()};
 const base=run({}),none=run({addZones:()=>[]});
 assert.equal(base.zoneAdds,undefined,'other replays unchanged');
 assert.equal(none.zoneAdds,0);for(const k of ['net','filled','marginUSD','fillTimes'])assert.deepEqual(none[k],base[k],k);
 // A zone 98.2-98.5: between 98.5 (half the 3 % spacing) and 97 (the spacing) -> the 2nd step fills at 98.5.
 const z=[{low:98.2,high:98.5,tf:'4h',kind:'VOLUME',why:['TOP_VOLUME_NODE']}];
 const live=run({addZones:()=>z}),same=run({addZones:()=>z,zoneBoost:false});
 assert.ok(live.zoneAdds>=1&&same.zoneAdds>=1);
 assert.ok(live.fillTimes[1]<base.fillTimes[1],'earlier add at the zone');
 assert.ok(live.marginUSD>same.marginUSD||live.filled<same.filled,'double units at the zone, taken from the last steps');
 assert.equal(live.budgetUSD,base.budgetUSD,'the planned total stays');
});

test('1D rows from six 4H candles; a strong-zone reader reads only candles closed before t', () => {
 const rows=[];for(let i=0;i<6*40;i++){const t=t0+i*H4,p=100+10*Math.sin(i/9);rows.push([t,p,p+1,p-1,p+0.2,1000+(i%7)*50,t+H4-1])}
 const d=dailyFrom4h(rows);assert.equal(d.length,40);assert.equal(d[0][0],t0);assert.equal(d[0][6],t0+D-1);
 assert.equal(d[0][2],Math.max(...rows.slice(0,6).map(r=>r[2])));assert.equal(d[0][5],rows.slice(0,6).reduce((a,r)=>a+r[5],0));
 assert.equal(dailyFrom4h(rows.slice(0,5)).length,0,'an unfinished day is left out');
 const zr=studyZoneReader(rows);
 assert.deepEqual(zr(t0+10*H4,'LONG'),[],'too few candles yet');
 const late=zr(t0+6*40*H4,'LONG');assert.ok(Array.isArray(late)&&late.length>0,'strong zones once enough candles closed');
 assert.ok(late.every(z=>z.low>0&&z.high>=z.low&&(z.tf==='4h'||z.tf==='1d')));
 assert.deepEqual(studyZoneReader(null)(t0,'LONG'),[]);
});

test('two zone-add settings with the live params, labelled for the report', () => {
 const sp=zoneAddSpecs({});
 assert.deepEqual(sp.map(s=>s.id),['z:zone-4h1d','z:zone-4h1d-same']);
 assert.deepEqual(sp.map(s=>s.zoneAdd.boost),[true,false]);
 assert.ok(sp.every(s=>s.kind==='zone'&&s.detect==='base'));
 assert.equal(ZONE_ADD_SPECS.length,2);
});
