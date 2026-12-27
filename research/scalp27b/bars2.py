# The bars of the finished study again, with every coin that had been left out and with December (up to 2026-12-26 23:55 UTC). Coins the study
# had are read by its own code (build.one); the size of a contract of the others comes from the same kind of traded sums, else from Gate's list.
import os,sys,json,time,re
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../scalp27'));sys.path.insert(0,'.')
import build
from build import *
HERE2=os.path.dirname(os.path.abspath(__file__));LO=json.load(open(HERE2+'/left_out.json'));A='https://api.gateio.ws/api/v4/futures/usdt/';DEC=1796083200;END=1798329600
OLD=set(COINS);STABLE={'BUSD','FDUSD','TRYB','USD1','UST','USDC','DAI','TUSD','USDE','PYUSD','USDD','USTC_','EURT'};SIZE={'TONCOIN_USDT':.1,'U_USDT':100.};SKIP={'ZKOLD_USDT','TRUMPOLD_USDT'} # these two are the same bars as ZK_USDT and TRUMP_USDT
def lst(p):
    # as in build.py, but names that are not in Latin letters are read as they are written
    o=[];tok=None
    while 1:
        q={'list-type':'2','prefix':p,'max-keys':'1000'}
        if tok:q['continuation-token']=tok
        x=S.get(G,params=q,timeout=60).content.decode('utf-8');o+=re.findall(r'<Key>([^<]+\.csv\.gz)</Key>',x);m=re.search(r'<NextContinuationToken>([^<]+)<',x)
        if not m:return o
        tok=m[1]
def api(p,**a):
    for i in range(6):
        try:
            r=S.get(A+p,params=a,timeout=30)
            if r.status_code==200:return r.json()
            if r.status_code in(400,404):return None
        except Exception:pass
        time.sleep(.5*(i+1))
    return None
def one2(a):
    s,ks,fs,qs,mu=a
    if mu is None:return one((s,ks,fs,qs))
    # a contract size that is known outright: a sum of one bar made to fit it
    with ThreadPoolExecutor(12) as e:B=[b for b in e.map(get,ks[:1]) if b]
    build.COINS[s]=[]
    x=None
    for k in ks:
        b=get(k);x=parse([b],6) if b else None
        if x is not None and (x[:,1]>0).any():break
    if x is None:return s,0,None
    t=((x[:,0]-T0)//300).astype(np.int64);ok=(x[:,0]%300==0)&(t>=0)&(x[:,2:6]>0).all(1);x=x[ok];t=t[ok];w=x[:,1]*x[:,2:6].mean(1);g=t//48
    for q in np.unique(g):
        z=w[g==q].sum()
        if z>0:build.COINS[s]=[[int(T0+q*48*300),float(z*mu)]];break
    return one((s,ks,fs,qs))
if __name__=='__main__':
    os.makedirs(W+'/c',exist_ok=True);os.makedirs(W+'/f',exist_ok=True);t1=time.time();K={};FK={};RK={}
    with ThreadPoolExecutor(24) as e:
        for D_,k0 in((K,'candlesticks_5m'),(FK,'funding_applies'),(RK,'candlesticks_4h')):
            for r in e.map(lambda m:lst(f'futures_usdt/{k0}/{m}/'),MON):
                for k in r:D_.setdefault(k.split('/')[-1].rsplit('-',1)[0],[]).append(k)
    C_={c['name']:c for c in api('contracts')};known=OLD|set(LO['sums'])|set(LO['no'])|set(LO['unknown']);new=[s for s in K if s not in known];print('contracts in the archive',len(K),'of which in the study',sum(s in OLD for s in K),'known otherwise',sum(s in known and s not in OLD for s in K),'not known',len(new),flush=True)
    cand=sorted(set(new)|{s for s,v in LO['no'].items() if v in('ticker','stable')});info={}
    for s in cand:info[s]=C_.get(s) or api('contracts/'+s) or {}
    print('looked up',[(s,info[s].get('contract_type'),info[s].get('quanto_multiplier'),LO['no'].get(s)) for s in cand])
    mu={**SIZE};out=[]
    for s in cand:
        if s[:-5] in STABLE:out.append((s,'stable'));continue
        t=info[s].get('contract_type')
        if t is None:out.append((s,'unknown'));continue
        if t!='':out.append((s,t));continue
        mu[s]=float(info[s]['quanto_multiplier'])
    print('left out still',out);ALL=[s for s in K if (s in OLD or s in LO['sums'] or s in mu) and s not in SKIP]
    for s,v in LO['sums'].items():COINS.setdefault(s,v)
    J=[(s,K[s],FK.get(s,[]),RK.get(s,[]),mu.get(s) if s not in OLD else None) for s in ALL];print('coins now',len(J),'added',[s for s in ALL if s not in OLD and s not in LO['sums']],round(time.time()-t1),flush=True);res={}
    with ProcessPoolExecutor(6,initializer=fresh) as e:
        for i,(s,n,z) in enumerate(e.map(one2,J,chunksize=4)):
            if n:res[s]=z
            if i%200==0:print(i,s,n,z,round(time.time()-t1),flush=True)
    # funding of December: the archive has none yet, Gate's public list has
    def fund(s):
        r=api('funding_rate',contract=s,limit=1000);return s,None if r is None else sorted([int(x['t']),float(x['r'])] for x in r)
    chk=[];no=[];n=0
    with ThreadPoolExecutor(6) as e:
        for s,r in e.map(fund,list(res)):
            f=json.load(open(f'{W}/f/{s}.json'));last=max((t for t,_ in f),default=0)
            if not r:
                if res[s][1]*300+T0>DEC+3600:no.append(s)
                continue
            a=dict(map(tuple,f));b={int(round(t/3600)*3600):v for t,v in r};both=[t for t in b if t in a and DEC-20*86400<=t<DEC]
            if both:chk.append(max(abs(a[t]-b[t]) for t in both))
            add=[[t,v] for t,v in sorted(b.items()) if DEC<=t<END+3600 and t>last];n+=len(add);json.dump(f+add,open(f'{W}/f/{s}.json','w'))
    print('funding of December added',n,'coins with bars in December but no funding list',no[:20],'same as the archive in November: coins',len(chk),'largest difference',max(chk,default=None))
    json.dump(res,open(W+'/info.json','w'));json.dump({'A':[s for s in res if s in OLD],'B':list(res)},open(W+'/sets.json','w'),ensure_ascii=False);odd=[(s,z[2],z[3]) for s,z in res.items() if not z[2]>0 or z[3]>1.2];print('done',len(res),'A',sum(s in OLD for s in res),'unit not sure',odd[:20],'last bar',pd.Timestamp(T0+300*max(z[1] for z in res.values()),unit='s'),round(time.time()-t1))
    print('bars that differ from the archive own 4h bars',sum(z[5][0] for z in res.values() if z[5]),'of',sum(z[5][1] for z in res.values() if z[5]))
