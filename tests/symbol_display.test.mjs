import test from 'node:test';
import assert from 'node:assert/strict';
import {displaySymbol} from '../public/symbol_display.js';
import {copyHTML,venuePositionsHTML,analyticsHTML,setAnalyticsOpen,setAnalyticsTab,setFailOpen} from '../public/live_control.js';
import {formatStatusReply,AccountAlerts} from '../account_alerts.mjs';

test('displaySymbol strips BingX TradFi prefixes and 2USD suffix while preserving digits and crypto symbols',()=>{
 assert.equal(displaySymbol('NCSKANTHROPIC2USDUSDT'),'ANTHROPICUSDT');
 assert.equal(displaySymbol('NCSKANTHROPIC2USD-USDT'),'ANTHROPICUSDT');
 assert.equal(displaySymbol('NCSKSNDK2USDUSDT'),'SNDKUSDT');
 assert.equal(displaySymbol('NCSKSNDK2USD-USDT'),'SNDKUSDT');
 assert.equal(displaySymbol('NCSKAAPL2USD-USDT'),'AAPLUSDT');
 assert.equal(displaySymbol('NCSKNVDA2USDUSDT'),'NVDAUSDT');
 assert.equal(displaySymbol('NCSKKKR2USDUSDT'),'KKRUSDT');
 assert.equal(displaySymbol('NCSISP5002USDUSDT'),'SP500USDT');
 assert.equal(displaySymbol('NCSIUS1002USD-USDT'),'US100USDT');
 assert.equal(displaySymbol('NCSIUS302USDUSDT'),'US30USDT');
 assert.equal(displaySymbol('NCCOGOLD2USDUSDT'),'GOLDUSDT');
 assert.equal(displaySymbol('NCFXEURUSD-USDT'),'EURUSDT');
 assert.equal(displaySymbol('NCFXEURUSDUSDT'),'EURUSDT');
 assert.equal(displaySymbol(' ncsksndk2usd-usdt '),'SNDKUSDT');

 // Normal crypto & non-matching fixtures remain untouched
 assert.equal(displaySymbol('BTCUSDT'),'BTCUSDT');
 assert.equal(displaySymbol('1000PEPEUSDT'),'1000PEPEUSDT');
 assert.equal(displaySymbol('NCSUSDT'),'NCSUSDT');
 assert.equal(displaySymbol('NCSKSNDK2USDT'),'NCSKSNDK2USDT');
 assert.equal(displaySymbol(''),'');
 assert.equal(displaySymbol(null),'');
});

