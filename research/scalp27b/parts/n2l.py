# The Gate.io half of the ledger's feed (node/gate_rank_feed.mjs) on the real public addresses, against the study: who is among the 150, the turnover and the 96 figures at the last hour the study
# has, read and made by Node as the server would. Twice, from what the coins were eleven days before (carried on by the 5m candles) and 36 days before (carried on by the hourly ones as well).
# Then what the order books give right now for the ledger's size, a quarter of it and four times of it. Public reads only, no key
import os,sys,json,subprocess
import numpy as np,pandas as pd
from sim import W,S,NM,J,H0,NH,TOP
HERE=os.path.dirname(os.path.abspath(__file__));OUT=W+'/node';os.makedirs(OUT,exist_ok=True);N=json.load(open(W+'/names.json'));X=np.load(W+'/X.npy',mmap_mode='r')[NH-H0];V=np.load(W+'/V7.npy',mmap_mode='r')[NH-H0];j=J[NH-H0];AT=[NH-264,NH-864]
def state(s,h0,at):
    H=np.load(f'{W}/h/{s}.npy',mmap_mode='r')[:at-h0];lc=pd.Series(np.log(H[:,3]));return [float(H[:,1].max())]+[float(lc.ewm(span=v,adjust=False).mean().values[-1]) for v in(12,48,200,800)]
for at in AT:json.dump(dict(at=int(at),coins={NM[i]:[int(h0),float(np.load(f'{W}/d/{s}.npy',mmap_mode='r')[0,0])]+state(s,h0,at) for i,(s,h0,h1) in enumerate(S) if h1>=NH-24 and h0<at}),open(f'{OUT}/starts_{at}.json','w'))
subprocess.run(['node',HERE+'/../node/live.mjs',OUT,str(NH)]+[str(a) for a in AT],check=True)
study={NM[s]:k for k,s in enumerate(j) if s>=0};sd=np.nanstd(X[:len(study)],0)+1e-9
for at in AT:
    L=json.load(open(f'{OUT}/live_{at}.json'));live={x['name']:x for x in L};both=[a for a in study if a in live];print(f'== 출발 {at}: 연구의 자리 {len(study)}, 서버 코드의 자리 {len(live)}, 둘 다 {len(both)} | 연구에만 {[a for a in study if a not in live][:12]} | 서버에만 {[a for a in live if a not in study][:12]}')
    dv=np.array([abs(live[a]['turnover']/float(V[study[a]])-1) for a in both]);A=np.array([[np.nan if v is None else v for v in live[a]['price']] for a in both],np.float64);B_=np.array([X[study[a]] for a in both],np.float64);d=np.abs(A-B_)/sd;nanx=np.isnan(A)!=np.isnan(B_);bad=(np.nan_to_num(d)>1e-3)|nanx
    print(f'   거래대금 차이: 가운데 {np.median(dv):.1e}, 가장 큰 것 {dv.max():.1e} | 숫자 {bad.size}칸 가운데 표준편차의 0.1% 넘게 다른 것 {int(bad.sum())}, 1% 넘게 {int(((np.nan_to_num(d)>1e-2)|nanx).sum())}, 빈칸이 다른 것 {int(nanx.sum())} | 다른 칸이 있는 코인 {int(bad.any(1).sum())}')
    print('   많이 다른 숫자:',', '.join(f'{N[i]} {int(bad[:,i].sum())}개 (최대 {np.nanmax(d[:,i]):.2g})' for i in np.argsort(-bad.sum(0))[:12] if bad[:,i].any()));print('   많이 다른 코인:',', '.join(f'{both[i]} {int(bad[i].sum())}칸' for i in np.argsort(-bad.sum(1))[:10] if bad[i].any()),flush=True)
