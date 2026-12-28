# Gate's and Binance's traded money by day, for the coins with the most of it: is the higher share of Gate in December real, or is something missing on one side?
import os,json,subprocess,numpy as np
D='/home/runner/p';R=os.environ['GITHUB_REPOSITORY'];src=open(os.path.dirname(os.path.abspath(__file__))+'/src.txt').read().split()
for r,n,d in((src[0],'bars',D),(src[1],'sym',D+'/sym')):subprocess.run(['gh','run','download',r,'-R',R,'-n',n,'-D',d],check=True)
C=json.load(open(D+'/sym/cand.json'));H1=52464;H0=H1-86*24;T=H0*12;out=[]
for g,ss in C.items():
    f=f'{D}/c/{g}.npz'
    if not os.path.exists(f) or not ss:continue
    z=np.load(f);t=z['t'].astype(int);x=z['x'];m=t>=T
    if not m.any():continue
    v=np.zeros((H1-H0)*12);p=np.full((H1-H0)*12,np.nan);k=t[m]-T;ok=k<len(v);v[k[ok]]=x[m][ok,4];p[k[ok]]=x[m][ok,3];g24=v.reshape(-1,288).sum(1);s=f'{D}/sym/{ss[0]}.npz'
    if not os.path.exists(s):continue
    b=np.load(s)['x'][H0:H1];q=b[:,1];hrs=np.isfinite(b[:,0]).reshape(-1,24).sum(1);b24=np.nan_to_num(q).reshape(-1,24).sum(1);sq=np.nan_to_num(b[:,14]).reshape(-1,24).sum(1);out.append((g,ss[0],g24,b24,hrs,sq))
G=np.array([o[2] for o in out]);B=np.array([o[3] for o in out]);HR=np.array([o[4] for o in out]);SQ=np.array([o[5] for o in out]);print('coins',len(out),'days',G.shape[1]);top=np.argsort(-G[:,-40:].sum(1))[:100];day=lambda i:str(np.datetime64('2021-01-01')+(H0//24+i))[5:]
print('day | Gate sum of the 100 (M$) | Binance futures sum | spot sum | middle log share | coins with all 24 hours at Binance')
for i in range(G.shape[1]):
    g,b=G[top,i],B[top,i];ok=(g>0)&(b>0);print(day(i),f'{g.sum()/1e6:9.0f} {b.sum()/1e6:9.0f} {SQ[top,i].sum()/1e6:9.0f} {np.median(np.log(g[ok]/b[ok])):+.2f}  {int((HR[top,i]==24).sum())}/{int((HR[top,i]>0).sum())}')
for n in('BTC_USDT','ETH_USDT','SOL_USDT','ONDO_USDT','GALA_USDT','PEPE_USDT'):
    o=next(o for o in out if o[0]==n);w=lambda a:[round(a[k:k+7].sum()/7e6,1) for k in range(len(a)%7,len(a),7)];print(n,'Gate M$/day by week',w(o[2]),'Binance',w(o[3]))
