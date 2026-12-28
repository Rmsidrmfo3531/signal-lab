# Q3 again with the scores already learnt (run named in more.txt): the same scores with the added coins taken out (the line of q3.py with that name used the wrong table),
# and the four-hour round with the added coins
from common import *
import glob
SETS=json.load(open(os.environ['SRC']+'/sets.json'));OLD=set(SETS['A']);new=np.array([a not in OLD for a in nm]+[False]);k3=lambda n:fit(np.load(f'{W}/kept3/{n}.npz')['p']);DC=hour(2026,12)
for y in(2025,2026):
    q=mix(k3(f'y{y}_n'),k3(f'y{y}_f'),k3(f'y{y}_net'));z=q.copy();z[new[J]]=np.nan;b=min(hour(y+1),DC);print('==',y,'지워진 점수 칸',int((np.isfinite(q)&~np.isfinite(z)).sum()))
    for t,x in(('새 코인 포함',q),('같은 점수에서 새 코인만 뺌',z)):
        for e,k in(('1시간 · 지정가',{}),('1시간 · 시장가',dict(emode=0)),('4시간 · 시장가',dict(K=4,emode=0)),('4시간 · 시장가 비용 2배',dict(K=4,emode=0,**TWICE))):
            R=runk(x,ATR,None,a=hour(y),b=b,**{**RULE,**k});line(f'{t} · {e}',R)
            if t=='새 코인 포함':T=R['T'];m=new[T['s']];print(f"      새 코인에서 {int(m.sum()/R['c'])}건 {100*T['r'][m].sum():+.1f}% 건당 {1e4*T['r'][m].sum()/max(T['w'][m].sum(),1e-9):+.0f}bp, 나머지 건당 {1e4*T['r'][~m].sum()/T['w'][~m].sum():+.0f}bp")
