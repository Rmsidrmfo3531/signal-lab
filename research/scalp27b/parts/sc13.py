# Score scalp, eleventh question: does the score come back to life when it learns only from coins with Binance data? Written down on 2027-01-02 before any result.
# The tenth question failed: with the kept scores such coins leave +2..+7 % a year for 47-59 % of drawdown, 2022 and 2025 in the red.
#   learnt : the same measures, target, trees (220 x 5, learnt again every year from the years before) and seeds as sc1; the only change is that the rows are
#            those with a number in tk24h, for learning and for trading
#   judged : one rule, 2 / 6 % / 50 %, 0.2 % worse, seats filled from the start, as in sc11
#   PASSES only if on all three seeds (1) the four periods all earn, (2) the yearly mean is at least the largest drawdown, (3) the yearly mean is above that of the
#   same rule with the kept scores on the same coins (5.6 / 6.8 / 5.2)
#   shown  : 0.0 % worse; the two books on paper; the correlation with what came, year by year, new and kept
#   All of this data was seen: passing is a find, not a confirmation. If it fails, no other way of learning is tried on these measures without a new idea.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import numpy as np,sc11
from sc1 import ix,say,KEEP
def main():
    import lightgbm as lgb
    Z,M,e,k,has=sc11.load();F=list(M['feat']);A=M['A'];y0=M['y'].astype(np.float64);yb=M['yb'].astype(np.float64);cost,sd=Z['cost'].astype(np.float64),Z['sd'].astype(np.float64);rk=A[:,F.index('rk')];s=sd*48**.5+.2
    good=np.isfinite(y0)&(abs(y0)<150)&np.isfinite(s)&np.isfinite(yb)&(rk<200)&has;yt=np.clip((y0-yb)/s,-4,4).astype(np.float32);B0=dict(objective='regression',num_leaves=31,learning_rate=.05,max_bin=63,min_data_in_leaf=800,feature_fraction=.5,bagging_fraction=.7,bagging_freq=1,lambda_l2=10,verbosity=-1,num_threads=4);OLD=dict(p1=5.6,p2=6.8,p3=5.2);V=[];keep={}
    for n,rs,sh in(('p1',1,0),('p2',2,100),('p3',3,200)):
        pr=np.full(len(e),np.nan);rng=np.random.default_rng(rs);IC=[];old=Z[n].astype(np.float64)
        for Y in range(2022,2027):
            a,b=ix(f'{Y}-01-01'),ix(f'{Y+1}-01-01');m=np.flatnonzero(good&(e<a-48-576));t=np.flatnonzero((e>=a)&(e<b)&(rk<200)&has);p=0
            for q in range(5):
                u=np.sort(rng.choice(m,min(len(m),1_000_000),replace=False));p=p+lgb.train({**B0,'seed':sh+q},lgb.Dataset(A[u],yt[u]),220).predict(A[t],num_threads=4)/5
            pr[t]=p*s[t];v=good[t]&np.isfinite(old[t]);c=lambda x:round(float(np.corrcoef(x,yt[t][v])[0,1]),4);IC.append((Y,len(m),c(p[v]),c((old[t]/s[t])[v])))
        say('==',n,'해, 배운 줄, 새 상관, 예전 상관',IC);keep[n]=pr.astype(np.float32);v=np.isfinite(pr)&np.isfinite(sd);O=sc11.judge((e[v],k[v],cost[v],pr[v],sd[v]),'새로 배움',rules=('교정B','기본','승률형'));o=O['교정B',.002];V.append((bool(all(t>0 for t in o['T'][:4])),bool(o['yr']>=o['dd']),bool(o['yr']>OLD[n])));print('판정',n,V[-1],flush=True)
    np.savez_compressed(KEEP+'sc13_scores.npz',**keep);say('끝','통과 (발견)' if all(all(v) for v in V) else '탈락',V)
if __name__=='__main__':main()
