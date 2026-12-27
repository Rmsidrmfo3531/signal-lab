import numpy as np,os,re,requests,collections
W=os.environ['DATA'];T0=1609459200;G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/'
D=lambda i:str(np.datetime64('2021-01-01T00:00')+np.timedelta64(int(i)*5,'m'))
for s in('BTC_USDT','ETH_USDT','SOL_USDT','DOGE_USDT','KDA_USDT','1INCH_USDT'):
    t=np.load(f'{W}/c/{s}.npz')['t'];g=np.flatnonzero(np.diff(t)>12);print(s,len(t),D(t[0]),D(t[-1]),'gaps over 1h',len(g),[(D(t[a]),D(t[a+1])) for a in g[np.argsort(-np.diff(t)[g])][:12]])
c=collections.Counter()
for a in os.listdir(W+'/c'):
    t=np.load(f'{W}/c/{a}')['t'];g=np.flatnonzero(np.diff(t)>=288)
    for q in g:c[D(t[q])[:7]+'>'+D(t[q+1])[:7]]+=1
print(c.most_common(40))
for m in('202106','202107','202108','202201','202305'):
    x=requests.get(G,params={'list-type':'2','prefix':f'futures_usdt/candlesticks_5m/{m}/','max-keys':'1000'}).text;k=re.findall(r'<Key>([^<]+)</Key>',x);print(m,len(k),k[:2],[a for a in k if 'BTC_USDT' in a][:40])
x=requests.get(G,params={'list-type':'2','prefix':'futures_usdt/202107/','max-keys':'20'}).text;print(re.findall(r'<Key>([^<]+)</Key>',x)[:20])
