import numpy as np,subprocess,sys,itertools,os
sys.path.insert(0,'/home/claude/audit4y/grid')
from lib import U,boot
G='/home/claude/audit4y/grid/';HZ='/home/claude/zone/'
DS={'c5':(2640,120,5,30),'d5':(2640,120,5,30),'e5':(2640,120,5,30),'w5':(16432,120,5,30),'w1':(2030,481,1,12),'o1':(3148,481,1,12)}
def cfg(st,add=0,spk=1.,zmin=.5,zmax=1.5,stop=0,tpm=0,tp=.8,hold=360,full=None,grid=0,up=2.):
    return f"{len(st)} {' '.join(map(str,st))} {add} {spk} {zmin} {zmax} {stop} {tpm} {tp} {hold} {hold/2 if full is None else full} {grid} {up}"
def go(cs,nm='w5',ps=7,zn=None,tag='a',xc=0,mk=None,src=None):
    N,mb,st,K=DS[nm];l=f'/tmp/z_{tag}.cfg';o=f'/tmp/z_{tag}.out';open(l,'w').write('\n'.join(cs)+'\n')
    r=subprocess.run([HZ+'z',nm,str(N),str(mb),str(st),str(K),str(ps),zn or (HZ+'sub/' if nm in('c5','d5','e5') else HZ)+nm+'.zn',l,o],cwd=src or (HZ+'sub/' if nm in('c5','d5','e5') else G),capture_output=True,text=True,env={**os.environ,'XC':str(xc),**({'MK':mk} if mk else {})});assert r.returncode==0,r.stderr
    X=np.fromfile(o,np.float32).reshape(len(cs),N,4).astype(float);return X[:,:,0],X[:,:,1].astype(int),X[:,:,2],X[:,:,3]
