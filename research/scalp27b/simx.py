# the calculator of the finished study with the parts of each trade kept apart (smx.c). `alike` compares it with the original on everything both have.
from sim import *
import sim as _s
class PX(C.Structure):_fields_=P._fields_+[('epst',C.c_double)]
TX=np.dtype([(a,'i4') for a in('s','d','e5','x5','why','k','na')]+[('pad','i4')]+[(a,'f8') for a in('r','w','px','xp','fd','co')])
LX=C.CDLL(os.path.dirname(os.path.abspath(__file__))+'/smx.so')
def run(sc,atr,W_=None,a=None,b=None,cap=400000,**k):
    d={**DEF,**k};d.setdefault('epst',d['eps']);p=PX(**d);n=b-a;E=np.zeros(n);LO=E.copy();G=E.copy();N=E.copy();T=np.zeros(cap,TX);X6=np.zeros((n,6));sc=np.ascontiguousarray(sc,np.float32);atr=np.ascontiguousarray(atr,np.float32);w=None if W_ is None else np.ascontiguousarray(W_,np.float32)
    nt=LX.sm(NS,_s._pd,pt(B5),pt(L5),_s._pf,H0,TOP,pt(J),pt(sc),pt(atr),pt(w),0,a,b,C.byref(p),pt(E),pt(LO),pt(G),pt(N),pt(T),cap,pt(X6));return dict(E=E,LO=LO,G=G,N=N,T=T[:min(nt,cap)],a=a,c=1,X6=X6)
def runk(sc,atr,W_=None,y0=2022,y1=2024,a=None,b=None,offs=None,**k):
    a=hour(y0) if a is None else a;b=min(hour(y1+1),NH) if b is None else b;K=k.get('K',DEF['K']);offs=offs or (range(K) if K<=4 else range(0,K,max(1,K//4)));R=[run(sc,atr,W_,a,b,off=o,**k) for o in offs];T=np.concatenate([r['T'] for r in R]).copy()
    for f in('r','w','fd','co'):T[f]/=len(R)
    return dict(**{q:np.mean([r[q] for r in R],0) for q in('E','LO','G','N','X6')},T=T,a=a,c=len(R))
def alike(sc,atr,a,b,**k):
    x=run(sc,atr,None,a,b,**k);y=_s.run(sc,atr,None,a,b,**k);n=len(x['T']);same=all(np.allclose(x[q],y[q],rtol=0,atol=1e-11) for q in('E','LO','G','N')) and n==len(y['T']) and all(np.array_equal(x['T'][f],y['T'][f]) for f in('s','d','e5','x5','why','k','na')) and all(np.allclose(x['T'][f],y['T'][f],rtol=1e-12,atol=1e-12) for f in('r','w','px','xp'));z=x['X6'];e=z[:,0]-z[:,1]-z[:,2]+z[:,3]-z[:,4]-z[:,5];t=x['T'];g=t['d']*(t['xp']/t['px']-1)*t['w']-t['fd']-t['co']
    return f"{'같음' if same else '다름'}: {len(x['T'])}건 / {len(y['T'])}건, 나눈 몫을 다시 더한 차이 {np.abs(e-x['E']).max():.1e}, 건별 {np.abs(g-t['r']).max() if len(t) else 0:.1e}"
