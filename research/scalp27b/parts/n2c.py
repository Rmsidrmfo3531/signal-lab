# Neon's question (b) turned round: 2026-12-01 ~ 12-26 as if Gate's share of the trade had not changed on 12-04 (prep2.py D). The learning rows end in September and are the same; what changes
# is who is among the 150 and the 100, the figures of turnover, and the costs by turnover
import os,sys,subprocess
M0=(2026-1970)*12+9;SEEDS=(0,10,20)
for sd in SEEDS if not os.environ.get('SKIP') else():
    for k in('g','n','f','net'):subprocess.run([sys.executable,'-u','lastq.py',k,str(M0)],check=True,env=dict(os.environ,SEED0=str(sd)))
from common import *
D0,D1=51840,52464;x_=lambda s:f'_{s}' if s else '';L_=lambda k,s:fit(np.load(f'{W}/p/q{M0}_{k}{x_(s)}.npz')['p']);FULL={s:mix(L_('n',s),L_('f',s),L_('net',s)) for s in SEEDS};LITE={s:clean(L_('g',s)) for s in SEEDS}
def dec(z,**k):R=runk(z,ATR,None,a=D0,b=D1,**{**RULE,**k});E=R['E'];T=R['T'];pk=np.maximum.accumulate(np.maximum(E,0));op=R['X6'][-1];return[100*E[-1],100*(pk-E).max(),len(T)/R['c'],100*(T['r']>0).mean(),1e4*T['r'].sum()/T['w'].sum(),100*(op[0]-op[1]-op[2]),100*(op[3]-op[4]-op[5]),100*(E[-1]-E[71])]
K4=dict(K=4,emode=0);print('== 12월 1~26일, 12-04 뒤에도 Gate의 거래대금 비중이 그 전 30일과 같았다면. 난수 세 벌 (0 / 10 / 20)')
for t,Z_,k in[('최종 · '+t,FULL,k) for t,k in(('지정가 (기본)',{}),('시장가',dict(emode=0)),('지정가 eps 0.1%',dict(eps=1e-3)),('지정가 비용 2배',TWICE),('시장가 비용 2배',dict(emode=0,**TWICE)))]+[('가벼운 모델 4시간 시장가 · '+t,LITE,{**K4,**k}) for t,k in(('익절 10%',{}),('익절 10%, 비용 2배',TWICE),('익절 없음',dict(tp=0)),('익절 없음, 비용 2배',dict(tp=0,**TWICE)))]:
    o=np.array([dec(Z_[sd],**k) for sd in SEEDS]);a=o.mean(0);print(f"  {t:44s} 수익 {' / '.join(f'{v:+.1f}' for v in o[:,0])} → 평균 {a[0]:+.1f}% 낙폭 {a[1]:.1f}% 매매 {a[2]:.0f}건 승률 {a[3]:.0f}% 건당 {a[4]:+.0f}bp 롱 {a[5]:+.1f} 숏 {a[6]:+.1f} | 12-04 뒤 몫 {a[7]:+.1f}",flush=True)
w=np.arange(D0-H0+72,D1-H0);print('12-04 뒤 상위 100에 들던 코인 수',round(float((J[w][:,:100]>=0).sum(1).mean()),1))
