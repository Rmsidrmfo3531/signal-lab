# 서버가 만든 2021~2022년 자료로 후보 C 확인. 사용: python3 eval.py <crash-study 폴더>
import json,sys,gzip,subprocess,os,numpy as np,datetime as dt
D=sys.argv[1].rstrip('/')+'/';S=json.load(open(D+'signals.json'));W=[json.loads(x) for x in open(D+'windows.jsonl') if x.strip()]
kst=lambda t:dt.datetime.fromtimestamp(t/1000,dt.timezone(dt.timedelta(hours=9))).strftime('%y-%m-%d %H:%M')
ms=lambda *a:dt.datetime(*a,tzinfo=dt.timezone.utc).timestamp()*1000
sig=S['signals'];print('코인',len(S['coins']),'신호',len(sig),'롱',sum(s[1]==1 for s in sig),'캔들 있는 롱',len(W),'못 읽은 코인',S['failed'],'없는 달',sum(len(c[3]) for c in S['coins']))
# ---- 1) 이미 아는 2024-12와 대조
m=json.load(open('/home/claude/audit4y/grid/w5.json'));h=np.fromfile('/home/claude/audit4y/grid/w5.head').reshape(-1,24);B=np.fromfile('/home/claude/audit4y/grid/w5.bars').reshape(-1,m['maxB'],4);TT=np.fromfile('/home/claude/audit4y/grid/w5.time').reshape(-1,m['maxB'])
chk=set("OP TIA BAN MOODENG CHILLGUY GOAT ARB JASMY CRV FIL FLOKI LDO ETHFI NOT GRASS ONDO GALA APE ALGO HMSTR XRP SHIB THE MBABYDOGE".split())
a,b=ms(2024,12,1),ms(2025,1,1);old={}
for i in np.where((h[:,0]>=a)&(h[:,0]<b))[0]:
    c=m['syms'][int(h[i,10])][:-4]
    if c in chk:old[(c+'_USDT',int(h[i,1]),int(h[i,0]))]=i
new={(s[0],s[1],s[2]):s for s in sig if a<=s[2]<b and s[0][:-5] in chk}
both=[k for k in old if k in new];print(f"[대조] 2024-12 기존 {len(old)}개 중 같은 신호 {len(both)}개 ({100*len(both)/max(1,len(old)):.1f}%), 새 자료에만 {len(new)-len(both)}개(순위 밖 포함)")
if both:
    q=np.array([[new[k][3]-h[old[k],2],new[k][4]-h[old[k],3],(new[k][5] or 0)-h[old[k],4]] for k in both]);print('   점수 같음 %.1f%% · 레버리지 같음 %.1f%% · ATR 차이 최대 %.3f'%(100*(q[:,0]==0).mean(),100*(q[:,1]==0).mean(),np.nanmax(abs(q[:,2]))))
