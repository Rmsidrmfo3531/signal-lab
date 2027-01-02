# Score scalp, ninth question: is it better to trade half as large after a crowded day? Written down on 2027-01-02 before any result of it was seen.
# What was seen before: trades of days with 15 or more earn a quarter of the others (the count of the whole day, known only when it is over), and the first
# two drawdowns lie in such weeks. One rule, one threshold (that same 15), judged once:
#   rule   : size x 0.5 when 15 or more positions were entered in the 24 hours before (bars m-288 .. m-1, the book's own entries; the same bar is not counted)
#   the rest: as sc4_p1..p3 (buying at once 0.2 % worse). Seats do not depend on size, so the trades are the same and only their weight changes
#   curve  : results booked at the exit, signals 2022-01 .. 2026-11
#   PASSES only if on all three seeds
#     1 the yearly mean is higher than that of the rule without it made smaller as a whole to the same largest drawdown, and the 90 % range of the difference
#       (days drawn in 30-day blocks) lies above zero
#     2 in 2022-05-10..07-24 and in 2025-10-06..12-17 (exit day, UTC+9) it loses less than the old rule made smaller to the same total size
#     3 the four periods all earn, and the yearly mean is at least the largest drawdown
#   All of this data was seen: passing is a find, not a confirmation.
#   Shown, not judged: profit by the count (0-4, 5-9, 10-14, 15-19, 20+) for each period; the switch moved by a random number of days, 2,000 times (does its
#   timing matter, or only being smaller?). Public data only, no keys, no orders.
import numpy as np,sc8
from sc8 import ix,EP
dd=lambda p:(lambda c:(np.maximum.accumulate(c)-c).max())(np.r_[0,np.cumsum(p)])
bar=lambda s:(int(np.datetime64(s).astype('datetime64[s]').astype(np.int64))-32400-EP)//300
def count(m):
    s=np.sort(m);return np.searchsorted(s,m,'left')-np.searchsorted(s,m-288,'left')
def main():
    V=[]
    for n,t in sc8.load().items():
        allm=t['m'];u=sc8.cut(t);m=u['m'];c=count(allm)[np.argsort(allm,kind='stable')];c=c[np.searchsorted(np.sort(allm),m,'left')];p=100*u['r']*u['s'];w=np.where(c>=15,.5,1.);q=p*w;A,B=p.sum()/4.915,q.sum()/4.915;a,b=dd(p),dd(q);k=b/a;j=(w*u['s']).sum()/u['s'].sum();x=u['x']
        D0=ix('2022-01-01')//288;N=ix('2026-12-01')//288-D0+1;day=np.bincount(x//288-D0,q-k*p,N);g=np.random.default_rng(0);z=(g.integers(0,N-29,(5000,N//30+1))[:,:,None]+np.arange(30)).reshape(5000,-1)[:,:N];f=day[z].mean(1)*365
        st=[(lambda h:(q[h].sum(),j*p[h].sum()))((x>=bar(s))&(x<bar(e))) for s,e in(('2022-05-10','2022-07-25'),('2025-10-06','2025-12-18'))];e=u['e'];P=[('2022-01-01','2024-01-01'),('2024-01-01','2025-01-01'),('2025-01-01','2026-01-01'),('2026-01-01','2026-12-01')];T=[q[(e>=ix(s))&(e<ix(v))].sum() for s,v in P];T0=[p[(e>=ix(s))&(e<ix(v))].sum() for s,v in P]
        print(f'== {n}: {len(p)}건, 절반으로 줄인 것 {int((c>=15).sum())}건, 전체 크기 {j:.2f}배');print(f'  R 기존 한 해 {A:+.1f} 낙폭 {a:.1f} 비율 {A/a:.2f} | 규칙 {B:+.1f} 낙폭 {b:.1f} 비율 {B/b:.2f} | 같은 낙폭의 기존 {k*A:+.1f} 차이 {B-k*A:+.1f} 90% {np.quantile(f,.05):+.1f} ~ {np.quantile(f,.95):+.1f}');print('  R 네 구간',[round(float(v),1) for v in T],'기존',[round(float(v),1) for v in T0],'| 두 낙폭기 규칙/같은 크기 기존',[(round(float(v),1),round(float(y),1)) for v,y in st])
        for s,v in P+[('2022-01-01','2026-12-01')]:print('  R',s[:4],s==P[0][0] and v or '','| '.join(f'{lo}~{hi-1}: {int(h.sum())}건 건당 {p[h].mean():+.4f} ' for lo,hi in((0,5),(5,10),(10,15),(15,20),(20,999)) for h in[(e>=ix(s))&(e<ix(v))&(c>=lo)&(c<hi)] if h.any()))
        L=N*288;M=np.sort(allm)-D0*288;base=np.ones(L);i=np.arange(L);cn=np.searchsorted(M,i,'left')-np.searchsorted(M,i-288,'left');base[cn>=15]=.5;assert (base[m-D0*288]==w).all();g=np.random.default_rng(1);X=[]
        for _ in range(2000):y=p*np.roll(base,288*int(g.integers(30,N-30)))[m-D0*288];X.append(y.sum()/4.915/dd(y))
        X=np.array(X);print(f'  R 켜는 날을 아무렇게나 옮기면: 비율 가운데 {np.median(X):.2f} 95% {np.quantile(X,.95):.2f}, 규칙 {B/b:.2f} p {sc8.pv(X,B/b):.3f}');v=(bool(B>k*A and np.quantile(f,.05)>0),bool(all(y>z for y,z in st)),bool(all(y>0 for y in T) and B>=b));V.append(v);print('판정',n,v,flush=True)
    print('판정','통과 (발견)' if all(all(v) for v in V) else '탈락')
if __name__=='__main__':main()
