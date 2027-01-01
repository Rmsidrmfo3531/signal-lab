# Score scalp, sixth question: how much of the past profit is left when the entry is a few seconds late? Written down on 2027-01-01 before any result.
#   trades  : buying at once at the open (sc3's line '바로 0.0', first set of seeds, 2022 to November 2026, seats as they were): 10,555, of which 709 ended
#             in the bar they entered. The same trades are scored again with another entry price. Seats are not dealt again, no drawdown is claimed.
#   ticks   : Gate.io's public monthly files of single trades, the entry bar only. ALL trades are looked up, not a sample. If the files are not done in LIMIT
#             seconds, the sample agreed before is used: the 709 and 200 a year of the others (drawn here, rng 0), weighted back to their numbers.
#   late by : T = 4 s (judged; the live book's median), 1 s and 12.5 s (shown). Entry = the first trade at or after T in that bar.
#             Beside it: the last trade up to T, the first trade of a taker on our own side from T on, and how late the trade used really was.
#   worse   : 100 * d * (entry / open of the 5m bar - 1). Spread and slippage are in the round trip already and are not added.
#   again   : only trades AFTER the entry trade count inside the bar, in their order: take profit 6 % (0.20 % beyond it) or stop 50 %, both from the new
#             entry. Later bars, the time limit (signal + 4 h), costs and funding as in sc3. Done the same way for the trades that did not end in the entry bar.
#   check   : entered at the open and played over all ticks of the bar, sc3's result must come back within 0.05 points for at least 95 % of the trades (T = 0,
#             the first trade of the bar, is shown beside it: it may differ from the open), and sc3's yearly mean and
#             count must come back (62.6, 10,555, 709). Otherwise nothing is judged.
#   READ (4 s, every trade one vote, 95 % range by day): upper end under 0.1 -> "the open was a fair assumption"; lower end over 0.2 -> "even the 0.2 % line
#             was too kind"; else "not known". Without ticks for more than 5 % of the trades nothing is judged.
#   Shown, not judged: weighted by the money in the trade, the two groups apart, years, size ranks, what is left of the result at 1 / 4 / 12.5 s.
# All of this data was seen before. Public data only, no keys, no orders.
#   Second run (18:30 KST): the first (53115593006) read no trades for most of 2022, 21 % missing, so it judged nothing. The files before December 2022 put a
#   space before each number and the reader dropped them. Only the reader is changed; its other numbers had been seen by then. Nov 2026 has no trade files.
import os,sys;os.environ.setdefault('POLARS_MAX_THREADS','1');sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import glob,io,time,requests,numpy as np,pandas as pd,sc3
from concurrent.futures import ProcessPoolExecutor,as_completed
from sc3 import ix,N5,EP,S,Px,KEEP,say,account,rep,HZ,SL_,TP_,TT,fund
LAGS=(0.,1.,4.,12.5);LIMIT=float(os.environ.get('LIMIT',2100));G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/';_s=None
def grab(a):
    # one file: the trades of the entry bars asked for. None: the file is not there; a string: it could not be read
    global _s
    import polars as pl
    s,m,ts=a;_s=_s or requests.Session()
    for n in range(5):
        try:
            r=_s.get(f'{G}futures_usdt/trades/{m}/{s}-{m}.csv.gz',timeout=90)
            if r.status_code in(403,404):return a,None,0
            if r.status_code!=200:raise RuntimeError(r.status_code)
            x=pl.read_csv(r.content,has_header=False,infer_schema=False,truncate_ragged_lines=True).select([pl.nth(i).str.strip_chars().cast(pl.Float64,strict=False) for i in range(4)]).to_numpy();o=[]
            x=x[np.isfinite(x[:,[0,2,3]]).all(1)&(x[:,2]>0)];x=x[np.lexsort((x[:,1],x[:,0]))]
            for t in ts:i,j=np.searchsorted(x[:,0],(t,t+300));o.append(x[i:j][:,[0,2,3]]-np.array([t,0,0]))
            return a,o,len(r.content)
        except Exception as e:err=repr(e)[:120];time.sleep(.7*(n+1))
    return a,err,0
def entry(z,T,d):
    # place of the first trade at or after T, of the last one up to T, of the first one from T on by a taker on our side; -1 = none
    i=int(np.searchsorted(z[:,0],T,'left'));l=int(np.searchsorted(z[:,0],T,'right'))-1;q=np.flatnonzero(z[i:,2]*d>0);return (i if i<len(z) else -1),l,(i+int(q[0]) if len(q) else -1)
