# the price measures alone, learnt deeper, more often and more seldom; judged with the trading rule of the centre (2022-2024 only)
import os;os.environ['NOFLOW']='1'
from learn import *
from sim import *
Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9);C1=dict(K=1,emode=2,elim=.5,etime=12,tp=.1,ref=1);OUT={}
def two(nm,q):print(nm,ic(q,12));show('  지정가',runk(q,ATR,**C1));show('  시장가',runk(q,ATR,**{**C1,'emode':0}));show('  4시간마다',runk(q,ATR,**{**C1,'K':4}));show('  엄격',runk(q,ATR,**{**C1,'eps':1e-3}))
deep=dict(num_leaves=63,learning_rate=.02,min_data_in_leaf=1500,feature_fraction=.2)
old=sum(Z(load(f'n{h}')) for h in(4,12,24));two('지금 (4+12+24)',old)
def mixof(nm,**a):
    P=[]
    for h in(4,12,24):p=walk(h,**a);save(f'{nm}{h}',p);P.append(Z(p));print('  ',nm,h,tm(),flush=True)
    q=sum(P);save(f'{nm}mix',q);two(nm,q);return q
a=mixof('d',trees=500,par=deep);two('지금 + 깊게',Z(old)+Z(a))
b=mixof('y',step=12);two('일 년에 한 번만 배움',b)
c=mixof('m',step=1,seeds=1);two('달마다 배움',c)
e=mixof('w2',back=17520);two('최근 2년만 배움',e)
