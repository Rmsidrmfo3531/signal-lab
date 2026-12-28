# n2d.py took one mean of five years out of every trade to make a way that earns nothing; good years kept a rest of it, as Neon found on 2026-12-29. Here every year (and every half year) loses its own
# mean, and the four measures are put on again: how often does luck alone pass? Nothing is chosen by this
from common import *
def J5(k):
    o=ld(f'{k}2022')
    for y in(2025,2026):x=ld(f'{k}{y}');o=np.where(np.isfinite(o),o,x)
    return o
g=clean(J5('g'));A=np.exp(ft('age'))/24;a0,b0=hour(2022),min(hour(2027),NH);K4={**RULE,'K':4,'emode':0}
def ages(T):
    h=np.minimum(T['e5']//12-H0,len(J)-1);p=np.array([(np.flatnonzero(J[x]==s)[:1].tolist() or [-1])[0] for x,s in zip(h,T['s'])]);return np.where(p>=0,A[h,np.maximum(p,0)],np.nan)
def books(**k):
    o=[]
    for f in range(4):R=run(g,ATR,None,a0,b0,off=f,**{**K4,**k});T=R['T'];o.append((R['E'],T,ages(T),1e4*T['r']/T['w'],T['x5']//12))
    return o
def takes(B,how):
    # what is taken off every trade, in bp: nothing, the mean of all, of its year, of its half year (by when it was closed)
    if how=='그대로':return [np.zeros(len(b[1])) for b in B]
    r=np.concatenate([b[3] for b in B]);x=np.concatenate([b[4] for b in B]);x=np.minimum(x,b0-1);key={'다섯 해':np.zeros(len(x),int),'해마다':YR[x],'반년마다':YR[x]*2+(MO[x]%12)//6}[how];m={v:r[key==v].mean() for v in np.unique(key)};t=np.array([m[v] for v in key]);return np.split(t,np.cumsum([len(b[1]) for b in B])[:-1])
def look(B,tk,weeks):
    D=weeks*7*24;o=[]
    for (E,T,ag,r0,x),t in zip(B,tk):
        r=r0-t
        for s in range(a0,b0-D+1,168):
            m=(x>=s)&(x<s+D)&(T['e5']//12>=s);n=int(m.sum())
            if not n:continue
            tot=100*(E[s-a0+D-1]-(E[s-a0-1] if s>a0 else 0))-t[m].sum()/12/100;old=m&(ag>=30);d=x[m]//24;u,i=np.unique(d,return_inverse=True);av=r[m].mean();e=np.bincount(i,r[m]-av);se=np.sqrt((e**2).sum()*len(u)/max(len(u)-1,1))/n;o.append((n,tot,av,r[old].sum() if old.any() else 0.,av/max(se,1e-9),YR[s]))
    return np.array(o)
for t,k in (('익절 10%',{}),('익절 없음',dict(tp=0)),('익절 10%, 비용 2배',TWICE),('익절 없음, 비용 2배',dict(tp=0,**TWICE))):
    B=books(**k);print('==',t,flush=True)
    for w in(8,16,26):
        for how in('그대로','다섯 해','해마다','반년마다'):
            o=look(B,takes(B,how),w);p=(o[:,1]>0)&(o[:,2]>=30)&(o[:,3]>0);z=o[:,4]>1.645;q=lambda v:f'{100*np.mean(v):.0f}%';print(f"  {w}주 · {how+(' 평균을 뺌' if how!='그대로' else ''):14s} 셋 다 {q(p)} (해마다 {' '.join(f'{int(y)}:{100*p[o[:,5]==y].mean():.0f}' for y in np.unique(o[:,5]))}) | 합 + {q(o[:,1]>0)} · 30bp 이상 {q(o[:,2]>=30)} · 30일 이상만 + {q(o[:,3]>0)} | 1.645배 {q(z)} | 넷 다 {q(p&z)}",flush=True)
