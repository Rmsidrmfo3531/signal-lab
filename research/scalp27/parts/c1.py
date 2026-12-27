# with the Binance flows added
from learn import *
from sim import *
assert M2>0
Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9);P={}
for h in(4,8,12,24,48):
    P[h]=walk(h);save(f'f{h}',P[h]);print(f'== {h}h',tm(),'|',ic(P[h],h));show(f'f{h} 1시간마다',runk(P[h],ATR,K=1))
    if h==12:o=np.argsort(-walk.im);print('  많이 쓴 지표:',' '.join(f'{COL[i]}' for i in o[:60]));print('  수급 지표 몫 %.0f%%'%(100*walk.im[2*NF+1:].sum()/walk.im.sum()))
for nm,hs in(('4+12+24',(4,12,24)),('4+8+12+24',(4,8,12,24)),('4+12+48',(4,12,48)),('4+8+12+24+48',(4,8,12,24,48))):
    q=sum(Z(P[h]) for h in hs);save('fmix_'+nm.replace('+','_'),q);print(nm,ic(q,12))
    for K in(1,4):show(f'  섞음 {nm} {K}h',runk(q,ATR,K=K))
