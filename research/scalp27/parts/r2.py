# orders that wait at a price instead of taking it, adding on the way down, size
from sim import *
M=os.environ.get('MIX') or open('mix.txt').read().strip();q=np.load(f'{W}/p/{M}.npz')['p'];X=np.load(W+'/X.npy',mmap_mode='r');ATR=np.array(X[:,:,0]);b=dict(K=1);go=lambda nm,W_=None,**k:show(nm,runk(q,ATR,W_,**{**b,**k}))
print('점수',M);go('기준 (시장가)')
print('-- 지정가로 기다림 (시간봉 출렁임의 몇 배 아래), 안 되면 시장가')
for e in(0,.25,.5,1,1.5):
    for t in(6,12,36):go(f'{e}배 {5*t}분, 시장가',emode=1,elim=e,etime=t)
print('-- 안 되면 포기')
for e in(.25,.5,1,1.5,2,3):
    for t in(12,48):go(f'{e}배 {5*t}분, 포기',emode=2,elim=e,etime=t)
print('-- 나갈 때도 지정가');[go(f'들어감 {e}배·나감 {x}배 {5*t}분',emode=1,elim=e,etime=t,xmode=1,xlim=x,xtime=t) for e,x,t in((.25,.25,12),(.5,.25,12),(.5,.5,12),(.5,.5,36),(1,.5,12),(1,1,36))]
print('-- 많이 걸어 두고 깊은 가격만 (자리 24·들어가는 순위 40·나가는 순위 60)');[go(f'{e}배 {5*t}분',N=24,in_=40,out=60,emode=2,elim=e,etime=t) for e in(1,2,3,4) for t in(12,)]
print('-- 더 엄격한 체결 (0.1% 지나가야)');[go(f'들어감 {e}배·나감 {x}배',emode=1,elim=e,etime=12,xmode=1,xlim=x,xtime=12,eps=1e-3) for e,x in((.25,.25),(.5,.5),(1,.5))]
print('-- 추매 (첫 금액을 줄여 다 채웠을 때 같은 금액)')
for n,w in((1,1),(2,1),(3,1),(1,2),(2,2),(3,2),(4,2)):
    tot=sum(w**i for i in range(n+1))
    for a in(.03,.05,.08):
        if a*n<.28:go(f'추매 {n}번 ×{w} {100*a:.0f}%마다',nadd=n,addw=w,addat=a,gross=1/tot*(1+n*.35))
print('-- 크기');med=np.nanmedian(np.where(J>=0,ATR,np.nan)[:,:100],1)[:,None]
for nm,w in(('덜 출렁이면 더',np.clip(med/ATR,.3,2.5)),('제곱근',np.clip(np.sqrt(med/ATR),.4,1.8)),('더 출렁이면 더',np.clip(ATR/med,.4,2.5))):go(nm,np.nan_to_num(w))
mk=np.nan_to_num(med[:,0],nan=np.nanmedian(med));lr=np.array([np.median(mk[max(0,i-4320):i+1:24]) for i in range(len(mk))]);g=np.repeat(np.clip(lr/mk,.35,1.5)[:,None],TOP,1).astype(np.float32);go('시장이 출렁이면 줄임',g);go('둘 다',np.nan_to_num(g*np.clip(np.sqrt(med/ATR),.4,1.8)))
z=(q-np.nanmean(q,1,keepdims=True))/np.nanstd(q,1,keepdims=True);go('점수가 셀수록 더',np.nan_to_num(np.clip(np.abs(z)/1.5,.3,2)))
z=z.astype(np.float32)
print('-- 점수 문턱 (평균에서 표준편차 몇 배)');q=z;[go(f'들어감 {a}·나감 {o}',thin=a,thout=o,in_=100,out=100) for a,o in((1,0),(1.2,.3),(1.5,0),(1.5,.5),(2,.5),(2,1))]
