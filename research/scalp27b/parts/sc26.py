# Score scalp, twenty-fifth question of the room, asked 2027-01-02 16:55 by another reader of the twenty-fourth (sc25.py): there the MONEY was counted for the coins picked by the raw score, not by what
# is left of it after restlessness (ATR) is taken out. Does the rest pick coins that earn? Written down before any result of it.
#   group   : as sc25: Binance data and 365 days or more, among the 100 most traded, 20 at least; hours 2, 6, 10 .. UTC; three seeds, both marks
#   rest    : rank of the score less its least-squares part on the rank of ATR, at each hour. 12 highest bought, 12 lowest sold, equal dollars, 24 h (4 h shown), against the group's mean, funding, before costs
#   JUDGED D: both legs above 35 bp (a round trip at the market) in each of 2022-2026 on all seeds and marks: a rule is worth a test. Only the mean of the two legs above it: as a pair only. Else: closed
#   shown   : mean, median, mean without the worst 1 % of the coin-trades, share of winners; December; correlation of the picks' ATR rank
#   check   : the raw score's money comes back as sc25 printed it
#   guess before the run: fails; shorts +5..20 bp, longs of 2025-26 0..+10 bp
# Seen data, explanation only. Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sc25 import *
def money(z,m,y,f,a,b,k=12):
    hs=np.arange(a,min(b,H0+len(J)));hs=hs[hs%4==2];D=(b-a)//24;R=np.full((D,6,4),np.nan);X=[[],[],[],[]];V=[[],[],[],[]];AR=[[],[],[],[]]
    for h in hs:
        i=h-H0;d=(h-a)//24
        if d>=D:continue
        q=np.flatnonzero(m[i,:100]&np.isfinite(z[i,:100])&np.isfinite(y[i,:100])&np.isfinite(ATR[i,:100])&(ATR[i,:100]>0))
        if len(q)<20:continue
        s=z[i,q];g=np.clip(y[i,q],-.8,2.)-f[i,q];u=rk(s);c=rk(ATR[i,q]);e=u-c*(u*c).sum()/(c*c).sum();o=[];n=len(q)
        for j,w in enumerate((s,e)):
            p=np.argsort(w,kind='stable') if j else np.argsort(w)
            for l,(t,sg) in enumerate(((p[-k:],1),(p[:k],-1))):
                r=sg*(g[t]-g.mean());o.append(r.mean());X[2*j+l].append(r);V[2*j+l].append(np.full(len(t),YR[h]));AR[2*j+l].append(((c[t]+(n-1)/2)/(n-1)).mean())
        R[d,(h-a)%24//4]=o
    return np.nanmean(R,1),[np.concatenate(x) if x else np.zeros(0) for x in X],[np.concatenate(x) if x else np.zeros(0) for x in V],[float(np.mean(x)) if x else np.nan for x in AR]
def main():
    Ya=np.load(W+'/Y.npy',mmap_mode='r');m=has&(age>=365);yd=YR[A+24*np.arange((B-A)//24)];P=('원점수 위12 롱','원점수 아래12 숏','나머지 위12 롱','나머지 아래12 숏');D=[];D2=[]
    for h in(24,4):
        y=np.array(Ya[:,:,HZ.index(h),0],np.float32);f=np.array(Ya[:,:,HZ.index(h),1],np.float32)
        for s in SD:
            R,X,V,Q=money(G[s],m,y,f,A,B);E,XD,_,_=money(DEC[s],m,y,f,B,D1);say(f'  {h}시간 난수 {s}');Ys={}
            for j,n in enumerate(P):
                x=R[:,j];ys=[1e4*float(np.nanmean(x[yd==v])) for v in range(2022,2027)];Ys[j]=ys;r=X[j];cut=np.sort(r)[int(len(r)*.01):];say(f'    {n} bp: '+' '.join(f'{v}:{q:+.0f}' for v,q in zip(range(2022,2027),ys))+f' 12월:{1e4*np.nanmean(E[:,j]):+.0f} | 모두 {1e4*np.nanmean(x):+.1f} 5% {1e4*blocks(x):+.1f} | 건별 평균 {1e4*r.mean():+.0f} 중앙 {1e4*np.median(r):+.0f} 나쁜1% 빼고 {1e4*cut.mean():+.0f} 이긴 {100*(r>0).mean():.0f}% | 중앙 해마다 '+' '.join(f'{1e4*np.median(r[V[j]==v]):+.0f}' for v in range(2022,2027))+f' | ATR 순위 {Q[j]:.2f}')
            if h==24:D.append(min(Ys[2]+Ys[3])>35);D2.append(min((a+b)/2 for a,b in zip(Ys[2],Ys[3]))>35)
    say('판정',HOW,'D 두 쪽',D,'짝',D2)
if __name__=='__main__':main()
