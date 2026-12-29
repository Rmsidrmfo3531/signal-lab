# Candles (last traded price and mark price) around the seventeen orders of the paper book `recover`, to see whether the pauses in its quotes changed a result; and what Gate.io's `to` means for the 1h candles of n2v.
# For CO's Phase 1A review of 2026-12-29. Public API reads only
import requests,json,time,gzip,base64,hashlib
A='https://api.gateio.ws/api/v4/futures/usdt/candlesticks';M=60
# coin, close of the signal, last moment of interest (exit or end of the wait)
S=[('MAGMA_USDT',1798344300,1798346100),('MAGMA_USDT',1798355400,1798361138),('MAGMA_USDT',1798365300,1798371522),('BLESS_USDT',1798383300,1798385100),('MAGMA_USDT',1798396200,1798398000),('ICNT_USDT',1798411800,1798420442),('ELSA_USDT',1798439100,1798441275),('ICNT_USDT',1798443300,1798445100),('BANK_USDT',1798451400,1798452784),('ICNT_USDT',1798470900,1798473196),('ICNT_USDT',1798498200,1798500307),('FIGHT_USDT',1798518300,1798520100),('BANK_USDT',1798519500,1798526702),('INIT_USDT',1798527300,1798529100),('EDEN_USDT',1798532100,1798532297),('FIGHT_USDT',1798541100,1798542620),('FIGHT_USDT',1798544700,1798546568)]
def get(**p):
    for a in range(5):
        r=requests.get(A,params=p,timeout=30)
        if r.status_code==200:return r.json()
        e=r.text[:120];time.sleep(1.5*(a+1))
    return e
out=[];note=[]
now=time.time()
for s,a,b in S:
    a0=a-10*M;b0=b+15*M;row={'symbol':s,'close':a,'end':b}
    for name,c in(('last',s),('mark','mark_'+s)):
        for i,w in(('1m',60),('10s',10)):
            if now-a0>9900*w:continue
            k=[];t=a0//w*w
            while t<=b0:
                r=get(contract=c,interval=i,**{'from':t,'to':min(b0,t+900*w)});time.sleep(.12)
                if not isinstance(r,list):note.append((s,name,i,r));break
                k+=[[int(x['t']),float(x['o']),float(x['h']),float(x['l']),float(x['c']),float(x.get('v') or 0)] for x in r];t+=901*w
            seen={x[0]:x for x in k};row[name+i]=[seen[x] for x in sorted(seen)]
    out.append(row)
z=gzip.compress(json.dumps(out,separators=(',',':')).encode(),9);d=json.dumps(out,separators=(',',':')).encode();t=base64.b64encode(z).decode()
print('FILE','quotes.json',len(d),hashlib.sha256(d).hexdigest(),len(t))
for i in range(0,len(t),20000):print('| '+t[i:i+20000])
print('END quotes.json')
print('NOTE',note[:10])
for s,at in(('RESOLV_USDT',1767552900),('HANA_USDT',1769484000),('UAI_USDT',1784115600)):
    H=3600
    for to in(at//H*H-H,at//H*H,at):
        r=get(contract=s,interval='1h',**{'from':(at-20*H)//H*H,'to':to})
        print('API',s,'to-close',(to-at//H*H)//H,'rows',len(r),'first',(r[0]['t']-(at//H*H))/H,'last',(r[-1]['t']-(at//H*H))/H,'last o h l c',[r[-1][x] for x in 'ohlc'],flush=True)
