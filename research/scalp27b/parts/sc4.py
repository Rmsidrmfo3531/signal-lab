# Score scalp, fourth question: does holding BTC against the net side of the book leave more for the same drawdown? Written down on 2027-01-01 before any
# result of it was seen, as agreed between the three readers. One rule, judged once, on the yearly predictions sc1 kept (nothing learnt again).
#   coins   : as they are in sc3, buying at once 0.2 % worse: score > 2 after costs, take profit 6 %, stop 50 %, four hours, 10 seats, 6 a side
#   hedge   : a trade of side d and size s opened in bar a holds -d*s/P(a) of BTC until the start of bar b, the first bar the coin is not held in. The amount
#             is fixed at the start, beta 1. P is the open of BTC's own 5-minute bar. What is bought and sold in the same bar is set off: only
#             P(t)*|Q(t)-Q(t-1)| is traded. The take profit and the stop look at the coin alone.
#   costs   : 0.07 % of what is traded in BTC (shown beside it: 0 and 0.12 %); BTC's own hourly funding on the amount held before the trades of that hour
#   PASSES only if on all three seeds, both up to the end of November 2026 and with December:
#     1 the four periods all earn and the yearly mean is at least the largest drawdown (hourly marks, coins and BTC together)
#     2 the sum of resampled four-week blocks earns at the 2.5 % end, and the sum without the best five days earns
#     3 the yearly mean is higher than that of the rule without BTC made smaller as a whole until its largest drawdown is the same
#   All of this data was seen before: passing is a find, not a confirmation, and does not undo the failure of the second question (0.4 % worse).
#   Shown, not judged: entries 0 and 0.4 % worse; where the BTC leg earns or loses (price, funding, cost; for longs and for shorts; by year); the share set
#   off; how large the book gets; the difference to the smaller rule in 30-day blocks; how often the ratio is better when the days are drawn again in blocks.
# Checks before anything is read: the three seeds of sc2's table come back; the amount traded with BTC at a constant price is that of the two other readers
# (170.9 / 168.6 / 170.9 times the capital a year); BTC's result trade by trade is that of the book bar by bar.
# Kept for the other readers: sc4_btc.npz (BTC's opens and hourly funding) and sc4_p1..p3.npz (the trades). Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import glob,numpy as np,pandas as pd,sc1,sc3
from sc1 import ix,N5,EP,S,bars,funding,KEEP,say,PER
LIM=ix('2026-12-01');A0=ix('2022');YR=4.915
dds=sc1.dds
def btc():
    t,x=bars('BTC_USDT');o=np.full(N5,np.nan);o[t]=x[:,0];c=np.full(N5,np.nan);c[t]=x[:,3];hole=np.isnan(o);c=pd.Series(c).ffill().values;o=np.where(hole,np.r_[np.nan,c[:-1]],o);return o,hole,funding('BTC_USDT')
