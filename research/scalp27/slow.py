# the trading rules written a second time, slowly and separately from sm.c, to check that every trade agrees
import json
from sim import *
class _D(dict):
    def __missing__(s,q):s[q]=np.load(f'{W}/d/{S[q][0]}.npy',mmap_mode='r');return s[q]
D=_D();_fr={}
def fund(q):
    if q not in _fr:
        x={}
        for t,r in json.load(open(f"{W}/f/{S[q][0].rsplit('.',1)[0]}.json")):x[(t-T0)//3600]=x.get((t-T0)//3600,0)+np.float32(r)
        _fr[q]=x
    return _fr[q]
class _F:
    def get(s,k,d):return fund(k[0]).get(k[1],d)
fr=_F()
def slow(sc,atr,a,b,**k):
    p={**DEF,**k};pos=[];tr=[];real=0;eq=[];cl={};seen={}
    def rest(s,i):
        q=[t for t in seen.get(s,[])];k=1
        for a,b in zip(reversed(q),reversed(q[1:]+[i])):
            if b-a>=720:break
            k+=1
        seen.setdefault(s,[]).append(i);return int(min(p['cool']*p['esc']**(k-1),2160))
    sl=lambda k:(5 if k<20 else 10 if k<100 else 20)*p['slip'];rk={}
    kk={}
    for i in range(a,b):
        b0=12*i
        for x in pos:
            if x['st']!='wait' and i<S[x['s']][2]:x['fd']+=x['d']*x['w']*D[x['s']][b0-S[x['s']][1]*12,0]/x['px']*fr.get((x['s'],i),0.)
        if (i-p['off'])%p['K']==0:
            row=[(float(sc[i-H0,q]),int(J[i-H0,q]),q) for q in range(min(p['top'],TOP)) if J[i-H0,q]>0 and np.isfinite(sc[i-H0,q])]
            if len(row)>=25:
                row.sort();rk={s:r for r,(v,s,q) in enumerate(row)};sv={s:v for v,s,q in row}
                for v,s,q in row:kk[s]=q
                g=len(row);keep=[]
                for x in pos:
                    why=None;r=rk.get(x['s'])
                    if r is None:why='U'
                    else:
                        if (g-1-r if x['d']>0 else r)>=p['out']:why='R'
                        if p['thout']>-900 and x['d']*sv[x['s']]<p['thout']:why='C'
                    if p['maxhold'] and x['st']=='in' and b0-x['e5']>=p['maxhold']*12:why='H'
                    if why and x['st']=='wait':continue
                    if why and x['st']=='in':
                        x['st']='out';x['why']=why;x['xb']=b0+p['delay'];x['xu']=x['xb']+(p['xtime'] if p['xmode'] else 0);u=b0-1-S[x['s']][1]*12;c=D[x['s']][u,3] if u<len(D[x['s']]) else x['px'];x['xl']=c*(1+x['d']*p['xlim']*x['atr'])
                    keep.append(x)
                pos=keep
                for d in(1,-1):
                    if not p['sides']&(1 if d>0 else 2):continue
                    have=sum(x['d']==d and x['st']!='out' for x in pos);lst=row[::-1] if d>0 else row
                    for v,s,q in lst[:p['in_']]:
                        if have>=p['N']:break
                        if p['thin']>-900 and d*v<p['thin']:break
                        if cl.get(s,-1)>i or any(x['s']==s for x in pos):continue
                        u=b0-1-S[s][1]*12
                        if u<0 or u>=len(D[s]):continue
                        at=float(atr[i-H0,q]);c=D[s][u,3]
                        pos.append(dict(s=s,d=d,k=q,atr=at,st='wait',eb=b0+p['delay'],eu=b0+p['delay']+(p['etime'] if p['emode'] else 0),lim=c*(1-d*p['elim']*at),w0=p['gross']/p['N'],na=0,fd=0.,ec=0.));have+=1
        ext={}
        for bb in range(b0,b0+12):
            nxt=[]
            for x in pos:
                s,d=x['s'],x['d'];u=bb-S[s][1]*12
                def end(pr,bp,why):
                    global _
                    net=x['d']*(pr/x['px']-1)*x['w']-x['ec']-x['w']*pr/x['px']*bp/1e4-x['fd'];tr.append((s,d,x['e5'],bb,why,net,x['w'],x['px'],pr,x['na']));return net
                if u>=len(D[s]):
                    if x['st']!='wait':real+=end(D[s][-1,3]*(1-d*.01),p['fee'],'X')
                    continue
                o,h,l,c,v=D[s][u];un=x['atr'] if p['unit'] else 1.;new=0;sp=sl(kk[s])
                worst,best=(l,h) if d>0 else (h,l);beyond=lambda price,level,m=0.:d*(price-level*(1-d*m))<0   # price has gone past level against us
                if x['st']=='wait':
                    if bb<x['eb']:nxt.append(x);continue
                    if p['ref'] and bb==x['eb']:x['lim']=o-d*p['elim']*x['atr']*o
                    if bb>=x['eu']:
                        if p['emode']==2:continue
                        x.update(px=o,p1=o,st='in',w=x['w0'],e5=bb,pk=o);x['ec']=x['w']*(p['fee']+sp)/1e4;new=1
                    elif beyond(worst,x['lim'],p['eps']):x.update(px=x['lim'],p1=x['lim'],st='in',w=x['w0'],e5=bb,pk=x['lim']);x['ec']=x['w']*p['mfee']/1e4;new=2
                    else:nxt.append(x);continue
                stp=lambda:x['px']*(1-d*p['stop']*un) if p['stop']>0 else (0. if d>0 else 1e300)
                while x['na']<p['nadd'] and x['st']=='in':
                    lv=x['p1']*(1-d*p['addat']*un*(x['na']+1))
                    if d*(lv-stp())<=0 or not beyond(worst,lv,p['eps']):break
                    ad=x['w0']*p['addw']**(x['na']+1);coins=x['w']/x['px']+ad/lv;x['w']+=ad;x['px']=x['w']/coins;x['ec']+=ad*p['mfee']/1e4;x['na']+=1;new=new or 2
                if p['stop']>0 and d*(worst-stp())<=0:
                    pr=min(stp(),o) if d>0 else max(stp(),o);pr+=p['gap']*(worst-pr);real+=end(pr,p['fee']+2*sp,'S');cl[s]=i+rest(s,i);continue
                if p['trA']>0 and not new and d*(x['pk']/x['px']-1)>=p['trA']*un:
                    X=x['pk']*(1-d*p['trD']*un)
                    if d*(worst-X)<=0:pr=min(X,o) if d>0 else max(X,o);real+=end(pr+p['gap']*(worst-pr),p['fee']+2*sp,'T');cl[s]=i+rest(s,i);continue
                if p['tp']>0 and new!=2:
                    X=x['px']*(1+d*p['tp']*un)
                    if d*(best-X*(1+d*p['eps']))>0:real+=end(X,p['mfee'],'P');continue
                if x['st']=='out' and bb>=x['xb']:
                    if p['ref'] and bb==x['xb']:x['xl']=o+d*p['xlim']*x['atr']*o
                    if bb>=x['xu']:real+=end(o,p['fee']+sp,x['why']);continue
                    if d*(best-x['xl']*(1+d*p['eps']))>0:real+=end(x['xl'],p['mfee'],x['why']);continue
                x['pk']=max(x['pk'],h) if d>0 else min(x['pk'],l);nxt.append(x)
            pos=nxt
        op=0
        for x in pos:
            if x['st']!='wait':u=min(b0+11-S[x['s']][1]*12,len(D[x['s']])-1);op+=x['d']*(D[x['s']][u,3]/x['px']-1)*x['w']-x['ec']-x['fd']
        eq.append(real+op)
    return np.array(eq),tr

def same(sc,atr,a,b,**k):
    """None when both calculators agree on every trade and every hour of a..b, otherwise what differs"""
    k={**k};k.setdefault('off',0);R=run(sc,atr,None,a,b,**k);e,tr=slow(sc,atr,a,b,**k);T=R['T'];ok=len(T)==len(tr) and np.allclose(R['E'],e,atol=1e-6)
    if ok and len(tr):
        x=sorted((q[0],q[2],q[3],round(float(q[5]),6)) for q in tr);y=sorted((int(q['s']),int(q['e5']),int(q['x5']),round(float(q['r']),6)) for q in T);ok=all(i[:3]==j[:3] and abs(i[3]-j[3])<1e-5 for i,j in zip(x,y))
    return f"{'같음' if ok else '다름'}: 매매 {len(T)}건 / {len(tr)}건, 가장 큰 차이 {np.abs(R['E']-e).max():.1e}"
