# Q4, learnt again: LightGBM on Gate's prices and Binance's futures only (no spot market, no neural net), and the same without anything of the last two hours. NEEDS_FLOW
import sys,subprocess,os
Y0,Y1=map(int,os.environ['YEARS'].split('-'));SPOT={'sb4','sb24','sb168','ss24','ss168','ssd'};SHORT={'r1','r2','r5m','r15m','r30m','res1','z1','vv1','obv1','clv1','vs15','vs1','tb1','oi1','upw4','low4'}
if len(sys.argv)>1:
    kind=sys.argv[1]
    if kind=='ns':os.environ['NOFLOW']='1'
    from learn import *
    Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9);drop={'g':SPOT,'gs':SPOT|SHORT,'ns':SHORT}[kind];keep=lambda c:c=='k' or c[2:] not in drop;tot=0;print(kind,'쓰는 값',sum(map(keep,COL)),'/',len(COL),flush=True)
    for h in(4,12,24):p=walk(h,Y0,Y1,feats=keep);save(f'{kind}{Y0}_{h}',p);tot=tot+Z(p);print(kind,h,tm(),flush=True)
    save(f'{kind}{Y0}',tot);sys.exit()
for k in('g','gs','ns'):subprocess.run([sys.executable,'-u',os.path.abspath(__file__),k],check=True)
from common import *
if Y1<=2024:n_,f_,t_=ld('nmix_4_12_24'),ld('fmix_4_12_24'),ld('netmix')
else:n_,f_,t_=(sum(np.nan_to_num(ld(f'y{y}_{k}')) for y in range(Y0,Y1+1)) for k in('n','f','net'));n_[n_==0]=np.nan
g,gs,ns=(ld(f'{k}{Y0}') for k in('g','gs','ns'));SC={'셋 다 (최종)':mix(n_,f_,t_),'신경망 없이':clean(Z(n_)+Z(f_)),'신경망·현물 없이':clean(Z(n_)+Z(g)),'수급 LightGBM 하나 (현물 없이)':clean(g),'신경망·현물·2시간 안 지표 없이':clean(Z(ns)+Z(gs))}
print('==',Y0,'~',Y1)
for a,z in SC.items():
    for K in(1,4):
        for t,k in(('지정가',{}),('시장가',dict(emode=0))):go(f'{a} {K}시간 · {t}',z,y0=Y0,y1=Y1,K=K,**k)
    go(f'{a} 1시간 · 시장가 비용 2배',z,y0=Y0,y1=Y1,emode=0,**TWICE)
    go(f'{a} 1시간 · 지정가 eps 0.1%',z,y0=Y0,y1=Y1,eps=1e-3)
