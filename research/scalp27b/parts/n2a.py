# Neon's question of the evening of 2026-12-28, (a): the lightest model (one LightGBM set, no spot market, no neural net) every four hours at the market
# without the fixed profit target, when only coins listed for 30 / 90 days or more are allowed and the costs are double, both at once. Then the same with two other sets of dice. NEEDS_FLOW
import sys,subprocess,os
if len(sys.argv)>1:
    from learn import *
    SPOT={'sb4','sb24','sb168','ss24','ss168','ssd'};Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9);keep=lambda c:c=='k' or c[2:] not in SPOT;tot=0;print('쓰는 값',sum(map(keep,COL)),'/',len(COL),'난수',SD0,flush=True)
    for h in(4,12,24):p=walk(h,int(os.environ.get("LY",2022)),2026,trees=int(os.environ.get("TREES",250)),feats=keep);tot=tot+Z(p);print("g",h,tm(),flush=True)
    save(f'gall_{SD0}',tot);sys.exit()
from common import *
n_,f_,t_=parts();age=np.exp(ft('age'))/24
def J5(k):
    o=ld(f'{k}2022')
    for y in(2025,2026):x=ld(f'{k}{y}');o=np.where(np.isfinite(o),o,x)
    return o
SC={'라 (LightGBM 한 벌)':clean(J5('g')),'가 (셋 다, 최종)':mix(n_,f_,t_)};K4=dict(K=4,emode=0);CELLS=[(d,t,k) for d in(0,30,90) for t,k in(('익절 10%',{}),('익절 10%, 비용 2배',TWICE),('익절 없음',dict(tp=0)),('익절 없음, 비용 2배',dict(tp=0,**TWICE)))]
old=lambda z,d:np.where(age<d,np.nan,z) if d else z;nam=lambda d,t:f"{f'상장 {d}일 이상' if d else '모든 코인'} · {t}";KEY=[c for c in CELLS if c[0] and c[1]=='익절 없음, 비용 2배']
print('== 4시간마다 시장가: 상장 기간 × 익절 × 비용')
for a,z in SC.items():
    print('--',a)
    for d,t,k in CELLS:go(nam(d,t),old(z,d),**K4,**k)
def split(t,R):
    x=R['X6']*100;d=np.diff(np.r_[np.zeros((1,6)),x],axis=0);y=YR[R['a']+np.arange(len(x))];print('  ',t,'| 해: 롱 가격 펀딩 비용 = 합 / 숏 가격 펀딩 비용 = 합 / 전체')
    for v in list(np.unique(y))+['전체']:
        z=d[(y==v) if v!='전체' else np.ones(len(y),bool)].sum(0);L=z[0]-z[1]-z[2];S_=z[3]-z[4]-z[5];print(f"     {v}: {z[0]:+7.1f} {-z[1]:+6.1f} {-z[2]:+6.1f} = {L:+7.1f} / {z[3]:+7.1f} {-z[4]:+6.1f} {-z[5]:+6.1f} = {S_:+7.1f} / {L+S_:+7.1f}")
def months(R):
    d=np.diff(R['E'],prepend=0);m=MO[R['a']+np.arange(len(d))];u=np.unique(m);v=np.array([100*d[m==q].sum() for q in u]);o=np.argsort(v);n=lambda q:f'{1970+q//12}-{q%12+1:02d}';s=np.convolve(v,np.ones(12),'valid');return f"이익 난 달 {(v>0).sum()}/{len(v)}, 나쁜 달 "+', '.join(f'{n(u[i])} {v[i]:+.0f}' for i in o[:5])+f', 가장 나쁜 열두 달 {s.min():+.0f} ({n(u[int(s.argmin())])}부터)'
