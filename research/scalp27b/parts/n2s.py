# INIT, GT and PI have no pair on Binance in the ledger's first round (2026-12-29): is there one in Binance's public archive, until when, and at what price beside Gate.io's? Public reads only
import requests,re,io,zipfile,datetime
S3='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision'
def ls(prefix):
    out=[];m=''
    while True:
        t=requests.get(S3,params={'delimiter':'/','prefix':prefix,'marker':m},timeout=30).text;k=re.findall(r'<Key>([^<]+)</Key>',t);out+=k
        if '<IsTruncated>true' not in t or not k:return out
        m=k[-1]
for b in('INIT','GT','PI','LSK'):
    d=[k for k in ls(f'data/futures/um/daily/klines/{b}USDT/1h/') if k.endswith('.zip')];mo=[k for k in ls(f'data/futures/um/monthly/klines/{b}USDT/1h/') if k.endswith('.zip')]
    print('ARCHIVE',b,'일별',len(d),d[-1][-14:-4] if d else None,'월별',mo[0][-11:-4] if mo else None,'~',mo[-1][-11:-4] if mo else None,flush=True)
    if not d:continue
    z=zipfile.ZipFile(io.BytesIO(requests.get('https://data.binance.vision/'+d[-1],timeout=30).content));rows=[l.split(',') for l in z.read(z.namelist()[0]).decode().strip().split('\n') if l[0].isdigit()]
    a=int(rows[0][0])//1000;g={int(k['t']):k for k in requests.get('https://api.gateio.ws/api/v4/futures/usdt/candlesticks',params={'contract':b+'_USDT','interval':'1h','from':a,'to':a+86400},timeout=30).json()}
    for r in rows[::4]:
        k=g.get(int(r[0])//1000);print('PRICE',b,datetime.datetime.utcfromtimestamp(int(r[0])//1000).strftime('%m-%d %H'),'바이낸스',r[4],'거래대금',round(float(r[7])),'| Gate',k and k['c'],k and k.get('sum'),'차이',k and f"{100*(float(k['c'])/float(r[4])-1):+.2f}%")
c=requests.get('https://api.gateio.ws/api/v4/futures/usdt/contracts/INIT_USDT',timeout=30).json();print('GATE INIT',{k:c.get(k) for k in('status','in_delisting','launch_time','funding_rate','funding_interval','mark_price','index_price','last_price','leverage_max')})
b=requests.get('https://api.gateio.ws/api/v4/futures/usdt/order_book',params={'contract':'INIT_USDT','limit':5},timeout=30).json();print('BOOK',b.get('asks'),b.get('bids'))
