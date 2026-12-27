# Q4, to tell the four-hour round from the waiting order: each of the four starting hours by itself, the burdens on it, and what waiting orders miss
from common import *
n_,f_,t_=parts();q=mix(n_,f_,t_);age=np.exp(ft('age'))/24
print('== 4시간마다, 시작 시각 넷을 따로 (네 벌로 나눠 돌리지 않고 한 시각만 쓰면)')
for t,k in(('시장가',dict(emode=0)),('지정가',{})):
    for o in range(4):R=runk(q,ATR,None,2022,2026,offs=[o],**{**RULE,'K':4,**k});line(f'{t} · UTC {o}시부터 4시간마다',R)
print('== 4시간마다 시장가에 부담을 더하면');z30=q.copy();z30[age<30]=np.nan;z90=q.copy();z90[age<90]=np.nan
for t,z,k in(('시장가',q,{}),('시장가 비용 2배',q,TWICE),('시장가, 익절 없음',q,dict(tp=0)),('시장가, 익절 없음, 비용 2배',q,dict(tp=0,**TWICE)),('상장 30일 이상 · 시장가',z30,{}),('상장 30일 이상 · 시장가 비용 2배',z30,TWICE),('상장 90일 이상 · 시장가',z90,{}),('상장 90일 이상 · 시장가 비용 2배',z90,TWICE),('지정가, 못 들어가면 60분 뒤 시장가',q,dict(emode=1))):go(t,z,**{'K':4,'emode':0,**k})
print('== 왜 4시간 + 지정가가 2025년에 약한가: 채워진 금액과, 못 들어간 주문');import sim as _s
for K in(1,4):
    for t,k in(('지정가',{}),('시장가',dict(emode=0))):
        R=runk(q,ATR,None,2022,2026,**{**RULE,'K':K,**k});y=YR[R['a']+np.arange(len(R['G']))];d=np.diff(R['E'],prepend=0);print(f'   {K}시간 {t}: 들고 있던 금액(롱+숏, 꽉 차면 2배)',' '.join(f'{v}:{R["G"][y==v].mean():.2f}' for v in range(2022,2027)),'| 금액 1배당 한 해 몫 %',' '.join(f'{v}:{100*d[y==v].sum()/R["G"][y==v].mean():.0f}' for v in range(2022,2027)))
print('== 보낸 지정가 가운데 60분 안에 체결된 것과 안 된 것의 24시간 뒤 (정각 5분 뒤 가격부터 bp, 부호는 우리 쪽이 +)');Y=np.load(W+'/Y.npy',mmap_mode='r')
for v in range(2022,2027):
    w=np.flatnonzero(YR[H0+np.arange(len(J))]==v)[::5];a=[];b=[]
    for i in w:
        s=q[i,:100];k=np.flatnonzero(np.isfinite(s))
        if len(k)<25 or not i<len(J)-1:continue
        o=k[np.argsort(s[k])]
        for d,g in((1,o[-12:]),(-1,o[:12])):
            for j in g:
                D=_s._d[J[i,j]];u=(H0+i)*12+1-S[J[i,j]][1]*12
                if u+12>=len(D) or not np.isfinite(Y[i,j,5,0]):continue
                L_=D[u,0]*(1-d*.5*ATR[i,j]);x=D[u:u+12];hit=(x[:,2].min()<L_*(1-1e-4)) if d>0 else (x[:,1].max()>L_*(1+1e-4));(a if hit else b).append(1e4*d*float(np.clip(Y[i,j,5,0],-.8,3)))
    print(f'   {v} 체결 {100*len(a)/(len(a)+len(b)):.0f}% → 평균 {np.mean(a):+.0f}bp | 안 됨 → 평균 {np.mean(b):+.0f}bp',flush=True)
