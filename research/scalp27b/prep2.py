# python3 prep2.py A|B|D full|roll|name   the measures of the study, made by its own code (hour.py, feat.py, feat2.py), from the bars of bars2.py
# A: the coins of the study, B: with all that had been left out, D: A, but as if Gate's share of the trade had stayed from 2026-12-04 on what it was in the thirty days before.
# How a coin of Gate finds its Binance twin:
#   full  as in the study: the candidate with the best correlation over the whole history up to 2026-11-30, if that is 0.8 or more
#   roll  the best candidate by the correlation of the last 30 days, known at that hour (72 hours in common at least), if 0.8 or more
#   name  the same name and, over the last 24 hours, the same price (or a power of ten of it) within 5 %
import os,sys,json,subprocess,time,numpy as np,warnings;warnings.filterwarnings('ignore')
from multiprocessing import Pool
W=os.environ['DATA'];SRC=os.environ['SRC'];NH=int(os.environ['NH']);HERE=os.path.dirname(os.path.abspath(__file__));ST=os.path.join(HERE,'../scalp27');OLDNH=int(os.environ.get('OLDNH',51840))
def step(f):subprocess.run([sys.executable,'-u',f],cwd=ST,env=dict(os.environ,PYTHONPATH=ST),check=True)
def closes(S):
    # hourly closes of every Gate coin, as flow.py made them
    H={}
    for s,h0,h1 in S:
        g=s.rsplit('.',1)[0];x=H.setdefault(g,np.full(NH,np.nan));d=np.load(f'{W}/d/{s}.npy',mmap_mode='r');x[h0:h1]=np.asarray(d[11::12,3],np.float64)
    return H
def rets(x):return np.clip(np.diff(np.log(x)),-.2,.2)
def pick_full(a):
    g,syms,H=a;best=None
    for s in syms:
        f=f'{SRC}/sym/{s}.npz'
        if not os.path.exists(f):continue
        x=np.load(f)['x'][:NH];c=x[:OLDNH,0]
        if np.isfinite(c).sum()<100:continue
        u=np.diff(np.log(c));w=np.diff(np.log(H[:OLDNH]));m=np.isfinite(u)&np.isfinite(w);q=np.corrcoef(np.clip(u[m],-.2,.2),np.clip(w[m],-.2,.2))[0,1] if m.sum()>100 else 0
        if best is None or q>best[0]:best=(q,s,x)
    if best is None:return g,None,0
    if best[0]>=.8:np.save(f'{W}/b/{g}.npy',best[2])
    return g,best[1],round(float(best[0]),3)
def roll(u,w,k=720,least=72):
    m=np.isfinite(u)&np.isfinite(w);a=np.where(m,u,0.);b=np.where(m,w,0.);i=np.arange(len(u))+1;S=lambda z:(lambda c:c[i]-c[np.maximum(i-k,0)])(np.r_[0,np.cumsum(z)]);n=S(m*1.);n1=np.maximum(n,1);c=S(a*b)/n1-S(a)/n1*S(b)/n1;va=S(a*a)/n1-(S(a)/n1)**2;vb=S(b*b)/n1-(S(b)/n1)**2
    return np.where((n>=least)&(va>1e-12)&(vb>1e-12),c/np.sqrt(np.maximum(va*vb,1e-24)),np.nan)
def level(c,H,k=24):
    # distance of the two prices from the nearest power of ten between them, the middle one of the last k hours
    import pandas as pd
    r=np.log(c/H);e=np.abs(r-np.round(r/np.log(10))*np.log(10));return pd.Series(e).rolling(k,min_periods=6).median().values
_G={}
def make(a):
    # the flow measures of each candidate from its whole past; at every hour those of the twin known at that hour, none where there is none
    import feat2,tempfile,shutil
    g,syms,H,how=a;feat2.W=t=tempfile.mkdtemp();os.makedirs(t+'/b');best=None;N=None
    for s in syms:
        f=f'{SRC}/sym/{s}.npz'
        if not os.path.exists(f):continue
        x=np.load(f)['x'][:NH];np.save(f'{t}/b/{g}.npy',x);N,m,M=feat2.make(g);c=x[:,0].astype(np.float64);v=np.r_[np.nan,roll(rets(c),rets(H))] if how=='roll' else -level(c,H);v=np.where(np.isfinite(c),v,np.nan);ok=v>=(.8 if how=='roll' else -.05);at=m[:,0]+feat2.START-1;w=np.where(ok[at],v[at],-np.inf)
        if best is None:best=[w,np.where(np.isfinite(w)[:,None],M,np.nan),m,ok.copy()]
        else:k=w>best[0];best[1][k]=M[k];best[0]=np.maximum(best[0],w);best[3]|=ok
    shutil.rmtree(t);return (g,N,None,None,0) if best is None else (g,N,best[2],best[1].astype(np.float32),int(best[3].sum()))
