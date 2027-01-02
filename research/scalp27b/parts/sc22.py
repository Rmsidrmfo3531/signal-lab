# Score scalp, nineteenth question of the room (proposed 2027-01-02 12:45, mended after Neon's three objections of 12:55). The long/short book earned mostly on coins listed for less than
# a year, and few of those are left among the 100 most traded. Does a book that grows and shrinks with them lose less than simply holding a smaller book all the time?
# Written down before any result of it.
#   s       : of the seats among the 100 most traded that have Binance data at that hour, the share of coins listed for less than 365 days (known before entry)
#   rules   : the 10 % book of sc17 (coins with data only), nothing else changed; only the size of a NEW position, fixed at entry:
#     R1 min(1, s / mean of s over the year before), my proposal. The data start in 2021-01, so before 2022 every coin looks young: the mean starts at 2022-01-01
#     R2 min(1, s / 0.40), Neon's fixed yardstick (his objection: R1 goes back to full size when the share stays low)
#     R3 full size while s >= 0.20, else no new position (Neon)
#     R4 no timing: coins listed for a year or more at half size, younger ones at full size. Nothing is taken out. (Neon: shrinking a mixed book cannot help much)
#   JUDGED  : each rule PASSES only if on all three seeds and both marks (full, name)
#     1-6 the six tests of sc17        7 against the same book at a constant size with the same mean money in the market: daily difference, blocks of 30 days drawn again, 5 % point above 0
#     8 with doubled costs: yearly mean >= largest drawdown, for the average of the four starts AND for the 02 UTC start alone
#   caution : the table by age was seen before; a pass is a find on seen data, no more. In 2026-12 nine seats of ten are a year old or more: R4 would today be little else than today's book at half size
#   shown   : s by half-year; mean size by year; yearly mean / drawdown beside the constant book; R2 with s moved round in time (60 shifts, seed 0): is it the timing or the smaller size?
#   Neon's third point, a description only: shorts of coins with data and a year or more, as many long BTC; results by year, and the daily series (base64, int16, 0.01 %) to lay beside the
#             weak-coin short of research/weak_short.md
#   guess before the run: R1-R3 fail 7 and 8; R4 passes 1-7 and fails 8
# Checks first: size 1 everywhere gives sc17's book again trade by trade, size 0.5 exactly half; sc17's printed numbers come back.
# Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sc17 import *
from sim import _d,_f
import base64
os.makedirs(W+'/p',exist_ok=True);NHJ=len(J);hr=H0+np.arange(NHJ);S0=A-H0
KN16={'full':{0:(164,80),10:(178,59),20:(176,58)},'name':{0:(168.0,82.6),10:(179.2,60.0),20:(186.8,69.7)}}[HOW]
t=has[:,:100];young=(age<365)&has;s=young[:,:100].sum(1)/np.maximum(t.sum(1),1)
def trail(x,k=8760):
    c=np.r_[0,np.cumsum(x)];i=np.arange(len(x))+1;a=np.maximum(np.maximum(i-k,0),S0);return np.where(i>S0,(c[i]-c[np.minimum(a,i-1)])/np.maximum(i-a,1),1.)
def wide(w):return np.repeat(np.asarray(w,np.float32)[:,None],TOP,1)
RW={'R1 지난 1년 평균 대비':wide(np.minimum(1,s/np.maximum(trail(s),1e-9))),'R2 40% 기준':wide(np.minimum(1,s/.4)),'R3 20% 밑이면 멈춤':wide(s>=.2),'R4 1년 넘은 코인 절반':np.where(age>=365,.5,1).astype(np.float32)}
def bw(z,w,a=A,b=B,offs=None,**k):return runk(z,ATR,w,a=a,b=b,offs=offs,**{**RULE,**K4,**k})
def boot30(x,n=10000):
    k=len(x)//30;q=x[:k*30].reshape(k,30).sum(1);r=np.random.default_rng(19);return float(np.percentile(q[r.integers(0,k,(n,k))].sum(1),5))
