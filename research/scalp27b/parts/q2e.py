# how much of the result came from coins of which age, by year, for the final rule and for the four-hour round with market orders
from common import *
q=mix(*parts());A=np.exp(ft('age'))/24;B=((0,30,'30일 안'),(30,90,'30~90일'),(90,365,'90일~1년'),(365,1e9,'1년 넘음'))
for t,k in(('1시간 · 지정가 (최종 규칙)',{}),('1시간 · 시장가',dict(emode=0)),('4시간 · 시장가',dict(K=4,emode=0)),('4시간 · 시장가 비용 2배',dict(K=4,emode=0,**TWICE))):
    R=runk(q,ATR,None,2022,2026,**{**RULE,**k});T=R['T'];h=np.minimum(T['e5']//12-H0,len(J)-1);pos=np.array([(np.flatnonzero(J[a]==s)[:1].tolist() or [-1])[0] for a,s in zip(h,T['s'])]);g=pos>=0;ag=np.where(g,A[h,np.maximum(pos,0)],np.nan);y=YR[T['e5']//12];print('==',t,'| 자리를 못 찾은 매매',int((~g).sum()))
    for lo,hi,n in B:
        m=(ag>=lo)&(ag<hi);print(f'  {n:8s} '+' | '.join(f"{v} {int((m&(y==v)).sum()/R['c'])}건 {1e4*T['r'][m&(y==v)].sum()/max(T['w'][m&(y==v)].sum(),1e-9):+.0f}bp {100*T['r'][m&(y==v)].sum():+.0f}%" for v in range(2022,2027))+f" | 모두 {int(m.sum()/R['c'])}건 {1e4*T['r'][m].sum()/T['w'][m].sum():+.0f}bp {100*T['r'][m].sum():+.0f}%",flush=True)
    # longs and shorts of grown coins apart
    m=ag>=365;print('  1년 넘은 코인: 롱',' '.join(f"{v}:{1e4*T['r'][m&(y==v)&(T['d']>0)].sum()/max(T['w'][m&(y==v)&(T['d']>0)].sum(),1e-9):+.0f}bp" for v in range(2022,2027)),'| 숏',' '.join(f"{v}:{1e4*T['r'][m&(y==v)&(T['d']<0)].sum()/max(T['w'][m&(y==v)&(T['d']<0)].sum(),1e-9):+.0f}bp" for v in range(2022,2027)))
