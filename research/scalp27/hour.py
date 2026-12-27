# 5m bars of each coin -> gap-free 5m array per listing (d/), hourly sums (h/), and who the 150 most traded coins were at every hour
import numpy as np,os,json,time,sys,warnings;warnings.filterwarnings('ignore')
from multiprocessing import Pool
W=os.environ['DATA'];NH=int(os.environ.get('NH',51840));N5=NH*12;TOP=150;START=int(os.environ.get('H0',744));T0=1609459200
COL='O H L C V RV UP SV MX MN AB CV VW R15 R30 R5 V15 NT RL'.split()
def one(s):
    z=np.load(f'{W}/c/{s}.npz');t=z['t'].astype(np.int64);x=z['x'];m=t<N5;t=t[m];x=x[m];out=[]
    if len(t)<864:return out
    g=np.flatnonzero(np.diff(t)>=864)+1
    for q,(a,b) in enumerate(zip(np.r_[0,g],np.r_[g,len(t)])):
        if b-a<864:continue
        tt=t[a:b];xx=x[a:b];h0=int(tt[0]//12);h1=int(tt[-1]//12+1);n=(h1-h0)*12;ix=np.full(n,-1);ix[tt-h0*12]=np.arange(len(tt));has=ix>=0;la=np.maximum.accumulate(ix)
        c=np.where(la>=0,xx[np.maximum(la,0),3],xx[0,0]).astype(np.float64);o=np.where(has,xx[ix,0],c);hi=np.where(has,xx[ix,1],c);lo=np.where(has,xx[ix,2],c);v=np.where(has,xx[ix,4],0.).astype(np.float64)
        hi=np.maximum(hi,np.maximum(o,c));lo=np.minimum(lo,np.minimum(o,c));np.save(f'{W}/d/{s}.{q}.npy',np.stack([o,hi,lo,c,v],1).astype(np.float32))
        lc=np.log(c);r=np.diff(lc,prepend=np.log(float(o[0])));jp=np.flatnonzero(np.abs(r)>.9);R=lambda y:y.reshape(-1,12);rl=np.r_[0,r[1:]*r[:-1]];rg=hi-lo;clv=np.where(rg>0,((c-lo)-(hi-c))/np.where(rg>0,rg,1),0)
        H=np.stack([R(o)[:,0],R(hi).max(1),R(lo).min(1),R(c)[:,11],R(v).sum(1),R(r*r).sum(1),R(np.where(r>0,r*r,0)).sum(1),R(v*np.sign(r)).sum(1),R(r).max(1),R(r).min(1),R(np.abs(r)).sum(1),R(v*clv).sum(1),R(v*(hi+lo+c)/3).sum(1),R(r)[:,9:].sum(1),R(r)[:,6:].sum(1),R(r)[:,11],R(v)[:,9:].sum(1),R((v>0)*1.).sum(1),R(rl).sum(1)],1)
        np.save(f'{W}/h/{s}.{q}.npy',H.astype(np.float64));out.append((f'{s}.{q}',h0,h1,[[int(h0*12+a),round(float(np.exp(r[a])),4),round(float(v[max(a-12,0):a+12].sum()))] for a in jp]))
    return out
if __name__=='__main__':
    t0=time.time();[os.makedirs(W+'/'+a,exist_ok=True) for a in 'dh'];names=sorted(a[:-4] for a in os.listdir(W+'/c'))
    with Pool(4) as p:S=[a for r in p.imap_unordered(one,names,chunksize=4) for a in r]
    JP=[(a[0],b) for a in S for b in a[3]];S=[a[:3] for a in S];S.sort(key=lambda a:(a[0].split('.')[0]!='BTC_USDT',a[0],a[1]));json.dump(S,open(W+'/segs.json','w'));n=len(S);print('listings',n,'coins',len({a[0].split('.')[0] for a in S}),round(time.time()-t0),flush=True);print('5m jumps over x2.46:',len(JP),[(a,str(np.datetime64('2021-01-01T00:00')+np.timedelta64(b[0]*5,'m')),b[1],b[2]) for a,b in JP][:80])
    # traded money a day over the last 7 days, at least 3 days old
    D=np.full((NH+1,n),-1,np.float32)
    for i,(s,a,b) in enumerate(S):
        v=np.load(f'{W}/h/{s}.npy',mmap_mode='r')[:,4].astype(np.float64);c=np.r_[0,np.cumsum(v)];e=np.arange(72,b-a+1);w=np.minimum(e,168);x=(c[e]-c[e-w])/w*24;live=(c[e]-c[e-24])>0;D[a+e,i]=np.where((x>=1e6)&live,x,-1)
    J=np.full((NH+1-START,TOP),-1,np.int16)
    for i in range(START,NH+1):
        d=D[i];q=np.argpartition(-d,TOP)[:TOP] if n>TOP else np.arange(n);q=q[np.argsort(-d[q],kind='stable')];q=q[d[q]>0];J[i-START,:len(q)]=q
    np.save(W+'/J.npy',J);np.save(W+'/V7.npy',np.where(J>=0,np.take_along_axis(D[START:],np.maximum(J,0).astype(np.int64),1),np.nan).astype(np.float32));c=(J>=0).sum(1);yr=(np.arange(START,NH+1)*3600+T0)
    import pandas as pd
    y=pd.to_datetime(yr,unit='s').year;print('seats filled by year',{int(a):round(float(c[y==a].mean()),1) for a in np.unique(y)},'hours',len(J),round(time.time()-t0))
