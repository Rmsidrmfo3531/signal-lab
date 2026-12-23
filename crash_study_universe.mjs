// Coins that were among the 126 most traded Gate.io USDT perpetuals (dollar volume of the last 24 hours) at 0, 6, 12 or 18 o'clock
// KST at least once in a month of 2021-01 .. 2022-12, delisted ones included: coin:months, bit 0 = 2021-01 .. bit 23 = 2022-12 (hex).
// Made from signal-lab-reports scalp-gate/slow-study/gate_4h_2021.csv.gz and gate_4h_2022.csv.gz (crash_study.mjs).
export const CRASH_UNIVERSE=[
'1INCH:ffffff,AAVE:ffffff,ACA:fde000,ACH:ffff80,ADA:ffffff,AGLD:f78000,AIOZ:c0000,AKRO:ffc000,ALCX:ef8000,ALGO:ffffff,ALICE:fffffc,ALPHA:ffffff,ALT:ffffff,AMPL:1fffff,ANC:fffbfc,ANK',
'R:fffffc,APE:ffc000,API3:ffe000,APT:e00000,ARPA:fffe00,AR:fffffe,ASD:140000,ASTR:ff8000,AST:f80000,ATA:ffc000,ATLAS:dc000,ATOM:ffffff,AUCTION:fdc000,AUDIO:ffc000,AVAX:ffffff,AXS:ff',
'ffc0,BADGER:ffffff,BAKE:fffff0,BAL:ff8000,BAND:ffffff,BAT:7fffff,BCD:1efe0,BCHA:7f,BCH:ffffff,BEAM:f47fff,BEL:ff0000,BICO:fff800,BIT:dfbe00,BLZ:fe0000,BNB:ffffff,BNT:f7f3fe,BOBA:78',
'000,BSV:ffffff,BSW:ff8000,BTC:ffffff,BTM:8affff,BTS:ffffff,BZZ:11ffe0,C98:ffffc0,CAKE:fffffc,CELO:ef8000,CELR:ffff00,CEL:ff8000,CERE:fafc00,CFX:ffffff,CHR:fffffc,CHZ:ffffff,CKB:b61',
'ffc,CLV:f5ffc0,COMP:ffffff,CONV:d67ffc,COTI:ffff80,CREAM:ee0000,CRO:fffc00,CRU:87ffc,CRV:ffffff,CSPR:ffff00,CTK:7f8000,CTSI:fffe00,CVC:efffff,DAR:ff8000,DASH:ffffff,DEFI:a201ff,DEG',
'O:fffffc,DENT:b7c000,DGB:8cc000,DODO:f78000,DOGE:ffffff,DOT:ffffff,DUSK:7fc000,DYDX:ffff00,EDEN:2f8000,EGLD:ffffff,ENJ:fffc00,ENS:fffc00,EOS:ffffff,ETC:ffffff,ETHW:f00000,ETH:fffff',
'f,EXCH:8008fe,FIDA:ffe000,FIL6:ff,FIL:ffffff,FITFI:ff0000,FLM:ff8000,FLOW:fffffe,FLUX:fa0000,FRONT:b47ffe,FTM:ffff00,FTT:ffff00,GALA:ffff00,GAL:ff0000,GARI:fc0000,GITCOIN:777fe0,GL',
'MR:fff000,GMT:ffc000,GRIN:c07bff,GRT:ffffff,GST:ff0000,GT:fbc000,HBAR:fffffc,HFT:c00000,HIGH:ff4000,HIVE:afffff,HNT:ffc000,HOOK:800000,HOT:ffc000,HT:ffffff,ICP:fffff0,ICX:e78000,IM',
'X:fffc00,INJ:fd8000,IOST:ffff00,IOTA:ff8000,IOTX:dfff00,IRIS:47fff,JASMY:fffc00,JST:bfe7ff,KAVA:ffffff,KDA:ffe000,KEEP:3fe0,KIN:30000,KLAY:e40000,KNC:ffc000,KSM:ffffff,LAZIO:c00000',
',LDO:fc0000,LEO:e8000,LINA:fffffc,LINK:ffffff,LIT:ffff00,LOKA:ffc000,LON:47fff,LOOKS:fff000,LPT:dffffc,LRC:ffffff,LTC:ffffff,LUNA:fffffe,LUNC:ff0000,MAKITA:f0fc00,MANA:fffe00,MAPS:',
'18000,MASK:fffffe,MATIC:fffffc,MBABYDOGE:fffc00,MBOX:fff800,MCB:f8000,MELON:afc00,MER:38000,MINA:ffffe0,MKISHU:39fc00,MKR:ffffff,MNGO:218000,MOB:ff0000,MOVR:ffff00,MTA:18000,MTL:ff',
'fffc,NEAR:ffffff,NEST:7dffff,NEXO:8a0000,NFT:ffff00,NKN:fffff8,NYM:df8000,OCEAN:ffc000,OGN:fffff8,OKB:ffffff,OMG:ffffff,ONE:ffff00,ONT:ffffff,OOKI:ffe000,OP:fe0000,PEARL:a0fff,PEOP',
'LE:fff800,PERP:ff7ffc,POLIS:18000,POLS:26ffc,POLY:75ff00,POND:ff7ffc,PORTO:c00000,PRIV:2400fa,PROM:df8000,PRQ:380000,PSG:800000,PUNDIX:fe8000,PYR:3e0000,QNT:e00000,QRDO:eb8000,QTUM',
':ffffff,QUICK:6fc000,RACA:fff800,RAD:fffe00,RAMP:38000,RARE:c00000,RAY:edff00,REEF:ffff00,REN:ff8000,REQ:fff800,RLC:df8000,RNDR:fffffc,RON:c000,ROOK:18000,ROSE:ffffff,RSR:ffc000,RU',
'NE:ffff00,RVN:ffff80,SAND:ffff00,SANTOS:c00000,SCRT:cd8000,SC:d3c000,SERO:3aefff,SFP:dbc000,SHIB:fffff0,SKL:dfffff,SLP:ffffc0,SNX:ffffff,SOL:ffffff,SOS:fff800,SPELL:ffc000,SRM:ffff',
'ff,STEP:78000,STG:f80000,STMX:ffc000,STORJ:fffffc,STX:e34000,SUN:e17e3f,SUPER:defffc,SUSHI:ffffff,SXP:ffffff,TFUEL:e3ffc,THETA:ffffff,TLM:ffffc0,TOMO:7f8000,TRB:ff8000,TRIBE:3dff80',
',TRU:ffffff,TRX:ffffff,UNFI:ff0000,UNI:ffffff,VET:ffffff,VGX:c00000,VRA:fffc00,WAVES:ffffff,WAXP:ffff80,WEMIX:800000,WIN:9d0000,WOO:ffc000,WSB:2419fe,XCH:fffff0,XCN:ff0000,XEC:ffff',
'00,XEM:fdfffc,XLM:ffffff,XMR:ffffff,XRP:ffffff,XTZ:ffffff,XVS:81effc,YFII:ffffff,YFI:ffffff,YGG:ffff80,ZEC:ffffff,ZEN:ffffff,ZIL:ffffff,ZKS:3dfffe,ZRX:dfc000',
].join('');
/** Coins with the most signals in 2024-12 in the four-year data (gate_4yr_top120_windows.json.gz): read the same way, to compare. */
export const CRASH_CHECK=Object.freeze(['OP_USDT','TIA_USDT','BAN_USDT','MOODENG_USDT','CHILLGUY_USDT','GOAT_USDT','ARB_USDT','JASMY_USDT','CRV_USDT','FIL_USDT','FLOKI_USDT','LDO_USDT','ETHFI_USDT','NOT_USDT','GRASS_USDT','ONDO_USDT','GALA_USDT','APE_USDT','ALGO_USDT','HMSTR_USDT','XRP_USDT','SHIB_USDT','THE_USDT','MBABYDOGE_USDT']);
