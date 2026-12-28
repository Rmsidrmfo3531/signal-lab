# How fast does the model of the paper ledger grow old? In the study it was learnt again every three months. Here the lightest one is learnt once a year from what was over two days before, and
# used for the whole year: what is left of it after 3, 6, 9 months is what a ledger loses that is not taught again. Nothing is chosen by this. NEEDS_FLOW
import sys,subprocess,os
if len(sys.argv)>1:
    from learn import *
    SPOT={'sb4','sb24','sb168','ss24','ss168','ssd'};Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9);keep=lambda c:c=='k' or c[2:] not in SPOT;tot=0;print('쓰는 값',sum(map(keep,COL)),'/',len(COL),flush=True)
    for h in(4,12,24):p=walk(h,int(os.environ.get('LY',2022)),2026,step=12,trees=int(os.environ.get('TREES',250)),feats=keep);tot=tot+Z(p);print('한 해에 한 번',h,tm(),flush=True)
    save('gyear',tot);sys.exit()
if not os.environ.get('SKIP'):subprocess.run([sys.executable,'-u',os.path.abspath(__file__),'x'],check=True)
from common import *
def J5(k):
    o=ld(f'{k}2022')
    for y in(2025,2026):x=ld(f'{k}{y}');o=np.where(np.isfinite(o),o,x)
    return o
SC={'석 달마다':clean(J5('g')),'한 해에 한 번':clean(ld('gyear'))};K4=dict(K=4,emode=0);_Y=np.load(W+'/Y.npy',mmap_mode='r');HZ=[1,2,4,8,12,24,48,72];rk=lambda a:np.argsort(np.argsort(a));HR=H0+np.arange(len(J));NAMES=('1~3달','4~6달','7~9달','10~12달')
print('== 가벼운 모델, 4시간마다 시장가: 얼마나 자주 다시 배우나')
for t,k in(('익절 10%',{}),('익절 없음',dict(tp=0)),('익절 10%, 비용 2배',TWICE),('익절 없음, 비용 2배',dict(tp=0,**TWICE))):
    E={}
    for a,z in SC.items():R=go(f'{a} · {t}',z,**K4,**k);E[a]=(np.diff(R['E'],prepend=0),MO[R['a']+np.arange(len(R['E']))])
    print('     그 해 모형을 배운 뒤 지난 기간별 수익 (다섯 해 합, %)',' | '.join(f"{NAMES[q]}: "+' / '.join(f"{a} {100*d[(m%12)//3==q].sum():+.0f}" for a,(d,m) in E.items()) for q in range(4)),flush=True)
print('== 점수와 그 뒤 실제 순위의 상관 (상위 100위, 4시간마다 한 번)')
for h in(4,24):
    y=np.array(_Y[:,:100,HZ.index(h),0]);w=np.flatnonzero((YR[HR]>=int(os.environ.get('LY',2022)))&(HR%4==2));o={}
    for a,z in SC.items():
        v=np.full(len(w),np.nan)
        for i,x in enumerate(w):
            m=np.isfinite(z[x,:100])&np.isfinite(y[x])
            if m.sum()>=25:v[i]=np.corrcoef(rk(z[x,:100][m]),rk(np.clip(y[x][m],-.8,2)))[0,1]
        o[a]=v
    q=(MO[HR[w]]%12)//3;yr=YR[HR[w]];A,B=o['석 달마다'],o['한 해에 한 번'];ok=np.isfinite(A)&np.isfinite(B);f=lambda m:f"{np.mean(A[m&ok]):.4f} / {np.mean(B[m&ok]):.4f} ({100*np.mean(B[m&ok])/np.mean(A[m&ok]):.0f}%)" if (m&ok).any() else '없음'
    print(f'  {h}시간 뒤, 석 달마다 / 한 해에 한 번:','모두',f(ok),'|',' | '.join(f'{NAMES[i]} {f(q==i)}' for i in range(4)),'|',' | '.join(f'{int(v)}년 {f(yr==v)}' for v in np.unique(yr)),flush=True)
