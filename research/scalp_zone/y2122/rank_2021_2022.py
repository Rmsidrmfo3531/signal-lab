# 2021~2022년 매 6시간 거래대금(직전 24시간) 순위. 상장 폐지 코인 포함(로컬 4시간봉 자료).
import gzip,csv,numpy as np,json,datetime as dt
D='/home/claude/signal-lab-reports/scalp-gate/slow-study/';m=json.load(open(D+'gate_4h_metadata.json'))
B=14400000;t0=int(dt.datetime(2021,1,1,tzinfo=dt.timezone.utc).timestamp()*1000);t1=int(dt.datetime(2023,1,1,tzinfo=dt.timezone.utc).timestamp()*1000);n=(t1-t0)//B
V={}
for y in (2021,2022):
    with gzip.open(D+f'gate_4h_{y}.csv.gz','rt') as f:
        r=csv.reader(f);next(r)
        for x in r:
            t=int(x[1]);i=(t-t0)//B
            if 0<=i<n:
                a=V.setdefault(x[0],np.zeros(n));a[i]=float(x[6]) if x[6] else 0
names=sorted(V);A=np.array([V[c] for c in names]);print(len(names),'코인',A.shape)
cum=np.concatenate([np.zeros((len(names),1)),np.cumsum(A,1)],1)
S=6*3600000;slots=np.arange(t0-9*3600000+S*4,t1,S)   # KST 0,6,12,18시 (Neon의 칸과 같음)
rank=np.full((len(slots),len(names)),9999,int)
for k,s in enumerate(slots):
    j=(s-t0)//B            # s 전에 끝난 봉 수
    if j<1:continue
    q=cum[:,j]-cum[:,max(0,j-6)];o=np.argsort(-q,kind='stable');o=o[q[o]>0];rank[k,o]=np.arange(1,len(o)+1)
np.savez_compressed('rank.npz',rank=rank.astype(np.int16),slots=slots,names=np.array(names))
mon=[(dt.datetime.fromtimestamp(s/1000,dt.timezone.utc).year-2021)*12+dt.datetime.fromtimestamp(s/1000,dt.timezone.utc).month-1 for s in slots];mon=np.array(mon)
mask={}
for i,c in enumerate(names):
    w=0
    for q in range(24):
        if (rank[mon==q,i]<=126).any():w|=1<<q
    if w:mask[c]=w
print(len(mask),'코인이 한 번이라도 126위 안','코인·달',sum(bin(w).count('1') for w in mask.values()))
need=0
for c,w in mask.items():
    x=w|(w>>1);need+=bin(x).count('1')+(1 if w&1 else 0)
print('받을 파일(앞 달 포함)',need,'상장 폐지',sum(m['symbols'].get(c,{}).get('delisted',False) for c in mask))
json.dump(mask,open('mask.json','w'));print([ (c,hex(mask[c])) for c in list(mask)[:6]])
per=[int((rank[mon==q]<=120).any(0).sum()) for q in range(24)];print('달별 120위 안 코인 수',per)
