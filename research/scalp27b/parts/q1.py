# Q1. 2026-12-01 ~ 12-26 with the model of the fourth quarter (learnt on what was over two days before 2026-10-01) and the final rule as it is
import os,sys,subprocess
D0=int(os.environ.get('D0',51840));D1=int(os.environ.get('NH'));M0=int(os.environ.get('M0',(2026-1970)*12+9));py=lambda *a,**e:subprocess.run([sys.executable,'-u',*map(str,a)],check=True,env=dict(os.environ,**e))
for sd in(0,10,20) if not os.environ.get('SKIP') else():
    for k in('n','f','net'):py('lastq.py',k,M0,SEED0=str(sd))
from common import *
from collections import Counter
score=lambda sd:(lambda x:clean(Z(ld(f'q{M0}_n{x}'))+Z(ld(f'q{M0}_f{x}'))+.5*Z(ld(f'q{M0}_net{x}'))))(f'_{sd}' if sd else '')
q=score(0)
# the scores of October and November must be those of the run that is being checked
a,b=D0-H0-61*24,D0-H0
for k in('n','f','net'):
    try:
        x=ld(f'q{M0}_{k}')[a:b];y=ld(f'y2026_{k}')[a:b];m=np.isfinite(x)&np.isfinite(y);print('10~11월 점수가 지난번과 같은가',k,'상관',round(float(np.corrcoef(x[m],y[m])[0,1]),6),'칸',int(m.sum()),'한쪽에만 있는 칸',int((np.isfinite(x)!=np.isfinite(y)).sum()))
    except StopIteration:print('지난 점수 없음',k)
def dec(t,z,**k):
    R=runk(z,ATR,None,a=D0,b=D1,**{**RULE,**k});E=R['E'];T=R['T'];pk=np.maximum.accumulate(np.maximum(E,0));days=len(E)/24;w=T['r'][T['r']>0].sum();l=-T['r'][T['r']<=0].sum();op=R['X6'][-1];dy=np.diff(np.r_[0,E[23::24]])
    print(f"{t:28s} 수익 {100*E[-1]:+6.1f}% 낙폭 {100*(pk-E).max():5.1f}% (봉 안 {100*(pk-R['LO']).max():.1f}%) 매매 {len(T)/R['c']:.0f}건 승률 {100*(T['r']>0).mean():.0f}% 손익비 {w/max(l,1e-9):.2f} 건당 {1e4*T['r'].sum()/T['w'].sum():+.0f}bp 롱 {100*(op[0]-op[1]-op[2]):+.1f}% 숏 {100*(op[3]-op[4]-op[5]):+.1f}% 이익 난 날 {(dy>0).sum()}/{len(dy)} 평균 금액 {R['G'].mean():.2f}배")
    return R
CASES=(('지정가 (기본)',{}),('시장가',dict(emode=0)),('지정가 eps 0.1%',dict(eps=1e-3)),('지정가 비용 2배',TWICE),('시장가 비용 2배',dict(emode=0,**TWICE)))
print(f'== {np.datetime64("2021-01-01T00")+np.timedelta64(D0,"h")} ~ {np.datetime64("2021-01-01T00")+np.timedelta64(D1,"h")} (UTC), 빈손으로 시작, 롱 1배 + 숏 1배')
for t,k in CASES:
    R=dec(t,q,**k);print('    ',coins(R))
    if not k:
        print('     나간 이유',dict(Counter(chr(x) for x in R['T']['why'])),'| 날마다 %',' '.join(f'{100*x:+.1f}' for x in np.diff(np.r_[0,R['E'][23::24]])));x=R['X6'][-1]*100;print(f'     나눠 보기: 롱 가격 {x[0]:+.1f} 펀딩 {-x[1]:+.1f} 비용 {-x[2]:+.1f} | 숏 가격 {x[3]:+.1f} 펀딩 {-x[4]:+.1f} 비용 {-x[5]:+.1f}');B=R
print('-- 다시 배운 점수 (난수 10, 20)')
for sd in(10,20):
    for t,k in CASES:dec(f'난수 {sd} {t}',score(sd),**k)
print('-- 10월 1일부터 이어서 돌린 뒤 12월 몫만')
for t,k in CASES:
    R=runk(q,ATR,None,a=D0-61*24,b=D1,**{**RULE,**k});E=R['E'];n=61*24;print(f"{t:28s} 10월 {100*E[31*24-1]:+.1f}% 11월 {100*(E[n-1]-E[31*24-1]):+.1f}% 12월 {100*(E[-1]-E[n-1]):+.1f}%")
A=np.exp(ft('age'))/24;w=np.arange(D0-H0,D1-H0);ok=(J[w]>=0)&(np.arange(TOP)<100);ag=A[w][ok];print('12월에 후보였던 자리(상위 100): 시간당 코인 수',round(float(ok.sum(1).mean()),1),'상장 30일 안',round(100*float((ag<30).mean()),1),'% 30~90일',round(100*float(((ag>=30)&(ag<90)).mean()),1),'% 90일~1년',round(100*float(((ag>=90)&(ag<365)).mean()),1),'%')
last=D0-H0-1;end=[(nm[i],int(np.flatnonzero(J[last]==i)[0])+1) for i,(a_,h0_,h1_) in enumerate(S) if D0-2<=h1_<=D0 and (J[last]==i).any()];go_on=sum(h1_>D0 for _,_,h1_ in S);print('11월 끝까지 값이 있고 12월에 끊긴 코인 가운데 그때 상위 150위 안이던 것:',end,'| 12월까지 이어진 코인',go_on,'| 12월 하순까지 값이 다 있는 코인',sum(h1_>=D1-24 for _,_,h1_ in S))
T=B['T'];h=np.minimum(T['e5']//12-H0,len(J)-1);pos=np.array([(np.flatnonzero(J[x]==s)[:1].tolist() or [-1])[0] for x,s in zip(h,T['s'])]);g=pos>=0;ag=A[h[g],pos[g]];r=1e4*T['r'][g]/T['w'][g]
for n,lo,hi in(('30일 안',0,30),('30~90일',30,90),('90일~1년',90,365),('1년 넘음',365,1e9)):m=(ag>=lo)&(ag<hi);print('   매매한 코인의 나이',n,int(m.sum()),'건',f'건당 {r[m].mean():+.0f}bp' if m.any() else '')
from slow import same
print('따로 짠 계산기와 대조 (12월):',same(q,ATR,D0,D1,**RULE),'|',same(q,ATR,D0,D1,**{**RULE,'emode':0}));print('나눠 적는 계산기:',alike(q,ATR,D0,D1,**RULE))
print('DAY 12월 |',base64.b64encode(np.round(np.diff(np.r_[0,B['E'][23::24]])*1e4).astype('<i2').tobytes()).decode())
