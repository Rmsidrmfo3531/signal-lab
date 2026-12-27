# one look at a year that nobody has looked at, at the finalists written down in FINAL.md before it was opened
import sys,subprocess,base64
from sim import *
y=int(sys.argv[1]);kinds=sys.argv[2].split(',')
subprocess.run([sys.executable,'-m','pip','install','-q','torch','--index-url','https://download.pytorch.org/whl/cpu'],check=True) if 'net' in kinds else 0
for k in kinds:subprocess.run([sys.executable,'-u','year.py',k,str(y)],check=True)
X=np.load(W+'/X.npy',mmap_mode='r');ATR=np.array(X[:,:,0]);ld=lambda n:np.load(f'{W}/p/{n}.npz')['p'];Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
nm=np.array([a.split('.')[0] for a in NM]);
# oil and share tokens are not coins: the live rule leaves them out
out_=np.array([a in('XBR_USDT','XTI_USDT','RDDTON_USDT') for a in nm]+[False])
def clean(z):z=z.copy();z[out_[J]]=np.nan;return z
A=clean(ld(f'y{y}_n'));RULE=dict(K=1,N=12,in_=24,out=45,emode=2,elim=.5,etime=12,tp=.1,stop=.3,ref=1);CAND=[('가. 기본(지정가)',A,RULE),('나. 시장가',A,{**RULE,'emode':0})]
if 'net' in kinds:CAND.append(('다. 섞은 점수',clean(Z(ld(f'y{y}_n'))+Z(ld(f'y{y}_f'))+.5*Z(ld(f'y{y}_net'))),RULE))
u=np.unique(nm);go=lambda t,z,k:(lambda R:(show(t,R),R)[1])(runk(z,ATR,None,y,y,**k))
print('==',y,'년, 처음 봄')
for t,z,k in CAND:
    R=go(t,z,k);E=R['E'];d=np.diff(E,prepend=0);day=np.add.reduceat(d,np.arange(0,len(d),24));wk=np.add.reduceat(d,np.arange(0,len(d),168));pk=np.maximum.accumulate(E);top=np.flatnonzero(E>=pk-1e-12);h=R['a']+np.arange(len(E));T=R['T'];c=np.array([T['r'][nm[T['s']]==a].sum() for a in u]);o=np.argsort(-c);q=T['r']/T['w']
    print(f"   최악 하루{100*day.min():+.1f}({np.datetime64('2021-01-01')+np.timedelta64(int(h[0]//24+day.argmin()),'D')}) 주{100*wk.min():+.1f} 새 고점까지 최장{np.diff(np.r_[top,len(E)]).max()/24:.0f}일 평균 금액 {R['G'].mean():.2f}배 건수 {len(T)}")
    print('   달마다',' '.join(f'{100*d[MO[h]==v].sum():+.0f}' for v in np.unique(MO[h])));print('   많이 번',' '.join(f'{u[i][:-5]}{100*c[i]:+.0f}' for i in o[:8]),'많이 잃은',' '.join(f'{u[i][:-5]}{100*c[i]:+.0f}' for i in o[-8:]),'코인',int((c!=0).sum()))
    w=[(chr(a),int((T['why']==a).sum()),round(1e4*q[T['why']==a].mean())) for a in np.unique(T['why'])];print('   나간 이유 (건수, 평균 bp)',w)
    go('   비용 1.5배',z,{**k,'slip':1.5,'fee':7.5,'mfee':3});go('   비용 2배',z,{**k,'slip':2,'fee':10,'mfee':4});go('   15분 뒤',z,{**k,'delay':3});go('   60분 뒤',z,{**k,'delay':12});go('   0.1% 지나가야',z,{**k,'eps':1e-3})
    bad=np.array([a in set(u[o[:10]]) for a in nm]+[False]);z2=z.copy();z2[bad[J]]=np.nan;go('   많이 번 10코인 없이',z2,k);go('   4시간마다',z,{**k,'K':4});go('   자리 20',z,{**k,'N':20,'in_':40,'out':60});go('   롱만',z,{**k,'sides':1});go('   숏만',z,{**k,'sides':2})
    print('DAY',y,t,'|',base64.b64encode(np.round(np.diff(np.r_[0,E[23::24]])*1e4).astype('<i2').tobytes()).decode(),flush=True)
from slow import same
a=hour(y,3);print('따로 짠 계산기와 대조 (3월):',same(A,ATR,a,a+744,**RULE),'|',same(A,ATR,a,a+744,**{**RULE,'emode':0}))
