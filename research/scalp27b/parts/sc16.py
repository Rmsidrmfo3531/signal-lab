# Score scalp, the eleventh question of the room (asked 2027-01-02 10:42, mended 10:52): on coins with Binance data, does the score know anything about the next four
# hours? All signals, not trades. Written down before any result of it. No rule, nothing learnt; the predictions sc1 kept, three seeds.
#   signals: first of a coin within four hours (48 bars after the one before it that counted); 2022-01 .. 2026-11; rank under 200; P finite
#   Y      : open of bar e+1 to open of bar e+48 (sc3's good_start; the last close where the series ends or breaks), minus BTC over the same bars, per cent
#   N      : side x own move (not minus BTC) - side x funding - the round trip C: what buying at once and only waiting would have brought
#   days   : UTC; rank correlation of P and Y on days of 20 signals or more, every day the same weight
#   "on coins with data the score has power" if on all three seeds
#     1 the mean correlation is above 0 in each of the four periods   2 its 90 % range over all days, drawn in 30-day blocks, lies above 0
#     3 signals with |P|-C > 2: mean of (side x Y - C - side x funding) above 0 in each of the four periods, every day the same weight, and also without the five best days
#   reading: 1,2,3 power is left; 1,2 only: the order is right but smaller than the costs; otherwise: this model is put aside for such coins
#   shown  : the same for coins without data, for N, long and short, rank; P changed inside the day (200 times)
#   the mark: tk24h of sc1, whose twin was chosen from the whole history (the third reader's objection). Beside it a mark that sees only the past: a candidate by name
#   with traded money in the 24 hours before and a price that, in the middle of those hours, was within 5 % of a power of ten of Gate's. Judged on the first, shown on both.
# Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import json,numpy as np,pandas as pd,sc1,sc3,sc11
from scipy.stats import rankdata
from sc1 import ix,S,Px,N5,SRC,funding,say
H0=(1609459200-1601510400)//3600;Pd=[(n,ix(a),ix(b)) for n,a,b in(('22-23','2022','2024'),('2024','2024','2025'),('2025','2025','2026'),('2026','2026','2026-12-01'))]
def outcome(k,e,o_b):
    # own move, BTC's move, funding paid by a long, all in per cent; nan where a trade could not have started
    A,br,last,z,f=Px.get(k);a=e+1;L=len(A);ok=(a<min(last,N5-2))&(a-1>=z);R=np.full((3,len(e)),np.nan);cb=np.r_[0,np.cumsum(br)]
    for i in np.flatnonzero(ok):
        x=int(a[i]);en=float(A[x-z,0])
        if cb[x+1-z]-cb[max(x-12-z,0)] or not en>0 or abs(en/float(A[x-1-z,3])-1)>.3:continue
        b=min(int(e[i])+48,N5-1);g=cb[b+1-z]-cb[x+1-z] if b+1-z<=L else 1
        if g and b<=last:b=x+1+int(np.flatnonzero(br[x+1-z:b+1-z])[0]);ex=float(A[b-1-z,3])
        elif b>last:b=last+1;ex=float(A[min(last,N5-1)-z,3])
        else:ex=float(A[b-z,0])
        n=len(f)-1;R[:,i]=100*(ex/en-1),100*(o_b[min(b,N5-1)]/o_b[x]-1),100*(f[min(b//12+1,n)]-f[min(x//12+1,n)])
    return R
_X={}
def sym(s):
    if s not in _X:
        p=f'{SRC}/sym/{s}.npz';_X[s]=np.load(p)['x'][:,:2].astype(np.float64) if os.path.exists(p) else None
    return _X[s]
def past(k,e,cand):
    A,_,last,z,_=Px.get(k);n=(N5//12)-H0;hc=np.full(n,np.nan);i=(np.arange(n)+H0)*12+11-z;q=(i>=0)&(i<len(A))&(i+z<=last);hc[q]=A[i[q],3];out=np.zeros(len(e),bool);h=e//12-H0
    for s in cand.get(S[k],[]):
        x=sym(s)
        if x is None:continue
        m=min(n,len(x));r=np.log10(x[:m,0]/hc[:m]);d=pd.Series(np.abs(r-np.round(r))).rolling(24,min_periods=6).median().values;v=pd.Series(np.nan_to_num(x[:m,1])).rolling(24,min_periods=1).sum().values;j=h-1;g=(j>=0)&(j<m);jj=np.clip(j,0,m-1);out|=g&(d[jj]<.0212)&(v[jj]>0)
    return out
def days(d,v):
    # mean by day
    u,i=np.unique(d,return_inverse=True);return u,np.bincount(i,v)/np.bincount(i)
def corr(d,x,y,rng=None):
    o=np.argsort(d,kind='stable');d,x,y=d[o],x[o],y[o];u,st,c=np.unique(d,return_index=True,return_counts=True);U=[];V=[]
    for a,b,n in zip(u,st,c):
        if n<20:continue
        p=rankdata(x[b:b+n]);q=rankdata(y[b:b+n]);p=p if rng is None else rng.permutation(p);s=p.std()*q.std()
        if s>0:U.append(a);V.append(((p-p.mean())*(q-q.mean())).mean()/s)
    return np.array(U),np.array(V)
def blocks(u,v,q,N=4000):
    D=np.arange(u.min(),u.max()+1);w=np.full(len(D),np.nan);w[u-u.min()]=v;n=len(D);g=np.random.default_rng(0);X=[]
    for _ in range(N):j=(g.integers(0,n-29,n//30+1)[:,None]+np.arange(30)).ravel()[:n];X.append(np.nanmean(w[j]))
    return np.quantile(X,q)
def main():
    Z,M,e,k,has=sc11.load();rk=M['A'][:,list(M['feat']).index('rk')];cost=Z['cost'].astype(np.float64);base=np.isfinite(Z['p1'])&(rk<200)&(e>=ix('2022'))&(e<ix('2026-12-01'));keep=np.zeros(len(e),bool);R=np.full((3,len(e)),np.nan);pm=np.zeros(len(e),bool)
    t,x=sc1.bars('BTC_USDT');ob=np.full(N5,np.nan);ob[t]=x[:,0];c=np.full(N5,np.nan);c[t]=x[:,3];c=pd.Series(c).ffill().values;ob=np.where(np.isnan(ob),np.r_[np.nan,c[:-1]],ob);cand=json.load(open(SRC+'/sym/cand.json'))
    o=np.lexsort((e,k));o=o[base[o]];kk=k[o];st=np.flatnonzero(np.r_[True,np.diff(kk)>0]);en=np.r_[st[1:],len(kk)]
    for q,(a,b) in enumerate(zip(st,en)):
        j=o[a:b];l=-99;s=[]
        for i,v in zip(j,e[j]):
            if v-l>=48:s.append(i);l=v
        s=np.array(s);keep[s]=True;a_=int(kk[a]);R[:,s]=outcome(a_,e[s],ob);pm[s]=past(a_,e[s],cand)
        if q%150==0:say(q,S[a_],len(j),len(s))
        Px.d.clear()
    ok=keep&np.isfinite(R).all(0);say('신호',int(base.sum()),'네 시간 안 첫 번째',int(keep.sum()),'잴 수 있는 것',int(ok.sum()),'있음',round(float(has[ok].mean()),3),'지난 값만 본 표시',round(float(pm[ok].mean()),3),'두 표시가 같음',round(float((pm==has)[ok].mean()),3))
    V=[];day=(e*300+sc1.EP)//86400
    for n in('p1','p2','p3'):
        P=Z[n].astype(np.float64)
        for lab,mk in(('있음',has),('없음',~has),('있음 (지난 값만)',pm),('없음 (지난 값만)',~pm)):
            m=ok&mk&np.isfinite(P);d=day[m];p=P[m];y=R[0][m]-R[1][m];fu=R[2][m];C=cost[m];sg=np.sign(p);E=e[m];u,v=corr(d,p,y);pick=lambda a,b:(u>=(a*300+sc1.EP)//86400)&(u<(b*300+sc1.EP)//86400);T=[v[pick(a,b)].mean() for _,a,b in Pd];lo,hi=blocks(u,v,[.05,.95]);h=np.abs(p)-C>2;net=sg*y-C-sg*fu;own=sg*R[0][m]-C-sg*fu;G=[];O=[];W=[];F=[]
            for _,a,b in Pd:
                g=h&(E>=a)&(E<b);_,w=days(d[g],net[g]);G.append(w.mean());W.append(np.sort(w)[:-5].mean());_,w=days(d[g],own[g]);O.append(w.mean());F.append(net[g].mean())
            r=lambda a:[round(float(z),3) for z in a];print(f'== {n} {lab}: 신호 {int(m.sum())} 날 {len(u)} | 상관 {v.mean():+.4f} 90% {lo:+.4f}~{hi:+.4f} 구간 {r(T)} | 문턱 넘은 {int(h.sum())}건, 날마다 같은 무게 {r(G)} 좋은 5일 빼고 {r(W)} 건마다 {r(F)} BTC 안 뺀 값 {r(O)}',flush=True)
            if lab[:3]=='있음':
                for a,w in(('롱',sg>0),('숏',sg<0),('0~19위',rk[m]<20),('20~99위',(rk[m]>=20)&(rk[m]<100)),('100위 밖',rk[m]>=100)):
                    g=h&w;uu,vv=days(d[g],net[g]);print(f'==     {a}: {int(g.sum())}건 날마다 {vv.mean():+.3f} 구간 {r([days(d[g&(E>=s)&(E<t)],net[g&(E>=s)&(E<t)])[1].mean() for _,s,t in Pd])}')
                if n=='p1':g=np.random.default_rng(1);X=[corr(d,p,y,g)[1].mean() for _ in range(200)];print(f'==     날 안에서 점수를 섞으면 95% {np.quantile(X,.95):+.4f} 가장 큼 {max(X):+.4f}')
            if lab=='있음':V.append((all(z>0 for z in T),bool(lo>0),all(z>0 for z in G+W)));print('판정',n,V[-1],flush=True)
    say('끝',['①','②','③'],[all(v[i] for v in V) for i in range(3)])
if __name__=='__main__':main()
