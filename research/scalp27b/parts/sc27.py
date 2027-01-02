# Score scalp, thirty-third question of the room: what is left of the past profit when the signals whose book is too thin to enter are not there and the seats are
# filled again from the start? Written down on 2027-01-02 before any result. A second reader measured the live books at 542 spikes of one day: left out as too thin
# 3.8 % (Binance data, ranks 1-100), 16.7 % (data, 101-200), 0 of 13 (no data, 1-100), 64.3 % (no data, 101-200).
#   rule     : signals of coins WITHOUT Binance data ranked 101-200 are taken away; all others stay. The three rules of sc11, buying at once 0.2 % worse
#   criteria : on all three seeds, for the same rule: 2022..2026 each earn; yearly mean >= largest drawdown (hourly marks); 0.10 % more on every fill still earns;
#              5th percentile of the four-week blocks above 0; the sum without the best five days above 0. All of it was seen: passing is a find, not a pass
#   shown    : the cut at 50 and 150; the others left out at random by coin and week at the measured shares (no data 1-100: 20 %, the upper bound of 0/13), 20 times;
#              the known trades by data x rank x 30 days of age; the share of the signals by year; the coins without data younger / older than 30 days; 0.4 % worse
#   guess    : the corrected table passes most, falls in 2022 on a seed; the win book fails on the drawdown; some 60 % of the profit from no data, 1-100
# Check first: the corrected table on all signals comes back (45.2/46.4/45.0 a year, 40.7/35.0/38.4). Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import numpy as np,pandas as pd,sc3
from sc11 import RULE,KN,load,results
from sc1 import ix,say,EP
Y=(2022,2023,2024,2025,2026);LIM=ix('2026-12-01')
def stats(R):
    M=R[R.e<LIM];p=(100*M.r*M.s).values;yr=pd.to_datetime(EP+M.e.values*300,unit='s').year.values;c=sc3.curve(R);n=(LIM-ix('2022'))//12;dd=100*sc3.dds(c[:n]);day=pd.Series(p).groupby(M.e.values//288).sum().reindex(range(sc3.D0,sc3.D1),fill_value=0.).values
    k=len(day)//28;b=day[len(day)-28*k:].reshape(k,28).sum(1);x=b[np.random.default_rng(0).integers(0,k,(20000,k))].sum(1);D=R[R.e>=LIM]
    return dict(n=len(M),y=[float(p[yr==i].sum()) for i in Y],yr=p.sum()/4.915,dd=dd,more=(p.sum()-.2*M.s.sum())/4.915,q5=float(np.quantile(x,.05)),b5=float(day.sum()-np.sort(day)[-5:].sum()),win=100*float((M.r>0).mean()),per=100*float(M.r.mean()),dec=float((100*D.r*D.s).sum()))
def ok(s):return [all(v>0 for v in s['y']),s['yr']>=s['dd'],s['more']>0,s['q5']>0,s['b5']>0]
def show(s,lab):print(f"{lab} | {s['n']}건 승{s['win']:.0f} 건{s['per']:+.2f} | 해마다 {' '.join(f'{v:+.1f}' for v in s['y'])} | 한 해 {s['yr']:+.1f} 낙 {s['dd']:.1f} | 0.1더 {s['more']:+.1f} 5% {s['q5']:+.0f} 좋은5일뺀 {s['b5']:+.0f} 12월 {s['dec']:+.1f} | {''.join('O' if v else 'X' for v in ok(s))}",flush=True)
def main():
    Z,M,e,k,has=load();F=list(M['feat']);rk=M['A'][:,F.index('rk')];age=M['A'][:,F.index('age')];cost,sd=Z['cost'].astype(np.float64),Z['sd'].astype(np.float64);V={r:[] for r in RULE};rep=[]
    for n in KN:
        p=Z[n].astype(np.float64);v=np.isfinite(p)&np.isfinite(sd);Q=(e[v],k[v],cost[v],p[v],sd[v]);h,r0,a0=has[v],rk[v],age[v];d=np.sign(Q[3]).astype(int);z=np.abs(Q[3])-Q[2];yy=pd.to_datetime(EP+Q[0]*300,unit='s').year.values;say('==',n,len(h))
        for r,(th,tp,sl) in RULE.items():
            j=np.flatnonzero(z>th);T=results(Q,j,d,tp,sl,.002);T4=results(Q,j,d,tp,sl,.004)
            def book(out,X=T):return sc3.account(Q,{i:None if out[i] else X[i] for i in j},th=th)
            no=np.zeros(len(h),bool);B=book(no);s=stats(B);show(s,f'{n} {r} 모두')
            if r=='교정B':c=100*sc3.dds(sc3.curve(B));rep.append(abs(s['yr']-KN[n][0])<.06 and abs(c-KN[n][1])<.06);print('    재현','됨' if rep[-1] else '안 됨',round(s['yr'],2),round(c,2))
            i=B.i.values;q=(100*B.r*B.s).values;m0=B.e.values<LIM;S=q[m0].sum();o=[]
            for l1,m1 in(('있음',h[i]),('없음',~h[i])):
                for l2,m2 in(('1~100',r0[i]<100),('101~200',r0[i]>=100)):
                    for l3,m3 in(('30일안',a0[i]<=30),('뒤',a0[i]>30)):
                        m=m0&m1&m2&m3;o.append(f'{l1} {l2} {l3} {int(m.sum())}건 {q[m].sum():+.1f} ({100*q[m].sum()/S:.0f}%)')
            print('    나눔',' | '.join(o))
            u=j[Q[0][j]<LIM];print('    문턱 넘은 신호 중 없음 1~100 / 없음 101~200 %',' '.join(f'{y}:{100*(~h[w]&(r0[w]<100)).mean():.0f}/{100*(~h[w]&(r0[w]>=100)).mean():.0f}' for y in Y for w in[u[yy[u]==y]]))
            cut=~h&(r0>=100);s=stats(book(cut));V[r].append(ok(s));show(s,f'{n} {r} 판정: 없음 101~200 뺌')
            for lab,x in(('이웃 50위',~h&(r0>=50)),('이웃 150위',~h&(r0>=150)),('없음은 30일 뒤만',cut|(~h&(a0<=30))),('없음은 30일 안만',cut|(~h&(a0>30))),('있음만 (10차)',~h)):show(stats(book(x)),f'{n} {r} {lab}')
            show(stats(book(cut,T4)),f'{n} {r} 판정 규칙, 진입 0.4 불리')
            P=np.where(h,np.where(r0<100,.038,.167),np.where(r0<100,.20,1.));W=Q[1]*100000+Q[0]//2016;_,w=np.unique(W,return_inverse=True);G=[]
            for g in range(20):f=np.random.default_rng(g).random(w.max()+1)[w]<P;G.append(stats(book(f)))
            A=lambda key:np.array([x[key] for x in G]);print(f"    무작위 20벌: 한 해 {A('yr').mean():+.1f} ({A('yr').min():+.1f}~{A('yr').max():+.1f}) 낙 {A('dd').mean():.1f} (~{A('dd').max():.1f}) 해마다 평균 {' '.join(f'{x:+.1f}' for x in A('y').mean(0))} 다섯 기준 모두 {sum(all(ok(x)) for x in G)}/20",flush=True)
    say('끝','재현 안 됨: 판정 없음' if not all(rep) else {r:('발견' if all(all(x) for x in V[r]) else '탈락',V[r]) for r in RULE})
if __name__=='__main__':main()
