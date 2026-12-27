# Binance USDT perpetuals, public archive: traded money, taker buys, number of trades, premium to the index (hourly) and open interest /
# long-short ratios (5m files, kept at the full hour) for every coin of the study. One array per Gate coin: hours x columns.
import asyncio,aiohttp,io,re,zipfile,time,os,json,sys,numpy as np,pandas as pd,requests
from multiprocessing import Pool
B='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision';W=os.environ['DATA'];O=W+'/b';T0=1609459200;NH=51840
COL='c qv n tb prem_o prem_c prem_h prem_l oi oiv tta ttp gla tkr sq stb'.split()
def lst(p,delim=None):
    o=[];mk=None;S=requests.Session()
    while 1:
        a={'prefix':p,'max-keys':'1000'}
        if delim:a['delimiter']=delim
        if mk:a['marker']=mk
        for z in range(5):
            try:x=S.get(B,params=a,timeout=60).text;break
            except Exception:time.sleep(1)
        ks=re.findall(r'<Prefix>([^<]+)</Prefix>',x)[1:] if delim else [k for k in re.findall(r'<Key>([^<]+)</Key>',x) if k.endswith('.zip')];o+=ks
        m=re.search(r'<NextMarker>([^<]+)<',x)
        if '<IsTruncated>true' not in x:return o
        mk=m[1] if m else (re.findall(r'<Key>([^<]+)</Key>',x) or ks)[-1]
async def one(s,k):
    for a in range(5):
        try:
            async with s.get(B+'/'+k) as r:
                if r.status==200:return await r.read()
                if r.status==404:return None
        except Exception:pass
        await asyncio.sleep(.3*(a+1))
    return None
async def many(ks,c=60):
    async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=c),timeout=aiohttp.ClientTimeout(total=90)) as s:return await asyncio.gather(*[one(s,k) for k in ks])
def rows(b):
    try:
        z=zipfile.ZipFile(io.BytesIO(b));t=z.read(z.namelist()[0]);return pd.read_csv(io.BytesIO(t),header=0 if t[:1].isalpha() else None)
    except Exception:return None
