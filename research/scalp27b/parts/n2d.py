# What eight weeks of a paper ledger can tell. Neon's four measures (2026-12-28 evening): the sum above zero, 30 bp a trade or more, coins listed for 30 days or more above zero by themselves, 400 trades or more.
# They are put on every stretch of eight weeks of 2022-01 ~ 2026-11 for (1) the lightest model as measured, (2) the same trades with the mean taken out of them, so that nothing is earned, (3) scores that know nothing
from common import *
def J5(k):
    o=ld(f'{k}2022')
    for y in(2025,2026):x=ld(f'{k}{y}');o=np.where(np.isfinite(o),o,x)
    return o
g=clean(J5('g'));A=np.exp(ft('age'))/24;a0,b0=hour(2022),min(hour(2027),NH);K4={**RULE,'K':4,'emode':0};D56=56*24
def ages(T):
    h=np.minimum(T['e5']//12-H0,len(J)-1);p=np.array([(np.flatnonzero(J[x]==s)[:1].tolist() or [-1])[0] for x,s in zip(h,T['s'])]);return np.where(p>=0,A[h,np.maximum(p,0)],np.nan)
def books(z,**k):
    # each of the four starting hours by itself, as a ledger would run
    o=[]
    for f in range(4):R=run(z,ATR,None,a0,b0,off=f,**{**K4,**k});o.append((R['E'],R['T'],ages(R['T'])))
    return o
def look(B,take=0.,weeks=8):
    # take: bp taken off every trade
    D=weeks*7*24;o=[]
    for E,T,ag in B:
        r=1e4*T['r']/T['w']-take;x=T['x5']//12
        for s in range(a0,b0-D+1,168):
            m=(x>=s)&(x<s+D)&(T['e5']//12>=s);n=int(m.sum())
            if not n:continue
            tot=100*(E[s-a0+D-1]-(E[s-a0-1] if s>a0 else 0))-take*n/12/100;old=m&(ag>=30);d=x[m]//24;u,i=np.unique(d,return_inverse=True);av=r[m].mean();e=np.bincount(i,r[m]-av);se=np.sqrt((e**2).sum()*len(u)/max(len(u)-1,1))/n;o.append((s,n,tot,av,r[old].sum() if old.any() else 0.,se,YR[s]))
    return np.array(o)
def say(t,o,need=400):
    p1,p2,p4,pn=o[:,2]>0,o[:,3]>=30,o[:,4]>0,o[:,1]>=need;al=p1&p2&p4;z=o[:,3]/np.maximum(o[:,5],1e-9);ys=' '.join(f'{int(y)}:{100*al[o[:,6]==y].mean():.0f}' for y in np.unique(o[:,6]));print(f"{t:52s} 여덟 주 매매 {np.median(o[:,1]):.0f}건 ({np.percentile(o[:,1],5):.0f}~{np.percentile(o[:,1],95):.0f}), 400건 이상 {100*pn.mean():.0f}% | 합 +: {100*p1.mean():.0f}% 건당 30bp 이상: {100*p2.mean():.0f}% 30일 이상 코인만 +: {100*p4.mean():.0f}% → 셋 다 {100*al.mean():.0f}% (해마다 {ys}) | 건당 가운데 {np.median(o[:,3]):+.0f}bp (5~95% {np.percentile(o[:,3],5):+.0f}~{np.percentile(o[:,3],95):+.0f}), 날 단위 오차 {np.median(o[:,5]):.0f}bp, 오차 두 배 넘게 + {100*(z>2).mean():.0f}%, 1.645배 {100*(z>1.645).mean():.0f}%",flush=True);return o
CASES=(('익절 10%',{}),('익절 없음',dict(tp=0)),('익절 10%, 비용 2배',TWICE),('익절 없음, 비용 2배',dict(tp=0,**TWICE)));KEEP={}
print('== (1) 잰 그대로');
for t,k in CASES:KEEP[t]=books(g,**k);say(t,look(KEEP[t]))
print('== (2) 같은 매매에서 평균 이익을 뺀 것 (버는 힘이 0인 방식)')
for t,k in CASES[:2]:
    B=KEEP[t];m=1e4*sum(T['r'].sum() for _,T,_ in B)/sum(T['w'].sum() for _,T,_ in B);say(f'{t} (건당 {m:+.0f}bp를 뺌)',look(B,m))
print('== (3) 아무것도 모르는 점수: 석 달마다 상위 100에 들던 코인끼리 점수를 뒤바꿈 (한 코인의 점수가 시간에 따라 움직인 모양은 그대로)');rng=np.random.default_rng(11);z0=np.full((len(J),len(NM)),np.nan,np.float32);i,j=np.nonzero((J>0)&np.isfinite(g));z0[i,J[i,j]]=g[i,j];qt=MO[H0+np.arange(len(J))]//3;IN=np.zeros((len(J),len(NM)),bool);i,j=np.nonzero(J[:,:100]>0);IN[i,J[i,j]]=True;del i,j
def fake():
    z=np.full_like(g,np.nan)
    for q in np.unique(qt):
        w=np.flatnonzero(qt==q);pr=IN[w].mean(0);mate=np.arange(len(NM))
        for u in(np.flatnonzero(pr>=.8),np.flatnonzero((pr>0)&(pr<.8))):mate[u]=rng.permutation(u)
        jj=J[w].astype(int);v=np.take_along_axis(z0[w],mate[np.maximum(jj,0)],1);no=~np.isfinite(v);v[no]=rng.standard_normal(int(no.sum()))*np.nanstd(z0[w[::50]]);v[(jj<=0)|~np.isfinite(g[w])]=np.nan;z[w]=v
    return z
FK=[fake() for _ in range(6)]
for t,k in CASES[:2]:
    o=[];an=[]
    for q,z in enumerate(FK):R=run(z,ATR,None,a0,b0,off=q%4,**{**K4,**k});an.append(100*R['E'][-1]/(len(R['E'])/8760));o.append(look([(R['E'],R['T'],ages(R['T']))]))
    say(t+f" · 가짜 여섯 벌 (연 {' '.join(f'{v:+.0f}' for v in an)}%)",np.concatenate(o))
print('== 기간을 바꾸면 (익절 10% / 익절 없음)')
for w in(4,8,12,16,26):
    for t,k in CASES[:2]:
        B=KEEP[t];m=1e4*sum(T['r'].sum() for _,T,_ in B)/sum(T['w'].sum() for _,T,_ in B);x,y=look(B,0,w),look(B,m,w);f=lambda o:100*((o[:,2]>0)&(o[:,3]>=30)&(o[:,4]>0)).mean();h=lambda o,c:100*(o[:,3]/np.maximum(o[:,5],1e-9)>c).mean();print(f'   {w}주 · {t}: 세 잣대 통과 진짜 {f(x):.0f}% / 버는 힘 0 {f(y):.0f}% | 오차 1.645배 넘게 + 진짜 {h(x,1.645):.0f}% / 0 {h(y,1.645):.0f}% | 2배 진짜 {h(x,2):.0f}% / 0 {h(y,2):.0f}%',flush=True)
# the same coin stopped again and again: what trades would be left out by a rest after a stop, as a paper ledger could look at afterwards
print('== 같은 코인 손절 뒤: 매매를 빼지 않고 나중에 갈라 보기 (모형 라, 4시간 시장가, 시작 시각 넷)')
for t,k in CASES[:2]:
    a=[]
    for E,T,ag in KEEP[t]:
        o=np.argsort(T['e5'],kind='stable');T=T[o];last={};cnt={}
        for x in T:
            s=nm[x['s']];p=last.get(s,-10**9);d=(x['e5']-p)/288;a.append((d,x['r']/x['w']*1e4,x['w'],YR[x['e5']//12],x['why']==ord('S')))
            if x['why']==ord('S'):last[s]=x['x5']
    a=np.array(a);print('  ',t,'손절',f'{100*a[:,4].mean():.1f}%',' | '.join(f"손절 뒤 {n} {int(m.sum()/4)}건 건당 {a[m,1].mean():+.0f}bp (다시 손절 {100*a[m,4].mean():.0f}%)" for n,lo,hi in(('1일 안',0,1),('1~3일',1,3),('3~7일',3,7),('7~30일',7,30),('30일 넘게 또는 없음',30,1e12)) for m in[(a[:,0]>=lo)&(a[:,0]<hi)] if m.any()))
