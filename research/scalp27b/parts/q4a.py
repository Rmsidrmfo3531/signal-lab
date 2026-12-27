# Q4, without learning anything new: fewer parts in the score, every four hours, waiting or market orders, older scores
from common import *
n_,f_,t_=parts();q=mix(n_,f_,t_);SC={'셋 다 (최종)':q,'신경망 없이 (가격+수급)':clean(Z(n_)+Z(f_)),'가격만':clean(n_),'수급 넣은 LightGBM만':clean(f_),'신경망만':clean(t_)}
print('== 점수를 줄이면 (매시간)')
for a,z in SC.items():
    for t,k in(('지정가',{}),('시장가',dict(emode=0)),('시장가 비용 2배',dict(emode=0,**TWICE))):go(f'{a} · {t}',z,**k)
print('== 주기 x 들어가는 법')
for a in('셋 다 (최종)','신경망 없이 (가격+수급)'):
    for K in(1,2,4,8):
        for t,k in(('지정가',{}),('시장가',dict(emode=0))):go(f"{a.split(' (')[0]} {K}시간마다 · {t}",SC[a],K=K,**k)
print('== 시장가로, 몇 시간 묵은 점수를 쓰면 (매시간)');M=np.full((len(J),NS),np.nan,np.float32);m=J>=0;r_=np.nonzero(m)[0]
def old(q,l):
    M[r_,J[m]]=q[m];z=np.full_like(q,np.nan);k=r_>=l;t=np.full(len(r_),np.nan,np.float32);t[k]=M[r_[k]-l,J[m][k]];z[m]=t;return z
for l in(1,2,3,4,6,12):z=old(q,l);go(f'{l}시간 묵음 · 시장가',z,emode=0);go(f'{l}시간 묵음 · 지정가',z)
print('== 점수가 좋은 12개와 나쁜 12개의 차이가 몇 시간 뒤에 생기는가 (정각 5분 뒤 가격부터, 비용 전, bp)');Y=np.load(W+'/Y.npy',mmap_mode='r');HZ=(1,2,4,8,12,24,48,72)
def curve(z,y,step=1):
    w=np.flatnonzero(YR[H0+np.arange(len(J))]==y)[::3];o=np.zeros(len(HZ));c=0
    for a in w:
        v=z[a,:100];k=np.flatnonzero(np.isfinite(v))
        if len(k)<25:continue
        s=k[np.argsort(v[k])];e=np.clip(np.nan_to_num(Y[a,s,:,0]),-.8,3);o+=e[-12:].mean(0)-e[:12].mean(0);c+=1
    return 1e4*o/max(c,1)
for a in('셋 다 (최종)','신경망 없이 (가격+수급)'):
    for y in range(2022,2027):c=curve(SC[a],y);print(f"   {a.split(' (')[0]} {y}",' '.join(f'{h}h {v:+.0f}' for h,v in zip(HZ,c)),'| 시간당',' '.join(f'{p}~{h}h {(v-u)/(h-p):+.1f}' for p,h,u,v in zip((0,)+HZ[:-1],HZ,np.r_[0,c[:-1]],c)))
print('== 방금 움직인 것의 되돌림: 점수에서 1시간·30분·15분·5분 움직임의 순위로 설명되는 몫을 빼면');R1=[ft(a) for a in('r1','r30m','r15m','r5m')]
def rank(x):x=np.where(np.isfinite(q),x,np.nan);o=np.argsort(np.argsort(np.where(np.isfinite(x),x,np.inf),1),1).astype(np.float32);c=np.isfinite(x).sum(1)[:,None];return np.where(np.isfinite(x),(o+.5)/np.maximum(c,1)-.5,np.nan)
RK=[rank(a) for a in R1]
def without(z):
    # what is left of the score after an ordinary regression on those ranks, hour by hour
    o=np.full_like(z,np.nan)
    for i in range(len(z)):
        k=np.isfinite(z[i])&np.all([np.isfinite(a[i]) for a in RK],0)
        if k.sum()<25:continue
        X_=np.stack([np.ones(k.sum())]+[a[i][k] for a in RK],1);b,*_=np.linalg.lstsq(X_,z[i][k],rcond=None);o[i][k]=z[i][k]-X_@b
    return o.astype(np.float32)
w_=without(q);rev=clean(-Z(RK[0]))
for K in(1,4):
    for t,k in(('지정가',{}),('시장가',dict(emode=0))):go(f'되돌림 뺀 점수 {K}시간마다 · {t}',w_,K=K,**k)
for K in(1,4):go(f'1시간 되돌림만 {K}시간마다 · 시장가',rev,K=K,emode=0)
for y in range(2022,2027):c=curve(w_,y);d=curve(rev,y);print(f'   {y} 되돌림 뺀 점수',' '.join(f'{h}h {v:+.0f}' for h,v in zip(HZ,c)),'| 1시간 되돌림만',' '.join(f'{h}h {v:+.0f}' for h,v in zip(HZ,d)))