def steady(a):
    # every day from 12-04 on: Gate's money times (its share of 11-04 ~ 12-03) / (its share of that day). Prices stay as they are
    s,syms=a;D4=51840+72;z=np.load(f'{SRC}/c/{s}.npz');t=z['t'].astype(np.int64);x=z['x'].copy();m=t>=(D4-720)*12
    if not m.any():return s,None
    v=np.zeros((NH-D4+720)*12);k=t[m]-(D4-720)*12;ok=k<len(v);v[k[ok]]=x[m][ok,4];c=np.full(len(v),np.nan);c[k[ok]]=x[m][ok,3];G=v.reshape(-1,288).sum(1);h=c[11::12];best=None
    for y in syms:
        f=f'{SRC}/sym/{y}.npz'
        if not os.path.exists(f):continue
        b=np.load(f)['x'][D4-720:NH].astype(np.float64);u=np.diff(np.log(b[:,0]));w=np.diff(np.log(h));g=np.isfinite(u)&np.isfinite(w);q=np.corrcoef(u[g],w[g])[0,1] if g.sum()>100 else 0
        if best is None or q>best[0]:best=(q,np.nan_to_num(b[:,1]).reshape(-1,24).sum(1))
    if best is None or best[0]<.8 or G[:30].mean()<2e4 or best[1][:30].mean()<2e4:return s,None
    r0=G[:30].sum()/best[1][:30].sum();r=np.where((G>0)&(best[1]>0),G/np.maximum(best[1],1e-9)/r0,1.);r[:30]=1;d=(t-(D4-720)*12)//288;on=(t>=D4*12)&(d<len(r));x[on,4]/=r[d[on]].astype(np.float32);np.savez(f'{W}/c/{s}.npz',t=z['t'],x=x);return s,float(np.exp(np.log(r[30:]).mean()))
if __name__=='__main__':
    t0=time.time();which,how=sys.argv[1:3];names=json.load(open(SRC+'/sets.json'))['A' if which=='D' else which];os.makedirs(W+'/c',exist_ok=True)
    if which=='D':
        cd=json.load(open(SRC+'/sym/cand.json'))
        with Pool(4) as p:q=[r for r in p.imap_unordered(steady,[(s,cd[s]) for s in names if s in cd],chunksize=4) if r[1]]
        z=np.array([r[1] for r in q]);print('coins whose money was put back',len(q),'how many times too much it had been, quantiles 5 25 50 75 95 %',np.round(np.percentile(z,[5,25,50,75,95]),2).tolist(),'over 3',int((z>3).sum()),flush=True)
    for s in names:
        if not os.path.exists(f'{W}/c/{s}.npz'):os.symlink(f'{SRC}/c/{s}.npz',f'{W}/c/{s}.npz')
    if not os.path.exists(W+'/f'):os.symlink(SRC+'/f',W+'/f')
    step('hour.py');step('feat.py');S=json.load(open(W+'/segs.json'));H=closes(S);cand=json.load(open(SRC+'/sym/cand.json'));os.makedirs(W+'/b',exist_ok=True);print('measures ready',round(time.time()-t0),flush=True)
    if how=='full':
        with Pool(4) as p:r=p.map(pick_full,[(g,cand[g],H[g]) for g in H if g in cand],chunksize=4)
        json.dump({g:[s,q] for g,s,q in r if s},open(W+'/b/map.json','w'),ensure_ascii=False);print('twins',sum(q>=.8 for _,s,q in r if s),'refused',sorted([(g,s,q) for g,s,q in r if s and q<.8],key=lambda a:a[2])[:70],round(time.time()-t0),flush=True);step('feat2.py')
    else:
        sys.path.insert(0,ST);import feat2
        J=feat2.J;T,K=J.shape;NM=feat2.NM;names2=None;X=None;tot=0;cnt={}
        with Pool(4) as p:
            for g,N,m,M,n in p.imap_unordered(make,[(g,cand[g],H[g],how) for g in H if g in cand],chunksize=2):
                if N is None:continue
                if X is None:names2=N;X=np.lib.format.open_memmap(W+'/X2.npy','w+',np.float32,(T,K,len(N)));X[:]=np.nan
                if m is not None and len(m):X[m[:,0],m[:,1]]=M
                cnt[g]=n
        json.dump(cnt,open(W+'/b/hours.json','w'),ensure_ascii=False);print('twins by',how,sum(v>0 for v in cnt.values()),'of',len(cnt),'coin hours',sum(cnt.values()),round(time.time()-t0),flush=True)
        # the last part of feat2.py: Gate's share of the trade, and the standing among the seats of the same hour
        nf=len(names2);i=names2.index('bvol');L=np.load(W+'/X.npy',mmap_mode='r');names3=names2+['gb'];json.dump(names3,open(W+'/names2.json','w'));Q=np.lib.format.open_memmap(W+'/Q2.npy','w+',np.uint8,(T,K,nf+1));Y=np.lib.format.open_memmap(W+'/X2b.npy','w+',np.float32,(T,K,nf+1))
        for a in range(0,T,1500):
            x=np.array(X[a:a+1500]);x=np.concatenate([x,(np.array(L[a:a+1500,:,feat2.LV])-x[:,:,i])[:,:,None]],2);Y[a:a+1500]=x;x=x.transpose(0,2,1);bad=~np.isfinite(x);x[bad]=np.inf;r=np.argsort(np.argsort(x,2,kind='stable'),2).astype(np.float32);c=(~bad).sum(2)[:,:,None];Q[a:a+1500]=np.where(bad,255,np.round((r+.5)/np.maximum(c,1)*250)).astype(np.uint8).transpose(0,2,1)
        Q.flush();Y.flush();del X;os.replace(W+'/X2b.npy',W+'/X2.npy');print('flow measures',nf+1,round(time.time()-t0))
    x=np.load(W+'/X2.npy',mmap_mode='r');J=np.load(W+'/J.npy');h=np.arange(len(J))+int(os.environ.get('H0',744));y=(np.datetime64('2021-01-01')+(h//24).astype('timedelta64[D]')).astype('datetime64[Y]').astype(int)+1970;n2=json.load(open(W+'/names2.json'));k=n2.index('tb24');print('seats with flows by year',{int(v):round(float(np.isfinite(x[np.flatnonzero(y==v)[::37],:,k])[J[np.flatnonzero(y==v)[::37]]>=0].mean()),3) for v in np.unique(y)},round(time.time()-t0),flush=True)
