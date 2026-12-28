# Does the paper ledger (node/gate_rank_paper.mjs) trade as the study's calculator does? December's rounds at 02, 06, 10 … UTC: the ledger reads the same candles through its own code, minute by minute, and is
# filled at the open price without any slip; its trades are held against those of smx.c with the same model. n2m.py makes the model, the scores and the files
import os,sys,json,subprocess
HERE=os.path.dirname(os.path.abspath(__file__));os.environ.update(STEP='4',D0='51842',NODE='0');exec(open(HERE+'/n2m.py').read())
from simx import run
z=np.full((T,TOP),np.nan,np.float32);z[w]=sum(Z(p['check'][:,:,i]) for i in range(3));R=run(z,ATR,None,D0,NH,off=2,N=12,K=4,in_=24,out=45,emode=0,tp=.1,stop=.3);R2=run(z,ATR,None,D0,NH,off=2,N=12,K=4,in_=24,out=45,emode=0,tp=0,stop=.3)
row=lambda t:[NM[t['s']],int(t['d']),int(t['e5']),int(t['x5']),chr(t['why']),float(t['px']),float(t['xp']),float(t['fd']/t['w']),float(t['r']/t['w'])]
json.dump({'tp':[row(t) for t in R['T']],'run':[row(t) for t in R2['T']],'end':{'tp':100*float(R['E'][-1]),'run':100*float(R2['E'][-1])}},open(OUT+'/sim.json','w'));print('study trades',len(R['T']),len(R2['T']),'sum %',round(100*float(R['E'][-1]),2),round(100*float(R2['E'][-1]),2),flush=True)
subprocess.run(['node',HERE+'/../node/replay.mjs',OUT],check=True)
