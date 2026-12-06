import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {finalTelegramMatch} from '../telegram_final.mjs';

const base={symbol:'SOLUSDT',direction:'LONG',pattern:'confirmed breakout',
 time:1762400000000,patternConfirmedAt:1762400000000,score:93,
 status:'signal',qualified:true,decision:{ready:true}};
const candidates=[base];

test('Telegram only permits an exact current final-screen signal at the configured threshold',()=>{
 assert.equal(finalTelegramMatch(base,candidates,90),base);
 assert.equal(finalTelegramMatch(base,candidates,94),null);
 for(const altered of [
   {...base,score:85},{...base,status:'watch'},{...base,qualified:false},
   {...base,decision:{ready:false}},{...base,score:null},
   {...base,patternConfirmedAt:base.patternConfirmedAt-3600000},
   {...base,time:base.time-3600000},{...base,direction:'SHORT'}
 ])assert.equal(finalTelegramMatch(base,[altered],90),null);
 assert.equal(finalTelegramMatch({...base,pattern:'different'},candidates,90),null);
 assert.equal(finalTelegramMatch(base,[],90),null);
 assert.equal(finalTelegramMatch(base,candidates,80),null,'lower threshold must never enable notifications');
});

test('server contains a single Telegram delivery path guarded by live final results',()=>{
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.equal((server.match(/api\.telegram\.org\/bot/g)||[]).length,1,'one Telegram transport');
 // Callers of the transport: final signals, opt-in simulation notices (paper entries/closes) and the
 // daily testnet readiness report (live_readiness.mjs: results only, no signals) and live trade
 // notices (live_telegram.mjs: entry/add/target/close/problems of orders already placed) — nothing else.
 // The same transport also carries automatic updates and confirmed real-account trade notices.
 // 실계좌 준비 점검 (ready_check.mjs, 2026-11-24): results only, to the allowed chat, when the account alerts are not built.
 assert.equal([...server.matchAll(/(?<!function )telegramPost\(/g)].length,7);
 assert.match(server,/const readyNotifier=new ReadinessNotifier\(\{[\s\S]{0,300}?accountAlerts\.sendToAllowedChat\(text\);[\s\S]{0,200}?telegramPost\(\{chat_id:CONFIG\.tgChat\.trim\(\),text\}\)/);
 assert.match(server,/function updateNotice\(text\)\{try\{if\(CONFIG\.tgToken&&CONFIG\.tgChat\)telegramPost\(/);
 const scalpNotice=server.slice(server.indexOf('function scalpNotice('),server.indexOf('// A copy ledger'));
 assert.match(scalpNotice,/send\('live-notice'/);
 assert.doesNotMatch(scalpNotice,/sendTradeTelegram/);
 // A one-time warning when the copy mode changed with open copies on the other ledger.
 assert.match(server,/카피 모드가 \$\{COPY\.mode==='LIVE'\?'실계좌':'테스트넷'\}로 바뀌었습니다/);
 // The copy-trading notice (copy_telegram.mjs text only, guarded by the live-notice setting).
 assert.match(server,/const text=copyEventText\(e\);if\(!text\)return;[\s\S]{0,400}?if\(e\.mode==='LIVE'\)void sendTradeTelegram\(text,tradeAlertPriority\(e\.type\)\)/);
 assert.match(server,/const text=liveEventText\(record,type,detail\);if\(!text\)return;[\s\S]{0,400}?if\(record\?\.mode==='LIVE'&&record\.test!==true\)void sendTradeTelegram\(text,tradeAlertPriority\(type\)\)/);
 assert.match(server,/async function sendTradeTelegram\(text,priority=TELEGRAM_PRIORITY\.NORMAL\)\{[\s\S]{0,260}?telegramLive===false[\s\S]{0,200}?sendRealTradeRequest\(\{chat_id,text,_priority:priority\}\)/);
 assert.match(server,/onEvent:confirmedRealTradeNotice/);
 assert.match(server,/async function sendRealTradeTelegram\(e\)\{[\s\S]{0,250}?await resolveTradeTelegramDestination\(\);[\s\S]{0,900}?sendRealTradeRequest\(\{chat_id,\.\.\.message,_priority:TELEGRAM_PRIORITY\.TRADE\}\)/);
 assert.match(server,/createTelegramNetworkRecovery\(telegramPost\)/);
 assert.match(server,/manualLedger&&\['OPENED','ADDED','REDUCED','CLOSED'\]\.includes\(e\.type\)\)\{[\s\S]{0,100}?manualLedger\.settle\(\);return;/);
 assert.match(server,/sendTelegram:sendRealTradeTelegram/);
 assert.match(server,/Number\.isInteger\(body\.result\?\.message_id\)&&chat\?\.type&&matchesDestination/);
 assert.match(server,/record\.venue==='BINGX'&&\['PROTECTED','ADD_FILLED','SETTLED'\]\.includes\(type\)\)\{refreshRealTradeNotices\(\);return\}/);
 assert.match(server,/telegramPost\(\{chat_id:CONFIG\.tgChat,text:readinessText\(r\)\}\)/);
 assert.match(server,/async function readinessReport\(\)\{\s+if\(LIVE\.mode!=='LIVE'/);
 assert.match(server,/const r=await telegramPost\(payload\)/);
 assert.match(server,/void telegramPost\(\{chat_id:CONFIG\.tgChat,text,/);
 assert.match(server,/if\(!paperTelegramOn\(\)\|\|!CONFIG\.tgToken\|\|!CONFIG\.tgChat\)return/);
 assert.match(server,/persisted\.paperNotify\.telegram=persisted\.paperNotify\.telegram===true/,'paper Telegram is opt-in');
 assert.match(server,/finalTelegramMatch\(s,relevantSignals\(\),getSignalScorePolicy\(\)\.finalMinScore\)/);
 assert.match(server,/telegramMessage\(matched,urls,\{paperPosition\}\)/);
 assert.doesNotMatch(server,/tgWatch\(|tgNews\(|telegramWatchMessage\(/);
 assert.doesNotMatch(server,/TELEGRAM_NEWS_ALERTS|TELEGRAM_SCORE_WATCH_ENABLED/);
});
