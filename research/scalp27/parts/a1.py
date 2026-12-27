from learn import *
from sim import *
P={}
for h in(12,4,24):
    P[h]=walk(h);save(f'h{h}',P[h]);print(f'== 배움 {h}h',tm());[print(f'  순위 상관 {q}h 뒤:',ic(P[h],q)) for q in(1,4,12,24)]
    if h==12:o=np.argsort(-walk.im);print('  많이 쓴 지표:',' '.join(f'{COL[i]}' for i in o[:40]))
    for K in(1,2,4,8,12,24):show(f'h{h} {K}시간마다',runk(P[h],ATR,K=K))
Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
q=Z(P[4])+Z(P[12])+Z(P[24]);save('mix',q)
for K in(1,4,12):show(f'셋 섞음 {K}시간마다',runk(q,ATR,K=K))
