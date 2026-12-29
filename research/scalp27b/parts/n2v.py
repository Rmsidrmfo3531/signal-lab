# The eight signals of the REC_atr3 study whose stored 1-hour ATR is exactly 3.00 %: the unrounded value, from Gate.io's own 1h candles and from its 5m candles put together as the study did.
# For CO's Phase 1A review of 2026-12-29 (its machine could not reach Gate.io). Public archive and public API reads only
import requests,gzip,io,datetime
from decimal import Decimal as D,getcontext
getcontext().prec=40
G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/futures_usdt/';H=3600
SIG=[('DUSK_USDT',1678869000,None),('TIA_USDT',1713231600,None),('SEI_USDT',1727876400,None),('SUI_USDT',1727969400,None),('PI_USDT',1750858500,None),('RESOLV_USDT',1767552900,3.002676),('HANA_USDT',1769484000,2.9968),('UAI_USDT',1784115600,3.001857)]
def load(kind,s,at):
    m=datetime.datetime.fromtimestamp(at,datetime.timezone.utc).strftime('%Y%m');r=requests.get(f'{G}candlesticks_{kind}/{m}/{s}-{m}.csv.gz',timeout=90)
    if r.status_code!=200:return None
    o={}
    for l in gzip.decompress(r.content).decode().strip().split('\n'):
        p=l.split(',')
        try:o[int(float(p[0]))]=(D(p[5]),D(p[3]),D(p[4]),D(p[2]))   # open, high, low, close
        except Exception:continue
    return o
def atr(h,at):
    # rows: hour -> (open, high, low, close), those that had closed by `at`; the last fifteen, as scalp_ladder.mjs atrPct
    k=sorted(t for t in h if t+H<=at)[-15:]
    if len(k)<15:return None
    tr=[max(h[b][1]-h[b][2],abs(h[b][1]-h[a][3]),abs(h[b][2]-h[a][3])) for a,b in zip(k,k[1:])];c=h[k[-1]][3]
    e=sum(tr)/14/c*100;f=0.0
    for x in tr:f+=float(x)
    return e,f/14/float(c)*100,k[-1]-k[0]==14*H,k[-1]+H
def hours(b,at):
    o={};n={}
    for t in sorted(b):
        if t<(at-20*H)//H*H or t+300>at:continue
        g=t//H*H;x=b[t];o[g]=x if g not in o else (o[g][0],max(o[g][1],x[1]),min(o[g][2],x[2]),x[3]);n[g]=n.get(g,0)+1
    return {g:v for g,v in o.items() if n[g]>=10},n
for s,at,told in SIG:
    h=load('1h',s,at);b=load('5m',s,at);z=datetime.datetime.fromtimestamp(at,datetime.timezone.utc).strftime('%Y-%m-%d %H:%M');a=atr(h,at) if h else None;g,n=hours(b,at) if b else ({},{});c=atr(g,at) if g else None
    px=b.get(at-300) if b else None;few={datetime.datetime.fromtimestamp(t,datetime.timezone.utc).strftime('%d %H'):v for t,v in n.items() if v<12 and t+H<=at}
    api=None
    if at>1732000000:
        try:
            r=requests.get('https://api.gateio.ws/api/v4/futures/usdt/candlesticks',params={'contract':s,'interval':'1h','from':(at-20*H)//H*H,'to':at//H*H-H},timeout=30).json();api=atr({int(k['t']):(D(k['o']),D(k['h']),D(k['l']),D(k['c'])) for k in r},at)
        except Exception as e:api=None
    f=lambda x:None if x is None else f"{x[0]:.10f} (배정밀도 {x[1]!r}, 이어짐 {x[2]})"
    diff=[] if not(h and g) else [datetime.datetime.fromtimestamp(t,datetime.timezone.utc).strftime('%d %H') for t in g if t in h and tuple(g[t])!=tuple(h[t])]
    print('ATR3',s,z,'| 보관 1시간봉',f(a),'| 보관 5분봉 집계',f(c),'| API 1시간봉',f(api),'| Neon',told,'| 신호 종가',px and px[3],'| 5분봉이 12개보다 적은 시간',few,'| 두 자료가 다른 시간',diff[:6],flush=True)
