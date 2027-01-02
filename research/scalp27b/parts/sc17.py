# Score scalp, sixteenth question of the room (proposed 2027-01-02 11:30): the score ranks coins rightly but too weakly for single quick trades. Does the book that
# trades less on the same kind of order, the rank long/short, still earn when only coins with Binance data may be held? Written down before any result of it.
#   book    : as on paper now, nothing learnt again: lightest model, three seeds (q4b g, n2a gall_10/20), 12 long and 12 short of the 100 most traded, every four hours,
#             at the market five minutes past the hour, out below rank 45, stop 30 %; "tp" takes 10 %, "run" takes none. Per cent of ONE side, not compounded
#   with    : tb24 (Binance's traded money of the last 24 hours, twin of the run) is a number at that hour. Others cannot be entered and are left at the next ranking
#   JUDGED  : "with only", ranked again from the start, each book; PASSES only if on all three seeds
#     1 each of 2022, 2023, 2024, 2025, 2026 (to 11-30) earns (there are five years, not six, so none may lose)
#     2 2026 (to 11-30) and 2026-12-01~26 together earn: the rule of the study was chosen on 2022-2025
#     3 with fee and slippage doubled the five years together earn (orders at the market, so this stands for the room's limit-order test)
#     4 daily results drawn again in blocks of 28 days: 5 % point of the sum above 0     5 without the five best days the sum earns
#     6 yearly mean >= largest drawdown at hourly marks, for the average of the four starting hours AND for the one start the paper ledger uses (02 UTC)
#     and the same with a mark that only knows the past (the run "A name"; the twin by name and price of the last day). Both runs must pass
#   USABLE  : a pass is a find on seen data. To be called fit for more than paper it must also, with doubled costs, earn in each of the five years with mean >= drawdown
#   shown   : known trades split by with / without and age; listed 30 / 90 days at least; seats refilled from the 150; as many seats taken away by coins drawn at random (50);
#             2026-12; the four starts one by one
#   guess before the run: 1-5 pass, 6 fails on the single start, USABLE fails in 2025
# Check first: all coins come back as printed on 2026-12-28 (KN). Public data only, no keys, no orders.
import os,sys;sys.path.insert(0,os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import *
HOW=os.environ.get('TWINS','full');A,B,D1=hour(2022),51840,min(NH,52464);K4=dict(K=4,emode=0);BK={'익절10':{},'익절없음':dict(tp=0)};SD=(0,10,20);say=lambda *a:print(*a,flush=True)
KN={('익절10',0):(303,58.0),('익절10',10):(304,44.4),('익절10',20):(308,55.6),('익절없음',0):(327,45.8),('익절없음',10):(318,42.8),('익절없음',20):(315,50.0)}
def J5(k):
    o=ld(f'{k}2022')
    for y in(2025,2026):x=ld(f'{k}{y}');o=np.where(np.isfinite(o),o,x)
    return o
G={0:clean(J5('g')),10:clean(ld('gall_10')),20:clean(ld('gall_20'))};DEC={s:clean(ld('q681_g'+(f'_{s}' if s else ''))) for s in SD}
n2=json.load(open(W+'/names2.json'));has=np.isfinite(np.array(np.load(W+'/X2.npy',mmap_mode='r')[:,:,n2.index('tb24')]))&(J>=0);age=np.exp(ft('age'))/24;yh=YR[H0+np.arange(len(J))]
def only(z,m):return np.where(m,z,np.nan).astype(np.float32)
def refill(z):z=z.copy();z[np.cumsum(np.isfinite(z),1)>100]=np.nan;return z
def bt(z,a=A,b=B,offs=None,**k):return runk(z,ATR,None,a=a,b=b,offs=offs,**{**RULE,**K4,**k})
def day(E):return 100*np.diff(np.r_[0,E[23::24]])
def num(R):
    E=100*R['E'];d=np.diff(E,prepend=0);y=YR[R['a']+np.arange(len(E))];T=R['T'];return dict(y={int(v):d[y==v].sum() for v in np.unique(y)},ann=E[-1]/(len(E)/8760),dd=(np.maximum.accumulate(np.maximum(E,0))-E).max(),n=len(T)/R['c'],win=100*(T['r']>0).mean(),bp=1e4*T['r'].sum()/T['w'].sum())
def txt(t,o):say(f"  {t:42s} 한 해 {o['ann']:+6.1f} 낙폭 {o['dd']:5.1f} 승률 {o['win']:.0f}% {o['n']:.0f}건 건당 {o['bp']:+.0f}bp | "+' '.join(f'{v} {x:+.0f}' for v,x in o['y'].items()));return o
def boot(x,n=10000):
    k=len(x)//28;s=x[:k*28].reshape(k,28).sum(1);r=np.random.default_rng(16);return float(np.percentile(s[r.integers(0,k,(n,k))].sum(1),5))
def seat(T):
    h=np.minimum(T['e5']//12-H0,len(J)-1);q=J[h]==T['s'][:,None];return h,np.where(q.any(1),q.argmax(1),-1)
def split(t,R):
    T=R['T'];h,p=seat(T);m=np.where(p>=0,has[h,p],False);a=np.where(p>=0,age[h,p],0);y=YR[T['e5']//12];r,w=T['r'],T['w'];f=lambda q:f"{100*r[q].sum():+.0f}% ({100*r[q].sum()/(100*r.sum())*100:.0f}% 몫, {int(q.sum()/R['c'])}건, 건당 {1e4*r[q].sum()/max(w[q].sum(),1e-9):+.0f}bp; "+' '.join(f'{v}:{1e4*r[q&(y==v)].sum()/max(w[q&(y==v)].sum(),1e-9):+.0f}' for v in range(2022,2027))+')'
    say('  나눔',t,'| 있음',f(m));say('      없음',f(~m))
    for n,lo,hi in(('30일 안',0,30),('30~90일',30,90),('90일~1년',90,365),('1년 넘음',365,1e9)):q=(a>=lo)&(a<hi);say('      ',n,'있음',f(q&m),'/ 없음',f(q&~m))
def main():
    say('== 표시',HOW,'상위 100 자리 가운데 있음 (해마다)',{int(v):round(float(has[yh==v][:,:100][J[yh==v][:,:100]>=0].mean()),3) for v in np.unique(yh)},'자리 수',{int(v):round(float((has[yh==v][:,:100]).sum(1).mean()),1) for v in np.unique(yh)})
    say('== 재현 (모든 코인)');ok=[];base={}
    for b,k in BK.items():
        for s in SD:R=base[b,s]=bt(G[s],**k);o=txt(f'{b} 난수 {s}',num(R));e=KN[b,s];ok.append(abs(o['ann']-e[0])<1.01 and abs(o['dd']-e[1])<.11)
    say('재현',ok);say('== 이미 아는 거래를 나눔')
    for b in BK:
        for s in SD:split(f'{b} 난수 {s}',base[b,s])
    say('== 있음만으로 다시 줄 세움 (판정)');V={};U={}
    for b,k in BK.items():
        for s in SD:
            z=only(G[s],has);R=bt(z,**k);o=txt(f'{b} 난수 {s}',num(R));t2=txt('    비용 2배',num(bt(z,**k,**TWICE)));one=txt('    02시 시작 하나',num(bt(z,offs=[2],**k)));x=day(R['E']);de=num(bt(only(DEC[s],has),a=B,b=D1,**k));dv=sum(de['y'].values());b5=boot(x);top=np.sort(x)[:-5].sum()
            c=[min(o['y'].values())>0,o['y'][2026]+dv>0,sum(t2['y'].values())>0,b5>0,top>0,o['ann']>=o['dd'] and one['ann']>=one['dd']];V[b,s]=c;U[b,s]=min(t2['y'].values())>0 and t2['ann']>=t2['dd']
            say(f"    12월 {dv:+.1f} (낙폭 {de['dd']:.0f}) | 다시 뽑기 5% {b5:+.0f} | 좋은 5일 빼면 {top:+.0f} | 장중 낙폭 {100*(np.maximum.accumulate(np.maximum(R['E'],0))-R['LO']).max():.0f} | {coins(R)}");say('    기준 1~6',c,'쓸 만함',U[b,s])
    say('판정',HOW,'재현',all(ok),{b:('통과 (발견)' if all(all(V[b,s]) for s in SD) else '탈락',[sum(V[b,s][i] for s in SD) for i in range(6)],'쓸 만함' if all(U[b,s] for s in SD) else '아직 아님') for b in BK})
    say('== 네 시작 시각을 따로 (있음만)')
    for b,k in BK.items():
        for c,q in(('',{}),(' 비용2배',TWICE)):
            for s in SD:say(f'  {b}{c} 난수 {s}',' · '.join((lambda o:f"{f}시 {o['ann']:+.0f}/{o['dd']:.0f} (2025 {o['y'][2025]:+.0f})")(num(bt(only(G[s],has),offs=[f],**k,**q))) for f in range(4)))
    say('== 상장 기간, 빈자리를 150위까지에서 채움 (있음만)')
    for b,k in BK.items():
        for c,q in(('',{}),(' 비용2배',TWICE)):
            for s in SD:
                for d in(30,90):txt(f'{b}{c} 난수 {s} {d}일 이상',num(bt(only(G[s],has&(age>=d)),**k,**q)))
                txt(f'{b}{c} 난수 {s} 빈자리 채움',num(bt(refill(only(G[s],has)),top=150,**k,**q)))
    if HOW=='full':
        say('== 같은 수의 자리를 아무 코인이나 골라 뺌 (50번, 난수 0)');w=(yh>=2022)&(H0+np.arange(len(J))<B);q=J[w][:,:100];live=q>=0;share=float((live&~has[w][:,:100]).sum()/live.sum());cn=nm[np.maximum(q,0)];u,iv=np.unique(cn[live],return_inverse=True);cnt=np.bincount(iv)/live.sum();rng=np.random.default_rng(16);X={b:[] for b in BK}
        for _ in range(50):
            p=rng.permutation(len(u));g=u[p[:int(np.searchsorted(np.cumsum(cnt[p]),share))]];m=~np.isin(nm,g)[np.maximum(J,0)]
            for b,k in BK.items():o=num(bt(only(G[0],m),**k));X[b].append((o['ann'],o['dd'],o['y'][2025]))
        for b in BK:x=np.array(X[b]);say(f'  {b} 뺀 몫 {100*share:.1f}% 한 해 평균 {x[:,0].mean():+.0f} (5~95% {np.percentile(x[:,0],5):+.0f}~{np.percentile(x[:,0],95):+.0f}) 낙폭 {x[:,1].mean():.0f} 2025 {x[:,2].mean():+.0f}')
if __name__=='__main__':main()
