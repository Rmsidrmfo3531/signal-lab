# which days of December the archive has for a few coins, and where the bars of the built data stop
import requests,re,collections,json
G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/';S=requests.Session()
def lst(p):
    o=[];tok=None
    while 1:
        a={'list-type':'2','prefix':p,'max-keys':'1000'}
        if tok:a['continuation-token']=tok
        x=S.get(G,params=a,timeout=60).content.decode('utf-8');o+=re.findall(r'<Key>([^<]+)</Key>',x);m=re.search(r'<NextContinuationToken>([^<]+)<',x)
        if not m:return o
        tok=m[1]
for kind in('candlesticks_5m','candlesticks_1m','candlesticks_1h','trades'):
    k=lst(f'futures_usdt/{kind}/202612/');d=collections.defaultdict(set)
    for a in k:n,x=a.split('/')[-1].split('.')[0].rsplit('-',1);d[n].add(x)
    print(kind,'files',len(k),'coins',len(d));days=sorted({x for v in d.values() for x in v});print('  coins per day',{x[-4:]:sum(x in v for v in d.values()) for x in days});print('  BTC',sorted(d.get('BTC_USDT',[])),'ETH',len(d.get('ETH_USDT',[])));print('  days a coin has',collections.Counter(len(v) for v in d.values()).most_common(12))
