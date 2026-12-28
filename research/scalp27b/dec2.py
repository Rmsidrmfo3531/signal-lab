# The archive has no five-minute bars of 2026-12-01 ~ 12-11 yet, and holes later on. They come from Gate's public candle list; where the archive has
# a bar it stays as it is, and the two are compared wherever both have one.
import os,sys,json,time,numpy as np,requests
from concurrent.futures import ThreadPoolExecutor
W=os.environ['DATA'];T0=1609459200;DEC=1796083200;END=1798329600;A='https://api.gateio.ws/api/v4/futures/usdt/';I=json.load(open(W+'/info.json'));names=json.load(open(W+'/sets.json'))['B'];S=requests.Session();S.mount('https://',requests.adapters.HTTPAdapter(pool_maxsize=32))
def api(p,**a):
    for i in range(8):
        try:
            r=S.get(A+p,params=a,timeout=30)
            if r.status_code==200:return r.json()
            if r.status_code in(400,404):return None
        except Exception:pass
        time.sleep(1+i)
    return None
def one(s):
    o=[]
    for a in range(DEC,END,1500*300):
        # the last bar of an answer is cut off at the moment `to` (it comes back flat and without trade): one bar more is asked for and dropped
        z=min(a+1500*300,END);r=api('candlesticks',contract=s,interval='5m',**{'from':a,'to':z})
        if r is None:return s,None
        o+=[q for q in r if int(q['t'])<z]
    if not o:return s,np.zeros((0,6))
    x=np.array([[float(q['t']),float(q['v']),float(q['c']),float(q['h']),float(q['l']),float(q['o'])] for q in o]);x=x[(x[:,0]>=DEC)&(x[:,0]<END)&(x[:,2:6]>0).all(1)];_,i=np.unique(x[:,0],return_index=True);return s,x[i]
if __name__=='__main__':
    t0=time.time();live={c['name'] for c in api('contracts')};todo=[s for s in names if s in live];print('coins of the study that trade now',len(todo),flush=True);n=0;D=[];V=[];gone=[];holes=0;last={}
    with ThreadPoolExecutor(8) as e:
        for s,x in e.map(one,todo):
            z=np.load(f'{W}/c/{s}.npz');t,y=z['t'],z['x'];had=(t>=(DEC-T0)//300).sum()
            if x is None:gone.append(s);continue
            tt=((x[:,0]-T0)//300).astype(np.int64);v=x[:,1]*x[:,2]*I[s][2];new=np.stack([x[:,5],x[:,3],x[:,4],x[:,2],v],1).astype(np.float32);k=np.searchsorted(t,tt);both=(k<len(t));both[both]&=t[k[both]]==tt[both]
            if both.any():
                a,b=y[k[both]],new[both];D.append((s,float(np.abs(np.log(a[:,:4]/b[:,:4])).max()),int(both.sum())));m=(a[:,4]>0)|(b[:,4]>0)
                if m.any():V.append(float(np.median(np.abs(a[m,4]-b[m,4])/np.maximum(a[m,4],b[m,4]))))
            add=~both;t2=np.r_[t,tt[add]];y2=np.r_[y,new[add]];o=np.argsort(t2,kind='stable');np.savez(f'{W}/c/{s}.npz',t=t2[o].astype(np.int32),x=y2[o]);n+=int(add.sum());holes+=int((tt[add]>=(DEC-T0)//300+11*288).sum());I[s][1]=int(t2.max());last[s]=int((t2>=(DEC-T0)//300).sum())
    json.dump(I,open(W+'/info.json','w'));D.sort(key=lambda a:-a[1]);print('bars added',n,'of which in holes after 12-12',holes,'coins without an answer',gone,'| compared with the archive: coins',len(D),'bars',sum(a[2] for a in D),'largest differences in price (log)',D[:8],'coins off by more than 0.1 %',sum(a[1]>1e-3 for a in D),'middle difference in traded money',round(float(np.median(V)),6),round(time.time()-t0));c=np.array(list(last.values()));print('bars in December per coin: all',26*288,'coins with all of them',int((c>=26*288-1).sum()),'less than half',int((c<13*288).sum()),'BTC',last.get('BTC_USDT'))
