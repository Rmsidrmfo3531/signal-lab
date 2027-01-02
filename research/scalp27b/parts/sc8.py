# Score scalp, eighth question, second reader: where do the drawdowns come from? Written down on 2027-01-02 before this code saw any result (the first reader's
# table was already read). Describes trades that are already known; no rule, no verdict on a rule.
#   trades : sc4_p1..p3.npz (buying at once 0.2 % worse), signals 2022-01-01 .. 2026-11-30 UTC. Curve: results booked at the exit, in order of exit
#   three drawdowns: the deepest, then the deepest in what is left on either side, twice. Share of a thing = its part of all losses, there against everywhere
#   chance : the days (exit day, UTC+9) in another order, 2,000 times: over all days, and inside each year. p = (1 + as large or larger) / 2,001
#   Q1 the largest drawdown against the 95th percentile; Q2 seven shares against the 99th, on all three seeds; both again without exits in May-July 2022
#   Q3 results of trades entered in the same 5 minutes: mean product of pairs over the variance, results changed inside the same day (UTC+9); then inside day
#      and side; then inside 4-hour block and side (is it the five minutes, or only the hours around them?); and without the one bundle that counts most
#   Q4 shown: profit by age of the coin and by rank; by the number of trades of the day (known only after the day is over)
# Known numbers first: 45.2/46.4/45.0 a year and 40.7/35.0/38.4 drawdown at the hourly marks. Public data only, no keys, no orders.
import os,subprocess,numpy as np
D='/home/runner/p';R=os.environ.get('GITHUB_REPOSITORY');EP=1601510400;ix=lambda s:int((np.datetime64(s).astype('datetime64[s]').astype(np.int64)-EP)//300)
def load():
    for r,n in(('53127883434','sc4_A_full'),('53065510019','sc1_A_full')):subprocess.run(['gh','run','download',r,'-R',R,'-n',n,'-D',f'{D}/{n}'],check=True)
    z=np.load(D+'/sc1_A_full/sc1_measures.npz');F=list(z['feat']);A=z['A'];e=z['e'].astype(np.int64);k=z['k'].astype(np.int64);key=e*10000+k;o=np.argsort(key);key=key[o];ag=A[:,F.index('age')][o];rk=A[:,F.index('rk')][o];T={}
    for n in('p1','p2','p3'):
        q=np.load(f'{D}/sc4_A_full/sc4_{n}.npz',allow_pickle=True);t={a:q[a] for a in('e','m','x','k','d','r','s','kind','curve')};j=np.searchsorted(key,t['e']*10000+t['k']);assert (key[j]==t['e']*10000+t['k']).all();t['age']=ag[j];t['rk']=rk[j];T[n]=t
    return T
def cut(t):
    m=t['e']<ix('2026-12-01');u={a:v[m] for a,v in t.items() if a!='curve'};o=np.argsort(u['x'],kind='stable');return {a:v[o] for a,v in u.items()}
def dds(p,n=3):
    c=np.r_[0,np.cumsum(p)];out=[];seg=[(0,len(c))]
    for _ in range(n):
        b=None
        for a,z in seg:
            if z-a<2:continue
            d=np.maximum.accumulate(c[a:z])-c[a:z];t=int(d.argmax())
            if b is None or d[t]>b[0]:b=(d[t],a+int(c[a:a+t+1].argmax()),a+t,a,z)
        h,i,j,a,z=b;out.append((h,i,j));seg.remove((a,z));seg+=[(a,i+1),(j,z)]
    return out
NM=['3건 이상 묶음','비상 손절','롱·숏 큰 쪽','상장 90일 이하','코인 하나','24시간 안 재손실','100위 밖','상장 30일 이하']
def traits(u):
    # by trade: bundle of 3 or more in one bar; a loss after a loss of the same coin that closed less than 24 hours before this one was entered
    _,i,c=np.unique(u['m'],return_inverse=True,return_counts=True);last={};rep=np.zeros(len(i),bool)
    for q in np.argsort(u['m'],kind='stable'):
        k=u['k'][q];rep[q]=u['r'][q]<0 and any(0<=u['m'][q]-x<288 for x in last.get(k,[])[-3:])
        if u['r'][q]<0:last.setdefault(k,[]).append(u['x'][q])
    return c[i]>=3,u['kind']=='stop',u['d']>0,u['age']<=90,u['k'],rep,u['rk']>=100,u['age']<=30
def share(L,q,F):
    l=L[q];T=l.sum();s=F[2][q];return np.array([l[F[0][q]].sum(),l[F[1][q]].sum(),max(l[s].sum(),l[~s].sum()),l[F[3][q]].sum(),np.bincount(F[4][q],l).max(),l[F[5][q]].sum(),l[F[6][q]].sum(),l[F[7][q]].sum()])/T
def one(p,L,F):
    U=np.zeros(len(p),bool);d=dds(p)
    for _,i,j in d:U[i:j]=True
    return d,share(L,U,F)
def shuffled(u,F,base,years,N=2000):
    p=100*u['r']*u['s'];L=np.maximum(-p,0);day=(u['x']*300+EP+32400)//86400;_,st,ct=np.unique(day,return_index=True,return_counts=True);yr=(np.datetime64('1970')+(day[st]).astype('timedelta64[D]')).astype('datetime64[Y]').astype(int);g=np.random.default_rng(20270102);H=[];S=[]
    for _ in range(N):
        o=g.permutation(len(st))
        if years:o=o[np.argsort(yr[o],kind='stable')]
        n=ct[o];ii=np.repeat(st[o]-np.r_[0,np.cumsum(n)[:-1]],n)+np.arange(len(p));d,s=one(p[ii],L[ii],[f[ii] for f in F]);H.append(d[0][0]);S.append(s/base)
    return np.array(H),np.array(S)
dt=lambda b:str(np.datetime64(int(b*300+EP+32400),'s'))[:10]
pv=lambda x,v:(1+(x>=v-1e-12).sum())/(1+len(x))
def part(u,lab):
    p=100*u['r']*u['s'];L=np.maximum(-p,0);F=traits(u);b=share(L,np.ones(len(p),bool),F);d,s=one(p,L,F);print(f'{lab}: {len(p)}건 합 {p.sum():+.1f} | 세 낙폭 '+' / '.join(f"{h:.1f} ({dt(u['x'][i])}~{dt(u['x'][j-1])}, {j-i}건)" for h,i,j in d));X=[shuffled(u,F,b,y) for y in(False,True)]
    for n,(H,_) in zip(('모든 날','해 안'),X):print(f'  Q1 {n}: 섞은 낙폭 가운데 {np.median(H):.1f} 95% {np.quantile(H,.95):.1f} p {pv(H,d[0][0]):.3f}')
    for i,n in enumerate(NM):print(f'  Q2 {n:12s} 전체 {100*b[i]:.1f}% 낙폭 {100*s[i]:.1f}% 배수 {s[i]/b[i]:.2f} | '+' | '.join(f'{w} 99% {np.quantile(S[:,i],.99):.2f} p {pv(S[:,i],s[i]/b[i]):.3f}' for w,(_,S) in zip(('모든 날','해 안'),X)),flush=True)
def pairs(z,i,n):
    # mean product of pairs in the same bar
    a=np.bincount(i,z,n);b=np.bincount(i,z*z,n);return (a*a-b)/2
def bundle(u,N=2000):
    _,i,c=np.unique(u['m'],return_inverse=True,return_counts=True);r=np.clip(u['r'],-.5,.5);day=(u['m']*300+EP+32400)//86400;h4=(u['m']*300+EP)//14400;sd=(u['d']>0).astype(int);n=len(c);g=np.random.default_rng(3)
    for lo in(2,3):
        w=c>=lo;np_=(c*(c-1)/2)[w].sum()
        for lab,grp in(('날',day),('날·방향',day*2+sd),('4시간·방향',h4*2+sd)):
            o0=np.argsort(grp,kind='stable');z=r-r.mean();v=z.var();a=pairs(z,i,n)[w];A=a.sum()/np_/v;X=[];Y=[]
            for _ in range(N):
                o=np.lexsort((g.random(len(z)),grp));y=z.copy();y[o0]=z[o];q=pairs(y,i,n)[w];X.append(q.sum()/np_/v);Y.append((q.sum()-q.max())/np_/v)
            X=np.array(X);B=(a.sum()-a.max())/np_/v;print(f'  Q3 {lo}건 이상 ({int(w.sum())}묶음) 바꾸는 범위 {lab}: 상관 {A:+.3f} 섞은 것 가운데 {np.median(X):+.3f} 99% {np.quantile(X,.99):+.3f} p {pv(X,A):.4f} | 가장 큰 묶음 빼고 {B:+.3f} p {pv(np.array(Y),B):.4f}',flush=True)
def main():
    T=load()
    for n,t in T.items():
        u=cut(t);p=100*u['r']*u['s'];c=t['curve'];print(f"== {n}: 한 해 {p.sum()/4.915:+.2f} 정각 낙폭 {100*(np.maximum.accumulate(np.r_[0,c])-np.r_[0,c]).max():.2f}",flush=True);part(u,'모두');q=(u['x']*300+EP+32400);a,b=(int(np.datetime64(s).astype('datetime64[s]').astype(np.int64)) for s in('2022-05-01','2022-08-01'));m=(q<a)|(q>=b);part({k:v[m] for k,v in u.items()},'2022년 5~7월 빼고');bundle(u)
        f=lambda m:f'{int(m.sum())}건 합 {p[m].sum():+.1f} 건당 {p[m].mean():+.4f}';print('  Q4 상장 ~30일',f(u['age']<=30),'| ~90일',f((u['age']>30)&(u['age']<=90)),'| ~1년',f((u['age']>90)&(u['age']<=365)),'| 1년 넘음',f(u['age']>365));print('  Q4 20위 안',f(u['rk']<20),'| 100위 안',f((u['rk']>=20)&(u['rk']<100)),'| 밖',f(u['rk']>=100))
        day=(u['m']*300+EP+32400)//86400;_,i,k=np.unique(day,return_inverse=True,return_counts=True);k=k[i];print('  Q4 그날 15건 이상',f(k>=15),'| 미만',f(k<15),flush=True)
if __name__=='__main__':main()
