# How often does Gate.io itself send the ticker of a small coin? The paper comparison book counts a pause when two quotes of a coin are more than 15 seconds apart, and ten of its eleven finished trades have some.
# An independent line on another machine, 25 minutes: tickers (what the book hears) next to every trade and the best bid and ask of the same coins. For CO's Phase 1A review of 2026-12-29. Public channels only, no key
import asyncio,aiohttp,json,time,statistics as st,requests
H=3600;R='https://api.gateio.ws/api/v4/futures/usdt/';WS='wss://fx-ws.gateio.ws/v4/ws/usdt';MIN=25
t=requests.get(R+'tickers',timeout=30).json();t=[x for x in t if x['contract'].endswith('_USDT')];t.sort(key=lambda x:-float(x.get('volume_24h_settle') or 0));rank={x['contract']:i+1 for i,x in enumerate(t)}
mine=[c for c in('ICNT_USDT','BANK_USDT','FIGHT_USDT','MAGMA_USDT','ELSA_USDT','EDEN_USDT','INIT_USDT','BLESS_USDT') if c in rank]
C=mine+[t[i]['contract'] for i in(0,1,4,9,19,29,39,49,59,69,79,89,99,109,119,139,159,179,199) if t[i]['contract'] not in mine]
tick={c:[] for c in C};trade={c:[] for c in C};book={c:[] for c in C};odd={'one':0,'errors':[],'acks':[],'closed':0};lag=[]
async def line(channel,store,stop):
    while time.time()<stop:
        try:
            async with aiohttp.ClientSession() as s,s.ws_connect(WS,heartbeat=None,max_msg_size=0) as ws:
                await ws.send_json({'time':int(time.time()),'channel':channel,'event':'subscribe','payload':C});ping=time.time()
                while time.time()<stop:
                    if time.time()-ping>15:ping=time.time();await ws.send_json({'time':int(ping),'channel':'futures.ping'})
                    try:m=await ws.receive(timeout=1)
                    except asyncio.TimeoutError:continue
                    if m.type!=aiohttp.WSMsgType.TEXT:odd['closed']+=1;break
                    at=time.time()*1000;d=json.loads(m.data)
                    if d.get('error'):odd['errors'].append(str(d['error'])[:150])
                    if d.get('event')=='subscribe':odd['acks'].append((channel,str(d.get('result'))[:60]))
                    if d.get('channel')!=channel or d.get('event')!='update':continue
                    store(d,at)
        except Exception as e:odd['errors'].append(repr(e)[:150]);await asyncio.sleep(1)
def tickers(d,at):
    for x in(d['result'] if isinstance(d['result'],list) else [d['result']]):
        c=x['contract']
        if c in tick:
            if not(x.get('last') and x.get('mark_price')):odd['one']+=1
            tick[c].append((at,float(x['last']),float(x['mark_price']),x.get('t'),d.get('time_ms')))
def trades(d,at):
    for x in d['result']:
        if x['contract'] in trade:trade[x['contract']].append((at,float(x['price']),float(x.get('create_time_ms') or 0)))
def books(d,at):
    x=d['result'];c=x.get('s')
    if c in book:book[c].append((at,float(x['b'] or 0),float(x['a'] or 0)))
async def beat(stop):
    while time.time()<stop:
        a=time.time();await asyncio.sleep(.25);lag.append((time.time()-a-.25)*1000)
async def main():
    stop=time.time()+MIN*60;await asyncio.gather(line('futures.tickers',tickers,stop),line('futures.trades',trades,stop),line('futures.book_ticker',books,stop),beat(stop))
a0=time.time()*1000;asyncio.run(main());a1=time.time()*1000
print('LISTEN minutes',round((a1-a0)/6e4,1),'coins',len(C),'odd',{**odd,'acks':odd['acks'][:4],'errors':odd['errors'][:4]},'own loop late ms: p99',round(sorted(lag)[int(len(lag)*.99)],1),'max',round(max(lag),1),flush=True)
q=lambda l,p:sorted(l)[min(len(l)-1,int(len(l)*p))] if l else None
al=[0,0,0,0]
for c in C:
    x=tick[c]
    if len(x)<3:print('TICK',c,'rank',rank[c],'pushes',len(x));continue
    g=[(b[0]-a[0],a,b) for a,b in zip(x,x[1:])];big=[y for y in g if y[0]>15000]
    # what went on in the pauses
    held=[(sum(1 for k in trade[c] if a[0]<k[0]<=b[0]-50),[k[1] for k in trade[c] if a[0]<k[0]<=b[0]-50],sum(1 for k in book[c] if a[0]<k[0]<=b[0]-50),a,b,w) for w,a,b in big]
    withtrade=[h for h in held if h[0]>0];move=[max(abs(p/h[3][1]-1) for p in h[1])*1e4 for h in withtrade]
    chg=sum(1 for w,a,b in g if a[1]!=b[1]);mk=sum(1 for w,a,b in g if a[2]!=b[2]);none=sum(1 for w,a,b in g if a[1]==b[1] and a[2]==b[2])
    al[0]+=len(g);al[1]+=len(big);al[2]+=len(withtrade);al[3]+=sum(w for w,_,_ in big)
    ex=[a-float(e) for a,_,_,e,_ in x if e];fr=[a-float(f) for a,_,_,_,f in x if f]
    print('TICK',c,'rank',rank[c],'pushes',len(x),'trades',len(trade[c]),'book',len(book[c]),'| seconds between: median',round(q([w for w,_,_ in g],.5)/1000,2),'p95',round(q([w for w,_,_ in g],.95)/1000,1),'max',round(max(w for w,_,_ in g)/1000,1),
      '| over 15 s:',len(big),'with trades inside',len(withtrade),'largest price move inside bp',round(max(move),1) if move else None,'| pushes with a new last',chg,'new mark',mk,'neither',none,'same ms',sum(1 for w,_,_ in g if w<1),
      '| t field',len(ex),'lag ms median',round(st.median(ex)) if ex else None,'max',round(max(ex)) if ex else None,'frame lag',round(st.median(fr)) if fr else None,flush=True)
print('ALL intervals',al[0],'over 15 s',al[1],'with trades inside',al[2],'seconds in them',round(al[3]/1000))
for c in mine[:4]:
    x=tick[c];print('ROWS',c,[(round((y[0]-a0)/1000,1),y[1],y[2],y[3]) for y in x[:8]],[(round((y[0]-a0)/1000,1),y[1]) for y in trade[c][:8]])
from decimal import Decimal as D
for s,at in(('RESOLV_USDT',1767552900),('HANA_USDT',1769484000),('UAI_USDT',1784115600)):
    r=requests.get(R+'candlesticks',params={'contract':s,'interval':'1h','from':(at-20*H)//H*H,'to':at//H*H-1},timeout=30).json();k=[(int(x['t']),D(x['h']),D(x['l']),D(x['c'])) for x in r][-15:]
    tr=[max(b[1]-b[2],abs(b[1]-a[3]),abs(b[2]-a[3])) for a,b in zip(k,k[1:])];print('ATRAPI',s,'candles',len(r),'last',(k[-1][0]-at//H*H)//H,f'{sum(tr)/14/k[-1][3]*100:.10f}')
