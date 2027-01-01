# sc1's yearly predictions again, nothing learnt and no rule changed. Beside the table of the finished study's own account (sc1), the same trades with the
# clock put right, as two readers asked on 2027-01-01 before sc1's result was known:
#   funding   a position opened a few seconds after the hour does not pay that hour's funding, one closed at the time limit does: (entry, exit]
#   drawdown  a trade closed on the hour is settled at that hour, not marked once more and settled an hour later
#   seats     a seat is free if the trade in it ended before the new entry (a bar after the signal), as on the server
#   also printed: the total without the best five trades and without the best five days, and how many take profits and stops fell in the entry bar itself
#   Added 2027-01-01 11:55 KST, after sc1's table was read (fails on all three seeds) and before this one was run, as CO asked at 10:36: the first mark is
#   the first hour after the entry, not after the signal, and the drawdown up to the end of November stands beside the whole one. Marks only, no trade changes.
# The verdict stays that of sc1; if the corrected table says otherwise, the answer is "not certain".
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import glob,numpy as np,pandas as pd,sc1
from sc1 import *
Z=np.load(glob.glob(os.environ['DATA']+'/sc1kept/**/sc1_scores.npz',recursive=True)[0]);assert list(Z['names'])==S
sc0=dict(out=sc1.out,curve=sc1.curve,run=sc1.run)
def out2(k,d,e,hz,delay,sl,tp,TH,XS):
    r=sc0['out'](k,d,e,hz,delay,sl,tp,TH,XS)
    if r is None:return None
    g,b,en=r;f=Px.get(k)[4];a=e+delay;n=len(f)-1;old=f[min((b-1)//12+1,n)]-f[min((a-1)//12+1,n)];end=b if b==min(e+hz,N5-1) and not HIT(k,d,a,b,en,sl,tp,TH) else b-1;new=f[min(end//12+1,n)]-f[min(a//12+1,n)];return g+d*old-d*new,b,en
def HIT(k,d,a,b,en,sl,tp,TH):
    # did the trade end inside its last bar (take profit or stop), not at the time limit
    A,_,_,z,_=Px.get(k);hi,lo=float(A[b-1-z,1]),float(A[b-1-z,2]);g,w=(hi,lo) if d>0 else (lo,hi);return bool(d*g>=d*en*(1+d*tp)*(1+d*TH) or (sl and d*w<=d*en*(1-d*sl)))
def curve2(R):
    a=ix('2022');n=(N5-a)//12+2;V=np.zeros(n);J=np.zeros(n+1)
    for r in R.itertuples():
        A,_,_,z,_=Px.get(r.k);h0=(r.e+1-a)//12+1;h1=(r.x-a-1)//12
        if h1>=h0:V[h0:h1+1]+=r.s*r.d*(A[a+np.arange(h0,h1+1)*12-1-z,3]/r.en-1)
        J[min(max(h1+1,h0),n)]+=r.s*r.r
    return np.cumsum(J[:n])+V
def run2(Q,th,tp,sl,TH,XS,hz=48,slots=10,same=6,vol=5.,per=10):
    E,K,C,P,V=Q;z=np.abs(P)-C;d=np.sign(P).astype(int);j=np.flatnonzero(z>th);j=j[np.lexsort((-z[j],E[j]))];pos={};R=[];cur=-1;n=0
    for i in j:
        e=int(E[i])
        if e!=cur:cur=e;n=0;pos={k:v for k,v in pos.items() if v[0]>e+1}
        k=int(K[i])
        if n>=per or len(pos)>=slots or k in pos or sum(v[1]==d[i] for v in pos.values())>=same:continue
        r=sc1.out(k,d[i],e,hz,1,sl,tp,TH,XS)
        if r is None:continue
        w=min(1.5,max(.4,vol/(V[i]*hz**.5)));pos[k]=(r[1],d[i]);n+=1;R.append((e,r[1],k,d[i],r[0]-C[i]/100,P[i],w,r[2]))
    R=pd.DataFrame(R,columns=['e','x','k','d','r','p','w','en']);R['s']=R.w/slots;return R
e,k,cost,sd=Z['e'].astype(np.int64),Z['k'].astype(np.int64),Z['cost'].astype(np.float64),Z['sd'].astype(np.float64)
for lab,n in(('원래 난수','p1'),('난수 2','p2'),('난수 3','p3')):
    p=Z[n].astype(np.float64);v=np.isfinite(p)&np.isfinite(sd);Q=(e[v],k[v],cost[v],p[v],sd[v]);print('==',lab)
    for fix in(0,1):
        sc1.out=out2 if fix else sc0['out'];sc1.curve=curve2 if fix else sc0['curve'];go=run2 if fix else sc0['run']
        for xs,th in((0,.0002),(.002,.002),(.004,.002)):
            for m,tp,sl in(('A 익3 손절없음',.03,0),('B 익6 손절50',.06,.5)):
                R=go(Q,2,tp,sl,th,xs);o=rep(R,f'{"교정" if fix else "원표"} {m} 불리{xs*100:.1f}');M=R[R.e<ix('2026-12-01')];q=M.r*M.s*100;nov=100*dds(sc1.curve(R)[:(ix('2026-12-01')-ix('2022'))//12]);one=M[M.x==M.e+2];print(f'      11월 말까지 낙 {nov:.1f} · 좋은 5건 뺀 합 {q.sum()-q.nlargest(5).sum():+.0f} · 들어간 봉에서 끝남 {len(one)}건(이김 {int((one.r>0).sum())}) · 통과 {all(g[1]>0 for g in o["T"][:4]) and o["yr"]>=o["dd"]}',flush=True)
say('끝')
