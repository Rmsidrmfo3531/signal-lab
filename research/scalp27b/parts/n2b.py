# Neon's question of the evening of 2026-12-28, (b): 2026-12-01 ~ 12-26 without the coins whose traded money at Gate jumped against Binance's from 12-04 on. Nothing is learnt again: the scores of q1.py and q1b.py
import os,sys,subprocess
from collections import Counter
from common import *
D0,D1,M0=51840,52464,(2026-1970)*12+9;D4=D0+72;SEEDS=(0,10,20);x_=lambda s:f'_{s}' if s else '';L_=lambda k,s:ld(f'q{M0}_{k}{x_(s)}');G=[a.rsplit('.',1)[0] for a in NM]
FULL={s:mix(L_('n',s),L_('f',s),L_('net',s)) for s in SEEDS};LITE={s:clean(L_('g',s)) for s in SEEDS}
# traded money by the hour at both places, from 11-04 on (thirty days before the change, 26 days of December)
A0=D4-720;n=D1-A0;gate={};bina={}
for (s,h0,h1),g in zip(S,G):
    if h1<=A0:continue
    v=np.load(f'{W}/h/{s}.npy',mmap_mode='r')[:,4];o=gate.setdefault(g,np.zeros(n));a=max(h0,A0);b=min(h1,D1);o[a-A0:b-A0]+=np.asarray(v[a-h0:b-h0],np.float64)
for g in gate:
    f=f'{W}/b/{g}.npy'
    if os.path.exists(f):bina[g]=np.nan_to_num(np.load(f,mmap_mode='r')[A0:D1,1].astype(np.float64))
def jump(g,a,b,c=A0,d=D4):
    # Gate's share of [a,b) over its share of [c,d)
    if g not in bina:return np.nan
    p,q=gate[g],bina[g];P0,Q0,P1,Q1=p[c-A0:d-A0].sum(),q[c-A0:d-A0].sum(),p[a-A0:b-A0].sum(),q[a-A0:b-A0].sum();u,w=(d-c)/24,(b-a)/24;return (P1/Q1)/(P0/Q0) if P0/u>=2e5 and Q0/u>=1e5 and Q1/w>=1e5 else np.nan
seen=np.unique(J[D0-H0:D1-H0][:,:100]);seen=sorted({G[s] for s in seen if s>=0});JP={g:jump(g,D4,D1) for g in seen};V=np.array([JP[g] for g in seen]);ok=np.isfinite(V)
print(f'12월에 상위 100위에 한 번이라도 든 코인 {len(seen)}개, 비율을 잴 수 있는 것 {ok.sum()}개 (못 재는 것: {", ".join(g[:-5] for g,o in zip(seen,ok) if not o)})');print('12-04~26의 Gate/바이낸스 비율 ÷ 11-04~12-03의 비율, 분위 5·25·50·75·95 %',np.round(np.percentile(V[ok],[5,25,50,75,95]),2).tolist(),'| 3배 넘게',int((V[ok]>3).sum()),'2배 넘게',int((V[ok]>2).sum()),'5배 넘게',int((V[ok]>5).sum()))
day=lambda g:max([jump(g,a,a+24) for a in range(D4,D1,24)],key=lambda v:-1 if not np.isfinite(v) else v)
SETS={'3배 넘게 뛴 코인':{g for g in seen if JP[g]>3},'2배 넘게 뛴 코인':{g for g in seen if JP[g]>2},'5배 넘게 뛴 코인':{g for g in seen if JP[g]>5},'앞선 보고서의 잣대 (11-18~12-01 대비 12-05~12에 3배)':{g for g in seen if jump(g,D0+96,D0+288,D0-13*24,D0+24)>3},'하루라도 3배를 넘은 코인':{g for g in seen if day(g)>3},'3배 넘게 뛴 코인 + 비율을 못 재는 코인':{g for g in seen if not JP[g]<=3}}
for t,s in SETS.items():print('  ',t,len(s),'개')
E3=SETS['3배 넘게 뛴 코인'];o=sorted(E3,key=lambda g:-JP[g]);print('3배 넘게 뛴 코인과 배수:',', '.join(f'{g[:-5]} {JP[g]:.1f}' for g in o));print('JUMP',json.dumps({g:round(float(JP[g]),3) for g in seen if np.isfinite(JP[g])}))
gi=np.array(G);seat=lambda s:np.isin(J,np.flatnonzero(np.isin(gi,list(s))))
def without(z,s,frm=D0-1):z=z.copy();m=seat(s);m[:frm-H0]=False;z[m]=np.nan;return z
def refill(z):
    # the hundred most traded of what is left, instead of what is left of the hundred
    z=z.copy();c=np.cumsum(np.isfinite(z),1);z[c>100]=np.nan;return z
