# the best conditions put together, around one centre, so that a flat top can be told from a lucky peak (2022-2024 only)
from sim import *
X=np.load(W+'/X.npy',mmap_mode='r');ATR=np.array(X[:,:,0]);ld=lambda n:np.load(f'{W}/p/{n}.npz')['p'];Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
q=ld('nmix_4_12_24');C0=dict(K=1,emode=2,elim=.5,etime=12,tp=.1);RES={}
def more(R):
    # worst day and week, longest wait for a new high, how much is left without the ten best coins
    E=R['E'];d=np.diff(E,prepend=0);day=np.add.reduceat(d,np.arange(0,len(d),24));wk=np.add.reduceat(d,np.arange(0,len(d),168));pk=np.maximum.accumulate(E);top=np.flatnonzero(E>=pk-1e-12);uw=np.diff(np.r_[top,len(E)]).max()/24;T=R['T'];z=np.array([T['r'][T['s']==s].sum() for s in np.unique(T['s'])]);return f"최악 하루{100*day.min():+.1f} 주{100*wk.min():+.1f} 새 고점까지 최장{uw:.0f}일 | 많이 번 10코인 빼면 연{100*(z.sum()-np.sort(z)[-10:].sum())/(len(E)/8760):+.0f}%"
def go(nm,sc=q,W_=None,x=0,**k):
    R=runk(sc,ATR,W_,**{**C0,**k});s=show(nm,R);RES[nm]=R
    if x:print('      ',more(R),flush=True)
    return R
print('가운데: 1시간마다, 한쪽 12자리, 0.5배 아래 60분 기다림(안 되면 포기), 익절 10%, 손절 30%');B=go('가운데',x=1)
print('-- 익절 x 손절 x 내보내는 순위')
for o in(45,60):
    for s in(.2,.3,.4):
        for t in(0,.06,.08,.1,.15,.2):go(f'익절 {100*t:.0f} 손절 {100*s:.0f} 순위 {o}',tp=t,stop=s,out=o,x=(t in(.08,.1,.15) and s==.3))
print('-- 자리 수');[go(f'자리 {n}',N=n,in_=2*n,out=min(60,int(round(3.75*n))),x=1) for n in(6,8,10,12,15,18,20)]
print('-- 기다리는 가격 x 시간');[go(f'{e}배 {5*t}분',elim=e,etime=t) for e in(.25,.5,.75,1) for t in(6,12,24,48)]
print('-- 0.1% 지나가야 체결');[go(f'{e}배 60분 엄격',elim=e,eps=1e-3,x=e==.5) for e in(.25,.5,.75,1)]
print('-- 늦게 주문');[go(f'{5*d}분 뒤 주문',delay=d) for d in(2,3,6,12)]
print('-- 몇 시간마다');[go(f'{K}시간마다',K=K) for K in(2,3,4,6)]
print('-- 코인 수');[go(f'상위 {t}',top=t) for t in(60,80,120,150)]
print('-- 비용');[go(f'비용 {s}배',slip=s,fee=5*s,mfee=2*s) for s in(1.5,2,3)];go('지정가도 시장가 수수료',mfee=5)
print('-- 추매');go('추매 1번 3%',nadd=1,addat=.03,gross=.675);go('추매 1번 5%',nadd=1,addat=.05,gross=.675);go('추매 2번 3%',nadd=2,addat=.03,gross=.5667)
print('-- 여러 점수 섞기');n1=q;n2=ld('nmix_4_12_48');n3=ld('nmix_4_8_12_24_48');f1=ld('fmix_4_12_24');f2=ld('fmix_4_12_48');f3=ld('fmix_4_8_12_24_48');nn=ld('netmix');MX={'가격 4+12+48':n2,'가격 전부':n3,'수급 4+12+24':f1,'수급 4+12+48':f2,'수급 전부':f3,'신경망':nn,'가격+수급':Z(n1)+Z(f1),'가격+수급 (48)':Z(n2)+Z(f2),'가격+수급 전부':Z(n3)+Z(f3),'가격+신경망 절반':Z(n1)+.5*Z(nn),'가격+수급+신경망 절반':Z(n1)+Z(f1)+.5*Z(nn),'전부+신경망':Z(n3)+Z(f3)+Z(nn)}
for a,s in MX.items():go(a,s,x=1)
print('-- 익절을 나눠서 (절반씩)')
for a,b in((.05,0),(.05,.2),(.08,.2),(.08,0),(.1,.3)):
    r=[go(f'  (익절 {100*t:.0f})',tp=t) for t in(a,b)];u={k:(r[0][k]+r[1][k])/2 for k in('E','LO','G','N')};T=np.concatenate([z['T'] for z in r]);T['r']/=2;T['w']/=2;R=dict(**u,T=T,a=r[0]['a'],c=2);show(f'절반 {100*a:.0f}% 절반 {100*b:.0f}%',R);print('      ',more(R))
