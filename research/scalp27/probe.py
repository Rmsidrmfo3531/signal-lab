import requests,gzip,io,re,time,zipfile
G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/';B='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision'
def go(u,**k):
    t=time.time()
    try:r=requests.get(u,timeout=40,**k);return r,time.time()-t
    except Exception as e:print('ERR',u[:90],repr(e)[:160]);return None,0
r,t=go(G,params={'list-type':'2','prefix':'futures_usdt/candlesticks_5m/202611/','max-keys':'5'})
print('list',r is not None and r.status_code,round(t,2),r is not None and re.findall(r'<Key>([^<]+)</Key><LastModified>([^<]+).*?<Size>(\d+)',r.text)[:5], r.text[:200] if r is not None and r.status_code!=200 else '')
r,t=go(G,params={'list-type':'2','prefix':'futures_usdt/','delimiter':'/'});print('kinds',r is not None and re.findall(r'<Prefix>([^<]+)</Prefix>',r.text)[:20])
for k in ('candlesticks_5m/202611/BTC_USDT-202611','candlesticks_1h/202611/BTC_USDT-202611','funding_applies/202611/BTC_USDT-202611','candlesticks_1m/202612/BTC_USDT-20261220','candlesticks_5m/202612/BTC_USDT-20261220'):
    r,t=go(G+'futures_usdt/'+k+'.csv.gz')
    if r is not None:print(k,r.status_code,len(r.content),round(t,2),(gzip.decompress(r.content)[:160] if r.status_code==200 else r.text[:120]))
r,t=go('https://download.gatedata.org/futures_usdt/candlesticks_5m/202611/BTC_USDT-202611.csv.gz');print('gatedata',r is not None and r.status_code)
r,t=go('https://api.gateio.ws/api/v4/futures/usdt/contracts/BTC_USDT');print('gate api',r is not None and (r.status_code,r.text[:80]))
r,t=go(f'{B}/data/futures/um/monthly/klines/BTCUSDT/5m/BTCUSDT-5m-2026-11.zip');print('binance',r is not None and (r.status_code,len(r.content),round(t,2)))
if r is not None and r.status_code==200:z=zipfile.ZipFile(io.BytesIO(r.content));print(z.read(z.namelist()[0])[:300])
