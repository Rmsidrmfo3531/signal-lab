# the same learning on the repaired bars, price and volume measures only
import os;os.environ['NOFLOW']='1'
from learn import *
from sim import *
Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9);P={}
for h in(4,8,12,24,48):P[h]=walk(h);save(f'n{h}',P[h]);print(f'== {h}h',tm(),'|',ic(P[h],h));show(f'n{h} 1시간마다',runk(P[h],ATR,K=1))
for nm,hs in(('4+12+24',(4,12,24)),('8+24',(8,24)),('4+8+12+24',(4,8,12,24)),('8+12+24',(8,12,24)),('12+24',(12,24)),('12+48',(12,48)),('4+12+48',(4,12,48)),('4+8+12+24+48',(4,8,12,24,48))):
    q=sum(Z(P[h]) for h in hs);save('nmix_'+nm.replace('+','_'),q);print(nm,ic(q,12))
    for K in(1,4):show(f'  섞음 {nm} {K}h',runk(q,ATR,K=K))