def base(s):s=re.sub(r'USDT$','',s);return re.sub(r'^(1000000|10000|1000|1M)(?=[A-Z])','',s)
def coin(a):
    g,syms,do=a;best=None
    for s in syms:
        x=np.full((NH,len(COL)),np.nan,np.float32);ks=lst(f'data/futures/um/monthly/klines/{s}/1h/')
        for d in asyncio.run(many(ks)):
            r=None if d is None else rows(d)
            if r is None or r.shape[1]<11:continue
            v=r.iloc[:,[0,4,7,8,10]].apply(pd.to_numeric,errors='coerce').values;h=((v[:,0]/1000-T0)//3600);m=(h>=0)&(h<NH);x[h[m].astype(int),0:4]=v[m,1:]
        if np.isfinite(x[:,0]).sum()<100:continue
        q=0.
        if g is not None:
            try:
                H=np.load(f'{W}/bh/{g}.npy');u=np.diff(np.log(x[:,0]));w=np.diff(np.log(H));m=np.isfinite(u)&np.isfinite(w);q=np.corrcoef(np.clip(u[m],-.2,.2),np.clip(w[m],-.2,.2))[0,1] if m.sum()>100 else 0
            except Exception as e:q=0
        if best is None or q>best[0]:best=(q,s,x)
    if best is None:return g,None,0,0
    q,s,x=best
    if q<.8:return g,s,round(float(q),2),0
    ks=lst(f'data/futures/um/monthly/premiumIndexKlines/{s}/1h/')
    for d in asyncio.run(many(ks)):
        r=None if d is None else rows(d)
        if r is None or r.shape[1]<5:continue
        v=r.iloc[:,[0,1,4,2,3]].apply(pd.to_numeric,errors='coerce').values;h=((v[:,0]/1000-T0)//3600);m=(h>=0)&(h<NH);x[h[m].astype(int),4:8]=v[m,1:]
    # the same coin on the spot market
    b=re.sub(r'^(1000000|10000|1000|1M)(?=[A-Z])','',s)
    for d in asyncio.run(many(lst(f'data/spot/monthly/klines/{b}/1h/'))):
        r=None if d is None else rows(d)
        if r is None or r.shape[1]<11:continue
        v=r.iloc[:,[0,7,10]].apply(pd.to_numeric,errors='coerce').values;t=np.where(v[:,0]>1e14,v[:,0]/1e6,v[:,0]/1000);h=((t-T0)//3600);m=(h>=0)&(h<NH);x[h[m].astype(int),14:16]=v[m,1:]
    nd=0
    if do:
        ks=lst(f'data/futures/um/daily/metrics/{s}/');ks=[k for k in ks if '2021-'<k[-14:-4]<'2026-12-01'];nd=len(ks)
        for u in range(0,nd,400):
            for d in asyncio.run(many(ks[u:u+400],100)):
                r=None if d is None else rows(d)
                if r is None or 'sum_open_interest' not in r:continue
                t=(pd.to_datetime(r['create_time']).values.astype('datetime64[s]').astype(np.int64)-T0);v=r[['sum_open_interest','sum_open_interest_value','count_toptrader_long_short_ratio','sum_toptrader_long_short_ratio','count_long_short_ratio','sum_taker_long_short_vol_ratio']].apply(pd.to_numeric,errors='coerce').values
                # row h holds what was out five minutes before the end of hour h
                o=np.argsort(t);t=t[o];v=v[o];h=(t+299)//3600;l=np.flatnonzero(np.r_[np.diff(h)>0,True]);k=h[l].astype(int);m=(k>=0)&(k<NH);x[k[m],8:13]=v[l][m,:5];z=np.log(np.clip(v[:,5],1e-3,1e3));f=np.r_[0,l[:-1]+1];mm=np.add.reduceat(np.nan_to_num(z),f)/np.diff(np.r_[f,len(z)]);x[k[m],13]=mm[m]
    np.save(f'{O}/{g}.npy',x);return g,s,round(float(q),3),nd
if __name__=='__main__':
    t0=time.time();os.makedirs(O,exist_ok=True);os.makedirs(W+'/bh',exist_ok=True);S=json.load(open(W+'/segs.json'))
    for s,h0,h1 in S:
        g=s.rsplit('.',1)[0];f=f'{W}/bh/{g}.npy';x=np.load(f) if os.path.exists(f) else np.full(NH,np.nan);d=np.load(f'{W}/d/{s}.npy',mmap_mode='r');x[h0:h1]=np.asarray(d[11::12,3],np.float64);np.save(f,x)
    sy=[p.split('/')[-2] for p in lst('data/futures/um/monthly/klines/','/')];sy=[s for s in sy if s.endswith('USDT') and '_' not in s];print('Binance symbols',len(sy),round(time.time()-t0),flush=True)
    by={}
    for s in sy:
        for b in {base(s),re.sub(r'\d+$','',base(s))}:by.setdefault(b,[]).append(s)
    al={'MEMECOIN':['MEMEUSDT'],'BEAMX':['BEAMXUSDT'],'NEIROCTO':['NEIROUSDT'],'BROCCOLI':[s for s in sy if s.startswith('BROCCOLI')],'LUNA':['LUNA2USDT','LUNAUSDT'],'TSTBSC':['TSTUSDT'],'RNDR':['RNDRUSDT'],'DODO':['DODOXUSDT','DODOUSDT'],'XBT':[]}
    names=sorted({s[0].rsplit('.',1)[0] for s in S});J=[(g,sorted(set(by.get(g[:-5],[])+al.get(g[:-5],[]))),1) for g in names];J=[a for a in J if a[1]];print('coins with a candidate',len(J),'of',len(names),flush=True);M={};nd=0
    with Pool(int(os.environ.get('PR',8))) as p:
        for i,(g,s,q,d) in enumerate(p.imap_unordered(coin,J,chunksize=1)):
            nd+=d
            if s:M[g]=[s,q,d]
            if i%60==0:print(i,g,s,q,d,'day files',nd,round(time.time()-t0),flush=True)
    json.dump(M,open(O+'/map.json','w'));ok={g:v for g,v in M.items() if v[1]>=.8};print('matched',len(ok),'refused',[(g,v) for g,v in M.items() if v[1]<.8][:60]);print('named differently',[(g,v[0]) for g,v in ok.items() if v[0]!=g.replace('_','')][:60]);print('day files',nd,round(time.time()-t0))
    n=[(g,np.isfinite(np.load(f'{O}/{g}.npy')).mean(0)) for g in list(ok)[:3]];print([(g,dict(zip(COL,np.round(a,2).tolist()))) for g,a in n])
