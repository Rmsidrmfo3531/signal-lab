# the same rule learnt again with other dice: how much of a year's result is luck (nothing is chosen here)
import sys,subprocess,os
from sim import *
y=int(sys.argv[1]);os.environ['SEED0']=sys.argv[2]
subprocess.run([sys.executable,'-m','pip','install','-q','torch','--index-url','https://download.pytorch.org/whl/cpu'],check=True)
for k in('n','f','net'):subprocess.run([sys.executable,'-u','year.py',k,str(y)],check=True)
X=np.load(W+'/X.npy',mmap_mode='r');ATR=np.array(X[:,:,0]);ld=lambda n:np.load(f'{W}/p/{n}.npz')['p'];Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
nm=np.array([a.split('.')[0] for a in NM]);out_=np.array([a in('XBR_USDT','XTI_USDT','RDDTON_USDT') for a in nm]+[False]);q=Z(ld(f'y{y}_n'))+Z(ld(f'y{y}_f'))+.5*Z(ld(f'y{y}_net'));q[out_[J]]=np.nan;RULE=dict(K=1,N=12,in_=24,out=45,emode=2,elim=.5,etime=12,tp=.1,stop=.3,ref=1)
print('== 다시 배움',y,sys.argv[2])
for t,k in(('다',{}),('시장가',dict(emode=0)),('시장가+비용 2배',dict(emode=0,slip=2,fee=10,mfee=4)),('비용 2배',dict(slip=2,fee=10,mfee=4)),('0.1% 지나가야',dict(eps=1e-3)),('15분 늦게',dict(delay=3))):show(t,runk(q,ATR,None,y,y,**{**RULE,**k}))
