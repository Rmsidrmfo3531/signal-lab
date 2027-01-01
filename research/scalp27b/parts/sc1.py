# The score study of 2026-12-26 (4h horizon, LightGBM 220 trees x 5, learnt again every year from the years before) made again from the kept bars, to
# compare two exits on the same yearly predictions. One question, one rule judged. Written down before the first result:
#   rule B  : score > 2 after costs, take profit 6 %, emergency stop 50 %      (judged)
#   rule A  : score > 2 after costs, take profit 3 %, no stop                 (shown beside it)
#   rule C  : rule B without the stop                                         (only to check against the finished study)
#   fills   : entry 0 / 0.2 / 0.4 % worse, take profit counts once the price is 0.02 / 0.2 / 0.2 % beyond it
#   made again well enough to judge, if at the plain fills for B and C every period keeps its sign, the number of trades is within 15 % and the sum of
#   the four periods within 25 % of the finished study. Otherwise nothing is judged.
#   B passes if at 0.4 % every one of the four periods earns and the yearly mean is at least the largest drawdown. All of this data was seen when the
#   rules were chosen: passing makes B a candidate, not more.
#   seeds   : the verdict is on the seeds of the study; two other sets of seeds are shown, and if they disagree the answer is "not certain".
# Public archives only (Gate.io bars kept by an earlier run, Binance files). No keys, no orders.
import os,sys,subprocess,json,time
subprocess.run([sys.executable,'-m','pip','install','-q','polars'],check=True)
import re,io,zipfile,gzip,requests,numpy as np,pandas as pd,polars as pl,warnings;warnings.filterwarnings('ignore')
from multiprocessing import Pool
from concurrent.futures import ThreadPoolExecutor
SRC=os.environ['SRC'];W=os.environ['DATA']+'/sc1/';HERE=os.path.dirname(os.path.dirname(os.path.abspath(__file__)));ROOT=os.path.join(HERE,'../..');os.makedirs(W+'o',exist_ok=True);KEEP=os.environ['DATA']+'/p/';os.makedirs(KEEP,exist_ok=True)
EP=1601510400;OFF=26496;N5=655776;NH_=N5//12;B='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision';t00=time.time()
say=lambda *a:print(*a,f'[{time.time()-t00:.0f}s]',flush=True)
EXC=set('BUSD,CVX,DIA,FDUSD,FRAX,GSTOCKBSC,ORCLX,SNAP,TRYB,USD1,USTC,UST,VIX,XAUG,USDC,DAI,TUSD,USDE,PYUSD,XBR,XTI,RDDTON'.split(','))
S=sorted(s for s in json.load(open(SRC+'/sets.json'))['B'] if s.replace('_USDT','') not in EXC and os.path.exists(f'{SRC}/c/{s}.npz'));SI={s:i for i,s in enumerate(S)}
FEAT=json.load(open(ROOT+'/models/gate_score_4h.json'))['features']
def bars(s):
    z=np.load(f'{SRC}/c/{s}.npz');t=z['t'].astype(np.int64)+OFF;x=z['x'];m=(t>=0)&(t<N5);return t[m],x[m]
