# The lightest model for a paper ledger in Node, and the check that Node (node/gate_rank.mjs) makes the same figures, the same standing and the same scores as the study does.
# Learns twice with the code of the study: the fourth quarter's model again (what was over two days before 2026-10-01), whose December scores are compared, and one with everything up to
# 2026-12-26, which is the one a ledger that starts now would use. Writes both as files of trees, and December's candles, flows and funding as a server would read them.
import os,sys,base64
from learn import *
from sim import S,NM,YR
OUT=W+'/node';os.makedirs(OUT,exist_ok=True);D0=int(os.environ.get('D0',51840));M0=(2026-1970)*12+9;TREES=int(os.environ.get('TREES',250));BACK=760;STEP=int(os.environ.get('STEP',5))
SPOT={'sb4','sb24','sb168','ss24','ss168','ssd'};fi=[i for i,c in enumerate(COL) if c=='k' or c[2:] not in SPOT];FN=[COL[i] for i in fi];mo=MO[HR];b64=lambda a:base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()
def flat(ms):
    # the trees of lightgbm's own text file -> arrays. A child that is not negative is a node, else -1 - leaf
    root=[];F=[];G=[];TH_=[];L=[];R=[];V=[];used=sorted({int(f) for b in ms for f in np.flatnonzero(b.feature_importance('split'))});at={f:i for i,f in enumerate(used)}
    for b in ms:
        for blk in b.model_to_string().split('\nTree=')[1:]:
            kv=dict(l.split('=',1) for l in blk.split('\n\n')[0].split('\n')[1:] if '=' in l);n0=len(F);l0=len(V);lv=np.array(kv['leaf_value'].split(),np.float64)
            if int(kv['num_leaves'])<2:root.append(-1-l0);V+=lv.tolist();continue
            assert int(kv.get('num_cat',0))==0
            sf=np.array(kv['split_feature'].split(),int);th=np.array(kv['threshold'].split(),np.float64);dt=np.array(kv['decision_type'].split(),int);lc=np.array(kv['left_child'].split(),int);rc=np.array(kv['right_child'].split(),int);assert not (dt&1).any() and not ((dt>>2)&3==1).any()
            root.append(n0);F+=[at[f] for f in sf];G+=(((dt>>2)&3)*2+((dt>>1)&1)).tolist();TH_+=th.tolist();mv=lambda c:np.where(c>=0,c+n0,c-l0);L+=mv(lc).tolist();R+=mv(rc).tolist();V+=lv.tolist()
    return used,root,F,G,TH_,L,R,V
def export(name,sets,trained):
    # sets: [(hours, [booster, booster])]
    ms=[b for _,bs in sets for b in bs];used,root,F,G,TH_,L,R,V=flat(ms);o=[];a=0
    for h,bs in sets:n=sum(b.num_trees() for b in bs);o.append(dict(hours=h,trees=[a,a+n],bags=len(bs)));a+=n
    x=dict(v=1,name=name,trainedTo=trained,features=[FN[i] for i in used],sets=o,root=b64(np.array(root,np.int32)),feature=b64(np.array(F,np.uint16)),flags=b64(np.array(G,np.uint8)),threshold=b64(np.array(TH_,np.float64)),left=b64(np.array(L,np.int32)),right=b64(np.array(R,np.int32)),leaf=b64(np.array(V,np.float64)));json.dump(x,open(f'{OUT}/{name}.json','w'));print('model',name,'trees',len(root),'nodes',len(F),'figures used',len(used),'of',len(FN),'bytes',os.path.getsize(f'{OUT}/{name}.json'),flush=True);return x
