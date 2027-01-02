# Score scalp, tenth question: what is left when only signals of coins with Binance data may be entered and the seats are filled again from the start?
# Written down on 2027-01-02 before any result. The ninth look only took known trades apart (18-21 % of the profit had Binance data).
#   data    : the yearly predictions sc1 kept, nothing learnt again; a signal counts as "with" when tk24h in sc1's measures is a number
#   judged  : the two books that are on paper now, each as it is: base (score > 3 after costs, take profit 6 %, stop 50 %) and win (2 / 3 % / no stop);
#             four hours, 10 seats, 6 a side, buying at once 0.2 % worse, costs and clock of sc3.once
#   PASSES only if for the same book on all three seeds the four periods all earn and the yearly mean is at least the largest drawdown (hourly marks)
#   shown   : entries 0.0 % worse (the live book measured +0.02 %); the rule of the corrected table (2 / 6 % / 50 %) to tell the effect of the seats; every rule on
#             all signals; the year 2025 alone (the first with four years of complete data to learn from)
#   All of this data was seen: passing is a find, not a confirmation. Failing takes the score scalp off the list until the other coins are shown to be enterable.
# Check first: the corrected table on all signals comes back (45.2/46.4/45.0 a year, 40.7/35.0/38.4). Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import glob,numpy as np,pandas as pd,sc1,sc3
from sc1 import ix,S,say
RULE={'기본':(3,.06,.5),'승률형':(2,.03,1e9),'교정B':(2,.06,.5)};KN=dict(p1=(45.2,40.7),p2=(46.4,35.0),p3=(45.0,38.4))
def load():
    g=lambda n:np.load(glob.glob(os.environ['DATA']+'/sc1kept/**/'+n,recursive=True)[0]);Z=g('sc1_scores.npz');M=g('sc1_measures.npz');assert list(Z['names'])==S
    e,k=Z['e'].astype(np.int64),Z['k'].astype(np.int64);assert (e==M['e']).all() and (k==M['k']).all();return Z,M,e,k,np.isfinite(M['A'][:,list(M['feat']).index('tk24h')])
def results(Q,j,d,tp,sl,xs):
    sc3.TP_,sc3.SL_=tp,sl;return {i:sc3.once(int(Q[1][i]),int(d[i]),int(Q[0][i]),float(Q[2][i]),xs) for i in j}
def judge(Q,lab,rules=('기본','승률형','교정B'),XS=(.002,0.)):
    d=np.sign(Q[3]).astype(int);z=np.abs(Q[3])-Q[2];O={}
    for r in rules:
        th,tp,sl=RULE[r];j=np.flatnonzero(z>th)
        for xs in XS:O[r,xs]=sc3.rep(sc3.account(Q,results(Q,j,d,tp,sl,xs),th=th),f'{lab} {r} 불리 {100*xs:.1f}')
    return O
def good(o):return bool(all(t>0 for t in o['T'][:4]) and o['yr']>=o['dd'])
def main():
    Z,_,e,k,has=load();cost,sd=Z['cost'].astype(np.float64),Z['sd'].astype(np.float64);V={r:[] for r in RULE};ok=[]
    for n in KN:
        p=Z[n].astype(np.float64);v=np.isfinite(p)&np.isfinite(sd);say('==',n,'신호',int(v.sum()),'있음',round(float(has[v].mean()),3));A=judge((e[v],k[v],cost[v],p[v],sd[v]),'모두',XS=(.002,));o=A['교정B',.002];ok.append(abs(o['yr']-KN[n][0])<.06 and abs(o['dd']-KN[n][1])<.06);print('    재현','됨' if ok[-1] else '안 됨')
        v&=has;O=judge((e[v],k[v],cost[v],p[v],sd[v]),'있음만')
        for r in RULE:V[r].append(good(O[r,.002]));print('판정',n,r,V[r][-1],'| 2025년',round(float(O[r,.002]['T'][2]),1),'불리 0.0:',good(O[r,0.]),flush=True)
    say('끝','재현 안 됨' if not all(ok) else {r:'통과 (발견)' if all(V[r]) else '탈락' for r in('기본','승률형')},V)
if __name__=='__main__':main()
