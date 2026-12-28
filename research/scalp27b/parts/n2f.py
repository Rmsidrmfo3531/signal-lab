# To n2b.py: the 31 coins whose share could not be measured there (hardly traded in November, or not on Binance). Measured with a lower bar, left out by themselves, and what leaving out as many coins by chance does
import os
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'n2b.py')).read().split("CASES=BIG+LT")[0]+"CASES=BIG+LT")
def row(t,f,k,**e):
    o=np.array([dec(f(sd),**{**k,**e})[0] for sd in SEEDS]);a=o.mean(0);print(f"  {t:44s} 수익 {' / '.join(f'{v:+.1f}' for v in o[:,0])} → 평균 {a[0]:+.1f}% 낙폭 {a[1]:.1f}% 매매 {a[2]:.0f}건 승률 {a[3]:.0f}% 건당 {a[4]:+.0f}bp 롱 {a[5]:+.1f} 숏 {a[6]:+.1f}",flush=True);return o
def low(g,a=D4,b=D1,c=A0,d=D4):
    if g not in bina:return np.nan
    p,q=gate[g],bina[g];P0,Q0,P1,Q1=p[c-A0:d-A0].sum(),q[c-A0:d-A0].sum(),p[a-A0:b-A0].sum(),q[a-A0:b-A0].sum();return (P1/Q1)/(P0/Q0) if min(P0,Q0,P1,Q1)>0 else np.nan
gone=[g for g in seen if not np.isfinite(JP[g])];twin=[g for g in gone if g in bina];none=[g for g in gone if g not in bina]
print('앞에서 비율을 재지 않은 코인',len(gone),'| 바이낸스에 짝이 있음',len(twin),': 비율 배수 (11월 Gate 하루 거래대금 → 12-04 뒤, 만 달러)',', '.join(f"{g[:-5]} {low(g):.1f} ({gate[g][:720].sum()/30/1e4:.0f}→{gate[g][720:].sum()/23/1e4:.0f})" for g in twin));print('   짝이 없음',len(none),', '.join(f"{g[:-5]} ({gate[g][:720].sum()/30/1e4:.0f}→{gate[g][720:].sum()/23/1e4:.0f})" for g in none))
ALL3={g for g in seen if (low(g)>3)};SET={'3배 넘게 뛴 코인 (문턱 없이 모두 잼)':ALL3,'바이낸스에 짝이 없는 코인':set(none),'앞에서 재지 않은 31개만':set(gone),'문턱 없이 3배 + 짝 없는 코인':ALL3|set(none)}
for t,s in SET.items():print('  ',t,len(s),'개')
for t,Z_,k in(CASES[0],CASES[1],LT[0],LT[1],LT[2],LT[3]):
    print('--',t);row('그대로',lambda s:Z_[s],k)
    for u,s in SET.items():row(u+' 제외',lambda q:without(Z_[q],s),k)
print('== 매매를 코인 무리로 나눠 보면 (난수 세 벌 평균)');E3=SETS['3배 넘게 뛴 코인'];GR={'3배 넘게 뛴 33개':E3,'11월에 거의 거래되지 않던 코인 (짝 있음)':set(twin),'바이낸스에 없는 코인':set(none),'나머지':set(seen)-E3-set(gone)}
for t,Z_,k in(CASES[0],CASES[1],LT[0],LT[2]):
    o=[]
    for sd in SEEDS:T=dec(Z_[sd],**k)[1]['T'];o.append([[m.sum(),100*T['r'][m].sum(),T['w'][m].sum()] for s in GR.values() for m in[np.isin(nm[T['s']],list(s))]])
    a=np.mean(o,0);c=4 if k.get('K')==4 else 1;print(f"  {t}: "+' | '.join(f"{n} {v[0]/c:.0f}건 {v[1]:+.1f}% (건당 {100*v[1]/max(v[2],1e-9):+.0f}bp)" for n,v in zip(GR,a)))
print('== 아무렇게나 골라 뺀 것 (200번, 난수 0)');rng=np.random.default_rng(5)
for t,Z_,k in(LT[0],LT[2]):
    for u in('앞에서 재지 않은 31개만','문턱 없이 3배 + 짝 없는 코인'):
        n_=len(SET[u]);r=np.array([dec(without(Z_[0],set(rng.choice(seen,n_,replace=False))),**k)[0][0] for _ in range(200)]);e=dec(without(Z_[0],SET[u]),**k)[0][0];print(f"  {t}: {u} {n_}개 제외 {e:+.1f}%, 아무렇게나 {n_}개 제외 평균 {r.mean():+.1f}% (5~95% {np.percentile(r,5):+.1f}~{np.percentile(r,95):+.1f}), 이보다 나쁜 것 {100*(r<e).mean():.0f}%",flush=True)
