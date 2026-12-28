# the five-minute bars of the archive against those of Gate's public candle list, column by column, for a few coins: 11-25 ~ 11-30 (monthly file) and 12-12 ~ 12-26 (daily files)
import requests,gzip,io,numpy as np,collections
G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/futures_usdt/candlesticks_5m/';A='https://api.gateio.ws/api/v4/futures/usdt/';S=requests.Session()
def arch(u):
    r=S.get(G+u,timeout=60)
    if r.status_code!=200:return np.zeros((0,6))
    t=gzip.decompress(r.content).decode().strip();return np.array([[float(v) for v in l.split(',')[:6]] for l in t.split('\n') if l and l[0].isdigit()])
def api(s,a,b):
    o=[]
    for t in range(a,b,1500*300):o+=S.get(A+'candlesticks',params={'contract':s,'interval':'5m','from':t,'to':min(t+1499*300,b-300)},timeout=30).json()
    return np.array([[float(q['t']),float(q['v']),float(q['c']),float(q['h']),float(q['l']),float(q['o'])] for q in o])
N25=1795564800;DEC=1796083200;D12=DEC+11*86400;END=DEC+26*86400
for s in('BTC_USDT','ETH_USDT','TAKE_USDT','PIEVERSE_USDT','BTW_USDT','PAPER_USDT','GALA_USDT','ONDO_USDT','EDEN_USDT'):
    m=arch(f'202611/{s}-202611.csv.gz');m=m[m[:,0]>=N25] if len(m) else m;d=[arch(f'202612/{s}-202612{k:02d}.csv.gz') for k in range(12,27)];print(s,'rows in the daily files',[len(x) for x in d],'first line of 12-13',d[1][0].tolist() if len(d[1]) else None)
    for n,x,y in(('11-25~30',m,api(s,N25,DEC)),('12-12~26',np.concatenate(d),api(s,D12,END))):
        if not len(x) or not len(y):print('   ',n,'nothing',len(x),len(y));continue
        t,i,j=np.intersect1d(x[:,0],y[:,0],return_indices=True);a,b=x[i],y[j];e=np.abs(np.log(a[:,2:6]/b[:,2:6]));print('   ',n,'archive',len(x),'api',len(y),'both',len(t),'share of bars that differ c h l o',np.round((e>1e-9).mean(0),4).tolist(),'over 0.1 %',np.round((e>1e-3).mean(0),4).tolist(),'largest',np.round(e.max(0),4).tolist(),'volume differs',round(float((np.abs(a[:,1]-b[:,1])>1e-9*np.maximum(b[:,1],1)).mean()),4))
        k=np.flatnonzero((e>1e-3).any(1))[:3]
        for q in k:print('        ',int(t[q]),'archive v c h l o',a[q,1:].tolist(),'| api',b[q,1:].tolist())
        only=np.setdiff1d(y[:,0],x[:,0]);z=y[np.isin(y[:,0],only)];print('         bars only in the api',len(only),'with trade',int((z[:,1]>0).sum()) if len(z) else 0,'by hour of the day',collections.Counter(((only%86400)//3600).astype(int).tolist()).most_common(24)[:24])
