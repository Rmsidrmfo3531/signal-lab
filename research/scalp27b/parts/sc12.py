# Marks every signal of the deep study by whether Binance had the same coin in the 24 hours before (a candidate by name whose hourly close is within 10 % of a
# power of ten of the signal's price at that hour), then runs deep/bnsplit.mjs, where the question is written down. Public data only, no keys, no orders.
import os,subprocess,json,gzip,glob,numpy as np
R=os.environ['GITHUB_REPOSITORY'];D='/home/runner/p';H=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for r,n in((open(H+'/deep/sig.txt').read().strip(),'signals'),('52188283118','sym'),('53065510019','sc1_A_full')):subprocess.run(['gh','run','download',r,'-R',R,'-n',n,'-D',f'{D}/{n}'],check=True)
subprocess.run(f'gunzip {D}/signals/*.gz',shell=True,check=True);T0=1609459200;C=json.load(open(D+'/sym/cand.json'));c={k.replace('_',''):v for k,v in C.items()};X={};out={};chk=[0,0]
def close(s):
    if s not in X:
        f=f'{D}/sym/{s}.npz';X[s]=np.load(f)['x'][:,:2].astype(np.float64) if os.path.exists(f) else None
    return X[s]
W=[json.loads(l) for f in sorted(glob.glob(D+'/signals/sig*.jsonl')) for l in open(f)];W=[w for w in W if 'coin' not in w]
for w in W:
    h=(w['entryAt']//1000-T0)//3600;ok=0
    for s in c.get(w['symbol'],[]):
        x=close(s)
        if x is None:continue
        p=x[max(h-3,0):h,0];p=p[np.isfinite(p)];m=x[max(h-24,0):h,1]
        if len(p) and np.nansum(m)>0:
            r=np.log10(p[-1]/w['entry']);ok|=int(abs(r-round(r))<.0414)
    out[w['symbol']+str(w['entryAt'])]=ok
json.dump(out,open(D+'/signals/bn.json','w'))
z=np.load(D+'/sc1_A_full/sc1_measures.npz');ix=list(z['feat']).index('tk24h');g=np.isfinite(z['A'][:,ix]);E=z['e'].astype(np.int64);KK=z['k'];nm=[str(s).replace('_','') for s in z['names']];I={nm[k]:i for k,i in ((k,np.flatnonzero(KK==k)) for k in range(len(nm)))};n=a=0;q=[0,0]
for w in W:
    i=I.get(w['symbol'])
    if i is None or not len(i):continue
    e=(w['entryAt']//1000-1601510400)//300-1;u=E[i];p=min(np.searchsorted(u,e),len(u)-1)
    if abs(int(u[p])-e)>288:continue
    n+=1;v=out[w['symbol']+str(w['entryAt'])];a+=v==g[i[p]];q[v]+=v!=g[i[p]]
print(f'== 표시 {len(out)}개, 있음 {100*np.mean(list(out.values())):.1f}% | 점수 연구의 표시와 견줄 수 있는 {n}개 가운데 같은 것 {100*a/max(n,1):.1f}% (여기만 없음 {q[0]}, 여기만 있음 {q[1]})',flush=True)
subprocess.run(['node','--max-old-space-size=12000',H+'/deep/'+os.environ.get('BNS','bnsplit')+'.mjs',D+'/signals'],check=True)