w0={(w['contract'],w['at']):w for w in W};d=[]
for k in both:
    w=w0.get((k[0],k[2]))
    if w and k[1]==1:
        i=old[k];e=[]
        for j in range(int(min(h[i,9],m['maxB']))):
            q=int((TT[i,j]-h[i,0])//300000)
            if 0<=q<76:
                z=w['bars'][q];e.append(1 if z is None else max(abs(w['price']*(1+v/1e5)/B[i,j,n]-1) for n,v in enumerate(z)))
        d.append(max(e))
if d:print('   캔들 대조',len(d),'개, 최대 차이 %.4f%%'%(100*max(d)))
miss=[(k[0],k[1],kst(k[2]),h[old[k],2]) for k in old if k not in new];print('   빠진 것',miss[:12])
# ---- 2) 2021~2022, 상위 120개
z=np.load('/tmp/wk/uni/rank.npz');rank,slots,names=z['rank'],z['slots'],{c:i for i,c in enumerate(z['names'])};SL=6*3600e3
def inside(c,at,top=120):
    k=int((at-300000-slots[0])//SL)
    return 0<=k<len(slots) and c in names and 0<rank[k,names[c]]<=top
U=[s for s in sig if ms(2021,1,1)<=s[2]<ms(2023,1,1) and inside(s[0],s[2])]
L=sorted(s[2] for s in U if s[1]==1);T=np.array(L);same=lambda t:int(np.searchsorted(T,t,'right')-np.searchsorted(T,t-15*60000,'left'))
print(f"[2021~2022] 상위 120개 신호 {len(U)} (롱 {len(L)}, 숏 {len(U)-len(L)}), 달별",np.bincount([(dt.datetime.fromtimestamp(s[2]/1000,dt.timezone.utc).year-2021)*12+dt.datetime.fromtimestamp(s[2]/1000,dt.timezone.utc).month-1 for s in U],minlength=24).tolist())
out=[]
for w in W:
    if not(ms(2021,1,1)<=w['at']<ms(2023,1,1)) or not inside(w['contract'],w['at']):continue
    out.append(dict(symbol=w['contract'].replace('_',''),direction='LONG',entryAt=w['at'],score=w['score'],lev=w['lev'],atr=w['atr'],same=same(w['at']),bars=[[w['at']+j*300000]+[w['price']*(1+v/1e5) for v in x] for j,x in enumerate(w['bars']) if x is not None]))
short=[x for x in out if x['same']>=20 and len(x['bars'])<76];print('동시 20개↑ 롱',sum(x['same']>=20 for x in out),'· 15개↑',sum(x['same']>=15 for x in out),'· 10개↑',sum(x['same']>=10 for x in out),'· 캔들이 모자란 것',len(short))
gzip.open('w2122.json.gz','wt').write(json.dumps(dict(windows=out)))
run=lambda *a,**k:subprocess.run(['node','crash_eval.mjs','w2122.json.gz',*map(str,a)],capture_output=True,text=True,env={**os.environ,**k}).stdout
print(run(20,1,0,OUT='x2122.json'))
# 사는 코인을 24시간 거래대금 100만 달러 이상으로 좁힘(신호 세기는 그대로)
qv=np.load('/tmp/wk/uni/qv.npz')['qv'];vol=lambda w:float(qv[int((w['entryAt']-300000-slots[0])//SL),names[w['symbol'][:-4]+'_USDT']])
for lo in (1e6,3e6,3e5):
    sub=[w for w in out if vol(w)>=lo];gzip.open('liq.json.gz','wt').write(json.dumps(dict(windows=sub)));r=subprocess.run(['node','crash_eval.mjs','liq.json.gz','20','1','0'],capture_output=True,text=True).stdout
    print(f'거래대금 {lo/1e6:g}백만 달러 이상만',r.split('\n')[0] or '신호 없음')
for xc in (20,30):print(f'추가 비용 {xc}bp',run(20,1,xc).split('\n')[0])
for th in (10,15,25,30):print(f'참고 · 동시 {th}개↑',run(th,1,0).split('\n')[0])
X=json.load(open('x2122.json'))
if X:
    X.sort(key=lambda r:r[1]);e=[];q=-1;last=-1e18
    for r in X:
        if r[1]-last>3*3600e3:q+=1
        e.append(q);last=r[1]
    e=np.array(e);x=np.array([r[3] for r in X]);y=np.array([r[7] for r in X]);g=[x[e==k].mean() for k in range(q+1)];g=np.array(g);r=np.random.default_rng(1);b=[g[r.integers(0,len(g),len(g))].mean() for _ in range(5000)]
    print(f"건당 {x.mean():+.2f}% (지금 사다리 {y.mean():+.2f}%), 승률 {100*(x>0).mean():.0f}%, 사건 {len(g)}개 중 이익 {int((g>0).sum())}개, 사건 평균 {g.mean():+.2f} [{np.percentile(b,2.5):+.2f}, {np.percentile(b,97.5):+.2f}]")
    for k in range(q+1):print(kst(X[int(np.where(e==k)[0][0])][1]),'신호',int((e==k).sum()),'건당 %+.2f'%g[k],'최악 %.1f'%x[e==k].min(),'가장 많이 겹친 수',max(X[i][2] for i in np.where(e==k)[0]))
