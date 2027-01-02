# Score scalp, twenty-first question of the room, asked 2027-01-02 after the nineteenth (sc22.py). Shown there only as a description: the shorts of the score among coins with Binance data and listed
# for a year or more, with as many dollars long in BTC, earned in each of 2022-2026 with the 10 % target. Nine seats of ten are such coins today, so this would not need young coins.
# That table was seen first: yearly sums and drawdown at normal costs are KNOWN. What is not known yet is judged here. Written down before any of it.
#   book    : short side of sc17's book (12 shorts of the 100 most traded, every four hours, in among the 24 lowest, out above 45, stop 30 %), coins with data and 365 days or more;
#             "tp" takes 10 %, "run" takes none. BTC long = entry money of the open shorts, moved only when that changes, 0.07 % each way, funding paid
#   JUDGED  : tp and run each PASS only if on all three seeds and both marks (full, name)
#     1 each of the five years earns (known)   2 2026 and 2026-12-01~26 together earn   3 costs doubled (BTC too): the five years together earn
#     4 28-day blocks drawn again, 5 % point above 0   5 without the five best days it earns   6 yearly mean >= drawdown, average of the four starts AND the 02 UTC start alone
#     7 the same as 6 with doubled costs
#     8 it is the score: yearly mean above 95 % of 40 books that short coins of the same kind drawn at random (a value for each coin, drawn again every seven days), BTC long the same way; seed 0
#   known   : laid beside the weak-coin short of research/weak_short.md (daily, BTC taken out) the correlation is about 0.4, and what is left after that book and BTC is +20~+26 % a year
#             with a 5 % point below 0. So even a pass would be a cousin of a book that exists, not a new source
#   shown   : hours held; December; neighbours 180 / 730 days and 18 seats; worst month; the coins that earned and lost most
#   guess before the run: 1-5 pass, 6 passes on the average and fails on the single start, 7 fails, 8 passes
# Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sc17 import *
from sim import _d,_f
os.makedirs(W+'/p',exist_ok=True);OLD=has&(age>=365);C0=np.asarray(_d[0][:,3],np.float64);F0=np.asarray(_f[0],np.float64);h0=int(B5[0])//12;assert NM[0].startswith('BTC_USDT')
def pair(z,a=A,b=B,offs=None,cost=7e-4,**k):
    R=bt(z,a=a,b=b,offs=offs,sides=2,**k);n=b-a;ix=np.minimum(a*12-int(B5[0])-1+12*np.arange(n+1),len(C0)-1);c=C0[ix];rb=np.diff(c)/c[:-1];f=F0[a-h0:a-h0+n];f=np.r_[f,np.zeros(n-len(f))];g=R['G'];gp=np.r_[0,g[:-1]];bl=gp*(rb-f)-np.abs(np.diff(g,prepend=0))*cost
    R=dict(R);R['S']=R['E'];R['E']=R['E']+np.cumsum(bl);return R
TW2=dict(cost=14e-4,**TWICE)
def mth(R):d=np.diff(R['E'],prepend=0);m=MO[R['a']+np.arange(len(d))];return 100*min(d[m==u].sum() for u in np.unique(m))
def rnd(i,m):
    r=np.random.default_rng(2100+i);v=r.standard_normal((NH//168+2,len(S))).astype(np.float32);w=(H0+np.arange(len(J)))//168;return np.where(m,v[w[:,None],np.maximum(J,0)],np.nan).astype(np.float32)
def main():
    V={};say('== 표시',HOW,'자료 있고 1년 넘은 자리 수',{int(v):round(float(OLD[yh==v][:,:100].sum(1).mean()),1) for v in range(2022,2027)})
    for b,k in BK.items():
        say('==',b)
        X=[num(pair(rnd(i,OLD),**k)) for i in range(40)];ra=np.array([x['ann'] for x in X]);rd=np.array([x['dd'] for x in X]);say(f"   무작위 숏 + BTC 롱 40벌: 한 해 가운데 {np.median(ra):+.0f} (5~95% {np.percentile(ra,5):+.0f}~{np.percentile(ra,95):+.0f}), 낙폭 가운데 {np.median(rd):.0f}",'해마다 평균',' '.join(f"{v}:{np.mean([x['y'][v] for x in X]):+.0f}" for v in range(2022,2027)))
        for s in SD:
            z=only(G[s],OLD);R=pair(z,**k);o=txt(f'{b} 난수 {s}',num(R));o2=txt('    비용 2배',num(pair(z,**k,**TW2)));o1=txt('    02시 시작 하나',num(pair(z,offs=[2],**k)));o3=txt('    02시 하나, 비용 2배',num(pair(z,offs=[2],**k,**TW2)))
            x=day(R['E']);de=num(pair(only(DEC[s],OLD),a=B,b=D1,**k));dv=sum(de['y'].values());b5=boot(x);top=np.sort(x)[:-5].sum();T=R['T'];hold=(T['x5']-T['e5'])/12
            c=[min(o['y'].values())>0,o['y'][2026]+dv>0,sum(o2['y'].values())>0,b5>0,top>0,o['ann']>=o['dd'] and o1['ann']>=o1['dd'],o2['ann']>=o2['dd'] and o3['ann']>=o3['dd'],float((ra<o['ann']).mean())>=.95];V[b,s]=[bool(i) for i in c]
            say(f"    12월 {dv:+.1f} (낙폭 {de['dd']:.0f}) | 다시 뽑기 5% {b5:+.0f} | 좋은 5일 빼면 {top:+.0f} | 무작위보다 나은 몫 {100*(ra<o['ann']).mean():.0f}% | 보유 가운데 {np.median(hold):.0f}시간, 평균 {hold.mean():.0f} | 숏 {o['n']/(len(R['E'])/24):.1f}건/일 | 가장 나쁜 달 {mth(R):+.0f} | {coins(R,3)}");say('    기준 1~8',V[b,s])
        say('판정',HOW,b,'통과 (발견)' if all(all(V[b,s]) for s in SD) else '탈락',[sum(V[b,s][i] for s in SD) for i in range(8)])
        for s in SD:
            for t,m,q in(('180일 이상',has&(age>=180),{}),('730일 이상',has&(age>=730),{}),('18자리',OLD,dict(N=18,in_=30,out=51))):txt(f'  이웃 난수 {s} {t}',num(pair(only(G[s],m),**k,**q)))
if __name__=='__main__':main()
