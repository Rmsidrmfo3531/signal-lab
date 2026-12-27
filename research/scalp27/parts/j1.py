import numpy as np,os,json,collections,requests,gzip,io,pandas as pd
W=os.environ['DATA'];S=json.load(open(W+'/segs.json'));D=lambda i:str(np.datetime64('2021-01-01T00:00')+np.timedelta64(int(i)*5,'m'))
c=collections.OrderedDict()
for s,h0,h1 in S:
    d=np.load(f'{W}/d/{s}.npy',mmap_mode='r');lc=np.log(np.asarray(d[:,3],np.float64));o=np.log(np.asarray(d[:,0],np.float64));r=np.r_[0,np.diff(lc)];q=np.flatnonzero(np.abs(r)>.7)
    if len(q):c[s]=(len(q),D(h0*12+q[0]),D(h0*12+q[-1]),[(D(h0*12+a)[2:],round(float(np.exp(r[a])),3),round(float(np.exp(o[a]-lc[a-1])),3) if a else 0,round(float(d[max(a-12,0):a+12,4].sum())/1e3)) for a in q[:6]])
for s,z in sorted(c.items(),key=lambda x:-x[1][0]):print(s,z)
# is one time given twice in the archive?
G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/futures_usdt/'
for k in('candlesticks_5m/202608/4_USDT-202608','candlesticks_4h/202608/4_USDT-202608','candlesticks_1h/202608/4_USDT-202608'):
    r=requests.get(G+k+'.csv.gz');print(k,r.status_code)
    if r.status_code==200:x=pd.read_csv(io.BytesIO(gzip.decompress(r.content)),header=None);print(len(x),x[0].nunique(),x.head(12).values.tolist())