def again(k,d,e,C,z,i):
    # the trade entered at tick i of its entry bar: (result, kind, ended in the entry bar)
    A,br,last,z0,_=Px.get(k);a=e+1;en=z[i,1];st=en*(1-d*SL_);tp=en*(1+d*TP_);p=z[i+1:,1];bad=np.flatnonzero(d*p<=d*st);good=np.flatnonzero(d*p>=d*tp*(1+d*TT));b=ex=kind=None
    if len(bad) and (not len(good) or bad[0]<good[0]):b,ex,kind=a+1,st,'stop'
    elif len(good):b,ex,kind=a+1,tp,'tp'
    else:
        end=min(e+HZ,N5-1);kind='time';gap=np.flatnonzero(br[a+1-z0:end+1-z0])
        if len(gap):end=a+1+int(gap[0]);ex=float(A[end-1-z0,3]);kind='gone'
        elif end>last:end=last+1;ex=float(A[min(last,N5-1)-z0,3]);kind='gone'
        else:ex=float(A[end-z0,0])
        b=end;w=A[a+1-z0:end-z0];lo,hi=(w[:,2],w[:,1]) if d>0 else (w[:,1],w[:,2]);x=np.flatnonzero(d*lo<=d*st);y=np.flatnonzero(d*hi>=d*tp*(1+d*TT))
        if len(x) and (not len(y) or x[0]<=y[0]):q=int(x[0]);o=float(w[q,0]);ex=min(st,o) if d>0 else max(st,o);kind='stop';b=a+2+q
        elif len(y):ex=tp;kind='tp';b=a+2+int(y[0])
    pen={'time':0,'gone':.01,'stop':.002,'tp':-.0005}[kind];return d*(ex/en-1)-fund(k,d,a,b,kind)-pen-C/100,kind,b==a+1
def mean(x,w,day):
    ok=np.isfinite(x);x,w,day=x[ok],w[ok],day[ok];m=(w*x).sum()/w.sum();g=np.bincount(np.unique(day,return_inverse=True)[1],w*(x-m));n=len(g);se=(np.sum(g*g)*n/max(n-1,1))**.5/w.sum();return m,m-1.96*se,m+1.96*se,n
def line(lab,x,w,day):
    if not np.isfinite(x).any():print(f'  {lab} 없음');return np.nan,np.nan,np.nan
    m,a,b,n=mean(x,w,day);o=np.argsort(x);v=x[np.isfinite(x)];print(f'  {lab:30s} {len(v):6d}건 {n:4d}일 평균 {m:+.3f} 범위 {a:+.3f} ~ {b:+.3f} | 가운데 {np.median(v):+.3f} 10% {np.quantile(v,.1):+.2f} 90% {np.quantile(v,.9):+.2f}',flush=True);return m,a,b
