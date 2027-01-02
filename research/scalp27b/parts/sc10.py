# Score scalp: how much of the past profit comes from trades of coins that had no Binance data at that hour? Written down on 2027-01-02 before any result, as
# proposed by another reader. Only takes the known trades of sc4_p1..p3 apart; seats are not filled again, no rule, no verdict.
#   no Binance : tk24h is empty in sc1's measures (sc1 leaves it empty without a twin or without traded money in the 24 hours)
#   shown      : trades, mean result, part of the capital, win rate by period; with the age of the coin (30 days); each half's yearly mean and largest drawdown by
#                itself (booked at the exit), once more with every fill 0.2 % worse for the half without; the ninth question's weights on the half with data
#   read as    : if the half with data earns in all four periods on all three seeds, something is left even if thin books keep the other half out
# Public data only, no keys, no orders.
import numpy as np,sc8,sc9
from sc8 import ix
def main():
    T=sc8.load();z=np.load(sc8.D+'/sc1_A_full/sc1_measures.npz');F=list(z['feat']);key=z['e'].astype(np.int64)*10000+z['k'];o=np.argsort(key);key=key[o];tk=z['A'][:,F.index('tk24h')][o];P=[('2022-01-01','2024-01-01'),('2024-01-01','2025-01-01'),('2025-01-01','2026-01-01'),('2026-01-01','2026-12-01')];ok=[]
    for n,t in T.items():
        t['has']=np.isfinite(tk[np.searchsorted(key,t['e']*10000+t['k'])]);t['cnt']=sc9.count(t['m']);u=sc8.cut(t);p=100*u['r']*u['s'];h=u['has'];e=u['e'];y=u['age']<=30;f=lambda m:f"{int(m.sum())}건 승{100*(u['r'][m]>0).mean():.0f} 건당 {100*u['r'][m].mean():+.2f}% 합 {p[m].sum():+.1f}";print(f'== {n}: 모두',f(h|True))
        for lab,m in(('있음',h),('없음',~h)):
            q=p[m];T4=[p[m&(e>=ix(s))&(e<ix(v))].sum() for s,v in P];print(f'  R {lab}: {f(m)} ({100*q.sum()/p.sum():.0f}%) | 한 해 {q.sum()/4.915:+.1f} 낙폭 {sc9.dd(q):.1f} 비율 {q.sum()/4.915/sc9.dd(q):.2f}');print('     '[:2]+'R   구간',' | '.join(s[:4]+' '+f(m&(e>=ix(s))&(e<ix(v))) for s,v in P));print('  R   상장 30일 안',f(m&y),'| 그 뒤',f(m&~y))
            x=p[m]-.2*u['s'][m];print(f'  R   진입 0.2% 더 불리: 한 해 {x.sum()/4.915:+.1f} 낙폭 {sc9.dd(x):.1f} 구간',[round(float((p-.2*u["s"])[m&(e>=ix(s))&(e<ix(v))].sum()),1) for s,v in P])
            if lab=='있음':ok.append(all(v>0 for v in T4));w=np.where(u['cnt'][m]>=15,.5,1);q2=q*w;print(f'  R   9차 무게: 한 해 {q2.sum()/4.915:+.1f} 낙폭 {sc9.dd(q2):.1f} 비율 {q2.sum()/4.915/sc9.dd(q2):.2f}',flush=True)
    print('판정 (기술) 있음만 네 구간 모두 이익',ok)
if __name__=='__main__':main()
