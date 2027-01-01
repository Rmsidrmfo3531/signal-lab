# Score scalp, third question: does a resting order a little further away do better than buying at once? Written down on 2027-01-01 before any result of it
# was seen. One rule, judged once, on the yearly predictions sc1 kept (nothing learnt again) and the clock of sc2.
#   signal  : |P| - C > 2, C the whole round trip of the study (0.21 / 0.31 / 0.51 %), the same signals and the same order of choice as buying at once
#   order   : L = open of the bar after the signal (a = e+1), 0.30 % better. Rests for the bars a, a+1, a+2. Filled at L in the first bar that goes 0.10 %
#             beyond L. A bar that is missing never fills and is counted apart. A break in the series (sc1's br) after a takes the order away.
#   exits   : take profit 6 % (counts once 0.20 % beyond it, never in the bar of the fill), stop 50 % (also in the bar of the fill; a bar that opens beyond
#             the stop settles at that open), else the open of bar e+48: four hours after the signal, not after the fill
#   costs   : entry 0.02 %; time C/2; stop C/2 + 0.20 %; take profit max(0.02 %, C/2 - 0.05 %); delisted or broken series as in sc1, C/2 + 1 %
#   seats   : 10, 6 a side, one a coin; a resting order holds its seat until the start of bar a+3, and a seat given back at an entry time is free for it
#   funding : (fill bar, exit]; marks from the first hour after the fill
#   PASSES only if on all three seeds: the four periods all earn, the yearly mean is at least the largest drawdown, and the yearly mean is higher than that of
#   buying at once 0.2 % worse (same seed, same 0.20 % for the take profit). All of this data was seen before: passing is a find, not a confirmation.
#   Shown beside it, not judged: 0.10 % more on every fill; four-week blocks; without the best five days; the year's difference in 30-day blocks; December;
#   buying at once 0.0 % worse with the same take profit (the live book measured +0.02 %, so a gain over the 0.2 % line alone may only be that line's penalty);
#   and the difference taken apart: both filled, only at once (order not reached / series missing / no seat), only the order.
# Also kept for a second reader: every signal over the bar with both results, before seats (sc3_p1..p3.npz). Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import glob,numpy as np,pandas as pd,sc1
from sc1 import ix,N5,EP,S,bars,Px,KEEP,say,dds,PER
HZ=48;OFF_,WAIT,THRU,TP_,TT,SL_=.003,3,.001,.06,.002,.5
FILL,MISS,NOT='체결','시세 빠짐','안 닿음'
Mi={}
def missing(k):
    if k not in Mi:
        t,_=bars(S[k]);A,_,_,z,_=Px.get(k);m=np.ones(len(A),bool);m[t-z]=False;Mi[k]=m
    return Mi[k]
def settle(k,d,e,m,en,first):
    # a position opened at en in bar m: (first bar not in it, exit price, kind). first: take profit counts in bar m too
    A,br,last,z,f=Px.get(k);b=min(e+HZ,N5-1);kind='time';gap=np.flatnonzero(br[m+1-z:b+1-z])
    if len(gap):b=m+1+int(gap[0]);ex=float(A[b-1-z,3]);kind='gone'
    elif b>last:b=last+1;ex=float(A[min(last,N5-1)-z,3]);kind='gone'
    else:ex=float(A[b-z,0])
    w=A[m-z:b-z];bad,good=(w[:,2],w[:,1]) if d>0 else (w[:,1],w[:,2]);st=en*(1-d*SL_);tp=en*(1+d*TP_)
    i=np.flatnonzero(d*bad<=d*st);g=d*good>=d*tp*(1+d*TT)
    if not first:g[:1]=False
    j=np.flatnonzero(g)
    if len(i) and (not len(j) or i[0]<=j[0]):
        q=int(i[0]);o=float(w[q,0]);ex=min(st,o) if d>0 else max(st,o);kind='stop';b=m+q+1
        if first and q==0:ex=st
    elif len(j):ex=tp;kind='tp';b=m+int(j[0])+1
    return b,ex,kind
