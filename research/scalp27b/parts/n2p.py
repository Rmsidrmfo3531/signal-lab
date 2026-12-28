# Can this machine read Binance's public futures address at all? One plain request; when it says no, that is the answer
import requests
for u in('https://fapi.binance.com/fapi/v1/ping','https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=5m&limit=1'):
    try:r=requests.get(u,timeout=10);print('BINANCE',u.split('/')[3],r.status_code,r.text[:160].replace('\n',' '))
    except Exception as e:print('BINANCE',type(e).__name__)
