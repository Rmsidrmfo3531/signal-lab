# The model a paper ledger would use, what it has to know of every coin, and two cases for its tests, written into the log of this job (compressed, as text) because the files of a job cannot be fetched from everywhere.
# Everything is made and checked by n2m.py in the same job
import os,sys,gzip,hashlib
HERE=os.path.dirname(os.path.abspath(__file__));exec(open(HERE+'/n2m.py').read())
def say(name,data):
    z=gzip.compress(data,9,mtime=0);t=base64.b64encode(z).decode();print(f'FILE {name} {len(data)} {hashlib.sha256(data).hexdigest()} {len(t)}');[print('| '+t[i:i+4000]) for i in range(0,len(t),4000)];print('END '+name,flush=True)
say('gate_rank_4h.json',open(OUT+'/gate_rank_4h.json','rb').read())
s=json.load(open(OUT+'/starts.json'));s['coins']={k:[v[0]]+[float(f'{a:.12g}') for a in v[1:]] for k,v in s['coins'].items()};say('gate_rank_starts.json',json.dumps(s,separators=(',',':')).encode())
# the figures of two rounds with what the trees said, and the candles, flows and funding of one coin and of BTC with what the study made of them
F32=lambda a:base64.b64encode(np.ascontiguousarray(a,np.float32).tobytes()).decode();n2=[N2[i] for i in keep2];fx=dict(rounds=[],coin=None);rd=[int(len(RD)*.3),len(RD)-3]
for r in rd:
    k=int((J[w[r]]>=0).sum());fx['rounds'].append(dict(hour=int(RD[r]),names=[NM[i] for i in J[w[r]][:k]],price=F32(X[w[r]][:k]),flow=F32(X2[w[r]][:k][:,keep2]),parts=F32(p['4h'][r][:k])))
r=rd[1];hh=int(RD[r]);want=[i for i in J[w[r]][:60] if i>0 and S[i][1]<hh-900 and np.isfinite(X2[w[r]][list(J[w[r]]).index(i)][keep2]).all()][20];case={}
for key,i in(('btc',0),('coin',int(want))):
    s_,h0,h1=S[i];a=hh-724;z=np.load(f'{W}/c/{s_.rsplit(".",1)[0]}.npz');t=z['t'].astype(np.int64);m=(t>=a*12)&(t<hh*12);x=dict(name=NM[i],from_=int(h0),open=float(np.load(f'{W}/d/{s_}.npy',mmap_mode='r')[0,0]),first=int(a),t=base64.b64encode((t[m]-a*12).astype(np.int32).tobytes()).decode(),x=F32(z['x'][m]),**state(s_,h0,a),funding=[[(q-1609459200)//3600,v] for q,v in json.load(open(f'{W}/f/{NM[i]}.json')) if a-10<(q-1609459200)//3600<=hh])
    if key=='coin':j=list(J[w[r]]).index(i);x['flow']=F32(np.load(f'{W}/b/{NM[i]}.npy',mmap_mode='r')[hh-726:hh][:,CB]);x['price_']=F32(X[w[r]][j]);x['flow_']=F32(X2[w[r]][j][keep2])
    case[key]=x
fx['coin']=dict(hour=hh,**case);say('gate_rank_study.json',json.dumps(fx,separators=(',',':')).encode())
