# what can be read from here: Gate's public contract list and prices, the archives of December, one-minute bars and trades (nothing private, no orders)
import requests,json,collections,re,time
S=requests.Session();G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/';A='https://api.gateio.ws/api/v4/futures/usdt/'
def lst(p,n=99999):
    o=[];tok=None
    while 1:
        a={'list-type':'2','prefix':p,'max-keys':'1000'}
        if tok:a['continuation-token']=tok
        x=S.get(G,params=a,timeout=60).text;o+=re.findall(r'<Key>([^<]+)</Key><LastModified>([^<]+)</LastModified>.*?<Size>(\d+)</Size>',x);m=re.search(r'<NextContinuationToken>([^<]+)<',x)
        if not m or len(o)>=n:return o
        tok=m[1]
try:
    r=S.get(A+'contracts',timeout=30);print('Gate API',r.status_code,len(r.content));C=r.json();print('fields',sorted(C[0]));print('contract_type',collections.Counter(c.get('contract_type') for c in C),'status',collections.Counter(c.get('status') for c in C),'delisting',sum(bool(c.get('in_delisting')) for c in C))
    T={t['contract']:t for t in S.get(A+'tickers',timeout=30).json()};V=lambda n:float(T.get(n,{}).get('volume_24h_quote') or 0);top=sorted(C,key=lambda c:-V(c['name']))[:100];print('top 100 types',collections.Counter(c.get('contract_type') for c in top));print('top 100 not plain coins',[(c['name'],c.get('contract_type')) for c in top if c.get('contract_type')])
    print('plain in top 100 with age in days',[(c['name'],round((time.time()-c.get('launch_time',c.get('create_time',0)))/86400)) for c in top if not c.get('contract_type')])
    json.dump([{k:c.get(k) for k in('name','contract_type','quanto_multiplier','create_time','launch_time','status','in_delisting','leverage_max','funding_interval','order_price_deviate','type','enable_decimal','market_order_slip_ratio')}|{'v':V(c['name'])} for c in C],open('/tmp/contracts.json','w'));print('CONTRACTS',json.dumps([[c['name'],c.get('contract_type') or '',c['quanto_multiplier'],c.get('launch_time',c.get('create_time')),round(V(c['name']))] for c in C],separators=(',',':')))
    for n in('ALPACA_USDT','TONCOIN_USDT','ZKOLD_USDT','TRUMPOLD_USDT','U_USDT','CVX_USDT','DIA_USDT','USTC_USDT','FRAX_USDT','SNAP_USDT','XAU_USDT','SKHYNIX_USDT','BTC_USDT'):r=S.get(A+'contracts/'+n,timeout=30);print(n,r.status_code,r.text[:700])
except Exception as e:print('Gate API not readable',repr(e)[:300])
for p in('futures_usdt/candlesticks_5m/202612/','futures_usdt/candlesticks_1m/202612/','futures_usdt/candlesticks_1m/202504/','futures_usdt/funding_applies/202612/'):o=lst(p);print(p,len(o),o[:1],o[-1:],sum(int(a[2]) for a in o)//10**6,'MB')
print([d for d in re.findall(r'<Prefix>([^<]+)</Prefix>',S.get(G,params={'list-type':'2','prefix':'futures_usdt/','delimiter':'/'},timeout=60).text)])
for k in('trades','deals','orderbooks','mark_prices','index_prices','candlesticks_1s','candlesticks_10s'):o=lst(f'futures_usdt/{k}/202504/ALPACA',20);print(k,o[:5])
B='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision'
for p in('data/futures/um/daily/klines/ETHUSDT/1h/ETHUSDT-1h-2026-12','data/futures/um/daily/premiumIndexKlines/ETHUSDT/1h/ETHUSDT-1h-2026-12','data/spot/daily/klines/ETHUSDT/1h/ETHUSDT-1h-2026-12','data/futures/um/daily/metrics/ETHUSDT/ETHUSDT-metrics-2026-12','data/futures/um/monthly/klines/ETHUSDT/1h/ETHUSDT-1h-2026-1'):
    x=S.get(B,params={'prefix':p,'max-keys':'1000'},timeout=60).text;k=[a for a in re.findall(r'<Key>([^<]+)</Key>',x) if a.endswith('.zip')];print(p,len(k),k[-1:])
