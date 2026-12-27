# Q3. one year again with the coins that had been left out put back (universe B): the same measures, learnt again in the same way, the same rule
import sys,subprocess,os
y=int(sys.argv[1])
for k in('n','f','net'):subprocess.run([sys.executable,'-u','year.py',k,str(y)],check=True,cwd=os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../scalp27'))
from common import *
SETS=json.load(open(os.environ['SRC']+'/sets.json'));OLD=set(SETS['A']);new=np.array([a not in OLD for a in nm]+[False]);w0=H0+np.arange(len(J));print('코인',len(set(nm)),'새로 넣은 것',len(set(nm[new[:-1]])))
for v in range(2021,2027):
    w=np.flatnonzero(YR[w0]==v)
    if not len(w):continue
    j=J[w];n1=new[j]&(j>=0);u,c=np.unique(nm[j[:,:100][n1[:,:100]]],return_counts=True);o=np.argsort(-c);print(f'   {v} 시간당 상위 100에 든 새 코인 {n1[:,:100].sum(1).mean():.2f}개, 상위 150에 {n1.sum(1).mean():.2f}개, 채워진 자리 {(j[:,:100]>=0).sum(1).mean():.0f} | 많이 든 것',', '.join(f'{u[i][:-5]} {c[i]}시간' for i in o[:8]))
q=mix(ld(f'y{y}_n'),ld(f'y{y}_f'),ld(f'y{y}_net'));H2=NH if y<2026 else hour(2026,12)
def two(t,**k):
    R=runk(q,ATR,None,a=hour(y),b=min(hour(y+1),H2),**{**RULE,**k});line(t,R)
    if NH>H2:
        E=run(q,ATR,None,hour(y),NH,**{**RULE,**k})['E'];D=run(q,ATR,None,H2,NH,**{**RULE,**k});e=D['E'];print(f"      12월 1~26일: 빈손으로 시작 {100*e[-1]:+.1f}% (낙폭 {100*(np.maximum.accumulate(np.maximum(e,0))-e).max():.1f}%, {len(D['T'])}건, 승률 {100*(D['T']['r']>0).mean():.0f}%), 이어서 {100*(E[-1]-E[H2-hour(y)-1]):+.1f}%")
    return R
print('==',y,'새 코인을 넣고 다시 배움')
for t,k in(('지정가 (기본)',{}),('시장가',dict(emode=0)),('지정가 eps 0.1%',dict(eps=1e-3)),('지정가 비용 2배',TWICE),('시장가 비용 2배',dict(emode=0,**TWICE))):
    R=two(t,**k)
    if not k:
        T=R['T'];m=new[T['s']];print('      새 코인에서',int(m.sum()),'건',f"{100*T['r'][m].sum():+.1f}%",'|',coins(R));u=np.unique(nm[T['s'][m]]);c=[(a,100*T['r'][nm[T['s']]==a].sum()) for a in u];print('      새 코인별',', '.join(f'{a[:-5]} {v:+.1f}%' for a,v in sorted(c,key=lambda x:-abs(x[1]))[:14]))
        z=q.copy();z[new[J]]=np.nan;two('   같은 점수에서 새 코인만 뺌')
age=np.exp(ft('age'))/24
for d in(30,90):z=np.array(q);z[age<d]=np.nan;R=runk(z,ATR,None,a=hour(y),b=min(hour(y+1),H2),**RULE);line(f'상장 {d}일 이상 · 지정가',R);R=runk(z,ATR,None,a=hour(y),b=min(hour(y+1),H2),**{**RULE,'emode':0,**TWICE});line(f'상장 {d}일 이상 · 시장가 비용 2배',R)
