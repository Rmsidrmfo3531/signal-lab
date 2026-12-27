# a small neural net on the standings, to be mixed with the trees
import subprocess,sys;subprocess.run([sys.executable,'-m','pip','install','-q','torch','--index-url','https://download.pytorch.org/whl/cpu'],check=True)
import torch,torch.nn as nn
from learn import *
from sim import *
torch.set_num_threads(os.cpu_count());Zs=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
def inp(w):
    q=[Q[w]]+([Q2[w]] if M2 else []);x=np.concatenate(q,2).astype(np.float32);bad=x==255;x=x/250-.5;x[bad]=0;b=x.reshape(-1,x.shape[2]);k=(np.tile(np.arange(TOP),len(w))/TOP-.5)[:,None].astype(np.float32);return np.concatenate([b,k],1)
w4=rows4();mo=MO[HR];m0=(2022-1970)*12;m1=(2024-1970)*12+12;w4=w4[mo[w4]<m1];XT=inp(w4);print('input',XT.shape,tm(),flush=True);HS=(8,12,24,48);TT=[target(h) for h in HS];y=np.stack([t[w4].reshape(-1) for t,_,_ in TT],1);ok=np.stack([o[w4].reshape(-1) for _,o,_ in TT],1);P=np.full((T,TOP,len(HS)),np.nan,np.float32)
class Net(nn.Module):
    def __init__(s,d):super().__init__();s.f=nn.Sequential(nn.Dropout(.1),nn.Linear(d,192),nn.SiLU(),nn.Dropout(.3),nn.Linear(192,64),nn.SiLU(),nn.Dropout(.2),nn.Linear(64,len(HS)))
    def forward(s,x):return s.f(x)
for a in range(m0,m1,3):
    st_=np.flatnonzero(mo>=a)[0];r=np.flatnonzero(np.repeat(w4<st_-48-48,TOP)&ok.all(1));q=np.flatnonzero((mo>=a)&(mo<a+3));out=0
    for sd in range(3):
        torch.manual_seed(sd);rng=np.random.default_rng(sd);n=Net(XT.shape[1]);o=torch.optim.AdamW(n.parameters(),lr=2e-3,weight_decay=.02);ep=6;B=8192;S=len(r)//B*ep;sch=torch.optim.lr_scheduler.OneCycleLR(o,4e-3,total_steps=S+5)
        for e in range(ep):
            z=rng.permutation(r)
            for u in range(0,len(z)-B+1,B):i=z[u:u+B];l=((n(torch.from_numpy(XT[i]))-torch.from_numpy(y[i]))**2).mean();o.zero_grad();l.backward();o.step();sch.step()
        n.eval()
        with torch.no_grad():out=out+np.concatenate([n(torch.from_numpy(inp(q[u:u+600]))).numpy() for u in range(0,len(q),600)])/3
    for v in range(len(HS)):P[q,:,v]=out[:,v].reshape(-1,TOP)*TT[v][2][q]
    print('quarter',a,len(r),tm(),flush=True)
P[J<=0]=np.nan
for v,h in enumerate(HS):save(f'net{h}',P[:,:,v]);print(f'== 신경망 {h}h |',ic(P[:,:,v],h));show(f'신경망 {h}',runk(P[:,:,v],ATR,K=1))
q=sum(Zs(P[:,:,v]) for v in range(len(HS)));save('netmix',q);print('신경망 섞음',ic(q,12));[show(f'신경망 섞음 {K}h',runk(q,ATR,K=K)) for K in(1,4)]