print('== 두 조건을 함께 건 칸 자세히 (비용 2배, 익절 없음)')
for a,z in SC.items():
    for d,t,k in KEY:
        R=runk(old(z,d),ATR,None,2022,2026,**{**RULE,**K4,**k});print('--',a,nam(d,t));split('몫',R);T=R['T'];fd=T['fd'];s=T['d']<0;n1=max(int(s.sum())//100,1);print('     ',months(R),'|',coins(R));print(f"      숏 펀딩: 낸 것 {100*fd[s&(fd>0)].sum():.0f}% 받은 것 {-100*fd[s&(fd<0)].sum():.0f}%, 가장 많이 낸 숏 1% ({n1}건)가 {100*np.sort(fd[s])[-n1:].sum():.0f}% | 손절 {100*np.mean(T['why']==ord('S')):.1f}% | 보유 가운데 값 {np.median(T['x5']-T['e5'])/12:.0f}시간, 평균 {np.mean(T['x5']-T['e5'])/12:.0f}시간");print('      시작 시각 넷을 따로',' · '.join((lambda s:f"UTC {o}시 연 {s['ann']:+.0f}% (낙폭 {s['mdd']:.0f})")(st(runk(old(z,d),ATR,None,2022,2026,offs=[o],**{**RULE,**K4,**k}))) for o in range(4)));print('DAY',a[:1],d,'|',base64.b64encode(np.round(np.diff(np.r_[0,R['E'][23::24]])*1e4).astype('<i2').tobytes()).decode())
def shaken(t,z,**k):
    o=[]
    for sd in range(8):R=runk(z+.05*np.random.default_rng(sd).standard_normal(z.shape).astype(np.float32),ATR,None,2022,2026,**{**RULE,**K4,**k});y=yearly(R);o.append([y[v][0] for v in sorted(y)]+[y[v][1] for v in sorted(y)]+[st(R)['mdd'],st(R)['avg']])
    o=np.array(o);print(f"{t:44s} 다섯 해 합 {o[:,:5].sum(1).mean():+.0f}±{o[:,:5].sum(1).std():.0f} 전체 낙폭 {o[:,10].mean():.0f} 건당 {o[:,11].mean():+.0f}bp | "+' | '.join(f"{v} {o[:,i].mean():+.0f}±{o[:,i].std():.0f} (낙폭 {o[:,5+i].mean():.0f})" for i,v in enumerate(range(2022,2027))),flush=True)
print('== 점수를 아주 조금씩 흔든(표준편차 0.05) 8번의 평균')
for a,z in SC.items():
    for d,t,k in[c for c in CELLS if '비용 2배' in c[1]]:shaken(f'{a[:1]} · {nam(d,t)}',old(z,d),**k)
from slow import same
z=SC['라 (LightGBM 한 벌)']
for (y,m),(d,t,k) in zip(((2023,2),(2024,6),(2025,4),(2025,11),(2026,3),(2026,9)),KEY*3):a=hour(y,m);print(f'따로 짠 계산기 {y}-{m:02d} {nam(d,t)}:',same(old(z,d),ATR,a,a+720,off=(m+y)%4,**{**RULE,**K4,**k}),flush=True)
print('== 다른 난수로 배운 같은 모델')
for sd in(10,20):subprocess.run([sys.executable,'-u',os.path.abspath(__file__),'learn'],check=True,env=dict(os.environ,SEED0=str(sd)))
G={0:SC['라 (LightGBM 한 벌)'],10:clean(ld('gall_10')),20:clean(ld('gall_20'))};c=lambda p,q:(lambda m:round(float(np.corrcoef(p[m],q[m])[0,1]),3))(np.isfinite(p)&np.isfinite(q));print('점수 상관',c(G[0],G[10]),c(G[0],G[20]),c(G[10],G[20]));mean=sum(Z(G[s]) for s in G)
for d,t,k in CELLS:
    o=[]
    for s in(10,20):R=go(f'난수 {s} · {nam(d,t)}',old(G[s],d),**K4,**k);o.append(st(R)['ann'])
    go(f'세 벌을 평균한 점수 · {nam(d,t)}',old(mean,d),**K4,**k)
