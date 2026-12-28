# Q1 x Q4: the unseen weeks of December with the lighter models of q4b.py and the four-hour round. The scores of q1.py are taken from its run, only g is learnt here
import os,sys,subprocess
D0=int(os.environ.get('D0',51840));D1=int(os.environ.get('NH'));M0=int(os.environ.get('M0',(2026-1970)*12+9));SEEDS=(0,10,20)
for sd in SEEDS if not os.environ.get('SKIP') else():subprocess.run([sys.executable,'-u','lastq.py','g',str(M0)],check=True,env=dict(os.environ,SEED0=str(sd)))
from common import *
x_=lambda sd:f'_{sd}' if sd else '';L=lambda k,sd:ld(f'q{M0}_{k}{x_(sd)}')
def SC(sd):n,f,t,g=(L(k,sd) for k in('n','f','net','g'));return{'0. 셋 다 (최종)':mix(n,f,t),'1. 신경망 없이':clean(Z(n)+Z(f)),'2. 신경망·현물 없이 (두 벌)':clean(Z(n)+Z(g)),'3. 신경망·현물 없이 (한 벌)':clean(g)}
try:
    a,b=D0-H0-61*24,D0-H0;x=L('g',0)[a:b];y=ld('g2026')[a:b];m=np.isfinite(x)&np.isfinite(y);print('10~11월 가벼운 점수가 지난번과 같은가: 상관',round(float(np.corrcoef(x[m],y[m])[0,1]),4),'칸',int(m.sum()))
except StopIteration:print('지난 점수 없음')
ALL={sd:SC(sd) for sd in SEEDS}
def dec(z,**k):
    R=runk(z,ATR,None,a=D0,b=D1,**{**RULE,**k});E=R['E'];T=R['T'];pk=np.maximum.accumulate(np.maximum(E,0));op=R['X6'][-1];return[100*E[-1],100*(pk-E).max(),len(T)/R['c'],100*(T['r']>0).mean(),1e4*T['r'].sum()/T['w'].sum(),100*(op[0]-op[1]-op[2]),100*(op[3]-op[4]-op[5])]
CASES=[(f'{K}시간 · {t}',dict(K=K,**k)) for K in(1,4) for t,k in(('지정가',{}),('시장가',dict(emode=0)),('시장가 비용 2배',dict(emode=0,**TWICE)),('시장가, 익절 없음',dict(emode=0,tp=0)),('시장가, 익절 없음, 비용 2배',dict(emode=0,tp=0,**TWICE)))]
print('== 12월 1~26일, 빈손으로 시작. 난수 세 벌 각각의 수익 %, 그 평균, 낙폭 평균, 건수, 승률, 건당 bp, 롱, 숏')
for m in ALL[0]:
    for t,k in CASES:
        o=np.array([dec(ALL[sd][m],**k) for sd in SEEDS]);a=o.mean(0);print(f"{m} · {t:22s} 수익 {' / '.join(f'{v:+.0f}' for v in o[:,0])} → 평균 {a[0]:+.1f}% 낙폭 {a[1]:.1f}% 매매 {a[2]:.0f}건 승률 {a[3]:.0f}% 건당 {a[4]:+.0f}bp 롱 {a[5]:+.1f} 숏 {a[6]:+.1f}",flush=True)
print('== 10월 1일부터 이어서: 10월, 11월, 12월 (난수 0)')
for m in ALL[0]:
    for t,k in CASES[5:]:R=runk(ALL[0][m],ATR,None,a=D0-61*24,b=D1,**{**RULE,**k});E=R['E'];n=61*24;print(f"{m} · {t:22s} 10월 {100*E[31*24-1]:+.1f}% 11월 {100*(E[n-1]-E[31*24-1]):+.1f}% 12월 {100*(E[-1]-E[n-1]):+.1f}%")
from slow import same
print('따로 짠 계산기 (12월, 3번 4시간 시장가):',same(ALL[0]['3. 신경망·현물 없이 (한 벌)'],ATR,D0,D1,**{**RULE,'K':4,'emode':0,'off':1}))
# the twelve seats with chance scores instead: how often does luck alone do what the score did in these weeks?
rng=np.random.default_rng(7);z=ALL[0]['0. 셋 다 (최종)'];o=[];w=np.arange(D0-H0-1,D1-H0)
for i in range(200):
    # every coin keeps the path its scores took, but the coins are exchanged among each other
    q=np.full_like(z,np.nan);u=np.unique(J[w][:,:100]);u=u[u>=0];pm=dict(zip(u,rng.permutation(u)));V={}
    for a,h in enumerate(w):V[h]={int(s):z[h,j] for j,s in enumerate(J[h]) if s>=0 and np.isfinite(z[h,j])}
    for h in w:
        for j,s in enumerate(J[h][:100]):
            if s>=0:q[h,j]=V[h].get(int(pm.get(s,s)),np.nan)
    o.append(100*run(q,ATR,None,D0,D1,**{**RULE,'emode':0})['E'][-1])
    if i==0:import time;t0=time.time()
    if i==9 and time.time()-t0>60:print('느림: 40번만');
    if i>=39 and time.time()-t0>400:break
r=100*run(z,ATR,None,D0,D1,**{**RULE,'emode':0})['E'][-1];o=np.array(o);print(f'== 코인끼리 점수를 뒤바꾼 가짜 {len(o)}번 (1시간 시장가, 12월): 평균 {o.mean():+.1f}% 표준편차 {o.std():.1f} 가장 좋은 것 {o.max():+.1f}% | 진짜 {r:+.1f}% 이상 나온 것 {(o>=r).sum()}번')
