import numpy as np,json,os,time,lightgbm as lgb,warnings;warnings.filterwarnings('ignore')
from sim import W,J,H0,NH,YR,MO,TOP,hour
N=json.load(open(W+'/names.json'));NF=len(N);X=np.load(W+'/X.npy',mmap_mode='r');Q=np.load(W+'/Q.npy',mmap_mode='r');Y=np.load(W+'/Y.npy',mmap_mode='r');HZ=[1,2,4,8,12,24,48,72];
X2=Q2=None;N2=[]
if os.path.exists(W+'/X2.npy') and not os.environ.get('NOFLOW'):N2=json.load(open(W+'/names2.json'));X2=np.load(W+'/X2.npy',mmap_mode='r');Q2=np.load(W+'/Q2.npy',mmap_mode='r')
M2=len(N2);T=len(J);ATR=np.array(X[:,:,0]);HR=H0+np.arange(T);t0=time.time()
COL=['c_'+a for a in N]+['r_'+a for a in N]+['k']+['C_'+a for a in N2]+['R_'+a for a in N2]
TH=int(os.environ.get('THREADS',os.cpu_count()));SD0=int(os.environ.get('SEED0',0))
B0=dict(objective='regression',num_leaves=31,learning_rate=.04,max_bin=63,min_data_in_leaf=2000,feature_fraction=.3,bagging_fraction=.6,bagging_freq=1,lambda_l2=20,verbosity=-1,num_threads=TH)
def matrix(w,ii=None):
    a=np.empty((len(w),TOP,2*NF+1+2*M2),np.float32);a[:,:,:NF]=X[w];q=Q[w].astype(np.float32);q[q==255]=np.nan;a[:,:,NF:2*NF]=q;a[:,:,2*NF]=np.arange(TOP)
    if M2:a[:,:,2*NF+1:2*NF+1+M2]=X2[w];q=Q2[w].astype(np.float32);q[q==255]=np.nan;a[:,:,2*NF+1+M2:]=q
    a=a.reshape(-1,a.shape[2]);return a if ii is None else a[:,ii]
def target(h,top=TOP,kind='rel'):
    y=np.array(Y[:,:,HZ.index(h),0],np.float64);ok=np.isfinite(y)&(ATR>0)&(J>0);c=np.clip(y,-.8,2.);s=ATR*np.sqrt(h)+.004;m=ok[:,:top]
    if kind=='rel':c=c-(np.where(m,c[:,:top],0).sum(1)/np.maximum(m.sum(1),1))[:,None]
    return np.clip(c/s,-4,4).astype(np.float32),ok,s.astype(np.float32)
def rows4():w=np.arange(T);return w[(w%4)==((w//24)%4)]
_M={}
def big(w1):
    # the learning rows (six hours a day) up to w1, kept in memory once
    if _M.get('w1',0)<w1:w=rows4();w=w[w<w1];_M.update(w1=w1,w=w,X=matrix(w))
    return _M
def walk(h,y0=2022,y1=2024,step=3,trees=250,seeds=2,par={},feats=None,kind='rel',top=TOP,every=1,back=None,gap=48):
    """score of every seat and hour of y0..y1, learnt only from what was over two days before its quarter began"""
    t,ok,s=target(h,top,kind);ii=np.arange(len(COL)) if feats is None else np.array([i for i,c in enumerate(COL) if feats(c)]);p=np.full((T,TOP),np.nan,np.float32);m0=(y0-1970)*12;m1=(y1-1970)*12+12;mo=MO[HR];last=np.flatnonzero(mo<m1)[-1]+1;M=big(int(np.flatnonzero(mo<max(m1-step,m0+1))[-1]+1));w=M['w'];tw=t[w].reshape(-1);o=ok[w].copy();o[:,top:]=False;o=o.reshape(-1);im=np.zeros(len(COL))
    for a in range(m0,m1,step):
        q=np.flatnonzero((mo>=a)&(mo<a+step));q=q[q%every==0]
        if not len(q):continue
        st_=np.flatnonzero(mo>=a)[0];r=np.repeat((w<st_-h-gap)&(w>=(0 if back is None else st_-back)),TOP)&o;r=np.flatnonzero(r);xt=M['X'][r] if feats is None else M['X'][np.ix_(r,ii)];ds=lgb.Dataset(xt,tw[r],params={**B0,**par},free_raw_data=True);ds.construct();del xt;ms=[]
        for sd in range(seeds):
            b=lgb.train({**B0,**par,'seed':sd+1+SD0},ds,trees);ms.append(b);im[ii]+=b.feature_importance('gain')
        for u in range(0,len(q),800):z=matrix(q[u:u+800],None if feats is None else ii);v=sum(b.predict(z,num_threads=TH) for b in ms)/seeds;p[q[u:u+800]]=v.reshape(-1,TOP)*s[q[u:u+800]]
    p[J<=0]=np.nan;walk.im=im;return p
def rk(a):return np.argsort(np.argsort(a))
def ic(p,h,top=100,y0=2022,y1=2024,every=4):
    y=Y[:,:,HZ.index(h),0];out=[]
    for q in range(y0,y1+1):
        w=np.flatnonzero(YR[HR]==q);w=w[w%every==0];I=[];L=[];S_=[]
        for a in w:
            u=p[a,:top];v=y[a,:top];m=np.isfinite(u)&np.isfinite(v)
            if m.sum()<25:continue
            u=u[m];v=np.clip(v[m],-.8,2);I.append(np.corrcoef(rk(u),rk(v))[0,1]);o=np.argsort(u);mu=v.mean();L.append(v[o[-10:]].mean()-mu);S_.append(mu-v[o[:10]].mean())
        I=np.array(I);n=len(I)*every/h;out.append(f"{q} {I.mean():.3f}(t{I.mean()/I.std()*n**.5:.0f}) 롱{1e4*np.mean(L):+.0f} 숏{1e4*np.mean(S_):+.0f}bp")
    return ' | '.join(out)
def save(nm,p):os.makedirs(W+'/p',exist_ok=True);np.savez_compressed(f'{W}/p/{nm}.npz',p=np.round(p,7))
def load(nm):return np.load(f'{W}/p/{nm}.npz')['p']
def tm():return f'[{(time.time()-t0)/60:.0f}분]'
