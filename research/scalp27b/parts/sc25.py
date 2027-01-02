# Score scalp, twenty-fourth question of the room, asked 2027-01-02 right after the twenty-third (sc24.py). There: among coins with Binance data and 365 days or more the score orders the next 24 hours
# as well as among young ones (rank correlation +0.07, every year), yet the 12 highest earn no more than the mean of the group (2026: -4 bp a day). A rank can be right for a dull reason: restless
# coins fall more often than they rise, and now and then one doubles. Is the order of the score more than the order of restlessness? Written down before any result of it.
#   group   : old = data and 365 days or more, among the 100 most traded, 20 at least; hours 2, 6, 10 .. UTC; seeds and marks as before
#   part    : rank correlation of score and return after the ranks of the controls are taken out of both by least squares at each hour. Controls: (i) ATR alone   (ii) ATR, return of 24 h and of 168 h,
#             funding of 24 h, money of 24 h
#   JUDGED  : C "more than restlessness": with (i), 24 h, all three seeds and both marks: each of 2022-2026 above 0, 28-day blocks 5 % point above 0, 2026-12-01~26 above 0
#             B2 "a quick measure", seed 0, both marks: the part with (i) at 4 h. One-sided 2 % t test on weekly sums (3 % was too loose in sc24: 13-14 % false calls in three looks): with half the past mean
#             "gain" after 56 days in half of the futures or more, with mean 0 "gain" at any of 56, 112, 182 days in 10 % or fewer
#   shown   : the order by low ATR alone; the part with (ii); money in 24 h of the 12 highest and 12 lowest with equal dollars and with dollars in proportion to 1/ATR, against the group's mean
#             weighted the same way, before costs
#   guess before the run: low ATR alone gives about half the score's order; C passes; B2 passes; 1/ATR dollars do not rescue the longs
# Seen data, explanation only: no book follows from a pass. Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import sc24
from sc24 import *
sc24.TQ.clear();sc24.TQ.update({8:2.5168,16:2.2485,26:2.1666})
rk=lambda x:rankdata(x)-(len(x)+1)/2
def cor(u,v):e=(u*u).sum()*(v*v).sum();return (u*v).sum()/e**.5 if e>1e-9 else np.nan
def look(z,m,y,f,CT,a,b,k=12):
    hs=np.arange(a,min(b,H0+len(J)));hs=hs[hs%4==2];D=(b-a)//24;R=np.full((D,6,8),np.nan)
    for h in hs:
        i=h-H0;d=(h-a)//24
        if d>=D:continue
        ok=m[i,:100]&np.isfinite(z[i,:100])&np.isfinite(y[i,:100])&np.isfinite(CT[0][i,:100])&(CT[0][i,:100]>0);q=np.flatnonzero(ok)
        if len(q)<20:continue
        s=z[i,q];r=np.clip(y[i,q],-.8,2.);u=rk(s);v=rk(r);c=[rk(np.where(np.isfinite(x[i,q]),x[i,q],np.nanmedian(x[i,q]) if np.isfinite(x[i,q]).any() else 0)) for x in CT];o=[cor(u,v),cor(-c[0],v)]
        for w in(c[:1],c):M=np.stack(w,1);o.append(cor(u-M@np.linalg.lstsq(M,u,rcond=None)[0],v-M@np.linalg.lstsq(M,v,rcond=None)[0]))
        g=r-f[i,q];p=np.argsort(s);at=1/CT[0][i,q];e=np.ones(len(q));mw=lambda j,w:(g[j]*w[j]).sum()/w[j].sum()
        for w in(e,at):o+=[mw(p[-k:],w)-mw(p,w),mw(p,w)-mw(p[:k],w)]
        R[d,(h-a)%24//4]=o
    return np.nanmean(R,1)
def main():
    Ya=np.load(W+'/Y.npy',mmap_mode='r');m=has&(age>=365);CT=[ATR]+[ft(n) for n in('r24','r168','f24','lvol')];yd=YR[A+24*np.arange((B-A)//24)];C=[];NMS=('점수','낮은 흔들림만','점수에서 흔들림 뺌','점수에서 다섯 가지 뺌');PN=('같은 금액 위12 롱','같은 금액 아래12 숏','흔들림 반비례 위12 롱','흔들림 반비례 아래12 숏')
    for h in(24,4):
        y=np.array(Ya[:,:,HZ.index(h),0],np.float32);f=np.array(Ya[:,:,HZ.index(h),1],np.float32)
        for s in SD:
            R=look(G[s],m,y,f,CT,A,B);E=look(DEC[s],m,y,f,CT,B,D1);say(f'  {h}시간 난수 {s}')
            for j,n in enumerate(NMS):
                x=R[:,j];ys={v:float(np.nanmean(x[yd==v])) for v in range(2022,2027)};b5=blocks(x);de=float(np.nanmean(E[:,j]));say(f'    {n}: {np.nanmean(x):+.3f} 5% {b5:+.3f} | '+' '.join(f'{v}:{q:+.3f}' for v,q in ys.items())+f' | 12월 {de:+.3f} | 하루 흔들림 {np.nanstd(x):.3f}')
                if h==24 and j==2:C.append([all(q>0 for q in ys.values()),b5>0,de>0])
            if h==24:
                for j,n in enumerate(PN):x=R[:,4+j];say(f'    {n} bp/24시간 '+' '.join(f'{v}:{1e4*np.nanmean(x[yd==v]):+.0f}' for v in range(2022,2027))+f' 12월:{1e4*np.nanmean(E[:,4+j]):+.0f}')
            if h==4 and s==0:
                x=R[:,2];mu=float(np.nanmean(x));r={t:power(x,q) for t,q in(('0',0.),('절반',mu/2),('그대로',mu))}
                for t,q in r.items():say(f'      진짜 {t}: 56/112/182일에 "있다" {q[0]:.0f}/{q[1]:.0f}/{q[2]:.0f}%, 한 번이라도 {q[3]:.0f}%')
                b_=r['절반'][0]>=50 and r['0'][3]<=10;say('DAY 흔들림 뺀 순서 4시간',b64(x));say('DEC 흔들림 뺀 순서 4시간',b64(E[:,2]))
    say('판정',HOW,'C',C,'통과' if all(map(all,C)) else '탈락','| B2','통과' if b_ else '탈락')
if __name__=='__main__':main()