def by(x):y=YR[A+np.arange(len(x))];return {int(v):float(x[y==v].mean()) for v in np.unique(y)}
def b64(x):return base64.b64encode(np.round(np.clip(x*100,-32000,32000)).astype('<i2').tobytes()).decode()
def main():
    say('== 표시',HOW,'상장 1년 안 코인의 몫 s % (반년마다)');hf=YR[hr]*10+1+(MO[hr]%12>=6);hf=np.where(hr>=B,20270,hf);say('  ',' '.join(f'{int(u)}:{100*s[(hf==u)&(hr>=A)].mean():.0f}' for u in np.unique(hf[hr>=A])))
    for n,w in RW.items():
        if n[:2]!='R4':say('  ',n,'크기',' '.join(f'{int(u)}:{w[(hf==u)&(hr>=A),0].mean():.2f}' for u in np.unique(hf[hr>=A])))
    Z={q:only(G[q],has) for q in SD};ZD={q:only(DEC[q],has) for q in SD};one=np.ones_like(RW['R4 1년 넘은 코인 절반']);BS={};ok=[]
    say('== 검사')
    for q in SD:
        R=BS[q]=bt(Z[q]);R1=bw(Z[q],one);R5=bw(Z[q],one*.5);o=txt(f'16차 장부 난수 {q}',num(R));e=KN16[q]
        ok+=[abs(o['ann']-e[0])<.6 and abs(o['dd']-e[1])<.6,np.array_equal(R['E'],R1['E']) and len(R['T'])==len(R1['T']),np.allclose(R['E']*.5,R5['E'],atol=1e-9) and len(R['T'])==len(R5['T'])]
    say('검사',ok);assert all(ok)
    B2={q:bt(Z[q],**TWICE) for q in SD};B1={q:bt(Z[q],offs=[2]) for q in SD};B21={q:bt(Z[q],offs=[2],**TWICE) for q in SD};V={}
    for n,w in RW.items():
        say('==',n)
        for q in SD:
            R=bw(Z[q],w);o=txt(f'난수 {q}',num(R));R2=bw(Z[q],w,**TWICE);o2=txt('    비용 2배',num(R2));o1=txt('    02시 시작 하나',num(bw(Z[q],w,offs=[2])));o21=txt('    02시 하나, 비용 2배',num(bw(Z[q],w,offs=[2],**TWICE)))
            x=day(R['E']);de=num(bw(ZD[q],w,a=B,b=D1));d0=num(bt(ZD[q],a=B,b=D1));dv=sum(de['y'].values());top=np.sort(x)[:-5].sum();c=R['G'].mean()/BS[q]['G'].mean();df=x-c*day(BS[q]['E']);b0=num(BS[q]);b2=num(B2[q]);b1=num(B1[q]);b21=num(B21[q])
            k=[min(o['y'].values())>0,o['y'][2026]+dv>0,sum(o2['y'].values())>0,boot(x)>0,top>0,o['ann']>=o['dd'] and o1['ann']>=o1['dd'],boot30(df)>0,o2['ann']>=o2['dd'] and o21['ann']>=o21['dd']];V[n,q]=[bool(i) for i in k];r=lambda a:f"{a['ann']/a['dd']:.2f}"
            g=by(R['G']);h=by(BS[q]['G']);say(f"    들고 있던 금액 {c:.3f}배 (",' '.join(f'{v}:{g[v]/h[v]:.2f}' for v in g),f") | 같은 금액의 고정 장부: 한 해 {c*b0['ann']:+.1f} 낙폭 {c*b0['dd']:.1f} ("+' '.join(f'{v} {c*z:+.0f}' for v,z in b0['y'].items())+')')
            say(f"    한 해 ÷ 낙폭, 규칙 / 고정: {r(o)} / {r(b0)}, 비용 2배 {r(o2)} / {r(b2)}, 02시 {r(o1)} / {r(b1)}, 둘 다 {r(o21)} / {r(b21)} | 고정과의 차이 합 {df.sum():+.0f}, 5% {boot30(df):+.0f} | 12월 {dv:+.1f} (고정 크기 1배 {sum(d0['y'].values()):+.1f}) | 기준 1~8",V[n,q])
        say('판정',HOW,n,'통과 (발견)' if all(all(V[n,q]) for q in SD) else '탈락',[sum(V[n,q][i] for q in SD) for i in range(8)])
    if HOW=='full':
        say('== R2의 크기를 시간으로 돌려 놓음 (60번, 난수 0)');w=np.minimum(1,s/.4);m=(hr>=A)&(hr<B);u=w[m];rng=np.random.default_rng(190);X=[]
        for i in range(61):
            v=w.copy();v[m]=u if i==0 else np.roll(u,int(rng.integers(90*24,len(u)-90*24)));R=bw(Z[0],wide(v));o=num(R);c=R['G'].mean()/BS[0]['G'].mean();X.append((o['ann'],o['dd'],o['ann']/o['dd'],o['ann']/c,c))
        x=np.array(X);say('   실제',np.round(x[0],2).tolist(),'| 돌린 것 가운데 값',np.round(np.median(x[1:],0),2).tolist(),'| 실제보다 나은 비율: 한 해÷낙폭',round(float((x[1:,2]>=x[0,2]).mean()),2),', 금액 1배당 한 해',round(float((x[1:,3]>=x[0,3]).mean()),2))
    say('== 자료 있고 1년 넘은 코인의 숏 + 같은 금액의 BTC 롱 (설명만)')
    c0=np.asarray(_d[0][:,3],np.float64);say('   BTC',NM[0],'시작',int(B5[0])//12);cl=c0[A*12-B5[0]-1+12*np.arange(B-A+1)];rb=np.diff(cl)/cl[:-1];fb=np.asarray(_f[0],np.float64)[A-B5[0]//12:][:B-A];acc=0
    for tn,kw in(('익절 10%',{}),('익절 없음',dict(tp=0))):
        D_=[];DS=[]
        for q in SD:
            R=bt(only(G[q],has&(age>=365)),sides=2,**kw);g=R['G'];gp=np.r_[0,g[:-1]];bl=gp*(rb-fb)-np.abs(np.diff(g,prepend=0))*7e-4;e=np.r_[R['E']+np.cumsum(bl)];DS.append(day(R['E']));D_.append(day(e));y=YR[A+np.arange(len(e))];f=lambda z:' '.join(f'{v} {100*np.diff(z,prepend=0)[y==v].sum():+.0f}' for v in range(2022,2027));dd=lambda z:100*(np.maximum.accumulate(np.maximum(z,0))-z).max();yr=len(e)/8760
            say(f"   {tn} 난수 {q} 숏만: 한 해 {100*R['E'][-1]/yr:+.1f} 낙폭 {dd(R['E']):.0f} | {f(R['E'])} ;; BTC 롱과 함께: 한 해 {100*e[-1]/yr:+.1f} 낙폭 {dd(e):.0f} | {f(e)} | 평균 금액 {g.mean():.2f}")
        say('DAY 숏만',tn,b64(np.mean(DS,0)));say('DAY 숏+BTC',tn,b64(np.mean(D_,0)))
    say('DAY 16차장부',b64(np.mean([day(BS[q]['E']) for q in SD],0)))
if __name__=='__main__':main()
