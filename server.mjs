import {pilotConfig} from './gate_pilot.mjs';
import http from 'node:http';
import {exec,execFile} from 'node:child_process';
import {gitUpdateAvailable,gitCheck,gitApply,checkTree,displayVersionOf,headDisplayVersionSync,detectPostUpdateNotice,localizeUpdateChanges,formatUpdateCompletedNotice,formatUpdateErrorNotice} from './git_update.mjs';
import {articleDetail} from './news_article.mjs';
import {patternInsights} from './live_review.mjs';
import {buildReport,pushReport} from './reports_push.mjs';
import {createDailyPnl,createPositionCloseWatcher} from './daily_pnl.mjs';
import {gateDailyRead,gateIncomeRows,gateDayBreakdown,GATE_CLOSE_EVENTS} from './gate_daily_pnl.mjs';
import {createGateCapitalFlows,GATE_CAPITAL_FLOWS_SINCE,GATE_CAPITAL_FLOWS_VIEW_FROM} from './gate_capital_flows.mjs';
import {GateManualLedger} from './gate_manual_ledger.mjs';
import {GateManualFills,GATE_EXACT_SIZES,gateManualFillsEnabled} from './gate_manual_fills.mjs';
import {buildBingxMarketList,REAL_CHART_INTERVALS} from './real_manual_trade.mjs';
import {ScalpExecutor,scalpLiveExecConfig} from './scalp_executor.mjs';
import {pauseGateForReview,GateScalpAdapter,scalpGateExecConfig,gateScalpFiles,gateLiveRunConfig} from './gateio_scalp_adapter.mjs';
import {scalpEventText} from './scalp_telegram.mjs';
import {scalpReportFiles,scalpLatencyReport} from './scalp_journal.mjs';
import {randomUUID,randomBytes,timingSafeEqual} from 'node:crypto';
import {authorizedRequest,localIPv4Addresses,createAuthRateLimiter,isProxiedRequest} from './mobile_access.mjs';
import {evaluateRequest,allowedHostNames,SECURITY_HEADERS} from './request_guard.mjs';
import {stageUpdate,pendingInfo} from './updater.mjs';
import {normalizeTrade,closeTrade,journalSummary,exportTradesCSV} from './journal.mjs';
import {signalLifecycle} from './signal_lifecycle.mjs';
import {evaluateSignal} from './signal_pipeline.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {analyze} from './engine.mjs';
import {configureSignalScorePolicy,getSignalScorePolicy,TREND_GATE_PATTERNS,DEFAULT_TRADE_PATTERNS,DISABLED_PATTERNS} from './signal_policy.mjs';
import {describeScanFunnel} from './scan_diagnostics.mjs';
import {binancePerpetualMarkets} from './markets.mjs';
import {officialMarketLinks,telegramMessage} from './links.mjs';
import {VolumeProfileCollector} from './profile_collector.mjs';
import {planVolumeTargets} from './volume_targets.mjs';
import {finalTelegramMatch} from './telegram_final.mjs';
import {createTelegramNetworkRecovery,postTelegramIPv4} from './telegram_transport.mjs';
import {translateNewsArticles,googleTranslate,googleTranslateStatus,createOpenAINewsTranslator} from './news_translation.mjs';
import {buildMarketCommentary} from './market_commentary.mjs';
import {appendDominanceHistory,buildMarketDominanceReport,fetchGlobalDominance,computeDominanceDeltas,captureDominanceAnchorPrices,projectLiveDominance,mergeLiveTickers,computeLiveRatios} from './market_dominance.mjs';
import {MarketRatioReader,appendDominanceCandle,seedDominanceCandles,buildDominanceCard,buildMarketRatiosReport,marketRatiosSummary} from './market_ratios.mjs';
import {AdpWatch} from './adp_release.mjs';
import {MarketEventWatch} from './market_events.mjs';
import {activeAdpEvent,fetchChipNotices,buildEconomicCalendarReport,fetchEconomicCalendar,isReleaseWatchWindow,findNewlyReleasedEvents} from './economic_calendar.mjs';
import {fetchAndAdviseSymbol,formatTradeAdviceTelegram} from './trade_advisor.mjs';
import {ExternalSignalInbox,parseExternalSignalText,verifyWebhookSecret,formatExternalSignalNotice,formatExternalSignalTelegram} from './external_signal_inbox.mjs';
import {TelegramChannelWatcher,parseChannelHandles,formatChannelAlertNotice,formatChannelAlertTelegram,channelPostPrefill} from './telegram_channel_watch.mjs';
import {PublicReadBudget,budgetedPublicRead,countedReads} from './public_read_budget.mjs';
import {BinanceKlineStream,KlineCache,klineStreamEnabled,closedCandlesFirst} from './kline_stream.mjs';
import {scheduleAligned,scheduleOnTheMinute,alignedScheduleEnabled,telegramPriorityEnabled,TelegramPriorityQueue,TELEGRAM_PRIORITY,BarLatencyLog} from './alert_timing.mjs';
import {FEEDS,prepareNews,shouldNotifyArticle} from './news.mjs';
import {VenueQuoteService,parseVenueSymbols} from './venue_service.mjs';
import {GateTradeClient} from './live_clients.mjs';
import {selectExecutionVenue,venueSizingInputs,venueCosts,venueOrderQuantity,parsePaperVenues} from './venue_execution.mjs';
import {PaperEngine,paperCSV,signalKey,nextSizeScale,planWithQuantity,leverageForScore,evenPositions} from './paper.mjs';
import {paperEngineHealth} from './paper_health.mjs';
import {detectScalpReversal,buildScalpPlan,MoveTracker,SCALP_DEFAULTS,SCALP_TIMEFRAMES,isScalpStrategy,fourHourTrend,trendAllows} from './scalp_reversal.mjs';
import {planZoneDca,DCA_DEFAULTS,DCA_DEEP_PROFILE,clampMaxAdds,clampZoneDays,dcaZoneDaysFor,HOURLY_MAX_ADDS_DEFAULT} from './dca_plan.mjs';
import {windowsPaperNotify} from './windows_paper_notify.mjs';
import {startKeepAwake} from './windows_keep_awake.mjs';
import {paperTelegramText} from './paper_telegram.mjs';
import {tagOrigins} from './venue_positions.mjs';
import {AccountAlerts} from './account_alerts.mjs';
import {gateFlatTrades} from './gate_flat_alert.mjs';
import {gatePositionRows,tagGateOrigins,gateSummaryFigures,gateTickerMarks,splitWeakShare} from './gate_position_actions.mjs';
import {GateTickerStream,gateTickerStreamEnabled,summaryMarks} from './gate_ticker_stream.mjs';
import {GateStreamAlerts} from './gate_stream_watch.mjs';
import {GateKlineStream,gateKlineStreamEnabled,GATE_KLINE_STREAM_DEFAULTS} from './gate_kline_stream.mjs';
import {GateManualSwitch,gateTickerRows,lookupGateTradeSymbol,listGateOrdersForPanel,executeGateManualOrder,cancelGateOrder,gateManualMaxMarginUSD} from './gate_manual_trade.mjs';
const GATE_MANUAL_MAX_MARGIN_USD=gateManualMaxMarginUSD();
import {runBingxRetire,bingxRetireSummary} from './bingx_retire.mjs';
import {scalpLiveRearmOnBoot} from './real_safety.mjs';
import {whaleThresholds,WHALE_CVD_DEFAULTS} from './whale_cvd.mjs';
import {WhaleTradeStore,buildWhaleZones,whaleZonesPayload,whaleZoneLookbackMs,WHALE_ZONE_DEFAULTS} from './whale_zones.mjs';
import {atrPct as ladderAtrPct} from './scalp_ladder.mjs';
import {fetchOrderflow,fetchOrderflowWithFirechart,normalizeOrderflowSymbol,scanOrderflowAnomalies,ORDERFLOW_RADAR_DEFAULTS} from './orderflow.mjs';
import {configureFirechartPersistence,FIRECHART_RANGES} from './firechart.mjs';
import {LiqSnapshotBook,liqHeatmapFromOrderflow,LIQ_HEATMAP_INTERVALS,LIQ_HEATMAP_DEFAULTS} from './liq_heatmap.mjs';
import {resolveLiqHeatmapRange} from './public/liq_heatmap_ranges.js';
import {CvdSrAlertMonitor,scanCvdSrMatrix} from './cvd_sr.mjs';
import {LiqAlertMonitor,parseLiqAlertConfig,liqDistributionFor} from './liq_alerts.mjs';
import {DomAlertMonitor,parseDomAlertConfig} from './dom_alerts.mjs';
import {LeadAlertMonitor,parseLeadAlertConfig} from './lead_alerts.mjs';
import {SweepDivAlertMonitor,SWEEP_DIV_DEFAULT_SYMBOLS} from './sweep_div_alerts.mjs';
import {OnchainWhaleMonitor} from './onchain_whale.mjs';
import {fetchCrimeCatalyst} from './crime_catalyst.mjs';
import {HyperliquidBookTracker,HL_BOOK_DEFAULTS} from './hyperliquid_book.mjs';
import {fetchBtcFundingByExchange} from './btc_funding.mjs';
import {ladderReplayConfig} from './daily_backtest.mjs';
import {LongBacktestJob} from './long_backtest.mjs';
import {LongStudyJob,studyStillPending} from './long_study.mjs';
import {GateHistoryJob,slotWatchExpired,gateReader} from './gate_history.mjs';
import {OnceStudyJob} from './once_study.mjs';
import {SETTLE_OUTPUTS,SETTLE_STUDY_VERSION} from './settle_study.mjs';
import {MARK_OUTPUTS,MARK_STUDY_VERSION} from './mark_study.mjs';
import {SCALP_OUTPUTS,SCALP_STUDY_VERSION} from './scalp_study.mjs';
import {FILL_OUTPUTS,FILL_STUDY_VERSION} from './fill_study.mjs';
import {STATS_OUTPUTS,STATS_STUDY_VERSION} from './stats_study.mjs';
import {LISTING_OUTPUTS,LISTING_STUDY_VERSION} from './listing_study.mjs';
import {SettleWatch} from './gate_settle_watch.mjs';
import {gateRiskReplay,eligibleGateSignals} from './gate_risk_replay.mjs';
import {GatePaperAccount,GATE_PAPER_ACCOUNT_REASONS,GATE_PAPER_COMBO_DEFAULT,fetchKrwPerUsd} from './gate_paper.mjs';
import {TRIAL_FILE,GateStrategyTrial,SevenFeed} from './gate_strategy_trial.mjs';
import {PAIR_FILE,GateSlotPair} from './gate_slot_pair.mjs';
import {GateFlowStudy,activeMovers} from './gate_flow_study.mjs';
import {GateEntryQuality,lossWindows} from './gate_entry_quality.mjs';
import {GateUniverseShadow} from './gate_universe_shadow.mjs';
import {BtcFollowPaper,btcFollowPaperConfig} from './btc_follow_paper.mjs';
import {GateNetPaper} from './gate_net_paper.mjs';
import {GateListingPaper} from './gate_listing_paper.mjs';
import {GateDeepPaper,gateDeepMarket} from './gate_deep_paper.mjs';
import {GateScoreFeed,patientBinance} from './gate_score_feed.mjs';
import {GateScorePaper} from './gate_score_paper.mjs';
import {GateRankFeed,gatePublicReader} from './gate_rank_feed.mjs';
import {GateRankPaper} from './gate_rank_paper.mjs';
import {GateCrowdPaper,crowdStatsReader} from './gate_crowd_paper.mjs';
import {CROWD_BAR,CROWD_DAY,CROWD_RULES} from './gate_crowd.mjs';
import {GateNetLive} from './gate_net_live.mjs';
import {NET_BAR,netBarOf} from './gate_net.mjs';
import {GateWeakLive} from './gate_weak_live.mjs';
import {WEAK_BAR} from './gate_weak.mjs';
import {GATE_UNIVERSE_SHADOW_FILE,shadowRules} from './gate_universe_shadow.mjs';
import {GateMarketData} from './gateio_market.mjs';
import {MemoryMonitor,approxJsonBytes,sweepExpiredEntries} from './memory_monitor.mjs';
import {FaultGuard} from './fault_guard.mjs';
import {displaySymbol} from './public/symbol_display.js';
import {selectVenueOnlyCoins,venueVolumes,parseMarketCaps,screenByMarketCap,marketCapFor} from './venue_charts.mjs';
import {prepareData,readStore,atomicWriteStore,backupStore,acquireDataLock,recordHost,findConflictCopies} from './persistence.mjs';

// Resolve optional research code before starting any timers. A missing study
// bundle can disable this observer but cannot prevent the account server boot.
const reversalModule=await import('./gate_reversal_paper.mjs').catch(()=>null);
const reversalAuditModule=await import('./gate_reversal_audit.mjs').catch(()=>null);
const uptrendModule=await import('./gate_uptrend.mjs').catch(()=>null);
const __dirname=path.dirname(fileURLToPath(import.meta.url));
// A background job that fails is written down and does not end the server, and the real account's runners with it.
const faults=new FaultGuard().install();
const appPackage=JSON.parse(fs.readFileSync(path.join(__dirname,'package.json'),'utf8'));
const appVersion={version:appPackage.version,displayVersion:headDisplayVersionSync(__dirname)||displayVersionOf(appPackage)};
const storage=prepareData(__dirname);
configureFirechartPersistence(storage.dir);
const hlBookTracker=new HyperliquidBookTracker({dir:storage.dir});
if(process.env.HL_BOOK_COLLECT!=='off'&&process.env.NODE_ENV!=='test'){
 void hlBookTracker.tick().catch(()=>{});
 setInterval(()=>{void hlBookTracker.tick().catch(()=>{})},HL_BOOK_DEFAULTS.pollMs).unref?.();
}
// 추정 청산 히트맵 snapshots (display only; per symbol/interval ring buffer + file-size cap, liq_heatmap.mjs).
const liqSnapshotBook=new LiqSnapshotBook({directory:storage.dir,log:(...a)=>console.warn(...a)});
const releaseDataLock=acquireDataLock(storage.dir);
// Heartbeat so a second PC sharing this data folder (OneDrive etc.) sees the server is running.
setInterval(()=>releaseDataLock.heartbeat?.(),30000).unref?.();
process.on('exit',releaseDataLock);
// Which PCs have used this record folder (proves OneDrive is syncing between them) and any
// conflict copies OneDrive made when both wrote while out of sync.
const sharedCheck={hosts:recordHost(storage.dir),conflicts:findConflictCopies(storage.dir),checkedAt:Date.now()};
setInterval(()=>{sharedCheck.conflicts=findConflictCopies(storage.dir);sharedCheck.checkedAt=Date.now()},10*60000).unref?.();
const envfile=storage.envPath;
if(fs.existsSync(envfile))for(const line of fs.readFileSync(envfile,'utf8').split(/\r?\n/)){
 const match=line.match(/^\s*([A-Z][A-Z_0-9]*)\s*=\s*(.*)\s*$/);
 // The greedy value group keeps trailing blanks (e.g. "HOST=127.0.0.1 " from a
 // text editor). Trim first so the value is not silently different from what was typed.
 if(match&&!process.env[match[1]])process.env[match[1]]=match[2].trim().replace(/^['"]|['"]$/g,'');
}
configureSignalScorePolicy(process.env);
const CONFIG={
 port:Number(process.env.PORT||3000),host:process.env.HOST||'127.0.0.1',
 scanMs:Math.max(30000,Number(process.env.SCAN_INTERVAL_MS||60000)),
 rotatingBatch:Math.max(5,Math.min(100,Number(process.env.SCAN_ROTATING_BATCH||18))),
 hotBatch:Math.max(5,Math.min(80,Number(process.env.SCAN_HOT_BATCH||12))),
 quoteVolume:Math.max(0,Number(process.env.MIN_DAILY_VOLUME_USDT||5000000)),
 tgToken:process.env.TELEGRAM_BOT_TOKEN||'',tgChat:process.env.TELEGRAM_CHAT_ID||'',tgScannerChat:(process.env.TELEGRAM_SCANNER_CHAT_ID||'').trim(),
 tgCvdToken:(process.env.TELEGRAM_CVD_BOT_TOKEN||'').trim(),tgCvdChat:(process.env.TELEGRAM_CVD_CHAT_ID||'').trim(),
 tgPosToken:(process.env.TELEGRAM_POS_BOT_TOKEN||'').trim(),tgPosChat:(process.env.TELEGRAM_POS_CHAT_ID||'').trim(),
 tgWeakToken:(process.env.TELEGRAM_WEAK_BOT_TOKEN||'').trim(),tgWeakChat:(process.env.TELEGRAM_WEAK_CHAT_ID||'').trim(),
 tgSweepToken:(process.env.TELEGRAM_SWEEP_BOT_TOKEN||'').trim(),tgSweepChat:(process.env.TELEGRAM_SWEEP_CHAT_ID||'').trim(),
 onchainMonitor:/^(on|true|1|yes)$/i.test(String(process.env.ONCHAIN_MONITOR||'').trim()),
 onchainEtherscanKey:(process.env.ETHERSCAN_API_KEY||'').trim(),
 onchainHeliusKey:(process.env.HELIUS_API_KEY||'').trim(),
 onchainMinUSD:Math.max(1000,Number(process.env.ONCHAIN_MIN_USD)||100000),
 onchainPollSec:Math.max(30,Math.min(3600,Number(process.env.ONCHAIN_POLL_SEC)||180)),
 // Only coins Gate.io lists (ONCHAIN_ONLY_LISTED=off: any coin; the old ONCHAIN_ONLY_BINGX line is still read).
 onchainOnlyListed:!['off','false','0','no'].includes(String(process.env.ONCHAIN_ONLY_LISTED??process.env.ONCHAIN_ONLY_BINGX??'on').trim().toLowerCase()),
 onchainTelegramAlerts:/^(on|true|1|yes)$/i.test(String(process.env.ONCHAIN_TELEGRAM_ALERTS||'').trim()),
 testnetAlerts:/^(on|true|1|yes)$/i.test(String(process.env.TESTNET_ALERTS||'').trim()),
 tgOnchainToken:(process.env.ONCHAIN_TELEGRAM_BOT_TOKEN||process.env.TELEGRAM_ONCHAIN_BOT_TOKEN||'').trim(),tgOnchainChat:(process.env.ONCHAIN_TELEGRAM_CHAT_ID||process.env.TELEGRAM_ONCHAIN_CHAT_ID||'').trim(),
 tgCrimeToken:(process.env.CRIME_RADAR_TELEGRAM_BOT_TOKEN||process.env.TELEGRAM_CRIME_BOT_TOKEN||'').trim(),tgCrimeChat:(process.env.CRIME_RADAR_TELEGRAM_CHAT_ID||process.env.TELEGRAM_CRIME_CHAT_ID||'').trim(),
 crimeRadarAlerts:process.env.CRIME_RADAR_ALERTS!==undefined?/^(on|true|1|yes)$/i.test(String(process.env.CRIME_RADAR_ALERTS||'').trim()):Boolean((process.env.CRIME_RADAR_TELEGRAM_BOT_TOKEN||process.env.TELEGRAM_CRIME_BOT_TOKEN||'').trim()),
 crimeRadarMinScore:Math.max(50,Math.min(95,Number(process.env.CRIME_RADAR_MIN_SCORE)||75)),
 crimeRadarPollSec:Math.max(180,Math.min(3600,Number(process.env.CRIME_RADAR_POLL_SEC)||900)),
 crimeRadarAutoExit:!['off','false','0','no'].includes(String(process.env.CRIME_RADAR_AUTO_EXIT||'on').trim().toLowerCase()),
 // Live auto-entry on crime-radar HIGH_ALERT is OFF by default (user 2026-12-06 05:37 "크라임 자동 매매 ... 정지시켜줘"); CRIME_RADAR_AUTO_ENTRY=on re-enables. Auto-exit of already-open positions stays on.
 crimeRadarAutoEntry:!['off','false','0','no'].includes(String(process.env.CRIME_RADAR_AUTO_ENTRY||'off').trim().toLowerCase()),
 crimeRadarEntryMinUSD:Math.max(10,Number(process.env.CRIME_RADAR_ENTRY_MIN_USD)||200),
 crimeRadarEntryMaxUSD:Math.max(10,Number(process.env.CRIME_RADAR_ENTRY_MAX_USD)||300),
 crimeRadarEntryMinLev:Math.max(1,Math.min(20,Math.round(Number(process.env.CRIME_RADAR_ENTRY_MIN_LEV)||2))),
 crimeRadarEntryMaxLev:Math.max(1,Math.min(20,Math.round(Number(process.env.CRIME_RADAR_ENTRY_MAX_LEV)||3))),
 crimeRadarMaxOpen:Math.max(1,Math.min(10,Math.round(Number(process.env.CRIME_RADAR_MAX_OPEN)||3))),
 crimeRadarEntrySlPct:process.env.CRIME_RADAR_ENTRY_SL_PCT!==undefined?Math.max(0,Math.min(50,Number(process.env.CRIME_RADAR_ENTRY_SL_PCT)||0)):12,
 crimeRadarAllowListing:/^(on|true|1|yes)$/i.test(String(process.env.CRIME_RADAR_ALLOW_LISTING_ENTRY||'').trim()),
 sweepDivAlerts:!['off','false','0','no'].includes(String(process.env.SWEEP_DIV_ALERTS||'on').trim().toLowerCase()),
 sweepDivSymbols:(process.env.SWEEP_DIV_SYMBOLS||'').split(',').map(s=>s.trim().toUpperCase()).filter(s=>/^[A-Z0-9]{4,25}$/.test(s)),
 // Paper entries / closes to Telegram (opt-in on the paper page; needs the bot token and chat ID above).
 paperTelegram:process.env.PAPER_TELEGRAM==='true'?true:process.env.PAPER_TELEGRAM==='false'?false:null,
 // Automatic paper trading (new paper positions, 1/5/15m scalps, paper notices) is OFF by default since
 // live/testnet orders are the main path (user, 2026-11-12). PAPER_TRADING=on brings it back.
 // Off, stored paper records stay untouched in store.json.
 paperTrading:/^(on|true|1|yes)$/i.test(String(process.env.PAPER_TRADING||'').trim()),
 newsMs:Math.max(60000,Number(process.env.NEWS_POLL_MS||90000)),
 maxRiskUSD:Number(process.env.PAPER_MAX_RISK_USD||6),
 // Paper positions open at once (1-10). Each new one is half the size of the newest open one.
 // Even maximum, split half long / half short (PAPER_MAX_POSITIONS 2-10, default 6: 3 long + 3 short).
 paperMaxPositions:evenPositions(process.env.PAPER_MAX_POSITIONS,6),
 // Paper fills use these venues' quotes and contract rules (best entry wins). Binance = chart only.
 // Gate.io only since BingX was retired (2026-12-16).
 paperVenues:parsePaperVenues(process.env.PAPER_VENUES??'GATEIO'),
 // Venue book refresh for paper records.
 venueRefreshMs:Math.max(1000,Math.min(60000,Number(process.env.PAPER_VENUE_REFRESH_MS)||4000)),
 // HVN_THEN_R (default): volume-profile targets, open air beyond them filled in whole R steps. HVN_ONLY: strict.
 targetMode:process.env.TARGET_MODE==='HVN_ONLY'?'HVN_ONLY':'HVN_THEN_R',
 // Skip a trade when the zone before TP1 holds at least this share of the POC volume.
 // 1 = only the POC itself blocks. Backtest (60 days, 6 symbols): 0.5 blocked profitable trades
 // in both halves of the period (+$41 -> +$100 at 1.0), so the default is 1.
 targetObstacleFraction:Math.max(.1,Math.min(1,Number(process.env.TARGET_OBSTACLE_FRACTION)||1)),
 // 5m reversal scalp mode: paper trading only, never routed to live orders.
 scalpMode:String(process.env.SCALP_MODE||'ON').toUpperCase()!=='OFF',
 scalpMinMovePct:Math.max(1,Math.min(20,Number(process.env.SCALP_MIN_MOVE_PCT)||SCALP_DEFAULTS.minMovePct)),
 scalpIntervalMs:60000,scalpMaxChecks:6,
 // Scalp timeframes checked (SCALP_INTERVALS, any of 1m,5m,15m; default all three).
 scalpIntervals:(()=>{const v=String(process.env.SCALP_INTERVALS||'1m,5m,15m').split(',').map(x=>x.trim().toLowerCase()).filter(x=>x in SCALP_TIMEFRAMES);return v.length?[...new Set(v)]:['1m','5m','15m']})(),
 // 180-day backtest: counter-4H-trend reversals lost most (-$275 -> -$41 with this filter).
 scalpTrendFilter:String(process.env.SCALP_TREND_FILTER||'ON').toUpperCase()!=='OFF',
 // Zone scale-in for scalp paper trades: 1,1,2,4,... units on volume zones, cross margin.
 dcaMode:String(process.env.DCA_MODE||'ON').toUpperCase()!=='OFF',
 paperBalanceUSD:Math.max(10,Math.min(10000000,Number(process.env.PAPER_BALANCE_USD)||400)),
 // 1H paper positions are split buys: adds at volume zones, stop beyond the last add (STOP_ZONE_ADDS=false: pattern stop, no adds).
 stopZoneAdds:process.env.STOP_ZONE_ADDS!=='false',
 dcaLeverage:Math.max(10,Math.min(30,Math.round(Number(process.env.DCA_LEVERAGE)||DCA_DEFAULTS.leverage))),
 dcaUnitPct:Math.max(.01,Math.min(10,Number(process.env.DCA_UNIT_PCT)||DCA_DEFAULTS.unitPct)),
 dcaMaxLossPct:Math.max(1,Math.min(95,Number(process.env.DCA_MAX_LOSS_PCT)||DCA_DEFAULTS.maxLossPct)),
 // Adds per scale-in plan: 5-10 (default 10). Zones come from the 3-day profile plus a
 // deeper 15m profile over DCA_ZONE_DAYS (3-15, default 14) so 5+ adds have zones to sit on.
 dcaMaxAdds:clampMaxAdds(process.env.DCA_MAX_ADDS),hourlyMaxAdds:clampMaxAdds(process.env.HOURLY_MAX_ADDS,HOURLY_MAX_ADDS_DEFAULT),dcaZoneDays:clampZoneDays(process.env.DCA_ZONE_DAYS),
 translationURL:process.env.NEWS_TRANSLATION_URL||'',
 // Korean translation of English news. An OpenAI key selects contextual AI translation.
 newsTranslation:!/^(off|0|false|no)$/i.test(String(process.env.NEWS_TRANSLATION||'on').trim()),
 updateManifestURL:process.env.UPDATE_MANIFEST_URL||'',autoUpdate:process.env.AUTO_UPDATE!=='false',
 // Coins on Gate.io that Binance does not list: charts come from Gate.io itself.
 // Paper only (never live). Every coin of similar size or larger is included: market cap at least
 // VENUE_ONLY_REFERENCE_RATIO (0.5) x the smaller market cap of VENUE_ONLY_REFERENCE (AKEUSDT,JCTUSDT:
 // examples of the size wanted), and 24h volume at least VENUE_ONLY_MIN_VOLUME_USDT (1M$). VENUE_ONLY_COINS=false turns it off.
 venueOnly:{enabled:process.env.VENUE_ONLY_COINS!=='false',
  minVolume:Number.isFinite(Number(process.env.VENUE_ONLY_MIN_VOLUME_USDT))&&process.env.VENUE_ONLY_MIN_VOLUME_USDT!==''&&process.env.VENUE_ONLY_MIN_VOLUME_USDT!=null?Number(process.env.VENUE_ONLY_MIN_VOLUME_USDT):null,
  // Market cap screen (CoinGecko top VENUE_ONLY_MCAP_PAGES x 250 coins, refreshed every 6 h):
  // drop coins under VENUE_ONLY_MIN_MARKET_CAP_USD (10M$) or not found, or whose 24h perp volume
  // is more than VENUE_ONLY_MAX_VOLUME_TO_MCAP (5) times their market cap.
  minMarketCap:Math.max(0,Number(process.env.VENUE_ONLY_MIN_MARKET_CAP_USD??1e7)||0),maxVolumeToCap:Math.max(.1,Number(process.env.VENUE_ONLY_MAX_VOLUME_TO_MCAP)||5),
  mcapPages:Math.max(1,Math.min(20,Math.round(Number(process.env.VENUE_ONLY_MCAP_PAGES)||8))),
  referenceRatio:Math.max(.05,Math.min(1,Number(process.env.VENUE_ONLY_REFERENCE_RATIO)||.5)),
  references:String(process.env.VENUE_ONLY_REFERENCE||'AKEUSDT,JCTUSDT').split(',').map(x=>x.trim().toUpperCase()).filter(x=>/^[A-Z0-9]{1,20}USDT$/.test(x)),
  batch:Math.max(1,Math.min(20,Math.round(Number(process.env.VENUE_ONLY_BATCH)||6))),startDelayMs:Math.max(200,Number(process.env.VENUE_ONLY_START_MS)||20000),intervalMs:Math.max(1000,Number(process.env.VENUE_ONLY_INTERVAL_MS)||60000),max:Math.max(1,Math.min(1000,Math.round(Number(process.env.VENUE_ONLY_MAX)||1000)))},
 limits:{maxSpreadBps:20,
  // 180-day / 12-symbol backtest: the range breakout (LONG) plus two short set-ups from the
  // user's video lessons (trendline break, 5/20 dead cross) were the profitable ones.
  // SIGNAL_PATTERNS=ALL trades every pattern; or a comma list of pattern names.
  allowedPatterns:(()=>{const v=String(process.env.SIGNAL_PATTERNS??'').trim();if(v.toUpperCase()==='ALL')return null;
   return v?v.split(',').map(x=>x.trim()).filter(x=>x&&!DISABLED_PATTERNS.includes(x)):[...DEFAULT_TRADE_PATTERNS]})(),
  // LONG only while BTC's 4H trend is up (signal_policy btcLongBlocked). BTC_LONG_FILTER=off disables.
  btcLongFilter:String(process.env.BTC_LONG_FILTER??'').trim().toLowerCase()==='off'?'off':'up'}
};
// LAN mode is opt-in. A fresh access password is generated on each start unless
// MOBILE_ACCESS_PASSWORD is explicitly set. Local localhost requests need no login.
const lanMode=!['127.0.0.1','::1','localhost'].includes(CONFIG.host);
const lanPassword=lanMode?(process.env.MOBILE_ACCESS_PASSWORD||randomBytes(16).toString('hex')):'';
const proxyPassword=process.env.MOBILE_ACCESS_PASSWORD||'';
const allowedTailscaleUsers=new Set(String(process.env.ALLOWED_TAILSCALE_USERS||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean));
const authLimiter=createAuthRateLimiter();
const safeTokenEqual=(a,b)=>{const ba=Buffer.from(String(a||'')),bb=Buffer.from(String(b||''));return ba.length>0&&ba.length===bb.length&&timingSafeEqual(ba,bb)};
// Loopback peers skip the password, so every request is first checked for a
// foreign Host name (DNS rebinding) and for cross-site browser origins.
const allowedHosts=allowedHostNames();
const dataPath=storage.storePath;
const SCALP_LIVE_EXEC=scalpLiveExecConfig(process.env,{v8Entries:true});
let persisted={watchlist:['BTCUSDT','ETHUSDT','SOLUSDT'],seen:{},alerts:[],newsSeen:{},journal:[],tradfiSeen:{}};
const historical=readStore(dataPath);
if(historical)persisted={...persisted,...historical};
// Atomic writes protect the latest persisted simulation from a partial save.
const storageHealth={healthy:true,lastSavedAt:0,error:''};
let committed=structuredClone(persisted),paperRef=null;
function save(candidate=persisted){
 try{
  atomicWriteStore(dataPath,candidate);
  committed=structuredClone(candidate);persisted=candidate;
  if(paperRef&&candidate.paper&&paperRef.store!==candidate.paper)paperRef.store=candidate.paper;
  Object.assign(storageHealth,{healthy:true,lastSavedAt:Date.now(),error:''});
 }catch(e){
  persisted=structuredClone(committed);
  if(paperRef&&persisted.paper)paperRef.store=persisted.paper;
  Object.assign(storageHealth,{healthy:false,error:'기록 저장 실패. 디스크 공간·권한을 확인하세요.'});
  console.error('[CRITICAL STORE ERROR]',e.message);
  const error=Error(storageHealth.error);error.code='STORE_WRITE_FAILED';throw error;
 }
}
// Each launch creates a restorable snapshot before the running server modifies records.
try{backupStore(dataPath)}catch(e){console.error('[BACKUP ERROR]',e.message);throw e}
setInterval(()=>{try{backupStore(dataPath)}catch(e){console.warn('[BACKUP]',e.message)}},24*3600000).unref?.();
persisted.newsSeen ||= {};persisted.tradfiSeen ||= {};persisted.seen ||= {};persisted.journal=Array.isArray(persisted.journal)?persisted.journal:[];
persisted.paper ||= {pending:[],open:[],closed:[],skipped:[],seen:{}};
persisted.paperNotify ||= {enabled:true,history:[]};
persisted.paperNotify.enabled = persisted.paperNotify.enabled!==false;
if(!Array.isArray(persisted.paperNotify.history))persisted.paperNotify.history=[];
// Paper entries/closes on Telegram are opt-in (button on the paper page); PAPER_TELEGRAM=true/false forces it.
persisted.paperNotify.telegram=persisted.paperNotify.telegram===true;
// Server-side notification switches (알림 설정 page). Missing keys keep today's behaviour.
if(!persisted.notifySettings||typeof persisted.notifySettings!=='object'||Array.isArray(persisted.notifySettings))persisted.notifySettings={};
// Scanner (final-signal) Telegram alerts are off by default since the scanner page was removed;
// the one-time switch below turns them off once on existing installs, and the toggle still works.
if(persisted.notifySettings.scannerAlertsOffV1!==true){persisted.notifySettings.telegramSignals=false;persisted.notifySettings.scannerAlertsOffV1=true}
persisted.notifySettings.telegramSignals=persisted.notifySettings.telegramSignals===true;
function notificationSettings(){return {paperTrading:CONFIG.paperTrading,telegramSignals:persisted.notifySettings.telegramSignals,telegramLive:persisted.notifySettings.telegramLive!==false,telegramPaper:paperTelegramOn(),windowsPaper:persisted.paperNotify.enabled===true,
 telegramConfigured:Boolean(CONFIG.tgToken&&CONFIG.tgChat),telegramPaperForced:CONFIG.paperTelegram!==null,windowsSupported:process.platform==='win32'}}
const paperTelegramOn=()=>CONFIG.paperTelegram===true||CONFIG.paperTelegram===null&&persisted.paperNotify.telegram===true;
// Create the first shared store file even if no trading event occurs yet.
save();
const state={ws:'offline',rest:'connecting',lastMarketListings:0,executionRefreshAt:0,blockedSignals:0,lastBlockReason:'',binancePerps:0,lastMarket:0,lastScan:0,scannedSinceBoot:0,cycleScanned:0,cycle:0,
 activeSymbols:[],activeSet:new Set(),venueOnly:new Map(),venueOnlySet:new Set(),venueOnlyInfo:{at:0,threshold:null,thresholdSource:null,count:0,error:''},marketCaps:{caps:null,at:0,error:''},venueOnlyCursor:0,researchSymbols:[],researchSet:new Set(),researchRanked:[],scanMode:'waiting',lastValidatedAt:0,ranked:[],quotes:new Map(),analyses:new Map(),scanCursor:0,scanActive:false,error:'',clients:new Set(),recentSignals:[],
 liveWS:'offline',liveWatched:0,lastLiveTrigger:0,livePending:0,liveAnalyzed:0,
 lastTickerAt:0,lastTickerCount:0,lastLiveDataAt:0,lastLiveCandleClose:0,liveSubscribeAcks:0,liveSubscribeErrors:0,liveLastError:'',lastScanAttempt:0,scanStartedAt:0,scanFailedAt:0,marketRetryCount:0,marketError:'',marketLastRetry:0,news:[],newsStatus:'connecting',newsChecked:0,newsSources:[],newsError:'',update:{state:'unconfigured',lastCheck:0,message:'업데이트 서버 미설정'},scanSuccess:0,scanFailed:0,lastScanFailures:[],lastScanSuccessAt:0};
const apiCache=new Map();
const publicReadBudget=new PublicReadBudget();
// 알림 지연 개선 (user 2026-12-06 16:43 KST "전부 알림이 늦게 와 … 4시 42분 00초에 갱신되어야하는데 거의 4시 42분 50초?", 16:44
// "진행해줘"; kline_stream.mjs, alert_timing.mjs): closed candles from Binance's public kline WebSocket go into a cache the
// readers try first (REST when it is missing, stale, has a gap or failed verification); periodic candle jobs run on the
// clock grid; trade-fill Telegram messages go first. Data path and timing only: no score, entry, exit, order, sizing or
// threshold changes. KLINE_STREAM=off / ALIGNED_SCHEDULE=off / TELEGRAM_PRIORITY=off: each part as before.
const KLINE_STREAM_ON=klineStreamEnabled(process.env),ALIGNED_SCHEDULE=alignedScheduleEnabled(process.env);
// The Gate.io scalp decides on Gate.io 5m candles. The Binance cache stands in for them only when this is set to
// BINANCE_WS (a data-source change: review and approval first); by default it only orders the scan.
const SCALP_KLINE_SOURCE=String(process.env.SCALP_KLINE_SOURCE||'GATE_REST').trim().toUpperCase()==='BINANCE_WS'?'BINANCE_WS':'GATE_REST';
const klineCache=new KlineCache(),barLatency=new BarLatencyLog();
const klineStream=new BinanceKlineStream({cache:klineCache,enabled:KLINE_STREAM_ON,
 intervals:[...new Set(['5m',...(CONFIG.scalpMode&&CONFIG.paperTrading?CONFIG.scalpIntervals:[])])],log:(...a)=>console.warn(...a),
 // Verification: one REST re-read (weight 1, shared public budget) per interval and close, compared field by field.
 verify:(symbol,interval,openTime)=>budgetedPublicRead(`/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&startTime=${openTime}&limit=1`,{budget:publicReadBudget,timeoutMs:5000})});
// One send lane per bot + chat (alert_timing.mjs): the ~1.05 s spacing of the trade alerts now holds for every message of
// that chat, and trade fills (payload._priority = TELEGRAM_PRIORITY.TRADE) go before queued information messages.
// TELEGRAM_PRIORITY=off: no lane, as before. Lane keys hold a number per bot, never the token.
const telegramQueue=telegramPriorityEnabled(process.env)?new TelegramPriorityQueue({gapMs:1050}):null;
const telegramBotIds=new Map();
const telegramLane=(token,chat)=>{let id=telegramBotIds.get(token);if(id==null){id=telegramBotIds.size+1;telegramBotIds.set(token,id)}return id+'|'+String(chat??'')};
// Every event of the trade ledgers goes in the trade lane, so one
// position's messages keep their order (FIFO within a priority): by type name, the signal strategy's entry notice
// PROTECTED, the copy's CUT_PENDING and the safety notices KILL_SWITCH / DAILY_LOSS_LIMIT / CANCEL_FAILED were information
// messages while the exits that follow them (SETTLED, PARTIAL_EXIT, CLOSED, ...) were trade messages and could be sent
let rawMarketTickers=[];
let marketStatsReceivedAt=0,marketStatsPending=null;
const profiles=new VolumeProfileCollector({request:url=>binance(url,0)});
const deepZoneProfile=DCA_DEEP_PROFILE(CONFIG.dcaZoneDays);
const deepProfiles=new VolumeProfileCollector({request:url=>binance(url,0),candles:deepZoneProfile.candles,profileOptions:{minCandles:deepZoneProfile.minCandles,targetBins:deepZoneProfile.targetBins,hvnMinFractionOfPoc:deepZoneProfile.hvnMinFractionOfPoc}});
// Fallback zone windows for 1H split buys: when the 15m zones give no add that fits, the next
// timeframe is tried (1h over 30 days, then 4h over 90 days). Fetched only when needed.
const ZONE_FALLBACKS=[{interval:'1h',candles:720,label:'1시간봉 30일'},{interval:'4h',candles:540,label:'4시간봉 90일'}];
const zoneFallbackOptions={minCandles:96,targetBins:240,hvnMinFractionOfPoc:.05};
const binanceZoneFallbacks=ZONE_FALLBACKS.map(f=>({...f,collector:new VolumeProfileCollector({request:url=>binance(url,0),interval:f.interval,candles:f.candles,profileOptions:zoneFallbackOptions})}));
const structureBySymbol=new Map();
const historyBySymbol=new Map();
function recentStructures(){return [...structureBySymbol.values()].flat().filter(x=>Date.now()-x.observedAt<2*3600000).sort((a,b)=>b.observedAt-a.observedAt).slice(0,100)}
function recentHistory(){return [...historyBySymbol.values()].flat().filter(x=>Date.now()-x.confirmedAt<24*3600000).sort((a,b)=>b.confirmedAt-a.confirmedAt).slice(0,100)}
const MIME={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.ico':'image/x-icon','.json':'application/json; charset=utf-8'};
function response(res,status,body,extraHeaders={}){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...SECURITY_HEADERS,...extraHeaders});res.end(JSON.stringify(body))}
function dropSseClient(client){
 if(!state.clients.delete(client))return;
 try{client._sseCleanup?.()}catch{}
 try{if(!client.destroyed)client.destroy()}catch{}
}
function send(event,obj){const msg=`event: ${event}\ndata: ${JSON.stringify(obj)}\n\n`;for(const client of [...state.clients]){if(client.destroyed||client.writableEnded||client.writableLength>512_000){dropSseClient(client);continue}try{client.write(msg)}catch{dropSseClient(client)}}}
function emitPaperNotice(event,{test=false}={}){
  const item={...event,id:randomUUID(),recordedAt:Date.now(),test};
  const pref=persisted.paperNotify;
  if(!test){pref.history.unshift(item);pref.history=pref.history.slice(0,100);save();send('paper-event',item)}
  const delivery=pref.enabled?windowsPaperNotify(event,{onResult:result=>{
    pref.lastDelivery={...result,at:Date.now(),test,type:event.type,symbol:event.symbol};
    if(!result.ok)console.warn('[PAPER NOTIFY FAILED]',result.error);
    send('paper-notify-result',pref.lastDelivery)}}):{queued:false,reason:'알림 설정 OFF'};
  console.log(`[PAPER ${test?'TEST':event.type}]`,event.symbol,event.direction,delivery.reason);
  const telegram=paperTelegram(event,{test});
  return {event:item,delivery,telegram};
}
// Phone notice for paper events. Independent of the Windows notice switch; failures never touch the PNL.
function paperTelegram(event,{test=false}={}){
 if(!paperTelegramOn()||!CONFIG.tgToken||!CONFIG.tgChat)return {queued:false,reason:!paperTelegramOn()?'텔레그램 모의 알림 꺼짐':'텔레그램 미설정'};
 if(event.type!=='OPEN'&&event.type!=='CLOSE')return {queued:false,reason:'대상 아님'};
 try{
  const store=typeof paper==='undefined'?null:paper.store,record=store?[...store.open,...store.closed].findLast?.(x=>x.key===event.key)??null:null;
  const done=store?.closed??[],totals=test?null:{pnl:done.reduce((s,x)=>s+Number(x.realizedPnLUSD||0),0),closed:done.length,wins:done.filter(x=>x.realizedPnLUSD>0).length};
  const text=paperTelegramText(event,test?{strategy:'HOURLY_1H',pattern:'테스트',targets:[104,106,108],chartVenue:'BINANCE',executionVenue:'GATEIO',openedAt:Date.now()-3600000,initialRiskUSD:2}:record,{totals,test});
  void telegramPost({chat_id:CONFIG.tgChat,text,disable_web_page_preview:true})
   .then(r=>{if(!r.ok)console.warn('[PAPER TELEGRAM] HTTP',r.status)}).catch(()=>console.warn('[PAPER TELEGRAM] 전송 확인 실패'));
  return {queued:true};
 }catch(e){console.warn('[PAPER TELEGRAM]',e.message);return {queued:false,reason:e.message}}
}
// Gate.io is the execution venue: public quotes only, fetched on demand.
// Binance remains the chart/analysis source and is shown only as a reference price.
const venueQuotes=new VenueQuoteService();
// BingX was retired (user 2026-12-16 "현재 서버에 있는 bingX와 관련된 모든 것들 지워줘 이제 gateio만 쓰려고 해", "1번으로
// 진행해줘"): the BingX signal, copy, testnet and real-account engines are gone; Gate.io is the only trading venue.
// Update restarts wait for the Gate.io scalp queue (a market fill is saved before the next step).
// 급락 그물 (gate_net_paper.mjs, gate_net_live.mjs), set up below; declared here because the position reads above it ask it.
let gateNetPaper=null,gateNetLive=null,gateNetError=null;
// 처진 알트 숏 (gate_weak_live.mjs), set up below as well.
let gateWeakLive=null,gateWeakError=null;
const STUDY_UNIVERSE=120;
function allIdle(){return (scalpGateExec?.idle?.()??true)&&!gateNetLive?.busy&&!gateWeakLive?.busy}
// Paused while an update installs (no new Gate.io scalp entry then).
const updateGate={updating:false,paused:false};
let accountAlerts=null,cvdSrMonitor=null,sweepDivMonitor=null,onchainWhaleMonitor=null,longBacktest=null,longStudy=null;
let liqAlertMonitor=null;
let domAlertMonitor=null;
let leadAlertMonitor=null;
// Scalp scan hooks (kline_stream.mjs): the scan order uses the Binance 5m cache (held / watchlist first, then coins whose
// last closed 5m candles already moved).
async function scalpWsClosedCandles(symbol,interval,count){
 if(!state.activeSet.has(symbol)||klineCache.degraded())return null;
 const now=Date.now();
 const hit=klineCache.closed(symbol,interval,count,now);
 if(hit)return hit;
 // Cold cache right after boot (SHORT/EMPTY): seed once from Binance public klines so subsequent 5m scans hit WS in 0ms.
 try{
  const rows=await klines(symbol,interval,count+1);
  klineCache.seed(symbol,interval,rows,Date.now());
  const seeded=klineCache.closed(symbol,interval,count,Date.now());
  if(seeded)return seeded;
  const closed=(Array.isArray(rows)?rows:[]).filter(r=>Array.isArray(r)&&Number(r[6])<Date.now()).slice(-count);
  return closed.length===count?closed:null;
 }catch{return null}
}
// Opt-in Gate.io USDT perpetual scalp (default OFF; requires SCALP_GATE_MODE=LIVE+SCALP_GATE_CONFIRM=REAL_MONEY_SCALP + GATEIO keys).
const SCALP_GATE_EXEC=scalpGateExecConfig(process.env);
const gateDayCache=new Map();
let gateTickerStream=null,gateKlineStream=null,gateSummaryLast=null;
const gateStreamAlerts=new GateStreamAlerts({notify:text=>sendTradeTelegram(text)});
setInterval(()=>{
 if(shuttingDown||updateGate.paused)return;
 for(const [feed,stream] of [['ticker',gateTickerStream],['kline',gateKlineStream]]){
  if(!stream)continue;
  try{
   void gateStreamAlerts.check(feed,stream.status()).catch(e=>console.warn('[GATE_WS]',e?.message));
  }catch(e){console.warn('[GATE_WS]',e?.message)}
 }
},10_000).unref();
let scalpGateExec=null,gateTrailing=null,gateLive=null,gateManual=null,gateDailyPnl=null,gateCloseWatch=null,gateManualLedger=null;
let gateCapitalFlows=null,gateManualFills=null;
// 포지션 모두 종료 (user 2026-12-18 19:16 "진행"; 20:07 "4분으로 하고 적용이 안된 것 같은데?"): fed by every SUCCESSFUL Gate.io
// position read (readGatePositions, ~every 5 s; a failed read throws there and never gets here) and by the :00 summary, so
// a position that opens and closes between two :00 summaries is still seen and its close told. readAt orders the reads
// (AccountAlerts ignores one older than a read already taken in). Not awaited by the read: the alert's send never delays a
// position read. Reads the ledgers' closed trades only; nothing that trades is touched.
function checkGateAllClosed(positions,{now=Date.now(),readAt=now}={}){
 if(!accountAlerts||!Array.isArray(positions))return null;
 try{
  // The 급락 그물 positions come and go by the clock, those of 처진 알트 숏 are there for weeks: they are neither "a position
  // seen" nor what keeps the account open.
  return accountAlerts.checkAllClosed({venue:'GATEIO',positions:positions.filter(p=>p?.origin!=='net'&&p?.origin!=='weak'),now,readAt,
   resetAt:SCALP_GATE_EXEC.historyResetAt??null,refresh:when=>gateDailyPnl?.afterClose(when),krwPerUsd:()=>liveFxForGate()?.rate??null,
   ledger:()=>({trades:gateFlatTrades({scalpJournal:scalpGateExec?.journalRows??[],scalpClosed:scalpGateExec?.store?.closed??[],manualClosed:gateManualLedger?.store?.closed??[]}),
    openCount:(scalpGateExec?.store?.open?.length||0)+Object.keys(gateManualLedger?.store?.positions||{}).length})})
   .catch(e=>{console.warn('[ALERTS] gate all closed',e?.message)});
 }catch(e){console.warn('[ALERTS] gate all closed',e?.message);return null}
}
// Gate.io's decision candles: Binance closed-candle cache when SCALP_KLINE_SOURCE=BINANCE_WS, else Gate.io's own
// WebSocket 5m candlestick cache (GATE_WS, with mandatory REST candidate confirmation), else Gate.io REST.
function gateScalpKlineHooks(){
 const useGateWs=!(KLINE_STREAM_ON&&SCALP_KLINE_SOURCE==='BINANCE_WS')&&Boolean(gateKlineStream?.enabled);
 return {
  // Reading likely movers first changes which coin takes a limited slot when signals cluster (review 2026-12-06 H1),
  // so it is opt-in: SCALP_SCAN_PRIORITY=on. Off = the scan order is exactly as before.
  scanPriority:KLINE_STREAM_ON&&String(process.env.SCALP_SCAN_PRIORITY||'off').trim().toLowerCase()==='on'?symbol=>state.activeSet.has(symbol)?klineCache.recentRangePct(symbol,'5m',SCALP_DEFAULTS.moveWindow+1,Date.now()):null:null,
  closedCandles:KLINE_STREAM_ON&&SCALP_KLINE_SOURCE==='BINANCE_WS'?(symbol,interval,count)=>scalpWsClosedCandles(symbol,interval,count):useGateWs?(symbol,interval,count)=>gateKlineStream.closed(symbol,interval,count):null,
  candleReady:useGateWs?(symbol,interval,count)=>gateKlineStream.cache.ready(symbol,interval,count):null,
  // Coins read ahead are many thin ones in a row, as in GateKlineStream.warm: a difference takes out that coin, not the cache.
  onRestCandles:useGateWs?(symbol,interval,rows,{early=false}={})=>gateKlineStream.seed(symbol,interval,rows,undefined,{window:!early}):null,
  onCacheJudge:useGateWs?ev=>gateKlineStream.onCacheJudge(ev):null,
  cacheVolumeTolerance:useGateWs?GATE_KLINE_STREAM_DEFAULTS.volumeTolerance:0,
 };
}
// The Gate.io testnet was removed (user 2026-12-11 "테스트넷 gate 도 지워줘 안쓸거니까"): SCALP_GATE_MODE=TESTNET now stays OFF,
// and leftover GATEIO_TESTNET_* lines in .env are ignored. Its old files (scalp-store-gate.json etc.) stay on disk untouched.
let paperScanner=null,paperQuality=null,scannerError=null;
function paperScanStatus(){
 const p=paperScanner,ls=p?.lastScan;
 return {enabled:Boolean(p),source:scalpGateExec?.armed?'LIVE_SCAN':p?'PAPER_SCAN':'OFF',error:scannerError||ls?.error||null,
  scanning:p?.scanning??false,finishedAt:ls?.finishedAt??null,checked:ls?.checked??0,signals:ls?.signals??0,
  eligible:p?.store.skipCounts.PAPER_ONLY??0,universe:ls?.universeTotal??0,failed:ls?.failed??0};
}
function paperRecords(limit){
 const read=exec=>!exec?[]:limit?exec.signals(limit):exec.recentSignals(2);
 return [...read(scalpGateExec),...read(paperScanner)].sort((a,b)=>a.at-b.at);
}
let gateFlow=null,gateFlowError=null;
let gateLossWindows=null;
let entryQuality=null,entryQualityError=null,entryCache=null;
function gateEntryReport(){
 if(!entryQuality)return {enabled:Boolean(entryQualityError),error:entryQualityError};
 try{
  const info=fs.statSync(scalpGateExec.journalFile,{throwIfNoEntry:false});
  const key=[info?.mtimeMs,info?.size,entryQuality.revision,entryQuality.active.size,entryQuality.error].join('|');
  if(entryCache?.key!==key)entryCache={key,result:entryQuality.status(scalpGateExec.journal(1000))};
  return {...entryCache.result,paper:paperQuality?.paperStatus()??null,lossWindows:gateLossWindows,flow:gateFlow?.status()??(gateFlowError?{error:gateFlowError}:null)};
 }catch{return {enabled:true,error:'READ'}}
}
if(SCALP_GATE_EXEC.refused)console.warn('[SCALP:GATE] SCALP_GATE_MODE refused:',SCALP_GATE_EXEC.refused,'— Gate.io scalp stays OFF');
if(SCALP_GATE_EXEC.mode!=='OFF'){
 const gKey=process.env.GATEIO_API_KEY,gSec=process.env.GATEIO_API_SECRET;
 if(gKey&&gSec){
  // venueNow lives inside liveClients(); the Gate.io clock offset is read here directly (a ReferenceError stopped the server at start-up).
  const gateTrade=new GateTradeClient({apiKey:gKey,secret:gSec,mode:SCALP_GATE_EXEC.mode,now:()=>Date.now()+(venueQuotes.clients.GATEIO?.clockOffsetMs||0)});
  const gateAdapter=new GateScalpAdapter({tradeClient:gateTrade,market:venueQuotes.clients.GATEIO});
  if(SCALP_GATE_EXEC.mode==='LIVE'&&SCALP_KLINE_SOURCE!=='BINANCE_WS'){
   gateKlineStream=new GateKlineStream({
    enabled:gateKlineStreamEnabled(),
    multiplierOf:sym=>venueQuotes.clients.GATEIO?.contracts?.get(sym)?.contractSizeBase??1,
    log:(...a)=>console.warn('[GATE_KLINES]',...a),
   });
  }
  // Same inputs as the BingX scalp of the same mode (user 2026-12-11 "아예 전부 똑같게"), read for Gate.io's coins:
  // orderflow (OI / CVD), whale zones, news / catalyst guard, crime radar, box retest, the 4H trend from Binance for
  // Binance-listed coins. Prices, books and orders stay on Gate.io.
  // Coins only on the real account (the testnet-only stock / index perpetuals were removed with the Gate.io testnet).
  const gateIsTradfi=()=>false;
  // 최고 조합 on the real account only (Sung 2026-12-16 "최고 조합만 넣어"); the studies and the paper keep SCALP_GATE_EXEC.
  if(SCALP_GATE_EXEC.mode==='LIVE'&&process.env.GATE_ENTRY_QUALITY!=='off'){
   try{
    entryQuality=new GateEntryQuality({directory:storage.dir,offset:()=>venueQuotes.clients.GATEIO.clockOffsetMs});
   }catch{entryQualityError='INIT';console.warn('[GATE_ENTRY_QUALITY] storage unavailable')}
  }
  if(entryQuality)try{entryQuality.isolate()}catch{console.warn('[GATE_ENTRY_QUALITY] using local sampler')}
  if(entryQuality)try{gateFlow=new GateFlowStudy({directory:storage.dir})}catch{gateFlowError='INIT'}
  // Only public reads cross into the disarmed scanner. Never pass the trading
  // client, available balance, private account state or notification handlers.
  const scanReads={
   boxRetestEligible:()=>false,
   contracts:symbol=>gateAdapter.contracts(symbol),tickers:()=>gateAdapter.tickerRows(60000),tickersFresh:()=>gateAdapter.tickerRows(5000),
   candles:(symbol,interval,limit)=>venueQuotes.clients.GATEIO.klines(symbol,interval,limit),
   trendCandles:symbol=>!gateIsTradfi(symbol)&&state.activeSet.has(symbol)?klines(symbol,'4h',301):venueQuotes.clients.GATEIO.klines(symbol,'4h',301),
   zoneCandles:(symbol,interval,limit)=>venueQuotes.clients.GATEIO.klines(symbol,interval,limit),
   orderflow:symbol=>gateIsTradfi(symbol)?null:fetchOrderflow(symbol,{interval:'5m',budget:publicReadBudget}),
   whaleZones:(symbol,o)=>gateIsTradfi(symbol)?{ok:false,error:'TRADFI_NO_BINANCE_DATA'}:scalpWhaleZones(symbol,o),
   whaleZonePeek:(symbol,o)=>gateIsTradfi(symbol)?null:whaleTradeStore.peekSnapshot(symbol,o),
   checkCatalyst:symbol=>gateIsTradfi(symbol)?null:fetchCrimeCatalyst(symbol,{newsItems:state.news||[]}),
   // The crime radar read BingX data only and is gone with BingX; Gate.io only observed it (crimeGuardMode observe).
   crimeRadarOf:()=>null,
   bookOf:(symbol,_vs,depth)=>depth?venueQuotes.clients.GATEIO.depthBook(symbol):venueQuotes.clients.GATEIO.book(symbol),
   priceOf:async(symbol,venueSymbol)=>{try{const b=await venueQuotes.clients.GATEIO.book(symbol);if(b?.ok&&b.mid>0)return b.mid}catch{}return gateAdapter.lastPrice(venueSymbol,5000)},
   markOf:venueSymbol=>gateAdapter.lastPrice(venueSymbol,20000),
  };
  scalpGateExec=new ScalpExecutor({config:pilotConfig(gateLiveRunConfig(SCALP_GATE_EXEC),process.env),client:gateAdapter,
   onFlowObservation:gateFlow?event=>gateFlow.record(event):null,
   onEntryObservation:entryQuality?event=>entryQuality.observe(event):null,
   // The real account's own files (gateScalpFiles); the old testnet files are never read.
   ...gateScalpFiles(SCALP_GATE_EXEC.mode),
   // 박스 리테스트 never applied to Gate.io (its scanner ran only with the BingX testnet scalp, now removed).
   ...scanReads,
   // A coin the 급락 그물 or 처진 알트 숏 holds (positions would merge, and Gate.io keeps one leverage for both sides).
   isBusy:symbol=>gateNetLive?.holds(symbol)===true||gateWeakLive?.holds(symbol)===true,
   // The $300 real-account cap is applied inside ScalpExecutor (config.balanceCapUSD).
   balance:()=>gateAdapter.balance(),
   // No new entry while an update installs. (The BingX kill switch and BingX daily-loss breaker it also read are gone; the
   // Gate.io scalp keeps its own 10 % day stop in ScalpExecutor.)
   gate:()=>updateGate.updating||updateGate.paused?{ok:false,reason:'UPDATING'}:{ok:true},
   directory:storage.dir,log:(...a)=>console.log('[SCALP:GATE]',...a),
   // Every event to the trade Telegram (real account).
   // OPENED also marks "a position seen" for 포지션 모두 종료, so a scalp closed before the next ~5 s read is still told.
   onEvent:ev=>{if(ev?.type==='OPENED'){try{gateTickerStream?.setContracts([...(lastGateRows||[]).map(r=>r?.venueSymbol||r?.symbol),...scalpGateExec.heldSymbols()])}catch{}if(SCALP_GATE_EXEC.mode==='LIVE'&&ev.symbol)checkGateAllClosed([{symbol:ev.symbol,direction:ev.direction}],{now:Number(ev.at)||Date.now(),readAt:Number(ev.at)||Date.now()})}if(GATE_CLOSE_EVENTS.has(ev?.type))gateDailyPnl?.afterClose(Date.now());const t=scalpEventText(ev);if(t)void sendTradeTelegram(`[Gate.io] ${t}`,TELEGRAM_PRIORITY.TRADE)},
   ...gateScalpKlineHooks(),
   budget:null});
  if(process.env.GATE_PAPER_SCANNER!=='off'){
   try{
    paperScanner=new ScalpExecutor({config:gateLiveRunConfig(SCALP_GATE_EXEC),paperScanDirectory:storage.dir,
     ...scanReads,...gateScalpKlineHooks(),
     gate:()=>!scalpGateExec.armed&&!scalpGateExec.scanning&&!updateGate.updating&&!updateGate.paused?{ok:true}:{ok:false,reason:'PAPER_YIELD'},
     onEntryObservation:e=>paperQuality?.observe(e)});
   }catch{scannerError='INIT';console.warn('[GATE_PAPER_SCAN] 초기화 실패')}
   if(entryQuality)try{
    paperQuality=new GateEntryQuality({directory:path.join(storage.dir,'paper-observations'),offset:()=>venueQuotes.clients.GATEIO.clockOffsetMs});
   }catch{scannerError='QUALITY_INIT'}
  }
  if(entryQuality)setTimeout(async()=>{
   try{gateLossWindows=await lossWindows(scalpGateExec.journal(1000),gateReader())}catch{}
  },20000).unref?.();
  if(entryQuality){
   // A slow first connection can exhaust a single pre-scan attempt. Calibrate
   // independently before the first probe, then refresh ahead of each close.
   const prime=async()=>{
    const q=scalpGateExec.armed?entryQuality:paperQuality,now=Date.now();
    if(!q||scalpGateExec.scanning||shuttingDown||updateJob.active)return;
    const clock=q.clockAt(now);
    if(!clock||now-clock.at>180000)return q.warmClock();
   };
   for(const delay of [8000,17000])setTimeout(()=>{void prime().catch(()=>{})},delay).unref?.();
   for(const offsetMs of [270000,296000])scheduleAligned(prime,{periodMs:300000,offsetMs});
  }
  const syncGateKlineSubs=()=>{try{
   const scanner=scalpGateExec.armed?scalpGateExec:paperScanner;
   if(gateKlineStream?.enabled&&scanner?.universe?.length)gateKlineStream.setContracts(scanner.universe.map(u=>u.symbol));
  }catch{}};
  // The coins' past candles are read between two scans, not in one (GateKlineStream.warm).
  setInterval(()=>{
   const scanner=scalpGateExec.armed?scalpGateExec:paperScanner;
   if(!gateKlineStream?.enabled||!scanner?.universe?.length)return;
   void gateKlineStream.warm({symbols:scanner.universe.filter(u=>!u.signalSymbol&&!u.venueOnly).map(u=>u.symbol),
    read:symbol=>venueQuotes.clients.GATEIO.klines(symbol,'5m',61),
    busy:()=>Boolean(scalpGateExec.scanning||paperScanner?.scanning||updateGate.updating||updateGate.paused||shuttingDown)}).catch(()=>{});
  },15_000).unref?.();
  let firstPaperScan=true,firstObservation=true;
  const scanGatePaper=async()=>{
   const now=Date.now(),bucket=Math.floor(now/300000);
   if(!paperScanner||scalpGateExec.armed||scalpGateExec.scanning||scalpGateExec.lastScanBucket===bucket||
      updateGate.updating||updateGate.paused||now-bucket*300000>90000)return;
   try{
    const scan=await paperScanner.scanDue(now);
    if(!scan)return;
    if(scannerError==='SCAN_FAILED')scannerError=null;
    const sample=firstObservation&&paperQuality?.revision>0;
    if(firstPaperScan||sample){
     firstPaperScan=false;
     if(sample)firstObservation=false;
     // Use the normal private report path, once per milestone after startup.
     reportsDirty=true;
     if(reportsHour&&!reportsBusy)void uploadReport();
    }
   }catch{scannerError='SCAN_FAILED'}
  };
  setInterval(()=>{syncGateKlineSubs();void scalpGateExec.tick().catch(e=>console.error('[SCALP:GATE]',e.message));void scanGatePaper()},5000).unref?.();
  if(ALIGNED_SCHEDULE)scheduleAligned(()=>scalpGateExec.armed?scalpGateExec.scanDue().catch(e=>console.error('[SCALP:GATE]',e.message)):scanGatePaper(),{periodMs:5*60000,offsetMs:SCALP_GATE_EXEC.scanDelayMs+300});
  // When the Gate.io positions were last read (the manual ledger below skips its own read right after one).
  let gatePositionsReadAt=0,lastGateRows=null;
  if(SCALP_GATE_EXEC.mode==='LIVE'){
   const readGatePositions=async()=>{
    const rows=tagGateOrigins(gatePositionRows(await gateAdapter.positions()),scalpGateExec.heldSymbols(),(symbol,direction,size)=>gateNetLive?.owns(symbol,direction,size)===true,(symbol,direction,size)=>gateWeakLive?.owns(symbol,direction,size)===true),at=Date.now();
    gateCloseWatch?.observe({venuePositions:rows,venuePositionsAt:at});
    gatePositionsReadAt=at;lastGateRows=rows;
    try{gateTickerStream?.setContracts(rows.map(r=>r?.venueSymbol||r?.symbol).concat(scalpGateExec.heldSymbols()))}catch{}
    try{gateManualLedger?.observe(rows,at)}catch(e){console.warn('[GATE_MANUAL]',e?.message)}
    checkGateAllClosed(rows,{now:at,readAt:at});
    return rows;
   };
   // Gate 수동 주문 (gate_manual_trade.mjs): the manual order panel on the Gate.io real account, its own switch, default OFF.
   gateLive={adapter:gateAdapter,trade:gateTrade,market:venueQuotes.clients.GATEIO,readPositions:readGatePositions,
    lastPositions:()=>lastGateRows?{rows:lastGateRows,at:gatePositionsReadAt}:null};
   gateManual=new GateManualSwitch({directory:storage.dir});
   // Live mark/last prices of what the account holds: powers both 1-min summary and ~100ms event-driven scalp TP/runner/stop checks.
   gateTickerStream=new GateTickerStream({enabled:gateTickerStreamEnabled(),onTick:tick=>scalpGateExec?.onLivePriceTick?.(tick),log:(...a)=>console.warn('[GATE_TICKERS]',...a)});
   // Gate 하루 손익 달력 (gate_daily_pnl.mjs): Gate.io's account book per KST day, scalp and manual together, read in
   // the background at most every 5 min (again right after a close); display only, never a trading decision.
   gateDailyPnl=createDailyPnl({read:gateDailyRead(gateTrade),resetAt:SCALP_GATE_EXEC.historyResetAt??null,log:(...a)=>console.warn('[GATE_PNL]',...a)});
   gateDailyPnl.start();
   gateCloseWatch=createPositionCloseWatcher({onClose:at=>{gateDailyPnl.afterClose(at)}});
   // Gate 입출금 기록 (gate_capital_flows.mjs, Sung 2026-12-19 "출금 기록도 남길 수 있나" / "만들어줘"): the account book's
   // deposit / withdrawal rows, read in the background every 5 min, listed on the Gate page and told once on the trade
   // Telegram. Read-only; nothing that trades reads it (the scalp's size and day stop keep their own balance reads).
   // Shown from GATE_CAPITAL_FLOWS_VIEW_FROM (the ~₩9M deposit, Sung 2026-12-19); GATE_FLOWS_VIEW_FROM changes it.
   {const flowSince=Date.parse(String(process.env.GATE_FLOWS_SINCE||'').trim()),viewFrom=Date.parse(String(process.env.GATE_FLOWS_VIEW_FROM||'').trim());
    gateCapitalFlows=createGateCapitalFlows({tradeClient:gateTrade,directory:storage.dir,since:Number.isFinite(flowSince)?flowSince:GATE_CAPITAL_FLOWS_SINCE,viewFrom:Number.isFinite(viewFrom)?viewFrom:GATE_CAPITAL_FLOWS_VIEW_FROM,
     notify:process.env.GATE_FLOW_ALERTS==='off'?null:text=>sendTradeTelegram(text),log:(...a)=>console.warn(...a)});
    gateCapitalFlows.start();}
   // Gate 트레일링 is gone (user 2026-12-12 "수동은 내가 알아서 tp sl 추매 다 할테니까 수동은 절대 건들지마"): nothing
   // on the server acts on a manual Gate.io position or its orders. The old trailing file is left as it is, and the stops it
   // placed on manual positions are not cancelled either (they are on the user's positions now, the user's to keep or cancel).
   // Gate 수동 매매 기록 (gate_manual_ledger.mjs, user 2026-12-11 "매매에 대한 기록도 추가해줘야지 똑같이" / "넣어줘"):
   // positions opened by hand on the Gate.io real account, recorded with a 수동 tag and settled from the account book.
   // Read-only (no orders); it reads the position list every 5 s unless another reader (the trailing) just did.
   gateManualLedger=new GateManualLedger({directory:storage.dir,resetAt:SCALP_GATE_EXEC.historyResetAt??null,incomeRows:(since,now)=>gateIncomeRows(gateTrade,{since,now}),
    scalpRecords:()=>[...(scalpGateExec.store.open||[]),...(scalpGateExec.store.closed||[]).slice(-300)],scalpReserved:()=>scalpGateExec.reservedDirections,netRecords:()=>[...(gateNetLive?.records()??[]),...(gateWeakLive?.records()??[])],log:(...a)=>console.log(...a)});
   let gateManualBusy=false,gateManualSettleAt=0,gateManualLastError=null;
   setInterval(async()=>{
    if(gateManualBusy)return;gateManualBusy=true;
    try{
     if(Date.now()-gatePositionsReadAt>=4000)await readGatePositions();
     gateManualLastError=null;
    }catch(e){const code=e?.code||e?.message;if(code!==gateManualLastError)console.warn('[GATE_MANUAL] position read',code);gateManualLastError=code}
    finally{gateManualBusy=false}
    // Settling a manual close reads Gate.io's account book and can take a while: it no longer holds up the ~5 s position read
    // (Sung 2026-12-23 "매매에 관한 알림은 빠르게"). settle() runs one at a time on its own.
    if(gateManualLedger.hasPending()&&Date.now()-gateManualSettleAt>=15000){gateManualSettleAt=Date.now();void Promise.resolve().then(()=>gateManualLedger.settle()).catch(e=>console.warn('[GATE_MANUAL] settle',e?.message))}
   },5000).unref?.();
   // Gate 수동 체결 알림 (gate_manual_fills.mjs, Sung 2026-12-25 "수동 매매를 진행하는데 체결 알림도 오게 해줘"): each order filled by hand,
   // the Gate.io app and web included, to the trade Telegram ahead of other messages. Read-only; GATE_MANUAL_FILL_ALERTS=off.
   if(gateManualFillsEnabled())try{
    const read=(what,query={})=>gateTrade.request('GET','/futures/usdt/'+what,{query,headers:GATE_EXACT_SIZES});
    const stopsOf=p=>[p?.stopOrderId,p?.hardStopOrderId,...(p?.stopIds||[])].filter(Boolean).map(id=>String(id).replace(/^tr:/,''));
    gateManualFills=new GateManualFills({directory:storage.dir,now:()=>Date.now()+(venueQuotes.clients.GATEIO?.clockOffsetMs||0),
     trades:query=>read('my_trades',query),order:id=>read('orders/'+encodeURIComponent(id)),triggers:contract=>gateTrade.finishedTriggers(contract),
     positions:()=>read('positions'),multiplier:async symbol=>(await gateAdapter.contracts(symbol)).get(symbol)?.contractSizeBase,
     auto:()=>{
      const w=gateWeakLive?.status({recent:1}),n=gateNetLive?.status({recent:1}),open=scalpGateExec.store.open||[],counted=(gateWeakLive?.state.counted||[]).map(String);
      return {held:[...[...(w?.positions||[]),w?.hedge].filter(Boolean).map(p=>({...p,label:'처진 알트 숏',stops:!p.hedge})),...(n?.positions||[]).map(p=>({...p,label:'급락 그물'})),
        ...open.map(p=>({symbol:p.symbol,direction:p.direction,size:p.size,avg:p.avg,label:'단타',stops:true}))],
       triggers:[...(gateWeakLive?.stopIds()||[]),...counted.filter(x=>!x.startsWith('o')),...open.flatMap(stopsOf)],orders:counted.filter(x=>x.startsWith('o')).map(x=>x.slice(1))};
     },
     send:async text=>persisted.notifySettings?.telegramLive===false?'off':sendTradeTelegram(text,TELEGRAM_PRIORITY.TRADE),log:(...a)=>console.warn(...a)});
    setInterval(()=>{if(!shuttingDown)void gateManualFills.tick()},2000).unref?.();
   }catch(e){console.warn('[MANUAL_FILLS] init',e?.message)}
  }
 }else{
  console.warn('[SCALP:GATE] GATEIO_API_KEY/GATEIO_API_SECRET missing — Gate.io scalp stays OFF');
 }
}
const sendRealTradeRequest=createTelegramNetworkRecovery(telegramPost);
const lookupScannerChannel=createTelegramNetworkRecovery((payload,options)=>telegramPost(payload,{...options,method:'getChat'}));
let verifiedScannerChannelId=null,scannerChannelCheck=null;
function telegramDeliveryFailure(response,body,transport){
 const retrySeconds=Number(body?.parameters?.retry_after??response.headers.get('retry-after'));
 const error=response.status===401?'BOT_AUTH_FAILED':response.status===403?'BOT_POST_FORBIDDEN':/chat not found/i.test(body?.description??'')?'TELEGRAM_CHAT_NOT_FOUND':response.ok?'TELEGRAM_UNCONFIRMED':`HTTP_${response.status}`;
 return {error,transport,retryMs:retrySeconds>0?retrySeconds*1000:0};
}
async function resolveTradeTelegramDestination(){
 const existingChat=CONFIG.tgChat.trim();
 if(!CONFIG.tgToken||(!CONFIG.tgScannerChat&&!existingChat))return {paused:true,error:'TELEGRAM_NOT_CONFIGURED'};
 if(!CONFIG.tgScannerChat)return {chatId:existingChat};
 if(verifiedScannerChannelId!==null)return {chatId:verifiedScannerChannelId,chatType:'channel'};
 if(scannerChannelCheck)return scannerChannelCheck;
 scannerChannelCheck=(async()=>{
  const {response,error,transport}=await lookupScannerChannel({chat_id:CONFIG.tgScannerChat});
  if(!response)return {error,transport};
  const body=await response.json().catch(()=>null);
  if(!response.ok||body?.ok!==true)return telegramDeliveryFailure(response,body,transport);
  const {id,type}=body.result??{};
  if(type!=='channel'||!Number.isSafeInteger(id))return {error:'SCANNER_CHAT_NOT_CHANNEL',transport};
  verifiedScannerChannelId=id;
  return {chatId:id,chatType:'channel'};
 })().finally(()=>{scannerChannelCheck=null});
 return scannerChannelCheck;
}
// The real account's 💼 summary sender (set below); the paper Gate hourly summary goes the same way (user 2026-12-14 "실계좌 알림 내용 처럼").
let sendPaperSummaryTelegram=null;
let sendWeakTradeTelegram=null;
async function sendTradeTelegram(text,priority=TELEGRAM_PRIORITY.NORMAL){
 if(persisted.notifySettings?.telegramLive===false)return;
 const {chatId:chat_id,paused,error:destErr}=await resolveTradeTelegramDestination();
 if(!chat_id||persisted.notifySettings?.telegramLive===false){if(!chat_id&&!paused)console.warn('[TRADE TELEGRAM]',destErr);return}
 let {response,error}=await sendRealTradeRequest({chat_id,text,_priority:priority});
 if(!response||response.status===429){
  let retrySeconds=Number(response?.headers?.get?.('retry-after'));
  if(response?.status===429&&!(retrySeconds>0)){
   const body=await response.json().catch(()=>null);
   retrySeconds=Number(body?.parameters?.retry_after);
  }
  const waitMs=Math.min(60000,Math.max(3000,(Number.isFinite(retrySeconds)&&retrySeconds>0?retrySeconds:0)*1000));
  await new Promise(resolve=>setTimeout(resolve,waitMs));
  if(persisted.notifySettings?.telegramLive===false)return;
  ({response,error}=await sendRealTradeRequest({chat_id,text,_priority:priority}));
 }
 if(!response?.ok)console.warn('[TRADE TELEGRAM]',error??`HTTP_${response?.status}`);
 return Boolean(response?.ok);
}
// 전체 자동매매 정지 (screen button): the Gate.io scalp off and the Gate.io manual panel off. Positions stay as they are.
function haltAllTrading(reason='MANUAL'){
 const stopped=[];
 try{if(scalpGateExec){if(scalpGateExec.armed)stopped.push('Gate.io 단타');scalpGateExec.disarm('MANUAL')}}catch{}
 try{if(gateTrailing?.store?.enabled){gateTrailing.configure({enabled:false});stopped.push('Gate 트레일링')}}catch{}
 try{if(gateManual?.enabled){gateManual.set(false);stopped.push('Gate 수동 주문')}}catch{}
 // Always, not only when it is on: a 시작 that is still being worked out must not come through after this.
 try{if(gateNetLive){if(gateNetLive.state.armed)stopped.push('급락 그물');void gateNetLive.disarm('HALT').catch(e=>console.warn('[GATE_NET] halt',e?.message))}}catch{}
 try{if(gateWeakLive){if(gateWeakLive.state.armed)stopped.push('처진 알트 숏');void gateWeakLive.disarm('HALT').catch(e=>console.warn('[GATE_WEAK] halt',e?.message))}}catch{}
 try{fs.rmSync(path.join(storage.dir,'rearm-after-update.json'),{force:true})}catch{}
 console.log(`[HALT ALL] 모든 자동매매 정지 (${reason})`,stopped.length?stopped.join(', '):'이미 모두 중지됨');
 return {ok:true,reason,stopped,at:Date.now()};
}
// After an update or a restart the Gate.io scalp comes back on when it was on before: not after a manual stop or a day stop.
{
 const marker=path.join(storage.dir,'rearm-after-update.json');
 let updateMarker=null;
 const restored=[];
 try{updateMarker=JSON.parse(fs.readFileSync(marker,'utf8'));fs.rmSync(marker,{force:true})}catch{}
 const ledgerStart=file=>{try{return JSON.parse(fs.readFileSync(path.join(storage.dir,file),'utf8')).startedAt}catch{return null}};
 if(scalpGateExec&&!scalpGateExec.store.migrations?.gateReviewPause20261220){
  if(pauseGateForReview(scalpGateExec,ledgerStart(PAIR_FILE),ledgerStart(TRIAL_FILE)))
   console.log('[SCALP:GATE] 사용자 요청으로 단타 정지 · 수동 재개 전까지 자동 활성화 안 함');
 }
 if(scalpGateExec&&!scalpGateExec.config.pilot&&scalpGateExec.store.autoRearm===true&&!scalpGateExec.store.userPaused&&
  scalpLiveRearmOnBoot({marker:null,now:Date.now(),liveEnabled:SCALP_GATE_EXEC.mode==='LIVE',autoRearm:true,userPaused:false,dailyStopped:scalpGateExec.isDailyStopped(),breakerTripped:false,killSwitch:false})){
  try{scalpGateExec.arm();restored.push(`Gate.io 단타 ●`);console.log(`[SCALP:GATE] ${updateMarker?'업데이트':'재시작'} 후 자동 활성화 (실계좌)`)}catch(e){console.warn('[SCALP:GATE] 복원 안 함:',e.message)}
 }
 try{
  const postUpdateEvent=detectPostUpdateNotice({dir:storage.dir,appVersion,marker:updateMarker,restored});
  if(postUpdateEvent)setTimeout(async()=>{
   try{
    const changes=await localizeUpdateChanges(postUpdateEvent.changes,{translate:googleTranslate});
    updateNotice({text:formatUpdateCompletedNotice({...postUpdateEvent,changes,html:true}),parse_mode:'HTML'});
   }catch(e){console.warn('[UPDATE NOTICE]',e.message)}
  },3000).unref?.();
 }catch(e){console.warn('[UPDATE NOTICE]',e.message)}
}
{
 const sendAccountAlertTelegram=async text=>{
  if(!/<(?:b|pre|blockquote)>[\s\S]*<\/(?:b|pre|blockquote)>/.test(String(text||'')))return sendTradeTelegram(text);
  if(persisted.notifySettings?.telegramLive===false)return;
  const {chatId:chat_id,paused,error:destErr}=await resolveTradeTelegramDestination();
  if(!chat_id||persisted.notifySettings?.telegramLive===false){if(!chat_id&&!paused)console.warn('[TRADE TELEGRAM]',destErr);return}
  const {response,error}=await sendRealTradeRequest({chat_id,text,parse_mode:'HTML'});
  if(!response?.ok)console.warn('[TRADE TELEGRAM]',error??`HTTP_${response?.status}`);
 };
 const makeTopicTelegramSender=(token,chatId,label,fallback)=>{
  const tok=String(token||'').trim();
  const cid=String(chatId||CONFIG.tgChat||'').trim();
  if(!tok||!cid)return fallback;
  return async text=>{
   if(persisted.notifySettings?.telegramLive===false)return;
   const html=/<(?:b|i|u|s|a|pre|code|blockquote)\b[^>]*>[\s\S]*<\/(?:b|i|u|s|a|pre|code|blockquote)>/.test(String(text||''));
   try{
    const {response,error}=await sendRealTradeRequest({_botToken:tok,chat_id:cid,text,disable_web_page_preview:true,...(html?{parse_mode:'HTML'}:{})});
    if(!response?.ok)console.warn(`[${label} TELEGRAM]`,error??`HTTP_${response?.status}`);
   }catch(e){console.warn(`[${label} TELEGRAM]`,e?.message||'SEND_FAILED')}
  };
 };
 const sendPosSummaryTelegram=makeTopicTelegramSender(CONFIG.tgPosToken,CONFIG.tgPosChat,'POS',sendAccountAlertTelegram);
 sendPaperSummaryTelegram=sendPosSummaryTelegram;
 const weakTok=CONFIG.tgWeakToken||CONFIG.tgPosToken||CONFIG.tgToken;
 const sendWeakDedicated=CONFIG.tgWeakChat&&weakTok?makeTopicTelegramSender(weakTok,CONFIG.tgWeakChat,'WEAK',null):null;
 const sendWeakSummaryTelegram=sendWeakDedicated||sendPosSummaryTelegram;
 sendWeakTradeTelegram=sendWeakDedicated||(text=>sendTradeTelegram(text,TELEGRAM_PRIORITY.TRADE));
 const sendCvdTelegram=makeTopicTelegramSender(CONFIG.tgCvdToken,CONFIG.tgCvdChat,'CVD',sendAccountAlertTelegram);
 const sendOnchainTelegram=makeTopicTelegramSender(CONFIG.tgOnchainToken,CONFIG.tgOnchainChat,'ONCHAIN',sendCvdTelegram);
 // Account alerts on the Gate.io real account: the 💼 1-min position summary, the Gate.io midnight day report and the
 // Telegram /pos command. (The BingX copy / real-account alerts, margin alert, trailing and remote close commands are gone
 // with BingX.)
 const gateSnapshot=async()=>{
  if(!gateLive)return null;
  const v=await gateSummaryJob.prepare();
  if(!v)return null;
  const daily=gateDailyPnl?.status();
  const positions=gateSummaryShown(gateSummaryAt(v));
  return {positions,dailyByDay:daily?.byDay??null,dailySettling:daily?.settling===true,weakSinceUSD:weakFigures(positions,Date.now()).since};
 };
 accountAlerts=new AccountAlerts({
  directory:storage.dir,
  allowedChatId:CONFIG.tgChat,
  post:CONFIG.tgToken?telegramPost:null,
  sendText:sendAccountAlertTelegram,
  sendSummaryText:sendPosSummaryTelegram,
  sendWeakSummaryText:sendWeakSummaryTelegram,
  log:(...a)=>console.log(...a),
  // Only the commands that still have something behind them: /help, /pos (Gate.io positions, or the summary period)
  // and /분석 (read-only coin analysis).
  onlyCommands:['/help','/도움','/start','/pos','/포지션','/분석','/plan','/advise'],
  getSnapshot:gateSnapshot,
  getTradeAdvice:async opts=>formatTradeAdviceTelegram(await fetchAndAdviseSymbol(opts)),
 });
 // 💼 포지션 summary on each minute (user 2026-12-06; 2026-12-11 21:33 KST "딱 1분 정각마다 보내줘야해 늦지 말고"): the fresh
 // read starts 3 s before :00 and the message goes at :00 itself (alert_timing.mjs runOnTheMinute).
 // Gate.io real account (user 2026-12-11 "bingX 때처럼 1분마다 현재 포지션 현황 보내주고"): the Gate.io positions (scalp and
 // manual), same /pos switch and period.
 let gateSummaryBusy=false;
 let gateSummaryMarks={at:0,map:new Map()};
 const readGateSummaryMarks=async()=>{
  const market=gateLive?.market;if(typeof market?.tickers!=='function')return new Map();
  try{
   const t=await Promise.race([market.tickers(),new Promise((_,rej)=>setTimeout(()=>rej(new Error('GATE_TICKERS_TIMEOUT')),2500).unref?.())]);
   const map=gateTickerMarks(t);if(map.size)gateSummaryMarks={at:Date.now(),map};return map;
  }catch{return Date.now()-gateSummaryMarks.at<30000?gateSummaryMarks.map:new Map()}
 };
 const gateSummaryRows=rows=>(Array.isArray(rows)?rows:[]).map(r=>{
  if(r?.origin!=='scalp')return r;
  const [t]=tagOrigins([r],[],scalpGateExec?.store?.open||[],p=>scalpGateExec.positionHoldUntil(p));
  return t?.origin==='scalp'?t:r;
 });
 // The figures are worked out at the send itself (user 2026-12-12 20:57 KST "실시간으로 빠르고 정확하게 … 텔레그램에"):
 // the positions and REST tickers read ~3 s before :00 give size, entry and margin; the mark of each coin is the live one
 // from Gate.io's public WebSocket at that instant when it came in after the REST read (else the REST one, as before).
 // Both /pos and the minute job join the current ladder at send time. Only scheduled sends update diagnostics.
 const gateSummaryAt=(v,{at,source}={})=>{
  const {marks,live}=summaryMarks(v.rest,v.restAt,gateTickerStream);
  const positions=gateSummaryFigures(gateSummaryRows(v.rows),marks);
  if(at!=null)gateSummaryLast={at,sentAt:Date.now(),source,rows:positions.length,liveMarks:live,readAt:v.readAt??null,restMarksAt:v.restAt||null,
   // The returns the message of 처진 알트 숏 states, for the check from outside (latest.json): [return %, price against the entry %, leverage].
   weak:Object.fromEntries(positions.filter(p=>p?.origin==='weak').map(p=>[p.symbol,[Number.isFinite(p.roePct)?+p.roePct.toFixed(1):null,p.mark&&p.avg?+((p.mark/p.avg-1)*100).toFixed(1):null,p.leverage??null]]))};
  return positions;
 };
 // The newest successful position read wins (Sung 2026-12-23 12:15 KST "진작에 매매 끝났는데 알림이 오고 … 매매에 관한 알림은
 // 빠르게"): the ~5 s reader may have seen a close after the slot's own read, and a position closed by hand must not stay in
 // the summary. Display only.
 const newestGateSummaryValue=value=>{
  try{const c=gateLive?.lastPositions?.();if(c?.rows&&Number.isFinite(c.at)&&c.at>(Number(value?.readAt)||0))return {...value,rows:c.rows,readAt:c.at}}catch{}
  return value;
 };
 // BTC held by hand on top of the BTC long of 처진 알트 숏 (one position at Gate.io): two rows, one in each message (Sung 2026-12-25 17:16 KST).
 const gateSummaryShown=rows=>{
  try{
   if(!gateWeakLive||!rows.some(p=>p?.origin==='manual'&&gateWeakLive.uses(p.symbol,p.direction)))return rows;
   const w=gateWeakLive.status();return splitWeakShare(rows,[...w.positions,w.hedge]);
  }catch(e){console.warn('[ALERTS] gate summary share',e?.message);return rows}
 };
 // 처진 알트 숏 (Sung 2026-12-28 "포지션에 대한 정확한 정보가 오지 않는 것 같아"): since, its result since it was turned on, at the prices of the
 // message itself; day, its part of 오늘 실현.
 const weakFigures=(positions,at)=>{
  try{
   const marks=new Map(positions.filter(p=>p?.origin==='weak').map(p=>[p.symbol,p.mark]));
   return {since:gateWeakLive?.sinceArm(s=>marks.get(s))??null,day:gateWeakLive?.dayUSD(at)??null};
  }catch(e){console.warn('[ALERTS] gate weak figures',e?.message);return {since:null,day:null}}
 };
 const gateSummaryJob={
  // Figures as the Gate.io app shows them (user 2026-12-12 "서로 안맞는데 너무?"): ROI on the margin Gate.io states
  // (gateSummaryFigures), unrealized profit from the mark price at the moment of the send (gateSummaryAt).
  prepare:async()=>{
   if(!gateLive)return null;
   const [rows,marks]=await Promise.all([gateLive.readPositions(),readGateSummaryMarks()]);
   return {rows,rest:marks,restAt:marks.size?gateSummaryMarks.at:0,readAt:Date.now()};
  },
  cached:()=>{const c=gateLive?.lastPositions?.();if(!c?.rows)return null;const fresh=Date.now()-gateSummaryMarks.at<30000;
   return {value:{rows:c.rows,rest:fresh?gateSummaryMarks.map:new Map(),restAt:fresh?gateSummaryMarks.at:0,readAt:c.at},at:c.at}},
  send:async(value,{at,source})=>{
   if(gateSummaryBusy||!accountAlerts)return;
   gateSummaryBusy=true;
   let flatPositions=null;
   value=newestGateSummaryValue(value);
   try{
    const positions=gateSummaryAt(value,{at,source});
    flatPositions=positions;
    const daily=gateDailyPnl?.status();
    // 처진 알트 숏 (and its BTC long) in a message of its own right after, also when nothing else is held (Sung 2026-12-25 17:56 KST).
    // Both are handed over at once, so a slow send of the first does not hold up the second.
    const shown=gateSummaryShown(positions),weak=shown.filter(p=>p?.origin==='weak'),figures=weakFigures(weak,at);
    const sends=await Promise.allSettled([
     accountAlerts.checkPositionSummary({positions:shown.filter(p=>p?.origin!=='weak'),dailyByDay:daily?.byDay??null,dailySettling:daily?.settling===true,now:at,venue:'GATEIO',layout:'stacked',weakDayUSD:figures.day}),
     accountAlerts.checkPositionSummary({positions:weak,now:at,venue:'GATEIO_WEAK',layout:'weak',sinceUSD:figures.since}),
    ]);
    for(const r of sends)if(r.status==='rejected')console.warn('[ALERTS] gate summary',r.reason?.message);
   }catch(e){console.warn('[ALERTS] gate summary',e.message)}
   // 포지션 모두 종료 (user 2026-12-18 19:16 "진행"): value only ever comes from a successful position read (prepare throws on a
   // failed one and runOnTheMinute then sends nothing, or the last good list of the last 30 s), so an empty list here is a
   // real "no positions". Reads the ledgers' closed trades only; nothing that trades is touched.
   // The fresh read in prepare() has already been taken in by readGatePositions; a cached list older than the newest read
   // is ignored (readAt).
   try{
    if(Array.isArray(value?.rows)&&Array.isArray(flatPositions))await checkGateAllClosed(flatPositions,{now:at,readAt:Number.isFinite(value?.readAt)?value.readAt:at});
   }catch(e){console.warn('[ALERTS] gate all closed',e.message)}
   finally{gateSummaryBusy=false}
  },
 };
 // One run at a time (review 2026-12-06): checkGateDailyReport marks the day only after its send returns.
 let dailyBusy=false;
 const checkDaily=async()=>{
  if(!accountAlerts||dailyBusy)return;
  dailyBusy=true;
  // Gate.io 하루 손익 at 00:00 KST (user 2026-12-13 "자정마다 단타로 얼마나 벌었고 수동으로 얼마를 벌었고 총 얼마나
  // 벌었는지"): 단타 / 수동 / 합계 of the day just ended to the trade Telegram, after a fresh read of Gate's account book.
  // Read only: positions and orders, manual ones above all, are never touched.
  try{
   if(gateDailyPnl&&scalpGateExec)await accountAlerts.checkGateDailyReport({
    scalpClosed:scalpGateExec.store.closed,manualClosed:gateManualLedger?.store.closed??[],netClosed:gateNetLive?.state.closed??[],
    weakClosed:gateWeakLive?.state.closed??[],weakByDay:gateWeakLive?.state.days??null,
    daily:gateDailyPnl.status(),refresh:when=>gateDailyPnl.afterClose(when),
    flowsByDay:gateCapitalFlows?.status({limit:0})?.byDay??null,
   });
  }catch(e){console.warn('[ALERTS GATE DAILY]',e.message)}
  finally{dailyBusy=false}
 };
 cvdSrMonitor=new CvdSrAlertMonitor({
  directory:storage.dir,
  sendText:sendCvdTelegram,
  log:(...a)=>console.log('[CVD_SR]',...a),
 });
 const sendSweepTelegram=makeTopicTelegramSender(CONFIG.tgSweepToken,CONFIG.tgSweepChat,'SWEEP',sendCvdTelegram);
 sweepDivMonitor=new SweepDivAlertMonitor({
  directory:storage.dir,
  enabled:CONFIG.sweepDivAlerts,
  sendTelegram:Boolean(CONFIG.tgSweepToken),
  sendText:sendSweepTelegram,
  // Alert only: the BingX testnet scalp that took these signals is gone.
  onSignal:async()=>null,
  log:(...a)=>console.log('[SWEEP_DIV]',...a),
 });
 let sweepDivBusy=false;
 const checkSweepDivAlerts=async()=>{
  if(sweepDivBusy||!sweepDivMonitor||!sweepDivMonitor.enabled)return;
  sweepDivBusy=true;
  try{
   const baseList=CONFIG.sweepDivSymbols.length?CONFIG.sweepDivSymbols:SWEEP_DIV_DEFAULT_SYMBOLS;
   const symbols=[...new Set(baseList)].filter(s=>/^[A-Z0-9]{4,25}$/.test(s));
   await sweepDivMonitor.scanSymbols(symbols,{budget:publicReadBudget});
  }catch(e){console.warn('[SWEEP_DIV]',e?.message||'ERROR')}
  finally{sweepDivBusy=false}
 };
 if(ALIGNED_SCHEDULE&&gateLive)scheduleOnTheMinute({...gateSummaryJob,periodMs:60000,leadMs:3000});
 scheduleAligned(()=>checkDaily(),{periodMs:60000,offsetMs:2500,enabled:ALIGNED_SCHEDULE});
 setTimeout(()=>{void checkDaily()},25000).unref?.();
 if(CONFIG.sweepDivAlerts){
  scheduleAligned(()=>checkSweepDivAlerts(),{periodMs:15*60000,offsetMs:3000,enabled:ALIGNED_SCHEDULE});
  setTimeout(()=>{void checkSweepDivAlerts()},75000).unref?.();
 }
 if(CONFIG.tgToken&&CONFIG.tgChat)setInterval(()=>{void accountAlerts.pollCommands()},10000).unref?.();

 // Prices and listing check from Gate.io's tickers (the BingX ones it read before are gone).
 const onchainTickerRows=async()=>{try{return await (gateLive?.adapter?.tickerRows(30000)??[])}catch{return []}};
 onchainWhaleMonitor=new OnchainWhaleMonitor({
  directory:storage.dir,
  enabled:CONFIG.onchainMonitor,
  onlyListedSymbols:CONFIG.onchainOnlyListed,
  etherscanGapMs:220,
  maxAutoWallets:80,
  etherscanApiKey:CONFIG.onchainEtherscanKey,
  heliusApiKey:CONFIG.onchainHeliusKey,
  minUSD:CONFIG.onchainMinUSD,
  priceOf:async sym=>{
   const rows=await onchainTickerRows();
   const vs=sym.endsWith('USDT')?`${sym.slice(0,-4)}-USDT`:sym;
   const hit=rows.find(r=>r.symbol===sym||r.venueSymbol===vs||r.symbol===vs);
   return hit&&Number(hit.lastPrice)>0?Number(hit.lastPrice):null;
  },
  sendText:CONFIG.onchainTelegramAlerts?sendOnchainTelegram:async()=>{},
  log:(...a)=>console.log('[ONCHAIN]',...a),
 });
 let onchainBusy=false;
 const pollOnchain=async()=>{
  if(onchainBusy||!onchainWhaleMonitor||!onchainWhaleMonitor.enabled)return;
  onchainBusy=true;
  try{await onchainWhaleMonitor.pollOnce()}catch(e){console.warn('[ONCHAIN]',e?.message||'ERROR')}
  finally{onchainBusy=false}
 };
 let onchainHuntBusy=false;
 const continuousWhaleHunt=async()=>{
  if(onchainHuntBusy||!onchainWhaleMonitor||!onchainWhaleMonitor.enabled)return;
  onchainHuntBusy=true;
  try{
   // The day's biggest movers from Binance's 24h tickers (the BingX tickers and the crime radar it used are gone).
   const rows=Array.isArray(rawMarketTickers)?rawMarketTickers:[];
   const movers=rows
    .map(r=>({sym:String(r.symbol||'').toUpperCase().replace(/[-_]/g,''),vol:Number(r.quoteVolume||0),chg:Math.abs(Number(r.priceChangePercent??r.changePct??0))}))
    .filter(x=>x.sym.endsWith('USDT')&&x.vol>=500_000&&x.vol<=350_000_000)
    .sort((a,b)=>b.chg-a.chg)
    .slice(0,40)
    .map(x=>x.sym);
   await onchainWhaleMonitor.huntRotatingBatch([...new Set(movers)],{batchSize:2,huntTtlMs:12*3600_000,minUSD:Math.min(CONFIG.onchainMinUSD,100_000),autoRegisterTop:2,notify:false});
  }catch(e){console.warn('[ONCHAIN_HUNT]',e?.message||'ERROR')}
  finally{onchainHuntBusy=false}
 };
 if(CONFIG.onchainMonitor){
  setInterval(()=>{void pollOnchain()},CONFIG.onchainPollSec*1000).unref?.();
  setTimeout(()=>{void pollOnchain()},30000).unref?.();
  setInterval(()=>{void continuousWhaleHunt()},10*60_000).unref?.();
  setTimeout(()=>{void continuousWhaleHunt()},120_000).unref?.();
 }
 // 청산 근접 알림 (liq_alerts.mjs; user 2026-12-02 10:25 KST): the 추정 청산맵 TOP 3 clusters (1h) of BTC/ETH/SOL and every
 // real-account holding, read every 90 s under the public read budget; a message to the CVD Telegram channel when the mark
 // comes within ±1 %. Alert only (no order, no score). Off with LIQ_ALERTS=off or without the CVD Telegram bot.
 {
  const liqCfg=parseLiqAlertConfig(process.env,{telegramConfigured:Boolean(CONFIG.tgCvdToken&&(CONFIG.tgCvdChat||String(CONFIG.tgChat||'').trim()))});
  liqAlertMonitor=new LiqAlertMonitor({directory:storage.dir,config:liqCfg,sendText:sendCvdTelegram,log:(...a)=>console.warn('[LIQ_ALERT]',...a)});
  const checkLiqAlerts=async()=>{
   if(!liqAlertMonitor?.enabled)return;
   try{
    // Held positions came from BingX only (retired 2026-12-16): the watched coins alone now.
    await liqAlertMonitor.checkOnce({heldPositions:[],budget:publicReadBudget,
     fetchDistribution:sym=>liqDistributionFor(sym,{interval:liqCfg.interval,budget:publicReadBudget})});
   }catch(e){console.warn('[LIQ_ALERT]',e?.message||'ERROR')}
  };
  if(liqAlertMonitor.enabled){
   setInterval(()=>{void checkLiqAlerts()},liqCfg.checkMs).unref?.();
   const firstDelay=/^\d+$/.test(String(process.env.LIQ_ALERT_FIRST_DELAY_MS||'').trim())?Math.min(600000,Number(process.env.LIQ_ALERT_FIRST_DELAY_MS)):60000;
   setTimeout(()=>{void checkLiqAlerts()},firstDelay).unref?.();
  }
 }
 // 도미넌스·비율 알림 (dom_alerts.mjs; user 2026-12-05 16:40 KST "텔레그램 알림으로 도미넌스 다양한 거 알려줬으면 좋겠다"):
 // scheduled summary at KST 09/17/23 (DOM_REPORT_HOURS) + events (ratio 4H trend change, nearest level crossed on a
 // closed 4H candle, BTC.D / USDT.D 24h >= 1 %p) to the CVD Telegram channel. Reads the same cached CoinGecko /global and
 // Binance spot ratio cards as the 도미넌스 page (marketRatiosReport). Alert only (no order, no score). Off with
 // DOM_ALERTS=off (DOM_REPORT=off: summaries only) or without the CVD Telegram bot.
 {
  const domCfg=parseDomAlertConfig(process.env,{telegramConfigured:Boolean(CONFIG.tgCvdToken&&(CONFIG.tgCvdChat||String(CONFIG.tgChat||'').trim()))});
  domAlertMonitor=new DomAlertMonitor({directory:storage.dir,config:domCfg,sendText:sendCvdTelegram,log:(...a)=>console.warn('[DOM_ALERT]',...a)});
  const domTick=async()=>{
   if(!domAlertMonitor?.enabled)return;
   try{
    await domAlertMonitor.tick({budget:spotReadBudget,fetchSnapshot:async()=>{
     const ratios=await marketRatiosReport();
     loadDominanceCache();
     const g=dominanceCache.global;
     return {ratios,global:g,globalAt:dominanceCache.at||null,deltas:g?computeDominanceDeltas(g,dominanceCache.history):null};
    }});
   }catch(e){console.warn('[DOM_ALERT]',e?.message||'ERROR')}
  };
  if(domAlertMonitor.enabled){
   scheduleAligned(()=>domTick(),{periodMs:60000,offsetMs:4000,enabled:ALIGNED_SCHEDULE});
   const firstDelay=/^\d+$/.test(String(process.env.DOM_ALERT_FIRST_DELAY_MS||'').trim())?Math.min(600000,Number(process.env.DOM_ALERT_FIRST_DELAY_MS)):90000;
   setTimeout(()=>{void domTick()},firstDelay).unref?.();
  }
 }
 // 주도권 변경 알림 (lead_alerts.mjs; user 2026-12-05 17:19 KST "실시간으로 도미넌스가 우세한 거를 알려주면 좋겠어 btc eth sol 과
 // 비교를 해서"): the 도미넌스 page's real-time 1H·4H BTC·ETH·SOL comparison (#470, public/live_leader.js) ranked per
 // timeframe every 30 s from the cached market-ratios 1H/4H references and the live quotes the page gets; a message to the
 // CVD Telegram channel when a timeframe's confirmed #1 changes (gap + hold, cooldown, daily cap). Alert only (no order,
 // no score). Off with LEAD_ALERTS=off or without the CVD Telegram bot.
 {
  const leadCfg=parseLeadAlertConfig(process.env,{telegramConfigured:Boolean(CONFIG.tgCvdToken&&(CONFIG.tgCvdChat||String(CONFIG.tgChat||'').trim()))});
  leadAlertMonitor=new LeadAlertMonitor({directory:storage.dir,config:leadCfg,sendText:sendCvdTelegram,log:(...a)=>console.warn('[LEAD_ALERT]',...a)});
  const leadTick=async()=>{
   if(!leadAlertMonitor?.enabled)return;
   try{
    await leadAlertMonitor.tick({budget:spotReadBudget,peekReport:()=>marketRatiosLast,fetchReport:()=>marketRatiosReport(),getLive:()=>leadLiveInputs()});
   }catch(e){console.warn('[LEAD_ALERT]',e?.message||'ERROR')}
  };
  if(leadAlertMonitor.enabled){
   scheduleAligned(()=>leadTick(),{periodMs:leadCfg.checkMs,offsetMs:2000,enabled:ALIGNED_SCHEDULE});
   const firstDelay=/^\d+$/.test(String(process.env.LEAD_ALERT_FIRST_DELAY_MS||'').trim())?Math.min(600000,Number(process.env.LEAD_ALERT_FIRST_DELAY_MS)):60000;
   setTimeout(()=>{void leadTick()},firstDelay).unref?.();
  }
 }
 // The crime radar and the nightly BingX signal replay read BingX data only and are gone with BingX (2026-12-16).
 // One-year replay of the Gate.io real-account scalp (replay only, user 2026-12-12 22:15 KST "기간도 매우 길게"): Binance
 // public 5m candles of the 40 most traded coins, split by BTC market condition, day loss limits 5/10/20 %/none compared.
 // Once per LONG_BACKTEST_VERSION in a niced child process (scripts/long-backtest.mjs, 768 MB cap, about 1 read/s),
 // never 02:30-05:00 KST (nightly backtest). The child gets the replay settings only, no key. Report: latest.json
 // longBacktest. Off: LONG_BACKTEST=off.
 longBacktest=new LongBacktestJob({
  directory:storage.dir,
  enabled:process.env.LONG_BACKTEST!=='off',
  payload:()=>{const c=SCALP_GATE_EXEC.mode==='LIVE'?SCALP_GATE_EXEC:SCALP_LIVE_EXEC;
   return {replay:ladderReplayConfig(c,{name:'gate'}),detect:{settings:c.settings,zoneSignals:c.zoneSignals,zoneMinMovePct:c.zoneMinMovePct},currentDayStopPct:c.dailyRealizedLossPct??10}},
  onDone:()=>{try{reportsDirty=true}catch{}},
  log:(...a)=>console.log('[LONG_BACKTEST]',...a),
 });
 const longTick=()=>{try{const r=longBacktest.tick();if(r.started)reportsDirty=true}catch(e){console.warn('[LONG_BACKTEST]',e?.message||'ERROR')}};
 setTimeout(longTick,6*60_000).unref?.();
 setInterval(longTick,10*60_000).unref?.();
 process.once('exit',()=>{try{longBacktest?.stop()}catch{}});

 // Multi-year factor study of the same scalp (replay only, user 2026-12-13 07:40 KST "모든 요인들을 다 1년 이상의 백테스트로
 // 검증", "1년보다 길면 길수록 좋다", "오래 걸려도 상관없으니까 신뢰성있게"): Binance public 5m candles, the most
 // traded coins of each month (as many as the live Gate scan, 120) chosen on the month before (delisted coins included), every condition switched one at a time,
 // v3 (user 2026-12-14 "기간을 줄여도 돼 1~2년 정도로?", "두 번에 나눠서"): 2025 onward, trained on 2025 and checked on 2026; part 1 (latest.json longStudy.part1) without the 21 detection-rule changes, then part 2 with them. Once per LONG_STUDY_VERSION in a niced child (scripts/long-study.mjs,
 // heap cap, a read every 0.25 s at most, pauses at a Binance weight of 1500/min); stops while the nightly backtest or the one-year replay runs and goes on
 // from its saved quarters. Replay settings only, no key. Live settings unchanged.
 // Report: latest.json longStudy. Off: LONG_STUDY=off.
 // STUDY_UNIVERSE stays 120: the studies ran for days on that list, and the real account's 200 (2026-12-22) must not restart them.
 longStudy=new LongStudyJob({
  directory:storage.dir,
  enabled:process.env.LONG_STUDY!=='off',
  payload:()=>{const c=SCALP_GATE_EXEC.mode==='LIVE'?SCALP_GATE_EXEC:SCALP_LIVE_EXEC;
   return {replay:ladderReplayConfig(c,{name:'gate'}),detect:{settings:c.settings,zoneSignals:c.zoneSignals,zoneMinMovePct:c.zoneMinMovePct},currentDayStopPct:c.dailyRealizedLossPct??10,
    options:{universeSize:STUDY_UNIVERSE}}},
  busy:()=>longBacktest?.status?.().status==='RUNNING',
  onDone:()=>{try{reportsDirty=true}catch{}},
  log:(...a)=>console.log('[LONG_STUDY]',...a),
 });
 const studyTick=()=>{try{if(gateSlotStudy?.child||gatePolicyStudy?.child||gateStrategyStudy?.child||gateDefenseStudy?.child||gateComboStudy?.child||gatePreparationStudy?.child||gateC4Study?.child||gateAtrStudy?.child||gateCounterStudy?.child||gateReboundStudy?.child)return;const r=longStudy.tick();if(r.started)reportsDirty=true}catch(e){console.warn('[LONG_STUDY]',e?.message||'ERROR')}};
 setTimeout(studyTick,8*60_000).unref?.();
 setInterval(studyTick,60_000).unref?.();
 process.once('exit',()=>{try{longStudy?.stop()}catch{}});
}
const paper=new PaperEngine(persisted.paper,{settings:{...(persisted.paperSettings||{}),maxRiskUSD:CONFIG.maxRiskUSD,maxPositions:CONFIG.paperMaxPositions,maxPerDirection:CONFIG.paperMaxPositions/2,requireExecutionVenue:true,TP1_MOVE_STOP_TO_BREAKEVEN:persisted.paperSettings?.TP1_MOVE_STOP_TO_BREAKEVEN??process.env.TP1_MOVE_STOP_TO_BREAKEVEN!=='false',TP1_BREAKEVEN_MODE:persisted.paperSettings?.TP1_BREAKEVEN_MODE??process.env.TP1_BREAKEVEN_MODE??'ENTRY_FILL'},onChange:store=>{save({...persisted,paper:store});send('paper',{event:'updated',at:Date.now()});},onEvent:event=>{if(CONFIG.paperTrading)emitPaperNotice(event)}});
paperRef=paper;

// ---- Execution venue books (Gate.io) ----------------------------------------------
// Latest validated book per venue+symbol. Refreshed for technically qualified setups
// and for every paper record executed on a venue; each refresh also moves those records.
const venueBooks=new Map();
function venueEntry(venue,symbol){
 return {contract:venueQuotes.clients[venue]?.contracts?.get(symbol)??null,book:venueBooks.get(venue+':'+symbol)??null};
}
// Concurrent callers share one request per venue+symbol, and a book younger than
// maxAgeMs is reused, so analysis and the paper loop do not queue duplicate calls.
const venueBookPending=new Map();
async function refreshVenueBook(venue,symbol,{maxAgeMs=0}={}){
 const key=venue+':'+symbol,cached=venueBooks.get(key);
 if(maxAgeMs>0&&cached&&Date.now()-cached.receivedAt<maxAgeMs)return cached;
 if(venueBookPending.has(key))return venueBookPending.get(key);
 const task=(async()=>{
  const client=venueQuotes.clients[venue];
  if(!client)return null; // a BingX record from before 2026-12-16: no BingX client any more
  try{
   const contracts=await (client.contractsFor?client.contractsFor(symbol):client.loadContracts());if(!contracts.has(symbol))return null;
   const book=await client.book(symbol);venueBooks.set(key,book);
   if(venueBooks.size>1000){const oldest=venueBooks.keys().next().value;if(oldest&&oldest!==key)venueBooks.delete(oldest)}
   return book;
  }catch(error){state.venueError=`${venue} ${symbol}: ${error.code||error.message}`;return null}
 })();
 venueBookPending.set(key,task);
 try{return await task}finally{venueBookPending.delete(key)}
}
function feedPaperFromVenue(venue,symbol,book){
 if(!book?.ok||!Number.isFinite(book.mid))return;
 // Re-checks the symbol's approval on every venue quote: this publishes final signals (and so live
 // entries) also for coins without a Binance price feed, with or without paper trading.
 const entryAllowed=cryptoEntryAllowed(symbol,Date.now());
 if(CONFIG.paperTrading)paper.onPrice('CRYPTO',symbol,book.mid,book.sourceTime,{venue,halfSpreadBps:book.spreadBps/2,quoteFresh:true,entryAllowed});
}
let venueRefreshActive=false,venueRefreshCycle=0;
async function refreshVenueExecution(){
 if(venueRefreshActive)return;venueRefreshActive=true;
 try{
  const now=Date.now(),held=new Map(),cand=new Map(CONFIG.paperVenues.map(v=>[v,new Set()]));
  const add=(map,v,s)=>{if(!map.has(v))map.set(v,new Set());map.get(v).add(s)};
  // Open/pending positions always get a quote every cycle (stops and TPs depend on it), including
  // positions on a venue that is now on hold, until they close.
  if(CONFIG.paperTrading)for(const record of [...paper.store.pending,...paper.store.open]){const v=record.executionVenue;if(v&&venueQuotes.clients[v])add(held,v,record.symbol)}
  for(const row of state.analyses.values())if(row.technicalQualified===true&&row.executionVenue&&cand.has(row.executionVenue)&&now-row.scannedAt<2*3600000)
   add(cand,row.executionVenue,row.symbol);
  // Held symbols first, then new candidates up to
  // about 4 requests per venue per cycle (at least 1), rotating so every candidate is quoted in turn.
  venueRefreshCycle++;
  const venues=new Set([...held.keys(),...cand.keys()]);
  await Promise.all([...venues].map(async venue=>{
   const mine=held.get(venue)??new Set(),rest=[...(cand.get(venue)??[])].filter(s=>!mine.has(s));
   const start=rest.length?(venueRefreshCycle*2)%rest.length:0,pick=[...rest.slice(start),...rest.slice(0,start)].slice(0,Math.max(1,4-mine.size));
   for(const symbol of [...mine,...pick]){const book=await refreshVenueBook(venue,symbol);if(book)feedPaperFromVenue(venue,symbol,book)}
  }));
  state.venueRefreshAt=Date.now();state.executionRefreshAt=state.venueRefreshAt;
 }finally{venueRefreshActive=false}
}
setInterval(()=>{refreshVenueExecution().catch(e=>console.warn('[VENUE REFRESH]',e?.message))},CONFIG.venueRefreshMs).unref?.();

async function binance(url,ttl=30000){
 const cache=apiCache.get(url);
 if(cache && cache.until>Date.now())return cache.data;
 if(cache?.pending)return cache.pending;
 const task=(async()=>{
  const budget=publicReadBudget.reserve(url);if(!budget.ok)throw Error(budget.code);
  const ctrl=new AbortController();const timeout=setTimeout(()=>ctrl.abort(),12000);
  try {
   const r=await fetch('https://fapi.binance.com'+url,{signal:ctrl.signal,headers:{'User-Agent':'SignalLab/1.0','Accept':'application/json'}});
   if(!r.ok){publicReadBudget.rateLimited(r.status,r.headers?.get?.('retry-after'));if(r.status===451||r.status===403)klineStream.noteHttpStatus(r.status);throw Error(`Binance HTTP ${r.status}: 공개 조회 일시 보류`);}
   const data=await r.json();apiCache.set(url,{data,until:Date.now()+ttl});state.rest='connected';return data;
  } finally{clearTimeout(timeout)}
 })();
 apiCache.set(url,{data:cache?.data,until:0,pending:task});
 if(apiCache.size>1200){for(const [key,value]of apiCache){if(!value.pending&&value.until<Date.now())apiCache.delete(key);if(apiCache.size<=1000)break}}
 try{return await task;}catch(e){
  if(apiCache.get(url)?.pending===task){if(cache?.data)apiCache.set(url,{data:cache.data,until:0});else apiCache.delete(url)}
  const msg=String(e?.message||'');
  const localOrSymbol=/^(?:BINANCE_PUBLIC_WEIGHT_BUDGET|BINANCE_PUBLIC_COOLDOWN)$/.test(msg)||/^Binance HTTP 40[04]\b/.test(msg);
  if(!localOrSymbol){state.rest='offline';state.error=msg}
  throw e;
 }
}
const exchangeInfo=()=>binance('/fapi/v1/exchangeInfo',15*60*1000);
// 고래 매물대 (whale_zones.mjs, user 2026-11-25 09:51 "단타에선 CVD 활용 방법이 매물대를 보는 거라고 생각하면 편할 것 같고"):
// Binance-listed coins only. One WhaleTradeStore for the process keeps each symbol's whale-class trades and reads only newer
// trades (then older ones back to the lookback start) on the shared PublicReadBudget: weight 20 a page, at most
// SCALP_WHALE_ZONE_MAX_PAGES pages a call, stops above 60 % of the budget, same symbol at most every 30 s, dropped after
// 15 min unused. Read with budgetedPublicRead, not binance(): a failed side read must not set state.rest='offline' /
// state.error (that blocks cryptoEntryAllowed and the paper scalp) nor keep pages in apiCache (review 2026-11-25).
// Edges scaled by the coin's 24h quote volume against BTC from the scanner's cached 24h tickers (no extra read).
const whaleTradeStore=new WhaleTradeStore();
// Public Binance volume only. Keep the study out of the live score cache and leave 60% of the request budget free.
if(gateFlow){
 const flowCache=new WhaleTradeStore({maxSymbols:6});
 const busy=()=>Boolean(scalpGateExec.scanning||updateGate.updating||updateGate.paused||!scalpGateExec.armed);
 let lastBucket=null;
 setInterval(()=>{
  if(!scalpGateExec.scanning)gateFlow.flush();
  const now=Date.now(),bucket=Math.floor(now/300000),remaining=300000-now%300000;
  if(remaining>42000||remaining<18000||lastBucket===bucket||busy()||!gateKlineStream?.enabled)return;
  lastBucket=bucket;
  const symbols=activeMovers(gateKlineStream.forming,scalpGateExec.pxHist,scalpGateExec.universe,now).filter(s=>state.activeSet.has(s));
  void gateFlow.warm(symbols,symbol=>flowCache.read(symbol,{
   request:url=>budgetedPublicRead(url,{budget:publicReadBudget,timeoutMs:1800}),budget:()=>publicReadBudget.snapshot(),
   thresholds:whaleZoneThresholds(symbol,SCALP_GATE_EXEC.whaleCvdScale??'auto'),
   lookbackMs:whaleZoneLookbackMs(SCALP_GATE_EXEC.whaleZoneHours),reservePct:60,maxPages:5,deadlineMs:2300,
  }),busy).catch(()=>{});
 },15000).unref?.();
 process.once('exit',()=>gateFlow.flush());
}
function whaleZoneThresholds(symbol,scale){
 const qv=sym=>Number((rawMarketTickers||[]).find(t=>t?.symbol===sym)?.quoteVolume)||null;
 return whaleThresholds({mode:scale,quoteVolume24h:qv(symbol),referenceQuoteVolume24h:qv(WHALE_CVD_DEFAULTS.referenceSymbol)});
}
function scalpWhaleZones(symbol,{lookbackMs,endMs,scale='auto',maxPages=WHALE_ZONE_DEFAULTS.maxPages,reservePct=WHALE_ZONE_DEFAULTS.reservePct,deadlineMs=WHALE_ZONE_DEFAULTS.timeoutMs}={}){
 if(!state.activeSet.has(symbol))return {ok:false,error:'NOT_ON_BINANCE'};
 return whaleTradeStore.read(symbol,{request:url=>budgetedPublicRead(url,{budget:publicReadBudget,timeoutMs:WHALE_ZONE_DEFAULTS.timeoutMs}),budget:()=>publicReadBudget.snapshot(),
  thresholds:whaleZoneThresholds(symbol,scale),lookbackMs,endMs,maxPages,reservePct,deadlineMs});
}
// ATR(1H) for GET /api/whale-zones (bin width / K): Binance 1H klines (weight 1) on the same budget path, 5 min per symbol.
const whaleAtrCache=new Map();
async function whaleZoneAtr(symbol){
 const hit=whaleAtrCache.get(symbol);if(hit&&Date.now()-hit.at<5*60000)return hit.atr;
 let atr=null;
 try{atr=ladderAtrPct(await budgetedPublicRead(`/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1h&limit=40`,{budget:publicReadBudget,timeoutMs:3000}),{now:Date.now()})}catch{}
 whaleAtrCache.set(symbol,{at:Date.now(),atr});if(whaleAtrCache.size>60)whaleAtrCache.delete(whaleAtrCache.keys().next().value);
 return atr;
}
const market24=()=>binance('/fapi/v1/ticker/24hr',75000);
const klines=(symbol,interval,limit=150)=>binance(`/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`,interval==='4h'?170000:interval==='1h'?54000:20000);
// Closed-candle readers (callers that drop the in-progress candle themselves): the WebSocket cache first, else klines().
const closedKlines=(symbol,interval,limit)=>closedCandlesFirst({cache:KLINE_STREAM_ON?klineCache:null,symbol,interval,limit,now:Date.now(),rest:klines});
// Binance alone defines crypto listings, prices and analysis. TradFi collection is disabled.
function marketFailure(error){
 state.rest='offline';state.marketError=String(error?.message||error);state.error='Binance 데이터 검증 지연: '+state.marketError;
 state.marketRetryCount++;state.marketLastRetry=Date.now();state.scanMode=state.activeSymbols.length?'binance-stale':'waiting';
 refreshLiveSubscriptions();send('status',getStatus());
}
async function loadMarket(){
 try{
  const [info,tickers]=await Promise.all([exchangeInfo(),market24()]),joined=binancePerpetualMarkets(info,tickers);
  if(!joined.markets.length)throw Error('TRADING USDT 무기한 선물 목록 없음');
  rawMarketTickers=tickers;marketStatsReceivedAt=Date.now();state.ranked=joined.markets;state.binancePerps=joined.binancePerps;
  state.researchRanked=[];state.researchSymbols=[];state.researchSet=new Set();
  state.activeSymbols=joined.markets.map(x=>x.symbol);state.activeSet=new Set(state.activeSymbols);
  for(const row of joined.markets){const old=state.quotes.get(row.symbol);state.quotes.set(row.symbol,{...row,
   price:old?.priceAt>row.priceAt?old.price:row.price,priceAt:old?.priceAt>row.priceAt?old.priceAt:row.priceAt});}
  state.lastMarket=Date.now();state.lastMarketListings=Date.now();state.lastValidatedAt=Date.now();
  state.rest='connected';state.scanMode='binance-usdt-perpetual';state.error='';state.marketError='';state.marketRetryCount=0;
  refreshLiveSubscriptions();send('market',{at:state.lastMarket,markets:state.ranked,watchlist:persisted.watchlist,analysisVenue:'BINANCE'});send('status',getStatus());return state.ranked;
 }catch(error){marketFailure(error);if(!state.ranked.length)throw error;return state.ranked}
}
async function refreshMarketStats(){
 if(marketStatsReceivedAt&&Date.now()-marketStatsReceivedAt<60000)return;
 if(marketStatsPending)return marketStatsPending;
 marketStatsPending=(async()=>{rawMarketTickers=await market24();marketStatsReceivedAt=Date.now()})();
 try{await marketStatsPending}finally{marketStatsPending=null}
}
async function tgNotify(s){
 const chat_id=CONFIG.tgScannerChat||CONFIG.tgChat.trim();
 if(!CONFIG.tgToken||!chat_id)return;
 if(persisted.notifySettings?.telegramSignals===false)return; // switched off in 알림 설정
 try{
 // Final-results API is the source of truth. Any later quote/venue rejection
 // suppresses delivery even if an earlier scan approved the same candle.
 const matched=finalTelegramMatch(s,relevantSignals(),getSignalScorePolicy().finalMinScore);
 if(!matched)return;
 const urls=state.activeSet.has(matched.symbol)?officialMarketLinks(matched.symbol):null;
 if(!urls){console.warn('Telegram suppressed: market link not verified',s.symbol);return}
 const paperPosition=paper.store.open.find(p=>p.key===signalKey({market:'CRYPTO',symbol:matched.symbol,direction:matched.direction,pattern:matched.pattern,barAt:matched.patternConfirmedAt}));
 const payload={chat_id,...telegramMessage(matched,urls,{paperPosition})};
  const r=await telegramPost(payload);
  if(!r.ok)console.error('Telegram HTTP',r.status);
  // Candle close (patternConfirmedAt = the 1H close time, ms .999) -> final signal sent.
  else barLatency.record({kind:'SIGNAL',symbol:matched.symbol,interval:'1h',barCloseAt:Math.ceil((Number(matched.patternConfirmedAt)+1)/1000)*1000,path:state.analyses.get(matched.symbol)?.candleSource});
 }catch{console.error('Telegram delivery unconfirmed')}
}
// Shared Bot API transport for chat verification and posting notices (with IPv4 fallback & safe HTML truncation).
function telegramPost(payload,{ipv4=false,method='sendMessage'}={}){
 const botToken=payload?._botToken||CONFIG.tgToken;
 const priority=Number.isFinite(payload?._priority)?payload._priority:TELEGRAM_PRIORITY.NORMAL;
 let body=payload&&(Object.hasOwn(payload,'_botToken')||Object.hasOwn(payload,'_priority'))?(()=>{const {_botToken:_,_priority:__,...rest}=payload;return rest})():payload;
 if(typeof body?.text==='string'&&body.text.length>4096){
  let txt=body.text.slice(0,4080);
  if(String(body.parse_mode||'').toUpperCase()==='HTML'){
   txt=txt.replace(/<[^>]*$/,'');
   const open=[];
   for(const m of txt.matchAll(/<(\/?)(b|i|u|s|code|pre|a|blockquote)\b[^>]*>/gi)){
    const tag=m[2].toLowerCase();
    if(m[1]==='/'){const idx=open.lastIndexOf(tag);if(idx>=0)open.splice(idx,1)}else open.push(tag);
   }
   txt+='…'+open.reverse().map(t=>`</${t}>`).join('');
  }else txt+='…';
  body={...body,text:txt};
 }
 const rawPost=(p,{ipv4:useV4=false,method:m='sendMessage'}={})=>{
  const u=`https://api.telegram.org/bot${botToken}/${m}`;
  return useV4&&typeof postTelegramIPv4==='function'
   ?postTelegramIPv4(u,p)
   :fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(p),signal:AbortSignal.timeout(10000)});
 };
 const direct=arguments.length>=2;
 const run=()=>{
  if(ipv4||method!=='sendMessage'||direct||typeof createTelegramNetworkRecovery!=='function'||typeof postTelegramIPv4!=='function')return rawPost(body,{ipv4,method});
  if(!telegramPost._shared)telegramPost._shared=createTelegramNetworkRecovery((p,o)=>rawPost(p,o));
  return telegramPost._shared(body).then(({response,error})=>{
   if(response)return response;
   throw Object.assign(Error(error||'TELEGRAM_SEND_FAILED'),{code:error||'TELEGRAM_SEND_FAILED'});
  });
 };
 if(!telegramQueue||method!=='sendMessage')return run();
 return telegramQueue.enqueue(run,{key:telegramLane(botToken,body?.chat_id),priority});
}


const SERVER_BOOT_ID=String(Date.now());
let updateCheckPromise=null;
const GIT_UPDATE=gitUpdateAvailable(__dirname);
let updateJob={active:false,pct:0,label:''};
function emitUpdateProgress(){
 try{send('update-progress',{...updateJob,...appVersion,bootId:SERVER_BOOT_ID})}catch{}
}
// One update run, from the dashboard button or the automatic check (user 2026-11-16: "업데이트가 감지되면
// 자동 업데이트"). Never restarts in the middle of an order: new orders stop first, the restart waits until
// every executor is idle (no order, cancel or position check running), at most 10 minutes.
async function runGitUpdate(source='button'){
 if(updateJob.active)return {status:409,body:{error:'UPDATE_IN_PROGRESS',message:'업데이트가 이미 진행 중입니다.'}};
 clearScheduledAutoUpdate();
 const step=(pct,label)=>{updateJob={...updateJob,active:true,pct:Math.max(updateJob.pct||0,Math.round(pct*10)/10),label,at:Date.now()};emitUpdateProgress()};
 updateJob={active:true,pct:0,label:source==='auto'?'자동 업데이트 시작':'업데이트 시작',source,fromDisplayVersion:appVersion.displayVersion,startedAt:Date.now()};step(2,'GitHub에서 새 버전 확인');
 try{
  const nodeCheck=file=>new Promise((ok,fail)=>execFile(process.execPath,['--check',file],{timeout:30000},e=>e?fail(Error(path.basename(file)+': '+(String(e.message).split('\n')[1]||'문법 오류'))):ok()));
  // Every file parses, every import resolves, and server.mjs links with all its named imports
  // (link_check.mjs loads the modules without running them).
  const linkCheck=root=>new Promise((ok,fail)=>execFile(process.execPath,['--no-warnings','--experimental-vm-modules',path.join(root,'link_check.mjs'),path.join(root,'server.mjs')],{timeout:60000},(e,out,err)=>e?fail(Error(String(err||e.message).trim().split('\n').pop())):ok()));
  const result=await gitApply(__dirname,{onStep:(s,check)=>{
   if(s==='fetched'){updateJob={...updateJob,toDisplayVersion:check.latestDisplayVersion};step(12,'새 버전 받는 중')}
   else step(25,'새 버전 적용 · 파일 검사 시작');
  },
   checkSyntax:async root=>{await checkTree(root,{nodeCheck,onFile:(i,n)=>step(25+55*i/n,`파일 검사 ${i}/${n}`)});step(82,'모듈 연결 검사');await linkCheck(root);step(86,'검사 통과')}});
  if(result.state!=='applied'){updateJob={active:false,pct:100,label:result.state==='current'?'이미 최신 버전':'업데이트 중단',state:result.state,source,at:Date.now()};emitUpdateProgress();if(source==='auto'&&result.state!=='current')updateNotice({text:formatUpdateErrorNotice({kind:'aborted',source,state:result.state,message:result.message,html:true}),parse_mode:'HTML'});return {status:result.ok?200:409,body:result}}
  // Smart no-restart path: when only UI (public/*), self-restarting copy_listener.py, docs, or tests changed,
  // apply on disk without restarting server.mjs or pausing live/testnet trading for even 1 second.
  if(result.restartRequired===false){
   const prevVer=result.fromDisplayVersion||appVersion.displayVersion;
   appVersion.displayVersion=result.toDisplayVersion||headDisplayVersionSync(__dirname)||appVersion.displayVersion;
   updateJob={active:false,pct:100,label:'완료 (무중단 적용)',state:'applied',noRestart:true,uiChanged:result.uiChanged===true,listenerChanged:result.listenerChanged===true,fromDisplayVersion:prevVer,toDisplayVersion:appVersion.displayVersion,source,at:Date.now()};
   emitUpdateProgress();
   console.log('[UPDATE]',source,result.from,'→',result.to,'applied without server restart',(result.changedFiles||[]).join(', '));
   try{
    const ev=detectPostUpdateNotice({dir:storage.dir,appVersion,marker:{at:Date.now(),from:result.from,to:result.to,fromDisplayVersion:prevVer,toDisplayVersion:appVersion.displayVersion,changes:(result.changes||[]).slice(0,8).map(c=>c.subject),source},restored:['무중단 적용 (서버 재시작 없음)']});
    if(ev)void (async()=>{try{const changes=await localizeUpdateChanges(ev.changes,{translate:googleTranslate});updateNotice({text:formatUpdateCompletedNotice({...ev,changes,html:true}),parse_mode:'HTML'})}catch(e){console.warn('[UPDATE NOTICE]',e.message)}})();
   }catch(e){console.warn('[UPDATE NOTICE]',e.message)}
   return {status:200,body:{...result,noRestart:true}};
  }
  // Backend code changed: pause new entries only right before the brief restart window (88% -> 100%).
  updateGate.updating=true;
  // Gate.io scalp re-arms itself at boot from its own store (autoRearm), not from this marker.
  const writeMarker=()=>{
   try{fs.writeFileSync(path.join(storage.dir,'rearm-after-update.json'),JSON.stringify({at:Date.now(),from:result.from,to:result.to,fromDisplayVersion:result.fromDisplayVersion||appVersion.displayVersion,toDisplayVersion:result.toDisplayVersion||null,changes:(result.changes||[]).slice(0,8).map(c=>c.subject),source}))}catch{}};
  console.log('[UPDATE]',source,result.from,'→',result.to,'waiting for idle, then restarting');step(88,'진행 중인 주문 작업이 끝나기를 기다리는 중');
  (async()=>{for(let i=0;i<1200&&!allIdle();i++)await new Promise(r=>setTimeout(r,500));updateGate.paused=true;
   // Paused only once idle; if never idle in 10 minutes the restart waits for the next try.
   if(allIdle()){writeMarker();step(92,'서버 재시작');process.kill(process.pid,'SIGTERM')}else{updateGate.paused=false;updateGate.updating=false;updateJob={...updateJob,active:false,state:'postponed',label:'주문 완료 후 자동 재시작 예정',at:Date.now()};emitUpdateProgress();pendingRestart={writeMarker,from:result.from,to:result.to,toDisplayVersion:result.toDisplayVersion||null,source};try{fs.rmSync(path.join(storage.dir,'rearm-after-update.json'),{force:true})}catch{}console.warn('[UPDATE] not idle for 10 min, restart postponed (code is on disk, applied at the next restart)')}})();
  return {status:200,body:{...result}};
 }catch(e){updateJob={active:false,pct:100,label:'업데이트 실패',error:e.message,source,at:Date.now()};emitUpdateProgress();updateGate.updating=false;if(source==='auto')updateNotice({text:formatUpdateErrorNotice({kind:'failed',source,state:'failed',message:e.message,html:true}),parse_mode:'HTML'});return {status:502,body:{error:e.message}}}
}
function updateNotice(text){try{if(CONFIG.tgToken&&CONFIG.tgChat)telegramPost({chat_id:CONFIG.tgChat,...(typeof text==='object'&&text?text:{text}),disable_web_page_preview:true}).catch(()=>{})}catch{}}
// Automatic update (AUTO_UPDATE=off disables): GitHub is checked every AUTO_UPDATE_EVERY_MS; a new version is
// applied with the same checks as the button. A failed version is not retried until a newer one appears.
const AUTO_UPDATE=!/^(off|0|false|no)$/i.test(String(process.env.AUTO_UPDATE||'on'));
// Checked every 2 minutes (user 2026-11-16: 10 felt slow); AUTO_UPDATE_EVERY_MIN 1~60.
const AUTO_UPDATE_EVERY_MS=Math.max(1,Math.min(60,Number(process.env.AUTO_UPDATE_EVERY_MIN)||2))*60000;
// Apply detected updates immediately by default (AUTO_UPDATE_DELAY_MIN 0~30, default 0).
const rawAutoDelay=process.env.AUTO_UPDATE_DELAY_MIN;
const AUTO_UPDATE_DELAY_MS=Math.max(0,Math.min(30,rawAutoDelay!==undefined&&rawAutoDelay!==''&&Number.isFinite(Number(rawAutoDelay))?Number(rawAutoDelay):0))*60000;
let autoUpdateFailedAt=null,pendingRestart=null,scheduledAutoUpdate=null;
function scheduledUpdateSnapshot(s=scheduledAutoUpdate){
 if(!s)return null;
 return {latest:s.latest,latestDisplayVersion:s.latestDisplayVersion||null,changesCount:s.changesCount||0,detectedAt:s.detectedAt,scheduledAt:s.scheduledAt,waitingIdle:s.waitingIdle===true};
}
function emitUpdateSchedule(){
 try{send('update-schedule',{scheduled:scheduledUpdateSnapshot(),bootId:SERVER_BOOT_ID})}catch{}
}
function clearScheduledAutoUpdate(){
 if(!scheduledAutoUpdate)return;
 if(scheduledAutoUpdate.timer)clearTimeout(scheduledAutoUpdate.timer);
 scheduledAutoUpdate=null;
 emitUpdateSchedule();
}
async function triggerScheduledAutoUpdate(){
 const s=scheduledAutoUpdate;
 if(!s)return;
 if(updateJob.active){clearScheduledAutoUpdate();return}
 if(!allIdle()||scalpGateExec?.scanning){
  s.waitingIdle=true;
  s.timer=setTimeout(()=>{void triggerScheduledAutoUpdate()},5000);
  s.timer.unref?.();
  emitUpdateSchedule();
  return;
 }
 const targetLatest=s.latest;
 clearScheduledAutoUpdate();
 const r=await runGitUpdate('auto');
 if(r.status>=400&&!(r.status===409&&(r.body?.error==='UPDATE_IN_PROGRESS'||r.body?.error==='ORDER_IN_PROGRESS')))autoUpdateFailedAt=targetLatest;
}
function scheduleAutoUpdate(check,{waitingIdle=false}={}){
 if(!GIT_UPDATE||!AUTO_UPDATE||updateJob.active||!check||check.state!=='available'||check.latest===autoUpdateFailedAt)return false;
 if(AUTO_UPDATE_DELAY_MS<=0&&!waitingIdle)return false;
 const now=Date.now();
 const changesCount=Array.isArray(check.changes)?check.changes.length:0;
 if(scheduledAutoUpdate){
  const changed=scheduledAutoUpdate.latest!==check.latest||scheduledAutoUpdate.latestDisplayVersion!==(check.latestDisplayVersion||null)||scheduledAutoUpdate.changesCount!==changesCount||(waitingIdle&&!scheduledAutoUpdate.waitingIdle);
  scheduledAutoUpdate.latest=check.latest;
  scheduledAutoUpdate.latestDisplayVersion=check.latestDisplayVersion||null;
  scheduledAutoUpdate.changesCount=changesCount;
  if(waitingIdle)scheduledAutoUpdate.waitingIdle=true;
  if(changed)emitUpdateSchedule();
  return true;
 }
 const delayMs=waitingIdle?5000:AUTO_UPDATE_DELAY_MS;
 const scheduledAt=now+(waitingIdle?0:AUTO_UPDATE_DELAY_MS);
 scheduledAutoUpdate={
  latest:check.latest,
  latestDisplayVersion:check.latestDisplayVersion||null,
  changesCount,
  detectedAt:now,
  scheduledAt,
  waitingIdle:waitingIdle===true,
  timer:setTimeout(()=>{void triggerScheduledAutoUpdate()},delayMs),
 };
 scheduledAutoUpdate.timer.unref?.();
 console.log('[UPDATE] 새 버전 확인:',check.latestDisplayVersion||check.latest,waitingIdle?'— 진행 중인 작업 완료 즉시 자동 업데이트 예정':`— ${Math.round(AUTO_UPDATE_DELAY_MS/60000)}분 후 자동 업데이트 예정`);
 emitUpdateSchedule();
 return true;
}
if(GIT_UPDATE&&AUTO_UPDATE)setInterval(async()=>{
 try{if(updateJob.active)return;
  // A restart postponed earlier (never idle for 10 minutes): the new code is on disk; restart now when idle.
  if(pendingRestart){if(!allIdle()||scalpGateExec?.scanning)return;updateGate.updating=true;updateGate.paused=true;if(allIdle()){console.log('[UPDATE] postponed restart',pendingRestart.from,'→',pendingRestart.to);updateJob={active:true,pct:92,label:'서버 재시작',source:pendingRestart.source||'auto',fromDisplayVersion:appVersion.displayVersion,toDisplayVersion:pendingRestart.toDisplayVersion||null,at:Date.now()};emitUpdateProgress();pendingRestart.writeMarker();process.kill(process.pid,'SIGTERM');return}updateGate.paused=false;updateGate.updating=false;return}
  const c=await gitCheck(__dirname);
  if(c?.state==='current'){clearScheduledAutoUpdate();return}
  if(c?.state!=='available'||c.latest===autoUpdateFailedAt)return;
  if(AUTO_UPDATE_DELAY_MS>0){scheduleAutoUpdate(c);return}
  if(!allIdle()||scalpGateExec?.scanning){scheduleAutoUpdate(c,{waitingIdle:true});return}
  const r=await runGitUpdate('auto');
  if(r.status>=400&&!(r.status===409&&(r.body?.error==='UPDATE_IN_PROGRESS'||r.body?.error==='ORDER_IN_PROGRESS')))autoUpdateFailedAt=c.latest;
 }catch(e){console.warn('[UPDATE] auto check:',e.message)}
},AUTO_UPDATE_EVERY_MS).unref?.();

// Results upload (reports_push.mjs): once a day after 03:00 KST (the daily check runs at about 04:00 KST)
// and after new journal entries. Copy (real account and testnet) and scalp ledgers are read from their files.
const REPORTS_DIR=process.env.SIGNAL_LAB_REPORTS_DIR||path.join(path.dirname(storage.dir),'reports');
const REPORTS_KEY=path.join(path.dirname(storage.dir),'.ssh','reports_ed25519');
let reportsDay=null,reportsDirty=false,reportsBusy=false;

// ---- Process memory (user 2026-12-09 11:39 KST "본체 메모리 줄이기"; memory_monitor.mjs) ----------------------------------
// Record only: process.memoryUsage() every minute (the last hour's maximum, the maximum since the start), the size of the
// main caches and arrays (count, approximate bytes = sampled JSON length x count) and the daily backtest's run peak, in
// latest.json `memory`. Reading these never changes a cache, a candle, a book or a decision.
const memoryMonitor=new MemoryMonitor().start();
const cacheSweeps={apiCache:{runs:0,dropped:0,last:0},venueKlineCache:{runs:0,dropped:0,last:0}};
// Rows of a kline cache (kline_stream.mjs KlineCache): symbol x interval entries, closed rows, bytes from a sample row.
const klineCacheSize=c=>{let rows=0,sample=null;for(const e of c.map.values()){rows+=e.rows.length;if(!sample&&e.rows.length)sample=e.rows.at(-1)}
 return {entries:c.map.size,rows,maxRowsPerEntry:c.maxRows,approxBytes:sample?approxJsonBytes([sample],{count:rows}):0}};
// A TTL cache map {until, data|rows, pending}: entries, how many are past their time (never served again), bytes.
const ttlCacheSize=(map,pick)=>{const now=Date.now();let expired=0,pending=0,bytes=0,rows=0;
 for(const v of map.values()){if(v?.pending)pending++;else if(!(Number(v?.until)>now))expired++;const d=pick(v);if(Array.isArray(d)){rows+=d.length;bytes+=approxJsonBytes(d,{sample:3})||0}else if(d!=null)bytes+=approxJsonBytes([d],{sample:1})||0}
 return {count:map.size,expired,pending,rows,approxBytes:bytes}};
const listSize=(list,sample=5)=>list?{count:list.length??list.size??0,approxBytes:approxJsonBytes(list,{sample})}:null;
memoryMonitor
 .registerProbe('binanceKlineCache',()=>klineCacheSize(klineCache))
 .registerProbe('binanceRestCache',()=>ttlCacheSize(apiCache,v=>v?.data))
 .registerProbe('venueKlineCache',()=>ttlCacheSize(venueKlineCache,v=>v?.rows))
 .registerProbe('venueBooks',()=>listSize(venueBooks,3))
 .registerProbe('analyses',()=>listSize(state.analyses,3))
 .registerProbe('quotes',()=>listSize(state.quotes,5))
 .registerProbe('news',()=>listSize(state.news||[]))
 .registerProbe('whaleTrades',()=>{let trades=0,minutes=0;for(const e of whaleTradeStore.entries.values()){trades+=e.whale?.length||0;minutes+=e.minutes?.size||0}
  const one=[...whaleTradeStore.entries.values()].find(e=>e.whale?.length)?.whale;return {symbols:whaleTradeStore.entries.size,count:trades,minutes,approxBytes:one?approxJsonBytes(one,{count:trades}):0}})
 .registerProbe('journal',()=>listSize(persisted.journal))
 .registerProbe('paperAlerts',()=>listSize(persisted.alerts||[]))
 .registerProbe('sseClients',()=>({count:state.clients.size}));
memoryMonitor.registerSection('sweeps',()=>cacheSweeps).registerSection('faults',()=>faults.status());
// Expired entries of the two REST TTL caches are dropped every minute instead of at the size cap (1,200 / 600): binance()
// and venueKlines() return an entry only while `until` is ahead (or its pending read), so what they return is unchanged.
setInterval(()=>{
 for(const [name,map] of [['apiCache',apiCache],['venueKlineCache',venueKlineCache]]){
  try{const n=sweepExpiredEntries(map,{now:Date.now()}),c=cacheSweeps[name];c.runs++;c.dropped+=n;c.last=n}catch{}
 }
},60_000).unref?.();
function reportLedgers(){
 // The store is read when buildReport summarizes it (a getter), so a parsed store is not held between reports.
 const pack=f=>{const file=path.join(storage.dir,f);if(!fs.existsSync(file))return null;return {get store(){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}},equityUSD:null}};
 // scalpGate: the Gate.io real-account scalp ledger (scalp-store-gate-live.json). The BingX ledgers were retired 2026-12-16
 // (archived under data/archive/, see latest.json bingxRetire).
 return {scalpGate:pack(gateScalpFiles('LIVE').fileName)};
}
let reportsHour=null;
// Gate-only replay, independent of the BingX daily study. Read the Gate scan journal and public prices
// in the background, never on a scan, order or report request's critical path.
let gateReplay=null,gateReplayRunning=false;
async function refreshGateReplay(){
 if(gateReplayRunning||!scalpGateExec||SCALP_GATE_EXEC.mode!=='LIVE'||!fs.existsSync(path.join(REPORTS_DIR,'.git')))return;
 gateReplayRunning=true;
 try{
  const records=scalpGateExec.recentSignals(7);
  const summary=await gateRiskReplay({config:SCALP_GATE_EXEC,records,market:venueQuotes.clients.GATEIO,
   confirmed:[...scalpGateExec.store.open,...scalpGateExec.store.closed],
   isBusy:()=>Boolean(scalpGateExec?.scanning||updateJob?.active)});
  gateReplay={...summary,release:appVersion.displayVersion};
 }catch(e){gateReplay={status:'ERROR',asOf:Date.now(),code:String(e?.code||'REPLAY_FAILED').slice(0,60)}}
 finally{gateReplayRunning=false}
 reportsDirty=true;
 if(reportsHour&&!reportsBusy)void uploadReport();
}
// Gate 가상 단타 (user 2026-12-14 "본넷에 가상으로 천만원을 기준의 달러가 있다고 가정하고 가상 매매", "실계좌와 절대로 혼합되어선
// 안되고 칸도 따로", "매매 조건이나 기법 등 그런 것들은 전부 실계좌와 동일하게"): the live Gate package (read each run, so a live setting
// change follows) on the live scan's logged signals and Gate public candles, sized on ₩10,000,000. No key, no order client,
// no live balance or ledger; its own files (gate-paper*.json); nothing it computes reaches an order, a size, the day stop or an
// alert of the real account. Off: GATE_PAPER=off. Rate: GATE_PAPER_KRW_PER_USD, else read once at its start.
// 가상 매매 알림 (user 2026-12-14 18:51 KST "gate 가상 매매 진행중인데 알림 오게 할 수 있나 단, 실시간 포지션은 안알려줘도 되고
// 사고 팔고만 알려주면 좋을 것 같은데"): its entries, adds, partial takes and closes go to the trade Telegram chat, each marked
// 🧪 [가상 Gate] … 실제 주문 없음, at normal priority (a real-account fill always goes first). Off: GATE_PAPER_TELEGRAM=off.
// Plus one summary of the held paper positions an hour, only while one is held (user 2026-12-14 "아니면 실시간으로 오게는
// 하는데 자주는 말고"); off: GATE_PAPER_SUMMARY=off.
let gatePaper=null,gatePaperTickers=null,liveFxCache=null,liveFxTriedAt=0,liveFxBusy=false;
const liveFxForGate=()=>{
 const pfx=gatePaper?.state?.fxLive??gatePaper?.state?.fx??null;
 if(pfx)return pfx;
 const now=Date.now();
 if(!liveFxBusy&&(!liveFxCache||now-liveFxTriedAt>=5*60_000)){
  liveFxTriedAt=now;liveFxBusy=true;
  void fetchKrwPerUsd({live:true}).then(fx=>{if(fx)liveFxCache=fx}).catch(()=>{}).finally(()=>{liveFxBusy=false});
 }
 return liveFxCache;
};
// 가상 포지션 요약 1분마다 (Sung 2026-12-16 "가상매매도 그냥 포지션 실계좌처럼 실시간으로 알려줘"): like the real 💼 summary, each
// minute while a paper position is held, on the same /pos switch and period, as its own 🧪 가상 Gate message 1.5 s after the
// real one so the two never merge. GATE_PAPER_SUMMARY=hourly keeps the old once-an-hour summary; off sends none.
const envOptIn=v=>['on','true','1','yes'].includes(String(v??'off').trim().toLowerCase());
// Retired by default (opt-in: GATE_PAPER=on); saved gate-paper.json history stays on disk.
const gatePaperOn=envOptIn(process.env.GATE_PAPER);
const gatePaperTelegramOn=envOptIn(process.env.GATE_PAPER_TELEGRAM);
const paperSummaryOnMinute=process.env.GATE_PAPER_SUMMARY!=='hourly'&&process.env.GATE_PAPER_SUMMARY!=='off';
if(scalpGateExec&&gatePaperOn){
 // 가상 보유 중 실시간 시세 (user 2026-12-14 "최대한 실시간으로 보유 중인 포지션에 대한 정보를 실시간으로 받았으면 해"): its own
 // Gate public ticker socket for the paper positions' coins only, apart from the live account's stream (gateTickerStream) so
 // the real account's marks, its 1-min summary and its scalp never see a paper coin. Display only. Off: GATE_PAPER_TICKERS=off.
 gatePaperTickers=new GateTickerStream({enabled:gateTickerStreamEnabled()&&process.env.GATE_PAPER_TICKERS!=='off',log:(...a)=>console.warn('[GATE_PAPER_TICKERS]',...a)});
 // marks: the paper's own socket only (gatePaperTickers), never the real account's gateTickerStream.
 const paperMarks=()=>{const m=new Map();if(gatePaperTickers?.openedAt)for(const [c,v] of gatePaperTickers.marks)if(v?.mark)m.set(c.replace('_',''),{mark:v.mark,last:v.last,at:v.at});return m};
 gatePaper=new GatePaperAccount({directory:storage.dir,config:()=>SCALP_GATE_EXEC,marks:paperMarks,
  records:()=>paperRecords(),confirmed:()=>[...scalpGateExec.store.open,...scalpGateExec.store.closed.slice(-300)],
  market:venueQuotes.clients.GATEIO,isBusy:()=>Boolean(scalpGateExec?.scanning||updateJob?.active),
  krwPerUsd:process.env.GATE_PAPER_KRW_PER_USD||null,log:(...a)=>console.log(...a),
  notify:gatePaperTelegramOn?text=>sendTradeTelegram(text,TELEGRAM_PRIORITY.NORMAL):null,summary:gatePaperTelegramOn&&process.env.GATE_PAPER_SUMMARY!=='off',summaryOnMinute:paperSummaryOnMinute,
  // 최고 조합 on the paper only (Sung 2026-12-16 "먼저 넣어봐야지"): GATE_PAPER_COMBO=live keeps the package's rules.
  combo:process.env.GATE_PAPER_COMBO==='live'?null:(process.env.GATE_PAPER_COMBO||GATE_PAPER_COMBO_DEFAULT),
  // Live's add rules on the paper only (Sung 2026-12-16 "둘 다 지금 하고"): 4H·1D·whale zone adds and the CVD add delay,
  // read live from Gate like the real account. GATE_PAPER_LIVE_ADDS=off keeps the plain fixed-step adds.
  realFee:true, // 수수료 (2026-12-24): what the real account pays (REAL_FEE), for the paper entries from the first run with it
  addInputs:process.env.GATE_PAPER_LIVE_ADDS==='off'?null:{zoneCandles:(s,i,l)=>venueQuotes.clients.GATEIO.klines(s,i,l),
   orderflow:s=>fetchOrderflow(s,{interval:'5m',budget:publicReadBudget}),whaleZones:(s,o)=>scalpWhaleZones(s,o)},
  notifySummary:gatePaperTelegramOn?text=>(sendPaperSummaryTelegram||sendTradeTelegram)(text):null});
 // Every 5 seconds (user 2026-12-15 "가상도 5초로 맞춰"): the held paper positions on the Gate mark, and right after each 5m
 // close the full tick (new signals, candles). The socket follows the held coins.
 let paperBusy=false,paperWatched=null;
 const paperTick=()=>{if(paperBusy)return;paperBusy=true;void gatePaper.check().catch(e=>console.warn('[GATE_PAPER]',e?.message))
  .finally(()=>{paperBusy=false;try{const list=[...new Set((gatePaper.state?.result?.positions||[]).map(p=>p.symbol))].sort(),k=list.join();
   if(k!==paperWatched){paperWatched=k;gatePaperTickers?.setContracts(list)}}catch{}})};
 setTimeout(()=>{paperTick();setInterval(paperTick,5000).unref?.()},75_000).unref?.();
 if(paperSummaryOnMinute&&gatePaperTelegramOn){
  let paperSummarySlot=null,paperSummaryBusy=false;
  scheduleAligned(async()=>{
   if(paperSummaryBusy)return;paperSummaryBusy=true;
   try{
    const st=accountAlerts?.store;
    if(st&&!st.positionSummaryAlerts)return;
    const at=Date.now(),every=Math.max(1,Number(st?.positionSummaryIntervalMin)||1)*60000,slot=Math.floor(at/every);
    if(slot===paperSummarySlot)return;
    const text=gatePaper.summaryText({now:at});if(!text)return;
    paperSummarySlot=slot;
    await (sendPaperSummaryTelegram||sendTradeTelegram)(text);
   }catch(e){console.warn('[GATE_PAPER] summary',e?.message)}
   finally{paperSummaryBusy=false}
  },{periodMs:60000,offsetMs:1500,enabled:ALIGNED_SCHEDULE});
 }
}
// Separate forward comparison. Retired by default (opt-in: GATE_SLOT_PAIR=on); saved history stays on disk.
const pairEnabled=!!gatePaper&&envOptIn(process.env.GATE_SLOT_PAIR);
let gateSlotPair=null,pairError=null,pairStream=null;
function slotPairSnapshot(){
 if(!pairEnabled)return {enabled:false};
 return {...(gateSlotPair?.status()??{enabled:true,ready:false}),stream:pairStream?.state??'OFF',
  sourceAt:gatePaper.state.lastRunAt??null,sourceError:Boolean(gatePaper.state.error),error:pairError};
}
if(pairEnabled){
 try{
  gateSlotPair=new GateSlotPair({directory:storage.dir});
  pairStream=new GateTickerStream({enabled:gateTickerStreamEnabled()&&process.env.GATE_PAPER_TICKERS!=='off'});
  const inputs=new GatePaperAccount({config:()=>SCALP_GATE_EXEC,addInputs:gatePaper.addInputs,
   market:{get rawContracts(){return venueQuotes.clients.GATEIO.rawContracts}},
   isBusy:()=>gatePaper.running||gatePaper.isBusy()});
  inputs.state.liveAdds={from:0};
  const tickPair=()=>{
   if(updateJob.active||shuttingDown)return;
   try{
    const now=Date.now(),source=gatePaper.state;
    const rates=new Map(),marks=new Map();
    if(pairStream.openedAt)for(const [key,m] of pairStream.marks)marks.set(key.replace(/_USDT$/,'USDT'),{mark:m.mark,at:m.at});
    for(const s of gateSlotPair.watched())rates.set(s,inputs.market.rawContracts?.get(s)?.taker_fee_rate);
    const ready=gatePaper.bars&&!gatePaper.running&&!source.error;
    gateSlotPair.tick({now,config:SCALP_GATE_EXEC,capitalKRW:source.capitalKRW,fx:source.fxLive?.rate??source.fx?.rate,
     signals:ready?source.signals:[],bars:gatePaper.bars??new Map(),marks,rates,addLog:inputs.addInputs?inputs.state.addLog:null});
    const watch=gateSlotPair.watched();
    if(watch.length||pairStream.contracts.size)pairStream.setContracts(watch);
    pairError=null;
    if(!inputs.gathering&&inputs.addInputs){
     inputs.state.cut={at:now};
     // For a shared symbol, gather only once and keep the side nearest an add for the CVD check.
     const held=new Map();
     const distance=p=>p.nextAddPrice>0?Math.abs(1-p.currentPrice/p.nextAddPrice):Infinity;
     for(const p of gateSlotPair.positions()){
      if(p.runner||!p.nextAddPrice)continue;
      const k=p.symbol+'|'+p.direction,old=held.get(k);
      if(!old||distance(p)<distance(old))held.set(k,p);
     }
     inputs.state.result={positions:[...held.values()]};
     void inputs.gatherAddInputs(now).catch(e=>console.warn('[GATE_PAIR] add inputs',e.message));
    }
   }catch(e){if(!pairError)console.warn('[GATE_PAIR]',e.message);pairError='CHECK_FAILED'}
  };
  setInterval(tickPair,5000).unref?.();
  process.once('exit',()=>pairStream.stop());
 }catch(e){pairError='INIT_FAILED';console.warn('[GATE_PAIR] init',e.message)}
}

// Read-only strategy comparison. Retired trials (legacy 5-book A/B/C, entry, preparation, seven, ladder, grow, grid)
// default to OFF (opt-in via GATE_*_TRIAL=on + GATE_PAPER=on); saved history stays on disk.
// Active 단타 검증 (reversalTrial) stays ON by default with all 10 arms preserved for Phase 1A verification.
const legacyStrategyOn=envOptIn(process.env.GATE_LEGACY_STRATEGY_TRIAL);
const entryTrialOn=envOptIn(process.env.GATE_ENTRY_TRIAL);
const prepTrialOn=envOptIn(process.env.GATE_PREPARATION_TRIAL);
const sevenTrialOn=envOptIn(process.env.GATE_SEVEN_TRIAL);
const ladderTrialOn=envOptIn(process.env.GATE_LADDER_TRIAL);
const growTrialOn=envOptIn(process.env.GATE_GROW_TRIAL);
const gridTrialOn=envOptIn(process.env.GATE_GRID_TRIAL);
// Uses only the running public feed. Disabling all of the existing strategy
// comparisons still disables the shared stream and this observer as well.
const reversalOn=process.env.GATE_REVERSAL_TRIAL!=='off';
const legacyTrialsOn=!!gatePaper&&(legacyStrategyOn||entryTrialOn||prepTrialOn||sevenTrialOn||ladderTrialOn||growTrialOn||gridTrialOn);
const strategyEnabled=!!scalpGateExec&&process.env.GATE_STRATEGY_TRIAL!=='off'&&(legacyTrialsOn||reversalOn);
const reversalAuditOn=reversalOn&&process.env.GATE_REVERSAL_AUDIT!=='off';
let reversalTrial=null,reversalAudit=null,reversalError=reversalOn&&!reversalModule?'MODULE_FAILED':null;
const reversalHistory=reversalModule?.annualReader()??(()=>null);
function reversalSnapshot(){
 if(!reversalTrial)return {enabled:reversalOn,ready:false,error:reversalError};
 try{
  const status=reversalTrial.status();
  return {...status,error:reversalError??status.error??null};
 }catch{return {enabled:true,ready:false,error:'REPORT_FAILED'}}
}
function reversalAuditSnapshot({resetEventLoop=false}={}){
 if(!reversalAudit)return {enabled:reversalAuditOn,ready:false};
 try{
  const stream=strategyStream?{
   state:strategyStream.state,
   subscribed:strategyStream.subscribed.size,
   opens:strategyStream.c.opens,
   reconnects:strategyStream.c.reconnects,
   pushes:strategyStream.c.pushes,
   updates:strategyStream.c.updates,
   badFrames:strategyStream.c.badFrames,
   subErrors:strategyStream.c.subErrors,
  }:null;
  return reversalAudit.status({resetEventLoop,stream});
 }catch{return {enabled:true,ready:false,error:'AUDIT_STATUS_FAILED'}}
}
let sevenTrial=null,sevenFeed=null,sevenError=null;
let entryTrial=null,entryTrialError=null; // 단타 진입 조건 개선 비교
let ladderTrial=null,ladderTrialError=null; // 단타 추매 단계 비교
let growTrial=null,growTrialError=null; // 추매 금액 늘리기 비교 (Sung 2026-12-24 "그럼 추매할 때마다 금액늘리기로 테스트해보자"): paper books only
let gridTrial=null,gridTrialError=null; // 추매 횟수 × 최대 포지션 (Sung 2026-12-24 "추매 횟수와 최대 포지션 개수도 각각 경우의 수 따져서 가상 비교에 넣어줘"): 24 paper books
function gridVerdictText(v,s){
 const L=id=>{const [,a,o]=id.match(/^a(\d+)m(\d+)$/);return `추매 ${a}번·최대 ${o}개`},won=x=>`${x>0?'+':x<0?'−':''}${Math.round(Math.abs(x)*s.fx/10000).toLocaleString('ko-KR')}만`;
 const best=Object.entries(v.books).sort((x,y)=>y[1].net-x[1].net).slice(0,3).map(([k,b])=>`${L(k)}: ${won(b.net)} 원 (${b.trades}건, 손절 ${b.stops}번)`).join('\n');
 return `📋 [추매 횟수와 최대 포지션 · 가상] 24가지를 비교했습니다 (실제 주문 아님)\n손익이 좋은 세 칸\n${best}\n${{PASS:`판정: 기준을 채운 칸은 ${v.passed.map(L).join(', ')}입니다. 실계좌는 그대로이며, 다시 검증한 뒤 정합니다`,
  NONE:'판정: 기준을 채운 칸이 없습니다',TOO_FEW:'판정: 거래가 모자라 결론을 내지 않습니다'}[v.state]}`;
}
function growVerdictText(v,s){
 const L={now:'지금 방식 4·2·4·6',grow4:'늘리기 1·2·4·9',grow6:'늘리기 1·1·2·3·4·5'},won=x=>`${x>0?'+':x<0?'−':''}${Math.round(Math.abs(x)*s.fx/10000).toLocaleString('ko-KR')}만 원`;
 return `📋 [추매 금액 늘리기 · 가상] ${v.progress.trades}건을 비교했습니다 (실제 주문 아님)\n${Object.entries(v.books).map(([k,b])=>`${L[k]}: ${won(b.net)} · 승률 ${b.trades?Math.round(100*b.wins/b.trades):0}% · 손절 ${b.stops}번`).join('\n')}\n${
  {EARNS:`판정: ${L[v.id]} 방식이 스스로 이익을 냈습니다. 실계좌는 그대로이며, 다시 검증한 뒤 정합니다`,LESS_LOSS:`판정: ${L[v.id]} 방식이 지금보다 나았지만 스스로 번다는 기준은 채우지 못했습니다`,
   KEEP:'판정: 금액을 늘리는 방식이 지금보다 낫지 않았습니다',TOO_FEW:'판정: 거래가 모자라 결론을 내지 않습니다'}[v.state]}`;
}
let prepTrial=null,prepError=null,strategyTrial=null,strategyStream=null,strategyError=null,strategySourceAt=null;
function strategySnapshot(){
 if(!strategyEnabled)return {enabled:false};
 const ladderStatus=ladderTrial?{...ladderTrial.status(),error:ladderTrialError}:ladderTrialError?{error:ladderTrialError}:null;
 const growStatus=growTrial?{...growTrial.status(),error:growTrialError}:growTrialError?{error:growTrialError}:null;
 const gridStatus=gridTrial?{...gridTrial.status(),error:gridTrialError}:gridTrialError?{error:gridTrialError}:null;
 const reversalStatus=reversalSnapshot();
 const active=[ladderStatus,growStatus,gridStatus,reversalStatus].find(x=>x?.ready);
 const base=strategyTrial?strategyTrial.status():{enabled:true,ready:Boolean(active?.ready),legacyRetired:true,asOf:active?.asOf??null,stale:active?.stale??[]};
 return {...base,stream:strategyStream?.state??'OFF',
  seven:sevenFeed?{...sevenTrial.status(gateEntryReport().actual?.recent),sampling:sevenFeed.stats,error:sevenError}:sevenError?{error:sevenError}:null,
  entry:entryTrial?{...entryTrial.status(),error:entryTrialError}:entryTrialError?{error:entryTrialError}:null,
  ladder:ladderStatus,
  grow:growStatus,
  grid:gridStatus,
  reversal:reversalStatus,
  preparation:prepTrial?{...prepTrial.status(),error:prepError}:prepError?{error:prepError}:null,
  sourceAt:strategySourceAt,error:strategyError};
}
if(strategyEnabled){
 try{
  if(legacyTrialsOn){
   if(legacyStrategyOn)strategyTrial=new GateStrategyTrial({directory:storage.dir});
   if(entryTrialOn)try{entryTrial=new GateStrategyTrial({directory:storage.dir,entry:true})}catch{entryTrialError='INIT_FAILED'}
   if(ladderTrialOn)try{ladderTrial=new GateStrategyTrial({directory:storage.dir,ladder:true})}catch{ladderTrialError='INIT_FAILED'}
   if(growTrialOn)try{growTrial=new GateStrategyTrial({directory:storage.dir,grow:true,onVerdict:(v,s)=>{reportsDirty=true;return sendTradeTelegram(growVerdictText(v,s))}})}catch{growTrialError='INIT_FAILED'}
   if(gridTrialOn)try{gridTrial=new GateStrategyTrial({directory:storage.dir,grid:true,onVerdict:(v,s)=>{reportsDirty=true;return sendTradeTelegram(gridVerdictText(v,s))}})}catch{gridTrialError='INIT_FAILED'}
   if(prepTrialOn){
    try{prepTrial=new GateStrategyTrial({directory:storage.dir,preparation:true})}catch{prepError='INIT_FAILED'}
   }
   if(sevenTrialOn)try{
    const pub=new GateMarketData({minIntervalMs:150,maxInFlight:2,timeoutMs:2400,bookCacheMs:0});
    sevenTrial=new GateStrategyTrial({directory:storage.dir,seven:true});
    sevenFeed=new SevenFeed({trial:sevenTrial,readHours:s=>pub.klines(s,'1h',18),
     readDepth:s=>{
      const reader=scalpGateExec.armed?entryQuality:paperQuality;
      pub.clockOffsetMs=reader?.clockAt(Date.now())?.offset??venueQuotes.clients.GATEIO.clockOffsetMs??0;
      return pub.depthBook(s);
     },
     rate:s=>venueQuotes.clients.GATEIO.rawContracts?.get(s)?.taker_fee_rate,
     available:()=>!updateJob.active&&!shuttingDown});
    // One independent public check after restart, away from the 5m scan.
    const phase=(Date.now()+25_000)%300_000;
    const probeDelay=25_000+(phase<45_000?45_000-phase:phase>275_000?345_000-phase:0);
    setTimeout(()=>{if(!scalpGateExec?.scanning)void sevenFeed.probe().catch(()=>{})},probeDelay).unref?.();
   }catch{sevenError='INIT_FAILED'}
  }
  if(reversalAuditOn&&reversalAuditModule)try{
   reversalAudit=new reversalAuditModule.ReversalAudit();
  }catch{reversalAudit=null}
  if(reversalOn&&reversalModule)try{
   reversalTrial=new reversalModule.ReversalPaper({directory:storage.dir,audit:reversalAudit});
  }catch{reversalError='INIT_FAILED'}
  strategyStream=new GateTickerStream({enabled:gateTickerStreamEnabled()&&process.env.GATE_PAPER_TICKERS!=='off',
   onTick:reversalTrial?({symbol,contract})=>{
    if(updateJob.active||shuttingDown){
     try{reversalAudit?.onTickSkipped({reason:updateJob.active?'UPDATING':'SHUTTING_DOWN'})}catch{}
     return;
    }
    if(reversalAudit&&!reversalTrial.watched().includes(symbol)){
     try{reversalAudit.onTickSkipped({reason:'OTHER_STRATEGY_ONLY'})}catch{}
    }
    try{reversalTrial.onQuote(symbol,strategyStream.marks.get(contract),Date.now())}
    catch{reversalError='PRICE_FAILED'}
   }:null});
  let readAdds=null;
  if(legacyTrialsOn){
   const market=new GateMarketData({minIntervalMs:250,maxInFlight:1,timeoutMs:4500});
   // Keep these add observations in memory only. Never warm the executor's whale or orderflow caches.
   readAdds=new GatePaperAccount({config:()=>SCALP_GATE_EXEC,
    market:{get rawContracts(){return venueQuotes.clients.GATEIO.rawContracts}},
    isBusy:()=>gatePaper.running||gatePaper.isBusy(),
    addInputs:gatePaper.addInputs?{
     zoneCandles:(s,i,l)=>market.klines(s,i,l),
     whaleZones:(s,o)=>whaleTradeStore.peekSnapshot(s,o),
     orderflow:s=>{
      if(!scalpGateExec.armed)return gatePaper.addInputs.orderflow(s);
      const at=Date.now(),last=gateFlow?.state.rows.findLast(x=>x.symbol===s&&x.at<=at&&at-x.at<=30000&&x.cvd!=null);
      return last?{ok:true,cvd:{lastDeltaNorm:last.cvd}}:null;
     }
    }:null});
   readAdds.state.liveAdds={from:0};
  }
  if(!gatePaper)void liveFxForGate();
  let latest=[];
  const tickStrategies=()=>{
   if(updateJob.active||shuttingDown)return;
   try{
    const now=Date.now(),source=gatePaper?.state??null,scan=Math.max(scalpGateExec.lastScan?.finishedAt||0,paperScanner?.lastScan?.finishedAt||0);
    if(scan&&scan!==strategySourceAt&&!scalpGateExec.scanning){
     latest=eligibleGateSignals(paperRecords(150),{from:now-300000,to:now,alsoReasons:GATE_PAPER_ACCOUNT_REASONS});
     strategySourceAt=scan;
    }
    const marks=new Map(),rates=new Map();
    if(strategyStream.openedAt)for(const [k,v] of strategyStream.marks)marks.set(k.replace(/_USDT$/,'USDT'),{mark:v.mark,last:v.last,at:v.at});
    if(readAdds)for(const s of new Set([...(strategyTrial?.watched()??[]),...(prepTrial?.watched()??[]),...(entryTrial?.watched()??[]),...(ladderTrial?.watched()??[]),...(growTrial?.watched()??[]),...(gridTrial?.watched()??[])]))rates.set(s,readAdds.market.rawContracts?.get(s)?.taker_fee_rate);
    const signals=latest.concat((source?.signals??[]).filter(x=>x.at>=now-300000));
    const log={...(readAdds?.state.addLog??{})};
    for(const [k,e] of Object.entries(source?.addLog??{})){
     const old=log[k]||{};
     log[k]={z:(e.z?.at(-1)?.[0]??0)>(old.z?.at(-1)?.[0]??0)?e.z:old.z,
      c:(e.c?.at(-1)?.[0]??0)>(old.c?.at(-1)?.[0]??0)?e.c:old.c};
    }
    const fxRate=source?.fxLive?.rate??source?.fx?.rate??liveFxForGate()?.rate??null;
    const input={now,config:SCALP_GATE_EXEC,fx:fxRate,marks,rates,
     signals,bars:gatePaper?.bars??new Map(),addLog:readAdds?.addInputs?log:null};
    if(reversalTrial)try{
     // Deliberately no config, wallet, journal, order client, live hooks or
     // market-data fetch. Only existing closed candles may enrich a signal.
     reversalTrial.tick({now,fx:input.fx,signals,bars:input.bars,
      closed:(symbol,n,at)=>gateKlineStream?.cache.peekClosed(symbol,'5m',n,at)??null,
      inspectClosed:reversalAudit?(symbol,iv,at)=>gateKlineStream?.cache.inspectClosed(symbol,iv,at)??null:null});
     reversalError=strategyStream.state==='OFF'?'FEED_OFF':null;
    }catch{reversalError='CHECK_FAILED'}
    if(strategyTrial)strategyTrial.tick(input);
    if(entryTrial)try{entryTrial.tick(input);entryTrialError=null}catch{entryTrialError='CHECK_FAILED'}
    if(ladderTrial)try{ladderTrial.tick(input);ladderTrialError=null}catch{ladderTrialError='CHECK_FAILED'}
    if(growTrial)try{growTrial.tick(input);growTrialError=null}catch{growTrialError='CHECK_FAILED'}
    if(gridTrial)try{gridTrial.tick(input);gridTrialError=null}catch{gridTrialError='CHECK_FAILED'}
    if(prepTrial)try{prepTrial.tick(input);prepError=null}catch{prepError='CHECK_FAILED'}
    if(sevenFeed)try{void sevenFeed.tick(input);sevenError=null}catch{sevenError='CHECK_FAILED'}
    const watch=[...new Set([...(strategyTrial?.watched()??[]),...(prepTrial?.watched()??[]),...(entryTrial?.watched()??[]),...(ladderTrial?.watched()??[]),...(growTrial?.watched()??[]),...(gridTrial?.watched()??[]),...(sevenTrial?.watched()??[]),...(reversalTrial?.watched()??[])])];
    if(watch.length||strategyStream.contracts.size)strategyStream.setContracts(watch);
    strategyError=null;
    if(readAdds&&!readAdds.gathering&&readAdds.addInputs){
     const held=new Map(),distance=p=>Math.abs(1-p.currentPrice/p.nextAddPrice);
     for(const p of [...(strategyTrial?.positions()??[]),...(prepTrial?.positions()??[]),...(entryTrial?.positions()??[]),...(ladderTrial?.positions()??[]),...(growTrial?.positions()??[]),...(gridTrial?.positions()??[]),...(sevenTrial?.positions()??[])]){
      if(p.runner||!p.nextAddPrice)continue;
      const k=p.symbol+'|'+p.direction;
      if(!held.has(k)||distance(p)<distance(held.get(k)))held.set(k,p);
     }
     readAdds.state.cut={at:now};
     readAdds.state.result={positions:[...held.values()]};
     void readAdds.gatherAddInputs(now).catch(()=>{});
    }
   }catch{if(!strategyError)console.warn('[GATE_STRATEGIES] update failed');strategyError='CHECK_FAILED'}
  };
  setInterval(tickStrategies,5000).unref?.();
  process.once('exit',()=>{
   strategyStream.stop();
   try{reversalTrial?.flush()}catch{console.warn('[GATE_REVERSAL] checkpoint failed')}
   try{reversalAudit?.stop()}catch{}
  });
 }catch{strategyError='INIT_FAILED';console.warn('[GATE_STRATEGIES] init failed')}
}

let gateUniverseShadow=null,shadowError=null;
const shadowEnabled=!!gatePaper&&envOptIn(process.env.GATE_UNIVERSE_SHADOW);
function shadowSnapshot(historyBook=null){
 if(!shadowEnabled)return {ok:false,enabled:false,reason:'SHADOW_DISABLED'};
 if(!gateUniverseShadow)return {ok:false,enabled:true,reason:shadowError||'STARTING'};
 return {...gateUniverseShadow.status({historyBook}),error:shadowError};
}
if(shadowEnabled){
 // Independent rate limiter, clock and book cache. No account hook, order transport or shared trading queue.
 const busy=()=>Boolean(scalpGateExec?.scanning||updateGate.updating||updateGate.paused||updateJob?.active);
 const market=new GateMarketData({minIntervalMs:140,maxInFlight:2,timeoutMs:4500,bookCacheMs:0});
 let starting=false,firstScan=true;
 const startShadow=async()=>{
  if(starting||gateUniverseShadow||busy())return;
  starting=true;
  try{
   const current=gatePaper.state?.fxLive;
   const resume=fs.existsSync(path.join(storage.dir,GATE_UNIVERSE_SHADOW_FILE));
   const fx=resume?null:current?.rate>0&&Date.now()-current.at<86400000?current:await fetchKrwPerUsd({live:true});
   if(!resume&&!(Number.isFinite(fx?.rate)&&fx.rate>0)){shadowError='FX_PENDING';return}
   const startFx=resume?null:{rate:fx.rate,source:fx.source,at:fx.at};
   gateUniverseShadow=new GateUniverseShadow({
    directory:storage.dir,capitalUSD:resume?undefined:9_200_000/startFx.rate,startFx,
    rules:shadowRules(gateLiveRunConfig(SCALP_GATE_EXEC)),watchlist:SCALP_GATE_EXEC.watchlist,
    market:{
     contracts:async()=>{await market.loadContracts({force:true});return [...market.rawContracts.values()]},
     tickers:()=>market.tickers(),klines:(s,i,l)=>market.klines(s,i,l),book:s=>market.depthBook(s),
    },
    isLiveBusy:busy,liveLastScan:()=>scalpGateExec?.lastScan??null,
    log:(...a)=>console.warn(...a),
   });
   shadowError=null;
   if(!busy())await gateUniverseShadow.refreshUniverse();
  }catch(e){shadowError=gateUniverseShadow?'RANK_PENDING':'INIT_FAILED';console.warn('[GATE_SHADOW] init',e.message)}
  finally{starting=false}
 };
 const completed=r=>{
  if(!r?.ok)return;
  shadowError=null;
  if(firstScan){
   firstScan=false;reportsDirty=true;
   if(reportsHour&&!reportsBusy)void uploadReport();
  }
 };
 const failed=e=>{shadowError='SCAN_FAILED';console.warn('[GATE_SHADOW] scan',e.message)};
 // Always use the same 45s observation delay, even when general-purpose aligned timers are off.
 scheduleAligned(()=>{if(gateUniverseShadow&&!starting)void gateUniverseShadow.scan().then(completed).catch(failed)},{periodMs:5*60000,offsetMs:45_000});
 setInterval(()=>{
  if(!gateUniverseShadow){void startShadow();return}
  void gateUniverseShadow.reconcile().catch(e=>console.warn('[GATE_SHADOW] reconcile',e.message));
 },15_000).unref?.();
 setTimeout(()=>void startShadow(),8_000).unref?.();
}
// 가상 - 알트 추종 (Sung 2026-12-19 "비트코인이 반등하면 다른 종목들도 거의 오르는데 이것에 대한 눌림롱을 진행하고 싶어 물론
// 하락할 때는 반등숏을 하고 싶고", "한 번 테스트해보고 싶어 가상매매에 일단"): its own paper ledger (btc_follow_paper.mjs) on Gate
// public klines and tickers through its own rate-limited client. No key, no order client, no hook into the live scalp, 가상 - Gate
// or the shadow runner; its Telegram texts say 🧲 [가상 알트추종] … 실제 주문 없음. Off: BTC_FOLLOW_PAPER=off
// (Telegram alone: BTC_FOLLOW_PAPER_TELEGRAM=off). Report: latest.json btcFollowPaper.
const BTC_FOLLOW_CFG=btcFollowPaperConfig(process.env);
let btcFollowPaper=null;
if(BTC_FOLLOW_CFG.enabled){
 try{
  const market=new GateMarketData({minIntervalMs:250,maxInFlight:1,timeoutMs:6000,bookCacheMs:0});
  btcFollowPaper=new BtcFollowPaper({directory:storage.dir,market:{klines:(s,i,l)=>market.klines(s,i,l,{priority:false}),tickers:()=>market.tickers()},
   alts:BTC_FOLLOW_CFG.alts,maxOpen:BTC_FOLLOW_CFG.maxOpen,notionalMult:BTC_FOLLOW_CFG.notionalMult,
   notify:BTC_FOLLOW_CFG.telegram?text=>sendTradeTelegram(text,TELEGRAM_PRIORITY.NORMAL):null,log:(...a)=>console.warn(...a)});
  const liveBusy=()=>Boolean(scalpGateExec?.scanning||updateJob?.active);
  const followScan=(tries=0)=>{if(liveBusy()&&tries<8){setTimeout(()=>followScan(tries+1),15_000).unref?.();return}
   void btcFollowPaper.scan().then(r=>{if(r?.events)reportsDirty=true}).catch(e=>console.warn('[BTC_FOLLOW] scan',e?.message))};
  // a minute after each 1H close (the 1H candle is closed on Gate by then)
  scheduleAligned(()=>followScan(),{periodMs:3_600_000,offsetMs:60_000});
  let followChecking=false;
  setInterval(()=>{if(followChecking||!btcFollowPaper.state.positions.length)return;followChecking=true;
   void btcFollowPaper.check().then(r=>{if(r?.closed)reportsDirty=true}).catch(e=>console.warn('[BTC_FOLLOW] check',e?.message)).finally(()=>{followChecking=false})},10_000).unref?.();
 }catch(e){console.warn('[BTC_FOLLOW] init',e?.message)}
}
const btcFollowSnapshot=()=>btcFollowPaper?btcFollowPaper.status():{ok:false,enabled:BTC_FOLLOW_CFG.enabled,reason:BTC_FOLLOW_CFG.enabled?'INIT_FAILED':'BTC_FOLLOW_PAPER_OFF'};
// 급락 그물 (Sung 2026-12-22 "그럼 이건 실계좌에 추가해보고 표시를 단타 급변이 아닌 다른 걸로 표시해줘"). The paper ledger always runs on
// its own public market client. The real-account runner exists only where the Gate.io real account is connected and stays
// off until 시작 is pressed on its page; its on / off state is kept in gate-net-live.json. GATE_NET=off removes both.
// What it left on the venue is never abandoned: with GATE_NET=off, or with the Gate.io real account switched off in .env while it
// was on, the runner is still made, only to cancel its orders and close its positions; if it cannot be, the trade Telegram says so.
{
 const wanted=process.env.GATE_NET!=='off',live=Boolean(gateLive)&&SCALP_GATE_EXEC.mode==='LIVE';
 const left=GateNetLive.leftover(storage.dir),market=new GateMarketData({minIntervalMs:160,maxInFlight:3,timeoutMs:8000,bookCacheMs:0});
 const contracts=async()=>{const m=await market.loadContracts();return new Map([...m].map(([k,c])=>[k,{...c,raw:market.rawContracts.get(k)??null}]))};
 const warnLeft=why=>{console.warn('[GATE_NET] left on the venue',why);setTimeout(()=>void sendTradeTelegram(`🕸 [급락 그물 · 실계좌] ⚠️ 실행기를 열지 못해 걸어 둔 주문이나 포지션을 정리할 수 없습니다 (${why}). Gate에서 미체결 주문과 포지션을 직접 확인해 주세요`).catch(()=>{}),15_000).unref?.()};
 const tickLive=()=>{if(gateNetLive&&!shuttingDown&&!updateGate.paused)gateNetLive.tick().catch(e=>console.warn('[GATE_NET] tick',e?.message))};
 if(wanted)try{
  gateNetPaper=new GateNetPaper({directory:storage.dir,log:(...a)=>console.warn(...a),
   market:{contracts,klines:(s,i,l)=>market.klines(s,i,l,{priority:false}),funding:(s,o)=>market.fundingHistory(s,o)},
   onRound:round=>{reportsDirty=true;gateNetLive?.onRound(round);tickLive()}});
  const tickPaper=()=>{if(!shuttingDown&&!updateJob?.active)gateNetPaper.tick().catch(e=>console.warn('[GATE_NET] paper tick',e?.message))};
  scheduleAligned(tickPaper,{periodMs:NET_BAR,offsetMs:1500});
  setInterval(tickPaper,60_000).unref?.();
  setTimeout(tickPaper,20_000).unref?.();
 }catch(e){gateNetError='INIT';console.warn('[GATE_NET] init',e?.message)}
 if(wanted&&live||left!==false)try{
  const key=process.env.GATEIO_API_KEY,secret=process.env.GATEIO_API_SECRET;
  const trade=gateLive?.trade??(key&&secret?new GateTradeClient({apiKey:key,secret,mode:'LIVE',now:()=>Date.now()+(venueQuotes.clients.GATEIO?.clockOffsetMs||0)}):null);
  if(!trade)throw Error('Gate.io API 키 없음');
  const drainOnly=!(wanted&&live);
  gateNetLive=new GateNetLive({directory:storage.dir,trade,contracts,tickers:()=>market.tickers(),funding:s=>market.fundingHistory(s,{limit:100}),
   held:()=>new Set([...(scalpGateExec?.heldSymbols?.()??[]),...(gateWeakLive?.heldSymbols()??[])]),available:()=>!updateGate.updating&&!updateGate.paused&&!shuttingDown,drainOnly,
   notify:text=>sendTradeTelegram(text),log:(...a)=>console.log(...a)});
  if(drainOnly)void gateNetLive.disarm('GATE_NET_OFF').catch(e=>console.warn('[GATE_NET] drain',e?.message));
  // A restart in the middle of a bar: the round already worked out for it is handed over again.
  else if(gateNetPaper?.state.round?.t===netBarOf(Date.now()))gateNetLive.onRound(gateNetPaper.state.round);
  setInterval(tickLive,3000).unref?.();
  scheduleAligned(tickLive,{periodMs:NET_BAR,offsetMs:400});
 }catch(e){gateNetError='LIVE_INIT';console.warn('[GATE_NET] live init',e?.message);if(left!==false)warnLeft(e?.message)}
}
// 처진 알트 숏 (Sung 2026-12-23 "아니 현재 실계좌에 넣어보고 또 해볼 만한 시도들이 있는지 검증해줘"; rules gate_weak.mjs,
// research/weak_short.md): once a day the ten weakest of the hundred largest coins short. Its BTC long was taken out on
// 2026-12-28 (Sung "btc롱은 빼줬으면 해 자꾸 내 수동매매에 방해가 돼"). Real account only, off
// until its button is pressed; on / off is kept in gate-weak-live.json. GATE_WEAK=off removes it. As with the runner above, what it
// left on the venue is never abandoned: then it is still made, only to close what is there.
{
 const wanted=process.env.GATE_WEAK!=='off',live=Boolean(gateLive)&&SCALP_GATE_EXEC.mode==='LIVE',left=GateWeakLive.leftover(storage.dir);
 if(wanted&&live||left!==false)try{
  const key=process.env.GATEIO_API_KEY,secret=process.env.GATEIO_API_SECRET;
  const trade=gateLive?.trade??(key&&secret?new GateTradeClient({apiKey:key,secret,mode:'LIVE',now:()=>Date.now()+(venueQuotes.clients.GATEIO?.clockOffsetMs||0)}):null);
  if(!trade)throw Error('Gate.io API 키 없음');
  // Its own spaced queue: the daily look reads some 220 coins and must not stand in the scalp's way.
  const market=new GateMarketData({minIntervalMs:160,maxInFlight:3,timeoutMs:8000,bookCacheMs:0}),drainOnly=!(wanted&&live);
  gateWeakLive=new GateWeakLive({directory:storage.dir,trade,contracts:async()=>{const m=await market.loadContracts();return new Map([...m].map(([k,c])=>[k,{...c,raw:market.rawContracts.get(k)??null}]))},
   tickers:()=>market.tickers(),klines:(s,n)=>market.klines(s,'4h',n),income:(since,now)=>gateIncomeRows(trade,{since,now}),funding:s=>market.fundingHistory(s,{limit:20}),
   held:()=>scalpGateExec?.heldSymbols?.()??new Set(),available:()=>!updateGate.updating&&!updateGate.paused&&!shuttingDown,drainOnly,
   now:()=>Date.now()+(venueQuotes.clients.GATEIO?.clockOffsetMs||0),syncClock:()=>venueQuotes.clients.GATEIO.syncClock(),notify:text=>(sendWeakTradeTelegram?sendWeakTradeTelegram(text):sendTradeTelegram(text,TELEGRAM_PRIORITY.TRADE)),log:(...a)=>console.log(...a)});
  if(drainOnly)void gateWeakLive.disarm('GATE_WEAK_OFF').catch(e=>console.warn('[GATE_WEAK] drain',e?.message));
  const tick=()=>{if(!shuttingDown&&!updateGate.paused)gateWeakLive.tick().catch(e=>console.warn('[GATE_WEAK] tick',e?.message))};
  setInterval(tick,3000).unref?.();
  scheduleAligned(tick,{periodMs:WEAK_BAR,offsetMs:4500});
 }catch(e){
  gateWeakError='INIT';console.warn('[GATE_WEAK] init',e?.message);
  if(left!==false)setTimeout(()=>void sendTradeTelegram(`📉 [처진 알트 숏 · 실계좌] ⚠️ 실행기를 열지 못해 들고 있는 포지션을 관리할 수 없습니다 (${e?.message}). 숏의 손절 주문은 Gate에 남아 있습니다. Gate에서 직접 확인해 주세요`).catch(()=>{}),15_000).unref?.();
 }
}
const gateWeakSnapshot=recent=>({ok:Boolean(gateWeakLive),error:gateWeakError,live:gateWeakLive?.status({recent})??null});
// 상장 뒤 숏 (Sung 2026-12-23 "다른 대안을 꺼내봐야지"; rules gate_listing.mjs, research/listing_short.md): a paper ledger of selling short, a day
// later, the coins that large exchanges list. Public data, its own spaced queue, no key and no order. Off: GATE_LISTING=off.
let gateListingPaper=null,gateListingError=null;
if(process.env.GATE_LISTING!=='off')try{
 const market=new GateMarketData({minIntervalMs:250,maxInFlight:2,timeoutMs:8000,bookCacheMs:0});
 gateListingPaper=new GateListingPaper({directory:storage.dir,log:(...a)=>console.warn(...a),onChange:()=>{reportsDirty=true},notify:text=>sendTradeTelegram(text),
  market:{contracts:()=>market.loadContracts(),klines:(s,i,l)=>market.klines(s,i,l,{priority:false}),funding:(s,o)=>market.fundingHistory(s,o),bid:async s=>{const b=await market.book(s);return b?.ok?Number(b.bid):null}}});
 const tick=()=>{if(!shuttingDown&&!updateJob?.active)gateListingPaper.tick().catch(e=>console.warn('[GATE_LISTING] tick',e?.message))};
 setTimeout(tick,75_000).unref?.();setInterval(tick,300_000).unref?.();scheduleAligned(tick,{periodMs:NET_BAR,offsetMs:65_000});
}catch(e){gateListingError='INIT';console.warn('[GATE_LISTING] init',e?.message)}
const gateListingSnapshot=recent=>({ok:Boolean(gateListingPaper),error:gateListingError,paper:gateListingPaper?.status({recent})??null});
// 깊은 지정가 단타 (Sung 2026-12-26 "가상 기록 시작"; rules gate_deep.mjs, research/deep_limit_scalp.md): a paper ledger of one order 6 % further along the move
// after a signal of the scan, for an hour. It reads the scan's log and public prices through its own spaced queue: no key, no order client, and nothing of the
// real account reads it. What goes wrong here stays here. Off: GATE_DEEP=off.
let gateDeepPaper=null,gateDeepError=null;
if(process.env.GATE_DEEP!=='off')try{
 gateDeepPaper=new GateDeepPaper({directory:storage.dir,records:all=>paperRecords(all?undefined:300),log:(...a)=>console.warn(...a),onChange:()=>{reportsDirty=true},notify:text=>sendTradeTelegram(text),
  market:gateDeepMarket(new GateMarketData({minIntervalMs:200,maxInFlight:2,timeoutMs:8000,bookCacheMs:0}))});
 const tick=()=>{if(!shuttingDown&&!updateJob?.active)gateDeepPaper.tick().catch(e=>console.warn('[GATE_DEEP] tick',e?.message))};
 setTimeout(tick,50_000).unref?.();setInterval(tick,30_000).unref?.();
}catch(e){gateDeepError='INIT';console.warn('[GATE_DEEP] init',e?.message)}
const gateDeepSnapshot=recent=>{try{return {ok:Boolean(gateDeepPaper),error:gateDeepError,paper:gateDeepPaper?.status({recent})??null}}catch(e){console.warn('[GATE_DEEP] status',e?.message);return {ok:false,error:'STATUS',paper:null}}};
// 상승장 단타 (Sung 2026-12-29 "가상 기록 시작"; rules gate_uptrend.mjs, research/uptrend_scalp.md): a paper ledger of the scalp's signals while BTC's 4H trend is up.
// It reads the scan's log and public prices through its own spaced queue: no key, no order client, and nothing of the real account or of the other ledgers reads
// it. What goes wrong here stays here. Off: GATE_UPTREND=off.
let gateUptrendPaper=null,gateUptrendError=uptrendModule?null:'MODULE_FAILED';
if(uptrendModule&&process.env.GATE_UPTREND!=='off')try{
 gateUptrendPaper=new uptrendModule.GateUptrendPaper({directory:storage.dir,log:(...a)=>console.warn(...a),onChange:()=>{reportsDirty=true},notify:text=>sendTradeTelegram(text),
  signals:()=>eligibleGateSignals(paperRecords(150),{from:Date.now()-300000,to:Date.now(),alsoReasons:GATE_PAPER_ACCOUNT_REASONS}),
  closed:(symbol,n,at)=>gateKlineStream?.cache.peekClosed(symbol,'5m',n,at)??null,
  market:gateDeepMarket(new GateMarketData({minIntervalMs:150,maxInFlight:2,timeoutMs:6000,bookCacheMs:0}))});
 const tick=()=>{if(!shuttingDown&&!updateJob?.active)gateUptrendPaper.tick().catch(e=>console.warn('[GATE_UPTREND] tick',e?.message))};
 setTimeout(()=>{tick();setInterval(tick,2000).unref?.()},40_000).unref?.();
}catch(e){gateUptrendError=e?.message==='UP_RULES_CHANGED'?'RULES_CHANGED':'INIT';console.warn('[GATE_UPTREND] init',e?.message)}
const gateUptrendSnapshot=recent=>{try{return {ok:Boolean(gateUptrendPaper),error:gateUptrendError,paper:gateUptrendPaper?.status({recent})??null}}catch(e){console.warn('[GATE_UPTREND] status',e?.message);return {ok:false,error:'STATUS',paper:null}}};
// 점수 단타 (Sung 2026-12-26 "단타는 무조건 켠다는 생각으로 다시 연구해봐 …"; rules gate_score.mjs, research/score_scalp.md): a paper ledger of a scalp that is chosen by
// one score made of 59 figures, entered at what the real order book gives. Public reads through its own spaced queue (Gate.io) and the shared budget (Binance):
// no key, no order client, and nothing of the real account reads it. Off: GATE_SCORE=off.
// When the ledgers read Binance's /futures/data: 1,000 in five minutes are allowed an address, so the readers count together.
const binanceStatsReads=[];
let gateScorePaper=null,gateScoreError=null;
if(process.env.GATE_SCORE!=='off')try{
 const feed=new GateScoreFeed({gate:new GateMarketData({minIntervalMs:200,maxInFlight:4,timeoutMs:8000,bookCacheMs:0}),
  // Candles the server's own stream already holds are not read again.
  cached:(symbol,count)=>gateKlineStream?.closed(symbol,'5m',count)??null,binance:patientBinance({budget:publicReadBudget,stats:900,sent:binanceStatsReads,get:path=>budgetedPublicRead(path,{budget:publicReadBudget,timeoutMs:8000})})});
 // It stands back while the real scalp scans.
 gateScorePaper=new GateScorePaper({directory:storage.dir,feed,busy:()=>scalpGateExec?.scanning===true,model:JSON.parse(fs.readFileSync(path.join(__dirname,'models','gate_score_4h.json'),'utf8')),log:(...a)=>console.warn(...a),onChange:()=>{reportsDirty=true},notify:text=>sendTradeTelegram(text)});
 const tick=()=>{if(!shuttingDown&&!updateJob?.active)void gateScorePaper.tick()};
 setTimeout(tick,60_000).unref?.();setInterval(tick,5_000).unref?.();
}catch(e){gateScoreError='INIT';console.warn('[GATE_SCORE] init',e?.message)}
const gateScoreSnapshot=recent=>{try{return {ok:Boolean(gateScorePaper),error:gateScoreError,paper:gateScorePaper?.status({recent})??null}}catch(e){console.warn('[GATE_SCORE] status',e?.message);return {ok:false,error:'STATUS',paper:null}}};
// 점수 롱·숏 (Sung 2026-12-28; rules gate_rank.mjs, research/rank_long_short.md): a paper ledger that ranks the 100 most traded coins every four hours and holds the twelve best long and
// the twelve worst short, filled at what the real order book gives. Public reads through its own spaced queue (Gate.io), after the scalp's scan, and the shared budget (Binance):
// no key, no order client, and nothing of the real account reads it. Off: GATE_RANK=off.
let gateRankPaper=null,gateRankError=null;
if(process.env.GATE_RANK!=='off')try{
 const model=JSON.parse(fs.readFileSync(path.join(__dirname,'models','gate_rank_4h.json'),'utf8')),log=(...a)=>console.warn(...a);
 const feed=new GateRankFeed({directory:storage.dir,starts:model.starts,read:gatePublicReader(),busy:()=>scalpGateExec?.scanning===true,log,
  // At a full hour the signal scan re-reads every coin and the shared minute stays more than a third used for long: a round that waited for less was not read in time (2026-12-29 19:00).
  // Of a coin's seven reads five are counted by Binance and not weighed; the other two stay below the 60 % at which the real scalp's whale zones stop, so that they never push those out.
  binance:patientBinance({budget:publicReadBudget,share:.55,stats:850,sent:binanceStatsReads,counted:countedReads(publicReadBudget),get:(path,budget)=>budgetedPublicRead(path,{budget,timeoutMs:8000})})});
 const stream=new GateTickerStream({enabled:gateTickerStreamEnabled()&&process.env.GATE_PAPER_TICKERS!=='off',onTick:t=>gateRankPaper?.onTick(t),log:(...a)=>console.warn('[GATE_RANK_TICKERS]',...a)});
 gateRankPaper=new GateRankPaper({directory:storage.dir,feed,stream,model,log,onChange:()=>{reportsDirty=true},notify:text=>sendTradeTelegram(text)});
 const tick=()=>{if(!shuttingDown&&!updateJob?.active)void gateRankPaper.tick()};
 setTimeout(()=>setInterval(tick,5_000).unref?.(),40_000).unref?.();
}catch(e){gateRankError='INIT';console.warn('[GATE_RANK] init',e?.message)}
const gateRankSnapshot=recent=>{try{return {ok:Boolean(gateRankPaper),error:gateRankError,paper:gateRankPaper?.status({recent})??null}}catch(e){console.warn('[GATE_RANK] status',e?.message);return {ok:false,error:'STATUS',paper:null}}};
// 고래-개미 포지션 괴리 숏 (S1, Neon & Claude 합의 2026-12-26): recording paper ledger + daily raw contract_stats snapshots.
// Public GET reads ONLY, its own gentle spaced queue, no API key and no order. Off: GATE_CROWD=off.
let gateCrowdPaper=null,gateCrowdError=null;
if(process.env.GATE_CROWD!=='off')try{
 const market=new GateMarketData({minIntervalMs:220,maxInFlight:2,timeoutMs:10_000,bookCacheMs:0});
 const contracts=async()=>{const m=await market.loadContracts();return new Map([...m].map(([k,c])=>[k,{...c,raw:market.rawContracts.get(k)??null}]))};
 const readStats=crowdStatsReader({gapMs:220,timeoutMs:12_000});
 gateCrowdPaper=new GateCrowdPaper({directory:storage.dir,log:(...a)=>console.warn(...a),onChange:()=>{reportsDirty=true},
  market:{contracts,tickers:()=>market.tickers(),klines:(s,i,l)=>market.klines(s,i,l,{priority:false}),
   markKlines:(s,i,l)=>market.markKlines(s,i,l,{priority:false}),funding:(s,o)=>market.fundingHistory(s,o),
   book:s=>market.depthBook(s),contractStats:(c,o)=>readStats(c,o)}});
 const tick=()=>{if(!shuttingDown&&!updateJob?.active)gateCrowdPaper.tick().catch(e=>console.warn('[GATE_CROWD] tick',e?.message))};
 setTimeout(tick,95_000).unref?.();
 setInterval(tick,300_000).unref?.();
 scheduleAligned(tick,{periodMs:CROWD_BAR,offsetMs:95_000});
 scheduleAligned(tick,{periodMs:CROWD_DAY,offsetMs:CROWD_RULES.firstCheckMin*60_000+5_000});
}catch(e){gateCrowdError='INIT';console.warn('[GATE_CROWD] init',e?.message)}
const gateCrowdSnapshot=recent=>({ok:Boolean(gateCrowdPaper),error:gateCrowdError,paper:gateCrowdPaper?.status({recent})??null});
const gateNetSnapshot=recent=>({ok:Boolean(gateNetPaper),error:gateNetError,paper:gateNetPaper?.status({recent,scale:gateNetLive?.state.scale})??null,live:gateNetLive?.status({recent})??null});
let gateHistory=null,gatePaperSweep=null,gateKstStudy=null,gateSlotStudy=null,gatePolicyStudy=null,gateStrategyStudy=null,gateDefenseStudy=null,gateComboStudy=null,gatePreparationStudy=null,gateC4Study=null,gateAtrStudy=null,gateCounterStudy=null,gateReboundStudy=null,settleWatch=null;const onceStudies=[];
/** The multi-year study still has work to do: on, not done, not given up after its tries. */
function longStudyPending(){try{return studyStillPending(longStudy?.status?.())}catch{return false}}
if(scalpGateExec&&process.env.DAILY_BACKTEST_STUDY!=='off'){
 // A separate public Gate candle cache for the 365-day cross-venue study. No private inputs.
 if(process.env.GATE_HISTORY!=='off'){
  gateHistory=new GateHistoryJob({
   // Sung 2026-12-14 08:34 KST "멈추기": the one-year Gate check waits while the multi-year study is unfinished (one CPU),
   // keeps its progress, and goes on once that study is done (or has given up).
   directory:storage.dir,busy:()=>longBacktest?.status?.().status==='RUNNING'||longStudyPending(),
   payload:()=>{const c=SCALP_GATE_EXEC;return {replay:ladderReplayConfig(c,{name:'gate'}),
    detect:{settings:c.settings,zoneSignals:c.zoneSignals,zoneMinMovePct:c.zoneMinMovePct},
    currentDayStopPct:c.dailyRealizedLossPct??10,maxTotalMarginPct:c.maxTotalMarginPct,size:STUDY_UNIVERSE}},
   onDone:()=>{reportsDirty=true},
  });
  // Replay the cache and public fixed-list archives after both studies. Keep the
  // original annual report, job state, pause flags and paper account independent.
  gatePaperSweep=new GateHistoryJob({
   directory:storage.dir,paperSweep:true,script:path.join(__dirname,'scripts','gate-paper-sweep.mjs'),
   busy:()=>gateHistory.state.status!=='DONE'||gateHistory.busy(),payload:gateHistory.payload,
   onDone:()=>{reportsDirty=true},
  });
  if(process.env.GATE_KST_STUDY!=='off')gateKstStudy=new GateHistoryJob({
   directory:storage.dir,kstStudy:true,script:path.join(__dirname,'scripts','gate-kst.mjs'),
   busy:()=>gatePaperSweep.state.status!=='DONE'||gatePaperSweep.busy(),payload:gateHistory.payload,
   onDone:()=>{reportsDirty=true},
  });
  // The cache-only replay runs once, never concurrently with another historical worker.
  if(gateKstStudy&&process.env.GATE_SLOT_STUDY!=='off')gateSlotStudy=new GateHistoryJob({
   directory:storage.dir,slotStudy:true,script:path.join(__dirname,'scripts','gate-slots.mjs'),
   busy:()=>longBacktest?.status?.().status==='RUNNING'||Boolean(longStudy?.child)||Boolean(gateKstStudy.child)||
    gatePaperSweep.state.status!=='DONE'||!gateKstStudy.paperWindow||
    !fs.existsSync(path.join(gateKstStudy.dir,'wide-'+(gateKstStudy.paperWindow.from+336*86400000)+'.bin.gz')),
   onDone:()=>{
    reportsDirty=true;
    if(['DONE','FAILED'].includes(gateSlotStudy.state.status)){
     if(reportsBusy)setTimeout(()=>{reportsDirty=true;void uploadReport()},30_000).unref?.();
     else if(reportsHour)void uploadReport();
    }
   },
  });
  // Same local price cache as the slots study, separate, opt-out research ledger.
  const makePolicyJob=kind=>{
   if(!gateSlotStudy)return null;
   const job=new GateHistoryJob({
    directory:storage.dir,[kind]:true,script:path.join(__dirname,'scripts','gate-policies.mjs'),
    busy:()=>gateSlotStudy.state.status!=='DONE'||Boolean(gateSlotStudy.child||gateKstStudy.child)||
     longBacktest?.status?.().status==='RUNNING'||Boolean(longStudy?.child||gatePaperSweep.child),
    onDone:()=>{
     reportsDirty=true;
     if(!['DONE','FAILED'].includes(job.state.status))return;
     if(reportsBusy)setTimeout(()=>{reportsDirty=true;void uploadReport()},30_000).unref?.();
     else if(reportsHour)void uploadReport();
    }
   });
   return job;
  };
  if(process.env.GATE_POLICY_STUDY!=='off')gatePolicyStudy=makePolicyJob('policyStudy');
  if(process.env.GATE_STRATEGY_STUDY!=='off')gateStrategyStudy=makePolicyJob('strategyStudy');
  if(process.env.GATE_DEFENSE_STUDY!=='off')gateDefenseStudy=makePolicyJob('defenseStudy');
  if(process.env.GATE_COMBO_STUDY!=='off')gateComboStudy=makePolicyJob('comboStudy');
  if(process.env.GATE_PREPARATION_STUDY!=='off')gatePreparationStudy=makePolicyJob('preparationStudy');
  if(process.env.GATE_C4_STUDY!=='off')gateC4Study=makePolicyJob('c4Study');
  if(process.env.GATE_ATR_STUDY!=='off')gateAtrStudy=makePolicyJob('atrStudy');
  if(process.env.GATE_COUNTER_STUDY!=='off')gateCounterStudy=makePolicyJob('counterStudy');
  if(process.env.GATE_REBOUND_STUDY!=='off')gateReboundStudy=makePolicyJob('reboundStudy');
  // Use an idle startup interval for this bounded local pass. Never pause a running long study.
  // A stuck replay must not hold up that study indefinitely.
  const slotTick=()=>{
   // Keep an active worker in charge of its own pause flag. Retry a failed job after
   // the other study gets a chance to run, without ever launching both at once.
   const jobs=[gatePolicyStudy,gateStrategyStudy,gateDefenseStudy,gateComboStudy,gatePreparationStudy,gateC4Study,gateAtrStudy,gateCounterStudy,gateReboundStudy].filter(Boolean);
   const worker=gateSlotStudy?.state.status!=='DONE'?gateSlotStudy:
    jobs.find(j=>j.child)??jobs.find(j=>!['DONE','FAILED'].includes(j.state.status))??
    jobs.find(j=>j.state.status==='FAILED'&&j.state.failures<4&&Date.now()>=(j.state.nextTry??0));
   if(!worker?.tick())return;
   reportsDirty=true;
   const child=worker.child,startedAt=Date.now();
   if(!child)return;
   const timer=setInterval(()=>{
    if(worker.child!==child)return clearInterval(timer);
    if(slotWatchExpired(startedAt,worker.state.progress,Date.now())){
     clearInterval(timer);worker.stop();
    }
   },30_000);
   timer.unref?.();child.once('exit',()=>clearInterval(timer));
  };
  setTimeout(()=>{try{slotTick()}catch{console.warn('[GATE_SLOTS] unavailable')}},30_000).unref?.();
  const historyTick=()=>{try{
   if(gateHistory.tick())reportsDirty=true;
   if(gatePaperSweep.tick())reportsDirty=true;
   slotTick();
   if(!gateSlotStudy?.child&&!gatePolicyStudy?.child&&!gateStrategyStudy?.child&&!gateDefenseStudy?.child&&!gateComboStudy?.child&&!gatePreparationStudy?.child&&!gateC4Study?.child&&!gateAtrStudy?.child&&!gateCounterStudy?.child&&!gateReboundStudy?.child&&gateKstStudy?.tick())reportsDirty=true;
  }catch{console.warn('[GATE_HISTORY] unavailable')}};
  setTimeout(historyTick,90_000).unref?.();
  setInterval(historyTick,120_000).unref?.();
  process.once('exit',()=>{try{gateHistory.stop();gatePaperSweep.stop();gateKstStudy?.stop();gateSlotStudy?.stop();gatePolicyStudy?.stop();gateStrategyStudy?.stop();gateDefenseStudy?.stop();gateComboStudy?.stop();gatePreparationStudy?.stop();gateC4Study?.stop();gateAtrStudy?.stop();gateCounterStudy?.stop();gateReboundStudy?.stop()}catch{}});
 }
 // Sung 2026-12-23 21:24 "다른 대안을 꺼내봐야지": 다른 원리의 단기 매매를 확인할 자료를 한 번씩 만든다. settle_study.mjs 펀딩 정산 전후 1분봉,
 // stats_study.mjs 미결제약정·청산·롱숏 비율, mark_study.mjs 지수 가격에서 벗어난 체결, listing_study.mjs 큰 거래소에 상장된 뒤의 며칠. Public files
 // only, lowest priority, one at a time, nothing here trades on them. Off: SETTLE_STUDY=off, STATS_STUDY=off, MARK_STUDY=off, LISTING_STUDY=off.
 // scalp_study.mjs (Sung 2026-12-24 20:05): the scalp's past signals on prices seconds apart, how the rest after a take-profit is best sold. Off: SCALP_STUDY=off.
 // fill_study.mjs (Sung 2026-12-24 21:32 "실계좌도 그런 식을 진행을 해야지"): the same signals with orders that rest instead of market ones. Off: FILL_STUDY=off.
 {
  // Not begun while another study runs, in the hour of the nightly backtest (03) or before the 09:00 look of 처진 알트 숏.
  const busy=()=>[3,8].includes(new Date(Date.now()+9*3600000).getUTCHours())||longBacktest?.status?.().status==='RUNNING'||[longStudy,gateHistory,gatePaperSweep,gateKstStudy,gateSlotStudy,gatePolicyStudy,gateStrategyStudy,gateDefenseStudy,gateComboStudy,gatePreparationStudy,gateC4Study,gateAtrStudy,gateCounterStudy,gateReboundStudy,...onceStudies.filter(j=>!['stats-study','listing-study'].includes(j.name))].some(j=>j?.child);
  // The statistics and the listings are half an hour of waiting for small answers and no work: they do not wait for the others.
  const light=()=>new Date(Date.now()+9*3600000).getUTCHours()===8;
  // The reversal analysis reads only complete shards left by the previous Gate studies.
  const awaitHistory=()=>gateReboundStudy?.state.status!=='DONE'||busy();
  for(const [name,version,outputs,wait=busy] of [
   ['settle-study',SETTLE_STUDY_VERSION,SETTLE_OUTPUTS],['stats-study',STATS_STUDY_VERSION,STATS_OUTPUTS,light],
   ['mark-study',MARK_STUDY_VERSION,MARK_OUTPUTS],['fill-study',FILL_STUDY_VERSION,FILL_OUTPUTS],
   ['scalp-study',SCALP_STUDY_VERSION,SCALP_OUTPUTS],['listing-study',LISTING_STUDY_VERSION,LISTING_OUTPUTS,light],
   ['reversal-study',1,{'scalp-gate/reversal-study.json':'summary-v1.json'},awaitHistory],
  ]){
   const TAG=name.toUpperCase().replace('-','_');if(process.env[TAG]==='off')continue;
   onceStudies.push(new OnceStudyJob({directory:storage.dir,name,version,outputs,script:path.join(__dirname,'scripts',name+'.mjs'),busy:wait,log:(...a)=>console.log(`[${TAG}]`,...a),onDone:()=>{reportsDirty=true}}));
  }
  const onceTick=()=>{for(const j of onceStudies)try{if(j.tick())reportsDirty=true}catch(e){console.warn('[ONCE_STUDY]',j.name,e?.message||'ERROR')}};
  setTimeout(onceTick,150_000).unref?.();setInterval(onceTick,10*60_000).unref?.();
  process.once('exit',()=>{for(const j of onceStudies)j.stop()});
 }
 // The same settlements as they happen, second by second (gate_settle_watch.mjs): public data, no orders. It showed what it was for (the fall is
 // over within a second to ten, research/short_term_alternatives.md) and rests since 2026-12-24. On: SETTLE_WATCH=on.
 if(process.env.SETTLE_WATCH==='on'){
  settleWatch=new SettleWatch({directory:storage.dir,market:new GateMarketData({minIntervalMs:140,maxInFlight:2,timeoutMs:6000,bookCacheMs:0}),onRound:()=>{reportsDirty=true},log:(...a)=>console.warn('[SETTLE_WATCH]',...a)});
  settleWatch.start();process.once('exit',()=>settleWatch.stop());
 }
 setTimeout(()=>{void refreshGateReplay()},12000).unref?.();
 setInterval(()=>{void refreshGateReplay()},6*3600000).unref?.();
}
// Gate.io 단타 (real account) in latest.json `scalpGate`: the same journal summary as `scalp` (from scalp-journal-gate-live.jsonl),
// its runtime and the account funds. Read only: nothing here changes a setting, an order or a decision.
async function gateScalpReport(summary){
 if(!scalpGateExec)return {venue:'GATEIO',mode:SCALP_GATE_EXEC.mode,configured:false,refused:SCALP_GATE_EXEC.refused??null};
 const num=v=>v==null||v===''||!Number.isFinite(Number(v))?null:+Number(v).toFixed(4);
 const out={venue:'GATEIO',mode:SCALP_GATE_EXEC.mode,configured:true,armed:scalpGateExec.armed===true,...(summary??{})};
 if(gateReplay)out.gateReplay=gateReplay;
 try{out.runtime=scalpGateExec.runtimeSummary()}catch(e){console.warn('[REPORTS] scalpGate runtime',e.message)}
 try{
  const st=await scalpGateExec.liveStatus({fundsTimeoutMs:5000}),f=st?.funds;
  out.funds=f?{equityUSD:num(f.equity),availableUSD:num(f.available),accountEquityUSD:num(f.accountEquity),accountAvailableUSD:num(f.accountAvailable),capitalBasis:f.capitalBasis??null,at:num(f.at)}:null;
  out.pumpAlerts={scalpTrades:st?.stats?.byTrigger?.PUMP_ALERT??null,quickTrades:st?.stats?.pumpQuick??null};
 }catch(e){console.warn('[REPORTS] scalpGate status',e.message);out.statusError=String(e.message||e).slice(0,80)}
 return out;
}
async function uploadReport(force=false){
 if(reportsBusy||!fs.existsSync(path.join(REPORTS_DIR,'.git')))return;
 const day=new Date(Date.now()+9*3600000).toISOString().slice(0,10),hour=new Date(Date.now()+9*3600000).getUTCHours();
 const hourKey=day+' '+hour; // hourly as well, so the exchange result stays fresh
 if(!force&&!reportsDirty&&!(hour>=3&&reportsDay!==day)&&reportsHour===hourKey)return;
 reportsBusy=true;
 try{
  // Gate.io: every trade and today's / yesterday's signal lines (entries and skips with their reasons) under scalp-gate/.
  let gateExport=null;try{gateExport=scalpGateExec?scalpReportFiles({journalFile:scalpGateExec.journalFile,signalsFile:scalpGateExec.signalsFile,dir:'scalp-gate'}):null}catch(e){console.warn('[REPORTS] scalpGate',e.message)}
  // BTC.D + ETH/BTC · SOL/BTC · SOL/ETH 요약 (market_ratios.mjs, read only): at most 20 s, else the last one computed.
  let marketRatios=null;try{marketRatios=marketRatiosSummary(await Promise.race([marketRatiosReport(),new Promise(ok=>setTimeout(()=>ok(marketRatiosLast),20000).unref?.())]))}catch(e){console.warn('[REPORTS] marketRatios',e.message)}
  const report=buildReport({readiness:null,insights:null,ledgers:reportLedgers(),marketRatios});
  report.release=appVersion.displayVersion;
  // BingX retirement (Sung 2026-12-16 "이제 gateio만 쓰려고 해"): what the one-time clean-up closed, archived and deleted.
  try{report.bingxRetire=bingxRetireSummary(storage.dir)}catch(e){console.warn('[REPORTS] bingxRetire',e.message)}
  report.newsTranslation={provider:NEWS_PROVIDER.providerId,translated:state.newsTranslation?.done??null,total:state.newsTranslation?.total??null};
  try{report.scalpGate=await gateScalpReport(gateExport?.summary??null)}catch(e){console.warn('[REPORTS] scalpGate',e.message)}
  if(gateCapitalFlows){try{const f=gateCapitalFlows.status({limit:30,after:SCALP_GATE_EXEC.historyResetAt??null});report.gateCapitalFlows={since:f.since,viewFrom:f.viewFrom,hidden:f.hidden,base:f.base,at:f.at,error:f.error,total:f.total,totals:f.totals,afterTotals:f.afterTotals??null,rows:f.rows}}catch(e){console.warn('[REPORTS] gateCapitalFlows',e.message)}}
  report.gateManualFills=gateManualFills?.status()??{enabled:false};
  if(longBacktest)report.longBacktest=longBacktest.status();
  if(longStudy)report.longStudy=longStudy.status();
  if(gatePaper)report.gatePaper={...gatePaper.status(),scanner:paperScanStatus()};
  else if(paperScanner)report.gatePaperScanner=paperScanStatus();
  if(paperQuality)report.gatePaperQuality=paperQuality.paperStatus();
  if(pairEnabled)report.gateSlotPair=slotPairSnapshot();
  if(strategyEnabled)report.gateStrategyTrial=strategySnapshot();
  if(reversalAudit)report.gateReversalAudit=reversalAuditSnapshot({resetEventLoop:true});
  if(entryQuality||entryQualityError)report.gateEntryQuality=gateEntryReport();
  if(gateFlow&&gateExport?.files)gateExport.files['scalp-gate/flow-study.json']=JSON.stringify(gateFlow.state);
  if(shadowEnabled)report.gateUniverseShadow=shadowSnapshot();
  report.gateNet=gateNetSnapshot(200);
  report.gateWeak=gateWeakSnapshot(300);
  report.gateListing=gateListingSnapshot(300);
  report.gateDeep=gateDeepSnapshot(300);
  report.gateUptrend=gateUptrendSnapshot(100);
  report.gateScore=gateScoreSnapshot(300);
  report.gateRank=gateRankSnapshot(100);
  report.gateCrowd=gateCrowdSnapshot(100);
  try{const f=btcFollowSnapshot();report.btcFollowPaper=f.ok?{...f,recent:f.recent.slice(0,50)}:f}catch(e){console.warn('[REPORTS] btcFollowPaper',e.message)}
  if(gatePaperTickers)report.gatePaperTickers=gatePaperTickers.status();
  if(gateHistory){
   report.gateHistory=gateHistory.status();
   if(gatePaperSweep){
    report.gatePaperSweep=gatePaperSweep.status();
    const sweep=gatePaperSweep.reportFile();
    if(sweep&&gateExport?.files)gateExport.files['scalp-gate/paper-sweep.json']=sweep;
   }
   if(gateKstStudy){
    report.gateKstStudy=gateKstStudy.status();
    const kstReport=gateKstStudy.reportFile();
    if(kstReport&&gateExport?.files)gateExport.files['scalp-gate/kst-study.json']=kstReport;
   }
   if(gateSlotStudy){
    report.gateSlotStudy=gateSlotStudy.status();
    const slots=gateSlotStudy.reportFile();
    if(slots&&gateExport?.files)gateExport.files['scalp-gate/slot-study.json']=slots;
   }
   for(const [key,job,file] of [
    ['gateStrategyStudy',gateStrategyStudy,'strategy'],['gateDefenseStudy',gateDefenseStudy,'defense'],
    ['gatePolicyStudy',gatePolicyStudy,'policy'],['gateComboStudy',gateComboStudy,'combo'],
    ['gatePreparationStudy',gatePreparationStudy,'preparation'],
    ['gateC4Study',gateC4Study,'c4'],
    ['gateAtrStudy',gateAtrStudy,'atr'],['gateCounterStudy',gateCounterStudy,'counter'],
    ['gateReboundStudy',gateReboundStudy,'rebound']
   ]){
    if(!job)continue;
    report[key]=job.status();
    const data=job.reportFile();
    if(data&&gateExport?.files)gateExport.files['scalp-gate/'+file+'-study.json']=data;
   }
   const study=gateHistory.reportFile();
   if(study&&gateExport?.files)gateExport.files['scalp-gate/annual-study.json']=study;
  }
  // 메모리 (2026-12-09): process memory, the last hour's peak, the main caches' sizes, the daily backtest's run peak.
  try{report.memory=memoryMonitor.status()}catch(e){console.warn('[REPORTS] memory',e.message)}
  // 청산 근접 알림: on/off and why, settings, target symbols, recent alerts (no token or chat id).
  try{if(liqAlertMonitor)report.liqAlerts=liqAlertMonitor.status()}catch(e){console.warn('[REPORTS] liqAlerts',e.message)}
  // 도미넌스·비율 알림: on/off and why, schedule, recent alerts as short lines (no token or chat id).
  try{if(domAlertMonitor)report.domAlerts=domAlertMonitor.status()}catch(e){console.warn('[REPORTS] domAlerts',e.message)}
  try{if(leadAlertMonitor){const st=leadAlertMonitor.status();report.leadAlerts={...st,recent:st.recent.slice(0,5)}}}catch(e){console.warn('[REPORTS] leadAlerts',e.message)}
  // 알림 지연: candle close -> alert (recent, median, max, by WS / REST path), the Telegram lanes, the candle stream.
  try{report.alertLatency={bar:barLatency.summary(),alignedSchedule:ALIGNED_SCHEDULE,telegram:telegramQueue?telegramQueue.status():{enabled:false},
   mainScan:{lastScanAt:state.lastScan||null,lastScanAttempt:state.lastScanAttempt||null}};
   report.klineStream={...klineStream.status(),scalpDecisionSource:SCALP_KLINE_SOURCE};
   if(gateTickerStream)report.gateTickerStream={...gateTickerStream.status(),lastSummary:gateSummaryLast};
   if(gateKlineStream)report.gateKlineStream=gateKlineStream.status()}catch(e){console.warn('[REPORTS] alertLatency',e.message)}
  // 단타 지연 계측 (user 2026-12-08, 1단계 측정만): candle close -> detection -> checks / reads -> order -> fill per stage, from
  // each executor's own signal lines (testnet scalp-signals, real account scalp-signals-live); read only, nothing decided on it.
  try{report.scalpLatency=scalpLatencyReport({gate:scalpGateExec?scalpGateExec.signals(500):null})}catch(e){console.warn('[REPORTS] scalpLatency',e.message)}
  // Studies worked out once: where each stands, and its files once it is done (they go to the repository one time, one study an upload:
  // tens of megabytes are held in memory for it).
  let sending=null;
  try{report.onceStudies=onceStudies.map(j=>j.status());if(gateExport?.files)for(const j of onceStudies){const files=j.files();if(Object.keys(files).length){Object.assign(gateExport.files,files);sending=[j,Object.keys(files)];break}}}catch(e){console.warn('[REPORTS] onceStudies',e.message)}
  try{if(settleWatch){report.settleWatch=settleWatch.status();if(gateExport?.files)Object.assign(gateExport.files,settleWatch.files())}}catch(e){console.warn('[REPORTS] settleWatch',e.message)}
  const r=await pushReport(REPORTS_DIR,report,{keyFile:fs.existsSync(REPORTS_KEY)?REPORTS_KEY:null,files:{...(gateExport?.files??{})}});
  if(r.pushed&&sending){sending[0].sent(sending[1]);if(onceStudies.some(j=>j.status().status==='DONE'&&!j.status().sentAt))setTimeout(()=>{reportsDirty=true},1000).unref?.()}
  reportsDay=day;reportsHour=hourKey;reportsDirty=false;if(r.pushed)console.log('[REPORTS] 결과 업로드',r.day);
 }catch(e){console.error('[REPORTS]',e.message)}finally{reportsBusy=false}
}
setInterval(()=>{void uploadReport()},15*60000).unref?.();setTimeout(()=>{void uploadReport(true)},90000).unref?.();
async function checkSoftwareUpdate(){
 if(updateCheckPromise)return updateCheckPromise;
 updateCheckPromise=(async()=>{
  if(!CONFIG.updateManifestURL){state.update={state:'unconfigured',lastCheck:Date.now(),message:'배포 서버 URL 미설정 — 자동 업데이트 비활성'};return state.update}
  const currentVersion=appVersion.version;
  state.update={...state.update,state:'checking',lastCheck:Date.now()};send('update',state.update);
  try{
   const result=await stageUpdate({root:__dirname,manifestURL:CONFIG.updateManifestURL,currentVersion});
   state.update={...result,lastCheck:Date.now(),message:result.state==='staged'?'업데이트 준비 완료 — 다음 실행 시 설치됩니다':result.state==='current'?'최신 버전입니다':result.state};
  }catch(e){state.update={state:'error',lastCheck:Date.now(),message:e.message};console.warn('[UPDATE]',e.message)}
  send('update',state.update);return state.update;
 })();
 try{return await updateCheckPromise}finally{updateCheckPromise=null}
}
const scannedSymbol=symbol=>state.activeSet.has(symbol)||state.researchSet.has(symbol)||state.venueOnlySet.has(symbol);
const venueOnlySymbol=symbol=>state.venueOnlySet.has(symbol)&&!state.activeSet.has(symbol);
// ---- Venue-only coins: chart, profile and volume from Gate.io ----
const venueKlineCache=new Map();
// Coins not on Binance: the Gate.io chart (the venue that is traded).
function chartVenueFor(symbol){const v=state.venueOnly.get(symbol)?.venues??[];return v.includes('GATEIO')?'GATEIO':null}
async function venueKlines(symbol,interval,limit){
 const venue=chartVenueFor(symbol);if(!venue)throw Error('VENUE_CHART_UNAVAILABLE');
 const key=`${venue}:${symbol}:${interval}:${limit}`,hit=venueKlineCache.get(key);
 if(hit&&hit.until>Date.now())return hit.pending??hit.rows;
 const ttl=interval==='4h'?170000:interval==='1h'?54000:20000;
 const pending=venueQuotes.clients[venue].klines(symbol,interval,limit);venueKlineCache.set(key,{pending,until:Date.now()+ttl});
 if(venueKlineCache.size>600){const now=Date.now();for(const [k,v]of venueKlineCache){if(!v.pending&&v.until<now)venueKlineCache.delete(k);if(venueKlineCache.size<=500)break}while(venueKlineCache.size>600){const oldest=venueKlineCache.keys().next().value;if(!oldest||oldest===key)break;venueKlineCache.delete(oldest)}}
 try{const rows=await pending;venueKlineCache.set(key,{rows,until:Date.now()+ttl});return rows}catch(e){if(venueKlineCache.get(key)?.pending===pending)venueKlineCache.delete(key);throw e}
}
function invalidateVenueCandles(symbol){for(const key of venueKlineCache.keys())if(key.split(':')[1]===symbol)venueKlineCache.delete(key)}
// Same profile rules as Binance; the collector's Binance-style URL is answered from the venue.
const venueKlineRequest=url=>{const q=new URL(url,'http://x').searchParams;return venueKlines(q.get('symbol'),q.get('interval'),Number(q.get('limit')))};
const venueProfiles=new VolumeProfileCollector({request:venueKlineRequest});
const venueZoneFallbacks=ZONE_FALLBACKS.map(f=>({...f,collector:new VolumeProfileCollector({request:venueKlineRequest,interval:f.interval,candles:f.candles,profileOptions:zoneFallbackOptions})}));
// CoinGecko public pages, spaced to stay under the free rate limit; reused for 6 hours and kept
// on disk (marketcaps.json in the data folder) so a restart or a later outage uses the last good
// list for up to 3 days. 429 (rate limit) waits and retries. COINGECKO_API_KEY (free demo key) is optional.
const marketCapFile=path.join(storage.dir,'marketcaps.json');
function loadMarketCapCache(){try{const d=JSON.parse(fs.readFileSync(marketCapFile,'utf8'));if(Array.isArray(d.pages)&&Number.isFinite(d.at))return {caps:parseMarketCaps(d.pages),at:d.at}}catch{}return null}
async function fetchCoinGeckoPage(page){
 const headers={Accept:'application/json','User-Agent':'SignalLab/1.0'};if(process.env.COINGECKO_API_KEY)headers['x-cg-demo-api-key']=process.env.COINGECKO_API_KEY;
 for(let attempt=0;attempt<3;attempt++){
  const r=await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`,{signal:AbortSignal.timeout(20000),headers});
  if(r.status===429&&attempt<2){await new Promise(res=>setTimeout(res,65000));continue}
  if(!r.ok)throw Error('CoinGecko HTTP '+r.status+(r.status===429?' (요청 한도 초과)':''));
  return r.json();
 }
}
async function refreshMarketCaps(){
 const mc=state.marketCaps;
 if(!mc.caps){const disk=loadMarketCapCache();if(disk)Object.assign(mc,disk)}
 if(mc.caps&&Date.now()-mc.at<6*3600000)return mc.caps;
 if(mc.error&&Date.now()-(mc.failedAt||0)<10*60000)return mc.caps&&Date.now()-mc.at<3*86400000?mc.caps:null;
 const pages=[];
 try{
  for(let page=1;page<=CONFIG.venueOnly.mcapPages;page++){
   if(page>1)await new Promise(r=>setTimeout(r,6000));
   const data=await fetchCoinGeckoPage(page);pages.push(data);if(!Array.isArray(data)||data.length<250)break;
  }
 }catch(e){mc.error=String(e.message||e);mc.failedAt=Date.now();console.warn('[MARKET CAP]',mc.error)}
 // Top 1000 (4 pages) is enough to judge "not absurdly small"; fewer pages is not used.
 if(pages.length>=Math.min(4,CONFIG.venueOnly.mcapPages)||pages.length&&!mc.error){
  state.marketCaps={caps:parseMarketCaps(pages),at:Date.now(),error:'',failedAt:0,pages:pages.length};
  try{fs.writeFileSync(marketCapFile+'.tmp',JSON.stringify({at:Date.now(),pages}));fs.renameSync(marketCapFile+'.tmp',marketCapFile)}catch{}
  return state.marketCaps.caps;
 }
 return mc.caps&&Date.now()-mc.at<3*86400000?mc.caps:null;
}
// CoinGecko /api/v3/global dominance cache + rolling 7d history on disk (read-only market regime indicator),
// combined with live Binance WebSocket mark-to-market projection so BTC.D / ETH.D / SOL.D / USDT.D / Alt.D tick in real time.
const dominanceFile=path.join(storage.dir,'dominance-history.json');
const dominanceCache={global:null,history:[],at:0,error:'',failedAt:0,loaded:false,inflight:null,anchorPrices:null,lastBroadcastAt:0};
let dominanceDirty=false;
function loadDominanceCache(){
 if(dominanceCache.loaded)return;
 dominanceCache.loaded=true;
 try{
  const d=JSON.parse(fs.readFileSync(dominanceFile,'utf8'));
  if(Array.isArray(d?.history))dominanceCache.history=d.history.filter(x=>x&&Number.isFinite(x.at)&&Number.isFinite(x.btcDomPct));
  if(d?.global&&Number.isFinite(d.global.btcDomPct)){dominanceCache.global=d.global;dominanceCache.at=Number(d.at)||Number(d.global.at)||0}
 }catch{}
}
function liveMarketTickers(){
 return mergeLiveTickers(rawMarketTickers,state.quotes);
}
function captureAnchorFromLive(now=Date.now()){
 const caps=state.marketCaps?.caps||null;
 const weightOf=caps?(sym,px)=>marketCapFor(sym,px,caps)?.marketCap??null:null;
 return captureDominanceAnchorPrices(liveMarketTickers(),{eligibleSymbols:state.activeSet?.size?state.activeSet:null,weightOf,now});
}
function liveDominanceGlobal(now=Date.now()){
 loadDominanceCache();
 const base=dominanceCache.global&&now-dominanceCache.at<86400000?dominanceCache.global:null;
 if(!base)return null;
 if(!dominanceCache.anchorPrices&&state.quotes.size>0&&now-dominanceCache.at<15*60000){
  dominanceCache.anchorPrices=captureAnchorFromLive(dominanceCache.at||now);
 }
 return projectLiveDominance(base,dominanceCache.anchorPrices,state.quotes,{now});
}
function currentDominanceReport(now=Date.now()){
 loadDominanceCache();
 const rep=buildMarketDominanceReport({
  global:liveDominanceGlobal(now),
  history:dominanceCache.history,
  tickers:liveMarketTickers(),
  eligibleSymbols:state.activeSymbols,
  now,
  globalError:dominanceCache.error,
 });
 const liveRatios=computeLiveRatios(state.quotes);
 return liveRatios?{...rep,liveRatios}:rep;
}
/** Live inputs of the 주도권 alert: the same values the 도미넌스 page gets on its SSE push (live BTC.D, futures ratios). */
function leadLiveInputs(now=Date.now()){
 const at=['BTCUSDT','ETHUSDT','SOLUSDT'].map(s=>Number(state.quotes.get(s)?.priceAt)||0);
 return {global:liveDominanceGlobal(now),liveRatios:computeLiveRatios(state.quotes),pricesAt:at.every(x=>x>0)?Math.min(...at):null};
}
function broadcastDominance(force=false){
 if(!state.clients.size)return;
 const now=Date.now();
 if(!force&&!dominanceDirty&&now-dominanceCache.lastBroadcastAt<15000)return;
 if(!dominanceCache.global&&!state.quotes.size)return;
 dominanceDirty=false;
 dominanceCache.lastBroadcastAt=now;
 const rep=currentDominanceReport(now);
 if(rep?.ok)send('dominance',rep);
}
async function refreshGlobalDominance({force=false}={}){
 loadDominanceCache();
 const now=Date.now();
 const ttl=force?30000:5*60000;
 if(dominanceCache.global&&now-dominanceCache.at<ttl)return dominanceCache.global;
 // After a failure wait 5 min (15 min after CoinGecko 429 rate limiting, keyless public API) before asking again.
 if(!force&&dominanceCache.error&&now-(dominanceCache.failedAt||0)<(/HTTP 429/.test(dominanceCache.error)?15:5)*60000)return dominanceCache.global&&now-dominanceCache.at<86400000?dominanceCache.global:null;
 if(dominanceCache.inflight)return dominanceCache.inflight;
 dominanceCache.inflight=(async()=>{
  try{
   const parsed=await fetchGlobalDominance({apiKey:process.env.COINGECKO_API_KEY||''});
   dominanceCache.global=parsed;
   dominanceCache.at=Date.now();
   dominanceCache.anchorPrices=captureAnchorFromLive(dominanceCache.at);
   dominanceCache.error='';
   dominanceCache.failedAt=0;
   dominanceCache.history=appendDominanceHistory(dominanceCache.history,parsed);
   try{fs.writeFileSync(dominanceFile+'.tmp',JSON.stringify({at:dominanceCache.at,global:parsed,history:dominanceCache.history}));fs.renameSync(dominanceFile+'.tmp',dominanceFile)}catch{}
   recordDominanceCandle(parsed);
   broadcastDominance(true);
   return parsed;
  }catch(e){
   dominanceCache.error=String(e.message||e);
   dominanceCache.failedAt=Date.now();
   console.warn('[DOMINANCE]',dominanceCache.error);
   return dominanceCache.global&&Date.now()-dominanceCache.at<86400000?dominanceCache.global:null;
  }finally{dominanceCache.inflight=null}
 })();
 return dominanceCache.inflight;
}
// BTC.D / ETH.D own hourly record (market_ratios.mjs, user 2026-12-01 17:54 "도미넌스에 대한 지지대 저항대도 알려주고"):
// CoinGecko has no free keyless dominance history, so every successful /global read above (at most every 5 min, the
// 5 min background refresh) folds into one OHLC row per UTC hour, capped at 300 days. First fill: the 7-day
// dominance-history.json points. Read only; nothing here feeds a trade decision.
const dominanceCandleFile=path.join(storage.dir,'dominance-candles.json');
const dominanceCandles={rows:[],loaded:false};
function loadDominanceCandles(){
 if(dominanceCandles.loaded)return dominanceCandles.rows;
 dominanceCandles.loaded=true;
 try{const d=JSON.parse(fs.readFileSync(dominanceCandleFile,'utf8'));if(Array.isArray(d?.rows))dominanceCandles.rows=d.rows.filter(r=>Array.isArray(r)&&Number.isFinite(r[0])&&Number(r[4])>0)}catch{}
 loadDominanceCache();
 const before=dominanceCandles.rows.length;
 dominanceCandles.rows=seedDominanceCandles(dominanceCache.history,dominanceCandles.rows);
 if(dominanceCandles.rows.length!==before)saveDominanceCandles();
 return dominanceCandles.rows;
}
function saveDominanceCandles(){
 try{fs.writeFileSync(dominanceCandleFile+'.tmp',JSON.stringify({v:1,rows:dominanceCandles.rows}));fs.renameSync(dominanceCandleFile+'.tmp',dominanceCandleFile)}catch{}
}
function recordDominanceCandle(point){
 try{loadDominanceCandles();dominanceCandles.rows=appendDominanceCandle(dominanceCandles.rows,point);saveDominanceCandles()}catch(e){console.warn('[DOMINANCE] candles',e.message)}
}
// Ratio pairs ETHBTC / SOLBTC / SOLETH: Binance spot public klines (api.binance.com, spot has its own limits), read on
// demand with per-interval caches (1H 60 s, 4H 5 min, 1D 15 min) on a separate local budget, so a spot 418 / 429 never
// pauses the futures scanner and a failure never touches state.rest / state.error. A failed card shows 조회 실패.
const spotReadBudget=new PublicReadBudget({maxWeight:300});
const marketRatioReader=new MarketRatioReader({fetchRows:(symbol,interval,limit)=>
 budgetedPublicRead(`/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`,{budget:spotReadBudget,timeoutMs:8000,base:'https://api.binance.com'})});
let marketRatiosLast=null,marketRatiosInflight=null;
async function marketRatiosReport({force=false}={}){
 if(marketRatiosInflight)return marketRatiosInflight;
 marketRatiosInflight=(async()=>{
  await refreshGlobalDominance({force}).catch(()=>null);
  const now=Date.now(),fresh=liveDominanceGlobal(now);
  let dominance=null;
  try{dominance=buildDominanceCard({global:fresh,deltas:fresh?computeDominanceDeltas(fresh,dominanceCache.history):null,candles:loadDominanceCandles(),now,error:dominanceCache.error,fetchedAt:dominanceCache.at||null})}
  catch(e){dominance={key:'BTC.D',kind:'DOMINANCE',label:'BTC.D',ok:false,errorKo:'조회 실패',error:String(e.message||e).slice(0,160)}}
  let ratios=[];try{ratios=await marketRatioReader.cards()}catch(e){console.warn('[MARKET_RATIOS]',e.message)}
  marketRatiosLast=buildMarketRatiosReport({dominance,ratios,now:Date.now()});
  return marketRatiosLast;
 })();
 try{return await marketRatiosInflight}finally{marketRatiosInflight=null}
}
// High-impact economic calendar cache on disk (read-only macro schedule, 30m TTL + 7d fallback).
const econCalendarFile=path.join(storage.dir,'economic-calendar.json');
const econCache={events:[],at:0,error:'',failedAt:0,loaded:false,inflight:null};
const chipCalendar={events:[],checkedAt:null,attemptedAt:0,pending:null,error:false};
function refreshChipNotices(){
 if(chipCalendar.pending)return chipCalendar.pending;
 if(Date.now()-chipCalendar.attemptedAt<(chipCalendar.error?300000:3600000))return;
 chipCalendar.attemptedAt=Date.now();
 chipCalendar.pending=fetchChipNotices().then(events=>{
  chipCalendar.events=events;chipCalendar.checkedAt=Date.now();chipCalendar.error=false;
  marketEventWatch?.absorb(events,'export-controls');
 }).catch(()=>{chipCalendar.error=true}).finally(()=>{chipCalendar.pending=null});
 return chipCalendar.pending;
}
const chipCalendarFields=()=>({chipNotices:chipCalendar.events,chipCheckedAt:chipCalendar.checkedAt,chipError:chipCalendar.error});
let adpWatch,marketEventWatch;
function dashboardCalendar(){
 return buildEconomicCalendarReport({...chipCalendarFields(),events:econCache.events,officialAdp:adpWatch?.state,
  scheduledMarketEvents:marketEventWatch?.events(),marketEventSourcesDelayed:[...(marketEventWatch?.errors||[])],
  updatedAt:Math.max(econCache.at,adpWatch?.state?.observedAt||0),error:econCache.error});
}
async function sendCalendarAlert(text){
 if(persisted.notifySettings?.telegramLive===false)return false;
 const topic=[[CONFIG.tgCrimeToken,CONFIG.tgCrimeChat],[CONFIG.tgOnchainToken,CONFIG.tgOnchainChat]].find(([token,chat])=>token&&chat);
 const chat=topic?.[1]||(CONFIG.tgToken&&(await resolveTradeTelegramDestination()).chatId);
 if(!chat)return false;
 const {response}=await sendRealTradeRequest({...(topic?{_botToken:topic[0]}:{}),chat_id:chat,text,disable_web_page_preview:true});
 if(!response?.ok||(await response.json()).ok!==true)throw Error('텔레그램 전송 실패');
 return true;
}
try{
 adpWatch=new AdpWatch({file:path.join(storage.dir,'adp-release.json'),send:sendCalendarAlert,
  publish:()=>send('economic-calendar',dashboardCalendar())});
}catch(e){console.warn('[ADP]',e.message)}
try{
 marketEventWatch=new MarketEventWatch({file:path.join(storage.dir,'market-events.json'),send:sendCalendarAlert,
  publish:()=>send('economic-calendar',dashboardCalendar())});
}catch(e){console.warn('[MARKET EVENTS]',e.message)}
function tickMarketEvents(){
 if(!marketEventWatch)return;
 void marketEventWatch.refresh().catch(e=>console.warn('[MARKET EVENTS]',e.message));
 void refreshChipNotices();
 void marketEventWatch.notify().catch(e=>console.warn('[MARKET EVENTS TELEGRAM]',e.message));
}
function tickAdp(){
 if(!adpWatch)return;
 loadEconCache();
 const event=activeAdpEvent(econCache.events,Date.now(),adpWatch.state);
 if(event)void adpWatch.tick(event).catch(e=>console.warn('[ADP]',e.message));
}
function loadEconCache(){
 if(econCache.loaded)return;
 econCache.loaded=true;
 try{
  const d=JSON.parse(fs.readFileSync(econCalendarFile,'utf8'));
  if(Array.isArray(d?.events)){econCache.events=d.events.filter(x=>x&&Number.isFinite(x.at));econCache.at=Number(d.at)||0}
 }catch{}
}
async function refreshEconomicCalendar({force=false}={}){
 loadEconCache();
 const now=Date.now();
 const watch=isReleaseWatchWindow(econCache.events,now);
 const ttl=watch?12000:(force?20000:30*60000);
 if(econCache.events.length&&now-econCache.at<ttl)return econCache.events;
 if(!force&&!watch&&econCache.error&&now-(econCache.failedAt||0)<10*60000)return econCache.events.length&&now-econCache.at<7*86400000?econCache.events:[];
 if(watch&&econCache.error&&now-(econCache.failedAt||0)<20000)return econCache.events;
 if(econCache.inflight)return econCache.inflight;
 const prevEvents=econCache.events;
 econCache.inflight=(async()=>{
  try{
   const events=await fetchEconomicCalendar({now:Date.now()});
   econCache.events=events;
   econCache.at=Date.now();
   econCache.error='';
   econCache.failedAt=0;
   try{fs.writeFileSync(econCalendarFile+'.tmp',JSON.stringify({at:econCache.at,events}));fs.renameSync(econCalendarFile+'.tmp',econCalendarFile)}catch{}
   const released=findNewlyReleasedEvents(prevEvents,events);
   if(released.length){
    console.log('[ECON RELEASE]',released.map(e=>`${e.titleKo}: 실제 ${e.actual}${e.forecast?` (예상 ${e.forecast})`:''}`).join(' | '));
    try{send('economic-calendar',dashboardCalendar())}catch{}
   }
   return events;
  }catch(e){
   econCache.error=String(e.message||e);
   econCache.failedAt=Date.now();
   console.warn('[ECON CALENDAR]',econCache.error);
   return econCache.events.length&&Date.now()-econCache.at<7*86400000?econCache.events:[];
  }finally{econCache.inflight=null}
 })();
 return econCache.inflight;
}
// External signal alert inbox & manual-order helper (NEVER executes orders automatically).
const externalWebhookSecret=String(process.env.EXTERNAL_SIGNAL_WEBHOOK_SECRET||'').trim();
const externalSignals=new ExternalSignalInbox({filePath:path.join(storage.dir,'external-signals.json')});
// Public Telegram channel monitor (default: aoying999) — trading posts only, translated Chinese -> Korean, zero auto-orders.
const watchedTelegramChannels=parseChannelHandles(process.env.WATCH_TELEGRAM_CHANNELS);
const watchedTelegramPollMs=Math.max(15000,Number(process.env.WATCH_TELEGRAM_POLL_MS)||30000);
const telegramChannelWatch=new TelegramChannelWatcher({
 channels:watchedTelegramChannels,
 filePath:path.join(storage.dir,'telegram-channel-watch.json'),
 translate:googleTranslate,
});
function externalSignalsSnapshot(){
 return {
  ...externalSignals.snapshot({webhookConfigured:Boolean(externalWebhookSecret)}),
  channelWatch:telegramChannelWatch.snapshot(),
 };
}
function notifyExternalSignal(item,{notifyTelegram=true}={}){
 if(!item)return;
 const prefill={
  symbol:item.symbol,
  side:item.side,
  orderType:item.orderType,
  limitPrice:item.entryPrice,
  tpPrice:item.tpPrice,
  slPrice:item.slPrice,
  leverage:item.leverage,
  marginMode:item.marginMode,
  note:`🔔 [${item.source}] ${item.symbol} ${item.side==='LONG'?'롱':'숏'} 수동 확인`,
 };
 try{send('external-signal',{item,inbox:externalSignalsSnapshot()})}catch{}
 try{send('live-notice',{type:'EXTERNAL_SIGNAL',hash:'#livegate',symbol:item.symbol,text:formatExternalSignalNotice(item),prefill,at:item.receivedAt})}catch{}
 if(notifyTelegram){
  try{void sendTradeTelegram(formatExternalSignalTelegram(item))}catch{}
 }
}
async function pollTelegramChannels({force=false}={}){
 if(!watchedTelegramChannels.length)return {ok:true,checked:false,errors:[],newAlerts:[],snapshot:telegramChannelWatch.snapshot()};
 const r=await telegramChannelWatch.poll({force});
 if(r.errors?.length){
  for(const err of r.errors)console.warn(`[TG CHANNEL @${err.channel}]`,err.error);
 }
 if(r.newAlerts?.length){
  for(const post of r.newAlerts){
   const prefill=channelPostPrefill(post);
   try{send('live-notice',{type:'EXTERNAL_SIGNAL',hash:prefill?'#livegate':'#signals',symbol:post.symbol||post.channel,text:formatChannelAlertNotice(post),prefill,at:post.receivedAt})}catch{}
   try{void sendTradeTelegram(formatChannelAlertTelegram(post))}catch{}
   console.log(`[TG CHANNEL @${post.channel}]`,post.actionKo,post.symbol||'',post.side||'',post.url);
  }
  try{send('external-signal',{inbox:externalSignalsSnapshot()})}catch{}
 }else if(r.bootstrapped||r.checked||force){
  try{send('external-signal',{inbox:externalSignalsSnapshot()})}catch{}
 }
 return r;
}
if(watchedTelegramChannels.length){
 setTimeout(()=>{void pollTelegramChannels({force:true}).catch(e=>console.warn('[TG CHANNEL]',e.message))},4000).unref?.();
 setInterval(()=>{void pollTelegramChannels().catch(e=>console.warn('[TG CHANNEL]',e.message))},watchedTelegramPollMs).unref?.();
}
async function refreshVenueOnlyList(){
 if(!CONFIG.venueOnly.enabled||!state.activeSymbols.length)return;
 if(Date.now()-state.venueOnlyInfo.at<(state.venueOnlyInfo.error?60000:10*60000))return;
 try{
  // Gate.io only (BingX retired 2026-12-16).
  const [gc,gt]=await Promise.all([venueQuotes.clients.GATEIO.loadContracts(),venueQuotes.clients.GATEIO.tickers()]);
  // Without market caps nothing is added: a coin whose size cannot be checked is not traded.
  const caps=await refreshMarketCaps();if(!caps)throw Error('시총 자료(CoinGecko) 조회 실패 — 바이낸스 미상장 코인 보류: '+(state.marketCaps.error||'원인 미상'));
  const volumes=venueVolumes({gateTickers:gt});
  // Size is judged by MARKET CAP: the reference coins (AKEUSDT, JCTUSDT) are examples of the size
  // wanted, so the floor is VENUE_ONLY_REFERENCE_RATIO x the smaller reference market cap (never
  // below VENUE_ONLY_MIN_MARKET_CAP_USD). Volume only has to clear a tradable minimum (1M$).
  const refCaps=CONFIG.venueOnly.references.map(sym=>{const v=volumes.get(sym);return v?marketCapFor(sym,v.price,caps)?.marketCap:null}).filter(x=>x>0);
  const mcapFloor=Math.max(CONFIG.venueOnly.minMarketCap,refCaps.length?Math.min(...refCaps)*CONFIG.venueOnly.referenceRatio:0);
  const picked=selectVenueOnlyCoins({binanceSymbols:state.activeSymbols,contracts:{GATEIO:gc},volumes,minVolume:CONFIG.venueOnly.minVolume??1e6});
  const screened=screenByMarketCap(picked.coins,caps,{minMarketCap:mcapFloor,maxVolumeToCap:CONFIG.venueOnly.maxVolumeToCap});
  const coins=screened.kept.slice(0,CONFIG.venueOnly.max);
  const dropped=screened.dropped.reduce((m,c)=>(m[c.reason]=(m[c.reason]||0)+1,m),{});
  state.venueOnly=new Map(coins.map(c=>[c.symbol,{...c,priceAt:Date.now()}]));state.venueOnlySet=new Set(state.venueOnly.keys());
  state.venueOnlyInfo={at:Date.now(),threshold:picked.threshold,thresholdSource:'VOLUME_MIN',count:coins.length,error:'',
   beforeMarketCap:picked.coins.length,droppedByMarketCap:dropped,minMarketCap:mcapFloor,
   kept:coins.slice(0,60).map(c=>({symbol:c.symbol,marketCap:c.marketCap,quoteVolume:c.quoteVolume})),droppedSample:screened.dropped.slice(0,40).map(c=>({symbol:c.symbol,reason:c.reason,marketCap:c.marketCap,quoteVolume:c.quoteVolume})),marketCapSource:refCaps.length?'REFERENCE':'MINIMUM',referenceCaps:refCaps};
  console.log(`[VENUE-ONLY] ${coins.length}개 코인 (시총 ≥ ${(mcapFloor/1e6).toFixed(1)}M$ ${refCaps.length?'= 기준 코인 시총 '+(Math.min(...refCaps)/1e6).toFixed(1)+'M$ × '+CONFIG.venueOnly.referenceRatio:'(기준 코인 시총 미확인 → 최소값)'}, 24h 거래대금 ≥ ${(picked.threshold/1e6).toFixed(1)}M$; 제외: 시총 미확인 ${dropped.MCAP_UNKNOWN||0}·시총 부족 ${dropped.MCAP_TOO_SMALL||0}·거래대금 과다 ${dropped.VOLUME_TO_MCAP_TOO_HIGH||0})`);
 }catch(e){state.venueOnlyInfo={...state.venueOnlyInfo,at:Date.now(),error:String(e.code||e.message)};console.warn('[VENUE-ONLY]',e.code||e.message)}
}
let venueOnlyScanActive=false;
async function runVenueOnlyScan(){
 if(!CONFIG.venueOnly.enabled||venueOnlyScanActive)return;venueOnlyScanActive=true;
 try{
  await refreshVenueOnlyList();
  const list=[...state.venueOnlySet];if(!list.length)return;
  // Every coin is re-checked within about 40 minutes (a confirmed 1H pattern stays valid 75 minutes).
  const batch=Math.min(list.length,Math.max(CONFIG.venueOnly.batch,Math.ceil(list.length/40)));
  for(let j=0;j<batch;j++){
   const symbol=list[(state.venueOnlyCursor+j)%list.length];
   try{await checkSymbol(symbol)}catch(e){state.venueOnlyInfo.error=`${symbol}: ${e.code||e.message}`}
  }
  state.venueOnlyCursor=(state.venueOnlyCursor+batch)%list.length;
 }finally{venueOnlyScanActive=false}
}
const analyzing=new Set();
const pendingAnalyses=new Map();
async function checkSymbol(symbol, force=false){
 const existing=pendingAnalyses.get(symbol);
 if(existing){
  if(!force)return existing;
  // Closing candle events must not be silently discarded during a periodic scan.
  try{await existing}catch{}
 }
 // Invalidate after the older request finishes; it must not repopulate stale cached candles.
 if(force){invalidateCandles(symbol);invalidateBtc4hIfStale()}
 const task=checkSymbolInternal(symbol,force);
 pendingAnalyses.set(symbol,task);analyzing.add(symbol);
 try{return await task}finally{
  if(pendingAnalyses.get(symbol)===task){pendingAnalyses.delete(symbol);analyzing.delete(symbol)}
 }
}
async function checkSymbolInternal(symbol, force=false){
 if(!scannedSymbol(symbol))return null;
 const venueOnly=venueOnlySymbol(symbol),chartVenue=venueOnly?chartVenueFor(symbol):'BINANCE';
 if(venueOnly&&force)invalidateVenueCandles(symbol);
 const meta=venueOnly?{...state.venueOnly.get(symbol),filters:{PRICE_FILTER:{tickSize:venueEntry(chartVenue,symbol).contract?.tickSize}}}:state.quotes.get(symbol)||{};
 const bars=venueOnly?(interval,limit)=>venueKlines(symbol,interval,limit):(interval,limit)=>closedKlines(symbol,interval,limit);
 const [h1,h4,btcH4]=await Promise.all([bars('1h',200),bars('4h',301),symbol==='BTCUSDT'?Promise.resolve(null):closedKlines('BTCUSDT','4h',301)]);
 if(venueOnly){const last=h1?.at(-1);if(last)meta.price=Number(last[4])}
 const out=analyze(symbol,h1,h4,[],meta.price,{quoteVolume:meta.quoteVolume,priceChangePercent:meta.change,btcH4Rows:btcH4??h4});
 out.analysisVenue=chartVenue;out.venueOnly=venueOnly;out.tradeApproval=false;out.scorePolicy=getSignalScorePolicy();
 // Where the closed candles came from (report only): every list from the WebSocket cache, else REST.
 out.candleSource=!venueOnly&&h1?.source==='WS'&&h4?.source==='WS'&&(symbol==='BTCUSDT'||btcH4?.source==='WS')?'WS':'REST';
 // Market cap (CoinGecko) feeds the leverage rule: bigger coins get more leverage.
 {const caps=state.marketCaps.caps,cap=Number(meta.marketCap)>0?Number(meta.marketCap):caps?marketCapFor(symbol,meta.price,caps)?.marketCap:null;if(cap>0)out.marketCap=cap}
 if(out.pattern&&out.technicalQualified===true){
  try{
   // Binance = chart analysis. Size and entry come from the execution venue (Gate.io).
   const chartTick=Number(meta.filters?.PRICE_FILTER?.tickSize);
   await Promise.all(CONFIG.paperVenues.map(venue=>refreshVenueBook(venue,symbol,{maxAgeMs:3000})));
   const selection=selectExecutionVenue({signal:out,venues:Object.fromEntries(CONFIG.paperVenues.map(v=>[v,venueEntry(v,symbol)])),
    allowed:CONFIG.paperVenues,maxRiskUSD:CONFIG.maxRiskUSD});
   out.venueCandidates=selection.candidates;
   const chosen=selection.chosen,estimate=chosen?.estimate??{eligible:false,reasons:['EXECUTION_VENUE_UNAVAILABLE']};
   out.venueExecution=estimate;
   if(chosen){
    const contract=venueEntry(chosen.venue,symbol).contract;
    out.executionVenue=chosen.venue;out.venueSymbol=contract.venueSymbol;
    out.venueContract={tickSize:contract.tickSize,quantityStep:contract.quantityStep,quantityUnit:contract.quantityUnit,contractSizeBase:contract.contractSizeBase,minQuantityBase:contract.minQuantityBase,minNotionalUSDT:contract.minNotionalUSDT??null,
     decimalSizes:contract.decimalSizes===true,decimalStepFallback:contract.decimalStepFallback===true,contractStep:contract.contractStep??null};
    out.rawStop=out.stop;out.stop=chosen.stop;
    // Other venues that list the coin and could take the same entry: the live order goes there when
    // the paper venue has no live keys (routeLiveSignal).
    out.liveAlternatives=selection.candidates.filter(c=>c.eligible&&c.venue!==chosen.venue).map(c=>{const k=venueEntry(c.venue,symbol).contract;
     return {venue:c.venue,venueSymbol:k.venueSymbol,entryBasis:c.entryBasis,quantity:c.quantity,estimatedStopLossUSD:c.estimatedStopLossUSD,spreadBps:c.spreadBps,quotedAt:Date.now(),venueContract:{tickSize:k.tickSize,quantityStep:k.quantityStep,quantityUnit:k.quantityUnit,contractSizeBase:k.contractSizeBase,minQuantityBase:k.minQuantityBase,minNotionalUSDT:k.minNotionalUSDT??null,
      decimalSizes:k.decimalSizes===true,decimalStepFallback:k.decimalStepFallback===true,contractStep:k.contractStep??null}}});
   }
   if(estimate.eligible&&Number.isFinite(chartTick)&&chartTick>0){
    const contract=venueEntry(chosen.venue,symbol).contract;
    out.venueOrder=venueOrderQuantity(contract,estimate.quantity);
    // The profile is built from Binance trades on Binance's tick grid; targets use the venue tick.
    const profileResult=await (venueOnly?venueProfiles:profiles).get(symbol,{tickSize:chartTick,eligible:true}),costs=venueCosts(contract,estimate.spreadBps);
    const targetPlan=planVolumeTargets({profileResult,direction:out.direction,entry:estimate.entryBasis,stop:out.stop,quantity:estimate.quantity,
     tickSize:estimate.tickSize,quantityStep:estimate.quantityStep,minQuantity:estimate.minQuantity,minNotional:estimate.minNotional,
     contractSizeBase:1,quantityUnit:'BASE_ASSET',notionalCurrency:'USDT',unitsVerified:true,costs,minNetRR:1.8,targetMode:CONFIG.targetMode,obstacleFraction:CONFIG.targetObstacleFraction},{now:Date.now()});
    out.targetPlan={...targetPlan,quantity:estimate.quantity,quantityUnit:'BASE_ASSET',notionalCurrency:'USDT',
     minNotional:estimate.minNotional,minQuantity:estimate.minQuantity,quantityStep:estimate.quantityStep,tickSize:estimate.tickSize,costAssumptions:costs,
     // Diagnostics only: keep the collector's own reason, which planVolumeTargets wraps as VOLUME_PROFILE_NOT_AVAILABLE.
     ...(targetPlan.ok?{}:{profileReasons:Array.isArray(profileResult?.reasons)?profileResult.reasons.slice(0,6):[]})};
    if(targetPlan.ok){out.referenceEntry=out.entry;out.entry=estimate.entryBasis;[out.target1,out.target2,out.target3]=targetPlan.targets;out.targets=targetPlan.targets;
     // Paper only: adds at volume zones before the stop (one trade per setup, same worst-case loss).
     if(CONFIG.stopZoneAdds){
      // Zones: the 3-day profile plus the deeper 15m window (Binance coins; venue-only coins use the 3-day one).
      const deep=!venueOnly&&CONFIG.dcaZoneDays>3?await deepProfiles.get(symbol,{tickSize:chartTick,eligible:true}).catch(()=>null):null;
      const toZones=list=>list.slice(0,60).map(z=>({priceLow:z.priceLow,priceHigh:z.priceHigh}));
      const zoneSets=[{label:'15분봉 '+(deep?.ok?`3일+${CONFIG.dcaZoneDays}일`:'3일'),zones:toZones([...(profileResult?.profile?.hvn||[]),...(deep?.ok?deep.profile.hvn:[])])}];
      out.paperAddInputs={zoneSets,atr:Number(out.atr)||0,tickSize:estimate.tickSize,quantityStep:estimate.quantityStep,minQuantity:estimate.minQuantity,minNotional:estimate.minNotional,takerRate:costs.takerRate};
      // No zone fits: change the timeframe (1h, then 4h) until one does.
      let preview=TREND_GATE_PATTERNS.includes(out.pattern)?null:zoneScaleInPlan(out,1);
      for(const f of venueOnly?venueZoneFallbacks:binanceZoneFallbacks){
       if(preview||TREND_GATE_PATTERNS.includes(out.pattern))break;
       const r=await f.collector.get(symbol,{tickSize:chartTick,eligible:true}).catch(()=>null);
       if(!r?.ok||!r.profile?.hvn?.length)continue;
       zoneSets.push({label:f.label,zones:toZones(r.profile.hvn)});preview=zoneScaleInPlan(out,1);
      }
      if(preview)out.paperAddsPreview={unitQty:preview.dca.unitQty,adds:preview.dca.adds.length,fullQty:preview.dca.full.quantity,stop:preview.dca.stop,zoneSource:preview.zoneSource};
     }}
   }
   else if(!chosen)out.targetPlan={ok:false,code:'TP_PROFILE_UNAVAILABLE',reasons:['EXECUTION_VENUE_UNAVAILABLE']};
  }catch{out.targetPlan={ok:false,code:'TP_PROFILE_UNAVAILABLE',reasons:['PUBLIC_EXECUTION_OR_PROFILE_UNAVAILABLE']};}
 }

 // 1H closed-candle pattern and 4H trend are already validated in analyze().
 // No shorter than 1H timeframe is queried or required for a confirmed setup.
 out.confirmedTimeframes=['1h','4h'];
 // Historical/approaching observations never affect actual signals, alerts or simulated PNL.
 // Browser and Telegram both receive final signals only.
 if(!scannedSymbol(symbol))return null;
 const decision=assessAnalysis(out);
 out.execution=decision.execution;out.decision=decision;
 out.qualified=decision.ready;
 if(out.pattern)out.status=decision.ready?'signal':'watch';
 out.executionStatus=decision.execution.eligible?'호가·비용 기준 통과':'실매매 검증 보류';
 if(decision.execution.eligible){
  const e=decision.execution;
  out.risk={...(out.risk||{}),nominal:e.notional,margin:e.notional/(out.risk?.leverage||3),riskUSD:e.estimatedStopLossUSD,costUSD:e.spreadCostUSD};
 }
 if(decision.technical&&!decision.venue){state.blockedSignals++;state.lastBlockReason=decision.reasons.join(' / ')}
 state.analyses.set(symbol,out);
 publishCryptoSignal(out,decision);
 return out;
}
function publishCryptoSignal(row,decision,now=Date.now()){
 if(!decision.ready||!storageHealth.healthy)return;
 // Observe the validated scanner output, but never route actual market data to
 // the offline simulation engine or alter the existing paper registration.
 const {symbol,direction,pattern}=row;
 const paperKey=signalKey({market:'CRYPTO',symbol,direction,pattern,barAt:row.patternConfirmedAt});
 // Study-material patterns keep their pattern stop: no zone adds (paper and live).
 const noAdds=TREND_GATE_PATTERNS.includes(row.pattern);
 // The same fresh approval may be observed by a scan and many ticker events.
 // Persist each paper registration and alert once, including after a restart.
 if(CONFIG.paperTrading&&!paper.store.seen[paperKey]){
  const sizeScale=nextSizeScale(paper.store),adds=noAdds?null:zoneScaleInPlan(row,sizeScale);
  paper.register(adds?{...row,stop:adds.dca.stop,targetPlan:adds.targetPlan,dca:adds.dca,sizeScale,leverage:adds.leverage}:row,{market:'CRYPTO',symbol,quoteEligible:true});
 }
 const key=`${symbol}:${direction}:${pattern}:${row.time}`;
 if(persisted.seen[key])return;
 const item={...row,decision,execution:decision.execution,qualified:true,status:'signal',id:key};
 const nextSeen={...persisted.seen,[key]:now};
 const seenKeys=Object.keys(nextSeen);
 if(seenKeys.length>5000){
  const cutoff=now-14*86400000;
  for(const k of seenKeys)if(k!==key&&!(Number(nextSeen[k])>cutoff))delete nextSeen[k];
  const remaining=Object.keys(nextSeen);
  if(remaining.length>5000){remaining.sort((a,b)=>(Number(nextSeen[a])||0)-(Number(nextSeen[b])||0));for(const k of remaining.slice(0,remaining.length-5000))if(k!==key)delete nextSeen[k]}
 }
 save({...persisted,seen:nextSeen,alerts:[item,...persisted.alerts].slice(0,200)});
 send('alert',item);void tgNotify(item);
 console.log('[SIGNAL]',symbol,direction,pattern,row.score);
}
// Paper 1H position as one split-buy trade: entry 1 unit, then adds of 1, 2, 4 ... units at the
// volume zones against the position (HOURLY_MAX_ADDS, 5-10, default 7), and the stop BEYOND the last add
// (planZoneDca, the same rule as the scalps). Unit = balance x DCA_UNIT_PCT x leverage, where the
// leverage comes from the score and market cap; the margin / liquidation / max-loss checks of
// planZoneDca apply. Null when no zone fits: the position then uses the pattern stop as before.
// Paper account (cross margin): PAPER_BALANCE_USD plus every realized paper result.
function paperAccountBalance(){return CONFIG.paperBalanceUSD+(paper.store.closed||[]).reduce((s,x)=>s+(Number(x.realizedPnLUSD)||0),0)}
function zoneScaleInPlan(row,sizeScale){
 const inp=row.paperAddInputs;if(!inp||!row.targetPlan?.ok)return null;
 const leverage=leverageForScore(row.score,row.marketCap)??10;
 const balanceUSD=paperAccountBalance();
 // Zone sets in timeframe order (15m, then the 1h / 4h fallbacks); the first that gives an add wins.
 for(const set of inp.zoneSets||[{label:'15분봉',zones:inp.zones||[]}]){
  const dca=planZoneDca({direction:row.direction,entry:row.entry,atr:inp.atr,zones:set.zones,balanceUSD,leverage,unitPct:CONFIG.dcaUnitPct*sizeScale,
   tickSize:inp.tickSize,quantityStep:inp.quantityStep,minQuantity:inp.minQuantity,minNotional:inp.minNotional,takerRate:inp.takerRate,
   settings:{maxLossPct:CONFIG.dcaMaxLossPct,maxAdds:CONFIG.hourlyMaxAdds}});
  if(!dca.ok||!dca.adds.length)continue;
  const targetPlan=planWithQuantity(row.targetPlan,dca.unitQty);if(!targetPlan)continue;
  return {targetPlan,dca:{...dca,zoneSource:set.label},leverage,zoneSource:set.label};
 }
 return null;
}
// Event-driven scanner. The global mini-ticker stream supplies fast price updates;
// per-symbol 1H + 4H kline close streams trigger re-analysis at candle completion.
// Historical candles remain REST snapshots, not tick-perfect.
const liveQueue=[];const queued=new Set();const lastTrigger=new Map();let liveWorkers=0;
const liveSockets=[];let liveSubscriptionKey='';let streamRequestId=1;let liveSocketsStartedAt=0;
// BTC 4H (the long filter and score context) must not come from a cache taken before the last 4H
// close: drop it once the newest cached bar has closed, so the closed bar is read again.
function invalidateBtc4hIfStale(now=Date.now()){const key='/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=301',rows=apiCache.get(key)?.data;
 if(Array.isArray(rows)&&Number(rows.at(-1)?.[6])<now)apiCache.delete(key)}
function invalidateCandles(symbol){for(const interval of ['1h','4h'])for(const suffix of [150,110,100,200,301])apiCache.delete(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${suffix}`)}
function queueLive(symbol,reason='stream'){
 if(!state.activeSet.has(symbol)&&!state.researchSet.has(symbol))return false;
 const candleClose=reason.endsWith('-close');
 if(queued.has(symbol)){
   if(candleClose){const existing=liveQueue.find(q=>q.symbol===symbol);if(existing)existing.reason=reason}
   return false;
 }
 if(liveQueue.length>=500){
   if(!candleClose)return false;
   const drop=liveQueue.findIndex(x=>!x.reason.endsWith('-close'));
   if(drop<0)return false;
   queued.delete(liveQueue[drop].symbol);liveQueue.splice(drop,1);
 }
 const now=Date.now(),limit=candleClose?0:30000;
 if(now-(lastTrigger.get(symbol)||0)<limit)return false;
 lastTrigger.set(symbol,now);queued.add(symbol);liveQueue.push({symbol,reason});state.livePending=liveQueue.length;
 void drainLive();return true;
}
async function drainLive(){
 while(liveWorkers<3 && liveQueue.length){
  liveWorkers++;(async()=>{
   try{while(liveQueue.length){const item=liveQueue.shift();queued.delete(item.symbol);
    if(!state.activeSet.has(item.symbol)&&!state.researchSet.has(item.symbol))continue;
    let fromCache=false;
    try{const output=await checkSymbol(item.symbol,item.reason.includes('close'));fromCache=output?.candleSource==='WS';if(output){state.liveAnalyzed++;state.lastLiveTrigger=Date.now()}else{state.liveLastError=item.symbol+': 분석 결과 없음'};
      send('live',{symbol:item.symbol,reason:item.reason,at:state.lastLiveTrigger,signals:relevantSignals(),patterns:[],watch:[]});
    }catch(e){console.warn('[LIVE]',item.symbol,item.reason,e.message)}
    // The 180 ms gap paces REST reads; an analysis served from the candle cache made none.
    if(!fromCache)await new Promise(r=>setTimeout(r,180));state.livePending=liveQueue.length;
   }}finally{liveWorkers--;if(liveQueue.length)void drainLive()}
  })();
 }
}
function priceLevelTrigger(symbol,prev,price){
 const analysis=state.analyses.get(symbol);
 if(!analysis||!Number.isFinite(prev)||!Number.isFinite(price)||price<=0||Date.now()-analysis.scannedAt>60*60000)return;
 const spots=[...(analysis.supports||[]),...(analysis.resistances||[])].map(x=>x.price).filter(x=>x>0);
 // Near/through a previously inferred level, *not* a standalone trading signal.
 const relevant=spots.some(level=>(prev-level)*(price-level)<=0 || Math.abs(price-level)/level<0.0012 && Math.abs(prev-price)/level>=0.00035);
 if(relevant)queueLive(symbol,'price-level');
}
function refreshLiveSubscriptions(){
 const monitored=state.activeSymbols;
 if(!monitored.length){for(const ws of liveSockets){try{ws.close()}catch{}}liveSockets.length=0;liveSubscriptionKey='';liveSocketsStartedAt=0;state.liveWS='offline';state.liveWatched=0;return}
 const streams=[...monitored.map(s=>s.toLowerCase()+'@kline_1h'),...monitored.map(s=>s.toLowerCase()+'@kline_4h')];
 klineStream.keepAlso(monitored);
 const key=streams.join('|');if(key===liveSubscriptionKey&&liveSockets.some(ws=>ws.readyState===WebSocket.OPEN))return;
 liveSubscriptionKey=key;for(const ws of liveSockets){try{ws.close()}catch{}}liveSockets.length=0;liveSocketsStartedAt=Date.now();
 state.liveWS='connecting';state.liveWatched=streams.length;state.liveSubscribeAcks=0;state.liveSubscribeErrors=0;state.lastLiveDataAt=0;
 const groups=[];for(let i=0;i<streams.length;i+=450)groups.push(streams.slice(i,i+450));
 for(const group of groups){
  const ws=new WebSocket('wss://fstream.binance.com/market/stream');liveSockets.push(ws);
  ws.addEventListener('open',()=>{if(!liveSockets.includes(ws))return;state.liveWS='connecting';send('status',getStatus());
   // 50 stream subscriptions per control message, spaced to avoid inbound rate limits.
   group.forEach((_,idx)=>{if(idx%50)return;const chunk=group.slice(idx,idx+50);
    setTimeout(()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({method:'SUBSCRIBE',params:chunk,id:String(streamRequestId++)}))},Math.floor(idx/50)*230);
   });
  });
  ws.addEventListener('message',e=>{try{
   const raw=JSON.parse(e.data);
   if(Object.prototype.hasOwnProperty.call(raw,'result') && raw.id){
    if(raw.result===null)state.liveSubscribeAcks++;
    else{state.liveSubscribeErrors++;state.liveLastError='구독 거절: '+JSON.stringify(raw).slice(0,160)}
    send('status',getStatus());return;
   }
   if(raw.code || raw.error){state.liveSubscribeErrors++;state.liveLastError=JSON.stringify(raw).slice(0,170);send('status',getStatus());return}
   const msg=raw.data||raw,k=msg.k;
   if(msg.e!=='kline'||!k||!monitored.includes(msg.s)||Number(msg.st||1)!==1)return;
   state.lastLiveDataAt=Date.now();state.liveWS='connected';
   if(!k.x)return;
   state.lastLiveCandleClose=Date.now();
   // The closed 1H / 4H candle into the cache before the analysis below reads it.
   if(KLINE_STREAM_ON)klineStream.ingestEvent(msg);
   const interval=k.i;if(interval==='1h'||interval==='4h')queueLive(msg.s,interval+'-close');
   send('status',getStatus());
  }catch(err){state.liveLastError='실시간 봉 수신 오류: '+err.message}});
  ws.addEventListener('close',()=>{if(!liveSockets.includes(ws))return;state.liveWS='offline';send('status',getStatus());
   setTimeout(()=>{if(liveSubscriptionKey===key)recoverLive()},4000);
  });
  ws.addEventListener('error',()=>{state.liveWS='offline';send('status',getStatus())});
 }
}
// A connected socket alone is not proof of live candle events; recover a silent or stuck-connecting feed.
setInterval(()=>{
 if(!state.activeSet.size&&!state.researchSet.size)return;
 if(liveSockets.length&&liveSockets.every(ws=>ws.readyState===WebSocket.CONNECTING)&&liveSocketsStartedAt&&Date.now()-liveSocketsStartedAt>30000){
  state.liveWS='offline';state.liveLastError='봉 스트림 연결 지연(30초 초과) · 재구독';console.warn('[LIVE] Stuck CONNECTING socket, resubscribing');recoverLive();send('status',getStatus());return;
 }
 if(!liveSockets.some(ws=>ws.readyState===WebSocket.OPEN))return;
 const last=state.lastLiveDataAt||state.lastMarketListings;
 if(last&&Date.now()-last>90000){state.liveWS='offline';state.liveLastError='봉 데이터 90초 이상 미수신 · 재구독';console.warn('[LIVE] No candle data received, resubscribing');recoverLive();send('status',getStatus())}
},30000);
// Force rebuilding of sockets after an unexpected close. Does not affect symbol validation.
const _refreshSubscriptions=refreshLiveSubscriptions;
function recoverLive(){if(state.activeSet.size||state.researchSet.size){liveSubscriptionKey='';_refreshSubscriptions()}}

let marketWs, marketWsStartedAt=0, retryMs=1500; const changed=new Map();
function cryptoEntryAllowed(symbol,now=Date.now()){
 if(!storageHealth.healthy||!scannedSymbol(symbol)||state.rest!=='connected')return false;
 // A scalp entry is approved by its own 5m detection; it lives until its short expiry.
 // (Paper off: a stored scalp entry no longer holds the symbol.)
 const scalpPending=CONFIG.paperTrading&&paper.store.pending.find(x=>x.market==='CRYPTO'&&x.symbol===symbol&&isScalpStrategy(x.strategy));
 if(scalpPending)return now<=scalpPending.expiresAt;
 const analysis=state.analyses.get(symbol);
 if(!analysis?.patternConfirmed||!analysis.technicalQualified)return false;
 const decision=assessAnalysis(analysis,now);
 // An analysis can precede its first live price. Publish when the complete
 // approval becomes ready; registering on this tick still requires a later tick
 // for the fill, as enforced by PaperEngine's signalAt guard.
 publishCryptoSignal(analysis,decision,now);
 const pending=paper.store.pending.filter(x=>x.market==='CRYPTO'&&x.symbol===symbol);
 // An entry approval belongs to this exact completed candle/pattern. Do not
 // reuse approval for another analysis, or after its public quote has expired.
 if(pending.length!==1||analysis.pattern!==pending[0].pattern||analysis.direction!==pending[0].direction||
  analysis.patternConfirmedAt!==pending[0].barAt)return false;
 return decision.ready;
}
// ---- 5m reversal scalp mode (paper only) ----
const moveTracker=new MoveTracker();
const scalpState={enabled:CONFIG.scalpMode&&CONFIG.paperTrading,mode:'PAPER_ONLY',minMovePct:CONFIG.scalpMinMovePct,dca:{enabled:CONFIG.dcaMode,leverage:CONFIG.dcaLeverage,unitPct:CONFIG.dcaUnitPct,maxLossPct:CONFIG.dcaMaxLossPct,maxAdds:CONFIG.dcaMaxAdds,zoneDays:CONFIG.dcaZoneDays,paperBalanceUSD:CONFIG.paperBalanceUSD,marginMode:'CROSS'},lastRunAt:0,lastCandidates:[],checks:0,signals:[],recentRejects:[],error:''};
const scalpChecked=new Map(); // symbol -> last evaluated candle close time
let scalpActive=false;
async function runScalpCheck(now=Date.now()){
 if(!scalpState.enabled||scalpActive||state.rest!=='connected'||!storageHealth.healthy)return;
 scalpActive=true;
 try{
  // One job per (symbol, timeframe): the symbol moved at least that timeframe's move size within its window.
  const busySymbol=symbol=>paper.store.open.some(x=>x.symbol===symbol)||paper.store.pending.some(x=>x.symbol===symbol);
  const jobs=[];
  for(const interval of CONFIG.scalpIntervals){
   const tf=SCALP_TIMEFRAMES[interval],minMovePct=interval==='5m'?CONFIG.scalpMinMovePct:tf.minMovePct,bucket=Math.floor(now/tf.intervalMs);
   for(const c of moveTracker.candidates({now,windowMs:(SCALP_DEFAULTS.moveWindow+1)*tf.intervalMs,minMovePct,limit:CONFIG.scalpMaxChecks}))
    if(state.activeSet.has(c.symbol)&&!busySymbol(c.symbol)&&scalpChecked.get(c.symbol+':'+interval)!==bucket)jobs.push({...c,interval,minMovePct,bucket});
  }
  const candidates=jobs.sort((a,b)=>b.movePct-a.movePct).slice(0,CONFIG.scalpMaxChecks);
  scalpState.lastRunAt=now;scalpState.lastCandidates=candidates.map(c=>({symbol:c.symbol,interval:c.interval,movePct:Number(c.movePct.toFixed(2))}));
  for(const {symbol,interval,minMovePct,bucket} of candidates){
   if(busySymbol(symbol))continue;
   scalpChecked.set(symbol+':'+interval,bucket);scalpState.checks++;
   let rows;try{rows=await closedCandlesFirst({cache:KLINE_STREAM_ON?klineCache:null,symbol,interval,limit:60,now:Date.now(),rest:(s,i,l)=>binance(`/fapi/v1/klines?symbol=${encodeURIComponent(s)}&interval=${i}&limit=${l}`,20000)})}catch(e){scalpState.error=e.message;continue}
   const det=detectScalpReversal(rows,{symbol,now:Date.now(),interval,settings:{minMovePct}});
   const reject=(reasons,extra={})=>{scalpState.recentRejects=[{at:Date.now(),symbol,interval,direction:det.direction??null,reasons,...extra},...scalpState.recentRejects].slice(0,20)};
   if(!det.ok){reject(det.reasons,{evidence:det.evidence});continue}
   if(CONFIG.scalpTrendFilter){
    let trend=null;try{trend=fourHourTrend(await klines(symbol,'4h',301),Date.now())}catch{}
    if(!trendAllows(det.direction,trend)){reject([trend===null?'TREND_4H_UNAVAILABLE':'AGAINST_4H_TREND_'+trend.toUpperCase()]);continue}
   }
   await Promise.all(CONFIG.paperVenues.map(venue=>refreshVenueBook(venue,symbol,{maxAgeMs:3000})));
   const signal={symbol,direction:det.direction,entry:det.entry,stop:det.stop,atr:det.atr},sizeScale=nextSizeScale(paper.store);
   const selection=selectExecutionVenue({signal,venues:Object.fromEntries(CONFIG.paperVenues.map(v=>[v,venueEntry(v,symbol)])),allowed:CONFIG.paperVenues,maxRiskUSD:CONFIG.maxRiskUSD*sizeScale});
   const chosen=selection.chosen;
   if(!chosen){reject(['EXECUTION_VENUE_UNAVAILABLE',...selection.candidates.flatMap(c=>c.reasons).slice(0,4)]);continue}
   const contract=venueEntry(chosen.venue,symbol).contract,costs=venueCosts(contract,chosen.estimate.spreadBps);
   // Signal quality is judged with the reversal stop; with scale-in the stop moves to the zones.
   const quality=buildScalpPlan({signal:{...det,stop:chosen.stop},estimate:chosen.estimate,costs});
   if(!quality.ok){reject(quality.reasons);continue}
   let plan=quality,dca=null,stop=chosen.stop;
   if(CONFIG.dcaMode){
    const chartTick=Number(state.quotes.get(symbol)?.filters?.PRICE_FILTER?.tickSize);
    const profile=Number.isFinite(chartTick)&&chartTick>0?await profiles.get(symbol,{tickSize:chartTick,eligible:true}):null;
    if(!profile?.ok){reject(['DCA_VOLUME_PROFILE_UNAVAILABLE',...(profile?.reasons??[]).slice(0,3)]);continue}
    // Deeper zones are optional: if that fetch fails the plan uses the 3-day zones only.
    const deep=dcaZoneDaysFor(interval,CONFIG.dcaZoneDays)>3?await deepProfiles.get(symbol,{tickSize:chartTick,eligible:true}):null;
    const zones=[...profile.profile.hvn,...(deep?.ok?deep.profile.hvn:[])];
    const balanceUSD=paperAccountBalance();
    dca=planZoneDca({direction:det.direction,entry:chosen.estimate.entryBasis,atr:det.atr,zones,balanceUSD,leverage:CONFIG.dcaLeverage,unitPct:CONFIG.dcaUnitPct*sizeScale,
     tickSize:chosen.estimate.tickSize,quantityStep:chosen.estimate.quantityStep,minQuantity:chosen.estimate.minQuantity,minNotional:chosen.estimate.minNotional,takerRate:costs.takerRate,
     settings:{maxLossPct:CONFIG.dcaMaxLossPct,maxAdds:CONFIG.dcaMaxAdds}});
    if(!dca.ok){reject(dca.reasons);continue}
    stop=dca.stop;
    plan=buildScalpPlan({signal:{...det,stop},estimate:{...chosen.estimate,quantity:dca.unitQty},costs,minNetRR:0});
    if(!plan.ok){reject(plan.reasons);continue}
   }
   const row={symbol,direction:det.direction,pattern:det.pattern,entry:chosen.estimate.entryBasis,stop,atr:det.atr,patternConfirmedAt:det.barAt,...(dca?{dca}:{}),
    managementVersion:'VOLUME_PROFILE_V1',targetPlan:plan,targets:plan.targets,strategy:det.strategy,sizeScale,leverage:CONFIG.dcaLeverage,evidence:det.evidence,
    entryTimeoutMs:det.entryTimeoutMs,maxHoldMs:det.maxHoldMs,executionVenue:chosen.venue,venueSymbol:contract.venueSymbol,
    venueContract:{tickSize:contract.tickSize,quantityStep:contract.quantityStep,quantityUnit:contract.quantityUnit,contractSizeBase:contract.contractSizeBase,minQuantityBase:contract.minQuantityBase,minNotionalUSDT:contract.minNotionalUSDT??null,
     decimalSizes:contract.decimalSizes===true,decimalStepFallback:contract.decimalStepFallback===true,contractStep:contract.contractStep??null}};
   const accepted=paper.register(row,{market:'CRYPTO',symbol,quoteEligible:true});
   const item={at:Date.now(),symbol,interval,direction:det.direction,pattern:det.pattern,venue:chosen.venue,entry:row.entry,stop:row.stop,targets:plan.targets,
    netRR:Number(quality.estimatedNetRR.toFixed(2)),evidence:det.evidence,paperAccepted:accepted,...(dca?{dca:{adds:dca.adds.map(a=>({price:a.price,units:a.units})),stop:dca.stop,maxLossUSD:dca.full.maxLossUSD,maxLossPct:dca.full.maxLossPct,liquidationPrice:dca.full.liquidationPrice,leverage:dca.leverage}}:{})};
   scalpState.signals=[item,...scalpState.signals].slice(0,30);
   if(accepted){send('scalp',item);barLatency.record({kind:'PAPER_SCALP',symbol,interval,barCloseAt:det.barAt,path:rows?.source});console.log('[SCALP]',interval,symbol,det.direction,det.evidence.movePct+'%')}
   else reject(['PAPER_REJECTED:'+(paper.store.skipped.at(-1)?.reason||'unknown')]);
  }
 }catch(e){scalpState.error=e.message}
 finally{scalpActive=false}
}
// Scalps are paper-only: they run only with paper trading on.
if(scalpState.enabled)scheduleAligned(()=>runScalpCheck(),{periodMs:CONFIG.scalpIntervalMs,offsetMs:1500,enabled:ALIGNED_SCHEDULE});
// The 5m (and paper-scalp) candle streams: both scalp universes, their watchlists and held coins, and the 60 most liquid
// Binance coins, Binance-listed only. Added coins join at once; coins drop out at most every 30 minutes (fewer rebuilds).
let klineSymbolsAt=0;
function refreshKlineStreamSymbols(){
 if(!KLINE_STREAM_ON)return;
 try{
  // The BingX scalps' universes it also followed were retired 2026-12-16; Gate.io decides on its own REST candles unless
  // SCALP_KLINE_SOURCE=BINANCE_WS, then on this cache for its own coins.
  const next=new Set();
  if(scalpGateExec&&SCALP_KLINE_SOURCE==='BINANCE_WS'){for(const u of scalpGateExec.universe||[])next.add(u.symbol);for(const p of scalpGateExec.store?.open||[])next.add(p.symbol)}
  for(const r of (state.ranked||[]).slice(0,60))next.add(r.symbol);
  const listed=[...next].filter(s=>state.activeSet.has(s));
  const now=Date.now(),keepOld=now-klineSymbolsAt<30*60000;
  const list=keepOld?[...new Set([...listed,...klineStream.symbols.filter(s=>state.activeSet.has(s))])]:listed;
  if(klineStream.setSymbols(list)&&!keepOld)klineSymbolsAt=now;
  if(!klineSymbolsAt)klineSymbolsAt=now;
 }catch(e){console.warn('[KLINE_STREAM]',e.message)}
}
function connectWS(){
 let endpoint=0;let retryTimer=null;
 const urls=['wss://fstream.binance.com/market/ws/!miniTicker@arr','wss://fstream.binance.com/market/stream?streams=!miniTicker@arr'];
 function reconnect(ws,received){
  if(marketWs!==ws)return;
  state.ws='offline';send('status',getStatus());
  if(!received)endpoint=(endpoint+1)%urls.length;
  if(retryTimer)clearTimeout(retryTimer);
  retryTimer=setTimeout(start,Math.min(retryMs*=1.5,30000));
 }
 function start(){
  if(retryTimer){clearTimeout(retryTimer);retryTimer=null}
  if(marketWs){const previous=marketWs;marketWs=null;try{previous.close()}catch{}}
  state.ws='connecting';marketWsStartedAt=Date.now();send('status',getStatus());
  let ws;
  try{ws=new WebSocket(urls[endpoint]);marketWs=ws}
  catch(e){state.ws='offline';state.error=e.message;retryTimer=setTimeout(start,Math.min(retryMs*=1.5,30000));return}
  let received=false,completed=false;
  ws.addEventListener('open',()=>{if(ws!==marketWs)return;state.ws='connecting';retryMs=1500;send('status',getStatus())});
  ws.addEventListener('message',e=>{
   if(ws!==marketWs)return;
   try{const payload=JSON.parse(e.data);const arr=Array.isArray(payload)?payload:(Array.isArray(payload.data)?payload.data:[]);
    let valid=0;
    for(const q of arr){
     const tracked=paper.store.open.some(x=>x.market==='CRYPTO'&&x.symbol===q.s)||paper.store.pending.some(x=>x.market==='CRYPTO'&&x.symbol===q.s);
     if(!q.s||!q.c||Number(q.st||1)!==1||!state.activeSet.has(q.s)&&!state.researchSet.has(q.s)&&!tracked)continue;
     const price=Number(q.c);if(!Number.isFinite(price)||price<=0)continue;
     const p=state.quotes.get(q.s)||{symbol:q.s},previous=p.price;p.price=price;p.priceAt=Date.now();
     const open24=Number(q.o);
     if(Number.isFinite(open24)&&open24>0){p.open24h=open24;p.change=+((price-open24)/open24*100).toFixed(4)}
     // Keep Binance's source event clock next to the receipt time.
     p.exchangePriceAt=typeof q.E==='number'&&Number.isFinite(q.E)&&q.E>0?q.E:null;
     if(q.q)p.quoteVolume=Number(q.q);state.quotes.set(q.s,p);changed.set(q.s,[q.s,p.price,p.priceAt]);
     if(scalpState.enabled)moveTracker.record(q.s,price,p.priceAt);
     // The approval check also publishes final signals (and live entries) without paper trading.
     const entryAllowed=cryptoEntryAllowed(q.s,p.priceAt);
     if(CONFIG.paperTrading)paper.onPrice('CRYPTO',q.s,p.price,p.priceAt,{venue:'BINANCE',entryAllowed});priceLevelTrigger(q.s,previous,p.price);valid++;
    }
    if(valid){received=true;state.ws='connected';state.lastTickerAt=Date.now();state.lastTickerCount+=valid;dominanceDirty=true;send('status',getStatus())}
    else if(payload.code || payload.error)state.error='바이낸스 시세 스트림 오류: '+JSON.stringify(payload).slice(0,140);
   }catch(e){state.error='WebSocket 시세 응답 파싱 실패: '+e.message}
  });
  ws.addEventListener('close',()=>{if(completed)return;completed=true;reconnect(ws,received)});
  ws.addEventListener('error',()=>{if(ws!==marketWs)return;state.ws='offline';send('status',getStatus());try{ws.close()}catch{}});
 }
 start();
}
setInterval(()=>{if(changed.size){send('quotes',{t:Date.now(),data:[...changed.values()]});changed.clear()}},1300);
setInterval(()=>{broadcastDominance(false)},3000).unref?.();
// A live TCP/WebSocket connection can remain open while its market feed has stalled.
// Reconnect rather than continuing to mark an idle feed as real-time.
setInterval(()=>{
 if(marketWs&&marketWs.readyState===WebSocket.CONNECTING&&marketWsStartedAt&&Date.now()-marketWsStartedAt>30000){
  state.ws='offline';state.error='WebSocket 연결 지연(30초 초과) · 재연결';
  console.warn('[WEBSOCKET] Stuck CONNECTING socket; forcing reconnect');
  try{marketWs.close()}catch{};send('status',getStatus());return;
 }
 const tracking=paper.store.open.some(x=>x.market==='CRYPTO')||paper.store.pending.some(x=>x.market==='CRYPTO');
 if(!state.activeSet.size&&!state.researchSet.size&&!tracking||!marketWs||marketWs.readyState!==WebSocket.OPEN)return;
 if((state.lastTickerAt && Date.now()-state.lastTickerAt>90000)||(!state.lastTickerAt && marketWs.readyState===WebSocket.OPEN && (state.activeSymbols.length||state.researchSymbols.length||tracking) && Date.now()-state.lastMarket>90000)){
  state.ws='offline';state.error='실시간 유효 시세가 90초 이상 수신되지 않아 WebSocket을 재연결합니다';
  console.warn('[WEBSOCKET] Stale market feed; forcing reconnect');
  try{marketWs.close()}catch{};send('status',getStatus());
 }
},30000);
function getScanFunnel(){return describeScanFunnel(state.analyses,{activeSymbols:state.activeSymbols,researchSymbols:state.researchSymbols,assess:row=>assessAnalysis(row)});}
function getStatus(){return {scorePolicy:getSignalScorePolicy(),storage:{...storageHealth},...appVersion,publicReadBudget:publicReadBudget.snapshot(),integrationVersion:'ISSUE6',sharedData:{dir:storage.dir,separateEnv:path.dirname(storage.envPath)!==storage.dir,pcs:sharedCheck.hosts.map(h=>({host:h.host,lastAt:h.lastAt,current:h.current})),conflicts:sharedCheck.conflicts,sharedEnvLeft:Boolean(storage.sharedEnvLeft)},venueOnly:{enabled:CONFIG.venueOnly.enabled,...state.venueOnlyInfo,referenceRatio:CONFIG.venueOnly.referenceRatio,references:CONFIG.venueOnly.references,symbols:[...state.venueOnlySet].slice(0,40)},live:{mode:'OFF',armed:false,killSwitch:false},paperTrading:CONFIG.paperTrading,paperVenues:CONFIG.paperVenues,venueRefreshAt:state.venueRefreshAt||0,venueError:state.venueError||'',chartReference:'BINANCE',analysisVenue:'BINANCE',actualOrdersEnabled:false,scanCoverage:{mode:'WATCHLIST_HOT_AND_ROTATING_BATCH',totalContracts:state.activeSymbols.length,hotBatch:CONFIG.hotBatch,rotatingBatch:CONFIG.rotatingBatch,intervalMs:CONFIG.scanMs,fourHourHistory:301,liveEventTimeframes:['1h','4h']},scanMode:state.scanMode,scanFunnel:getScanFunnel(),structureCount:recentStructures().length,historicalCount:recentHistory().length,researchCount:state.researchSymbols.length,verifiedAt:state.lastValidatedAt,rest:state.rest,ws:state.ws,binancePerps:state.binancePerps,error:state.error,activeCount:state.activeSymbols.length,scannedTotal:state.analyses.size,
 cycleScanned:state.cycleScanned,cycle:state.cycle,scannedSinceBoot:state.scannedSinceBoot,lastScan:state.lastScan,lastScanAttempt:state.lastScanAttempt,scanStartedAt:state.scanStartedAt,scanFailedAt:state.scanFailedAt,marketError:state.marketError,marketRetryCount:state.marketRetryCount,lastMarket:state.lastMarket,lastTickerAt:state.lastTickerAt,lastTickerCount:state.lastTickerCount,scanSuccess:state.scanSuccess,scanFailed:state.scanFailed,lastScanFailures:state.lastScanFailures,lastScanSuccessAt:state.lastScanSuccessAt,
 intervalMs:CONFIG.scanMs,minimumVolume:CONFIG.quoteVolume,telegramConfigured:Boolean(CONFIG.tgToken&&CONFIG.tgChat),watchlist:persisted.watchlist,scanning:state.scanActive,executionRefreshAt:state.executionRefreshAt,lastMarketListings:state.lastMarketListings,blockedSignals:state.blockedSignals,lastBlockReason:state.lastBlockReason,executionLimits:{maxQuoteAgeSeconds:15,maxFeedAgeSeconds:90,maxSpreadBps:20,maxRiskUSD:CONFIG.maxRiskUSD,minNetRR:1.8,analysisOnly:true},
 strictRejected:[...state.analyses.values()].filter(x=>x.pattern&&!x.technicalQualified).length,strictTechPassed:[...state.analyses.values()].filter(x=>x.pattern&&x.technicalQualified===true).length,
 liveWS:state.liveWS,liveWatched:state.liveWatched,lastLiveDataAt:state.lastLiveDataAt,lastLiveCandleClose:state.lastLiveCandleClose,liveSubscribeAcks:state.liveSubscribeAcks,liveSubscribeErrors:state.liveSubscribeErrors,liveLastError:state.liveLastError,lastLiveTrigger:state.lastLiveTrigger,livePending:state.livePending,liveAnalyzed:state.liveAnalyzed,confirmedPatternCount:confirmedPatterns().length,newsStatus:state.newsStatus,newsChecked:state.newsChecked,newsCount:state.news.length,newsError:state.newsError,newsSources:state.newsSources,update:state.update};}
function recentAnalyses(){return [...state.analyses.values()].filter(x=>scannedSymbol(x.symbol)).sort((a,b)=>b.scannedAt-a.scannedAt).slice(0,140).map(x=>currentAnalysis(x));}
function confirmedPatterns(){
 // The user needs to see *all actually identified, closed-1H chart patterns*.
 // Technical quality and Binance market/execution verification are displayed as
 // separate statuses. This function NEVER triggers an alert or paper trade.
 const now=Date.now();
 return [...state.analyses.values()].filter(x=>
   scannedSymbol(x.symbol)&&x.patternConfirmed===true&&Boolean(x.pattern)&&
   Number.isFinite(x.patternConfirmedAt)&&x.patternConfirmedAt<=now&&
   now-x.patternConfirmedAt<2*3600000&&now-x.scannedAt<120*60000
 ).sort((a,b)=>(b.patternConfirmedAt-a.patternConfirmedAt)||(b.score-a.score)).slice(0,65).map(x=>currentAnalysis(x));
}
function assessAnalysis(row,now=Date.now()){
 const m=state.quotes.get(row.symbol);
 // Chart analysis is Binance; the executable check uses the selected venue's rules and book.
 const venue=CONFIG.paperVenues.includes(row.executionVenue)?row.executionVenue:null,entry=venue?venueEntry(venue,row.symbol):null,
  inputs=entry?.contract&&entry.book?venueSizingInputs(entry.contract,entry.book):null;
 // A venue-only coin has no Binance price: its independent price is the venue book itself.
 const vo=Boolean(state.venueOnlySet?.has(row.symbol)&&!state.activeSet.has(row.symbol)),price=vo?entry?.book?.mid:m?.price,priceAt=vo?entry?.book?.receivedAt:m?.priceAt;
 return evaluateSignal(row,{analysisVenue:vo?row.analysisVenue:'BINANCE',verified:state.activeSet.has(row.symbol)||vo,venueConnected:state.rest==='connected'&&entry?.book?.ok===true,
  market:inputs?.market,book:inputs?.book,price,priceAt,now,limits:{...CONFIG.limits,maxRiskUSD:CONFIG.maxRiskUSD}});
}
function currentAnalysis(row,now=Date.now()){
 const decision=assessAnalysis(row,now);
 const quality=row.quality?{...row.quality,passed:decision.technical,failed:decision.technicalReasons,
  checks:row.quality.checks?.map(c=>c.key==='fresh'&&now>row.quality.validUntil?{...c,passed:false,value:'필수 봉 신선도 만료'}:c)}:row.quality;
 return {...row,scorePolicy:getSignalScorePolicy(),quality,technicalQualified:decision.technical,decision,execution:decision.execution,qualified:decision.ready,
  status:row.pattern?(decision.ready?'signal':'watch'):row.status,
  executionStatus:decision.execution.eligible?'호가·비용 기준 통과':'실매매 검증 보류'};
}
function relevantSignals(){
 const now=Date.now();
 return [...state.analyses.values()].filter(x=>state.activeSet.has(x.symbol)||state.venueOnlySet?.has(x.symbol)).map(x=>currentAnalysis(x,now))
  .filter(x=>x.decision.ready).sort((a,b)=>b.score-a.score||(b.patternConfirmedAt-a.patternConfirmedAt)||a.symbol.localeCompare(b.symbol));
}
function watches(){
 // Watch candidates are observations, NOT ready-to-trade signals.
 const approved=new Set(relevantSignals().map(x=>x.symbol+':'+x.pattern+':'+x.time));
 return confirmedPatterns().filter(x=>!approved.has(x.symbol+':'+x.pattern+':'+x.time)).slice(0,40);
}
async function runScan(){
 if(state.scanActive)return;
 state.scanActive=true;state.lastScanAttempt=Date.now();state.scanStartedAt=Date.now();
 state.cycleScanned=0;state.cycle++;state.scanSuccess=0;state.scanFailed=0;state.lastScanFailures=[];
 send('status',getStatus());
 try{
  // Always try rebuilding the verified universe, but never block candle checks for
  // previously discovered Binance markets if one venue's metadata API fails.
  if(!state.ranked.length||state.rest!=='connected'||Date.now()-state.lastMarketListings>10*60000){
   try{await loadMarket()}catch(e){state.marketError=e.message}
  }
  const rows=state.ranked;
  if(!rows.length){
   state.lastScan=Date.now();state.scanMode='waiting';state.scanFailed++;
   if(state.lastScanFailures.length<12)state.lastScanFailures.push('시장 데이터 조회 실패: '+(state.marketError||'재시도 대기'));
   send('scan',{status:getStatus(),signals:[],patterns:[],watch:[],coverage:[]});return;
  }
  const liquid=rows.filter(x=>x.quoteVolume>=CONFIG.quoteVolume);
  const hot=liquid.slice(0,CONFIG.hotBatch).map(x=>x.symbol);
  const rest=rows.filter(x=>!hot.includes(x.symbol));const batch=[];
  for(let j=0;j<CONFIG.rotatingBatch&&rest.length;j++)batch.push(rest[(state.scanCursor+j)%rest.length].symbol);
  state.scanCursor=rest.length?(state.scanCursor+CONFIG.rotatingBatch)%rest.length:0;
  const available=new Set(rows.map(x=>x.symbol));
  const targets=[...new Set([...persisted.watchlist.filter(x=>available.has(x)),...hot,...batch])];
  let n=0;
  async function worker(){
   while(n<targets.length){const idx=n++,symbol=targets[idx];
    try{const output=await checkSymbol(symbol);
     if(output&&output.status!=='insufficient'){state.scanSuccess++;state.lastScanSuccessAt=Date.now()}
     else{state.scanFailed++;if(state.lastScanFailures.length<12)state.lastScanFailures.push(symbol+': 1H/4H 캔들 데이터 부족')}
    }catch(e){state.scanFailed++;if(state.lastScanFailures.length<12)state.lastScanFailures.push(symbol+': '+e.message.slice(0,95));console.warn('[SCAN]',symbol,e.message)}
    state.cycleScanned++;state.scannedSinceBoot++;
    if(state.cycleScanned%4===0)send('status',getStatus());
    await new Promise(r=>setTimeout(r,175));
   }
  }
  await Promise.all(Array.from({length:3},()=>worker()));
  state.lastScan=Date.now();state.scanFailedAt=0;
  if(state.rest==='connected')state.error='';
  send('scan',{status:getStatus(),signals:relevantSignals(),patterns:[],watch:[],structures:[],history:[],coverage:targets,recent:recentAnalyses().slice(0,24)});
  console.log(`[SCAN] ${new Date().toISOString()} mode=${state.scanMode} checked=${targets.length}/${rows.length} success=${state.scanSuccess} failed=${state.scanFailed} candidates=${getScanFunnel().patternCount} qualityBlocks=${getScanFunnel().quality} quoteBlocks=${getScanFunnel().venue} actionable=${relevantSignals().length}`);
 }catch(e){state.error=e.message;state.marketError=e.message;state.marketRetryCount++;state.scanFailedAt=Date.now();console.error('[SCAN ERROR]',e.message);send('status',getStatus())}
 finally{state.scanActive=false;state.scanStartedAt=0;send('status',getStatus())}
}
async function translateArticle({text,signal}){
 const endpoint=new URL(CONFIG.translationURL);if(!['https:','http:'].includes(endpoint.protocol)||endpoint.username||endpoint.password)throw Error('TRANSLATION_ENDPOINT_INVALID');
 const r=await fetch(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({q:text,source:'auto',target:'ko',format:'text'}),signal});
 if(!r.ok)throw Error('TRANSLATION_HTTP');const result=await r.json();return {translatedText:result.translatedText};
}
const aiTranslateNews=CONFIG.newsTranslation?createOpenAINewsTranslator({
 apiKey:process.env.NEWS_OPENAI_API_KEY?.trim()||process.env.OPENAI_API_KEY?.trim(),
 model:process.env.NEWS_OPENAI_MODEL?.trim()||undefined,
}):null;
const NEWS_PROVIDER=!CONFIG.newsTranslation?{providerId:'UNCONFIGURED'}:aiTranslateNews?{translateBatch:aiTranslateNews,providerId:'OPENAI'}
 :CONFIG.translationURL?{translate:translateArticle,providerId:'CONFIGURED_LIBRETRANSLATE'}:{translate:googleTranslate,providerId:'GOOGLE_PUBLIC'};
let newsBootstrapped=false;
async function readLimitedBody(res,maxBytes){
 if(!res?.body?.getReader){const text=await res.text();if(text.length>maxBytes)throw Error('Invalid or oversized XML');return text}
 const reader=res.body.getReader(),chunks=[];let total=0;
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   const buf=Buffer.from(value);total+=buf.length;
   if(total>maxBytes){try{await reader.cancel()}catch{}throw Error('Invalid or oversized XML')}
   chunks.push(buf);
  }
 }finally{try{reader.releaseLock?.()}catch{}}
 return Buffer.concat(chunks,total).toString('utf8');
}
async function pollNews(){
 const settled=await Promise.allSettled(FEEDS.map(async feed=>{
  const controller=new AbortController();const t=setTimeout(()=>controller.abort(),11000);
  try{const res=await fetch(feed.url,{headers:{'Accept':'application/rss+xml, application/xml, text/xml','User-Agent':'Mozilla/5.0 SignalLabRSS/4.0'},signal:controller.signal});
   if(!res.ok)throw Error('HTTP '+res.status);const body=await readLimitedBody(res,1800000);if(body.length>1800000||!/<(?:rss|feed|item)\b/i.test(body))throw Error('Invalid or oversized XML');
   return {name:feed.name,body};
  }finally{clearTimeout(t)}
 }));
 const feeds=settled.filter(x=>x.status==='fulfilled').map(x=>x.value);
 state.newsSources=feeds.map(x=>x.name);state.newsChecked=Date.now();
 const failures=settled.filter(x=>x.status==='rejected').map((x,i)=>x.reason?.message||'feed rejected');
 state.newsError=failures.length?`${failures.length}/${FEEDS.length}개 소스 오류`:'';
 if(!feeds.length){state.newsStatus='offline';send('news',{status:state.newsStatus,checked:state.newsChecked,articles:state.news,sourceCount:0,error:'RSS 제공처 모두 연결 실패'});return}
 const originalNews=prepareNews(feeds,state.newsChecked,state.ranked.map(x=>({symbol:x.baseAsset,name:x.baseAsset})));
 // One AI request per article groups its title and source excerpts. The per-text cache serves later polls.
 const incoming=await translateNewsArticles(originalNews,{...NEWS_PROVIDER,timeoutMs:10000,budgetMs:45000});
 {const need=incoming.filter(a=>a.translation?.status!=='NOT_REQUIRED'),done=need.filter(a=>['COMPLETE','PARTIAL'].includes(a.translation?.status)).length;
  const error=NEWS_PROVIDER.providerId==='GOOGLE_PUBLIC'?googleTranslateStatus.lastError:incoming.find(a=>a.translation?.status==='ERROR')?.translation.errorCode??null;
  state.newsTranslation={provider:NEWS_PROVIDER.providerId,done,total:need.length,error,checkedAt:Date.now()};
  if(need.length)console.log(`[NEWS] ${NEWS_PROVIDER.providerId} 한국어 번역 ${done}/${need.length}건${done<need.length&&error?` · 최근 실패: ${error}`:''}`)}
 state.newsStatus=feeds.length===FEEDS.length?'connected':'partial';state.news=incoming;
 const newsSeen=new Set(Object.keys(persisted.newsSeen)),nextSeen={...persisted.newsSeen},notifications=[];let changed=false;
 for(const article of incoming){
  if(!newsBootstrapped){nextSeen[article.id]=article.published;changed=true;continue}
  if(shouldNotifyArticle(article,newsSeen,state.newsChecked)){
   nextSeen[article.id]=article.published;changed=true;notifications.push(article);
  }
 }
 for(const [id,date] of Object.entries(nextSeen))if(date<state.newsChecked-7*86400000){delete nextSeen[id];changed=true}
 if(changed)save({...persisted,newsSeen:nextSeen});
 // Failed writes must neither complete bootstrap nor deliver unrecorded news.
 newsBootstrapped=true;
 for(const article of notifications)send('news-alert',article);
 send('news',{status:state.newsStatus,checked:state.newsChecked,articles:state.news,sourceCount:feeds.length,error:state.newsError,translation:state.newsTranslation??null});
}
// A malformed, oversized or interrupted request body is the caller's error
// (400/413). 502 stays reserved for failures of an upstream data source.
const clientError=(message,httpStatus)=>Object.assign(Error(message),{httpStatus});
function bodyJson(req){return new Promise((resolve,reject)=>{
 const chunks=[];let totalBytes=0,settled=false;
 const timer=setTimeout(()=>{req.pause();settle(reject,clientError('Request body timeout',408))},15000);
 timer.unref?.();
 const settle=(fn,value)=>{if(settled)return;settled=true;clearTimeout(timer);fn(value)};
 req.on('data',chunk=>{if(settled)return;const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(String(chunk));totalBytes+=buf.length;if(totalBytes>32768){req.pause();settle(reject,clientError('Body too large',413));return}chunks.push(buf)});
 req.on('end',()=>{
  let value;try{value=JSON.parse(Buffer.concat(chunks,totalBytes).toString('utf8'))}catch{return settle(reject,clientError('Invalid JSON',400))}
  if(value===null||typeof value!=='object'||Array.isArray(value))return settle(reject,clientError('JSON object required',400));
  settle(resolve,value);
 });
 // Without these a client that disconnects mid-body leaves the handler waiting forever.
 req.on('error',()=>settle(reject,clientError('Request aborted',400)));
 req.on('close',()=>settle(reject,clientError('Request aborted',400)));
})}
function bodyTextOrJson(req){return new Promise((resolve,reject)=>{
 const chunks=[];let totalBytes=0,settled=false;
 const timer=setTimeout(()=>{req.pause();settle(reject,clientError('Request body timeout',408))},15000);
 timer.unref?.();
 const settle=(fn,value)=>{if(settled)return;settled=true;clearTimeout(timer);fn(value)};
 req.on('data',chunk=>{if(settled)return;const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(String(chunk));totalBytes+=buf.length;if(totalBytes>32768){req.pause();settle(reject,clientError('Body too large',413));return}chunks.push(buf)});
 req.on('end',()=>{
  const raw=Buffer.concat(chunks,totalBytes).toString('utf8').trim();
  if(!raw)return settle(reject,clientError('Empty request body',400));
  if(raw.startsWith('{')){
   try{
    const parsed=JSON.parse(raw);
    if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))return settle(resolve,parsed);
   }catch{}
  }
  settle(resolve,{text:raw});
 });
 req.on('error',()=>settle(reject,clientError('Request aborted',400)));
 req.on('close',()=>settle(reject,clientError('Request aborted',400)));
})}
const server=http.createServer(async(req,res)=>{
 try{
  let url;
  try{url=new URL(req.url,'http://localhost')}catch{return response(res,400,{error:'Invalid request URL'})}
  const pathname=url.pathname;
  const guard=evaluateRequest({method:req.method,path:pathname,headers:req.headers},{hostNames:allowedHosts});
  if(!guard.ok)return response(res,guard.status,{error:guard.code,message:guard.message});
  const proxied=isProxiedRequest(req.headers);
  const requireProxyAuth=proxied&&(allowedTailscaleUsers.size>0||Boolean(proxyPassword));
  if(lanMode||requireProxyAuth){
   const authKey=String(req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress||'unknown';
   const lock=authLimiter.isBlocked(authKey);
   if(lock.blocked){
    res.writeHead(429,{'Retry-After':String(Math.max(1,Math.ceil(lock.retryAfterMs/1000))),'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...SECURITY_HEADERS});
    res.end(JSON.stringify({error:'AUTH_RATE_LIMITED',retryAfterMs:lock.retryAfterMs}));return;
   }
   const webhookAuthed=pathname==='/api/external-signals/webhook'&&req.method==='POST'&&Boolean(externalWebhookSecret)&&verifyWebhookSecret(req,url,externalWebhookSecret);
   const activePassword=lanMode?lanPassword:proxyPassword;
   const ok=webhookAuthed||authorizedRequest(req.socket.remoteAddress,req.headers.authorization,activePassword,{headers:req.headers,allowedTailscaleUsers,requireProxyAuth});
   if(!ok){
    authLimiter.recordFailure(authKey);
    res.writeHead(401,{'WWW-Authenticate':'Basic realm="Signal Lab mobile - username signal", charset="UTF-8"','Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',...SECURITY_HEADERS});
    res.end('Signal Lab: 모바일 접속 인증이 필요합니다. PC 실행 창에 표시된 사용자명(signal)과 접속 암호를 입력하세요.');return;
   }
   authLimiter.recordSuccess(authKey);
  }
  if(pathname==='/events'){
   if(state.clients.size>=64)return response(res,503,{error:'TOO_MANY_SSE_CLIENTS'});
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no',...SECURITY_HEADERS});
   const pulse=setInterval(()=>{if(res.destroyed||res.writableEnded||res.writableLength>512_000){dropSseClient(res);return}try{res.write(': heartbeat\n\n')}catch{dropSseClient(res)}},20000);
   pulse.unref?.();
   res._sseCleanup=()=>clearInterval(pulse);
   state.clients.add(res);
   try{res.write(`event: status\ndata: ${JSON.stringify(getStatus())}\n\n`);res.write(`event: external-signal\ndata: ${JSON.stringify({inbox:externalSignalsSnapshot()})}\n\n`);if(scheduledAutoUpdate)res.write(`event: update-schedule\ndata: ${JSON.stringify({scheduled:scheduledUpdateSnapshot(),bootId:SERVER_BOOT_ID})}\n\n`);const domInit=currentDominanceReport();if(domInit?.ok)res.write(`event: dominance\ndata: ${JSON.stringify(domInit)}\n\n`)}catch{dropSseClient(res);return}
   const onClose=()=>dropSseClient(res);
   req.on('close',onClose);res.on('close',onClose);res.on('error',onClose);return;
  }
  if(pathname.startsWith('/api/internal/supervisor/')){
   const loopback=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
   if(!loopback||!process.env.SIGNAL_LAB_SUPERVISOR_TOKEN||!safeTokenEqual(req.headers['x-signal-lab-supervisor'],process.env.SIGNAL_LAB_SUPERVISOR_TOKEN))return response(res,403,{error:'supervisor authentication required'});
   if(pathname==='/api/internal/supervisor/ping'&&req.method==='GET')return response(res,200,{ok:true,storageHealthy:storageHealth.healthy});
   if(pathname==='/api/internal/supervisor/shutdown'&&req.method==='POST'){
    try{save()}catch(e){return response(res,503,{error:'저장 실패로 안전 종료 거부'})}
    response(res,200,{ok:true});setImmediate(()=>gracefulShutdown());return;
   }
   return response(res,404,{error:'Not found'});
  }
  if(pathname==='/api/status')return response(res,200,getStatus());
  // Every symbol the scanner checks: Binance perps (Binance chart) + venue-only coins (Gate.io chart).
  if(pathname==='/api/scan/universe'){
   const caps=state.marketCaps.caps,cap=(symbol,price)=>caps?marketCapFor(symbol,price,caps)?.marketCap??null:null;
   const rows=[...state.ranked.map(x=>({symbol:x.symbol,chart:'BINANCE',quoteVolume:x.quoteVolume,marketCap:cap(x.symbol,state.quotes.get(x.symbol)?.price??x.price),
     analyzed:state.analyses.has(x.symbol),pattern:state.analyses.get(x.symbol)?.pattern||null,score:state.analyses.get(x.symbol)?.score??null})),
    ...[...state.venueOnly.values()].map(x=>({symbol:x.symbol,chart:chartVenueFor(x.symbol),quoteVolume:x.quoteVolume,marketCap:x.marketCap??null,
     analyzed:state.analyses.has(x.symbol),pattern:state.analyses.get(x.symbol)?.pattern||null,score:state.analyses.get(x.symbol)?.score??null}))];
   return response(res,200,{at:Date.now(),count:rows.length,binance:state.ranked.length,venueOnly:state.venueOnly.size,marketCapsAt:state.marketCaps.at||null,rows});
  }
  if(pathname==='/api/scan/diagnostics')return response(res,200,{structureCount:recentStructures().length,historicalPatternCount:recentHistory().length,at:Date.now(),...getScanFunnel(),scannedSinceBoot:state.scannedSinceBoot,scanSuccess:state.scanSuccess,scanFailed:state.scanFailed,scanMode:state.scanMode,marketError:state.marketError});
  if(pathname==='/api/storage')return response(res,200,{mode:'shared-persistent',persistent:storageHealth.healthy,updatedByServer:true,...storageHealth,paperOpen:persisted.paper?.open?.length||0,paperClosed:persisted.paper?.closed?.length||0,journal:persisted.journal.length,alerts:persisted.alerts.length});
  if(pathname==='/api/paper'&&req.method==='GET')return response(res,200,{
   enabled:CONFIG.paperTrading,...paper.snapshot(),marginMode:'CROSS',accountBalanceUSD:Math.round(paperAccountBalance()*100)/100,storage:{...storageHealth},monitor:paperEngineHealth({paper:paper.store,telemetry:paper.telemetry,
   scanner:{analysisVenue:'BINANCE',ws:state.ws,lastTickerAt:state.lastTickerAt,scanMode:state.scanMode,activeCount:state.activeSymbols.length}})
  });
  // One place for every server-side notification switch.
  if(pathname==='/api/notifications/settings'&&req.method==='GET')return response(res,200,notificationSettings());
  if(pathname==='/api/notifications/settings'&&req.method==='POST'){
   const body=await bodyJson(req),keys=['telegramSignals','telegramLive','telegramPaper','windowsPaper'].filter(k=>typeof body?.[k]==='boolean');
   if(!keys.length)return response(res,400,{error:'telegramSignals, telegramPaper or windowsPaper must be a boolean'});
   const before=structuredClone({notifySettings:persisted.notifySettings,paperNotify:{enabled:persisted.paperNotify.enabled,telegram:persisted.paperNotify.telegram}});
   if(typeof body.telegramSignals==='boolean')persisted.notifySettings.telegramSignals=body.telegramSignals;
   if(typeof body.telegramLive==='boolean')persisted.notifySettings.telegramLive=body.telegramLive;
   if(typeof body.telegramPaper==='boolean')persisted.paperNotify.telegram=body.telegramPaper;
   if(typeof body.windowsPaper==='boolean')persisted.paperNotify.enabled=body.windowsPaper;
   try{save()}catch(e){persisted.notifySettings=before.notifySettings;Object.assign(persisted.paperNotify,before.paperNotify);throw e}
   send('notify-settings',notificationSettings());send('paper-notify-settings',{enabled:persisted.paperNotify.enabled,telegram:paperTelegramOn()});
   return response(res,200,notificationSettings());
  }
  if(pathname==='/api/paper/notifications'&&req.method==='GET')return response(res,200,{enabled:persisted.paperNotify.enabled,
   telegram:{enabled:paperTelegramOn(),configured:Boolean(CONFIG.tgToken&&CONFIG.tgChat),forced:CONFIG.paperTelegram!==null},
   serverPlatform:process.platform,windowsSupported:process.platform==='win32',history:persisted.paperNotify.history.slice(0,50),lastDelivery:persisted.paperNotify.lastDelivery??null,
   note:'Windows 로그인 세션에 표시 요청. 방해 금지/알림 설정 또는 작업 스케줄러의 비대화형 실행 시 표시되지 않을 수 있음'});
  if(pathname==='/api/paper/notifications/settings'&&req.method==='POST'){
   const body=await bodyJson(req);
   const hasWin=typeof body?.enabled==='boolean',hasTg=typeof body?.telegram==='boolean';
   if(!hasWin&&!hasTg)return response(res,400,{error:'enabled or telegram must be a boolean'});
   if(hasWin)persisted.paperNotify.enabled=body.enabled;
   if(hasTg)persisted.paperNotify.telegram=body.telegram;
   save();send('paper-notify-settings',{enabled:persisted.paperNotify.enabled,telegram:paperTelegramOn()});
   return response(res,200,{enabled:persisted.paperNotify.enabled,telegram:paperTelegramOn()});
  }
  if(pathname==='/api/paper/notifications/test'&&req.method==='POST'){
   if(!persisted.paperNotify.enabled&&!paperTelegramOn())return response(res,409,{error:'알림이 꺼져 있습니다. 먼저 켜주세요.'});
   const body=await bodyJson(req);
   const type=body?.type==='CLOSE'?'CLOSE':'OPEN';
   const example={type,key:'demo-only',market:'CRYPTO',symbol:'BTCUSDT',direction:'LONG',at:Date.now(),entryFill:100,
    notionalUSD:100,stop:98,lastExitFill:104,closeReason:'ALL_TARGETS',realizedPnLUSD:3.52,feesUSD:0.48};
   const result=emitPaperNotice(example,{test:true});
   return response(res,200,{...result,warning:'모의 테스트 알림. 실제 포지션이 생성되지 않고 PNL 기록에 저장되지 않음'});
  }
  if(pathname==='/api/paper/export'&&req.method==='GET'){
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename=signal-lab-auto-paper-trades.csv','Cache-Control':'no-store',...SECURITY_HEADERS});
   return res.end(paperCSV(paper.store.closed));
  }
  // Paper scalp scanner state, plus the testnet reversal-scalp executor (scalp_executor.mjs) under `testnet`.
  if(req.method==='POST'&&pathname==='/api/scalp/gate/direction'){
   const body=await bodyJson(req);
   if(body?.confirm!=='GATE_LIVE_DIRECTION')return response(res,400,{error:'CONFIRM_REQUIRED'});
   if(updateGate.updating||shuttingDown)return response(res,409,{error:'UPDATE_IN_PROGRESS'});
   if(!scalpGateExec)return response(res,409,{error:'SCALP_MODE_OFF'});
   const {status,...r}=scalpGateExec.setDirectionPreference(body);
   if(r.ok)reportsDirty=true;
   return response(res,status??200,r);
  }
  if(pathname==='/api/gate/paper'&&req.method==='GET'){
   return response(res,200,gatePaper?{...gatePaper.status(),scanner:paperScanStatus(),universeShadow:shadowSnapshot()}:{venue:'GATEIO',kind:'PAPER',enabled:false,configured:false});
  }
  // 가상 보유 중 실시간 시세: the paper positions' Gate marks from the paper's own public socket (no key, no account figure).
  if(pathname==='/api/gate/paper/live'&&req.method==='GET'){
   const held=new Set((gatePaper?.state?.result?.positions||[]).map(p=>p.symbol));
   const marks={};
   if(gatePaperTickers)for(const [c,v] of gatePaperTickers.marks){const sym=c.replace('_','');if(held.has(sym)&&gatePaperTickers.openedAt&&Date.now()-v.at<=15000)marks[sym]={mark:v.mark,last:v.last,at:v.at}}
   return response(res,200,{at:Date.now(),state:gatePaperTickers?.state??'OFF',marks});
  }
  // 가상 - Gate 전량 청산 (user 2026-12-14 "이런식으로 보유중인 것도 자세하게 알려줘야지"): closes one PAPER position only. It
  // touches gate-paper.json and nothing else: no order client, no key, no real-account position or order.
  if(pathname==='/api/gate/paper/close'&&req.method==='POST'){
   const body=await bodyJson(req);
   if(body?.confirm!=='CLOSE_GATE_PAPER')return response(res,400,{error:'CONFIRM_REQUIRED'});
   if(!gatePaper)return response(res,409,{error:'PAPER_OFF'});
   const {status,...r}=gatePaper.closePaper(String(body.key||''));
   if(r.ok)reportsDirty=true;
   return response(res,status??200,r);
  }
  if(pathname==='/api/scalp/gate'&&req.method==='GET'){
   if(!scalpGateExec)return response(res,200,{mode:SCALP_GATE_EXEC.mode,refused:SCALP_GATE_EXEC.refused,armed:false,configured:false});
   const st=await scalpGateExec.liveStatus();
   const fxLive=liveFxForGate();
   return response(res,200,{...st,configured:true,fxLive});
  }
  if(pathname==='/api/shadow/gate/strategies'&&req.method==='GET'){
   if(url.searchParams.get('view')==='reversal')return response(res,200,{
    reversal:strategyEnabled?reversalSnapshot():{enabled:false},
    stream:strategyStream?.state??'OFF',scanAt:strategySourceAt,
    history:reversalHistory(onceStudies.find(j=>j.name==='reversal-study'))});
   const study=gateStrategyStudy?.status();
   let annual=null;
   if(study?.status==='DONE')try{annual=JSON.parse(gateStrategyStudy.reportFile())}catch{}
   const atr=gateAtrStudy?.status();
   let atrAnnual=null;
   if(atr?.status==='DONE')try{atrAnnual=JSON.parse(gateAtrStudy.reportFile())}catch{}
   return response(res,200,{...strategySnapshot(),atrAnnual,atrStudy:atr?.status,study:study?.status??'OFF',progress:study?.progress??null,annual});
  }
  if(pathname==='/api/shadow/gate/slots'&&req.method==='GET')return response(res,200,slotPairSnapshot());
  if(pathname==='/api/shadow/gate/entry-quality'&&req.method==='GET')return response(res,200,gateEntryReport());
  if(pathname==='/api/shadow/gate/reversal-audit'&&req.method==='GET')return response(res,200,strategyEnabled?reversalAuditSnapshot():{enabled:false,ready:false});
  if(pathname==='/api/paper/btc-follow'&&req.method==='GET'){
   return response(res,200,btcFollowSnapshot());
  }
  if(pathname==='/api/paper/btc-follow/close'&&req.method==='POST'){
   const body=await bodyJson(req);
   if(body?.confirm!=='CLOSE_BTC_FOLLOW_PAPER')return response(res,400,{error:'CONFIRM_REQUIRED'});
   if(!btcFollowPaper)return response(res,409,{error:'BTC_FOLLOW_PAPER_OFF'});
   const r=await btcFollowPaper.closeManual(String(body.key||''));
   if(r.ok)reportsDirty=true;
   return response(res,r.ok?200:404,r);
  }
  // 급락 그물: the paper ledger and the real-account runner. The three POSTs are the only way to turn it on, off or flat.
  if(pathname==='/api/gate/net'&&req.method==='GET')return response(res,200,gateNetSnapshot(100));
  if(['/api/gate/net/arm','/api/gate/net/disarm','/api/gate/net/flatten'].includes(pathname)&&req.method==='POST'){
   const body=await bodyJson(req);
   if(!gateNetLive)return response(res,409,{error:'GATE_NET_UNAVAILABLE',message:'Gate.io 실계좌가 연결되어 있지 않습니다'});
   if(updateGate.updating||shuttingDown)return response(res,409,{error:'UPDATE_IN_PROGRESS',message:'업데이트 중입니다. 잠시 뒤 다시 눌러 주세요'});
   try{
    const action=pathname.split('/').pop();
    const status=action==='arm'?await gateNetLive.arm(body):action==='flatten'?await gateNetLive.flatten(body):await gateNetLive.disarm('MANUAL');
    reportsDirty=true;
    return response(res,200,{ok:true,live:status});
   }catch(e){return response(res,e.httpStatus||502,{ok:false,error:e.code||'GATE_NET_FAILED',message:e.httpStatus?e.message:'Gate.io 요청에 실패했습니다. 상태를 다시 확인해 주세요'})}
  }
  // 처진 알트 숏: the three POSTs are the only way to turn it on, off or flat.
  if(pathname==='/api/gate/weak'&&req.method==='GET')return response(res,200,gateWeakSnapshot(100));
  if(pathname==='/api/gate/listing'&&req.method==='GET')return response(res,200,gateListingSnapshot(60));
  if(pathname==='/api/gate/deep'&&req.method==='GET')return response(res,200,gateDeepSnapshot(60));
  if(pathname==='/api/gate/uptrend'&&req.method==='GET')return response(res,200,gateUptrendSnapshot(60));
  if(pathname==='/api/gate/score'&&req.method==='GET')return response(res,200,gateScoreSnapshot(60));
  if(pathname==='/api/gate/rank'&&req.method==='GET')return response(res,200,gateRankSnapshot(40));
  if(pathname==='/api/gate/crowd'&&req.method==='GET')return response(res,200,gateCrowdSnapshot(60));
  if(['/api/gate/weak/arm','/api/gate/weak/disarm','/api/gate/weak/flatten'].includes(pathname)&&req.method==='POST'){
   const body=await bodyJson(req);
   if(!gateWeakLive)return response(res,409,{error:'GATE_WEAK_UNAVAILABLE',message:'Gate.io 실계좌가 연결되어 있지 않습니다'});
   const action=pathname.split('/').pop();
   // Turning it off and closing must work while an update waits for its turn as well.
   if(shuttingDown||updateGate.updating&&action==='arm')return response(res,409,{error:'UPDATE_IN_PROGRESS',message:'업데이트 중입니다. 잠시 뒤 다시 눌러 주세요'});
   try{
    const status=action==='arm'?await gateWeakLive.arm(body):action==='flatten'?await gateWeakLive.flatten(body):await gateWeakLive.disarm('MANUAL');
    reportsDirty=true;
    return response(res,200,{ok:true,live:status});
   }catch(e){return response(res,e.httpStatus||502,{ok:false,error:e.code||'GATE_WEAK_FAILED',message:e.httpStatus?e.message:'Gate.io 요청에 실패했습니다. 상태를 다시 확인해 주세요'})}
  }
  if(pathname==='/api/shadow/gate/universe'&&req.method==='GET'){
   return response(res,200,shadowSnapshot(url.searchParams.get('book')));
  }
  if(pathname==='/api/scalp/gate/arm'&&req.method==='POST'){
   const body=await bodyJson(req);
   if(body.confirm!=='SCALP_GATE_ARM')return response(res,400,{error:'CONFIRM_REQUIRED'});
   if(updateGate.updating||shuttingDown)return response(res,409,{error:'UPDATE_IN_PROGRESS'});
   if(!scalpGateExec||SCALP_GATE_EXEC.mode==='OFF')return response(res,409,{error:SCALP_GATE_EXEC.refused||'SCALP_MODE_OFF'});
   try{return response(res,200,scalpGateExec.arm())}catch(e){return response(res,e.httpStatus||409,{error:e.code||e.message})}
  }
  if(pathname==='/api/scalp/gate/disarm'&&req.method==='POST'){
   return response(res,200,scalpGateExec?scalpGateExec.disarm():{mode:SCALP_GATE_EXEC.mode,armed:false});
  }
  if(pathname==='/api/trading/halt-all'&&req.method==='POST'){const resHalt=haltAllTrading('MANUAL_UI');void sendTradeTelegram('⛔ 전체 자동매매 정지 (수동 버튼)\n단타 · 급락 그물 · 처진 알트 숏 · 수동 주문 패널이 모두 꺼졌습니다. 보유 포지션은 그대로입니다.');return response(res,200,resHalt);}
  if(pathname==='/api/account/alerts'&&req.method==='GET'){
   if(!accountAlerts)return response(res,404,{error:'ACCOUNT_ALERTS_UNAVAILABLE'});
   return response(res,200,{alerts:accountAlerts.status()});
  }
  if(pathname==='/api/account/alerts'&&req.method==='POST'){
   if(!accountAlerts)return response(res,404,{error:'ACCOUNT_ALERTS_UNAVAILABLE'});
   const body=await bodyJson(req);
   try{return response(res,200,{alerts:accountAlerts.configure(body)})}
   catch(e){return response(res,e.httpStatus||500,{error:e.code||'ACCOUNT_ALERTS_SAVE_FAILED',message:e.message})}
  }
  if(pathname==='/api/real/gate/trailing'&&(req.method==='GET'||req.method==='POST')){
   if(!gateTrailing)return response(res,404,{error:'GATE_TRAILING_REMOVED',message:'Gate 트레일링은 꺼졌습니다: 수동 포지션은 건드리지 않습니다'});
   if(req.method==='GET')return response(res,200,{ok:true,trailing:gateTrailing.status()});
   const body=await bodyJson(req);
   try{
    const patch=body&&typeof body==='object'&&!Array.isArray(body)?{...body}:body;
    if(patch?.enabled===true&&!Object.hasOwn(patch,'applyToManual'))patch.applyToManual=true;
    delete patch?.applyToCopy;
    const trailing=gateTrailing.configure(patch);
    reportsDirty=true;
    return response(res,200,{ok:true,trailing,summary:trailing.enabled?'Gate 트레일링 ON 저장됨':'Gate 트레일링 OFF 저장됨'});
   }catch(e){return response(res,e.httpStatus||400,{ok:false,error:e.code||'INVALID_REAL_TRAILING',message:e.message})}
  }
  // Gate 하루 손익 달력: the cached status only (the read runs in the background); read-only.
  if(pathname==='/api/real/gate/daily-pnl'&&req.method==='GET'){
   if(!gateDailyPnl)return response(res,404,{error:'GATE_PNL_UNAVAILABLE',message:'Gate.io 실계좌(SCALP_GATE_MODE=LIVE)가 설정되어 있지 않습니다'});
   return response(res,200,{ok:true,daily:gateDailyPnl.status(),costs:gateDailyPnl.costSummary()});
  }
  // Gate 입출금 기록: the cached list only (read in the background); read-only.
  if(pathname==='/api/real/gate/capital-flows'&&req.method==='GET'){
   if(!gateCapitalFlows)return response(res,404,{error:'GATE_FLOWS_UNAVAILABLE',message:'Gate.io 실계좌(SCALP_GATE_MODE=LIVE)가 설정되어 있지 않습니다'});
   return response(res,200,{ok:true,...gateCapitalFlows.status({after:SCALP_GATE_EXEC.historyResetAt??null})});
  }
  // Gate 달력 하루 내역 (user 2026-12-11 "만들기"): one KST day of the account book by coin, read-only, cached a minute
  // (an older day ten minutes) so repeated taps do not read Gate.io again.
  if(pathname==='/api/real/gate/daily-pnl/day'&&req.method==='GET'){
   if(!gateLive)return response(res,404,{error:'GATE_PNL_UNAVAILABLE',message:'Gate.io 실계좌(SCALP_GATE_MODE=LIVE)가 설정되어 있지 않습니다'});
   const date=String(url.searchParams.get('date')||'');
   if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return response(res,400,{error:'INVALID_DATE'});
   const hit=gateDayCache.get(date),today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
   if(hit&&Date.now()-hit.at<(date===today?60000:600000))return response(res,200,{ok:true,...hit.value,cachedAt:hit.at});
   try{
    const value=await gateDayBreakdown(gateLive.trade,date,{minSince:SCALP_GATE_EXEC.historyResetAt??null});
    gateDayCache.set(date,{at:Date.now(),value});
    if(gateDayCache.size>40)gateDayCache.delete(gateDayCache.keys().next().value);
    return response(res,200,{ok:true,...value});
   }catch(e){const code=/^[A-Z0-9_]{1,40}$/.test(String(e?.code||''))?e.code:'DAY_READ_FAILED';return response(res,code==='INVALID_DATE'?400:502,{error:code})}
  }
  // Gate 수동 매매 기록: manual positions on the Gate.io real account, open and closed, with stats (read-only).
  if(pathname==='/api/real/gate/manual-trades'&&req.method==='GET'){
   if(!gateManualLedger)return response(res,404,{error:'GATE_MANUAL_LEDGER_UNAVAILABLE',message:'Gate.io 실계좌(SCALP_GATE_MODE=LIVE)가 설정되어 있지 않습니다'});
   return response(res,200,{ok:true,...gateManualLedger.status(),...(gateManualLedger.unreadable?{fileUnreadable:true}:{})});
  }
  // Gate 수동 주문 (Gate.io real account, gate_manual_trade.mjs): the switch, the panel's data and the orders. Every route
  // needs the Gate.io real-account scalp setup (SCALP_GATE_MODE=LIVE with keys); orders also need the switch on.
  if(pathname.startsWith('/api/real/gate/trade/')){
   if(!gateLive||!gateManual)return response(res,404,{error:'GATE_MANUAL_UNAVAILABLE',message:'Gate.io 실계좌(SCALP_GATE_MODE=LIVE)가 설정되어 있지 않습니다'});
   const {adapter,trade,market}=gateLive;
   const held=()=>scalpGateExec?.heldSymbols?.()??new Set();
   const sub=pathname.slice('/api/real/gate/trade/'.length);
   try{
    if(sub==='status'&&req.method==='GET'){
     const [bal,positions]=await Promise.all([adapter.balance().catch(()=>null),gateLive.readPositions().catch(()=>null)]);
     return response(res,200,{ok:true,...gateManual.status(),availableUSD:bal?.available??null,equityUSD:bal?.equity??null,
      positions:positions??[],positionsReadable:positions!==null,maxMarginUSD:GATE_MANUAL_MAX_MARGIN_USD});
    }
    if(sub==='switch'&&req.method==='POST'){
     const body=await bodyJson(req);
     if(typeof body?.enabled!=='boolean')return response(res,400,{ok:false,error:'ENABLED_REQUIRED',message:'enabled(true/false)가 필요합니다'});
     const st=gateManual.set(body.enabled);
     console.log('[GATE_MANUAL]',st.enabled?'switch ON':'switch OFF');
     return response(res,200,{ok:true,...st,summary:st.enabled?'Gate 수동 주문 ON 저장됨':'Gate 수동 주문 OFF 저장됨'});
    }
    if(sub==='markets'&&req.method==='GET'){
     const [contracts,tickers,positions]=await Promise.all([adapter.contracts(),market.tickers(),gateLive.readPositions().catch(()=>[])]);
     const markets=buildBingxMarketList({contracts,tickers:gateTickerRows(tickers),openPositions:positions});
     return response(res,200,{at:Date.now(),count:markets.length,markets});
    }
    if(sub==='klines'&&req.method==='GET'){
     const interval=String(url.searchParams.get('interval')||'15m').trim();
     if(!REAL_CHART_INTERVALS.includes(interval))return response(res,400,{error:'INVALID_INTERVAL',message:'지원하지 않는 시간봉입니다'});
     const limit=Math.max(40,Math.min(300,Math.round(Number(url.searchParams.get('limit'))||160)));
     const norm=String(url.searchParams.get('symbol')||'BTCUSDT').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
     const sym=norm.endsWith('USDT')?norm:`${norm}USDT`;
     const c=(await adapter.contracts(sym)).get(sym);
     if(!c)return response(res,404,{error:'NO_GATE_CONTRACT',message:`${displaySymbol(sym)} 종목을 찾지 못했습니다`});
     const cacheKey=`gate:${c.symbol}:${interval}:${limit}`;
     const cached=venueKlineCache.get(cacheKey);
     let rows;
     if(cached&&Date.now()<cached.until){rows=await cached.pending}
     else{
      const pending=market.klines(c.symbol,interval,limit);
      venueKlineCache.set(cacheKey,{pending,until:Date.now()+4000});
      try{rows=await pending}catch(e){venueKlineCache.delete(cacheKey);throw e}
     }
     const candles=(rows||[]).map(r=>[r[0],r[1],r[2],r[3],r[4],r[5]]);
     return response(res,200,{symbol:c.symbol,displaySymbol:displaySymbol(c.symbol),venueSymbol:c.venueSymbol,interval,tickSize:c.tickSize??null,candles});
    }
    if(sub==='info'&&req.method==='GET'){
     const bal=await adapter.balance().catch(()=>null);
     const info=await lookupGateTradeSymbol({rawSymbol:url.searchParams.get('symbol')||'',adapter,availableUSD:bal?.available??null,scalpHeld:held()});
     return response(res,200,info);
    }
    if(sub==='open-orders'&&req.method==='GET'){
     const orders=await listGateOrdersForPanel({tradeClient:trade,contracts:await adapter.contracts(),hidden:gateWeakLive?.stopIds()});
     return response(res,200,{orders});
    }
    if(sub==='order'&&req.method==='POST'){
     const body=await bodyJson(req);
     const r=await executeGateManualOrder({
      confirm:body?.confirm,enabled:gateManual.enabled,symbol:body?.symbol,side:body?.side,
      orderType:body?.orderType,amountMode:body?.amountMode,amount:body?.amount,price:body?.price,
      leverage:body?.leverage,marginMode:body?.marginMode,tpPrice:body?.tpPrice,slPrice:body?.slPrice,postOnly:body?.postOnly===true,
      adapter,scalpHeld:held(),weakUses:(symbol,direction)=>gateWeakLive?.uses(symbol,direction)===true,maxMarginUSD:GATE_MANUAL_MAX_MARGIN_USD,
     });
     console.log('[GATE_MANUAL]',r.summary);
     reportsDirty=true;
     if(r.protectErrors?.length)void sendTradeTelegram(`⚠️ [Gate 수동 주문] ${r.summary}`).catch(()=>{});
     return response(res,200,r);
    }
    if(sub==='cancel-order'&&req.method==='POST'){
     const body=await bodyJson(req);
     const r=await cancelGateOrder({confirm:body?.confirm,symbol:body?.symbol,orderId:body?.orderId,adapter});
     return response(res,200,r);
    }
    return response(res,404,{error:'NOT_FOUND'});
   }catch(e){
    if(!e?.httpStatus)console.warn('[GATE_MANUAL]',e?.code||'',e?.message);
    return response(res,e.httpStatus||502,{ok:false,error:e.code||'GATE_MANUAL_FAILED',message:e.message});
   }
  }
  if(pathname==='/api/venues'){
   if(req.method!=='GET')return response(res,405,{error:'VENUES_READ_ONLY',ordersEnabled:false});
   const symbols=parseVenueSymbols(url.searchParams.get('symbols'),persisted.watchlist);
   if(!symbols.length)return response(res,400,{error:'INVALID_SYMBOLS',ordersEnabled:false});
   return response(res,200,await venueQuotes.snapshot(symbols,{binancePrice:symbol=>state.quotes.get(symbol)?.price??null}));
  }
  if(pathname==='/api/scan'&&req.method==='POST'){if(state.scanActive)return response(res,202,{accepted:false,reason:'스캔 진행 중',status:getStatus()});void runScan();return response(res,202,{accepted:true,message:'백그라운드 스캔 시작',status:getStatus()})}
  // Cloud server (git checkout under systemd): check / apply from GitHub with one tap.
  if(pathname==='/api/update/git'&&req.method==='GET'){if(!GIT_UPDATE)return response(res,404,{error:'GIT_UPDATE_UNAVAILABLE'});if(updateJob.active)return response(res,200,{state:'updating',...updateJob,...appVersion,bootId:SERVER_BOOT_ID});try{const c=await gitCheck(__dirname);if(c?.state==='available')scheduleAutoUpdate(c);else if(c?.state==='current')clearScheduledAutoUpdate();return response(res,200,{...c,scheduledUpdate:scheduledUpdateSnapshot(),bootId:SERVER_BOOT_ID})}catch(e){return response(res,502,{error:e.message})}}
  // Progress of a one-tap update (for the progress bar): phase and percent, polled by the screen.
  if(pathname==='/api/update/git/progress'&&req.method==='GET')return response(res,200,{...updateJob,...appVersion,bootId:SERVER_BOOT_ID});
  if(pathname==='/api/update/git'&&req.method==='POST'){
   if(!GIT_UPDATE)return response(res,404,{error:'GIT_UPDATE_UNAVAILABLE'});
   const body=await bodyJson(req);if(body?.confirm!=='UPDATE')return response(res,400,{error:'CONFIRM_REQUIRED'});
   const r=await runGitUpdate('button');return response(res,r.status,r.body);
  }
  if(pathname==='/api/update'){
   // The BingX signal / testnet scalp / copy engines were retired 2026-12-16.
   const runtime={signal:false,scalp:false,copy:false};
   return response(res,200,{...state.update,git:GIT_UPDATE,autoUpdate:GIT_UPDATE&&AUTO_UPDATE,updating:updateJob.active===true,updateJob:updateJob.active?{...updateJob}:null,bootId:SERVER_BOOT_ID,scheduledUpdate:scheduledUpdateSnapshot(),configured:Boolean(CONFIG.updateManifestURL),...appVersion,runtime,pending:pendingInfo(__dirname)?.version||null});
  }
  if(pathname==='/api/update/check'&&req.method==='POST')return response(res,200,await checkSoftwareUpdate());
  // Held coins for the order-flow pages: these came from the BingX accounts only, which were retired 2026-12-16.
  const realOrderflowHoldings=async()=>({openSymbols:[],realPositions:[]});
  if(pathname==='/api/orderflow/cvd-sr'&&req.method==='GET'){
   const force=url.searchParams.get('force')==='1';
   try{
    const {openSymbols,realPositions}=await realOrderflowHoldings();
    const topMarket=(state.ranked||[]).slice(0,12).map(m=>m.symbol);
    const list=[...new Set([...openSymbols,...ORDERFLOW_RADAR_DEFAULTS.slice(0,12),...topMarket])].slice(0,16);
    const matrix=await scanCvdSrMatrix(list,{heldPositions:realPositions,force,budget:publicReadBudget});
    return response(res,200,{
     ...matrix,
     monitoring:Boolean(cvdSrMonitor),
     recentEvents:cvdSrMonitor?cvdSrMonitor.recentEvents().slice(0,12):[],
    });
   }catch(e){
    return response(res,502,{ok:false,error:e?.message||'CVD_SR_FETCH_FAILED'});
   }
  }
  // 청산 근접 알림 상태 (read-only; no secret values).
  if(pathname==='/api/liq-alerts'&&req.method==='GET'){
   return response(res,200,{ok:true,...(liqAlertMonitor?liqAlertMonitor.status():{enabled:false,reason:'NOT_READY',recent:[]})});
  }
  // 도미넌스·비율 알림 상태 (read-only; no secret values).
  if(pathname==='/api/lead-alerts'&&req.method==='GET'){
   return response(res,200,{ok:true,...(leadAlertMonitor?leadAlertMonitor.status():{enabled:false,reason:'NOT_READY',recent:[]})});
  }
  if(pathname==='/api/dom-alerts'&&req.method==='GET'){
   return response(res,200,{ok:true,...(domAlertMonitor?domAlertMonitor.status():{enabled:false,reason:'NOT_READY',recent:[]})});
  }
  if(pathname==='/api/sweep-div-alerts'&&req.method==='GET'){
   return response(res,200,{ok:true,monitoring:Boolean(sweepDivMonitor),...(sweepDivMonitor?sweepDivMonitor.status():{enabled:false,lastScanAt:0,lastScanSymbols:0,recentAlerts:[]})});
  }
  if(pathname==='/api/sweep-div-alerts/test'&&req.method==='POST'){
   if(!sweepDivMonitor)return response(res,503,{ok:false,error:'SWEEP_DIV_MONITOR_NOT_READY'});
   try{
    const r=await sweepDivMonitor.sendTestAlert();
    return response(res,200,r);
   }catch(e){
    return response(res,502,{ok:false,error:e?.message||'SWEEP_DIV_TEST_FAILED'});
   }
  }
  if(pathname==='/api/onchain/status'&&req.method==='GET'){
   return response(res,200,{ok:true,monitoring:Boolean(onchainWhaleMonitor),channelConfigured:Boolean(CONFIG.tgOnchainToken),pollSec:CONFIG.onchainPollSec,...(onchainWhaleMonitor?onchainWhaleMonitor.status():{enabled:false,tokens:[],wallets:[],recentAlerts:[]})});
  }
  if(pathname==='/api/onchain/watch'&&req.method==='POST'){
   if(!onchainWhaleMonitor)return response(res,503,{ok:false,error:'ONCHAIN_MONITOR_NOT_READY'});
   try{
    const body=await bodyJson(req);
    const act=String(body?.action||'').trim().toLowerCase();
    if(act==='add_token')return response(res,200,{ok:true,token:onchainWhaleMonitor.addToken(body),status:onchainWhaleMonitor.status()});
    if(act==='remove_token')return response(res,200,{ok:true,...onchainWhaleMonitor.removeToken(body),status:onchainWhaleMonitor.status()});
    if(act==='add_wallet')return response(res,200,{ok:true,wallet:onchainWhaleMonitor.addWallet(body),status:onchainWhaleMonitor.status()});
    if(act==='add_wallets_bulk')return response(res,200,{ok:true,...onchainWhaleMonitor.addWalletsBulk(body?.wallets),status:onchainWhaleMonitor.status()});
    if(act==='remove_wallet')return response(res,200,{ok:true,...onchainWhaleMonitor.removeWallet(body),status:onchainWhaleMonitor.status()});
    if(act==='discover_symbol')return response(res,200,{...(await onchainWhaleMonitor.syncCrimeCandidates([{symbol:body?.symbol,score:100}],{minScore:0,maxNewPerSync:1,lookupTtlMs:0})),status:onchainWhaleMonitor.status()});
    if(act==='hunt_symbol')return response(res,200,{...(await onchainWhaleMonitor.huntTokenWhales({symbol:body?.symbol,chain:body?.chain,contract:body?.contract,minUSD:body?.minUSD,limit:body?.limit,topN:body?.topN,autoRegisterTop:body?.autoRegisterTop??0,notify:Boolean(body?.notify)})),status:onchainWhaleMonitor.status()});
    if(act==='poll')return response(res,200,{...(await onchainWhaleMonitor.pollOnce()),status:onchainWhaleMonitor.status()});
    return response(res,400,{ok:false,error:'INVALID_ACTION'});
   }catch(e){
    return response(res,e?.httpStatus||400,{ok:false,error:e?.message||'ONCHAIN_WATCH_FAILED'});
   }
  }
  if(pathname==='/api/trade-advisor'&&req.method==='GET'){
   const symbol=url.searchParams.get('symbol')||'';
   const leverage=Number(url.searchParams.get('leverage'))||3;
   const budgetPct=Number(url.searchParams.get('budgetPct'))||20;
   try{
    // The Gate.io real account's balance (read only; the BingX account it read before was retired 2026-12-16).
    const funds=gateLive?await gateLive.adapter.balance().catch(()=>null):null;
    const adv=await fetchAndAdviseSymbol({
     symbol,
     leverage,
     budgetPct,
     availableUSD:funds?.available??null,
     equityUSD:funds?.equity??null,
    });
    return response(res,adv.ok?200:400,adv);
   }catch(e){
    return response(res,502,{ok:false,error:e?.message||'TRADE_ADVISOR_FAILED'});
   }
  }
  if(pathname==='/api/sweep-div-alerts/scan'&&req.method==='POST'){
   if(!sweepDivMonitor)return response(res,503,{ok:false,error:'SWEEP_DIV_MONITOR_NOT_READY'});
   try{
    const {openSymbols}=await realOrderflowHoldings();
    const baseList=CONFIG.sweepDivSymbols.length?CONFIG.sweepDivSymbols:SWEEP_DIV_DEFAULT_SYMBOLS;
    const list=[...new Set([...openSymbols,...baseList])].filter(s=>/^[A-Z0-9]{4,25}$/.test(s));
    const r=await sweepDivMonitor.scanSymbols(list,{budget:publicReadBudget});
    return response(res,200,r);
   }catch(e){
    return response(res,502,{ok:false,error:e?.message||'SWEEP_DIV_SCAN_FAILED'});
   }
  }
  if(pathname==='/api/orderflow/radar'&&req.method==='GET'){
   const force=url.searchParams.get('force')==='1';
   try{
    const {openSymbols}=await realOrderflowHoldings();
    const topMarket=(state.ranked||[]).slice(0,16).map(m=>m.symbol);
    const list=[...new Set([...openSymbols,...ORDERFLOW_RADAR_DEFAULTS,...topMarket])].slice(0,20);
    return response(res,200,await scanOrderflowAnomalies(list,{force,budget:publicReadBudget}));
   }catch(e){
    return response(res,502,{ok:false,error:e?.message||'RADAR_FETCH_FAILED'});
   }
  }
  if(pathname==='/api/orderflow'&&req.method==='GET'){
   const rawSym=url.searchParams.get('symbol')||'BTCUSDT';
   const rangeParam=String(url.searchParams.get('range')||'').toUpperCase();
   const interval=url.searchParams.get('interval')||'5m';
   const force=url.searchParams.get('force')==='1';
   const symbol=normalizeOrderflowSymbol(rawSym);
   if(!/^[A-Z0-9]{4,25}$/.test(symbol))return response(res,400,{ok:false,error:'INVALID_SYMBOL'});
   // Every FireCharts range tab (실시간·1D·1W·1M·6M·1Y·3Y); 6M/1Y were rejected here before 2026-11-25.
   if(rangeParam&&!Object.hasOwn(FIRECHART_RANGES,rangeParam))return response(res,400,{ok:false,error:'INVALID_RANGE'});
   if(!['5m','15m','1h','4h'].includes(interval))return response(res,400,{ok:false,error:'INVALID_INTERVAL'});
   try{
    const [data,{openSymbols,realPositions}]=await Promise.all([
     fetchOrderflowWithFirechart(symbol,{range:rangeParam||undefined,interval,force,budget:publicReadBudget}),
     realOrderflowHoldings(),
    ]);
    const topMarket=(state.ranked||[]).slice(0,25).map(m=>m.symbol);
    const defaults=['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT','DOGEUSDT','SUIUSDT','AVAXUSDT','LINKUSDT','ADAUSDT','1000PEPEUSDT'];
    const quickSymbols=[...new Set([...openSymbols,...defaults,...topMarket])].slice(0,30);
    return response(res,200,{...data,quickSymbols,openSymbols,realPositions});
   }catch(e){
    return response(res,502,{ok:false,symbol,interval,error:e?.message||'ORDERFLOW_FETCH_FAILED'});
   }
  }
  // 추정 청산 히트맵 (read-only, display only; liq_heatmap.mjs): orderflow candles from 5m to 1d (30 s cache, public
  // read budget) → per-bar estimate columns (stored live snapshot or estimateLiquidationMap rebuilt) + Gate.io per-bar
  // real liquidation totals. No order, no account data; a failed read is a 502 for this screen only.
  if(pathname==='/api/liq-heatmap'&&req.method==='GET'){
   const symbol=normalizeOrderflowSymbol(url.searchParams.get('symbol')||'BTCUSDT');
   const interval=url.searchParams.get('interval')||LIQ_HEATMAP_DEFAULTS.interval;
   if(!/^[A-Z0-9]{4,25}$/.test(symbol))return response(res,400,{ok:false,error:'INVALID_SYMBOL'});
   if(!Object.hasOwn(LIQ_HEATMAP_INTERVALS,interval))return response(res,400,{ok:false,error:'INVALID_INTERVAL'});
   const window=resolveLiqHeatmapRange(interval,url.searchParams.get('range'));
   if(!window)return response(res,400,{ok:false,error:'INVALID_RANGE'});
   try{
    // Markets may include the open candle. Fetch one extra and keep enough candles for the live distribution.
    const limit=Math.max(window.columns,LIQ_HEATMAP_DEFAULTS.columns)+LIQ_HEATMAP_DEFAULTS.lookback+1;
    const data=await fetchOrderflow(symbol,{interval,limit,budget:publicReadBudget});
    const body=liqHeatmapFromOrderflow(data,{interval,...window,book:liqSnapshotBook});
    if(body.ok&&liqAlertMonitor)try{body.liqAlerts=liqAlertMonitor.status()}catch{}
    return response(res,body.ok?200:502,body.ok?body:{...body,symbol,interval});
   }catch(e){
    return response(res,502,{ok:false,symbol,interval,error:e?.message||'LIQ_HEATMAP_FETCH_FAILED'});
   }
  }
  // 고래 매물대 of one symbol (read-only, for the heatmap; whale_zones.mjs whaleZonesPayload): the scalp's settings, the shared
  // trade store (a symbol is read again at most every 30 s), Binance-listed symbols only. No order, no account data.
  // The screen asks every 30 s: its pages run only under 40 % of the budget (apiReservePct) so the score's reads go first,
  // and a coin not on Binance is 422, not 404 (the screen takes a 404 as "no such endpoint" and stops asking for 10 min).
  if(pathname==='/api/whale-zones'&&req.method==='GET'){
   const symbol=String(url.searchParams.get('symbol')||'').toUpperCase();
   if(!/^[A-Z0-9]{2,30}USDT$/.test(symbol))return response(res,400,{ok:false,error:'INVALID_SYMBOL'});
   if(!state.activeSet.has(symbol))return response(res,422,{ok:false,symbol,error:'NOT_ON_BINANCE'});
   const cfg=scalpGateExec?.config||SCALP_GATE_EXEC;
   const [snap,atr]=await Promise.all([scalpWhaleZones(symbol,{lookbackMs:whaleZoneLookbackMs(cfg.whaleZoneHours),scale:cfg.whaleCvdScale??'auto',maxPages:cfg.whaleZoneMaxPages,reservePct:WHALE_ZONE_DEFAULTS.apiReservePct}),whaleZoneAtr(symbol)]);
   const last=Number((rawMarketTickers||[]).find(t=>t?.symbol===symbol)?.lastPrice)||null;
   const zr=buildWhaleZones(snap,{price:last,atrPct:atr});
   const body=whaleZonesPayload(snap,zr,{atrPct:atr});
   return response(res,body.ok?200:502,body.ok?body:{...body,symbol});
  }
  if(pathname==='/api/hyperliquid-book'&&req.method==='GET'){
   const hours=Math.max(1,Math.min(48,Number(url.searchParams.get('hours'))||4));
   const force=url.searchParams.get('force')==='1';
   try{return response(res,200,await hlBookTracker.getView({hours,force}))}
   catch(e){return response(res,502,{ok:false,error:e?.message||'HL_BOOK_FAILED'})}
  }
  if(pathname==='/api/btc-funding'&&req.method==='GET'){
   const force=url.searchParams.get('force')==='1';
   try{return response(res,200,await fetchBtcFundingByExchange({force}))}
   catch(e){return response(res,502,{ok:false,error:e?.message||'BTC_FUNDING_FAILED'})}
  }
  if(pathname==='/api/market-commentary'){
   try{await refreshMarketStats()}catch{}
   return response(res,200,buildMarketCommentary(rawMarketTickers,{now:Date.now(),receivedAt:marketStatsReceivedAt,eligibleSymbols:state.activeSymbols,dataSource:'BINANCE_FUTURES_PUBLIC_24H'}));
  }
  if(pathname==='/api/market-dominance'&&req.method==='GET'){
   const force=url.searchParams.get('force')==='1';
   const tasks=[refreshGlobalDominance({force}).catch(()=>null)];
   if(!rawMarketTickers?.length||force)tasks.push(refreshMarketStats().catch(()=>{}));
   await Promise.all(tasks);
   return response(res,200,currentDominanceReport(Date.now()));
  }
  if(pathname==='/api/market-ratios'&&req.method==='GET'){
   try{const body=await marketRatiosReport({force:url.searchParams.get('force')==='1'});let domAlerts=null,leadAlerts=null;try{domAlerts=domAlertMonitor?domAlertMonitor.status():null}catch{}
    try{leadAlerts=leadAlertMonitor?leadAlertMonitor.status():null}catch{}
    return response(res,200,{...body,...(domAlerts?{domAlerts}:{}),...(leadAlerts?{leadAlerts}:{})})}
   catch(e){return response(res,200,{ok:false,updatedAt:Date.now(),readOnly:true,cards:[],error:'조회 실패'})}
  }
  if(pathname==='/api/economic-calendar'&&req.method==='GET'){
   const force=url.searchParams.get('force')==='1';
   await Promise.all([refreshEconomicCalendar({force}).catch(()=>[]),refreshChipNotices()]);
   if(force)void marketEventWatch?.refresh().catch(e=>console.warn('[MARKET EVENTS]',e.message));
   return response(res,200,dashboardCalendar());
  }
  // External signal alert inbox & manual-order helper (NEVER places automatic orders).
  if(pathname==='/api/external-signals'&&req.method==='GET'){
   return response(res,200,externalSignalsSnapshot());
  }
  if(pathname==='/api/external-signals/channels/refresh'&&req.method==='POST'){
   const r=await pollTelegramChannels({force:true});
   return response(res,200,{ok:true,newCount:r.newAlerts?.length||0,inbox:externalSignalsSnapshot()});
  }
  if(pathname==='/api/external-signals/parse'&&req.method==='POST'){
   const body=await bodyJson(req);
   const parsed=parseExternalSignalText(body?.text??body,{defaultSource:body?.source||'직접 붙여넣기'});
   return response(res,200,{ok:true,parsed});
  }
  if(pathname==='/api/external-signals/ingest'&&req.method==='POST'){
   const body=await bodyJson(req);
   const r=externalSignals.ingest(body?.text??body,{source:body?.source,channel:'manual'});
   if(!r.ok)return response(res,400,{ok:false,error:r.error||'INVALID_SIGNAL',parsed:r.parsed});
   if(!r.duplicate)notifyExternalSignal(r.item,{notifyTelegram:body?.notifyTelegram!==false});
   return response(res,r.duplicate?200:201,{ok:true,duplicate:r.duplicate,item:r.item,inbox:externalSignalsSnapshot()});
  }
  if(pathname==='/api/external-signals/webhook'&&req.method==='POST'){
   if(!externalWebhookSecret)return response(res,403,{ok:false,error:'WEBHOOK_NOT_CONFIGURED',message:'.env에 EXTERNAL_SIGNAL_WEBHOOK_SECRET을 설정하면 공식 웹훅 수신이 활성화됩니다.'});
   if(!verifyWebhookSecret(req,url,externalWebhookSecret))return response(res,401,{ok:false,error:'INVALID_WEBHOOK_SECRET',message:'웹훅 시크릿이 일치하지 않습니다.'});
   const body=await bodyTextOrJson(req);
   const r=externalSignals.ingest(body,{source:body?.source||'공식 웹훅',channel:'webhook'});
   if(!r.ok)return response(res,400,{ok:false,error:r.error||'INVALID_SIGNAL',parsed:r.parsed});
   if(!r.duplicate)notifyExternalSignal(r.item,{notifyTelegram:true});
   return response(res,r.duplicate?200:201,{ok:true,duplicate:r.duplicate,item:r.item});
  }
  if(pathname==='/api/external-signals/status'&&req.method==='POST'){
   const body=await bodyJson(req);
   if(body?.clear===true){
    externalSignals.clear();
    const inbox=externalSignalsSnapshot();
    try{send('external-signal',{inbox})}catch{}
    return response(res,200,inbox);
   }
   const item=externalSignals.setStatus(body?.id,body?.status);
   if(!item)return response(res,404,{ok:false,error:'NOT_FOUND'});
   const inbox=externalSignalsSnapshot();
   try{send('external-signal',{item,inbox})}catch{}
   return response(res,200,{ok:true,item,inbox});
  }
  // One article's main text (fetched when opened, from the RSS sources' own sites) in Korean.
  if(pathname==='/api/news/detail'&&req.method==='GET'){
   const id=url.searchParams.get('id')||'',article=(state.news||[]).find(n=>n.id===id);
   if(!article)return response(res,404,{ok:false,error:'NOT_FOUND'});
   return response(res,200,await articleDetail(article,NEWS_PROVIDER));
  }
  if(pathname==='/api/news')return response(res,200,{status:state.newsStatus,checked:state.newsChecked,sourceCount:state.newsSources.length,error:state.newsError,translation:state.newsTranslation??null,articles:state.news});
  if(pathname==='/api/journal'&&req.method==='GET')return response(res,200,{entries:persisted.journal.slice(0,200),summary:journalSummary(persisted.journal),
   insights:patternInsights(persisted.journal.filter(x=>x.source==='LIVE_AUTO'&&x.review).map(x=>x.review))});
  if(pathname==='/api/journal/export'&&req.method==='GET'){
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="signal-lab-trade-journal.csv"','Cache-Control':'no-store',...SECURITY_HEADERS});
   return res.end(exportTradesCSV(persisted.journal));
  }
  if(pathname==='/api/journal'&&req.method==='POST'){
   const body=await bodyJson(req);
   try{if(persisted.journal.length>=500)throw Error('기록이 500개를 초과했습니다. CSV 백업 후 오래된 기록을 삭제하세요.');
    const item={...normalizeTrade(body,{allowedSymbols:state.activeSet}),id:randomUUID()};persisted.journal.unshift(item);save();send('journal',{summary:journalSummary(persisted.journal)});return response(res,201,{item,summary:journalSummary(persisted.journal)});
   }catch(e){return response(res,e.code==='STORE_WRITE_FAILED'?503:400,{error:e.message})}
  }
  if(pathname==='/api/journal/close'&&req.method==='POST'){
   const body=await bodyJson(req);const row=persisted.journal.find(x=>x.id===body?.id);
   if(!row)return response(res,404,{error:'거래 기록을 찾지 못함'});
   try{const updated=closeTrade(row,{exit:body.exit,fees:body.fees,funding:body.funding});Object.assign(row,updated);save();send('journal',{summary:journalSummary(persisted.journal)});return response(res,200,{item:row,summary:journalSummary(persisted.journal)});
   }catch(e){return response(res,e.code==='STORE_WRITE_FAILED'?503:400,{error:e.message})}
  }
  if(pathname==='/api/journal/delete'&&req.method==='POST'){
   const body=await bodyJson(req);const count=persisted.journal.length;
   persisted.journal=persisted.journal.filter(x=>x.id!==body?.id);
   if(persisted.journal.length===count)return response(res,404,{error:'삭제할 기록이 없음'});
   // An automatic entry that was deleted is not added back.
   if(String(body?.id).startsWith('live-'))persisted.journalHidden=[...(persisted.journalHidden||[]),String(body.id)].slice(-1000);
   save();send('journal',{summary:journalSummary(persisted.journal)});return response(res,200,{summary:journalSummary(persisted.journal)});
  }
  if(pathname==='/api/execution'){
   const symbol=(url.searchParams.get('symbol')||'').toUpperCase();
   const side=(url.searchParams.get('side')||'LONG').toUpperCase();
   const amount=Number(url.searchParams.get('size')||1000);
   if(!state.activeSet.has(symbol))return response(res,404,{error:'공통 PERP 미확인 종목'});
   if(!['LONG','SHORT'].includes(side)||!Number.isFinite(amount)||amount<1||amount>10000)return response(res,400,{error:'방향이나 포지션 금액이 유효하지 않음'});
   // Executable check on the trading venues; the Binance chart only supplies the setup.
   await Promise.all(CONFIG.paperVenues.map(venue=>refreshVenueBook(venue,symbol,{maxAgeMs:3000})));
   const selection=selectExecutionVenue({signal:{...state.analyses.get(symbol),direction:side,symbol},allowed:CONFIG.paperVenues,
    venues:Object.fromEntries(CONFIG.paperVenues.map(v=>[v,venueEntry(v,symbol)])),maxNotionalUSD:amount,maxRiskUSD:CONFIG.maxRiskUSD});
   if(!selection.chosen)return response(res,200,{symbol,eligible:false,executionVenue:null,venueCandidates:selection.candidates,
    reasons:[...new Set(selection.candidates.flatMap(c=>c.reasons.map(r=>`${c.venue}: ${r}`)))].slice(0,6)});
   return response(res,200,{symbol,...selection.chosen.estimate,executionVenue:selection.chosen.venue,venueCandidates:selection.candidates});
  }
  if(pathname==='/api/market')return response(res,200,{at:state.lastMarket,markets:state.ranked.map(x=>({...x,...state.quotes.get(x.symbol)})),research:state.researchRanked.filter(x=>!state.activeSet.has(x.symbol)),watchlist:persisted.watchlist,analysisVenue:'BINANCE'});
  if(pathname==='/api/results')return response(res,200,{scorePolicy:getSignalScorePolicy(),structures:[],history:[],signals:relevantSignals(),patterns:[],watch:[],alerts:persisted.alerts.filter(x=>state.activeSet.has(x.symbol)).slice(0,35).map(x=>({...x,lifecycle:signalLifecycle(x,{price:state.quotes.get(x.symbol)?.price,priceAt:state.quotes.get(x.symbol)?.priceAt})})),recent:recentAnalyses()});
  if(pathname==='/api/klines'){
   const symbol=(url.searchParams.get('symbol')||'').toUpperCase();const interval=url.searchParams.get('interval')||'1h';
   if(!/^[A-Z0-9]{3,25}$/.test(symbol)||!['1h','4h','1d'].includes(interval))return response(res,400,{error:'Invalid symbol or interval'});
   if(!state.activeSet.has(symbol))return response(res,404,{error:'Binance TRADING USDT 무기한 선물 상장 확인 대기 중입니다.'});
   return response(res,200,{symbol,interval,rows:await klines(symbol,interval,interval==='4h'?301:180)});
  }
  if(pathname==='/api/analyze'){
   const symbol=(url.searchParams.get('symbol')||'BTCUSDT').toUpperCase();
   if(!/^[A-Z0-9]{3,25}$/.test(symbol))return response(res,400,{error:'Invalid symbol'});
   if(!state.activeSet.has(symbol))return response(res,404,{error:'Binance TRADING USDT 무기한 선물 상장 확인 대기 중입니다.'});
   const result=await checkSymbol(symbol,true);return response(res,200,result);
  }
  if(pathname==='/api/watchlist'&&req.method==='POST'){
   const {symbols}=await bodyJson(req);
   if(!Array.isArray(symbols))return response(res,400,{error:'Invalid symbols'});
   const next=[...new Set(symbols.map(x=>String(x).toUpperCase()))];
   if(next.some(x=>!state.activeSet.has(x)))return response(res,400,{error:'현재 Binance USDT 무기한 선물이 아닌 종목이 포함되어 있습니다.'});
   persisted.watchlist=next.slice(0,35);
   save();refreshLiveSubscriptions();return response(res,200,{watchlist:persisted.watchlist});
  }
  if(pathname==='/api/paper/levels'&&req.method==='POST'){
   // Manual stop/TP change of a paper position (the linked BingX live order it also moved was retired 2026-12-16).
   const body=await bodyJson(req);
   if(typeof body?.key!=='string'||body.key.length>300)return response(res,400,{ok:false,reasons:['KEY_REQUIRED']});
   const wanted={stop:body.stop??null,targets:Array.isArray(body.targets)?body.targets:null};
   const check=paper.setLevels(body.key,wanted,{dryRun:true});
   if(!check.ok)return response(res,400,check);
   if(!check.levels.changed)return response(res,200,{ok:true,changed:false,levels:check.levels});
   const applied=paper.setLevels(body.key,wanted,{source:'MANUAL'});
   return response(res,applied.ok?200:409,{...applied,changed:true,live:{live:false}});
  }
  if(pathname==='/api/paper/settings'&&req.method==='POST'){
   const body=await bodyJson(req),hasToggle=Object.hasOwn(body||{},'TP1_MOVE_STOP_TO_BREAKEVEN'),hasMode=Object.hasOwn(body||{},'TP1_BREAKEVEN_MODE');
   if(!hasToggle&&!hasMode||hasToggle&&typeof body.TP1_MOVE_STOP_TO_BREAKEVEN!=='boolean'||hasMode&&!['ENTRY_FILL','COST_COVERED'].includes(body.TP1_BREAKEVEN_MODE))
    return response(res,400,{error:'본절 이동 ON/OFF 또는 ENTRY_FILL/COST_COVERED 모드 필요'});
   const settings={...(persisted.paperSettings||{}),TP1_MOVE_STOP_TO_BREAKEVEN:hasToggle?body.TP1_MOVE_STOP_TO_BREAKEVEN:paper.settings.TP1_MOVE_STOP_TO_BREAKEVEN,
    TP1_BREAKEVEN_MODE:hasMode?body.TP1_BREAKEVEN_MODE:paper.settings.TP1_BREAKEVEN_MODE};
   save({...persisted,paperSettings:settings});Object.assign(paper.settings,settings);return response(res,200,{settings});
  }
  if(pathname==='/api/ping')return response(res,200,{ok:true,ts:Date.now()});
  if(pathname.startsWith('/api/'))return response(res,404,{error:'Not found'});
  let file=pathname==='/'?'/index.html':pathname==='/mini'?'/mini.html':pathname;
  const safe=path.resolve(path.join(__dirname,'public'),'.'+file), root=path.resolve(__dirname,'public');
  if(!safe.startsWith(root+path.sep)&&safe!==root)return response(res,403,{error:'Forbidden'});
  fs.readFile(safe,(err,buf)=>{
   if(err){res.writeHead(404,SECURITY_HEADERS);res.end('Not Found');return}
   res.writeHead(200,{'Content-Type':MIME[path.extname(safe)]||'application/octet-stream','Cache-Control':'no-cache',...SECURITY_HEADERS});res.end(buf);
  });
 }catch(e){
  // A second writeHead would throw inside this async handler and take the process down.
  if(res.headersSent||res.writableEnded){if(!res.writableEnded)try{res.end()}catch{}return}
  const status=Number.isInteger(e?.httpStatus)?e.httpStatus:e?.code==='STORE_WRITE_FAILED'?503:502;
  // Stop reading an oversized upload once the refusal has been delivered.
  if(status===413){res.once('finish',()=>req.destroy());return response(res,413,{error:e.message},{Connection:'close'})}
  response(res,status,{error:e.message});
 }
});
server.listen(CONFIG.port,CONFIG.host,()=>{
 const awake=startKeepAwake();
 if(awake.started){process.on('exit',awake.stop);console.log('[POWER] 서버가 켜져 있는 동안 PC 절전 진입을 막습니다 (화면은 꺼질 수 있음, KEEP_AWAKE=false로 끔).')}
 console.log(`\nSignal Lab (PC) → http://127.0.0.1:${CONFIG.port}`);
 console.log(`[DATA] Records: ${storage.dir}`);
 console.log(CONFIG.paperTrading?'[PAPER] 자동 모의매매 켜짐 (PAPER_TRADING=on)':'[PAPER] 자동 모의매매 꺼짐 · 실매매 화면 사용 (다시 켜려면 PAPER_TRADING=on)');
 console.log(`[DATA] Settings (.env): ${storage.envPath}`);
 if(storage.movedSharedEnv)console.log('[DATA] 공유 폴더의 설정(.env)을 이 PC 전용 위치로 복사했습니다. 이제 이 PC 설정이 사용됩니다.');
 if(storage.sharedEnvLeft)console.warn(`[DATA] 주의: 공유(OneDrive) 폴더에 .env가 남아 있습니다 → ${storage.sharedEnvLeft}\n       텔레그램 토큰 등 비밀값이 클라우드에 올라가 있으니, 두 PC 모두 새 버전으로 한 번 실행한 뒤 이 파일을 지우세요.`);
 const others=sharedCheck.hosts.filter(h=>!h.current);
 console.log(`[DATA] 이 기록 폴더를 사용한 PC: ${sharedCheck.hosts.map(h=>`${h.host}${h.current?'(지금)':` (마지막 ${new Date(h.lastAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})})`}`).join(', ')}`);
 if(process.env.SIGNAL_LAB_DATA_DIR&&!others.length)console.log('[DATA] 다른 PC 기록이 아직 없습니다. 다른 PC에서 실행한 적이 있다면 OneDrive 계정·동기화를 확인하세요.');
 if(sharedCheck.conflicts.length)console.warn(`[DATA] 경고: OneDrive 충돌 사본 발견 → ${sharedCheck.conflicts.join(', ')}\n       두 PC 기록이 갈라졌을 수 있습니다. 지우지 말고 알려 주세요.`);
 if(lanMode){
  console.log('\n[MOBILE] 같은 Wi-Fi의 휴대폰 브라우저에서 아래 주소 중 PC와 같은 네트워크의 주소로 접속하세요.');
  for(const ip of localIPv4Addresses())console.log(`[MOBILE] http://${ip}:${CONFIG.port}`);
  console.log('[MOBILE] 사용자명: signal');
  console.log('[MOBILE] 접속 암호: '+lanPassword);
  console.log('[MOBILE] 주의: 신뢰하는 사설 Wi-Fi 전용. Windows 방화벽은 개인 네트워크에서만 허용, 공유기 포트 포워딩 금지.');
  console.log('[MOBILE] 암호화되지 않은 HTTP이므로 공용 Wi-Fi, 인터넷 직접 노출에는 사용하지 마세요.\n');
 }
 if(process.platform==='win32' && process.env.SIGNAL_LAB_OPEN_BROWSER==='1') {
  exec(`start "" "http://127.0.0.1:${CONFIG.port}"`,{windowsHide:true},err=>{
   if(err) console.warn('Could not open browser automatically:',err.message);
  });
 }
 console.log(`Binance USDT perpetual live ticks + confirmed 1H/4H event scans; background ${Math.round(CONFIG.scanMs/60000)} min / news ${Math.round(CONFIG.newsMs/1000)} sec. Telegram ${CONFIG.tgChat?'enabled':'disabled'}.`);
 // BingX retirement (user 2026-12-16 "이제 gateio만 쓰려고 해", "1번으로 진행해줘"): once, in the background, resumable — the old
 // BingX files archived to data/archive/ and removed, the testnet positions closed, the live account read only (never an
 // order), then the BingX key lines removed from .env once the live account reads flat. Never touches Gate.io.
 setTimeout(()=>{void runBingxRetire({dir:storage.dir,envPath:storage.envPath,env:process.env,log:(...a)=>console.log(...a)}).then(()=>{reportsDirty=true}).catch(e=>console.warn('[BINGX_RETIRE]',e?.message))},20000).unref?.();
 if(CONFIG.autoUpdate){setTimeout(()=>checkSoftwareUpdate().catch(()=>{}),8000);setInterval(()=>checkSoftwareUpdate().catch(()=>{}),6*3600000)}
 connectWS();setTimeout(runScan,1200);setTimeout(refreshKlineStreamSymbols,5000).unref?.();setInterval(refreshKlineStreamSymbols,30000).unref?.();scheduleAligned(()=>runScan(),{periodMs:CONFIG.scanMs,offsetMs:2000,enabled:ALIGNED_SCHEDULE,setTimer:(f,ms)=>setTimeout(f,ms),setRepeat:(f,ms)=>setInterval(f,ms)});
 // Market caps for every coin (leverage rule), not only for the venue-only list.
 setTimeout(()=>void refreshMarketCaps().catch(()=>{}),15000);setInterval(()=>void refreshMarketCaps().catch(()=>{}),30*60000);
 setTimeout(()=>void refreshGlobalDominance().catch(()=>{}),8000).unref?.();setInterval(()=>void refreshGlobalDominance().catch(()=>{}),5*60000).unref?.();
 setTimeout(()=>void refreshEconomicCalendar().catch(()=>{}),30000).unref?.();setInterval(()=>void refreshEconomicCalendar().catch(()=>{}),30*60000).unref?.();
 tickAdp();setInterval(tickAdp,3000).unref?.();
 tickMarketEvents();setInterval(tickMarketEvents,30000).unref?.();
 setInterval(()=>{if(isReleaseWatchWindow(econCache.events,Date.now()))void refreshEconomicCalendar().catch(()=>{})},15000).unref?.();
 setTimeout(()=>void runVenueOnlyScan(),CONFIG.venueOnly.startDelayMs);scheduleAligned(()=>runVenueOnlyScan(),{periodMs:CONFIG.venueOnly.intervalMs,offsetMs:6000,enabled:ALIGNED_SCHEDULE,setTimer:(f,ms)=>setTimeout(f,ms),setRepeat:(f,ms)=>setInterval(f,ms)});
 // Retry market discovery quickly after an API failure rather than staying empty for 4 minutes.
 setInterval(()=>{if(!state.activeSymbols.length&&!state.researchSymbols.length&&!state.scanActive){state.marketLastRetry=Date.now();void runScan()}},20000);
 setInterval(()=>{try{if(!storageHealth.healthy)save();if(CONFIG.paperTrading)paper.expirePending()}catch(e){console.warn('[PAPER STORAGE]',e.message)}},15000);
 setTimeout(()=>pollNews().catch(e=>console.warn('[NEWS]',e.message)),2000);setInterval(()=>pollNews().catch(e=>{state.newsStatus='offline';state.newsError=e.message;console.warn('[NEWS]',e.message)}),CONFIG.newsMs);
});
server.on('error',err=>{
 console.error('\n[START ERROR]',err.message);
 if(err.code==='EADDRINUSE') console.error(`Port ${CONFIG.port} is already in use. Close the other server window or change PORT in .env.`);
 else if(err.code==='EACCES') console.error('Access denied to local port. Try another PORT in .env.');
 process.exit(1);
});
let shuttingDown=false;
const gracefulShutdown=async()=>{
 if(shuttingDown)return;shuttingDown=true;
 // No new venue work, then wait (max 15 s) for an order, cancel or position check in progress.
 try{updateGate.updating=true;updateGate.paused=true;for(let i=0;i<30&&!allIdle();i++)await new Promise(r=>setTimeout(r,500))}catch{}
 try{save()}catch(e){console.error('[SHUTDOWN STORE]',e.message)}try{liqSnapshotBook.flush({force:true})}catch{}server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),2000)};
process.on('SIGINT',gracefulShutdown);process.on('SIGTERM',gracefulShutdown);
