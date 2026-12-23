# 신호마다 진입 전에 끝난 4시간봉으로 매물대·지지저항 자리를 찾는다. 출력: <이름>.zn (N x 20): 불리한 쪽 12개, 유리한 쪽 6개 (첫 봉 시가 대비 가격 비율), 허용폭%, 4시간 변동폭%
import numpy as np,pandas as pd,glob,sys
D='/home/claude/signal-lab-reports/scalp-gate/slow-study/';B=14400000
f=[pd.read_csv(p,usecols=['symbol','t','open','high','low','close','volume_usd']) for p in sorted(glob.glob(D+'gate_4h_20*.csv.gz'))]
d=pd.concat(f).drop_duplicates(['symbol','t']).sort_values(['symbol','t'])
A={k.replace('_',''):(g.t.values.astype(np.int64),g[['open','high','low','close']].values.astype(float),np.nan_to_num(g.volume_usd.values.astype(float))) for k,g in d.groupby('symbol',sort=False)}
NB=180;W=3
def zones(sym,t):
    a=A.get(sym)
    if a is None:return None
    T,P,V=a;e=np.searchsorted(T,t-B,side='right');s=max(0,e-NB)      # t 전에 끝난 봉
    if e-s<60 or t-B-T[e-1]>=2*B:return None
    P=P[s:e];V=V[s:e];h,l,c=P[:,1],P[:,2],P[:,3];n=len(P);pc=np.r_[P[0,0],c[:-1]];atr=np.mean(np.maximum(h,pc)[-42:]-np.minimum(l,pc)[-42:])/c[-1]*100
    tol=max(.5,.25*atr)/100;z=[]
    # 지지·저항
    pv=[]
    for i in range(W,n-W):
        if h[i]>=h[i-W:i+W+1].max():pv.append((h[i],i))
        if l[i]<=l[i-W:i+W+1].min():pv.append((l[i],i))
    pv.sort();k=0
    while k<len(pv):
        j=k;grp=[pv[k]]
        while j+1<len(pv) and pv[j+1][0]<=grp[0][0]*(1+2*tol):j+=1;grp.append(pv[j])
        ix=sorted(g[1] for g in grp);cnt=1;last=ix[0]
        for q in ix[1:]:
            if q-last>=6:cnt+=1;last=q
        if cnt>=2:z.append((np.mean([g[0] for g in grp]),cnt,0))
        k=j+1
    # 거래량 매물대
    lo,hi=np.log(l.min()),np.log(h.max());w=max(.004,.25*atr/100);m=int(np.ceil((hi-lo)/w))
    if 5<=m<=2000 and V.sum()>0:
        ed=lo+w*np.arange(m+1);a1,b1=np.log(l)[:,None],np.log(h)[:,None];ov=np.clip(np.minimum(b1,ed[1:])-np.maximum(a1,ed[:-1]),0,None);R=ov.sum(1,keepdims=True);flat=R[:,0]<=1e-12
        x=(ov/np.where(R>1e-12,R,1)*V[:,None]).sum(0);
        for i in range(1,m-1):
            if x[i]>=x[i-1] and x[i]>x[i+1] and x[i]>=1.3*x.mean():z.append((np.exp(lo+w*(i+.5)),0,1))
    z.sort();out=[]
    for p,c1,v in z:
        if out and p<=out[-1][0]*(1+tol):q=out[-1];out[-1]=((q[0]+p)/2,q[1]+c1,q[2]+v)
        else:out.append((p,c1,v))
    return np.array(out),tol*100,atr
def table(H,p0,syms):
    N=len(H);O=np.full((N,20),np.nan)
    for i in range(N):
        r=zones(syms[i],H[i,0])
        if r is None:continue
        z,tol,atr=r;O[i,18]=tol;O[i,19]=atr
        if not len(z):continue
        x=z[:,0]/p0[i];s=H[i,1]
        # 불리한 쪽(롱이면 아래): 진입가보다 허용폭 안으로 유리한 쪽에 있는 것(지금 밟고 있는 자리)까지
        adv=np.sort(x[(1-x)*s>=-tol/100])[::-1] if s>0 else np.sort(x[(1-x)*s>=-tol/100]);fav=np.sort(x[(x-1)*s>tol/100]) if s>0 else np.sort(x[(x-1)*s>tol/100])[::-1]
        O[i,:min(12,len(adv))]=adv[:12];O[i,12:12+min(6,len(fav))]=fav[:6]
    return O
if __name__=='__main__':
    import json
    G='/home/claude/audit4y/grid/'
    for nm,mb in (('w5',120),('w1',481),('o1',481)):
        H=np.fromfile(G+nm+'.head').reshape(-1,24);N=len(H);bars=np.fromfile(G+nm+'.bars').reshape(N,mb,4);sy=json.load(open(G+nm+'.json'))['syms'];O=table(H,bars[:,0,0],[sy[int(k)] for k in H[:,10]]);O.tofile(nm+'.zn')
        dist=(1-O[:,:12])*H[:,1:2]*100;print(nm,N,'매물대 찾음',np.isfinite(O[:,18]).mean().round(3),'아래쪽 개수 중앙',np.median(np.isfinite(O[:,:12]).sum(1)),'첫 매물대 거리% 10/50/90',np.nanpercentile(dist[:,0],[10,50,90]).round(2),'둘째',np.nanpercentile(dist[:,1],[10,50,90]).round(2),'허용폭',np.nanmedian(O[:,18]).round(2),flush=True)
