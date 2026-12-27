# measures from the Binance flows for the same seats and hours as feat.py; everything known at the hour
import numpy as np,os,json,time,warnings;warnings.filterwarnings('ignore')
from multiprocessing import Pool
W=os.environ['DATA'];NH=int(os.environ.get('NH',51840));START=int(os.environ.get('H0',744));S=json.load(open(W+'/segs.json'));NM=[a[0].rsplit('.',1)[0] for a in S];J=np.load(W+'/J.npy');COL='c qv n tb prem_o prem_c prem_h prem_l oi oiv tta ttp gla tkr sq stb'.split();LV=json.load(open(W+'/names.json')).index('lvol')
def cum(x):return np.r_[0,np.cumsum(np.nan_to_num(x))]
def make(g):
    f=f'{W}/b/{g}.npy'
    if not os.path.exists(f):return g,None,None
    x=np.load(f).astype(np.float64);c,qv,n,tb,po,pc,ph,pl,oi,oiv,tta,ttp,gla,tkr,sq,stb=x.T;i=np.arange(NH)+1;F={};live=np.isfinite(c)
    rs=lambda x,k:(lambda q:q[i]-q[np.maximum(i-k,0)])(cum(x));cnt=lambda x,k:rs(np.isfinite(x)*1.,k)
    def mean(x,k):q=cnt(x,k);return np.where(q>=max(1,k*.3),rs(x,k)/np.maximum(q,1),np.nan)
    def last(x,k=6):
        # the newest value of the last k hours
        o=x.copy()
        for a in range(1,k):o=np.where(np.isfinite(o),o,np.r_[np.full(a,np.nan),x[:-a]])
        return o
    def chg(x,k):return x-np.r_[np.full(k,np.nan),x[:-k]]
    for k in(1,4,24,72,168):q=rs(qv,k);F[f'tb{k}']=np.where(q>0,2*rs(tb,k)/np.maximum(q,1e-9)-1,np.nan)
    for k in(4,24,168):q=rs(sq,k);F[f'sb{k}']=np.where(q>0,2*rs(stb,k)/np.maximum(q,1e-9)-1,np.nan)
    a=np.where(rs(sq,24)>0,np.log(rs(sq,24)+1)-np.log(rs(qv,24)+1),np.nan);b=np.where(rs(sq,168)>0,np.log(rs(sq,168)+1)-np.log(rs(qv,168)+1),np.nan);F['ss24']=a;F['ss168']=b;F['ssd']=a-b
    a=np.log(rs(qv,24)+1)-np.log(rs(n,24)+1);b=np.log(rs(qv,168)+1)-np.log(rs(n,168)+1);F['ats24']=a;F['atsd']=a-b;F['atsd4']=np.log(rs(qv,4)+1)-np.log(rs(n,4)+1)-b;F['bvol']=np.log(rs(qv,24)+1)
    p=last(pc);F['pr']=p
    for k in(4,24,72,168):F[f'pr{k}']=mean(pc,k)
    F['prd4']=p-F['pr24'];F['prd24']=F['pr24']-F['pr168']
    o=np.log(np.where(oi>0,oi,np.nan));ol=last(o);ov=last(np.log(np.where(oiv>0,oiv,np.nan)))
    for k in(1,4,24,72,168):F[f'oi{k}']=chg(ol,k)
    F['oivol']=ov-np.log(rs(qv,24)+1);F['oimean']=ov-mean(np.log(np.where(oiv>0,oiv,np.nan)),720)
    for nm,z in(('ta',tta),('tp',ttp),('gl',gla)):
        z=last(np.log(np.where(z>0,z,np.nan)));F[nm]=z
        for k in(4,24,72,168):F[f'{nm}{k}']=chg(z,k)
        F[nm+'m']=z-mean(z,720)
    F['tpgl']=F['tp']-F['gl']
    for k in(4,24,72):F[f'tk{k}']=mean(tkr,k)
    M=np.stack([np.where(live,v,np.nan) for v in F.values()],1).astype(np.float32);m=np.argwhere(np.isin(J,[q for q,a in enumerate(NM) if a==g]));return list(F),m,M[m[:,0]+START-1]
if __name__=='__main__':
    t0=time.time();T,K=J.shape;gs=sorted(set(NM));names=make('BTC_USDT')[0];nf=len(names);X=np.lib.format.open_memmap(W+'/X2.npy','w+',np.float32,(T,K,nf));X[:]=np.nan
    with Pool(4) as p:
        for _,m,x in p.imap_unordered(make,gs,chunksize=2):
            if m is not None and len(m):X[m[:,0],m[:,1]]=x
    i=names.index('bvol');L=np.load(W+'/X.npy',mmap_mode='r');names2=names+['gb'];json.dump(names2,open(W+'/names2.json','w'));Q=np.lib.format.open_memmap(W+'/Q2.npy','w+',np.uint8,(T,K,nf+1));Y=np.lib.format.open_memmap(W+'/X2b.npy','w+',np.float32,(T,K,nf+1))
    for a in range(0,T,1500):
        x=np.array(X[a:a+1500]);x=np.concatenate([x,(np.array(L[a:a+1500,:,LV])-x[:,:,i])[:,:,None]],2);Y[a:a+1500]=x;x=x.transpose(0,2,1);bad=~np.isfinite(x);x[bad]=np.inf;r=np.argsort(np.argsort(x,2,kind='stable'),2).astype(np.float32);c=(~bad).sum(2)[:,:,None];Q[a:a+1500]=np.where(bad,255,np.round((r+.5)/np.maximum(c,1)*250)).astype(np.uint8).transpose(0,2,1)
    Q.flush();Y.flush();del X;os.replace(W+'/X2b.npy',W+'/X2.npy');print('flow measures',nf+1,round(time.time()-t0));z=np.load(W+'/X2.npy',mmap_mode='r');ok=J>=0
    for y in range(2021,2027):
        w=np.arange(T)+START;w=np.flatnonzero((w>=(np.datetime64(f'{y}-01-01')-np.datetime64('2021-01-01')).astype(int)*24)&(w<(np.datetime64(f'{y+1}-01-01')-np.datetime64('2021-01-01')).astype(int)*24))[::37]
        if len(w):print(y,'seats with',{n:round(float(np.isfinite(z[w,:,names2.index(n)][ok[w]]).mean()),2) for n in('tb24','sb24','pr24','oi24','gl','tk24')})
