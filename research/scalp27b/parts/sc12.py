# Marks every signal of the deep study by whether Binance had the same coin in the 24 hours before (a candidate by name whose hourly close is within 10 % of a
# power of ten of the signal's price at that hour), then runs deep/bnsplit.mjs, where the question is written down. Public data only, no keys, no orders.
import os,subprocess,json,gzip,glob,numpy as np
R=os.environ['GITHUB_REPOSITORY'];D='/home/runner/p';H=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for r,n in((open(H+'/deep/sig.txt').read().strip(),'signals'),('52977312231','kept_sym'),('53256403644','kept_sc1_A_full')):subprocess.run(['gh','run','download',r,'-R',R,'-n',n,'-D',f'{D}/'+n.replace('kept_','')],check=True)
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
EP0=1601510400;z=np.load(D+'/sc1_A_full/sc1_measures.npz');ix=list(z['feat']).index('tk24h');g=np.isfinite(z['A'][:,ix]);E=z['e'].astype(np.int64);KK=z['k'];nm=[str(s).replace('_','') for s in z['names']];I={nm[k]:i for k,i in ((k,np.flatnonzero(KK==k)) for k in range(len(nm)))};n=a=0;q=[0,0]
for w in W:
    i=I.get(w['symbol'])
    if i is None or not len(i):continue
    e=(w['entryAt']//1000-1601510400)//300-1;u=E[i];p=min(np.searchsorted(u,e),len(u)-1)
    if abs(int(u[p])-e)>288:continue
    n+=1;v=out[w['symbol']+str(w['entryAt'])];a+=v==g[i[p]];q[v]+=v!=g[i[p]]
# Correction, 2027-01-02, after the first two looks: the mark above compares Binance's price of the hours before with the price after the sudden move, so a coin that had
# just moved by more than 10 % was taken for one without data, and with it the worst shorts. The mark used now does not see the move: that of the score study (the twin is
# found from the whole history of both prices) at the coin's last row at or before the signal, at most 30 days old, else its next row, else a name with traded money.
def money(w):
    h=(w['entryAt']//1000-T0)//3600;return int(any(x is not None and np.nansum(x[max(h-24,0):h,1])>0 for x in map(close,c.get(w['symbol'],[]))))
new={};src=[0,0,0];mv=[];
for w in W:
    i=I.get(w['symbol']);e=(w['entryAt']//1000-EP0)//300-1;K=w['symbol']+str(w['entryAt'])
    if i is not None and len(i):
        u=E[i];p=np.searchsorted(u,e,'right')-1
        if p>=0 and e-u[p]<=8640:new[K]=int(g[i[p]]);src[0]+=1;continue
        p+=1
        if p<len(u) and u[p]-e<=8640:new[K]=int(g[i[p]]);src[1]+=1;continue
    new[K]=money(w);src[2]+=1
for w in W:K=w['symbol']+str(w['entryAt']);mv.append((abs(w['movePct']),out[K],new[K]))
mv=np.array(mv)
for lo,hi in((0,5),(5,10),(10,20),(20,999)):q=mv[(mv[:,0]>=lo)&(mv[:,0]<hi)];print(f'== 급변 {lo}~{hi}%: {len(q)}건, 있음 예전 표시 {100*q[:,1].mean():.0f}% 새 표시 {100*q[:,2].mean():.0f}%, 예전엔 없음인데 새로 있음 {100*((q[:,1]==0)&(q[:,2]==1)).mean():.1f}%')
print('== 새 표시: 앞 줄에서',src[0],'뒤 줄에서',src[1],'이름으로',src[2]);json.dump(new,open(D+'/signals/bn.json','w'))
print(f'== 표시 {len(out)}개, 있음 {100*np.mean(list(out.values())):.1f}% | 점수 연구의 표시와 견줄 수 있는 {n}개 가운데 같은 것 {100*a/max(n,1):.1f}% (여기만 없음 {q[0]}, 여기만 있음 {q[1]})',flush=True)
for b in os.environ.get('BNS','bnsplit').split():subprocess.run(['node','--max-old-space-size=12000',H+'/deep/'+b+'.mjs',D+'/signals'],check=True)