print('-- 전체 위험 줄이기 (방금까지의 손익만 보고)');E=B['E'];n=len(E);d=np.diff(E,prepend=0);nd=n//24;dy=d[:nd*24].reshape(nd,24).sum(1);full=np.ones((len(J),TOP),np.float32);w0=B['a']-H0
def sized(g):g=(np.repeat(g,24) if len(g)==nd else g).astype(np.float32);w=full.copy();w[w0:w0+len(g)]*=g[:,None];return w
v=np.array([dy[max(0,i-30):i].std() if i>=15 else np.nan for i in range(nd)]);md=np.array([np.nanmedian(v[:i+1]) if i>=15 else np.nan for i in range(nd)])
for lo,hi in((.4,1.6),(.3,1.)):go(f'출렁임 맞춤 {lo}~{hi}',W_=sized(np.where(np.isfinite(v),np.clip(md/v,lo,hi),1)),x=1)
cs=np.r_[0,np.cumsum(dy)][:-1];
for lb,th,c in((60,.1,.5),(60,.15,.5),(60,.2,.5),(60,.15,0),(365,.2,.5)):
    pk=np.array([cs[max(0,i-lb):i+1].max() for i in range(nd)]);g=np.where(pk-cs>th,c,1.);go(f'{lb}일 고점보다 {100*th:.0f}% 아래면 x{c}',W_=sized(g),x=1);print('       줄인 날 %.0f%%'%(100*(g<1).mean()))
Eh=np.r_[0,E[:-1]];st0=np.repeat(np.r_[0,E[23::24]][:nd],24);h=np.arange(len(st0))
for th in(.03,.05,.08):g=np.ones(n);g[:len(st0)]=np.where(Eh[:len(st0)]-st0<-th,0,1);go(f'하루 -{100*th:.0f}%면 그날 새로 안 들어감',W_=sized(g),x=1)
print('-- 아무 점수나 넣으면 (가짜 점수, 순위가 천천히 바뀜)')
for sd in(1,2,3):
    r=np.random.default_rng(sd);a=np.zeros(NS);z=np.full((len(J),TOP),np.nan,np.float32)
    for i in range(len(J)):
        a=.97*a+.243*r.standard_normal(NS);m=J[i]>=0;z[i,m]=a[J[i][m]]
    go(f'가짜 {sd}',z)
print('-- 낡은 점수로 하면 (같은 코인의 몇 시간 전 점수)');M=np.full((len(J),NS),np.nan,np.float32);m=J>=0;r_=np.nonzero(m)[0];M[r_,J[m]]=q[m]
for l in(1,3,6,12,24,48):z=np.full_like(q,np.nan);k=r_>=l;t_=np.full(len(r_),np.nan,np.float32);t_[k]=M[r_[k]-l,J[m][k]];z[m]=t_;go(f'{l}시간 전 점수',z)
import base64
for nm in('가운데','자리 20','가격+수급+신경망 절반'):
    e=RES[nm]['E'];z=np.diff(np.r_[0,e[23::24]]);print('DAY',nm,base64.b64encode(np.round(z*1e4).astype('<i2').tobytes()).decode())
