# Score scalp, twenty-third question of the room, asked 2027-01-02 after the twenty-second. There: the closed trades of the long/short paper book cannot tell, in its 182 days, a past-sized gain of
# its one-year-old shorts from nothing (25 % at most). A ranking says far more than the trades that come of it. So: among coins with Binance data and 365 days or more, which are nine seats of ten
# today, does the score still order the next 24 hours, and would the order show within weeks whether it lives on? Written down before any result of it.
#   scores  : sc17's three seeds, nothing learnt anew. Hours 2, 6, 10 .. UTC as the paper book. Seats: the 100 most traded
#   order   : Spearman of score and return from five minutes past the hour to 24 h later (4 h shown), inside the group at that hour; 20 coins at least (young: 8); mean over each day
#   groups  : old = data and 365 days or more, young = data and less, all = data
#   JUDGED  : A "it orders old coins": on all three seeds and both marks (full, name): 1 mean order above 0 in each of 2022-2026 (to 11-30)   2 28-day blocks drawn again, 5 % point above 0
#             3 2026-12-01~26, never learnt from, above 0
#             B "a quick measure": seed 0, both marks: one-sided 3 % t test on weekly sums (5 % in the twenty-second question; three looks at 5 % call pure chance a gain in 12 % on a made-up normal series, so 3 % here). With HALF the past mean: "gain" after 56 days in half of 20,000 futures or more;
#             with mean 0: "gain" at any of 56, 112, 182 days in 10 % or fewer
#   shown   : 2025 and 2026 apart; 4 h; young and all; money: the 12 highest and the 12 lowest of the old against the mean of the old, 24 h, funding counted, before costs, each year and December
#   caution : a right order is not a gain after costs (the eleventh question: order right, size too small). B only says how long a check takes. Old data are seen data; no book follows from a pass
#   guess before the run: A passes, B passes; the longs of 2025 and 2026 lie near the mean of the group, the shorts earn the spread
# Check first: the sixteenth question's book comes back, from the copies of the data that are kept until March.
# Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sc17 import *
import base64
from scipy.stats import rankdata
os.makedirs(W+'/p',exist_ok=True);HZ=[1,2,4,8,12,24,48,72];TQ={8:2.2409,16:2.0343,26:1.9701}
def b64(x):return base64.b64encode(np.round(np.nan_to_num(x)*1e4).astype('<i2').tobytes()).decode()
def order(z,m,y,f,a,b,least,k=12):
    # day -> mean order; day -> mean of (high 12, low 12) less the group's mean, as a long and as a short, funding counted
    hs=np.arange(a,min(b,H0+len(J)));hs=hs[hs%4==2];D=(b-a)//24;O=np.zeros(D);C=np.zeros(D);P=np.zeros((D,2));n=0
    for h in hs:
        i=h-H0;q=np.flatnonzero(m[i,:100]&np.isfinite(z[i,:100])&np.isfinite(y[i,:100]))
        d=(h-a)//24
        if len(q)<least or d>=D:continue
        s=z[i,q];r=np.clip(y[i,q],-.8,2.);u=rankdata(s);v=rankdata(r);u=u-u.mean();v=v-v.mean();e=(u*u).sum()*(v*v).sum()
        if e<=0:continue
        O[d]+=(u*v).sum()/e**.5;C[d]+=1;n+=len(q);g=r-f[i,q];o=np.argsort(s);j=min(k,len(q)//2);P[d]+=(g[o[-j:]].mean()-g.mean(),g.mean()-g[o[:j]].mean())
    w=np.maximum(C,1);O=np.where(C>0,O/w,np.nan);return O,np.where((C>0)[:,None],P/w[:,None],np.nan),n/max(C.sum(),1)
def blocks(x,n=10000):
    k=len(x)//28;s=np.nansum(x[:k*28].reshape(k,28),1);c=np.isfinite(x[:k*28]).reshape(k,28).sum(1);i=np.random.default_rng(23).integers(0,k,(n,k));return float(np.percentile(s[i].sum(1)/np.maximum(c[i].sum(1),1),5))
def power(x,mu,n=20000,b=28):
    x=x[np.isfinite(x)];x=x-x.mean()+mu;N=len(x);r=np.random.default_rng(23);w=x[(r.integers(0,N-b+1,(n,7))[:,:,None]+np.arange(b)).reshape(n,-1)[:,:182]];k=w.reshape(n,26,7).sum(2);R=[k[:,:m].mean(1)/(k[:,:m].std(1,ddof=1)/m**.5)>TQ[m] for m in(8,16,26)]
    return [100*v.mean() for v in R]+[100*(R[0]|R[1]|R[2]).mean()]
def main():
    e=dict(full={0:(164,80.2),10:(177.5,59.0),20:(175.5,57.7)},name={0:(168,82.6),10:(179.2,60.0),20:(186.8,69.7)})[HOW];ok=[]
    for s in SD:o=txt(f'재현 16차 난수 {s}',num(bt(only(G[s],has))));ok.append(bool(abs(o['ann']-e[s][0])<1.01 and abs(o['dd']-e[s][1])<.11))
    say('재현',ok);assert all(ok)
    Yh={h:np.array(np.load(W+'/Y.npy',mmap_mode='r')[:,:,HZ.index(h)],np.float32) for h in(4,24)};GR={'1년 넘음':(has&(age>=365),20),'1년 안':(has&(age<365),8),'있음 모두':(has,20)};V=[];yd=YR[A+24*np.arange((B-A)//24)]
    for g,(m,least) in GR.items():
        for h in(24,4):
            y,f=Yh[h][:,:,0],Yh[h][:,:,1]
            for s in SD:
                O,P,n=order(G[s],m,y,f,A,B,least);Od,Pd,nd=order(DEC[s],m,y,f,B,D1,least);ys={v:float(np.nanmean(O[yd==v])) if np.isfinite(O[yd==v]).any() else np.nan for v in range(2022,2027)};b5=blocks(O);de=float(np.nanmean(Od)) if np.isfinite(Od).any() else np.nan
                say(f"  {g} {h}시간 난수 {s}: 순서 {np.nanmean(O):+.3f} 5% {b5:+.3f} | "+' '.join(f'{v}:{x:+.3f}' for v,x in ys.items())+f" | 12월 {de:+.3f} ({int(np.isfinite(Od).sum())}일) | 코인 {n:.0f}, 12월 {nd:.0f} | 맞은 날 {100*np.nanmean(O[np.isfinite(O)]>0):.0f}% 하루 흔들림 {np.nanstd(O):.3f}")
                if h==24:
                    say('      무리 평균보다 bp/24시간 (비용 전): 위 12 롱 '+' '.join(f'{v}:{1e4*np.nanmean(P[yd==v,0]):+.0f}' for v in range(2022,2027) if np.isfinite(P[yd==v,0]).any())+f' 12월:{1e4*np.nanmean(Pd[:,0]):+.0f} | 아래 12 숏 '+' '.join(f'{v}:{1e4*np.nanmean(P[yd==v,1]):+.0f}' for v in range(2022,2027) if np.isfinite(P[yd==v,1]).any())+f' 12월:{1e4*np.nanmean(Pd[:,1]):+.0f}')
                if g=='1년 넘음' and h==24:
                    V.append([all(x>0 for x in ys.values()),b5>0,de>0])
                    if s==0:
                        mu=float(np.nanmean(O));r={t:power(O,q) for t,q in(('0',0.),('절반',mu/2),('그대로',mu))}
                        for t,q in r.items():say(f'      진짜 순서 {t}: 56/112/182일에 "있다" {q[0]:.0f}/{q[1]:.0f}/{q[2]:.0f}%, 한 번이라도 {q[3]:.0f}%')
                        L=power(O[yd>=2025],mu/2);say(f'      2025년부터의 흔들림으로, 절반: {L[0]:.0f}/{L[1]:.0f}/{L[2]:.0f}%');b_=r['절반'][0]>=50 and r['0'][3]<=10;say('DAY 순서 1년 넘음 24시간',b64(O));say('DEC 순서 1년 넘음 24시간',b64(Od))
    say('판정',HOW,'A',V,'통과' if all(map(all,V)) else '탈락','| B','통과' if b_ else '탈락')
if __name__=='__main__':main()
