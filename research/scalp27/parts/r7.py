# the rules of care put together step by step (2022-2025), and whether the result stands on a flat top; 2026 stays closed
from sim import *
import base64
X=np.load(W+'/X.npy',mmap_mode='r');N_=json.load(open(W+'/names.json'));ATR=np.array(X[:,:,0]);f24=np.array(X[:,:,N_.index('f24')]);r24=np.array(X[:,:,N_.index('r24')]);ld=lambda n:np.load(f'{W}/p/{n}.npz')['p'];Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
two=lambda a,b:np.where(np.isfinite(a),a,b)
n_=two(ld('nmix_4_12_24'),ld('y2025_n'));f_=two(ld('fmix_4_12_24'),ld('y2025_f'));t_=two(ld('netmix'),ld('y2025_net'))
nm=np.array([a.split('.')[0] for a in NM]);u=np.unique(nm);out_=np.array([a in('XBR_USDT','XTI_USDT','RDDTON_USDT') for a in nm]+[False])
def clean(z):z=z.copy();z[out_[J]]=np.nan;return z
def care(z,pump=.4,fund=.005):
    # the coin stays in the standing but in the middle of it, so it is neither bought nor sold short
    z=Z(z)
    if pump:z[(r24>pump)&(z<0)]=0
    if fund:z[(f24<-fund)&(z<0)]=0;z[(f24>fund)&(z>0)]=0
    return z
SC=dict(half=clean(Z(n_)+Z(f_)+.5*Z(t_)),mix=clean(Z(n_)+Z(f_)+Z(t_)),price=clean(n_));RULE=dict(K=1,N=12,in_=24,out=45,emode=2,elim=.5,etime=12,tp=.1,stop=.3,ref=1);SAFE=dict(RULE,cool=24,esc=3,elim=.25,tp=.15);RES={}
def halve(R,lb=30,th=.2,c=.5):
    # half the size for new places while the book, kept at full size on paper, is more than th under its high of the last lb days
    E=R['E'];n=len(E);nd=n//24;dy=np.diff(E,prepend=0)[:nd*24].reshape(nd,24).sum(1);cs=np.r_[0,np.cumsum(dy)][:-1];g=np.where(np.array([cs[max(0,i-lb):i+1].max() for i in range(nd)])-cs>th,c,1.);w=np.ones((len(J),TOP),np.float32);a=R['a']-H0;w[a:a+nd*24]*=np.repeat(g,24).astype(np.float32)[:,None];return w
def line(t,R):
    s=st(R);E=R['E'];d=np.diff(E,prepend=0);h=R['a']+np.arange(len(E));y=YR[h];o=[]
    for v in np.unique(y):e=np.cumsum(d[y==v]);o.append(f"{100*e[-1]:+.0f}({100*(np.maximum.accumulate(np.maximum(e,0))-e).max():.0f})")
    day=np.add.reduceat(d,np.arange(0,len(d),24));wk=np.add.reduceat(d,np.arange(0,len(d),168));print(f"{t:28s} 연{s['ann']:+5.0f}% 낙폭{s['mdd']:4.0f}({s['mlo']:3.0f}) 이익/낙폭{s['ann']/s['mdd']:5.1f} 샤프{s['sh']:+5.2f} PF{s['pf']:5.2f} 승{s['win']:3.0f}% 하루{s['n']:5.1f}건 보유{s['hold']:3.0f}h 건당{s['avg']:+4.0f}bp 롱{s['L']:+4.0f} 숏{s['S']:+4.0f} 최악 일{100*day.min():+.0f} 주{100*wk.min():+.0f} 달{s['worst']:+.0f} 이익 난 달{s['mw']:3.0f}% | 해마다(낙폭) "+' '.join(o),flush=True)
def go(t,z,half=False,**k):
    R=runk(z,ATR,None,2022,2025,**k)
    if half:R=runk(z,ATR,halve(R),2022,2025,**k)
    line(t,R);RES[t]=R;return R
