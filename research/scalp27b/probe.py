# probe.txt: the name of one part to run here on files kept by earlier runs; empty: the measure below
import os,sys,runpy
_h=os.path.dirname(os.path.abspath(__file__));_n=open(_h+'/probe.txt').read().strip() if os.path.exists(_h+'/probe.txt') else ''
if _n:sys.path.insert(0,_h+'/parts');runpy.run_path(f'{_h}/parts/{_n}.py',run_name='__main__');sys.exit()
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

ls=lambda a,b:np.log(np.maximum(G[:,a:b].mean(1),1)/np.maximum(B[:,a:b].mean(1),1));n=G.shape[1];d4=n-23;pre=ls(d4-16,d4-2);post=ls(d4+1,d4+9);end=ls(n-7,n);names=np.array([o[0] for o in out]);ok=(G[:,d4-16:d4-2].mean(1)>2e5)&(B[:,d4-16:d4-2].mean(1)>1e5);j=(post-pre)[ok];print('첫날',day(d4),'코인',ok.sum(),'비중이 얼마나 뛰었나(로그) 분위',np.round(np.percentile(j,[1,5,10,25,50,75,90,95,99]),2).tolist());h,e=np.histogram(j,np.arange(-2,5.01,.25));print('막대',[(round(float(a),2),int(b)) for a,b in zip(e,h) if b])
o=np.argsort(-(post-pre)*ok);print('가장 뛴 것',[(names[i],round(float(pre[i]),2),round(float(post[i]),2),round(float(end[i]),2),round(float(G[i,d4-16:d4-2].mean()/1e6),2),round(float(G[i,d4+1:d4+9].mean()/1e6),2)) for i in o[:30]])
g=np.log(np.maximum(G[:,d4+1:d4+9].mean(1),1)/np.maximum(G[:,d4-16:d4-2].mean(1),1))[ok];b=np.log(np.maximum(B[:,d4+1:d4+9].mean(1),1)/np.maximum(B[:,d4-16:d4-2].mean(1),1))[ok];print('Gate 거래대금 변화(로그) 가운데',round(float(np.median(g)),2),'바이낸스',round(float(np.median(b)),2))
for lo,hi in((2e5,1e6),(1e6,3e6),(3e6,1e7),(1e7,1e12)):m=ok&(G[:,d4-16:d4-2].mean(1)>=lo)&(G[:,d4-16:d4-2].mean(1)<hi);print(f'하루 {lo/1e6:.1f}~{hi/1e6:.0f}M$ 이던 코인 {m.sum()}개: 비중 변화 가운데 {np.median((post-pre)[m]):+.2f}')
# the live list: 24 hours of money as Gate itself reports it, against the bars of the last whole day
import requests
t={x['contract']:float(x['volume_24h_quote']) for x in requests.get('https://api.gateio.ws/api/v4/futures/usdt/tickers',timeout=30).json()};c=requests.get('https://api.gateio.ws/api/v4/futures/usdt/contracts',timeout=30).json();mu={x['name']:float(x['quanto_multiplier']) for x in c};I=json.load(open(D+'/info.json'));bad=[(k,I[k][2],mu[k]) for k in I if k in mu and abs(np.log(I[k][2]/mu[k]))>.01];print('계약 크기가 지금 목록과 다른 코인',len(bad),bad[:20]);r=[np.log(t[a]/G[i,-1]) for i,a in enumerate(names) if a in t and t[a]>1e5 and G[i,-1]>1e5];print('지금 24시간 거래대금(거래소 값) ÷ 12-26 봉에서 더한 값, 로그 분위',np.round(np.percentile(r,[5,25,50,75,95]),2).tolist(),len(r))
