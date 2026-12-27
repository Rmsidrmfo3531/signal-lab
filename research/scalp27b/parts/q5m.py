# Q5, first half: the Binance twin of each coin is found with what was known at that hour (prep2.py roll / name), the scores that use it learnt again
import sys,subprocess,os
y=int(sys.argv[1]);how=os.environ.get('TWINS','?')
for k in('f','net'):subprocess.run([sys.executable,'-u','year.py',k,str(y)],check=True,cwd=os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../scalp27'))
from common import *
H2=NH if y<2026 else hour(2026,12);kept=lambda k:fit(np.load(f'{W}/kept/y{y}_{k}.npz')['p']);n_=kept('n');f0,t0_=kept('f'),kept('net');f1,t1_=ld(f'y{y}_f'),ld(f'y{y}_net');w=(H0+np.arange(len(J))>=hour(y))&(H0+np.arange(len(J))<min(hour(y+1),H2))
for t,a,b in(('수급',f0,f1),('신경망',t0_,t1_)):m=np.isfinite(a[w])&np.isfinite(b[w]);print('처음 점수와의 상관',t,round(float(np.corrcoef(a[w][m],b[w][m])[0,1]),4))
print('==',y,'짝 찾는 법:',how)
for t,q in(('처음 (전 기간 상관)',mix(n_,f0,t0_)),(f'그때까지 아는 것만 ({how})',mix(n_,f1,t1_))):
    for e,k in(('지정가',{}),('시장가',dict(emode=0)),('지정가 eps 0.1%',dict(eps=1e-3)),('시장가 비용 2배',dict(emode=0,**TWICE))):R=runk(q,ATR,None,a=hour(y),b=min(hour(y+1),H2),**{**RULE,**k});line(f'{t} · {e}',R)
# the noise of learning again: the same data with other dice gave +259/+328 for 2025 and +396/+386 for 2026
if y==2026:
    # December: the kept scores end in November
    q=mix(ld(f'y{y}_n') if os.path.exists(f'{W}/p/y{y}_n.npz') else n_,f1,t1_)
