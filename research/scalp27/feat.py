# measures of each seat (coin of the 150 most traded) at every full hour, from its own hourly sums up to that hour; and what came after
import numpy as np,os,json,time,sys,warnings;warnings.filterwarnings('ignore')
import pandas as pd,bottleneck as bn
from multiprocessing import Pool
W=os.environ['DATA'];NH=int(os.environ.get('NH',51840));START=int(os.environ.get('H0',744));T0=1609459200;S=json.load(open(W+'/segs.json'));HZ=(1,2,4,8,12,24,48,72)
B=np.load(f'{W}/h/{S[0][0]}.npy');BH=S[0][1]
def lagd(x,k):y=np.full(len(x),np.nan);y[k:]=x[k:]-x[:-k] if k<len(x) else np.nan;return y
def make(i):
    s,h0,h1=S[i];H=np.load(f'{W}/h/{s}.npy');n=len(H);O,Hi,L,C,V,RV,UP,SV,MX,MN,AB,CV,VW,R15,R30,R5,V15,NT,RL=H.T;lc=np.log(C);lr=np.diff(lc,prepend=np.log(O[0]));ix=np.arange(n)+1
    def rs(x,k):c=np.r_[0,np.cumsum(x)];return c[ix]-c[np.maximum(ix-k,0)]
    ct=lambda k:np.minimum(ix,k);mx=lambda x,k:bn.move_max(x,min(k,n),1);mn=lambda x,k:bn.move_min(x,min(k,n),1)
    F={};pc=np.r_[O[0],C[:-1]];tr=np.maximum(Hi,pc)-np.minimum(L,pc);atr=rs(tr/C,168)/ct(168);F['atr']=atr
    for k in(1,2,4,8,12,24,48,72,168,336,720):F[f'r{k}']=lagd(lc,k) if k>1 else lr
    F['r5m']=R5;F['r15m']=R15;F['r30m']=R30
    # BTC over the same hours
    bl=np.zeros(n);bb=np.full(n,np.nan);a=max(h0,BH);e=min(h1,BH+len(B));blc=np.log(B[:,3]);blr=np.diff(blc,prepend=np.log(B[0,0]));bl[a-h0:e-h0]=blr[a-BH:e-BH];bcum=np.cumsum(bl)
    w=ct(720);cov=rs(lr*bl,720)/w-rs(lr,720)/w*rs(bl,720)/w;vb=rs(bl*bl,720)/w-(rs(bl,720)/w)**2;vx=rs(lr*lr,720)/w-(rs(lr,720)/w)**2;beta=np.clip(cov/np.maximum(vb,1e-12),-1,4);F['beta']=beta;F['corr']=cov/np.sqrt(np.maximum(vx*vb,1e-16));F['ivol']=np.sqrt(np.maximum(vx-cov**2/np.maximum(vb,1e-12),0))
    for k in(1,4,24,72,168):F[f'res{k}']=F[f'r{k}']-beta*lagd(np.r_[0,bcum],k)[1:] if k>1 else lr-beta*bl
    v7=np.sqrt(rs(RV,168)/ct(168));F['v7']=v7
    for k in(1,4,24,168):F[f'z{k}']=F[f'r{k}']/(v7*np.sqrt(k)+1e-6)
    F['vv1']=np.log((RV+1e-9)/(rs(RV,24)/ct(24)+1e-9));F['vv24']=np.log((rs(RV,24)/ct(24)+1e-9)/(rs(RV,168)/ct(168)+1e-9));F['vv168']=np.log((rs(RV,168)/ct(168)+1e-9)/(rs(RV,720)/ct(720)+1e-9))
    for k in(24,168,720):u=rs(UP,k);F[f'usd{k}']=np.log((u+1e-7)/(rs(RV,k)-u+1e-7))
    for k in(24,168):F[f'max{k}']=mx(MX,k);F[f'min{k}']=mn(MN,k)
    F['hmax168']=mx(lr,168);F['hmin168']=mn(lr,168);F['skew']=np.clip(rs(lr**3,168)/(rs(lr*lr,168)**1.5+1e-12)*np.sqrt(ct(168)),-8,8)
    F['ac1h']=rs(np.r_[0,lr[1:]*lr[:-1]],168)/(rs(lr*lr,168)+1e-9);F['ac5m']=rs(RL,24)/(rs(RV,24)+1e-9);r4=np.nan_to_num(lagd(lc,4));F['vr4']=np.log((rs(r4*r4,168)/4+1e-9)/(rs(lr*lr,168)+1e-9));F['vr5m']=np.log((rs(lr*lr,168)+1e-9)/(rs(RV,168)+1e-9))
    for k in(24,72,168,720):F[f'dhi{k}']=lc-np.log(mx(Hi,k));F[f'dlo{k}']=lc-np.log(mn(L,k))
    F['ath']=lc-np.log(np.maximum.accumulate(Hi));F['age']=np.log(ix.astype(float));F['sfirst']=lc-np.log(O[0]);F['tshi']=bn.move_argmax(Hi,min(168,n),1)/168.;F['tslo']=bn.move_argmin(L,min(168,n),1)/168.
    ps=pd.Series(lc)
    for k in(12,48,200,800):F[f'ema{k}']=(lc-ps.ewm(span=k,adjust=False).mean().values)/atr
    up=np.where(lr>0,lr,0);dn=np.where(lr<0,-lr,0)
    for k in(14,56):a=rs(up,k);F[f'rsi{k}']=a/(a+rs(dn,k)+1e-9)
    for k in(20,80):m=rs(lc,k)/ct(k);F[f'bb{k}']=(lc-m)/np.sqrt(np.maximum(rs((lc-lc[0])**2,k)/ct(k)-(rs(lc-lc[0],k)/ct(k))**2,1e-10))
    vm=rs(V,168)/ct(168)+1;F['vs15']=np.log((V15*4+1)/vm);F['vs1']=np.log((V+1)/vm);F['vs4']=np.log((rs(V,4)/ct(4)+1)/vm);F['vs24']=np.log((rs(V,24)/ct(24)+1)/vm);F['vs168']=np.log(vm/(rs(V,720)/ct(720)+1));F['lvol']=np.log(rs(V,24)+1)
    F['obv1']=SV/(V+1);F['clv1']=CV/(V+1)
    for k in(4,24,72,168,720):F[f'obv{k}']=rs(SV,k)/(rs(V,k)+1)
    for k in(24,168):F[f'cmf{k}']=rs(CV,k)/(rs(V,k)+1);F[f'ill{k}']=np.log(rs(AB,k)/(rs(V,k)/1e6+1e-3)+1e-9)
    for k in(24,72,168,720):z=rs(V,k);F[f'vwap{k}']=np.where(z>0,lc-np.log(np.maximum(rs(VW,k),1e-12)/np.maximum(z,1e-12)),np.nan)
    h4=mx(Hi,4);l4=mn(L,4);o4=np.r_[np.full(min(3,n),O[0]),O[:max(n-3,0)]][:n];F['upw4']=(h4-np.maximum(o4,C))/C/atr;F['low4']=(np.minimum(o4,C)-l4)/C/atr;F['nt']=rs(NT,24)/ct(24)/12
    # funding known at the hour (settled at or before it)
    fh=np.zeros(NH+80)
    for t,r in json.load(open(f"{W}/f/{s.rsplit('.',1)[0]}.json")):
        q=(t-T0)//3600
        if 0<=q<len(fh):fh[q]+=r
    fe=fh[h0+1:h0+n+1];x=np.where(fe!=0,fe,np.nan);F['flast']=pd.Series(x).ffill().fillna(0).values
    for k in(24,72,168,720):F[f'f{k}']=rs(fe,k)
    # same hours of the ten days before
    z=np.zeros(n);q=np.zeros(n)
    for d in range(1,11):
        a=np.arange(n)-24*d;ok=a>=0;b=a+4;z[ok]+=lc[b[ok]]-lc[a[ok]];q[ok]+=1
    F['same4']=np.where(q>0,z/np.maximum(q,1),np.nan)
    names=list(F);m=np.argwhere(J==i)
    if not len(m):return names,None,None,None
    m=m[np.argsort(m[:,0])];hh=m[:,0]+START;j=hh-1-h0;X=np.stack([F[a][j] for a in names],1).astype(np.float32)
    # after: from the open of the 5m bar five minutes past the hour
    d=np.load(f'{W}/d/{s}.npy',mmap_mode='r');o=np.asarray(d[:,0],np.float64);last=float(d[-1,3]);a=(hh-h0)*12+1;Y=np.full((len(m),len(HZ),2),np.nan,np.float32);ok=a<len(o);p0=np.where(ok,o[np.minimum(a,len(o)-1)],np.nan);cf=np.r_[0,np.cumsum(fh)]
    end=(NH-h0)*12
    for u,h in enumerate(HZ):
        b=a+h*12;gone=b>=len(o);pe=np.where(gone,last*.99,o[np.minimum(b,len(o)-1)]);y=pe/p0-1;y[b>=end]=np.nan;Y[:,u,0]=y;Y[:,u,1]=cf[np.minimum(hh+h+1,len(cf)-1)]-cf[hh+1]
    return names,m,X,Y
