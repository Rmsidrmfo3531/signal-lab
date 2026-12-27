# where the money comes from: the trades of the centre by what was known when they were opened (2022-2024)
from sim import *
M=os.environ.get('MIX') or open('mix.txt').read().strip();q=np.load(f'{W}/p/{M}.npz')['p'];X=np.load(W+'/X.npy',mmap_mode='r');N=json.load(open(W+'/names.json'));ATR=np.array(X[:,:,0]);R=runk(q,ATR,K=1);print('점수',M);show('기준',R);T=R['T'];h=T['e5']//12;w=h-H0;pos=np.array([np.flatnonzero(J[a]==s)[0] if (J[a]==s).any() else -1 for a,s in zip(w,T['s'])]);ok=pos>=0;T=T[ok];w=w[ok];h=h[ok];pos=pos[ok];r=1e4*T['r']/T['w'];f=lambda n:np.array(X[:,:,N.index(n)])[w,pos]
def tab(nm,g,names=None):
    print('--',nm)
    for u in np.unique(g):
        m=g==u
        if m.sum()<150:continue
        L=m&(T['d']>0);S_=m&(T['d']<0);y=[r[m&(YR[h]==q)].mean() if (m&(YR[h]==q)).sum()>30 else float('nan') for q in(2022,2023,2024)];print(f"   {(names[int(u)] if names is not None else u)!s:22s} {m.sum():6d}건 건당{r[m].mean():+6.0f}bp 승{100*(r[m]>0).mean():3.0f}% | 롱{r[L].mean() if L.any() else 0:+5.0f} 숏{r[S_].mean() if S_.any() else 0:+5.0f} | 해별 "+' '.join(f'{a:+.0f}' for a in y))
kst=(h+9)%24;tab('시간대 (한국 시각)',np.digitize(kst,[9,16,22]),['새벽 0~9시(미국)','낮 9~16시(아시아)','저녁 16~22시(유럽)','밤 22~24시']);tab('시각별',kst);tab('요일',((h//24)+4)%7,['월','화','수','목','금','토','일'][:7] if False else ['일','월','화','수','목','금','토'])
qs=lambda x,n=5:np.digitize(x,np.nanquantile(x,np.linspace(0,1,n+1)[1:-1]))
tab('거래대금 순위',np.digitize(pos,[10,20,40,60,80]),['1~10','11~20','21~40','41~60','61~80','81~100'])
a=np.exp(f('age'))/24;tab('상장 뒤 날수',np.digitize(a,[7,14,30,90,365]),['7일 안','7~14일','14~30일','30~90일','90일~1년','1년 넘음'])
for n in('atr','flast','r1','r4','r24','r168','r720','vv24','beta','nt','lvol','dhi168','tshi'):tab(n+' (작은 쪽 0 → 큰 쪽 4)',qs(f(n)))
b=np.array(X[:,0,:]) if False else None;B=np.load(f'{W}/d/{S[0][0]}.npy',mmap_mode='r');c=np.log(np.asarray(B[11::12,3],float));z=lambda k:np.r_[np.full(k,np.nan),c[k:]-c[:-k]][h-1-S[0][1]]
for k,nm in((24,'BTC 하루'),(168,'BTC 일주일'),(720,'BTC 한 달')):tab(nm+' (떨어짐 0 → 오름 4)',qs(z(k)))
m=np.nanmedian(np.where(J>=0,ATR,np.nan)[:,:100],1)[w];tab('시장 출렁임 (작음 0 → 큼 4)',qs(m))
o=(T['x5']-T['e5'])/12.;tab('들고 있던 시간',np.digitize(o,[2,6,12,24,48,96,192]),['2h 안','2~6','6~12','12~24','24~48','48~96','96~192','192 넘음']);tab('나간 이유',T['why'].astype(int),{ord(a):b for a,b in dict(R='순위 벗어남',S='손절',U='목록에서 빠짐',X='상장폐지').items()})
z=np.array([T['r'][T['s']==s].sum() for s in np.unique(T['s'])]);i=np.argsort(-z);print('코인',len(z),'이익 코인 %.0f%%'%(100*(z>0).mean()),'많이 번 10개:',[(NM[np.unique(T['s'])[a]],round(100*z[a])) for a in i[:10]],'많이 잃은 10개:',[(NM[np.unique(T['s'])[a]],round(100*z[a])) for a in i[-10:]])