def fund(k,d,m,b,kind):
    f=Px.get(k)[4];n=len(f)-1;end=b if kind=='time' else b-1;return d*(f[min(end//12+1,n)]-f[min(m//12+1,n)])
def good_start(k,e,en0):
    A,br,last,z,_=Px.get(k);a=e+1
    if a>=min(last,N5-2) or a-1<z or br[max(a-12-z,0):a+1-z].any():return False
    en=en0(float(A[a-z,0]));return en>0 and abs(en/float(A[a-1-z,3])-1)<=.3
def once(k,d,e,C,XS):
    # buying at once, costs of sc1
    if not good_start(k,e,lambda o:o*(1+d*XS)):return None
    A,_,_,z,_=Px.get(k);a=e+1;en=float(A[a-z,0])*(1+d*XS);b,ex,kind=settle(k,d,e,a,en,True);pen={'time':0,'gone':.01,'stop':.002,'tp':-.0005}[kind]
    return a,b,en,d*(ex/en-1)-fund(k,d,a,b,kind)-pen-C/100,kind
def rest(k,d,e,C,XS=0):
    # the resting order: (bar, first bar its seat is free, price, result, kind)
    if not good_start(k,e,lambda o:o):return None
    A,br,_,z,_=Px.get(k);a=e+1;L=float(A[a-z,0])*(1-d*OFF_);ms=missing(k);out=None;end=min(e+HZ,N5-1);hole=False
    for m in range(a,a+WAIT):
        if m>=end or m>=z+len(A) or (m>a and br[m-z]):hole=True;break
        if ms[m-z]:hole=True;continue
        if d*float(A[m-z,2 if d>0 else 1])<=d*L*(1-d*THRU):out=m;break
    if out is None:return a,a+WAIT,L,0.,MISS if hole else NOT
    b,ex,kind=settle(k,d,e,out,L,False);c=C/200;pen={'time':c,'gone':c+.01,'stop':c+.002,'tp':max(.0002,c-.0005)}[kind]+.0002
    return out,b,L,d*(ex/L-1)-fund(k,d,out,b,kind)-pen,kind
def account(Q,T,th=2,slots=10,same=6,vol=5.,per=10):
    # T: the result of every signal over the bar, by its place in Q
    E,K,C,P,V=Q;z=np.abs(P)-C;d=np.sign(P).astype(int);j=np.flatnonzero(z>th);j=j[np.lexsort((-z[j],E[j]))];pos={};R=[];cur=-1;n=0
    for i in j:
        e=int(E[i])
        if e!=cur:cur=e;n=0;pos={k:v for k,v in pos.items() if v[0]>e+1}
        k=int(K[i])
        if n>=per or len(pos)>=slots or k in pos or sum(v[1]==d[i] for v in pos.values())>=same:continue
        r=T[i]
        if r is None:continue
        pos[k]=(r[1],d[i]);n+=1;R.append((i,e,r[0],r[1],k,d[i],r[2],r[3],r[4],min(1.5,max(.4,vol/(V[i]*HZ**.5)))/slots))
    return pd.DataFrame(R,columns=['i','e','m','x','k','d','en','r','kind','s'])
def curve(R):
    a=ix('2022');n=(N5-a)//12+2;V=np.zeros(n);J=np.zeros(n+1)
    for r in R.itertuples():
        A,_,_,z,_=Px.get(r.k);h0=(r.m-a)//12+1;h1=(r.x-a-1)//12
        if h1>=h0:V[h0:h1+1]+=r.s*r.d*(A[a+np.arange(h0,h1+1)*12-1-z,3]/r.en-1)
        J[min(max(h1+1,h0),n)]+=r.s*r.r
    return np.cumsum(J[:n])+V
D0,D1=ix('2022')//288,ix('2026-12-01')//288
def rep(R,lab):
    F=R[~R.kind.isin([MISS,NOT])];c=curve(F);a=ix('2022');o=[];T=[]
    for n,s,t in PER:
        g=F[(F.e>=ix(s))&(F.e<min(ix(t),N5))];i,j=(ix(s)-a)//12,min((ix(t)-a)//12,len(c)-1);p=100*(g.r*g.s).sum();T.append(p);o.append(f'{n} {len(g)}건 승{100*(g.r>0).mean():.0f} 건{100*g.r.mean():+.2f} 합{p:+.1f} 낙{100*dds(c[i:j]-c[i]):.0f}')
    M=F[F.e<ix('2026-12-01')];N=int((R.e<ix('2026-12-01')).sum());p=M.r*M.s*100;day=p.groupby(M.e//288).sum().reindex(range(D0,D1),fill_value=0.);yr=p.sum()/4.915;dd=100*dds(c);dn=100*dds(c[:(ix('2026-12-01')-a)//12]);y=p.groupby(pd.to_datetime(EP+M.e*300,unit='s').dt.year).sum().round(1).to_dict()
    q=day.values;n=len(q)//28;bl=q[len(q)-28*n:].reshape(n,28).sum(1);x=bl[np.random.default_rng(0).integers(0,n,(20000,n))].sum(1)
    print(f'{lab} |',' | '.join(o));print(f'    해마다 {y} | 한 해 평균 {yr:+.1f} 전체 낙 {dd:.1f} (11월 말까지 {dn:.1f}) | 주문 {N} 체결 {len(M)} ({100*len(M)/max(N,1):.1f}%) 석 달에 {len(M)/4.915/4:.0f}건 | 승 {100*(M.r>0).mean():.1f}% 이긴 건 {100*M.r[M.r>0].mean():+.2f} 진 건 {100*M.r[M.r<=0].mean():+.2f} 가장 나쁜 건 원금의 {p.min():+.1f} 끝 {M.kind.value_counts().to_dict()}')
    print(f'    4주 묶음 합 5% {np.quantile(x,.05):+.0f} 2.5% {np.quantile(x,.025):+.0f} 이익 비율 {(x>0).mean():.3f} | 좋은 5일 뺀 합 {q.sum()-np.sort(q)[-5:].sum():+.0f} | 체결마다 0.10% 더: 한 해 {yr-.2*M.s.sum()/4.915:+.1f} 구간 {[round(float(t-.2*F.s[(F.e>=ix(s))&(F.e<min(ix(u),N5))].sum()),1) for t,(_,s,u) in zip(T,PER)]}',flush=True)
    return dict(T=T,yr=yr,dd=dd,day=q)
def diff(a,b,lab):
    d=a['day']-b['day'];n=len(d);g=np.random.default_rng(0);j=(g.integers(0,n-29,(5000,n//30+1))[:,:,None]+np.arange(30)).reshape(5000,-1)[:,:n];x=d[j].mean(1)*365;print(f'    {lab} 한 해 차이 {d.mean()*365:+.1f} 90% {np.quantile(x,.05):+.1f} ~ {np.quantile(x,.95):+.1f} 나을 비율 {(x>0).mean():.2f}')
def apart(B,R):
    lim=ix('2026-12-01');B=B[B.e<lim].set_index('i');R=R[R.e<lim].set_index('i');F=R[~R.kind.isin([MISS,NOT])];v=lambda X:100*(X.r*X.s).sum();c=B.index.intersection(F.index);o=B.loc[B.index.difference(F.index)];k=R.kind.reindex(o.index);l=F.loc[F.index.difference(B.index)];tot=0;print('    나눠 보기 (원금 %, 11월 말까지의 합)')
    for n,x,m in(('둘 다 체결: 지정가 - 바로',v(F.loc[c])-v(B.loc[c]),len(c)),('바로만: 주문이 안 닿음',-v(o[k==NOT]),int((k==NOT).sum())),('바로만: 시세 빠짐',-v(o[k==MISS]),int((k==MISS).sum())),('바로만: 지정가 쪽에 자리가 없음',-v(o[k.isna()]),int(k.isna().sum())),('지정가만 체결',v(l),len(l))):tot+=x;print(f'      {n:22s} {m:6d}건 {x:+8.1f}')
    print(f'      합 {tot:+.1f} (표의 차이 {v(F)-v(B):+.1f})')
    w=B[(B.x==B.m+1)];print(f'      바로 진입이 들어간 봉에서 끝난 것 {len(w)}건 합 {v(w):+.1f}',flush=True);assert abs(tot-(v(F)-v(B)))<1e-6
def main():
    Z=np.load(glob.glob(os.environ['DATA']+'/sc1kept/**/sc1_scores.npz',recursive=True)[0]);assert list(Z['names'])==S
    e,k,cost,sd=Z['e'].astype(np.int64),Z['k'].astype(np.int64),Z['cost'].astype(np.float64),Z['sd'].astype(np.float64);V=[];KN=dict(p1=(45.2,40.7),p2=(46.4,35.0),p3=(45.0,38.4))
    for lab,n in(('원래 난수','p1'),('난수 2','p2'),('난수 3','p3')):
        p=Z[n].astype(np.float64);v=np.isfinite(p)&np.isfinite(sd);Q=(e[v],k[v],cost[v],p[v],sd[v]);d=np.sign(Q[3]).astype(int);j=np.flatnonzero(np.abs(Q[3])-Q[2]>2);X={'바로 0.2':{},'바로 0.0':{},'지정가':{}}
        for i in j:
            a=(int(Q[1][i]),int(d[i]),int(Q[0][i]),float(Q[2][i]));X['바로 0.2'][i]=once(*a,.002);X['바로 0.0'][i]=once(*a,0.);X['지정가'][i]=rest(*a)
        say('==',lab,'문턱을 넘은 신호',len(j));O={};A_={}
        for m in X:A_[m]=account(Q,X[m]);O[m]=rep(A_[m],m)
        b,l=O['바로 0.2'],O['지정가'];same=abs(b['yr']-KN[n][0])<.06 and abs(b['dd']-KN[n][1])<.06;print(f'    재현 (교정표 {KN[n]}): {"됨" if same else "안 됨"}')
        diff(l,b,'지정가 - 바로 0.2');diff(l,O['바로 0.0'],'지정가 - 바로 0.0');apart(A_['바로 0.2'],A_['지정가'])
        q=[i for i in j if X['지정가'][i] is not None and X['바로 0.2'][i] is not None and Q[0][i]<ix('2026-12-01')];r=np.array([X['지정가'][i][3] for i in q]);b0=np.array([X['바로 0.2'][i][3] for i in q]);f=np.array([X['지정가'][i][4] not in(MISS,NOT) for i in q]);print(f'    자리 없이 신호마다: {len(q)}건 닿은 비율 {100*f.mean():.1f}% | 바로 {100*b0.mean():+.3f} (닿은 것 {100*b0[f].mean():+.3f}, 안 닿은 것 {100*b0[~f].mean():+.3f}) | 지정가 체결된 것 {100*r[f].mean():+.3f} 신호당 {100*r.mean():+.3f}')
        c=(all(t>0 for t in l['T'][:4]),l['yr']>=l['dd'],l['yr']>b['yr']);V.append((lab,same,c));print('판정',lab,'네 구간 이익',c[0],'평균>=낙폭',c[1],'바로 0.2보다 나음',c[2],flush=True)
        G=lambda m,c,t:np.array([(np.nan if X[m][i] is None else X[m][i][c]) for i in j],t);H=lambda m:np.array(['없음' if X[m][i] is None else X[m][i][4] for i in j])
        np.savez_compressed(f'{KEEP}sc3_{n}.npz',e=Q[0][j].astype(np.int32),k=Q[1][j].astype(np.int16),d=d[j].astype(np.int8),p=Q[3][j].astype(np.float32),cost=Q[2][j].astype(np.float32),sd=Q[4][j].astype(np.float32),names=np.array(S),**{a+b:G(m,c,np.float64) for a,m in(('once_','바로 0.2'),('once0_','바로 0.0'),('rest_','지정가')) for c,b in enumerate(('bar','free','entry','result'))},**{a+'kind':H(m) for a,m in(('once_','바로 0.2'),('once0_','바로 0.0'),('rest_','지정가'))})
    say('끝','재현 안 됨: 판정 없음' if not all(v[1] for v in V) else '통과 (발견)' if all(all(v[2]) for v in V) else '탈락',V)
if __name__=='__main__':main()