def dec(z,a=D0,b=D1,**k):
    R=runk(z,ATR,None,a=a,b=b,**{**RULE,**k});E=R['E'];T=R['T'];pk=np.maximum.accumulate(np.maximum(E,0));op=R['X6'][-1];n=72 if a==D0 else 0;return np.array([100*E[-1],100*(pk-E).max(),len(T)/R['c'],100*(T['r']>0).mean(),1e4*T['r'].sum()/T['w'].sum(),100*(op[0]-op[1]-op[2]),100*(op[3]-op[4]-op[5]),100*(E[-1]-(E[n-1] if n else 0))]),R
w=np.arange(D4-H0,D1-H0);print('12-04 뒤 상위 100 자리 가운데 3배 넘게 뛴 코인의 몫 %.1f%%, 2배 넘게 %.1f%%'%tuple(100*float(seat(SETS[t])[w][:,:100].sum()/(J[w][:,:100]>=0).sum()) for t in('3배 넘게 뛴 코인','2배 넘게 뛴 코인')),'| 남는 후보 수(시간당)',round(float((np.isfinite(FULL[0][w][:,:100])&~seat(E3)[w][:,:100]).sum(1).mean()),1))
BIG=[('최종 · '+t,FULL,k) for t,k in(('지정가 (기본)',{}),('시장가',dict(emode=0)),('지정가 eps 0.1%',dict(eps=1e-3)),('지정가 비용 2배',TWICE),('시장가 비용 2배',dict(emode=0,**TWICE)))];K4=dict(K=4,emode=0);LT=[('가벼운 모델 4시간 시장가 · '+t,LITE,{**K4,**k}) for t,k in(('익절 10%',{}),('익절 10%, 비용 2배',TWICE),('익절 없음',dict(tp=0)),('익절 없음, 비용 2배',dict(tp=0,**TWICE)))];CASES=BIG+LT
def row(t,f,k,**e):
    o=np.array([dec(f(sd),**{**k,**e})[0] for sd in SEEDS]);a=o.mean(0);print(f"  {t:44s} 수익 {' / '.join(f'{v:+.1f}' for v in o[:,0])} → 평균 {a[0]:+.1f}% 낙폭 {a[1]:.1f}% 매매 {a[2]:.0f}건 승률 {a[3]:.0f}% 건당 {a[4]:+.0f}bp 롱 {a[5]:+.1f} 숏 {a[6]:+.1f} | 12-04 뒤 몫 {a[7]:+.1f}",flush=True);return o
print('== 12월 1~26일, 빈손으로 시작, 난수 세 벌 (0 / 10 / 20)');B={}
for t,Z_,k in CASES:
    print('--',t);B[t]=row('그대로',lambda s:Z_[s],k)
    for u,s in SETS.items():row(u+' 제외',lambda q:without(Z_[q],s),k)
    row('3배 넘게 뛴 코인 제외, 빈자리는 다음 순위로 (상위 100 다시)',lambda q:refill(without(Z_[q],E3)),k,top=150)
    row('3배 넘게 뛴 코인을 12-04부터만 제외',lambda q:without(Z_[q],E3,D4),k)