for a,b in(('섞은 점수','half'),('가격만','price')):
    q=SC[b];print('==',a);go('처음 규칙',q,**RULE);r=dict(RULE,cool=24,esc=3);go('+ 손절 뒤 하루 쉼(거듭 x3)',q,**r);go('+ 하루 50% 오른 코인 숏 안 함',care(q,.4,0),**r);z=care(q);go('+ 펀딩 하루 0.5% 안 냄',z,**r)
    if b=='half':z=care(SC['mix']);go('+ 세 점수 같은 무게',z,**r)
    r=dict(r,elim=.25);go('+ 0.25배에서 기다림',z,**r);r=dict(r,tp=.15);go('+ 익절 15%',z,**r);go('+ 많이 밀리면 절반 크기',z,True,**r)
for a,b in(('섞은 점수','mix'),('가격만','price')):
    z=care(SC[b]);print('== 둘레 살피기:',a)
    for n in(10,12,14,16,20):go(f'자리 {n}',z,**dict(SAFE,N=n,in_=2*n,out=min(60,int(round(3.75*n)))))
    for K in(2,3,4):go(f'{K}시간마다',z,**dict(SAFE,K=K))
    for t in(.08,.1,.12,.2,.3,0):go(f'익절 {100*t:.0f}',z,**dict(SAFE,tp=t))
    for s in(.2,.25,.4):go(f'손절 {100*s:.0f}',z,**dict(SAFE,stop=s))
    go('시장가',z,**dict(SAFE,emode=0));go('0.5배',z,**dict(SAFE,elim=.5));go('0.25배 60분 뒤 시장가',z,**dict(SAFE,emode=1))
    for c,e in((6,1),(12,3),(24,1),(48,3),(72,1)):go(f'쉼 {c}시간 x{e}',z,**dict(SAFE,cool=c,esc=e))
    for p in(.25,.6,0):go(f'숏 안 함 {100*(np.exp(p)-1):.0f}%',care(SC[b],p),**SAFE)
    for f in(.003,.01,0):go(f'펀딩 {100*f:.1f}%',care(SC[b],.4,f),**SAFE)
    for o in(36,55):go(f'{o}위 밖',z,**dict(SAFE,out=o))
    print('-- 거칠게');go('비용 1.5배',z,**dict(SAFE,slip=1.5,fee=7.5,mfee=3));go('비용 2배',z,**dict(SAFE,slip=2,fee=10,mfee=4));go('15분 늦게',z,**dict(SAFE,delay=3));go('60분 늦게',z,**dict(SAFE,delay=12));go('0.1% 지나가야',z,**dict(SAFE,eps=1e-3))
    B=RES['자리 12'];T=B['T'];c=np.array([T['r'][nm[T['s']]==x].sum() for x in u]);o=np.argsort(-c);bad=np.array([x in set(u[o[:20]]) for x in nm]+[False]);z2=SC[b].copy();z2[bad[J]]=np.nan;go('많이 번 20코인 없이',care(z2),**SAFE)
    for sd in(0,1,2):r=np.random.default_rng(sd);half=set(r.permutation(u)[:len(u)//2]);k=np.array([x in half for x in nm]+[False]);z2=SC[b].copy();z2[k[J]]=np.nan;go(f'코인 절반 {sd} (자리 6)',care(z2),**dict(SAFE,N=6,in_=12,out=22))
    R=go('마지막 (절반 규칙까지)',z,True,**SAFE);print('DAY',b,'|',base64.b64encode(np.round(np.diff(np.r_[0,R['E'][23::24]])*1e4).astype('<i2').tobytes()).decode());R=go('마지막, 시장가',z,True,**dict(SAFE,emode=0));print('DAY',b+'시장가','|',base64.b64encode(np.round(np.diff(np.r_[0,R['E'][23::24]])*1e4).astype('<i2').tobytes()).decode())
