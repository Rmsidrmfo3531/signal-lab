# other ways of learning the same thing: 12h and 24h, all measures
from learn import *
import learn
from sim import *
Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
_t=learn.target
def ranked(h,top=TOP,kind='rel'):
    # where the coin finished among the others, not by how much
    y=np.array(Y[:,:,HZ.index(h),0],np.float64);ok=np.isfinite(y)&(ATR>0)&(J>0);v=np.where(ok,y,np.inf);v[:,top:]=np.inf;r=np.argsort(np.argsort(v,1,kind='stable'),1);c=np.maximum(ok[:,:top].sum(1),1)[:,None];u=(r+.5)/c-.5;from scipy.special import ndtri
    return np.where(ok&(r<c),np.clip(ndtri(np.clip(u+.5,1e-4,1-1e-4)),-2.5,2.5),0).astype(np.float32),ok&(r<c),np.ones_like(ATR,np.float32)
def rawpct(h,top=TOP,kind='rel'):
    t,ok,s=_t(h,top,kind);return np.clip(t*s*100,-25,25).astype(np.float32),ok,np.full_like(ATR,.01,np.float32)
def test(nm,h,**a):p=walk(h,**a);save(f'{nm}{h}',p);print(f'== {nm} {h}h',tm(),'|',ic(p,h),flush=True);show(f'{nm}{h} 1시간마다',runk(p,ATR,K=1));return p
R={}
R['base']=[test('base',h) for h in(12,24)]
learn.target=ranked;R['rank']=[test('rank',h) for h in(12,24)]
learn.target=rawpct;R['raw']=[test('raw',h) for h in(12,24)]
learn.target=_t;R['t100']=[test('t100_',h,top=100) for h in(12,24)];R['deep']=[test('deep',h,trees=500,par=dict(num_leaves=63,learning_rate=.02,min_data_in_leaf=1500,feature_fraction=.2)) for h in(12,24)];R['hub']=[test('hub',h,par=dict(objective='huber',alpha=1.)) for h in(12,24)]
for nm,v in R.items():show(f'{nm} 12+24',runk(sum(Z(a) for a in v),ATR,K=1))
q=sum(Z(a) for v in R.values() for a in v);save('all12_24',q);print('전부 섞음',ic(q,12));show('전부 섞음',runk(q,ATR,K=1))
