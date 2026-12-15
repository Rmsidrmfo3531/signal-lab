import test from 'node:test';
import assert from 'node:assert/strict';
import {tradeHorizon} from '../trade_horizon.mjs';

import {holdTier} from '../trade_horizon.mjs';
test('four tiers by holding time; expected tier from the pattern; scalp is ultra-short',()=>{
 assert.deepEqual([.2,.99,1,11.9,12,71,72,200].map(h=>holdTier(h).label),['초단기','초단기','단기','단기','중기','중기','장기','장기']);
 for(const p of ['박스권 상단 돌파','상승삼각형 돌파','볼린저 수축 후 상단 돌파'])assert.equal(tradeHorizon(p).label,'중기',p);
 for(const p of ['5/20 데드크로스 숏','MACD 데드+하락다이버전스 숏','RSI 하락 다이버전스','상승 추세선 이탈 숏','거래량 다이버전스+음봉3 숏'])assert.equal(tradeHorizon(p).label,'장기',p);
 assert.equal(tradeHorizon('반등',{strategy:'SCALP'}).label,'초단기');
 assert.equal(tradeHorizon(null),null);assert.equal(holdTier(NaN),null);
});

