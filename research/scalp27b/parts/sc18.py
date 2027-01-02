# Score scalp, seventeenth question, asked 2027-01-02 after seeing the sixteenth (sc17.py). There the 10 % book passed the six tests on coins with Binance data, but the known trades,
# taken apart by age, showed coins listed for more than a year earning about nothing in 2024-2026. The paper ledger of today holds nearly only such coins (no coin younger than 90 days so far).
#   JUDGED  : the same books, ranked again from the start among coins with Binance data AND listed for 365 days or more. Same six tests as sc17, all three seeds, both marks.
#             The table by age was seen before this was written, so a pass would be worth little and a failure says: what passed in sc17 needs young coins
#   shown   : who sits in the 100 (share of seats by age, half-years and December); the trades of the "with only" book of sc17 by age and half-year, December with its own scores;
#             what a trade would have brought with today's mix (90 days-1 year 14 %, older 86 %), each year; spread of a trade and how many trades tell it from nothing: (2 sd / mean)^2
#   guess before the run: fails tests 1 and 6
# Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sc17 import *
os.makedirs(W+'/p',exist_ok=True)
AG=(('30일 안',0,30),('30~90일',30,90),('90일~1년',90,365),('1년 넘음',365,1e9));HF=YR[H0+np.arange(len(J))]*10+1+(MO[H0+np.arange(len(J))]%12>=6)
def half(h):return np.where(h+H0>=B,20270,HF[h])
def ages(R):h,p=seat(R['T']);return h,np.where(p>=0,age[h,p],0)
def main():
    hh=half(np.arange(len(J)));say('== 표시',HOW,'상위 100 안 "있음" 자리의 나이 몫 % (반년마다, 20270은 2026-12)')
    for u in np.unique(hh[hh>=20221]):w=hh==u;m=has[w][:,:100];a=age[w][:,:100];say('  ',int(u),round(float(m.sum(1).mean()),1),'자리 |',' '.join(f'{n} {100*((a>=lo)&(a<hi)&m).sum()/m.sum():.1f}' for n,lo,hi in AG))
    say('== "있음"만으로 세운 장부(16차)의 거래를 나이와 반년으로: 건당 bp (건수)')
    for b,k in BK.items():
        for s in SD:
            P=[bt(only(G[s],has),**k),bt(only(DEC[s],has),a=B,b=D1,**k)];c=P[0]['c'];h,a=map(np.concatenate,zip(*[ages(r) for r in P]));r=np.concatenate([x['T']['r'] for x in P]);w=np.concatenate([x['T']['w'] for x in P]);q=half(h);y=q//10;q=np.where(h+H0>=B,20270,q);say(' ',b,'난수',s)
            f=lambda m:f"{1e4*r[m].sum()/w[m].sum():+.0f}({int(m.sum()/c)})" if m.any() else '-'
            for n,lo,hi in AG:g=(a>=lo)&(a<hi);say(f'     {n:8s}',' '.join(f'{int(u)}:{f(g&(q==u))}' for u in np.unique(q)))
            x=1e4*r/w;mix=[];o=(a>=365);m1=(a>=90)&(a<365)
            for v in(2022,2023,2024,2025,2026):t=(y==v)&(q!=20270);mix.append(.86*1e4*r[t&o].sum()/w[t&o].sum()+.14*1e4*r[t&m1].sum()/w[t&m1].sum())
            mu=np.mean(mix);sd=np.sqrt(.86*x[o].var()+.14*x[m1].var());say('      지금 구성이면 건당 bp',' '.join(f'{v}:{z:+.0f}' for v,z in zip(range(2022,2027),mix)),f'| 다섯 해 평균 {mu:+.0f}, 최근 세 해 {np.mean(mix[2:]):+.0f}, 한 건 흔들림 {sd:.0f}, 가리는 데 필요한 건수 {(2*sd/mu)**2:.0f} (최근 세 해 평균이면 {(2*sd/np.mean(mix[2:]))**2:.0f})')
    say('== 있음 + 상장 365일 이상 (판정)');V={}
    for b,k in BK.items():
        for s in SD:
            m=has&(age>=365);z=only(G[s],m);R=bt(z,**k);o=txt(f'{b} 난수 {s}',num(R));t2=txt('    비용 2배',num(bt(z,**k,**TWICE)));one=txt('    02시 시작 하나',num(bt(z,offs=[2],**k)));x=day(R['E']);de=num(bt(only(DEC[s],m),a=B,b=D1,**k));dv=sum(de['y'].values());b5=boot(x);top=np.sort(x)[:-5].sum()
            c=[min(o['y'].values())>0,o['y'][2026]+dv>0,sum(t2['y'].values())>0,b5>0,top>0,o['ann']>=o['dd'] and one['ann']>=one['dd']];V[b,s]=[bool(i) for i in c];say(f"    12월 {dv:+.1f} (낙폭 {de['dd']:.0f}) | 다시 뽑기 5% {b5:+.0f} | 좋은 5일 빼면 {top:+.0f} | 기준 1~6",V[b,s])
    say('판정',HOW,{b:('통과 (발견)' if all(all(V[b,s]) for s in SD) else '탈락',[sum(V[b,s][i] for s in SD) for i in range(6)]) for b in BK})
if __name__=='__main__':main()
