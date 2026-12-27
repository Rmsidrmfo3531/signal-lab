# what the parts share: the final rule as it was written down (FINAL.md of the study), its score, and one line of results year by year
import base64,warnings;warnings.filterwarnings('ignore')
from simx import *
N_=json.load(open(W+'/names.json'));_X=np.load(W+'/X.npy',mmap_mode='r');ATR=np.array(_X[:,:,0]);ft=lambda n:np.array(_X[:,:,N_.index(n)])
RULE=dict(K=1,N=12,in_=24,out=45,emode=2,elim=.5,etime=12,tp=.1,stop=.3,ref=1);TWICE=dict(slip=2,fee=10,mfee=4)
Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
nm=np.array([a.split('.')[0] for a in NM]);out_=np.array([a in('XBR_USDT','XTI_USDT','RDDTON_USDT','XAUG_USDT','ORCLX_USDT','VIX_USDT','GSTOCKBSC_USDT') for a in nm]+[False]) # the last four are not in the study's data, only in universe B
def clean(z):z=np.array(z);z[out_[J]]=np.nan;return z
def fit(p):
    # scores of an earlier run end where that data ended
    if len(p)==len(J):return p
    q=np.full((len(J),TOP),np.nan,np.float32);n=min(len(p),len(J));q[:n]=p[:n];return q
def ld(n):return fit(np.load(next(f for f in(f'{W}/p/{n}.npz',f'{W}/kept/{n}.npz') if os.path.exists(f)))['p'])
def save(n,p):os.makedirs(W+'/p',exist_ok=True);np.savez_compressed(f'{W}/p/{n}.npz',p=np.round(p,7))
def five(a,b,ys=(2025,2026)):
    # 2022-2024 from one file, the two later years from theirs
    o=ld(a)
    for y in ys:x=ld(f'y{y}_{b}');o=np.where(np.isfinite(o),o,x)
    return o
def mix(n,f,t):return clean(Z(n)+Z(f)+.5*Z(t))
def parts():return five('nmix_4_12_24','n'),five('fmix_4_12_24','f'),five('netmix','net')
def yearly(R):
    E=R['E'];d=np.diff(E,prepend=0);h=R['a']+np.arange(len(E));y=YR[h];T=R['T'];ye=YR[np.minimum(T['e5']//12,NH)];o={}
    for v in np.unique(y):
        e=np.cumsum(d[y==v]);x=d[y==v];x=np.add.reduceat(x,np.arange(0,len(x),24));m=ye==v;o[int(v)]=(100*e[-1],100*(np.maximum.accumulate(np.maximum(e,0))-e).max(),x.mean()/(x.std()+1e-12)*365**.5,1e4*T['r'][m].sum()/max(T['w'][m].sum(),1e-9),int(round(m.sum()/R['c'])),100*(T['r'][m]>0).mean() if m.any() else 0)
    return o
def line(t,R,bp=True):
    s=st(R);y=yearly(R);print(f"{t:34s} 연{s['ann']:+5.0f}% 낙폭{s['mdd']:5.1f} 샤프{s['sh']:+5.2f} PF{s['pf']:5.2f} 승{s['win']:3.0f}% 하루{s['n']:5.1f}건 건당{s['avg']:+4.0f}bp 롱{s['L']:+4.0f} 숏{s['S']:+4.0f} | "+' | '.join(f"{v} {a[0]:+.0f} (낙폭{a[1]:.0f} 샤프{a[2]:+.1f}"+(f" {a[3]:+.0f}bp {a[4]}건" if bp else '')+')' for v,a in y.items()),flush=True);return R
def go(t,z,W_=None,y0=2022,y1=2026,**k):return line(t,runk(z,ATR,W_,y0,y1,**{**RULE,**k}))
def coins(R,n=5):
    T=R['T'];u=np.unique(nm[T['s']]);c=np.array([T['r'][nm[T['s']]==a].sum() for a in u]);k=[int((nm[T['s']]==a).sum()) for a in u];o=np.argsort(-c);f=lambda i:f"{u[i][:-5]} {100*c[i]:+.1f}%({k[i]}건)";return '번 코인 '+', '.join(f(i) for i in o[:n])+' / 잃은 코인 '+', '.join(f(i) for i in o[::-1][:n])
