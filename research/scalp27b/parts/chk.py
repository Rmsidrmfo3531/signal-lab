# is December's data as whole as November's? every measure: the share of empty seats and the middle value of its ranks' spread, November against December, and the seats day by day
from common import *
n1=json.load(open(W+'/names.json'));n2=json.load(open(W+'/names2.json'));Q=np.load(W+'/Q.npy',mmap_mode='r');Q2=np.load(W+'/Q2.npy',mmap_mode='r');X=np.load(W+'/X.npy',mmap_mode='r');X2=np.load(W+'/X2.npy',mmap_mode='r');h=H0+np.arange(len(J));D=51840;nov=np.flatnonzero((h>=D-30*24)&(h<D));dec=np.flatnonzero(h>=D);print('시간',len(nov),len(dec),'값',len(n1),len(n2),Q.shape,Q2.shape)
def empty(A,w):x=np.array(A[w][:,:100]);j=J[w][:,:100]>=0;x=x if x.dtype.kind=='f' else np.where(x==255,np.nan,x.astype(np.float32));return 100*(~np.isfinite(x))[j].mean(0)
for t,A,n in(('Gate 값',X,n1),('바이낸스 값',X2,n2)):
    a,b=empty(A,nov),empty(A,dec);o=np.argsort(-np.abs(b-a));print(t,'빈칸 % 11월 평균',round(float(a.mean()),2),'12월 평균',round(float(b.mean()),2),'| 차이가 큰 것',[(n[i],round(float(a[i]),1),round(float(b[i]),1)) for i in o[:12]])
i=[n2.index(k) for k in n2];e=lambda w:100*(~np.isfinite(np.array(X2[w][:,:100])))[J[w][:,:100]>=0].mean(0)
print('12월 날마다: 채워진 자리(상위 100), 바이낸스 값이 있는 자리 %');k=n2.index('tb24')
for d in range(26):w=dec[d*24:(d+1)*24];j=J[w][:,:100]>=0;print(f'  12-{d+1:02d} {j.sum(1).mean():5.1f} {100*np.isfinite(np.array(X2[w][:,:100,k]))[j].mean():5.1f}',end='' if (d+1)%4 else '\n')
print();r=lambda A,w:(lambda x,j:[float(np.nanmedian(np.where(np.isfinite(x[:,:,q]),x[:,:,q],np.nan)[j])) for q in range(x.shape[2])])(np.array(A[w][:,:100]),J[w][:,:100]>=0)
for t,A,n in(('Gate 값',X,n1),('바이낸스 값',X2,n2)):
    # how far December's middle value lies from the middles of the eleven months before, in units of their spread
    m=np.array([r(A,np.flatnonzero((h>=D-(q+1)*720)&(h<D-q*720))[::6]) for q in range(11)]);x=np.array(r(A,dec[::6]));z=(x-m.mean(0))/(m.std(0)+1e-9);o=np.argsort(-np.abs(z));print(t,'가운데 값이 지난 11달과 가장 다른 것 (표준편차 단위)',[(n[i],round(float(z[i]),1)) for i in o[:12]])
last=J[-1];print('12-26 24시의 상위 40',' '.join(nm[s][:-5] for s in last[:40] if s>=0));print('상위 100 가운데 12월에 처음 거래된 코인',sorted({nm[s][:-5] for s in np.unique(J[dec][:,:100]) if s>=0 and S[s][1]>=D}))
