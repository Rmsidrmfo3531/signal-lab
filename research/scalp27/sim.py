import numpy as np,os,json,ctypes as C,time
W=os.environ['DATA'];NH=int(os.environ.get('NH',51840));H0=int(os.environ.get('H0',744));T0=1609459200;HERE=os.path.dirname(os.path.abspath(__file__))
S=json.load(open(W+'/segs.json'));J=np.load(W+'/J.npy');NS=len(S);TOP=J.shape[1];NM=[a[0].rsplit('.',1)[0] for a in S]
class P(C.Structure):_fields_=[(a,C.c_int) for a in 'N K off sides in_ out delay emode etime xmode xtime maxhold cool nadd top unit ref'.split()]+[(a,C.c_double) for a in 'elim xlim stop tp trA trD addat addw fee mfee slip gross thin thout eps gap esc'.split()]
TR=np.dtype([(a,'i4') for a in('s','d','e5','x5','why','k','na')]+[('pad','i4')]+[(a,'f8') for a in('r','w','px','xp')])
DEF=dict(N=12,K=4,off=0,sides=3,in_=24,out=45,delay=1,emode=0,etime=12,xmode=0,xtime=12,maxhold=0,cool=6,nadd=0,top=100,unit=0,ref=0,elim=.5,xlim=.5,stop=.3,tp=0,trA=0,trD=0,addat=0,addw=1,fee=5,mfee=2,slip=1,gross=1,thin=-999,thout=-999,eps=1e-4,gap=.3,esc=1)
L=C.CDLL(HERE+'/sm.so');_d=[np.load(f'{W}/d/{a[0]}.npy',mmap_mode='r') for a in S];_f=[]
for (s,h0,h1),nm in zip(S,NM):
    x=np.zeros(h1-h0,np.float32)
    for t,r in json.load(open(f'{W}/f/{nm}.json')):
        q=(t-T0)//3600-h0
        if 0<=q<len(x):x[q]+=r
    _f.append(x)
_pd=(C.c_void_p*NS)(*[a.ctypes.data for a in _d]);_pf=(C.c_void_p*NS)(*[a.ctypes.data for a in _f]);B5=np.array([a[1]*12 for a in S],np.int32);L5=np.array([len(a) for a in _d],np.int32);J=np.ascontiguousarray(J,np.int16)
hour=lambda y,m=1,d=1:int((np.datetime64(f'{y}-{m:02d}-{d:02d}')-np.datetime64('2021-01-01')).astype(int))*24
YH=(np.datetime64('2021-01-01')+(np.arange(NH+1)//24).astype('timedelta64[D]'));YR=YH.astype('datetime64[Y]').astype(int)+1970;MO=YH.astype('datetime64[M]').astype(int)
pt=lambda a:None if a is None else a.ctypes.data_as(C.c_void_p)
def run(sc,atr,W_=None,a=None,b=None,cap=400000,**k):
    d={**DEF,**k};p=P(**d);n=b-a;E=np.zeros(n);LO=E.copy();G=E.copy();N=E.copy();T=np.zeros(cap,TR);sc=np.ascontiguousarray(sc,np.float32);atr=np.ascontiguousarray(atr,np.float32);w=None if W_ is None else np.ascontiguousarray(W_,np.float32)
    nt=L.sm(NS,_pd,pt(B5),pt(L5),_pf,H0,TOP,pt(J),pt(sc),pt(atr),pt(w),0,a,b,C.byref(p),pt(E),pt(LO),pt(G),pt(N),pt(T),cap);return dict(E=E,LO=LO,G=G,N=N,T=T[:min(nt,cap)],a=a,c=1)
def runk(sc,atr,W_=None,y0=2022,y1=2024,a=None,b=None,offs=None,**k):
    a=hour(y0) if a is None else a;b=min(hour(y1+1),NH) if b is None else b;K=k.get('K',DEF['K']);offs=offs or (range(K) if K<=4 else range(0,K,max(1,K//4)));R=[run(sc,atr,W_,a,b,off=o,**k) for o in offs];T=np.concatenate([r['T'] for r in R]).copy();T['r']/=len(R);T['w']/=len(R)
    return dict(**{q:np.mean([r[q] for r in R],0) for q in('E','LO','G','N')},T=T,a=a,c=len(R))
def st(R):
    E=R['E'];d=np.diff(E,prepend=0);h=R['a']+np.arange(len(E));y=YR[h];mo=MO[h];pk=np.maximum.accumulate(E);T=R['T'];day=np.add.reduceat(d,np.arange(0,len(d),24));M=np.array([d[mo==u].sum() for u in np.unique(mo)]);yrs=len(E)/8760.;w=T['r'][T['r']>0].sum();lo=-T['r'][T['r']<=0].sum();wk=np.add.reduceat(d,np.arange(0,len(d),168))
    return dict(ann=100*E[-1]/yrs,mdd=100*(pk-E).max(),mlo=100*(pk-R['LO']).max(),sh=day.mean()/(day.std()+1e-12)*365**.5,pf=w/max(lo,1e-9),win=100*(T['r']>0).mean() if len(T) else 0,n=len(T)/R['c']/yrs/365,turn=2*T['w'].sum()/yrs,hold=(T['x5']-T['e5']).mean()/12 if len(T) else 0,yr={int(q):round(100*d[y==q].sum()) for q in np.unique(y)},worst=100*M.min(),dw=100*(day>0).mean(),ww=100*(wk>0).mean(),mw=100*(M>0).mean(),L=100*T['r'][T['d']>0].sum()/yrs,S=100*T['r'][T['d']<0].sum()/yrs,G=R['G'].mean(),M=M,avg=1e4*T['r'].sum()/max(T['w'].sum(),1e-9))
def show(nm,R):
    s=st(R);print(f"{nm:30s} 연{s['ann']:+5.0f}% 낙폭{s['mdd']:5.1f}({s['mlo']:3.0f}) 샤프{s['sh']:+5.2f} PF{s['pf']:5.2f} 승{s['win']:3.0f}% 하루{s['n']:5.1f}건 보유{s['hold']:4.0f}h 건당{s['avg']:+5.0f}bp 롱{s['L']:+4.0f} 숏{s['S']:+4.0f} 최악달{s['worst']:+5.1f} 이익 일/주/달 {s['dw']:.0f}/{s['ww']:.0f}/{s['mw']:.0f}% | "+' '.join(f'{v:+d}' for v in s['yr'].values()),flush=True);return s
