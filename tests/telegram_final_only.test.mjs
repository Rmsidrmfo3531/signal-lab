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
 // Callers of the transport: final signals, opt-in simulation notices (paper entries/closes), automatic updates and the
 // trade Telegram (Gate.io scalp, Gate manual, paper Gate). BingX's readiness, live, copy and manual notices went with BingX
 // on 2026-12-16.
 assert.equal([...server.matchAll(/(?<!function )telegramPost\(/g)].length,4);
 assert.match(server,/function updateNotice\(text\)\{try\{if\(CONFIG\.tgToken&&CONFIG\.tgChat\)telegramPost\(/);
 assert.match(server,/async function sendTradeTelegram\(text,priority=TELEGRAM_PRIORITY\.NORMAL\)\{[\s\S]{0,260}?telegramLive===false[\s\S]{0,200}?sendRealTradeRequest\(\{chat_id,text,_priority:priority\}\)/);
 assert.match(server,/createTelegramNetworkRecovery\(telegramPost\)/);
 assert.match(server,/const r=await telegramPost\(payload\)/);
 assert.match(server,/void telegramPost\(\{chat_id:CONFIG\.tgChat,text,/);
 assert.match(server,/if\(!paperTelegramOn\(\)\|\|!CONFIG\.tgToken\|\|!CONFIG\.tgChat\)return/);
 assert.match(server,/persisted\.paperNotify\.telegram=persisted\.paperNotify\.telegram===true/,'paper Telegram is opt-in');
 assert.match(server,/finalTelegramMatch\(s,relevantSignals\(\),getSignalScorePolicy\(\)\.finalMinScore\)/);
 assert.match(server,/telegramMessage\(matched,urls,\{paperPosition\}\)/);
 assert.doesNotMatch(server,/tgWatch\(|tgNews\(|telegramWatchMessage\(/);
 assert.doesNotMatch(server,/TELEGRAM_NEWS_ALERTS|TELEGRAM_SCORE_WATCH_ENABLED/);
});
