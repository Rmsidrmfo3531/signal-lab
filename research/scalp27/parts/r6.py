# 2025 has been opened, so 2022-2025 are now all years to learn from. The mixed score passed; can its losses be made smaller by plain rules of care? 2026 stays closed.
from sim import *
import base64
X=np.load(W+'/X.npy',mmap_mode='r');N_=json.load(open(W+'/names.json'));ATR=np.array(X[:,:,0]);ld=lambda n:np.load(f'{W}/p/{n}.npz')['p'];Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
two=lambda a,b:np.where(np.isfinite(a),a,b)
n_=two(ld('nmix_4_12_24'),ld('y2025_n'));f_=two(ld('fmix_4_12_24'),ld('y2025_f'));t_=two(ld('netmix'),ld('y2025_net'))
nm=np.array([a.split('.')[0] for a in NM]);out_=np.array([a in('XBR_USDT','XTI_USDT','RDDTON_USDT') for a in nm]+[False])
def clean(z):z=z.copy();z[out_[J]]=np.nan;return z
q=clean(Z(n_)+Z(f_)+.5*Z(t_));RULE=dict(K=1,N=12,in_=24,out=45,emode=2,elim=.5,etime=12,tp=.1,stop=.3,ref=1);RES={}
def go(t,z=q,W_=None,**k):
    R=runk(z,ATR,W_,2022,2025,**{**RULE,**k});s=st(R);E=R['E'];d=np.diff(E,prepend=0);h=R['a']+np.arange(len(E));y=YR[h];o=[]
    for v in np.unique(y):e=np.cumsum(d[y==v]);o.append(f"{100*e[-1]:+.0f}({100*(np.maximum.accumulate(np.maximum(e,0))-e).max():.0f})")
    day=np.add.reduceat(d,np.arange(0,len(d),24));wk=np.add.reduceat(d,np.arange(0,len(d),168));print(f"{t:26s} 연{s['ann']:+5.0f}% 낙폭{s['mdd']:4.0f} 이익/낙폭{s['ann']/s['mdd']:5.1f} 샤프{s['sh']:+5.2f} PF{s['pf']:5.2f} 승{s['win']:3.0f}% 하루{s['n']:5.1f}건 보유{s['hold']:3.0f}h 건당{s['avg']:+4.0f}bp 롱{s['L']:+4.0f} 숏{s['S']:+4.0f} 최악 일{100*day.min():+.0f} 주{100*wk.min():+.0f} 달{s['worst']:+.0f} 이익 난 달{s['mw']:3.0f}% | 해마다(낙폭) "+' '.join(o),flush=True);RES[t]=R;return R
B=go('지금');print('-- 점수별');go('가격만',clean(n_));go('가격+수급',clean(Z(n_)+Z(f_)));go('가격+신경망',clean(Z(n_)+Z(t_)));go('셋 같은 무게',clean(Z(n_)+Z(f_)+Z(t_)));go('신경망만',clean(t_));go('수급만',clean(f_))
print('-- 손절한 코인 쉬기');[go(f'{c}시간',cool=c) for c in(24,72,168,336,720)];[go(f'{c}시간, 거듭되면 x{e}',cool=c,esc=e) for c,e in((6,4),(12,4),(24,3),(24,7),(72,3))]
print('-- 펀딩을 많이 내는 쪽은 안 함 (하루에 내는 비율)');f24=np.array(X[:,:,N_.index('f24')])
for x in(.002,.003,.005,.01,.02):z=q.copy();z[(f24<-x)&(z<0)]=0;z[(f24>x)&(z>0)]=0;go(f'{100*x:.1f}% 넘으면',z)
for x in(.005,.01):z=q.copy();z[(f24<-x)&(z<0)]=0;go(f'숏만 {100*x:.1f}% 넘으면',z)
print('-- 많이 출렁이는 코인은 작게');
for c in(.01,.015,.02,.03):go(f'출렁임 {100*c:.1f}% 넘으면 줄임',W_=np.nan_to_num(np.minimum(1,c/ATR)))
for c in(.03,.05):z=q.copy();z[ATR>c]=0;go(f'출렁임 {100*c:.0f}% 넘으면 안 함',z)
r24=np.array(X[:,:,N_.index('r24')])
for c in(.3,.5,1.):z=q.copy();z[(r24>c)&(z<0)]=0;go(f'하루 {100*(np.exp(c)-1):.0f}% 넘게 오른 코인 숏 안 함',z)
print('-- 자리와 주기');[go(f'자리 {n} {K}시간마다',N=n,in_=2*n,out=min(60,int(round(3.75*n))),K=K) for n in(8,12,16,20) for K in(1,2,4)]
print('-- 익절 x 손절');[go(f'익절 {100*t:.0f} 손절 {100*s:.0f}',tp=t,stop=s) for s in(.15,.2,.3,.4,.5) for t in(.06,.08,.1,.15,.2,0)]
print('-- 들어가는 법');go('시장가',emode=0);[go(f'{e}배 {5*t}분',elim=e,etime=t) for e in(.25,.5,.75,1) for t in(6,12,24)];go('0.5배 60분 뒤 시장가',emode=1);go('0.25배 30분 뒤 시장가',emode=1,elim=.25,etime=6)
print('-- 내보내는 순위');[go(f'{o}위 밖',out=o) for o in(30,36,55,70)]
print('-- 전체 크기 조절 (방금까지의 손익만 보고)');E=B['E'];n=len(E);d=np.diff(E,prepend=0);nd=n//24;dy=d[:nd*24].reshape(nd,24).sum(1);w0=B['a']-H0
def sized(g):g=(np.repeat(g,24) if len(g)==nd else g).astype(np.float32);w=np.ones((len(J),TOP),np.float32);w[w0:w0+len(g)]*=g[:,None];return w
v=np.array([dy[max(0,i-30):i].std() if i>=15 else np.nan for i in range(nd)]);md=np.array([np.nanmedian(v[:i+1]) if i>=15 else np.nan for i in range(nd)]);go('출렁임 맞춤',W_=sized(np.where(np.isfinite(v),np.clip(md/v,.3,1.5),1)))
cs=np.r_[0,np.cumsum(dy)][:-1]
for lb,th,c in((30,.1,.5),(30,.2,.5),(60,.2,.5),(60,.3,.5),(60,.2,.25)):pk=np.array([cs[max(0,i-lb):i+1].max() for i in range(nd)]);go(f'{lb}일 고점 -{100*th:.0f}%면 x{c}',W_=sized(np.where(pk-cs>th,c,1.)))
T=B['T'];y=YR[T['e5']//12]
for v in(2022,2023,2024,2025):
    m=y==v;c=np.array([T['r'][m&(nm[T['s']]==a)].sum() for a in np.unique(nm)]);u=np.unique(nm);o=np.argsort(c);print(v,'많이 잃은 코인:',' '.join(f"{u[i][:-5]}{100*c[i]:+.0f}(손절{int((m&(nm[T['s']]==u[i])&(T['why']==ord('S'))).sum())})" for i in o[:12]))
for a in('지금','시장가'):print('DAY',a,'|',base64.b64encode(np.round(np.diff(np.r_[0,RES[a]['E'][23::24]])*1e4).astype('<i2').tobytes()).decode())
