import gzip,csv,numpy as np,datetime as dt
D='/home/claude/signal-lab-reports/scalp-gate/slow-study/'
B=14400000;t0=int(dt.datetime(2021,1,1,tzinfo=dt.timezone.utc).timestamp()*1000);t1=int(dt.datetime(2023,1,1,tzinfo=dt.timezone.utc).timestamp()*1000);n=(t1-t0)//B
z=np.load('rank.npz');names=list(z['names']);ix={c:i for i,c in enumerate(names)};A=np.zeros((len(names),n));C=np.full((len(names),n),np.nan)
for y in (2021,2022):
    with gzip.open(D+f'gate_4h_{y}.csv.gz','rt') as f:
        r=csv.reader(f);next(r)
        for x in r:
            i=(int(x[1])-t0)//B
            if 0<=i<n:A[ix[x[0]],i]=float(x[6]) if x[6] else 0;C[ix[x[0]],i]=float(x[5])
cum=np.concatenate([np.zeros((len(names),1)),np.cumsum(A,1)],1);slots=z['slots'];q=np.zeros((len(slots),len(names)),np.float32)
for k,s in enumerate(slots):
    j=(s-t0)//B
    if j>=1:q[k]=cum[:,j]-cum[:,max(0,j-6)]
np.savez_compressed('qv.npz',qv=q)
rank=z['rank'];yr=np.array([dt.datetime.fromtimestamp(s/1000,dt.timezone.utc).strftime('%Y-%m') for s in slots])
for m in ('2021-01','2021-03','2021-05','2021-09','2021-12','2022-03','2022-06','2022-11'):
    k=yr==m;cnt=(q[k]>0).sum(1).mean();v=[np.median([np.sort(q[i])[::-1][p-1] for i in np.where(k)[0]]) for p in (20,50,100,120)]
    print(m,'상장 코인',round(cnt),'거래대금 20·50·100·120위(백만 달러)',[round(x/1e6,2) for x in v])
# BTC와 상위 코인 중앙값의 4시간 급락 때: 상위 120개 중 -8% 넘게 빠진 비율이 큰 봉
R=C[:,1:]/C[:,:-1]-1
top=np.zeros_like(A,bool)
for k,s in enumerate(slots):
    j=(s-t0)//B;top[:,j:j+2]|=((rank[k]>0)&(rank[k]<=120))[:,None]
f=np.array([np.nanmean(R[top[:,i+1],i]<-.08) if top[:,i+1].any() else 0 for i in range(n-1)]);o=np.argsort(-f)[:25]
print('시장 전체가 크게 빠진 4시간봉(상위 120개 중 8% 넘게 빠진 비율)');print([(dt.datetime.fromtimestamp((t0+(i+1)*B)/1000,dt.timezone(dt.timedelta(hours=9))).strftime('%y-%m-%d %H시'),round(100*f[i])) for i in sorted(o)])