J=np.load(W+'/J.npy')
if __name__=='__main__':
    t0=time.time();T,K=J.shape;names=make(0)[0];nf=len(names);X=np.lib.format.open_memmap(W+'/X.npy','w+',np.float32,(T,K,nf));Y=np.lib.format.open_memmap(W+'/Y.npy','w+',np.float32,(T,K,len(HZ),2));X[:]=np.nan;Y[:]=np.nan
    with Pool(4) as p:
        for _,m,x,y in p.imap_unordered(make,range(len(S)),chunksize=2):
            if m is not None:X[m[:,0],m[:,1]]=x;Y[m[:,0],m[:,1]]=y
    X.flush();Y.flush();json.dump(names,open(W+'/names.json','w'));print('measures',nf,X.shape,round(time.time()-t0),flush=True)
    # standing among the seats of the same hour, 0..250, 255 = none
    Q=np.lib.format.open_memmap(W+'/Q.npy','w+',np.uint8,(T,K,nf))
    for a in range(0,T,1500):
        x=np.array(X[a:a+1500]).transpose(0,2,1);bad=~np.isfinite(x);x[bad]=np.inf;r=np.argsort(np.argsort(x,2,kind='stable'),2).astype(np.float32);c=(~bad).sum(2)[:,:,None];q=np.where(bad,255,np.round((r+.5)/np.maximum(c,1)*250));Q[a:a+1500]=q.astype(np.uint8).transpose(0,2,1)
    Q.flush();print('standing done',round(time.time()-t0));bad=[(a,round(float(np.isnan(X[::97,:,f]).mean()),2)) for f,a in enumerate(names) if np.isnan(X[::97,:,f]).mean()>.35];print('often empty',bad)
