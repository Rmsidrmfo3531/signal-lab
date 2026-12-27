# would the measures have been the same without knowing what came after? the real bars are cut off at three hours, everything is worked out again and compared
import os,sys,json,subprocess,shutil,numpy as np
LAST=int(os.environ.get('LAST',6000));F=os.environ['DATA'];HM=os.environ.get('A1HOME','/home/runner');R=HM+'/bars';C=HM+'/cut';hour=lambda y,m,d,h:int((np.datetime64(f'{y}-{m:02d}-{d:02d}')-np.datetime64('2021-01-01')).astype(int))*24+h
shutil.rmtree(F+'/d',ignore_errors=True);X=np.load(F+'/X.npy',mmap_mode='r');J=np.load(F+'/J.npy');S=json.load(open(F+'/segs.json'));N=json.load(open(F+'/names.json'));X2=np.load(F+'/X2.npy',mmap_mode='r');N2=json.load(open(F+'/names2.json'))
for cut in([int(a) for a in os.environ['CUTS'].split()] if 'CUTS' in os.environ else (hour(2023,5,17,13),hour(2025,8,9,6),hour(2026,10,21,19))):
    shutil.rmtree(C,ignore_errors=True);os.makedirs(C);os.symlink(R+'/c',C+'/c');os.makedirs(C+'/f');os.makedirs(C+'/b')
    for a in os.listdir(R+'/f'):x=json.load(open(f'{R}/f/{a}'));json.dump([z for z in x if z[0]<=1609459200+cut*3600],open(f'{C}/f/{a}','w'))
    e=dict(os.environ,DATA=C,NH=str(cut));print(subprocess.run([sys.executable,'hour.py'],env=e,capture_output=True,text=True).stdout.split('\n')[0]);shutil.rmtree(C+'/d')
    for a in os.listdir(F+'/b'):
        if a.endswith('.npy'):x=np.load(f'{F}/b/{a}');x[cut:]=np.nan;np.save(f'{C}/b/{a}',x)
    json.dump(N,open(C+'/names.json','w'))
    open(HM+'/cut.py','w').write(f"""
import sys,os,json,numpy as np;sys.path.insert(0,'{os.getcwd()}');LAST={LAST}
import feat
from multiprocessing import Pool
def none(i):
    # no bars after the hour exist, so there are no results either
    f=np.load;q=feat.np.load
    def ld(p,*a,**k):
        if '/d/' in str(p):return np.zeros((1,5),np.float32)+1
        return f(p,*a,**k)
    feat.np.load=ld
    try:n,m,x,y=feat.make(i)
    finally:feat.np.load=q
    return i,n,m,x
if __name__=='__main__':
    J=feat.J;ii=sorted(set(J[-1][J[-1]>=0].tolist())|set(J[-LAST//3][J[-LAST//3]>=0].tolist()));out={{}}
    with Pool(4) as p:
        for i,n,m,x in p.imap_unordered(none,ii):out[f'm{{i}}']=m;out[f'x{{i}}']=x
    np.savez('{HM}/cut.npz',**out,names=np.array(n))
""")
    # the flow measures keep their full length; what came after the hour has been taken out of the files
    open(HM+'/cutb.py','w').write(f"""
import sys,os,json,numpy as np;sys.path.insert(0,'{os.getcwd()}');LAST={LAST}
import feat2
from multiprocessing import Pool
if __name__=='__main__':
    J=feat2.J;ii=sorted(set(J[-1][J[-1]>=0].tolist())|set(J[-LAST//3][J[-LAST//3]>=0].tolist()));g=sorted(set(feat2.NM[i] for i in ii));o2={{}}
    with Pool(4) as p:
        for c,(a,m,x) in enumerate(p.imap_unordered(feat2.make,g)):
            if m is not None:o2[f'm{{c}}']=m;o2[f'x{{c}}']=x
    np.savez('{HM}/cut2.npz',**o2)
""")
    r=subprocess.run([sys.executable,HM+'/cut.py'],env=dict(e,PYTHONPATH='.'),capture_output=True,text=True);print(r.stderr[-600:]);r=subprocess.run([sys.executable,HM+'/cutb.py'],env=dict(e,PYTHONPATH='.',NH='51840'),capture_output=True,text=True);print(r.stderr[-600:]);Jc=np.load(C+'/J.npy');Sc=json.load(open(C+'/segs.json'));n=len(Jc);nf=[a[0] for a in S]+[''];nc=[a[0] for a in Sc]+[''];w=np.arange(max(0,n-LAST),n);same=sum([nf[a] for a in J[i]]==[nc[a] for a in Jc[i]] for i in w)
    z=np.load(HM+'/cut.npz');bad={};tot=0
    for k in z.files:
        if k[0]!='x':continue
        m=z['m'+k[1:]];x=z[k];q=m[:,0]>=n-LAST;m=m[q];x=x[q]
        if not len(m):continue
        y=np.array(X[m[:,0],m[:,1]]);d=np.abs(np.nan_to_num(x,nan=9e9)-np.nan_to_num(y,nan=9e9))>2e-4*np.maximum(1,np.abs(np.nan_to_num(y)));tot+=d.size
        for f in np.flatnonzero(d.any(0)):bad[N[f]]=bad.get(N[f],0)+int(d[:,f].sum())
    z=np.load(HM+'/cut2.npz');b2={};t2=0
    for k in z.files:
        if k[0]!='x':continue
        m=z['m'+k[1:]];x=z[k];q=(m[:,0]>=n-LAST)&(m[:,0]<n);m=m[q];x=x[q]
        if not len(m):continue
        y=np.array(X2[m[:,0],m[:,1]])[:,:x.shape[1]];d=np.abs(np.nan_to_num(x,nan=9e9)-np.nan_to_num(y,nan=9e9))>2e-4*np.maximum(1,np.abs(np.nan_to_num(y)));t2+=d.size
        for f in np.flatnonzero(d.any(0)):b2[N2[f]]=b2.get(N2[f],0)+int(d[:,f].sum())
    print(f"자른 시각 {np.datetime64('2021-01-01T00')+np.timedelta64(cut,'h')}: 같은 코인 줄 {same}/{len(w)}, 가격 지표 {tot}칸 가운데 다름 {sum(bad.values())} {bad}, 수급 지표 {t2}칸 가운데 다름 {sum(b2.values())} {b2}",flush=True)
