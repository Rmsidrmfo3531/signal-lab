# Q2. where the money of the final rule came from, what is left under several burdens at once, and which waiting order the result leans on
from common import *
n_,f_,t_=parts();q=mix(n_,f_,t_);print('나눠 적는 계산기와 원래 계산기:',[alike(q,ATR,hour(2025,m),hour(2025,m)+744,**{**RULE,**k}) for m,k in((3,{}),(9,dict(emode=0)))])
def split(t,R):
    # calendar years, open positions valued at the end of each hour; percent of the money of one side
    x=R['X6']*100;d=np.diff(np.r_[np.zeros((1,6)),x],axis=0);y=YR[R['a']+np.arange(len(x))];print('--',t,'(한 해 몫, %)');print('   해   | 롱: 가격  펀딩  비용  합계 | 숏: 가격  펀딩  비용  합계 | 전체: 가격  펀딩  비용  합계')
    for v in list(np.unique(y))+['전체']:
        z=d[(y==v) if v!='전체' else np.ones(len(y),bool)].sum(0);L=z[0]-z[1]-z[2];S_=z[3]-z[4]-z[5];print(f"   {v} | {z[0]:+7.1f} {-z[1]:+6.1f} {-z[2]:+6.1f} {L:+7.1f} | {z[3]:+7.1f} {-z[4]:+6.1f} {-z[5]:+6.1f} {S_:+7.1f} | {z[0]+z[3]:+7.1f} {-z[1]-z[4]:+6.1f} {-z[2]-z[5]:+6.1f} {L+S_:+7.1f}")
