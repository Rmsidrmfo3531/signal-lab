# the separately written calculator (slow.py) on the four-hour round with market orders, for the final score and the lightest model, in hard months
from common import *
from slow import same
def J5(k):
    o=ld(f'{k}2022')
    for y in(2025,2026):x=ld(f'{k}{y}');o=np.where(np.isfinite(o),o,x)
    return o
n_,f_,t_=parts();SC={'가 (셋 다)':mix(n_,f_,t_),'라 (LightGBM 한 벌)':clean(J5('g'))};K4={**RULE,'K':4,'emode':0}
for y,m in((2023,5),(2024,8),(2025,4),(2025,10),(2026,6)):
    a=hour(y,m)
    for t,z in SC.items():
        for u,k in(('시장가',{}),('시장가, 익절 없음, 비용 2배',dict(tp=0,**TWICE))):
            o=(m+y)%4;print(f'{y}-{m:02d} {t} {u} UTC {o}시부터:',same(z,ATR,a,a+720,off=o,**{**K4,**k}),flush=True)