def legs(R,P,fd):
    # BTC beside each trade: price and funding, as parts of the capital
    a,b=R.m.values.astype(int),R.x.values.astype(int);b=np.minimum(b,N5-1);q=-R.d.values*R.s.values/P[a];H=np.arange(N5//12)*12;F=np.r_[0,np.cumsum(np.nan_to_num(P[H])*fd[:len(H)])];return a,b,q,q*(P[b]-P[a]),-q*(F[b//12+1]-F[a//12+1])
def book(a,b,q,P,fd):
    # the same from the book, bar by bar: amount held after the trades of the bar, BTC traded, equity at the open of each bar
    dq=np.zeros(N5);np.add.at(dq,a,q);np.add.at(dq,b,-q);Q=np.cumsum(dq);Q[np.abs(Q)<1e-15]=0;dq[np.abs(dq)<1e-15]=0;pr=np.nan_to_num(P);tr=pr*np.abs(dq);g=np.zeros(N5);g[1:]=Q[:-1]*np.diff(pr);h=np.arange(12,N5,12);fu=np.zeros(N5);fu[h]=-Q[h-1]*pr[h]*fd[h//12];return Q,tr,g,fu
def marks(x):
    n=(N5-A0)//12+2;h=np.minimum(A0+np.arange(n)*12,N5-1);return np.cumsum(x)[h]
def measure(R,c,leg,cost):
    # c: equity at the hours; leg: BTC's price and funding by trade; cost: of BTC by bar
    e=R.e.values;p=100*(R.r.values*R.s.values+leg);T=[]
    for _,s,t in PER:
        u,v=ix(s),min(ix(t),N5);T.append(p[(e>=u)&(e<v)].sum()-100*cost[u:v].sum())
    day=np.bincount(e//288,p,N5//288)-100*cost.reshape(-1,288).sum(1)
    o=dict(T=T,day=day[A0//288:LIM//288],dec=day[A0//288:]);k=(LIM-A0)//12;o['c']=c;o['yr']=o['day'].sum()/YR;o['yd']=o['dec'].sum()/((N5-A0)/288/365.25);o['dn']=100*dds(c[:k]);o['dd']=100*dds(c);return o
def tail(q):
    n=len(q)//28;bl=q[len(q)-28*n:].reshape(n,28).sum(1);x=bl[np.random.default_rng(0).integers(0,n,(20000,n))].sum(1);return np.quantile(x,.025),q.sum()-np.sort(q)[-5:].sum()
def show(o,lab):
    f=tail(o['day']);print(f"{lab:30s}| "+' '.join(f'{n} {t:+.1f}' for (n,_,_),t in zip(PER,o['T']))+f" | 한 해 {o['yr']:+.1f} 낙폭 11월까지 {o['dn']:.1f} 전체 {o['dd']:.1f} 비율 {o['yr']/o['dn']:.2f} / {o['yd']/o['dd']:.2f} | 4주 2.5% {f[0]:+.0f} 좋은 5일 뺀 합 {f[1]:+.0f}",flush=True)
def better(h,b):
    # the hedged book against the plain one made smaller to the same drawdown; and the ratio with days drawn again
    k=h['dn']/b['dn'];d=h['day']-k*b['day'];n=len(d);g=np.random.default_rng(0);j=(g.integers(0,n-29,(5000,n//30+1))[:,:,None]+np.arange(30)).reshape(5000,-1)[:,:n];x=d[j].mean(1)*365;u=[]
    for o in(h,b):
        c=100*o['c'][::24][:n+1];z=np.diff(c)[j[:2000]];y=np.cumsum(z,1);dd=(np.maximum.accumulate(np.maximum(y,0),1)-y).max(1);u.append(y[:,-1]/dd)
    print(f"    같은 낙폭으로 줄인 기존 ({k:.2f}배): 한 해 {k*b['yr']:+.1f}, 차이 {h['yr']-k*b['yr']:+.1f} 90% {np.quantile(x,.05):+.1f} ~ {np.quantile(x,.95):+.1f} | 낙폭 변화 {100*(k-1):+.0f}% | 날을 다시 뽑아 비율이 나은 몫 {np.mean(u[0]>u[1]):.2f}")
def main():
    Z=np.load(glob.glob(os.environ['DATA']+'/sc1kept/**/sc1_scores.npz',recursive=True)[0]);assert list(Z['names'])==S
    e,k,cost,sd=Z['e'].astype(np.int64),Z['k'].astype(np.int64),Z['cost'].astype(np.float64),Z['sd'].astype(np.float64);P,hole,fd=btc();say('BTC 빠진 봉',int(hole[A0:].sum()),'펀딩 있는 시간',int((fd[A0//12:N5//12]!=0).sum()),'평균 (8시간 %)',round(float(fd[A0//12:N5//12].mean()*800),4))
    np.savez_compressed(KEEP+'sc4_btc.npz',epoch=EP,open=P,hole=hole,fund=fd);KN=dict(p1=(45.2,40.7,170.9),p2=(46.4,35.0,168.6),p3=(45.0,38.4,170.9));V=[]
    for lab,n in(('원래 난수','p1'),('난수 2','p2'),('난수 3','p3')):
        p=Z[n].astype(np.float64);v=np.isfinite(p)&np.isfinite(sd);Q=(e[v],k[v],cost[v],p[v],sd[v]);d=np.sign(Q[3]).astype(int);j=np.flatnonzero(np.abs(Q[3])-Q[2]>2);print('==',lab,flush=True)
        for xs in(.002,.004,0.):
            T={i:sc3.once(int(Q[1][i]),int(d[i]),int(Q[0][i]),float(Q[2][i]),xs) for i in j};R=sc3.account(Q,T);a,b,q,pr,fu=legs(R,P,fd);_,tr,g,fb=book(a,b,q,P,fd);assert abs(pr.sum()-g.sum())<1e-6 and abs(fu.sum()-fb.sum())<1e-6
            z=np.zeros(N5);c0=sc3.curve(R);B=measure(R,c0,0*pr,z);m=marks(g+fb);H={w:measure(R,c0+m-marks(tr*w),pr+fu,tr*w) for w in(0.,.0007,.0012)};s=f'불리 {100*xs:.1f}';show(B,s+' BTC 없음')
            for w in H:show(H[w],f'{s} BTC 비용 {100*w:.2f}');better(H[w],B)
            if xs!=.002:continue
            _,t1,_,_=book(a,b,-R.d.values*R.s.values,np.ones(N5),fd);M=(R.e<LIM).values;t1=t1[:LIM].sum()/YR;ok=abs(B['yr']-KN[n][0])<.06 and abs(B['dd']-KN[n][1])<.06 and abs(t1-KN[n][2])<.5;print(f'    재현 (교정표 {KN[n][:2]}, 거래대금 {KN[n][2]}배): 거래대금 {t1:.1f}배 {"됨" if ok else "안 됨"}')
            yy=pd.to_datetime(EP+R.e.values*300,unit='s').year.values
            for nm,w in(('모두',M),('롱 옆의 BTC 숏',M&(R.d.values>0)),('숏 옆의 BTC 롱',M&(R.d.values<0))):print(f'    {nm}: {int(w.sum())}건 코인 {100*(R.r*R.s).values[w].sum():+.1f} BTC 값 {100*pr[w].sum():+.1f} 펀딩 {100*fu[w].sum():+.1f} | 해마다 코인/BTC '+' '.join(f'{y} {100*(R.r*R.s).values[w&(yy==y)].sum():+.0f}/{100*(pr+fu)[w&(yy==y)].sum():+.0f}' for y in range(2022,2027)))
            L=np.zeros(N5);Sh=np.zeros(N5)
            for side,arr in((1,L),(-1,Sh)):
                w=R.d.values==side;np.add.at(arr,a[w],R.s.values[w]);np.add.at(arr,b[w],-R.s.values[w])
            L,Sh=np.cumsum(L)[A0:LIM],np.cumsum(Sh)[A0:LIM];net=np.abs(L-Sh);print(f'    한쪽 쏠림 평균 {100*net.mean():.1f}% 가장 큼 {100*net.max():.0f}% | 코인+BTC 평균 {100*(L+Sh+net).mean():.0f}% 가장 큼 {100*(L+Sh+net).max():.0f}% | 실제 BTC 거래대금 한 해 {tr[:LIM].sum()/YR:.1f}배 (맞비긴 몫 {100*(1-tr[:LIM].sum()/(P[a[M]]*abs(q[M])+P[b[M]]*abs(q[M])).sum()):.1f}%) | 건별 코인 결과와 BTC 몫의 상관 {np.corrcoef((R.r*R.s).values[M],pr[M])[0,1]:+.2f} | 진입·청산 때 BTC 봉이 빠진 건 {int((hole[a]|hole[b]).sum())}',flush=True)
            h=H[.0007];f=[tail(h['day']),tail(h['dec'])];c=(all(t>0 for t in h['T'][:4]) and h['yr']>=h['dn'] and h['yd']>=h['dd'],all(x>0 for y in f for x in y),h['yr']/h['dn']>B['yr']/B['dn'] and h['yd']/h['dd']>B['yd']/B['dd']);V.append((ok,c));print('판정',lab,'1 이익·낙폭',c[0],'2 다시 뽑기',c[1],'3 같은 낙폭에서 더 범',c[2],flush=True)
            np.savez_compressed(f'{KEEP}sc4_{n}.npz',names=np.array(S),**{x:R[x].values.astype(np.int64 if x in'emxkd' else np.float64) for x in('e','m','x','k','d','en','r','s')},kind=R.kind.values.astype('U4'),btc_price=pr,btc_fund=fu,curve=c0,curve_btc=h['c'])
    say('끝','재현 안 됨: 판정 없음' if not all(v[0] for v in V) else '통과 (발견)' if all(all(v[1]) for v in V) else '탈락',V)
if __name__=='__main__':main()
