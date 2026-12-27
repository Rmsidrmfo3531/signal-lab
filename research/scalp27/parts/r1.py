# every condition of the trade, one at a time around the same centre (2022-2024 only)
from sim import *
import sys
M=os.environ.get('MIX') or open('mix.txt').read().strip();q=np.load(f'{W}/p/{M}.npz')['p'];ATR=np.array(np.load(W+'/X.npy',mmap_mode='r')[:,:,0]);b=dict(K=1);go=lambda nm,**k:show(nm,runk(q,ATR,**{**b,**k}))
print('점수',M);go('기준')
print('-- 몇 시간마다 보나');[go(f'{K}시간마다',K=K) for K in(2,3,4,6,8,12,24)]
print('-- 한쪽 자리 수');[go(f'자리 {n}',N=n,in_=2*n,out=int(round(3.75*n)) if n<16 else 60) for n in(3,5,8,10,15,20,25)]
print('-- 내보내는 순위');[go(f'{o}위 밖이면 나감',out=o) for o in(20,26,30,35,40,50,60)];[go(f'들어가는 순위 {i}',in_=i) for i in(12,16,36)]
print('-- 코인 수');[go(f'상위 {t}',top=t) for t in(40,60,80,120,150)]
print('-- 손절');[go(f'손절 {int(100*s)}%',stop=s) for s in(.05,.08,.1,.15,.2,.25,.4,.5,0)];[go(f'손절 출렁임 {s}배',stop=s,unit=1) for s in(5,10,15,20,30,40)]
print('-- 익절');[go(f'익절 {100*s:.0f}%',tp=s) for s in(.02,.03,.05,.08,.1,.15,.2,.3,.5)];[go(f'익절 출렁임 {s}배',tp=s,unit=1,stop=20) for s in(3,5,10,20)]
print('-- 따라가는 익절');[go(f'{100*a:.0f}% 오른 뒤 {100*d:.0f}% 되돌림',trA=a,trD=d) for a,d in((.03,.02),(.05,.03),(.1,.05),(.1,.1),(.2,.1),(.3,.15))]
print('-- 최대 보유');[go(f'최대 {h}h',maxhold=h) for h in(4,8,12,24,48,72,168,336)]
print('-- 늦게 들어감');[go(f'{5*d}분 뒤',delay=d) for d in(0,3,6,12,24,48)]
print('-- 비용');[go(f'비용 {s}배',slip=s,fee=5*s) for s in(1.5,2,3)];[go('미끄러짐만 3배',slip=3)]
print('-- 한쪽만');go('롱만',sides=1);go('숏만',sides=2)
print('-- 손절 뒤 쉼');[go(f'{c}h',cool=c) for c in(0,24,72,168)]