def funding(s):
    f=np.zeros(NH_+2);p=f'{SRC}/f/{s}.json'
    for a,r in (json.load(open(p)) if os.path.exists(p) else []):
        h=int((a-EP)//3600)
        if 0<=h<len(f):f[h]=r
    return f
# ---- Binance, bn.py of the study
def lst(p,s):
    o=[];mk=''
    while 1:
        for a in range(8):
            try:
                r=s.get(B,params=dict(prefix=p,marker=mk),timeout=30)
                if r.status_code==200:break
            except Exception:pass
            time.sleep(.5*(a+1))
        else:raise RuntimeError('list '+p)
        x=r.content.decode('utf-8');o+=re.findall(r'<Key>([^<]+\.zip)</Key>',x)
        if '<IsTruncated>true' not in x:return o
        mk=re.findall(r'<Key>([^<]+)</Key>',x)[-1]
def dirs(p):
    o=[];mk=''
    while 1:
        x=requests.get(B,params=dict(prefix=p,delimiter='/',marker=mk),timeout=60).content.decode('utf-8');o+=re.findall(r'<Prefix>'+p+'([^<]+)/</Prefix>',x)
        if '<IsTruncated>true' not in x:return o
        mk=re.search(r'<NextMarker>([^<]+)',x)[1]
LOST=[0]
def raw(s,k):
    for a in range(8):
        try:
            r=s.get(f'{B}/{k}',timeout=30)
            if r.status_code in(403,404):return None
            z=zipfile.ZipFile(io.BytesIO(r.content));return z.read(z.namelist()[0])
        except Exception:time.sleep(.5*(a+1))
    LOST[0]+=1;return None
def kl(b,cols):
    d=pl.read_csv(b,has_header=b[:4]==b'open',infer_schema=False).select([pl.nth(i).cast(pl.Float64,strict=False) for i in cols]).to_numpy();t=d[:,0];t=np.where(t>1e14,t/1e6,t/1e3);return ((t-EP)//300).astype(np.int64),d[:,1:]
def met(b):
    d=pl.read_csv(b,infer_schema=False);t=d['create_time'].str.to_datetime('%Y-%m-%d %H:%M:%S',strict=False).dt.epoch('s').to_numpy().astype(np.float64);v=d.select([pl.col(c).cast(pl.Float64,strict=False) for c in d.columns[2:]]).to_numpy();q=np.isfinite(t);return ((t[q]-EP)//300).astype(np.int64),v[q]
def grab(kind,s,ses):
    if kind in'kp':
        n='klines' if kind=='k' else 'premiumIndexKlines';ks=[k for k in lst(f'data/futures/um/monthly/{n}/{s}/5m/',ses) if re.search(r'(\d{4}-\d\d)\.zip',k)[1]>='2020-10']
        ks+=lst(f'data/futures/um/daily/{n}/{s}/5m/{s}-5m-2026-12',ses);cols=(0,4,7,8,10) if kind=='k' else (0,4)
        with ThreadPoolExecutor(8) as e:R=[kl(b,cols) for b in e.map(lambda k:raw(ses,k),ks) if b]
        C=len(cols)-1;st=1
    else:
        ks=[k for k in lst(f'data/futures/um/daily/metrics/{s}/',ses) if k[-14:-4]>='2020-10-01'];one=lambda k:(lambda b:met(b) if b else None)(raw(ses,k))
        with ThreadPoolExecutor(24) as e:R=[x for x in e.map(one,ks) if x]
        C=6;st=3
    if not R:return None
    A=np.full((N5//st+1,C),np.nan,np.float32)
    for t,v in R:
        q=(t>=0)&(t<N5)&(t%st==0);A[t[q]//st]=v[q][:,:C]
    return A
# ---- measures, feat.py of the study
def grid(t,x):
    A=np.full((5,N5),np.nan,np.float32);A[:,t]=x.T[:5]
    c=pd.Series(A[3]).ffill(limit=12).values;o=np.where(np.isnan(A[0]),c,A[0]);h=np.where(np.isnan(A[1]),c,A[1]);l=np.where(np.isnan(A[2]),c,A[2]);return o,h,l,c,np.nan_to_num(A[4])
def rs(v,n):
    c=np.zeros(len(v)+1);c[1:]=np.cumsum(np.nan_to_num(v),dtype=np.float64);i=np.arange(len(v));return c[i]-c[np.maximum(i-n,0)]
def lag(v,n):o=np.full(len(v),np.nan,np.float32);o[n:]=v[:-n];return o
def base(o,h,l,c):
    f={};p=lag(c,1)
    for n,a in((1,'5m'),(3,'15m'),(12,'1h'),(48,'4h'),(288,'24h'),(864,'72h'),(2016,'7d')):f['r'+a]=(p/lag(c,1+n)-1)*100
    r=np.diff(np.log(c),prepend=np.nan);r=np.clip(np.nan_to_num(r),-.3,.3);f['sd1d']=np.sqrt(rs(r*r,288)/288)*100;f['sd2h']=np.sqrt(rs(r*r,24)/24)*100;return f,p
_b=None
def btc():
    global _b
    if _b is None:
        o,h,l,c,v=grid(*bars('BTC_USDT'));f,_=base(o,h,l,c);_b=({k:f[k].astype(np.float32) for k in('r15m','r1h','r4h','r24h','r7d','sd1d')},c)
    return _b
def twin(syms,p,get=grab):
    ses=requests.Session();ses.mount('https://',requests.adapters.HTTPAdapter(pool_maxsize=24))
    for b in syms:
        k=get('k',b,ses)
        if k is None:continue
        k=k[:N5];r=p/k[:,0];q=np.nanmedian(r) if np.isfinite(r).any() else np.nan
        if not q>0 or np.nanpercentile(abs(r/q-1),80)>.02:continue
        q=10.**round(float(np.log10(q)));return k,q,get('m',b,ses),get('p',b,ses)
    return None,None,None,None
def measures(o,h,l,c,v,BT,bn,cf):
    f,p=base(o,h,l,c);Bt,bc=BT
    f['z1h']=f['r1h']/(f['sd1d']*12**.5+1e-6);f['z4h']=f['r4h']/(f['sd1d']*48**.5+1e-6)
    for n,a_ in((288,'1d'),(2016,'7d')):
        hh=pd.Series(h).rolling(n,min_periods=n//2).max().shift(1).values;ll=pd.Series(l).rolling(n,min_periods=n//2).min().shift(1).values;f['pos'+a_]=(p-ll)/(hh-ll+1e-12)
    qv=v;q1=rs(qv,12);q24=rs(qv,288);f['vr1h']=q1*24/(q24+1);f['vr15']=rs(qv,3)*96/(q24+1);f['ema']=(p/(rs(np.nan_to_num(c),2400)/np.maximum(rs(np.isfinite(c),2400),1))-1)*100
    for n in('r15m','r1h','r4h','r24h','r7d'):f['b_'+n]=Bt[n];f['x_'+n]=f[n]-Bt[n]
    f['b_sd']=Bt['sd1d'];K,q,Mx,P=bn
    if K is not None:
        qb,ct,tb=K[:,1],K[:,2],K[:,3];Q={n:rs(qb,n) for n in(3,12,48,288)};T={n:rs(tb,n) for n in Q};C_={n:rs(ct,n) for n in Q}
        for n,a_ in((3,'15m'),(12,'1h'),(48,'4h'),(288,'24h')):f['tk'+a_]=np.where(Q[n]>0,2*T[n]/np.maximum(Q[n],1)-1,np.nan)
        f['sz1h']=np.log((Q[12]/np.maximum(C_[12],1)+1)/(Q[288]/np.maximum(C_[288],1)+1));f['ct1h']=C_[12]*24/np.maximum(C_[288],1);f['bnr']=np.log((Q[288]+1)/(q24+1));f['bdev']=(lag(c,1)/(lag(K[:,0],1)*q)-1)*100
        as_=qb/np.maximum(ct,1);big=as_>pd.Series(as_).rolling(288,min_periods=100).median().shift(1).values;d=2*tb-qb;f['bigtk']=rs(np.where(big,d,0),48)/np.maximum(Q[48],1);f['smltk']=rs(np.where(big,0,d),48)/np.maximum(Q[48],1)
        no=~(Q[288]>0)
        for n in('sz1h','ct1h','bnr','bdev','bigtk','smltk','tk15m','tk1h','tk4h','tk24h'):f[n]=np.where(no,np.nan,f[n])
    if Mx is not None:
        X=pd.DataFrame(Mx).ffill(limit=8).values;j=(np.arange(N5)-1)//3;j=np.clip(j,0,len(X)-1);oi=X[:,0]
        def ch(v,n):r=np.full(len(v),np.nan);r[n:]=v[n:]/np.where(v[:-n]>0,v[:-n],np.nan)-1;return r
        for n,a_ in((1,'15m'),(4,'1h'),(16,'4h'),(96,'24h')):f['oi'+a_]=(ch(oi,n)*100)[j]
        f['oiq']=np.log(np.maximum(X[:,1],1))[j]-np.log(q24+1)
        for n,a_ in((2,'tlc'),(3,'tlp'),(4,'gl')):v_=np.log(np.where(X[:,n]>0,X[:,n],np.nan));f[a_]=v_[j];f[a_+'d']=(v_-np.r_[np.full(96,np.nan),v_[:-96]])[j]
    if P is not None:
        pr=pd.Series(P[:N5,0]*100).ffill(limit=3).values;f['pm']=lag(pr,1);f['pm1h']=rs(pr,12)/12;f['pm24h']=rs(pr,288)/288
        for n in('pm1h','pm24h'):f[n]=np.where(np.isfinite(f['pm']),f[n],np.nan)
    return f
OWN=[n for n in FEAT if n[:2]!='m_' and n not in('hr','dow')]
def job(a):
    s,eE,syms=a;k=SI[s]
    try:
        o,h,l,c,v=grid(*bars(s));BT=btc();LOST[0]=0;bn=twin(syms,c);cf=np.r_[0,np.cumsum(funding(s))];f=measures(o,h,l,c,v,BT,bn,cf);rk=np.fromfile(W+'rank.u8',np.uint8).reshape(-1,len(S))[:,k]
        fst=np.argmax(np.isfinite(c));e0=np.flatnonzero(rk[:NH_]<200)*12;e0=e0[e0>fst+864];G=np.stack([e0.astype(np.float32)]+[f[n][e0].astype(np.float32) for n in('r1h','r4h','r24h')],1)
        e=eE;X=np.full((len(e),len(FEAT)+2),np.nan,np.float32);ok=e>fst+864
        for i,n in enumerate(FEAT):
            if n in f:X[:,i]=np.where(ok,f[n][e],np.nan)
        H=e//12;X[:,FEAT.index('fund24')]=(cf[H]-cf[np.maximum(H-24,0)])*100;X[:,FEAT.index('age')]=(e-fst)/288;X[:,FEAT.index('rk')]=rk[H];j=np.minimum(e+48,N5-1);bc=BT[1];X[:,-2]=(o[j]/o[e]-1)*100;X[:,-1]=(bc[j-1]/bc[e-1]-1)*100
        np.savez(f'{W}o/{k}.npz',G=G,X=X,e=e.astype(np.int32),e0=e0.astype(np.int32));return s,len(e),bn[0] is not None,LOST[0],None
    except Exception as x:
        import traceback;return s,0,False,LOST[0],traceback.format_exc()[-600:]
# ---- the account, pf2.py of the study
class Px:
    d={}
    def get(k):
        if k not in Px.d:
            t,x=bars(S[k]);x=x[:,:4].astype(np.float64);a0=int(t[0]);last=int(t[-1]);n=min(N5,last+80)-a0;A=np.full((n,4),np.nan);A[t-a0]=x;c=pd.Series(A[:,3]).ffill().values;br=np.zeros(n,bool);g=np.diff(t);r=x[1:,0]/x[:-1,3];j=np.flatnonzero((g>24)|(r>10)|(r<.1));br[t[j+1]-a0]=True
            for q in range(4):A[:,q]=np.where(np.isnan(A[:,q]),c,A[:,q])
            Px.d[k]=(A.astype(np.float32),br,last,a0,np.r_[0,np.cumsum(funding(S[k]))])
        return Px.d[k]
def out(k,d,e,hz,delay,sl,tp,TH,XS):
    A,br,last,z,f=Px.get(k);a=e+delay
    if a>=min(last,N5-2) or a-1<z or br[max(a-12-z,0):a+1-z].any():return None
    en=float(A[a-z,0])*(1+d*XS);pc=float(A[a-1-z,3])
    if not en>0 or abs(en/pc-1)>.3:return None
    b=min(e+hz,N5-1);gap=np.flatnonzero(br[a+1-z:b+1-z]);pen=0
    if len(gap):b=a+1+gap[0];ex=float(A[b-1-z,3]);pen=.01
    elif b>last:b=last+1;ex=float(A[min(last,N5-1)-z,3]);pen=.01
    else:ex=float(A[b-z,0])
    if sl or tp:
        bad=A[a-z:b-z,2] if d>0 else A[a-z:b-z,1];good=A[a-z:b-z,1] if d>0 else A[a-z:b-z,2]
        i=np.argmax(d*bad<=d*en*(1-d*sl)) if sl else 0;hi_=bool(sl) and d*bad[i]<=d*en*(1-d*sl);j=np.argmax(d*good>=d*en*(1+d*tp)*(1+d*TH)) if tp else 0;hj=bool(tp) and d*good[j]>=d*en*(1+d*tp)*(1+d*TH)
        if hi_ and (not hj or i<=j):
            s=en*(1-d*sl);o=float(A[a+i-z,0]);ex=(min(s,o) if d>0 else max(s,o)) if i else s;pen=.002;b=a+i+1
        elif hj:ex=en*(1+d*tp);pen=-.0005;b=a+j+1
    fu=d*(f[min((b-1)//12+1,len(f)-1)]-f[min((a-1)//12+1,len(f)-1)]);return d*(ex/en-1)-fu-pen,b,en
def run(Q,th,tp,sl,TH,XS,hz=48,slots=10,same=6,vol=5.,per=10):
    E,K,C,P,V=Q;z=np.abs(P)-C;d=np.sign(P).astype(int);j=np.flatnonzero(z>th);j=j[np.lexsort((-z[j],E[j]))];pos={};R=[];cur=-1;n=0
    for i in j:
        e=int(E[i])
        if e!=cur:cur=e;n=0;pos={k:v for k,v in pos.items() if v[0]>e}
        k=int(K[i])
        if n>=per or len(pos)>=slots or k in pos or sum(v[1]==d[i] for v in pos.values())>=same:continue
        r=out(k,d[i],e,hz,1,sl,tp,TH,XS)
        if r is None:continue
        w=min(1.5,max(.4,vol/(V[i]*hz**.5)));pos[k]=(r[1],d[i]);n+=1;R.append((e,r[1],k,d[i],r[0]-C[i]/100,P[i],w,r[2]))
    R=pd.DataFrame(R,columns=['e','x','k','d','r','p','w','en']);R['s']=R.w/slots;return R
ix=lambda s:int((pd.Timestamp(s).timestamp()-EP)//300)
PER=(('22-23','2022','2024'),('2024','2024','2025'),('2025','2025','2026'),('2026','2026','2026-12-01'),('12월','2026-12-01','2027'))
def curve(R):
    a=ix('2022');n=(N5-a)//12+2;V=np.zeros(n);J=np.zeros(n+1)
    for r in R.itertuples():
        A,_,_,z,_=Px.get(r.k);h0=(r.e-a)//12+1;h1=(r.x-a)//12
        if h1>=h0:V[h0:h1+1]+=r.s*r.d*(A[a+np.arange(h0,h1+1)*12-1-z,3]/r.en-1)
        J[min(h1+1,n)]+=r.s*r.r
    return np.cumsum(J[:n])+V
dds=lambda c:(np.maximum.accumulate(np.r_[0,c])-np.r_[0,c]).max()
def rep(R,lab):
    c=curve(R);a=ix('2022');o=[];T=[]
    for n,s,t in PER:
        g=R[(R.e>=ix(s))&(R.e<min(ix(t),N5))];i,j=(ix(s)-a)//12,min((ix(t)-a)//12,len(c)-1);p=(g.r*g.s);T.append((len(g),100*p.sum()))
        if len(g):o.append(f'{n} {len(g)}건 승{100*(g.r>0).mean():.0f} 건{100*g.r.mean():+.2f} 합{100*p.sum():+.1f} 낙{100*dds(c[i:j]-c[i]):.0f}')
    M=R[R.e<ix('2026-12-01')];p=M.r*M.s*100;day=p.groupby(M.e//288).sum();yr=p.sum()/4.915;w,l=M.r[M.r>0].mean()*100,M.r[M.r<=0].mean()*100;dd=100*dds(c)
    y=p.groupby(pd.to_datetime(EP+M.e*300,unit='s').dt.year).sum().round(0).to_dict()
    print(f'{lab:28s}|',' | '.join(o),f'| 해마다 {y} | 한 해 평균 {yr:+.1f} 전체 낙 {dd:.1f} | 이긴 건 {w:+.2f} 진 건 {l:+.2f} 가장 나쁜 건 {100*M.r.min():+.0f} (원금의 {p.min():+.1f}) 좋은 5일 뺀 합 {p.sum()-day.nlargest(5).sum():+.0f} 손절 {int((M.r<-.49).sum())}건',flush=True);return dict(T=T,yr=yr,dd=dd,day=day)
def check_fixture(bn_src):
    z=json.load(gzip.open(ROOT+'/tests/fixtures/gate_score_study.json.gz'))
    for c in z:
        s=c['symbol'] if '_' in c['symbol'] else c['symbol'].replace('USDT','_USDT');k=SI.get(s);e=(c['at']//1000-EP)//300;f=f'{W}o/{k}.npz'
        if k is None or not os.path.exists(f):print('fixture',s,'not here');continue
        q=np.load(f);i=np.flatnonzero(q['e']==e)
        if not len(i):print('fixture',s,e,'no signal at that bar');continue
        x=q['X'][i[0]];d={n:(round(float(x[j]),5),c['want'][n]) for j,n in enumerate(FEAT) if n in OWN and not ((c['want'][n] is None and np.isnan(x[j])) or (c['want'][n] is not None and abs(x[j]-c['want'][n])<=.005*max(1,abs(c['want'][n]))))};print('fixture',s,'measures that differ by over 0.5 %:',d or 'none')
def main():
    import lightgbm as lgb
    say('coins',len(S));q=np.zeros((NH_+1,len(S)))
    for k,s in enumerate(S):
        t,x=bars(s);h=np.bincount(t//12,x[:,4].astype(np.float64),NH_+1)[:NH_+1];c=np.r_[0,np.cumsum(h)];i=np.arange(NH_+1);q[:,k]=c[i]-c[np.maximum(i-24,0)]
    o=np.argsort(-q,1,kind='stable')[:,:250];r=np.full(q.shape,255,np.uint8);np.put_along_axis(r,o,np.arange(o.shape[1])[None].repeat(len(q),0).astype(np.uint8),1);r[q<=0]=255;r.tofile(W+'rank.u8');json.dump(S,open(W+'names.json','w'));top=np.flatnonzero((r<200).any(0));del q,o;say('coins that were ever in the top 200',len(top))
    P=[subprocess.Popen(['node','--max-old-space-size=3000',HERE+'/deep/sig5.mjs',SRC,W[:-1],str(p),'4']) for p in range(4)]
    assert all(p.wait()==0 for p in P);sg=np.concatenate([np.loadtxt(f'{W}sig5_{p}.csv',delimiter=',',dtype=np.int64,ndmin=2).reshape(-1,2) for p in range(4)]);say('signals',len(sg),'(the study learnt its last model from 1,855,449)')
    G={s[:-5]:s for s in S};INV={}
    for b in dirs('data/futures/um/monthly/klines/'):
        if not b.endswith('USDT'):continue
        for k in(b[:-4],re.sub(r'^1000000|^1000|^1M','',b[:-4])):
            if k in G:INV.setdefault(G[k],[]).append(b);break
    sg=sg[np.argsort(sg[:,0],kind='stable')];cut={int(k):np.sort(sg[sg[:,0]==k,1]) for k in np.unique(sg[:,0])};J=[(S[k],cut.get(int(k),np.zeros(0,np.int64)),INV.get(S[k],[])) for k in top];say('coins with a Binance name',len(INV));bad=[];lost=0;tw=0
    with Pool(6,maxtasksperchild=20) as p:
        for i,(s,n,b,x,err) in enumerate(p.imap_unordered(job,J)):
            lost+=x;tw+=b
            if err:bad.append(s);print('ERROR',s,err,flush=True)
            if i%60==0:say(i,s,n,b)
    say('measures done; twins',tw,'files lost',lost,'coins failed',bad);check_fixture(None)
    Z=[(k,np.load(f'{W}o/{k}.npz')) for k in top if os.path.exists(f'{W}o/{k}.npz')];g=np.concatenate([z['e0'] for _,z in Z])//12;gv=np.concatenate([z['G'][:,1:] for _,z in Z]);mk=np.full((NH_+1,3),np.nan)
    for i in range(3):
        v=gv[:,i].astype(np.float64);f=np.isfinite(v);n=np.bincount(g[f],minlength=NH_+1);mk[:,i]=np.where(n>0,np.bincount(g[f],v[f],NH_+1)/np.maximum(n,1),np.nan)
    A=np.concatenate([z['X'] for _,z in Z]);e=np.concatenate([z['e'] for _,z in Z]).astype(np.int64);k=np.concatenate([np.full(len(z['e']),a) for a,z in Z]);del gv,g,Z
    y0=A[:,-2].astype(np.float64);yb=A[:,-1].astype(np.float64);A=A[:,:-2]
    for i,n in enumerate(('m_r1h','m_r4h','m_r24h')):A[:,FEAT.index(n)]=mk[e//12,i]
    tm=pd.to_datetime(EP+e*300,unit='s');A[:,FEAT.index('hr')]=(tm.hour+9)%24;A[:,FEAT.index('dow')]=tm.dayofweek
    z=json.load(gzip.open(ROOT+'/tests/fixtures/gate_score_study.json.gz'))
    for c in z:
        i=np.flatnonzero((e==(c['at']//1000-EP)//300)&(k==SI.get(c['symbol'] if '_' in c['symbol'] else c['symbol'].replace('USDT','_USDT'),-1)))
        if len(i):print('fixture market',c['symbol'],[(n,round(float(A[i[0],FEAT.index(n)]),3),round(c['want'][n],3)) for n in('m_r1h','m_r4h','m_r24h','hr','dow','rk','age')])
    sd=A[:,FEAT.index('sd1d')].astype(np.float64);rk=A[:,FEAT.index('rk')];cost=np.where(rk<20,.21,np.where(rk<100,.31,.51));s=sd*48**.5+.2;good=np.isfinite(y0)&(abs(y0)<150)&np.isfinite(s)&np.isfinite(yb)&(rk<200);yt=np.clip((y0-yb)/s,-4,4).astype(np.float32)
    np.savez_compressed(KEEP+'sc1_measures.npz',A=A,e=e.astype(np.int32),k=k.astype(np.int16),y=y0.astype(np.float32),yb=yb.astype(np.float32),names=np.array(S),feat=np.array(FEAT));say('rows',A.shape,'good',int(good.sum()))
    B0=dict(objective='regression',num_leaves=31,learning_rate=.05,max_bin=63,min_data_in_leaf=800,feature_fraction=.5,bagging_fraction=.7,bagging_freq=1,lambda_l2=10,verbosity=-1,num_threads=4);KNOWN={'B 익6 손절50':((3042,80),(1220,72),(3158,65),(2929,115)),'C 익6 손절없음':((2994,87),(1213,87),(3094,88),(2883,121))};V=[];preds={}
    for lab,rs0,sh in(('원래 난수',1,0),('난수 2',2,100),('난수 3',3,200)):
        pr=np.full(len(e),np.nan);rng=np.random.default_rng(rs0);IC=[]
        for Y in range(2022,2027):
            ea,eb=ix(f'{Y}-01-01'),ix(f'{Y+1}-01-01');m=np.flatnonzero(good&(e<ea-48-576));t=np.flatnonzero((e>=ea)&(e<eb)&(rk<200));p=0
            for a in range(5):
                u=np.sort(rng.choice(m,min(len(m),1_000_000),replace=False));b=lgb.train({**B0,'seed':sh+a},lgb.Dataset(A[u],yt[u]),220);p=p+b.predict(A[t],num_threads=4)/5
            pr[t]=p*s[t];v=good[t];IC.append(round(float(np.corrcoef(p[v],yt[t][v])[0,1]),4))
        say('==',lab,'IC',IC,'(the study: -0.0044 0.0797 0.0917 0.0519 0.0485)');preds['p'+str(rs0)]=pr.astype(np.float32);v=np.isfinite(pr)&np.isfinite(sd);Q=(e[v],k[v],cost[v],pr[v],sd[v]);O={}
        for xs,th in((0,.0002),(.002,.002),(.004,.002)):
            for n,tp,sl in(('A 익3 손절없음',.03,0),('B 익6 손절50',.06,.5),('C 익6 손절없음',.06,0)):O[n,xs]=rep(run(Q,2,tp,sl,th,xs),f'{n} 진입불리{xs*100:.1f}')
            a,b=O['A 익3 손절없음',xs]['day'],O['B 익6 손절50',xs]['day'];al=pd.concat([a,b],axis=1).fillna(0);al=al.reindex(range(ix('2022')//288,ix('2026-12-01')//288),fill_value=0.);d=(al.iloc[:,1]-al.iloc[:,0]).values;r2=np.random.default_rng(0);n=len(d);j=(r2.integers(0,n-30,(5000,n//30+1))[:,:,None]+np.arange(30)).reshape(5000,-1)[:,:n];x=d[j].mean(1)*365;print(f'   B - A 한 해 차이 {d.mean()*365:+.1f} 90% {np.quantile(x,.05):+.1f} ~ {np.quantile(x,.95):+.1f} B가 나을 비율 {(x>0).mean():.2f}',flush=True)
        ok=all(np.sign(g[1])==np.sign(w[1]) and abs(g[0]/w[0]-1)<=.15 for n in KNOWN for g,w in zip(O[n,0]['T'],KNOWN[n])) and all(abs(sum(g[1] for g in O[n,0]['T'][:4])/sum(w[1] for w in KNOWN[n])-1)<=.25 for n in KNOWN)
        R=O['B 익6 손절50',.004];win=all(g[1]>0 for g in R['T'][:4]) and R['yr']>=R['dd'];V.append((lab,'재현 됨' if ok else '재현 안 됨','통과' if win else '탈락'));print('판정',V[-1],flush=True)
    np.savez_compressed(KEEP+'sc1_scores.npz',e=e.astype(np.int32),k=k.astype(np.int16),cost=cost.astype(np.float32),sd=sd.astype(np.float32),names=np.array(S),**preds);say('끝',V)
if __name__=='__main__':main()
