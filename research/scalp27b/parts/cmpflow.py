# the Binance hours the study had against the same hours fetched again: which cells are not the same?
import os,json,numpy as np,collections
W=os.environ['DATA'];COL='c qv n tb prem_o prem_c prem_h prem_l oi oiv tta ttp gla tkr sq stb'.split();M=json.load(open(W+'/b/map.json'));S=W+'/sym';bad=collections.Counter();only=collections.Counter();lost=collections.Counter();ex={};n=0;day=lambda h:str(np.datetime64('2021-01-01T00')+np.timedelta64(int(h),'h'));months=collections.Counter()
for g,(s,q,_) in M.items():
    f=f'{W}/b/{g}.npy';z=f'{S}/{s}.npz'
    if not os.path.exists(f):continue
    if not os.path.exists(z):print('no new file',g,s);continue
    a=np.load(f)[:51840].astype(np.float64);b=np.load(z)['x'][:51840].astype(np.float64);n+=1;fa,fb=np.isfinite(a),np.isfinite(b);d=fa&fb&(np.abs(a-b)>1e-6*np.maximum(np.abs(a),1e-9));o=fb&~fa;l=fa&~fb
    for i,c in enumerate(COL):
        for t,x in((bad,d),(only,o),(lost,l)):
            k=int(x[:,i].sum())
            if k:
                t[c]+=k;w=np.flatnonzero(x[:,i]);ex.setdefault((('다름','새로 생김','없어짐')[[bad,only,lost].index(t)],c),[]).append((g,k,day(w[0]),day(w[-1])))
                for m,v in collections.Counter((str(np.datetime64('2021-01-01T00')+np.timedelta64(int(h),'h'))[:7]) for h in w).items():months[(c,m)]+=v
print('coins',n);print('값이 다른 칸',dict(bad));print('새로 생긴 칸',dict(only));print('없어진 칸',dict(lost))
for k,v in ex.items():v.sort(key=lambda a:-a[1]);print(k,len(v),'코인',v[:6])
print('달마다',months.most_common(30))
