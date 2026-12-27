# Gate.io public archive -> one file of 5m bars for each coin (o,h,l,c,volume in USD), hourly tables, funding
import requests,gzip,io,re,time,os,json,sys,numpy as np,pandas as pd
from concurrent.futures import ThreadPoolExecutor,ProcessPoolExecutor
G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/';W=os.environ['DATA'];T0=1609459200;COINS=json.load(open('coins.json'))
MON=[f'{y}{m:02d}' for y in range(2021,2027) for m in range(1,13)]
S=requests.Session();S.mount('https://',requests.adapters.HTTPAdapter(pool_maxsize=96,max_retries=3))
def lst(p):
    o=[];tok=None
    while 1:
        a={'list-type':'2','prefix':p,'max-keys':'1000'}
        if tok:a['continuation-token']=tok
        x=S.get(G,params=a,timeout=60).text;o+=re.findall(r'<Key>([^<]+\.csv\.gz)</Key>',x);m=re.search(r'<NextContinuationToken>([^<]+)<',x)
        if not m:return o
        tok=m[1]
def get(k):
    for a in range(6):
        try:
            r=S.get(G+k,timeout=60)
            if r.status_code==200:return r.content
            if r.status_code in(403,404):return None
        except Exception:pass
        time.sleep(.4*(a+1))
    return None
def parse(bs,c):
    o=[]
    for b in bs:
        try:x=np.array(pd.read_csv(io.BytesIO(gzip.decompress(b)),header=None,dtype=np.float64))
        except Exception:continue
        if len(x) and x.shape[1]>=c:o.append(x[:,:c])
    return np.vstack(o) if o else None
def one(a):
    s,ks,fs=a
    with ThreadPoolExecutor(12) as e:B=[b for b in e.map(get,ks) if b];F=[b for b in e.map(get,fs) if b]
    x=parse(B,6)
    if x is None:return s,0,None
    t=((x[:,0]-T0)//300).astype(np.int64);ok=(x[:,0]%300==0)&(t>=0)&(x[:,2:6]>0).all(1);x=x[ok];t,i=np.unique(t[ok],return_index=True);x=x[i]
    # contracts -> USD: from the traded sums of a few 4h bars known for the coin
    m=[]
    for at,usd in COINS[s]:
        a0=(at-T0)//300;q=(t>=a0)&(t<a0+48);z=(x[q,1]*x[q][:,2:6].mean(1)).sum()
        if z>0:m.append(usd/z)
    mu=float(np.median(m)) if m else np.nan;v=x[:,1]*x[:,2]*mu
    np.savez(f'{W}/c/{s}.npz',t=t.astype(np.int32),x=np.stack([x[:,5],x[:,3],x[:,4],x[:,2],v],1).astype(np.float32))
    f=parse(F,2);fu=[] if f is None else [[int(round(p/3600)*3600),float(r)] for p,r in f]
    json.dump(fu,open(f'{W}/f/{s}.json','w'));sp=max(m)/min(m) if len(m)>1 and min(m)>0 else 1
    return s,len(t),(int(t[0]),int(t[-1]),round(mu,8),round(sp,2),len(fu))
if __name__=='__main__':
    os.makedirs(W+'/c',exist_ok=True);os.makedirs(W+'/f',exist_ok=True);t1=time.time();K={};FK={}
    with ThreadPoolExecutor(24) as e:
        for r in e.map(lambda m:lst(f'futures_usdt/candlesticks_5m/{m}/'),MON):
            for k in r:K.setdefault(k.split('/')[-1].rsplit('-',1)[0],[]).append(k)
        for r in e.map(lambda m:lst(f'futures_usdt/funding_applies/{m}/'),MON):
            for k in r:FK.setdefault(k.split('/')[-1].rsplit('-',1)[0],[]).append(k)
    J=[(s,K[s],FK.get(s,[])) for s in COINS if s in K];print('coins',len(J),'of',len(COINS),'files',sum(len(a[1])+len(a[2]) for a in J),round(time.time()-t1),flush=True);info={};miss=[s for s in COINS if s not in K]
    with ProcessPoolExecutor(6) as e:
        for i,(s,n,z) in enumerate(e.map(one,J,chunksize=4)):
            if n:info[s]=z
            if i%150==0:print(i,s,n,z,round(time.time()-t1),flush=True)
    json.dump(info,open(W+'/info.json','w'));print('done',len(info),'missing',len(miss),miss[:10],round(time.time()-t1));sz=sum(os.path.getsize(f'{W}/c/{a}') for a in os.listdir(W+'/c'));print('MB',round(sz/1e6))
    odd=[(s,z) for s,z in info.items() if not z[2]>0 or z[3]>1.2];print('unit not sure',len(odd),odd[:12]);print('last bar',pd.Timestamp(T0+300*max(z[1] for z in info.values()),unit='s'),'without funding',sum(z[4]==0 for z in info.values()))
