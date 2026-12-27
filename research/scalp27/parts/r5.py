# the waiting order priced from the moment it is sent (as it would be at the exchange), and how the leading rules stand up to rough treatment (2022-2024 only)
from sim import *
import base64
X=np.load(W+'/X.npy',mmap_mode='r');ATR=np.array(X[:,:,0]);ld=lambda n:np.load(f'{W}/p/{n}.npz')['p'];Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
q=ld('nmix_4_12_24');f=ld('fmix_4_12_24');nn=ld('netmix');mx=Z(q)+Z(f)+.5*Z(nn);C1=dict(K=1,emode=2,elim=.5,etime=12,tp=.1,ref=1);RES={}
def more(R):
    E=R['E'];d=np.diff(E,prepend=0);day=np.add.reduceat(d,np.arange(0,len(d),24));wk=np.add.reduceat(d,np.arange(0,len(d),168));pk=np.maximum.accumulate(E);top=np.flatnonzero(E>=pk-1e-12);uw=np.diff(np.r_[top,len(E)]).max()/24;return f"최악 하루{100*day.min():+.1f} 주{100*wk.min():+.1f} 새 고점까지 최장{uw:.0f}일 평균 금액 {R['G'].mean():.2f}배"
def go(nm,sc=q,W_=None,x=0,**k):
    R=runk(sc,ATR,W_,**{**C1,**k});show(nm,R);RES[nm]=R
    if x:print('      ',more(R),flush=True)
    return R
B=go('가운데',x=1);go('가운데 (시장가)',emode=0,x=1);go('시장가 익절 없음',emode=0,tp=0,x=1)
print('-- 늦게 주문');[go(f'{5*d}분 뒤 주문',delay=d) for d in(0,2,3,6,12)];[go(f'{5*d}분 뒤 시장가',delay=d,emode=0) for d in(0,3,6,12)]
print('-- 기다리는 가격 x 시간');[go(f'{e}배 {5*t}분',elim=e,etime=t) for e in(.25,.5,.75,1) for t in(6,12,24)]
print('-- 0.1% 지나가야 체결');[go(f'{e}배 60분 엄격',elim=e,eps=1e-3) for e in(.25,.5,.75)]
print('-- 안 되면 시장가');[go(f'{e}배 {5*t}분 뒤 시장가',emode=1,elim=e,etime=t) for e,t in((.25,6),(.5,12),(.5,24))]
print('-- 익절 x 손절');[go(f'익절 {100*t:.0f} 손절 {100*s:.0f}',tp=t,stop=s) for s in(.2,.3,.4) for t in(0,.06,.08,.12,.15,.2)]
print('-- 몇 시간마다');[go(f'{K}시간마다',K=K) for K in(2,3,4)]
print('-- 자리');[go(f'자리 {n}',N=n,in_=2*n,out=min(60,int(round(3.75*n))),x=1) for n in(10,15,20)]
print('-- 섞은 점수 (가격+수급+신경망 절반)');go('섞음 가운데',mx,x=1);go('섞음 시장가',mx,emode=0,x=1);go('섞음 엄격',mx,eps=1e-3);go('섞음 비용 2배',mx,slip=2,fee=10,mfee=4);go('섞음 자리 20',mx,N=20,in_=40,out=60,x=1);go('섞음 4시간마다',mx,K=4);go('섞음 15분 뒤',mx,delay=3);go('가격+수급',Z(q)+Z(f),x=1)
print('-- 비용');[go(f'비용 {s}배',slip=s,fee=5*s,mfee=2*s) for s in(1.5,2,3)]
print('-- 많이 번 코인을 아예 빼고 다시')
T=B['T'];nm=np.array([a.split('.')[0] for a in NM]) if '.' in NM[0] else np.array(NM);u=np.unique(nm);c=np.array([T['r'][nm[T['s']]==a].sum() for a in u]);o=np.argsort(-c)
for n in(10,20,40):bad=set(u[o[:n]]);k=np.array([a in bad for a in nm]+[False]);z=q.copy();z[k[J]]=np.nan;go(f'많이 번 {n}코인 없이',z)
print('-- 코인을 절반만 (아무렇게나 고름, 한쪽 6자리)')
for sd in range(4):r=np.random.default_rng(sd);half=set(r.permutation(u)[:len(u)//2]);k=np.array([a in half for a in nm]+[False]);z=q.copy();z[k[J]]=np.nan;go(f'절반 {sd}',z,N=6,in_=12,out=22)
print('-- 석 달마다');
for a in('가운데','섞음 가운데','자리 20'):
    R=RES[a];E=R['E'];d=np.diff(E,prepend=0);h=R['a']+np.arange(len(E));g=MO[h]//3;print(f'   {a:14s}',' '.join(f'{100*d[g==v].sum():+.0f}' for v in np.unique(g)))
for a in('가운데','가운데 (시장가)','섞음 가운데','자리 20'):
    e=RES[a]['E'];z=np.diff(np.r_[0,e[23::24]]);print('DAY',a,'|',base64.b64encode(np.round(z*1e4).astype('<i2').tobytes()).decode())
