from zl import *
LD={'4·2·4·6(지금)':(4,2,4,6),'4·4·4·4':(4,4,4,4),'1·2·4·9':(1,2,4,9),'1·1·2·4·8':(1,1,2,4,8),'1·1·2·3·4·5':(1,1,2,3,4,5),'1·1·1·2·3·4·4':(1,1,1,2,3,4,4),'한 번에':(16,)}
AD={'간격(지금)':dict(add=0,spk=1.),'간격 0.6배':dict(add=0,spk=.6),'매물대만':dict(add=1,zmin=.5),'매물대만(촘촘)':dict(add=1,zmin=.25),'매물대 없으면 간격':dict(add=2,zmin=.5,zmax=1.5)}
ST={'손절 지금':0,'매물대 끝나면 손절':1,'첫 매물대 깨지면 손절':2}
TP={'익절 지금':0,'저항에서 익절':1}
C=[]
for l,a,s,t in itertools.product(LD,AD,ST,TP):
    if l=='한 번에' and (a!='간격(지금)' or s=='매물대 끝나면 손절'):continue
    C.append(((l,a,s,t,'6시간'),cfg(LD[l],stop=ST[s],tpm=TP[t],**AD[a])))
for l,a,h in itertools.product(LD,AD,(30,60)):
    if l=='한 번에' and a!='간격(지금)':continue
    C.append(((l,a,'손절 지금','익절 지금',f'{h}분'),cfg(LD[l],hold=h,**AD[a])))
for l,s,u in itertools.product(('4·2·4·6(지금)','4·4·4·4','1·2·4·9','1·1·2·4·8','1·1·2·3·4·5','1·1·1·2·3·4·4'),(1.,.6),(1.,.6)):
    C.append(((l,f'순환매 간격{s:g}·반등{u:g}','손절 지금','익절 지금','6시간'),cfg(LD[l],spk=s,grid=1,up=u)))
NM=[c[0] for c in C];CF=[c[1] for c in C]
