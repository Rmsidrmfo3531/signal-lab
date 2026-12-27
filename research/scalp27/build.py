# Gate.io public archive -> one file of 5m bars for each coin (o,h,l,c,volume in USD), hourly tables, funding
import requests,gzip,io,re,time,os,json,sys,numpy as np,pandas as pd
from concurrent.futures import ThreadPoolExecutor,ProcessPoolExecutor
G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/';W=os.environ['DATA'];T0=1609459200;COINS=json.load(open('coins.json'))
MON=[f'{y}{m:02d}' for y in range(2021,2027) for m in range(1,13)]
def fresh():
    # every process its own connections: shared ones hand one coin's file to another (seen in the first build)
    global S;S=requests.Session();S.mount('https://',requests.adapters.HTTPAdapter(pool_maxsize=96,max_retries=3))
fresh()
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
    s,ks,fs,qs=a
    with ThreadPoolExecutor(12) as e:B=[b for b in e.map(get,ks) if b];F=[b for b in e.map(get,fs) if b];R=[b for b in e.map(get,qs) if b]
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
    # the archive's own 4h bars must be the same as ours put together
    r=parse(R,6);bad=[]
    if r is not None:
        r=r[r[:,0].argsort()];g=t//48;k=np.r_[True,np.diff(g)>0];a0=np.flatnonzero(k);a1=np.r_[a0[1:],len(g)]-1;hi=np.maximum.reduceat(x[:,3],a0);lo=np.minimum.reduceat(x[:,4],a0);key=g[a0];q=((r[:,0]-T0)//14400).astype(np.int64);w=np.searchsorted(key,q);ok=(w<len(key));ok[ok]&=key[w[ok]]==q[ok];r=r[ok];w=w[ok];e=(np.abs(np.log(x[a1[w],2]/r[:,2]))>.003)|(np.abs(np.log(hi[w]/r[:,3]))>.003)|(np.abs(np.log(lo[w]/r[:,4]))>.003);bad=[int(e.sum()),len(e),[int(z) for z in np.unique(r[e,0]//2592000)[:6]]]
    f=parse(F,2);fu=[] if f is None else [[int(round(p/3600)*3600),float(r)] for p,r in f]
    json.dump(fu,open(f'{W}/f/{s}.json','w'));sp=max(m)/min(m) if len(m)>1 and min(m)>0 else 1
    return s,len(t),(int(t[0]),int(t[-1]),round(mu,8),round(float(sp),2),len(fu),bad)
if __name__=='__main__':
    os.makedirs(W+'/c',exist_ok=True);os.makedirs(W+'/f',exist_ok=True);t1=time.time();K={};FK={};RK={}
    with ThreadPoolExecutor(24) as e:
        for r in e.map(lambda m:lst(f'futures_usdt/candlesticks_5m/{m}/'),MON):
            for k in r:K.setdefault(k.split('/')[-1].rsplit('-',1)[0],[]).append(k)
        for r in e.map(lambda m:lst(f'futures_usdt/funding_applies/{m}/'),MON):
            for k in r:FK.setdefault(k.split('/')[-1].rsplit('-',1)[0],[]).append(k)
        for r in e.map(lambda m:lst(f'futures_usdt/candlesticks_4h/{m}/'),MON):
            for k in r:RK.setdefault(k.split('/')[-1].rsplit('-',1)[0],[]).append(k)
    J=[(s,K[s],FK.get(s,[]),RK.get(s,[])) for s in COINS if s in K];print('coins',len(J),'of',len(COINS),'files',sum(len(a[1])+len(a[2])+len(a[3]) for a in J),round(time.time()-t1),flush=True);info={};miss=[s for s in COINS if s not in K]
    with ProcessPoolExecutor(6,initializer=fresh) as e:
        for i,(s,n,z) in enumerate(e.map(one,J,chunksize=4)):
            if n:info[s]=z
            if i%150==0:print(i,s,n,z,round(time.time()-t1),flush=True)
    json.dump(info,open(W+'/info.json','w'));print('done',len(info),'missing',len(miss),miss[:10],round(time.time()-t1));w=sorted(((s,z[5][0],z[5][1],z[5][2]) for s,z in info.items() if z[5] and z[5][0]),key=lambda a:-a[1]/a[2]);print('4h bars that differ',sum(a[1] for a in w),'of',sum(z[5][1] for z in info.values() if z[5]),'coins',len(w),w[:40],'not checked',[s for s,z in info.items() if not z[5]][:20]);sz=sum(os.path.getsize(f'{W}/c/{a}') for a in os.listdir(W+'/c'));print('MB',round(sz/1e6))
    odd=[(s,z) for s,z in info.items() if not z[2]>0 or z[3]>1.2];print('unit not sure',len(odd),odd[:12]);print('last bar',pd.Timestamp(T0+300*max(z[1] for z in info.values()),unit='s'),'without funding',sum(z[4]==0 for z in info.values()))
