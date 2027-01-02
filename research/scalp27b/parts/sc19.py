# To sc17.py and sc18.py, asked by the second reader (2027-01-02 12:16): what the longs and the shorts of the books on coins with Binance data earned from the price and paid in funding and
# costs, each year, for all ages and for coins listed a year or more. A description, no rule, nothing judged. Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sc17 import *
os.makedirs(W+'/p',exist_ok=True)
for t,m in(('있음',has),('있음 1년 이상',has&(age>=365))):
    for b,k in BK.items():
        Z=[]
        for s in SD:R=bt(only(G[s],m),**k);x=100*R['X6'];d=np.diff(np.r_[np.zeros((1,6)),x],axis=0);y=YR[R['a']+np.arange(len(d))];Z.append([d[y==v].sum(0) for v in range(2022,2027)])
        z=np.mean(Z,0);say('==',t,b,'난수 세 벌 평균 %: 해 | 롱 가격 펀딩 비용 = 합 | 숏 가격 펀딩 비용 = 합')
        for v,q in list(zip(range(2022,2027),z))+[('모두',z.sum(0))]:say(f"  {v} | {q[0]:+.0f} {-q[1]:+.0f} {-q[2]:+.0f} = {q[0]-q[1]-q[2]:+.0f} | {q[3]:+.0f} {-q[4]:+.0f} {-q[5]:+.0f} = {q[3]-q[4]-q[5]:+.0f}")
