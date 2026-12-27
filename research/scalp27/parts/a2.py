# the learning must not change when everything that happened after the quarter began is replaced by noise
import learn
from learn import *
from sim import *
import base64
Y0=np.array(Y);mo=MO[HR]
for y,m in((2023,4),(2025,10),(2026,7)):
    a=(y-1970)*12+m-1;st_=np.flatnonzero(mo>=a)[0];w=np.arange(T)
    for h in(12,24):
        def one():
            # only this quarter: hide the others by a year of one quarter
            t,ok,s=target(h);ii=rows4();ii=ii[ii<st_];r=np.flatnonzero(np.repeat(ii<st_-h-48,TOP)&ok[ii].reshape(-1));xt=matrix(ii)[r];b=lgb.train({**B0,'seed':1,'deterministic':True,'num_threads':TH},lgb.Dataset(xt,t[ii].reshape(-1)[r]),60);q=np.flatnonzero((mo>=a)&(mo<a+3))[::50];return b.predict(matrix(q),num_threads=TH)
        learn.Y=Y0;p1=one();z=Y0.copy();k=w>=st_-h;z[k]=np.random.default_rng(1).normal(0,.3,z[k].shape).astype(np.float32);learn.Y=z;p2=one();print(y,m,h,'가장 큰 차이',np.abs(p1-p2).max(),'점수 크기',np.abs(p1).mean(),flush=True)
learn.Y=Y0
# the whole of 2022-01 ~ 2026-11 in one go, and what the coins that are bought and sold short look like
N_=json.load(open(W+'/names.json'));ATR=np.array(X[:,:,0]);ld=lambda n:np.load(f'{W}/p/{n}.npz')['p'];Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
def years(a,b):
    o=ld(a)
    for y in(2025,2026):x=ld(f'y{y}_{b}');o=np.where(np.isfinite(o),o,x)
    return o
nm=np.array([a.split('.')[0] for a in NM]);out_=np.array([a in('XBR_USDT','XTI_USDT','RDDTON_USDT') for a in nm]+[False]);q=Z(years('nmix_4_12_24','n'))+Z(years('fmix_4_12_24','f'))+.5*Z(years('netmix','net'));q[out_[J]]=np.nan;RULE=dict(K=1,N=12,in_=24,out=45,emode=2,elim=.5,etime=12,tp=.1,stop=.3,ref=1)
R=runk(q,ATR,None,2022,2026,**RULE);show('다, 2022-01~2026-11',R);T_=R['T'];h=T_['e5']//12;w=h-H0;w=np.minimum(w,len(J)-1);pos=np.array([(np.flatnonzero(J[a]==s_)[:1].tolist() or [-1])[0] for a,s_ in zip(w,T_['s'])])
ok=pos>=0;T_=T_[ok];w=w[ok];pos=pos[ok];h=h[ok];r=1e4*T_['r']/T_['w'];age=np.exp(np.array(X[:,:,N_.index('age')])[w,pos])/24
def tab(nm_,g,names):
    print('--',nm_)
    for v in np.unique(g):m=g==v;print(f"   {names[int(v)]:14s} {m.sum():6d}건 건당{r[m].mean():+5.0f}bp 승{100*(r[m]>0).mean():3.0f}% 몫{100*T_['r'][m].sum()/T_['r'].sum():4.0f}% | 해별 "+' '.join(f'{r[m&(YR[h]==y)].mean():+.0f}' if (m&(YR[h]==y)).sum()>30 else '.' for y in range(2022,2027)))
tab('상장 뒤 날수',np.digitize(age,[7,30,90,365]),['7일 안','7~30일','30~90일','90일~1년','1년 넘음']);tab('거래대금 순위',np.digitize(pos,[10,20,40,60,80]),['1~10','11~20','21~40','41~60','61~80','81~100']);tab('시간 (한국)',np.digitize((h+9)%24,[9,16,22]),['0~9시','9~16시','16~22시','22~24시'])
Q_=np.array(Q)[w,pos].astype(float);Q_[Q_==255]=np.nan;L=T_['d']>0;d=np.nanmean(Q_[L],0)/250-np.nanmean(Q_[~L],0)/250;o=np.argsort(-np.abs(d))[:45];print('롱과 숏의 차이 (순위 0~1, 롱 평균 / 숏 평균):',' | '.join(f'{N_[i]} {np.nanmean(Q_[L,i])/250:.2f}/{np.nanmean(Q_[~L,i])/250:.2f}' for i in o))
for t,k in(('비용 1.5배',dict(slip=1.5,fee=7.5,mfee=3)),('비용 2배',dict(slip=2,fee=10,mfee=4)),('시장가',dict(emode=0)),('15분 늦게',dict(delay=3)),('60분 늦게',dict(delay=12)),('0.1% 지나가야',dict(eps=1e-3)),('시장가+비용 2배',dict(emode=0,slip=2,fee=10,mfee=4)),('미끄러짐 3배',dict(slip=3)),('상위 60개만',dict(top=60)),('상위 40개만 (자리 6)',dict(top=40,N=6,in_=12,out=20)),('자리 20',dict(N=20,in_=40,out=60))):show(t,runk(q,ATR,None,2022,2026,**{**RULE,**k}))
A=np.array(X[:,:,N_.index('age')])
for d_ in(7,30,90):z=q.copy();z[A<np.log(d_*24)]=np.nan;show(f'상장 {d_}일 넘은 코인만',runk(z,ATR,None,2022,2026,**RULE))
E=R['E'];print('DAY 다 전체 |',base64.b64encode(np.round(np.diff(np.r_[0,E[23::24]])*1e4).astype('<i2').tobytes()).decode())