def main():
    Z=np.load(glob.glob(os.environ['DATA']+'/sc3kept/**/sc3_p1.npz',recursive=True)[0]);assert list(Z['names'])==S
    Q=tuple(Z[n].astype(t) for n,t in(('e',np.int64),('k',np.int64),('cost',np.float64),('p',np.float64),('sd',np.float64)));kd=Z['once0_kind'];T={i:None if kd[i]=='없음' else (int(Z['once0_bar'][i]),int(Z['once0_free'][i]),float(Z['once0_entry'][i]),float(Z['once0_result'][i]),str(kd[i])) for i in range(len(kd))}
    R=account(Q,T);o=rep(R,'바로 0.0 (난수 1)');R=R[R.e<ix('2026-12-01')].reset_index(drop=True);R['C']=Q[2][R.i.values];one=(R.x==R.m+1).values;N=len(R);same=abs(o['yr']-62.6)<.06 and N==10555 and one.sum()==709;say('재현',N,int(one.sum()),round(o['yr'],2),'됨' if same else '안 됨')
    yr=pd.to_datetime(EP+R.e*300,unit='s').dt.year.values;day=(R.e//288).values;t0=(EP+(R.e+1)*300).values;rng=np.random.default_rng(0);samp=one.copy()
    for y in range(2022,2027):j=np.flatnonzero(~one&(yr==y));samp[rng.choice(j,200,replace=False)]=True
    K={}
    for i in range(N):K.setdefault((S[R.k[i]],pd.Timestamp(t0[i],unit='s').strftime('%Y%m')),[]).append(i)
    J=sorted(K,key=lambda q:not samp[K[q]].any());say('파일',len(J),'그중 표본이 든 것',sum(samp[K[q]].any() for q in J));X=[None]*N;none=[];fail=[];tb=0;late=[];t1=time.time()
    with ProcessPoolExecutor(5) as p:
        it=iter(J);run=set();done=0;from concurrent.futures import wait,FIRST_COMPLETED
        while 1:
            while len(run)<15 and time.time()-t1<LIMIT:
                q=next(it,None)
                if q is None:break
                run.add(p.submit(grab,(*q,[int(t0[i]) for i in K[q]])))
            if not run:break
            f,run=wait(run,return_when=FIRST_COMPLETED)
            for u in f:
                (s,m,_),r,n=u.result();done+=1;tb+=n
                if r is None:none.append((s,m))
                elif isinstance(r,str):fail.append((s,m,r))
                else:
                    for i,z in zip(K[s,m],r):X[i]=z
                if done%400==0:say(done,'파일',round(tb/1e9,1),'GB')
    full=done==len(J);use=np.ones(N,bool) if full else samp;w=np.ones(N)
    if not full:
        for y in range(2022,2027):w[samp&~one&(yr==y)]=(~one&(yr==y)).sum()/200
    say('읽은 파일',done,'/',len(J),round(tb/1e9,1),'GB, 파일 없음',len(none),none[:8],'못 읽음',len(fail),fail[:4],'->','전부' if full else '표본')
    nl=len(LAGS);P=np.full((N,nl,3),np.nan);LT=np.full((N,nl),np.nan);RS=np.full((N,nl),np.nan);ONE=np.zeros((N,nl),bool);KD=np.full((N,nl),'',object);OP=np.full(N,np.nan);BK=np.full(N,np.nan);ft=np.full(N,np.nan);hl=np.zeros(N,bool)
    for i in np.flatnonzero(use):
        z=X[i];A,_,_,z0,_=Px.get(R.k[i]);a=R.e[i]+1;OP[i]=A[a-z0,0]
        if z is None or not len(z):continue
        ft[i]=z[0,0];hl[i]=abs(z[:,1].max()/A[a-z0,1]-1)<1e-5 and abs(z[:,1].min()/A[a-z0,2]-1)<1e-5
        BK[i]=again(int(R.k[i]),int(R.d[i]),int(R.e[i]),R.C[i],np.vstack([[0,OP[i],0],z]),0)[0]
        for c,L in enumerate(LAGS):
            j=entry(z,L,R.d[i])
            for h in range(3):P[i,c,h]=z[j[h],1] if j[h]>=0 else np.nan
            if j[0]>=0:LT[i,c]=z[j[0],0]-L;RS[i,c],KD[i,c],ONE[i,c]=again(int(R.k[i]),int(R.d[i]),int(R.e[i]),R.C[i],z,j[0])
    idx=[i for i in range(N) if X[i] is not None];n=np.array([len(X[i]) for i in idx]);tk=np.concatenate([X[i] for i in idx]) if idx else np.zeros((0,3))
    np.savez_compressed(KEEP+'sc6.npz',e=R.e.values.astype(np.int32),k=R.k.values.astype(np.int16),d=R.d.values.astype(np.int8),s=R.s.values,C=R.C.values,r=R.r.values,one=one,samp=samp,open=OP,price=P,lag=LT,result=RS,kind=KD.astype('U4'),names=np.array(S),tick_trade=np.array(idx,np.int32),tick_n=n.astype(np.int32),tick_t=tk[:,0].astype(np.float32),tick_p=tk[:,1],tick_v=tk[:,2].astype(np.float32))
    U=use;d=R.d.values[:,None,None];B=100*d*(P/OP[:,None,None]-1);r0=R.r.values;s=R.s.values;has=np.isfinite(P[:,0,0]);rk=np.where(R.C<.25,0,np.where(R.C<.4,1,2))
    print('== 자료');G2=(('첫 봉에서 끝난 것',one),('나머지',~one))
    for n,g in G2:g=g&U;h=g&has;print(f'  {n}: {g.sum()}건, 체결 자료 없음 {(g&~has).sum()} ({100*(g&~has).sum()/g.sum():.1f}%, 그중 파일은 있으나 그 봉에 체결이 없음 {sum(X[i] is not None for i in np.flatnonzero(g&~has))}), 4초 뒤 체결 없음 {(h&~np.isfinite(P[:,2,0])).sum()} | 첫 체결이 1초 넘어 {(ft[h]>1).sum()} 4초 넘어 {(ft[h]>4).sum()} | 첫 체결 = 시가 {100*(abs(B[h,0,0])<.001).mean():.1f}% | 고저가 5분봉과 같음 {100*hl[h].mean():.1f}%')
    h=U&has;rb=0
    for n,x in(('첫 체결',RS[:,0]),('시가',BK)):fit=abs(x-r0)<5e-4;rb=fit[h].mean();print(f'  {n}로 다시 셈 = sc3 결과: {100*rb:.1f}% (첫 봉 것 {100*fit[h&one].mean():.1f}%), 합 차이 {100*((x-r0)*s*w)[h].sum():+.2f}')
    print('  체결 시각이 1초 단위뿐인 거래',{y:f"{100*np.mean([np.all(X[i][:,0]%1==0) for i in np.flatnonzero(h&(yr==y))]):.0f}%" for y in range(2022,2027)})
    V=None
    for c,L in enumerate(LAGS):
        print(f'== {L}초');v=line('시가보다 불리 (T 뒤 첫 체결)',B[U,c,0],w[U],day[U]);V=v if L==4. else V
        line('  금액으로 가중',B[U,c,0],(w*s)[U],day[U]);line('  T까지의 마지막 체결',B[U,c,1],w[U],day[U]);line('  T 뒤 우리와 같은 쪽 체결',B[U,c,2],w[U],day[U])
        for n,g in G2:line('  '+n,B[U&g,c,0],w[U&g],day[U&g])
        q=LT[U&np.isfinite(LT[:,c]),c];print(f'    쓴 체결의 늦음: T보다 가운데 {np.median(q):.2f}초 90% {np.quantile(q,.9):.2f} 99% {np.quantile(q,.99):.1f}; 5초 넘게 늦은 것 {100*(q>5).mean():.1f}%')
        if L in(4.,):
            for y in range(2022,2027):line(f'    {y}',B[U&(yr==y),c,0],w[U&(yr==y)],day[U&(yr==y)])
            for n,g in(('20위 안',0),('20~99위',1),('100위부터',2)):line('    '+n,B[U&(rk==g),c,0],w[U&(rk==g)],day[U&(rk==g)])
            for n,g in(('롱',1),('숏',-1)):line('    '+n,B[U&(R.d.values==g),c,0],w[U&(R.d.values==g)],day[U&(R.d.values==g)])
    print('== 손익 (같은 거래를 다시 셈, 자리는 그대로. 원금 %, 한 해 평균. 체결이 없는 거래는 모든 줄에서 뺌)');g0=U&np.isfinite(RS).all(1);M=100*w*s/4.915;nd=ix('2026-12-01')//288-ix('2022')//288
    def ci(x,g):
        q=np.bincount(day[g]-ix('2022')//288,x[g],nd);se=(nd*q.var(ddof=1))**.5;return q.sum(),q.sum()-1.96*se,q.sum()+1.96*se
    for n,g in(('전부',g0),*((a,b&g0) for a,b in G2)):
        b=(M*r0)[g].sum();print(f'  {n} {g.sum()}건 | 시가 가정 {b:+.1f} (승 {100*np.average(r0[g]>0,weights=w[g]):.1f}%)')
        for c,L in enumerate(LAGS):
            x=RS[:,c];df=ci(np.nan_to_num(M*(x-r0)),g);print(f'     {L:4.1f}초 {(M*x)[g].sum():+6.1f} 남은 몫 {100*(M*x)[g].sum()/b:5.1f}% 차이 {df[0]:+.1f} ({df[1]:+.1f} ~ {df[2]:+.1f}) | 승 {100*np.average(x[g]>0,weights=w[g]):.1f}% 건당 {100*np.average(x[g],weights=w[g]):+.3f} | 첫 봉에서 끝남 {int(ONE[g,c].sum())} | 해마다 { {y:round(float((M*x*4.915)[g&(yr==y)].sum()),1) for y in range(2022,2027)} }')
    for L2 in(0.,.002):
        x=np.full(N,np.nan)
        for i in np.flatnonzero(g0):q=sc3.once(int(R.k[i]),int(R.d[i]),int(R.e[i]),R.C[i],L2);x[i]=np.nan if q is None else q[3]
        print(f'  견줌: 같은 거래를 시가보다 {100*L2:.1f}% 불리하게 사면 {np.nansum((M*x)[g0]):+.1f}')
    mis=(w*(U&~np.isfinite(P[:,2,0]))).sum()/w[U].sum();ok=same and rb>=.95 and mis<=.05;say('판정 4초:','시가 가정이 맞음' if ok and V[2]<.1 else '0.2% 칸도 낙관' if ok and V[1]>.2 else '모름' if ok else '판정 안 함',[round(v,3) for v in V],'자료 없는 비율',round(100*mis,2),'%, 되살림',round(100*rb,1),'%')
    say('끝')
if __name__=='__main__':main()