print('== (a) 가격과 펀딩');B=go('다 (기본)',q);split('다 (기본)',B);M=go('다, 시장가',q,emode=0);split('다, 시장가',M)
T=B['T'];print('   펀딩을 받은 매매 %.0f%%, 낸 매매 %.0f%% | 상위 1%% 매매가 낸(받은) 펀딩 몫'%(100*(T['fd']<0).mean(),100*(T['fd']>0).mean()),round(100*float(-np.sort(T['fd'])[-len(T)//100:].sum()),1),round(100*float(-np.sort(T['fd'])[:len(T)//100].sum()),1))
print('== (b) 새 코인을 빼고, 시장가로, 비용 2배를 함께');A=ft('age');age=np.exp(A)/24
for d in(0,30,90):
    z=q.copy();z[age<d]=np.nan
    for t,k in(('지정가',{}),('지정가 비용 2배',TWICE),('시장가',dict(emode=0)),('시장가 비용 2배',dict(emode=0,**TWICE))):go(f'상장 {d}일 이상 · {t}' if d else f'모든 코인 · {t}',z,**k)
print('-- 자리 수를 남은 코인 수에 맞춰 줄였을 때가 아니라, 그대로 두었을 때의 값입니다. 후보 수(상위 100 가운데):',{int(v):[round(float(((J[w]>=0)&(age[w]>=d)&(np.arange(TOP)<100)).sum(1).mean()),1) for d in(0,30,90)] for v in range(2022,2027) for w in [np.flatnonzero(YR[H0+np.arange(len(J))]==v)[::37]]})
print('== (c) 어느 지정가에 기대는가: eps = 가격이 주문을 얼마나 지나가야 체결로 치는가')
for t,k in(('둘 다 0.01% (기본)',{}),('들어가기만 0.1%',dict(eps=1e-3,epst=1e-4)),('익절만 0.1%',dict(eps=1e-4,epst=1e-3)),('둘 다 0.1%',dict(eps=1e-3)),('둘 다 0.05%',dict(eps=5e-4)),('둘 다 0.2%',dict(eps=2e-3)),('들어가기만 0.2%',dict(eps=2e-3,epst=1e-4)),('익절만 0.2%',dict(eps=1e-4,epst=2e-3)),('시장가 + 익절 0.01%',dict(emode=0)),('시장가 + 익절 0.1%',dict(emode=0,epst=1e-3)),('시장가 + 익절 0.2%',dict(emode=0,epst=2e-3)),('지정가 0.01%, 익절 없음',dict(tp=0)),('지정가 0.1%, 익절 없음',dict(tp=0,eps=1e-3)),('시장가, 익절 없음',dict(emode=0,tp=0)),('시장가, 익절 없음, 비용 2배',dict(emode=0,tp=0,**TWICE))):go(t,q,**k)
print('-- 다른 난수로 배운 점수에서도 같은가 (2025, 2026)')
for sd in(10,20):
    z=np.full_like(q,np.nan)
    try:
        for y in(2025,2026):x=np.load(f'{W}/p{sd}_{y}/y{y}_n.npz')['p'],np.load(f'{W}/p{sd}_{y}/y{y}_f.npz')['p'],np.load(f'{W}/p{sd}_{y}/y{y}_net.npz')['p'];m=mix(*x);z=np.where(np.isfinite(z),z,m)
    except FileNotFoundError as e:print('없음',e);continue
    for t,k in(('기본',{}),('들어가기만 0.1%',dict(eps=1e-3,epst=1e-4)),('익절만 0.1%',dict(eps=1e-4,epst=1e-3)),('둘 다 0.1%',dict(eps=1e-3)),('시장가',dict(emode=0)),('시장가 비용 2배',dict(emode=0,**TWICE))):go(f'난수 {sd} · {t}',z,y0=2025,**k)
print('-- 길의 운을 걷어 내고: 점수를 아주 조금씩 흔든(표준편차 0.05) 10번의 평균 ± 표준편차')
def shaken(t,**k):
    o=[]
    for sd in range(10):R=runk(q+.05*np.random.default_rng(sd).standard_normal(q.shape).astype(np.float32),ATR,None,2022,2026,**{**RULE,**k});y=yearly(R);o.append([y[v][0] for v in sorted(y)]+[y[v][1] for v in sorted(y)]);ys=sorted(y)
    o=np.array(o);n=len(ys);print(f"{t:28s} 다섯 해 합 {o[:,:n].sum(1).mean():+.0f}±{o[:,:n].sum(1).std():.0f} | "+' | '.join(f"{v} {o[:,i].mean():+.0f}±{o[:,i].std():.0f} (낙폭 {o[:,n+i].mean():.0f}±{o[:,n+i].std():.0f})" for i,v in enumerate(ys)),flush=True)
for t,k in(('기본',{}),('들어가기만 0.1%',dict(eps=1e-3,epst=1e-4)),('익절만 0.1%',dict(eps=1e-4,epst=1e-3)),('둘 다 0.1%',dict(eps=1e-3)),('시장가 + 익절 0.01%',dict(emode=0)),('시장가 + 익절 0.1%',dict(emode=0,epst=1e-3)),('시장가, 익절 없음',dict(emode=0,tp=0)),('지정가, 익절 없음',dict(tp=0)),('시장가 비용 2배',dict(emode=0,**TWICE))):shaken(t,**k)
# orders that were only just touched: how far did the price go past the waiting price within its hour, and what did those trades bring
import sim as _s
def past(T):
    o=np.zeros(len(T))
    for i,x in enumerate(T):D=_s._d[x['s']];u=x['e5']-S[x['s']][1]*12;b=D[u];o[i]=(x['px']/b[2]-1) if x['d']>0 else (b[1]/x['px']-1)
    return o
g=1e4*past(T);r=1e4*T['r']/T['w'];y=YR[T['e5']//12];print('-- 들어간 봉에서 가격이 주문을 지나간 폭 (bp) 별 건수와 결과')
for lo,hi in((0,2),(2,5),(5,10),(10,20),(20,50),(50,100),(100,1e9)):
    m=(g>=lo)&(g<hi);print(f"   {lo:>3.0f}~{hi if hi<1e8 else 0:<4.0f} {m.sum():6d}건 건당 {r[m].mean():+5.0f}bp 몫 {100*T['r'][m].sum()/T['r'].sum():4.0f}% | 해마다 건당 "+' '.join(f'{v}:{r[m&(y==v)].mean():+.0f}({(m&(y==v)).sum()})' for v in range(2022,2027)))
print('== 새 코인: 석 달마다 상위 100 자리 가운데 몫과, 그 석 달 손익 가운데 몫');h=np.minimum(T['e5']//12-H0,len(J)-1);pos=np.array([(np.flatnonzero(J[a]==s)[:1].tolist() or [-1])[0] for a,s in zip(h,T['s'])]);ag=np.where(pos>=0,age[h,np.maximum(pos,0)],np.nan);mq=(MO[H0+np.arange(len(J))]//3);tq=mq[h]
for v in np.unique(mq)[np.unique(mq)>=(2022-1970)*4]:
    w=np.flatnonzero(mq==v)[::29];s=(J[w]>=0)&(np.arange(TOP)<100);a=age[w][s];m=tq==v;c=lambda lo,hi:(100*((a>=lo)&(a<hi)).mean(),100*T['r'][m&(ag>=lo)&(ag<hi)].sum(),int((m&(ag>=lo)&(ag<hi)).sum()));k=[c(0,30),c(30,90),c(90,1e9)];print(f"   {1970+v//4}년 {v%4+1}분기 자리 {s.sum(1).mean():4.0f}개 | 30일 안 {k[0][0]:4.1f}% → {k[0][1]:+5.0f}% ({k[0][2]}건) | 30~90일 {k[1][0]:4.1f}% → {k[1][1]:+5.0f}% ({k[1][2]}건) | 90일 넘음 {k[2][0]:4.1f}% → {k[2][1]:+5.0f}% ({k[2][2]}건)")
for t,R in(('기본',B),('시장가',M)):print('DAY',t,'|',base64.b64encode(np.round(np.diff(np.r_[0,R['E'][23::24]])*1e4).astype('<i2').tobytes()).decode())
