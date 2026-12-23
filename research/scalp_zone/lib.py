import numpy as np,datetime as dt,subprocess,os
G='/home/claude/audit4y/grid/'
class U:
    def __init__(s,nm='w5'):
        s.nm=nm;s.h=np.fromfile(G+nm+'.head').reshape(-1,24);s.N=len(s.h);t=s.h[:,0]/1000;d=[dt.datetime.fromtimestamp(x,dt.timezone.utc) for x in t]
        s.fold=np.array([(a.year-2023)*2+(a.month>6) for a in d]);s.week=((t-1672617600)//604800).astype(int);s.day=(t//86400).astype(int);s.ym=np.array([a.year*100+a.month for a in d])
def ev(rows,nm='w5',mir=0,ps=7,add=0,tag='z'):
    """rows: [(m,f)] -> X[len,N], why"""
    p=f'/tmp/{tag}.lst';open(p,'w').write(''.join(f'x 0 0 0 {m} {f}\n' for m,f in rows))
    r=subprocess.run([G+'evalb',p,f'/tmp/{tag}.x',str(mir),str(ps),nm,str(add)],cwd=G,capture_output=True,text=True);assert r.returncode==0,r.stderr
    N={'w5':16432,'w1':2030,'o1':3148,'m7':3828}[nm]
    return np.fromfile(f'/tmp/{tag}.x',np.float32).reshape(len(rows),N).astype(float),np.fromfile(f'/tmp/{tag}.x.why',np.int32).reshape(len(rows),N),[l.rstrip('\n') for l in open('/tmp/names.txt')]
def boot(x,g,B=4000,seed=1):
    """주(g) 단위 부트스트랩 평균의 95% 구간, p(평균<=0)"""
    k=np.isfinite(x);x=x[k];g=g[k]
    if len(x)<5:return np.nan,np.nan,np.nan,np.nan
    u,iv=np.unique(g,return_inverse=True);s=np.bincount(iv,x);n=np.bincount(iv);r=np.random.default_rng(seed);W=r.multinomial(len(u),np.ones(len(u))/len(u),size=B);m=(W@s)/np.maximum(W@n,1)
    return x.mean(),np.percentile(m,2.5),np.percentile(m,97.5),(m<=0).mean()
def desc(x,g=None):
    k=np.isfinite(x);y=x[k]
    if len(y)==0:return 'n0'
    pf=y[y>0].sum()/max(1e-9,-y[y<0].sum());b=boot(x,g) if g is not None else None
    return f"n{len(y):5d} 승{100*(y>0).mean():5.1f} 건당{y.mean():+7.3f}"+(f" [{b[1]:+.2f},{b[2]:+.2f}] p{b[3]:.3f}" if b else '')+f" PF{pf:5.2f} 최악{y.min():6.1f}"
NOW=(None,None)
