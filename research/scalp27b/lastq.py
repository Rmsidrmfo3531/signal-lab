# the scores of one quarter only, learnt exactly like year.py learns them: python3 lastq.py n|f|net|g MONTH   (MONTH: the quarter's first month, months since 1970)
# g: the lighter one of q4b.py, prices and Binance's futures without its spot market
import os,sys
kind,m0=sys.argv[1],int(sys.argv[2])
if kind=='n':os.environ['NOFLOW']='1'
from learn import *
TREES=int(os.environ.get('TREES',250));Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9);mo=MO[HR];q=np.flatnonzero((mo>=m0)&(mo<m0+3));st_=np.flatnonzero(mo>=m0)[0];nmq=f'q{m0}_{kind}'+(f'_{SD0}' if SD0 else '')
SPOT={'sb4','sb24','sb168','ss24','ss168','ssd'};fi=[i for i,c in enumerate(COL) if kind!='g' or c=='k' or c[2:] not in SPOT];cut=lambda x:x if len(fi)==len(COL) else x[:,fi]
if kind in('n','f','g'):
    tot=0;print(kind,'쓰는 값',len(fi),'/',len(COL),flush=True)
    for h in(4,12,24):
        t,ok,s=target(h);M=big(int(np.flatnonzero(mo<m0)[-1]+1));w=M['w'];o=ok[w].reshape(-1);r=np.flatnonzero(np.repeat(w<st_-h-48,TOP)&o);ds=lgb.Dataset(cut(M['X'][r]),t[w].reshape(-1)[r],params=B0,free_raw_data=True);ds.construct();ms=[lgb.train({**B0,'seed':sd+1+SD0},ds,TREES) for sd in range(2)];p=np.full((T,TOP),np.nan,np.float32)
        for u in range(0,len(q),800):p[q[u:u+800]]=(sum(b.predict(cut(matrix(q[u:u+800])),num_threads=TH) for b in ms)/2).reshape(-1,TOP)*s[q[u:u+800]]
        p[J<=0]=np.nan;tot=tot+Z(p);print(kind,h,len(r),tm(),flush=True)
    save(nmq,tot)
else:
    import torch,torch.nn as nn
    torch.set_num_threads(os.cpu_count())
    def inp(w):
        x=np.concatenate([Q[w]]+([Q2[w]] if M2 else []),2).astype(np.float32);bad=x==255;x=x/250-.5;x[bad]=0;b=x.reshape(-1,x.shape[2]);k=(np.tile(np.arange(TOP),len(w))/TOP-.5)[:,None].astype(np.float32);return np.concatenate([b,k],1)
    w4=rows4();w4=w4[mo[w4]<m0+3];XT=inp(w4);HS=(8,12,24,48);TT=[target(h) for h in HS];Y4=np.stack([t[w4].reshape(-1) for t,_,_ in TT],1);ok=np.stack([o[w4].reshape(-1) for _,o,_ in TT],1);P=np.full((T,TOP,len(HS)),np.nan,np.float32)
    class Net(nn.Module):
        def __init__(s,d):super().__init__();s.f=nn.Sequential(nn.Dropout(.1),nn.Linear(d,192),nn.SiLU(),nn.Dropout(.3),nn.Linear(192,64),nn.SiLU(),nn.Dropout(.2),nn.Linear(64,len(HS)))
        def forward(s,x):return s.f(x)
    r=np.flatnonzero(np.repeat(w4<st_-48-48,TOP)&ok.all(1));out=0
    for sd in range(3):
        torch.manual_seed(sd+SD0);rng=np.random.default_rng(sd+SD0);n=Net(XT.shape[1]);o=torch.optim.AdamW(n.parameters(),lr=2e-3,weight_decay=.02);ep=6;B=8192;S_=len(r)//B*ep;sch=torch.optim.lr_scheduler.OneCycleLR(o,4e-3,total_steps=S_+5)
        for e in range(ep):
            z=rng.permutation(r)
            for u in range(0,len(z)-B+1,B):i=z[u:u+B];l=((n(torch.from_numpy(XT[i]))-torch.from_numpy(Y4[i]))**2).mean();o.zero_grad();l.backward();o.step();sch.step()
        n.eval()
        with torch.no_grad():out=out+np.concatenate([n(torch.from_numpy(inp(q[u:u+600]))).numpy() for u in range(0,len(q),600)])/3
    for v in range(len(HS)):P[q,:,v]=out[:,v].reshape(-1,TOP)*TT[v][2][q]
    P[J<=0]=np.nan;save(nmq,sum(Z(P[:,:,v]) for v in range(len(HS))));print('net',len(r),tm(),flush=True)
