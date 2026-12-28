# Where the money of the lightest model comes from, by what was known when each trade began: how suddenly the coin's trade had grown (its last seven days against its last thirty) and how much it is traded.
# n2f.py found that half of December came from coins that were hardly traded in November; that was seen from the end. Here the same is asked with what is known at the hour, over the five years
from common import *
def J5(k):
    o=ld(f'{k}2022')
    for y in(2025,2026):x=ld(f'{k}{y}');o=np.where(np.isfinite(o),o,x)
    return o
g=clean(J5('g'));grow=np.exp(ft('vs168'));age=np.exp(ft('age'))/24;K4=dict(K=4,emode=0);CASES=(('익절 10%',{}),('익절 없음',dict(tp=0)),('익절 10%, 비용 2배',TWICE),('익절 없음, 비용 2배',dict(tp=0,**TWICE)))
print('상위 100 자리 가운데 (해마다 %): 7일 거래대금이 30일 평균의 2배 이상 / 3배 이상',{int(v):[round(100*float((grow[w][:,:100][J[w][:,:100]>=0]>=x).mean()),1) for x in(2,3)] for v in range(2022,2027) for w in[np.flatnonzero(YR[H0+np.arange(len(J))]==v)[::37]]})
def at(T,A):
    h=np.minimum(T['e5']//12-H0,len(J)-1);p=np.array([(np.flatnonzero(J[x]==s)[:1].tolist() or [-1])[0] for x,s in zip(h,T['s'])]);return np.where(p>=0,A[h,np.maximum(p,0)],np.nan),p
def split(t,R,v,cl):
    T=R['T'];y=YR[T['e5']//12];r=T['r'];w=T['w'];o=[]
    for n,lo,hi in cl:
        m=(v>=lo)&(v<hi)
        if m.any():o.append(f"{n}: {int(m.sum()/R['c']/5)}건/년 {100*r[m].sum()/4.92:+.0f}%/년 (건당 {1e4*r[m].sum()/w[m].sum():+.0f}bp; "+' '.join(f"{q}:{1e4*r[m&(y==q)].sum()/max(w[m&(y==q)].sum(),1e-9):+.0f}" for q in range(2022,2027))+f"; 롱 {1e4*r[m&(T['d']>0)].sum()/max(w[m&(T['d']>0)].sum(),1e-9):+.0f} 숏 {1e4*r[m&(T['d']<0)].sum()/max(w[m&(T['d']<0)].sum(),1e-9):+.0f}; 펀딩 {-1e4*T['fd'][m].sum()/w[m].sum():+.0f})")
    print('  ',t);[print('      ',x) for x in o]
for t,k in CASES:
    R=runk(g,ATR,None,2022,2026,**{**RULE,**K4,**k});a,p=at(R['T'],grow);print('==',t);split('들어갈 때 7일 거래대금 ÷ 30일 평균',R,a,(('1배 미만',0,1),('1~1.5배',1,1.5),('1.5~2배',1.5,2),('2~3배',2,3),('3배 이상',3,1e9)));split('거래대금 순위',R,p,(('1~20위',0,20),('21~50위',20,50),('51~100위',50,100)))
print('== 거래가 갑자기 는 코인을 그 시각에 아는 것만으로 빼면')
for x in(3,2,1.5):
    z=g.copy();z[grow>=x]=np.nan
    for t,k in CASES:go(f'{x}배 이상 제외 · {t}',z,**K4,**k)
z=g.copy();z[(grow>=2)|(age<30)]=np.nan
for t,k in CASES:go(f'2배 이상과 상장 30일 안 제외 · {t}',z,**K4,**k)
print('== 거래대금 상위 50개만');z=g.copy();z[:,50:]=np.nan
for t,k in CASES:go(f'상위 50개만 · {t}',z,**K4,**k)
