# Q5, second half: every stop of the final rule against ten-second bars, one-minute bars and, for the largest ones, single trades of the archive.
# The study books a stop at the worse of its price and the 5m open, moved 30 % of the way to the worst price of that 5m bar, and twice the slippage.
import sys,os,time,gzip,io
from concurrent.futures import ProcessPoolExecutor
from common import *
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../scalp27'));sys.path.insert(0,'.')
import build,pandas as pd
get=build.get;n_,f_,t_=parts();q=mix(n_,f_,t_);INFO=json.load(open(W+'/info.json'));t0=time.time()
def month(t):return pd.Timestamp(t,unit='s').strftime('%Y%m')
def arr(b,c):
    try:x=np.array(pd.read_csv(io.BytesIO(gzip.decompress(b)),header=None,usecols=range(c),dtype=np.float64))
    except Exception as e:return None
    return x[x[:,0].argsort(kind='stable')]
def windows(a):
    # of one file only the minutes around the stops are kept
    k,ts=a;b=get(f'futures_usdt/candlesticks_10s/{k[1]}/{k[0]}-{k[1]}.csv.gz');x=None if b is None else arr(b,6)
    return k,None if x is None else [x[(x[:,0]>=t)&(x[:,0]<t+360)] for t in ts]
LIMIT=int(os.environ.get('LIMIT',0))
def look(nm_,R):
    T=R['T'];E=T[T['why']==ord('S')];E=E[:LIMIT] if LIMIT else E;sy=nm[E['s']];d=E['d'];X=E['px']*(1-d*RULE['stop']);t=T0+E['x5'].astype(np.int64)*300;sl=np.where(E['k']<20,5,np.where(E['k']<100,10,20))*2/1e4;ref=E['px'];sim=E['xp']*(1-d*sl);keys=sorted({(s,month(a)) for s,a in zip(sy,t)});print('==',nm_,'손절',len(E),'건, 파일',len(keys),flush=True)
    at={k:[] for k in keys}
    for i in range(len(E)):at[(sy[i],month(t[i]))].append(i)
    A={}
    with ProcessPoolExecutor(4,initializer=build.fresh) as e:
        for k,w in e.map(windows,[(k,[int(t[i]) for i in at[k]]) for k in keys],chunksize=4):
            if w is not None:A.update(zip(at[k],w))
    if len(A)<len(E):print('   10초 자료 없음',len(E)-len(A),'건',sorted({(sy[i],month(t[i])) for i in range(len(E)) if i not in A})[:8])
    o=np.full((len(E),6),np.nan);bars=0;bad=0
    for i in range(len(E)):
        w=A.get(i)
        if w is None:continue
        v=w[w[:,0]<t[i]+300]
        if not len(v):continue
        # columns as in the other bar files: time, volume, close, high, low, open
        hi,lo,cl,op=v[:,3],v[:,4],v[:,2],v[:,5];bars+=1;D=_s5(E['s'][i],E['x5'][i]);bad+=abs(hi.max()/D[1]-1)>1e-3 or abs(lo.min()/D[2]-1)>1e-3
        z=np.flatnonzero(lo<=X[i]) if d[i]>0 else np.flatnonzero(hi>=X[i])
        if not len(z):continue
        j=z[0];worst=lo[j] if d[i]>0 else hi[j];nx=w[w[:,0]>v[j,0]];nxt=nx[0,2] if len(nx) else cl[j];m=v[(v[:,0]//60)==(v[j,0]//60)];m=m[m[:,0]>=v[j,0]];w60=m[:,4].min() if d[i]>0 else m[:,3].max();first=min(X[i],op[j]) if d[i]>0 else max(X[i],op[j]);o[i]=[first,cl[j],worst,nxt,m[-1,2],w60]
    print('   10초봉으로 본 것',bars,'5분봉의 고저와 다른 것',bad);s=lambda p:100*d*(X-p)/ref;S_=s(sim);C_=['선에서 바로','그 10초의 끝','그 10초의 가장 나쁜 값','다음 10초의 끝','그 1분의 끝','그 1분의 가장 나쁜 값'];y=YR[E['x5']//12];ok=np.isfinite(o[:,0]);q_=lambda a:f"평균 {np.mean(a):5.2f} 가운데 {np.median(a):5.2f} 90% {np.quantile(a,.9):5.2f} 99% {np.quantile(a,.99):5.2f} 최대 {np.max(a):6.2f}"
    print('   손절선보다 얼마나 더 나쁘게 나갔나 (들어간 값의 %, 건마다)');print(f"   {'연구의 가정 (비용 포함)':22s} {q_(S_[ok])}")
    for j,c in enumerate(C_):print(f"   {c:22s} {q_(s(o[:,j])[ok])}")
    print('   손절 때문에 한 해 결과가 얼마나 달라지나 (연구의 가정과의 차이, 한쪽 1배일 때 %)')
    for j,c in enumerate(C_):e=E['w']/100*(S_-s(o[:,j]));print(f"   {c:22s}",' '.join(f"{v}: {100*np.nansum(e[y==v]):+.1f}" for v in range(2022,2027)))
    print('   해마다 손절 건수',{v:int((y==v).sum()) for v in range(2022,2027)},'손절이 까먹은 몫',{v:round(100*float(E['r'][y==v].sum())) for v in range(2022,2027)});return E,X,t,sy,S_,o,s
def _s5(s,x5):import sim as _m;return _m._d[s][x5-S[s][1]*12]
R=runk(q,ATR,None,2022,2026,**RULE);E,X,t,sy,S_,o,s=look('다 (기본)',R)
print('== 많이 거듭된 손절');u,c=np.unique([f'{a} {month(b)}' for a,b in zip(sy,t)],return_counts=True);top=[u[i] for i in np.argsort(-c)[:10]];print('  ',', '.join(f'{u[i]} {c[i]}건' for i in np.argsort(-c)[:14]))
for k in top[:4]:
    a,m=k.split();T=R['T'];z=T[(nm[T['s']]==a)&np.array([month(T0+int(x)*300)==m for x in T['x5']])];print(f'-- {k}: 그 달에 끝난 매매 {len(z)}건, 합 {100*z["r"].sum():+.1f}%, 손절 {(z["why"]==ord("S")).sum()}건');i=np.flatnonzero((sy==a)&np.array([month(x)==m for x in t]))
    for j in i[:24]:print(f"     {pd.Timestamp(t[j],unit='s')} {'롱' if E['d'][j]>0 else '숏'} 들어간 값 {E['px'][j]:.6g} 손절선 {X[j]:.6g} | 선보다 나쁜 폭 %: 가정 {S_[j]:.2f}, 10초 끝 {s(o[:,1])[j]:.2f}, 10초 최악 {s(o[:,2])[j]:.2f}, 1분 최악 {s(o[:,5])[j]:.2f}")
print('== 낱낱의 체결로 본 가장 큰 손절 (선을 넘은 첫 체결 뒤)',flush=True);w=np.where(np.isfinite(o[:,2]),s(o[:,2]),0);big=list(np.argsort(-np.maximum(w,S_))[:40])+[int(j) for k in top[:2] for j in np.flatnonzero((sy==k.split()[0])&np.array([month(x)==k.split()[1] for x in t]))];big=list(dict.fromkeys(int(b) for b in big));res=[]
for a,m in sorted({(sy[i],month(t[i])) for i in big}):
    b=get(f'futures_usdt/trades/{m}/{a}-{m}.csv.gz')
    if b is None:print('   체결 자료 없음',a,m);continue
    x=np.array(pd.read_csv(io.BytesIO(gzip.decompress(b)),header=None));x=x[x[:,0].argsort(kind='stable')]
    if not res:print('   자료 모양',x[:2].tolist())
    mu=INFO[a][2]
    for i in [i for i in big if (sy[i],month(t[i]))==(a,m)]:
        z=x[(x[:,0]>=t[i])&(x[:,0]<t[i]+330)];p,v=z[:,2],z[:,3];h=np.flatnonzero(p<=X[i]) if E['d'][i]>0 else np.flatnonzero(p>=X[i])
        if not len(h):continue
        j=h[0];ta=z[j,0];after=lambda sec:p[np.searchsorted(z[:,0],ta+sec,'right')-1];side=(v<0) if E['d'][i]>0 else (v>0)
        def fill(usd,lag):
            # the same amount taken from the trades that went the same way, from `lag` seconds after the line was passed
            k=np.flatnonzero((z[:,0]>=ta+lag)&side);g=np.abs(v[k])*p[k]*mu;c=np.cumsum(g);n=np.searchsorted(c,usd)+1;k=k[:n]
            return np.nan if not len(k) else (p[k]*np.abs(v[k])).sum()/np.abs(v[k]).sum()
        f=lambda y_:100*E['d'][i]*(X[i]-y_)/E['px'][i];res.append([S_[i],f(after(.5)),f(after(1)),f(after(3)),f(after(10)),f(fill(600,.5)),f(fill(7200,.5)),w[i],float(E['w'][i])]);print(f"     {a[:-5]:10s} {pd.Timestamp(t[i],unit='s')} {'롱' if E['d'][i]>0 else '숏'} 가정 {S_[i]:5.2f}% | 0.5초 뒤 {f(after(.5)):5.2f} 1초 {f(after(1)):5.2f} 3초 {f(after(3)):5.2f} 10초 {f(after(10)):5.2f} | 0.5초 뒤부터 600달러 {f(fill(600,.5)):5.2f}, 7200달러 {f(fill(7200,.5)):5.2f} | 10초 최악 {w[i]:5.2f}",flush=True)
r=np.array(res);print('   모은 것',len(r),'건 평균 %%: 가정 %.2f | 0.5초 뒤 %.2f 1초 %.2f 3초 %.2f 10초 %.2f | 600달러 %.2f 7200달러 %.2f | 10초 최악 %.2f'%tuple(np.nanmean(r[:,:8],0)),round(time.time()-t0),'초')
M=runk(q,ATR,None,2022,2026,**{**RULE,'emode':0});look('다, 시장가',M)
print('== 손절을 1분 안의 가장 나쁜 값으로 모두 바꾸면 (gap=1, 5분봉 안의 가장 나쁜 값은 그보다 더 나쁨)')
for t_,k in(('가정대로 (gap 0.3)',{}),('5분봉 안 가장 나쁜 값 (gap 1)',dict(gap=1.)),('gap 0.6',dict(gap=.6)),('시장가, gap 1',dict(emode=0,gap=1.)),('시장가 비용 2배, gap 1',dict(emode=0,gap=1.,**TWICE))):go(t_,q,**k)
