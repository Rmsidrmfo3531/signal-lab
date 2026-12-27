# Binance's public files for every symbol that could be the same coin as one of Gate's (flow.py of the study kept only the best fit): the same
# sixteen columns by the hour, and December from the daily files, because a month's file comes out when it is over.
import os,sys,json,time
sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),'../scalp27'))
import flow
from flow import *
NH=52464;OUT=os.environ['DATA']+'/sym'
def lst(p,delim=None):
    # as in flow.py, but names that are not in Latin letters are read as they are written (a connection of its own for every call)
    o=[];mk=None;_s=requests.Session()
    while 1:
        a={'prefix':p,'max-keys':'1000'}
        if delim:a['delimiter']=delim
        if mk:a['marker']=mk
        for z in range(6):
            try:x=_s.get(B,params=a,timeout=60).content.decode('utf-8');break
            except Exception:time.sleep(1+z)
        ks=re.findall(r'<Prefix>([^<]+)</Prefix>',x)[1:] if delim else [k for k in re.findall(r'<Key>([^<]+)</Key>',x) if k.endswith('.zip')];o+=ks;m=re.search(r'<NextMarker>([^<]+)<',x)
        if '<IsTruncated>true' not in x:return o
        mk=m[1] if m else (re.findall(r'<Key>([^<]+)</Key>',x) or ks)[-1]
def put(x,ks,cols,at,need=5):
    for d in asyncio.run(many(ks)):
        r=None if d is None else rows(d)
        if r is None or r.shape[1]<need:continue
        v=r.iloc[:,cols].apply(pd.to_numeric,errors='coerce').values;t=np.where(v[:,0]>1e14,v[:,0]/1e6,v[:,0]/1000);h=((t-T0)//3600);m=(h>=0)&(h<NH);x[np.ix_(h[m].astype(int),at)]=v[m,1:]
def sym(s):
    x=np.full((NH,len(COL)),np.nan,np.float32);D='data/futures/um/daily/';M='data/futures/um/monthly/';day='2026-12'
    put(x,lst(f'{M}klines/{s}/1h/')+lst(f'{D}klines/{s}/1h/{s}-1h-{day}'),[0,4,7,8,10],[0,1,2,3],need=11)
    if np.isfinite(x[:,0]).sum()<24:return s,0,0
    put(x,lst(f'{M}premiumIndexKlines/{s}/1h/')+lst(f'{D}premiumIndexKlines/{s}/1h/{s}-1h-{day}'),[0,1,4,2,3],[4,5,6,7])
    b=re.sub(r'^(1000000|10000|1000|1M)(?=[A-Z])','',s);put(x,lst(f'data/spot/monthly/klines/{b}/1h/')+lst(f'data/spot/daily/klines/{b}/1h/{b}-1h-{day}'),[0,7,10],[14,15],need=11)
    ks=[k for k in lst(f'{D}metrics/{s}/') if '2021-'<k[-14:-4]<'2026-12-27'];nd=len(ks)
    for u in range(0,nd,400):
        for d in asyncio.run(many(ks[u:u+400],100)):
            r=None if d is None else rows(d)
            if r is None or 'sum_open_interest' not in r:continue
            t=(pd.to_datetime(r['create_time']).values.astype('datetime64[s]').astype(np.int64)-T0);v=r[['sum_open_interest','sum_open_interest_value','count_toptrader_long_short_ratio','sum_toptrader_long_short_ratio','count_long_short_ratio','sum_taker_long_short_vol_ratio']].apply(pd.to_numeric,errors='coerce').values
            o=np.argsort(t);t=t[o];v=v[o];h=(t+299)//3600;l=np.flatnonzero(np.r_[np.diff(h)>0,True]);k=h[l].astype(int);m=(k>=0)&(k<NH);x[k[m],8:13]=v[l][m,:5];z=np.log(np.clip(v[:,5],1e-3,1e3));f=np.r_[0,l[:-1]+1];mm=np.add.reduceat(np.nan_to_num(z),f)/np.diff(np.r_[f,len(z)]);x[k[m],13]=mm[m]
    np.savez_compressed(f'{OUT}/{s}.npz',x=x);return s,int(np.isfinite(x[:,0]).sum()),nd
if __name__=='__main__':
    t0=time.time();os.makedirs(OUT,exist_ok=True);names=json.load(open(sys.argv[1]))['B']
    sy=[p.split('/')[-2] for p in lst('data/futures/um/monthly/klines/','/')]+[p.split('/')[-2] for p in lst('data/futures/um/daily/klines/','/')];sy=sorted({s for s in sy if s.endswith('USDT') and '_' not in s});print('Binance symbols',len(sy),round(time.time()-t0),flush=True);by={}
    for s in sy:
        for b in {base(s),re.sub(r'\d+$','',base(s))}:by.setdefault(b,[]).append(s)
    al={'MEMECOIN':['MEMEUSDT'],'BEAMX':['BEAMXUSDT'],'NEIROCTO':['NEIROUSDT'],'BROCCOLI':[s for s in sy if s.startswith('BROCCOLI')],'LUNA':['LUNA2USDT','LUNAUSDT'],'TSTBSC':['TSTUSDT'],'RNDR':['RNDRUSDT'],'DODO':['DODOXUSDT','DODOUSDT'],'XBT':[]}
    cand={g:sorted(set(by.get(g[:-5],[])+al.get(g[:-5],[]))) for g in names};cand={g:v for g,v in cand.items() if v};json.dump(cand,open(OUT+'/cand.json','w'),ensure_ascii=False);todo=sorted({s for v in cand.values() for s in v});print('coins with a candidate',len(cand),'of',len(names),'symbols',len(todo),flush=True);nd=0
    with Pool(int(os.environ.get('PR',8))) as p:
        for i,(s,n,d) in enumerate(p.imap_unordered(sym,todo,chunksize=1)):
            nd+=d
            if i%60==0:print(i,s,n,d,'day files',nd,round(time.time()-t0),flush=True)
    z=np.load(f'{OUT}/ETHUSDT.npz')['x'];print('day files',nd,round(time.time()-t0),'ETH in December, share of hours with a value',dict(zip(COL,np.round(np.isfinite(z[51840:]).mean(0),2).tolist())),'in November',dict(zip(COL,np.round(np.isfinite(z[51120:51840]).mean(0),2).tolist())))