# known at the hour only: Gate's share of the last 24 hours against that of 11-04 ~ 12-03
last=np.full((n,len(NM)),np.nan,np.float32);cs=lambda v:np.r_[0,np.cumsum(v)]
for i,g in enumerate(G):
    if g not in bina or gate[g][:720].sum()/30<2e5 or bina[g][:720].sum()/30<1e5:continue
    p,q=cs(gate[g]),cs(bina[g]);h=np.arange(24,n+1);r=(p[h]-p[h-24])/np.maximum(q[h]-q[h-24],1);last[h-1,i]=r/(gate[g][:720].sum()/bina[g][:720].sum())
def causal(z,x=3):
    z=z.copy()
    for h in range(D4+1,D1+1):
        a=h-H0;j=J[a];m=(j>=0)&(last[h-1-A0][np.maximum(j,0)]>x);z[a][m]=np.nan
    return z
print('== 그 시각까지 아는 것만으로: 직전 24시간 비율이 기준의 3배를 넘은 동안 제외')
for t,Z_,k in CASES:row(t,lambda s:causal(Z_[s]),k)
print('== 그대로 돌린 매매를 코인으로 나눠 보면 (난수 세 벌 평균)')
for t,Z_,k in(CASES[0],CASES[1],LT[0],LT[2]):
    o=[]
    for sd in SEEDS:
        T=dec(Z_[sd],**k)[1]['T'];m=np.isin(nm[T['s']],list(E3));o.append([len(T),m.sum(),100*T['r'][m].sum(),1e4*T['r'][m].sum()/max(T['w'][m].sum(),1e-9),100*T['r'][~m].sum(),1e4*T['r'][~m].sum()/T['w'][~m].sum(),100*T['r'][m&(T['e5']>=D4*12)].sum()])
    a=np.mean(o,0);c=4 if k.get('K')==4 else 1;print(f"  {t}: 3배 넘게 뛴 코인 {a[1]/c:.0f}건 {a[2]:+.1f}% (건당 {a[3]:+.0f}bp, 12-04 뒤 들어간 것 {a[6]:+.1f}%) | 나머지 {(a[0]-a[1])/c:.0f}건 {a[4]:+.1f}% (건당 {a[5]:+.0f}bp)")
print('== 비교: 같은 개수의 코인을 아무렇게나 골라 빼면 (200번)');rng=np.random.default_rng(3)
for t,Z_,k in(CASES[1],LT[0],LT[2]):
    r=np.array([dec(without(Z_[0],set(rng.choice(seen,len(E3),replace=False))),**k)[0][0] for _ in range(200)]);b=B[t][0,0];e=dec(without(Z_[0],E3),**k)[0][0];print(f"  {t}: 그대로 {b:+.1f}%, 3배 제외 {e:+.1f}%, 아무렇게나 {len(E3)}개 제외 평균 {r.mean():+.1f}% (5~95% {np.percentile(r,5):+.1f}~{np.percentile(r,95):+.1f}), 3배 제외보다 나쁜 것 {100*(r<e).mean():.0f}%",flush=True)
print('== 12월 1~3일과 4~26일, 10·11월 (10월 1일부터 이어서, 난수 0, 3배 넘게 뛴 코인은 석 달 모두 제외)')
for t,Z_,k in(CASES[0],CASES[1],LT[0],LT[2]):
    for u,z in(('그대로',Z_[0]),('제외',without(Z_[0],E3,D0-61*24-1))):E=runk(z,ATR,None,a=D0-61*24,b=D1,**{**RULE,**k})['E'];p=[0,31*24,61*24,64*24,len(E)];v=[100*((E[b-1])-(E[a-1] if a else 0)) for a,b in zip(p,p[1:])];print(f"  {t} {u}: 10월 {v[0]:+.1f} 11월 {v[1]:+.1f} 12월 1~3일 {v[2]:+.1f} 4~26일 {v[3]:+.1f}")
from slow import same
print('따로 짠 계산기 (가벼운 모델, 익절 없음, 3배 제외):',same(without(LITE[0],E3),ATR,D0,D1,**{**RULE,**K4,'tp':0,'off':1}))