def learn(name,end,gap,trained):
    sets=[]
    for h in(4,12,24):
        t,ok,s=target(h);M=big(T);w=M['w'];o=ok[w].reshape(-1);r=np.flatnonzero(np.repeat(w<end-h-gap,TOP)&o);ds=lgb.Dataset(M['X'][r][:,fi],t[w].reshape(-1)[r],params=B0,free_raw_data=True);ds.construct();ms=[lgb.train({**B0,'seed':sd+1+SD0},ds,TREES) for sd in range(2)];sets.append((h,ms));print(name,h,'rows',len(r),'up to',str(np.datetime64('2021-01-01T00')+np.timedelta64(int(H0+w[r[-1]//TOP]),'h')),tm(),flush=True)
    export(name,sets,trained);return sets
q4=int(np.flatnonzero(mo>=M0)[0]);A=learn('gate_rank_check',q4,48,'2026-09-28');B=learn('gate_rank_4h',T+100,0,'2026-12-26')
# December's rounds: every fifth hour, so that every hour of the day comes up
RD=np.arange(D0,NH+1,STEP);RD=RD[RD-H0<T];w=RD-H0;p={}
for nm_,sets in(('check',A),('4h',B)):
    P=[]
    for h,ms in sets:
        s=target(h)[2];v=np.concatenate([sum(b.predict(matrix(w[u:u+200],fi),num_threads=TH) for b in ms)/len(ms) for u in range(0,len(w),200)]).reshape(-1,TOP)*s[w];v[J[w]<=0]=np.nan;P.append(v.astype(np.float32))
    p[nm_]=np.stack(P,2)
Z=lambda p:(p-np.nanmean(p,1,keepdims=True))/(np.nanstd(p,1,keepdims=True)+1e-9)
try:
    k=np.load(f'{W}/kept/q{M0}_g.npz')['p'][w];q=sum(Z(p['check'][:,:,i]) for i in range(3));m=np.isfinite(k)&np.isfinite(q);print('scores of this learning against those of q1b: correlation',round(float(np.corrcoef(k[m],q[m])[0,1]),5))
except FileNotFoundError:print('no kept scores')
keep2=[i for i,a in enumerate(N2) if a not in SPOT];H1=D0-BACK
exp=dict(rounds=RD.tolist(),names=N,names2=[N2[i] for i in keep2],top=TOP);np.ascontiguousarray(X[w],np.float32).tofile(OUT+'/X.f32');np.ascontiguousarray(X2[w][:,:,keep2],np.float32).tofile(OUT+'/X2.f32');np.ascontiguousarray(Q[w],np.uint8).tofile(OUT+'/Q.u8');np.ascontiguousarray(Q2[w][:,:,keep2],np.uint8).tofile(OUT+'/Q2.u8');np.ascontiguousarray(J[w],np.int16).tofile(OUT+'/J.i16');[p[k].tofile(f'{OUT}/p_{k}.f32') for k in p]
# what the Node side starts from: candles, one file a listing, and what each coin was at the first hour of them
import pandas as pd
def state(s,h0,at):
    # the highest price, the slow means and the last 5m close and return of the hours before `at`
    H=np.load(f'{W}/h/{s}.npy',mmap_mode='r')[:at-h0];lc=pd.Series(np.log(H[:,3]));d=np.load(f'{W}/d/{s}.npy',mmap_mode='r');k=(at-h0)*12;c=float(d[k-1,3]);return dict(top=float(H[:,1].max()),means=[float(lc.ewm(span=v,adjust=False).mean().values[-1]) for v in(12,48,200,800)],last=dict(c=c,r=float(np.log(c)-np.log(float(d[k-2,3])))))
CB=[COL_.index(a) for COL_ in ['c qv n tb prem_o prem_c prem_h prem_l oi oiv tta ttp gla tkr sq stb'.split()] for a in 'c qv n tb prem_c oi oiv tta ttp gla tkr'.split()];coins=[];nb=0
for i,(s,h0,h1) in enumerate(S):
    if h1<=H1:continue
    g=NM[i];z=np.load(f'{W}/c/{s.rsplit(".",1)[0]}.npz');t=z['t'].astype(np.int64);m=(t>=max(H1,h0)*12)&(t<min(NH,h1)*12);np.asarray(t[m],np.int32).tofile(f'{OUT}/{i}.t');np.ascontiguousarray(z['x'][m],np.float32).tofile(f'{OUT}/{i}.x');o=float(np.load(f'{W}/d/{s}.npy',mmap_mode='r')[0,0]);c=dict(i=i,g=g,s=s,h0=int(h0),h1=int(h1),open=o,**(state(s,h0,H1) if h0<H1 else {}));f=f'{W}/b/{g}.npy'
    if os.path.exists(f):np.ascontiguousarray(np.load(f,mmap_mode='r')[H1-726:NH][:,CB],np.float32).tofile(f'{OUT}/{i}.b');c['b']=1
    c['f']=[[(a-1609459200)//3600,r] for a,r in json.load(open(f'{W}/f/{g}.json')) if (a-1609459200)//3600>=H1-726];coins.append(c);nb+=int(m.sum())
json.dump(dict(**exp,coins=coins,from_=int(H1),flowFrom=int(H1-726),nh=int(NH)),open(OUT+'/meta.json','w'));print('listings',len(coins),'candles',nb,'rounds',len(RD),tm(),flush=True)
# what a server needs of every coin that is there on 2026-12-26 24:00: when it began, its first price, the highest since, the slow means
st_={NM[i]:[int(h0),float(np.load(f'{W}/d/{s}.npy',mmap_mode='r')[0,0])]+(lambda q:[q['top']]+[round(v,12) for v in q['means']])(state(s,h0,NH)) for i,(s,h0,h1) in enumerate(S) if h1>=NH-24};json.dump(dict(at=int(NH),coins=st_),open(OUT+'/starts.json','w'));print('starts',len(st_),os.path.getsize(OUT+'/starts.json'))
import subprocess,shutil
os.makedirs(W+'/p',exist_ok=True)
for f in('gate_rank_check.json','gate_rank_4h.json','starts.json'):shutil.copy(f'{OUT}/{f}',W+'/p/'+f)
if os.environ.get('NODE','1')=='1':subprocess.run(['node',os.path.join(os.path.dirname(os.path.abspath(__file__)),'../node/check.mjs'),OUT],check=True)
