# Q4, the lighter models of q4b.py over the five years in one run (as every other table), with the same burdens, and averaged over slightly shaken scores
from common import *
n_,f_,t_=parts()
def J5(k):
    o=ld(f'{k}2022')
    for y in(2025,2026):x=ld(f'{k}{y}');o=np.where(np.isfinite(o),o,x)
    return o
g,gs,ns=J5('g'),J5('gs'),J5('ns');SC={'가: 셋 다 (최종)':mix(n_,f_,t_),'나: 신경망 없이':clean(Z(n_)+Z(f_)),'다: 신경망·현물 없이 (LightGBM 두 벌)':clean(Z(n_)+Z(g)),'라: 신경망·현물 없이 (LightGBM 한 벌)':clean(g),'마: 다에서 2시간 안 지표도 없이':clean(Z(ns)+Z(gs))}
print('쓰는 점수 칸이 같은가',{a[:1]:int(np.isfinite(z).sum()) for a,z in SC.items()});age=np.exp(ft('age'))/24
for a,z in SC.items():
    print('==',a);z30=z.copy();z30[age<30]=np.nan
    for K in(1,4):
        for t,q,k in(('지정가',z,{}),('시장가',z,dict(emode=0)),('시장가 비용 2배',z,dict(emode=0,**TWICE)),('시장가, 익절 없음, 비용 2배',z,dict(emode=0,tp=0,**TWICE)),('지정가 eps 0.1%',z,dict(eps=1e-3)),('상장 30일 이상 · 시장가 비용 2배',z30,dict(emode=0,**TWICE))):go(f'{K}시간 · {t}',q,K=K,**k)
print('-- 점수를 아주 조금씩 흔든(표준편차 0.05) 8번의 평균 ± 표준편차, 4시간마다 시장가')
for a,z in SC.items():
    for t,k in(('시장가',{}),('시장가 비용 2배',TWICE)):
        o=[]
        for sd in range(8):R=runk(z+.05*np.random.default_rng(sd).standard_normal(z.shape).astype(np.float32),ATR,None,2022,2026,**{**RULE,'K':4,'emode':0,**k});y=yearly(R);o.append([y[v][0] for v in sorted(y)]+[y[v][1] for v in sorted(y)])
        o=np.array(o);print(f"{a} · {t} 다섯 해 합 {o[:,:5].sum(1).mean():+.0f}±{o[:,:5].sum(1).std():.0f} | "+' | '.join(f"{v} {o[:,i].mean():+.0f}±{o[:,i].std():.0f} (낙폭 {o[:,5+i].mean():.0f})" for i,v in enumerate(range(2022,2027))),flush=True)
z=lambda p,q:(lambda m:round(float(np.corrcoef(p[m],q[m])[0,1]),3))(np.isfinite(p)&np.isfinite(q));K_=list(SC);print('점수끼리의 상관 (가와)',{k[:1]:z(SC[K_[0]],SC[k]) for k in K_[1:]})
