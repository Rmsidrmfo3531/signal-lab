// 매물대·추매 방식 계산기. 봉 안 움직임과 비용은 기존 eng5.h와 같다. 사용: z 자료이름 N mb 분 K 씨앗 매물대파일 설정목록 출력
#include "/home/claude/audit4y/grid/eng5.h"
#include <omp.h>
#define NZ 20
typedef struct{int ns;double st[8],sum;int add;double spk,zmin,zmax;int stop;double brk;int tpm;double tp;double hold,full;int grid;double up;}Z; // add 0 간격 1 매물대만 2 매물대 없으면 간격
static double XC=0;static float*MK=NULL;
typedef struct{int m,why;double at,end;double tf[8];double used;}R;
static double nxt(const Z*c,double d,double lf,double sp,const double*z){
 double a=lf*(1-d*sp/100);if(c->add==0)return a;double lim=lf*(1-d*c->zmin*sp/100);
 for(int k=0;k<12&&z[k]==z[k];k++)if(d*(lim-z[k])>=0){if(c->add==2&&d*(lf*(1-d*c->zmax*sp/100)-z[k])>0)return a;return z[k];}
 return c->add==2?a:NAN;}
static double runz(const Data*D,int i,const Z*c,const double*z,R*O){
 const double*h=D->head+(size_t)i*HC,*T=D->time+(size_t)i*D->mb,*B=D->bars+(size_t)i*D->mb*4;const float*P=D->path+(size_t)i*D->mb*D->K;const float*E=D->hl+(size_t)i*D->mb*D->K*2;
 const int n=(int)h[9],K=D->K;const double d=h[1],lev=h[3],atr=h[4]>0?h[4]:NAN,dt=D->step*60000.0/K,cE=14.5e-4+XC,cA=6e-4+XC,cR=12e-4+XC,cS=35e-4+XC,FE=.00047,fr=.0001;
 double base=isnan(atr)?3:fmax(3,atr*1.1),cap=.45*75/lev,sp=fmin(base,cap)*c->spk,u=100.0/c->sum;
 double px=B[0]*(1+d*cE),q=c->st[0]*u*lev/px,avg=px,lf=px,la=T[0],fee=px*q*FE,fund=0,real=0,pk=0,be=0,rat=0,at=T[0];int m=1,rn=0;double tp,fl,np;O->tf[0]=at;O->at=at;double used=c->st[0]*u;
 #define LV {double tpn=c->tp;tp=avg*(1+d*(TK+RES+tpn/100))/(1-d*TK);if(c->tpm==1){double w=NAN;for(int k=12;k<18&&z[k]==z[k];k++)if(d*(z[k]-tp)>=0){w=z[k];break;}double far=avg*(1+d*.05);tp=w==w&&d*(far-w)>=0?w:avg*(1+d*c->up/100);}\
  np=m<c->ns?nxt(c,d,lf,sp,z):NAN;double lp=((c->ns>1&&m>=c->ns)?60.:75.)/100/lev;fl=avg*(1-d*lp);\
  if(c->stop==1&&!(np==np)&&c->ns>1){double f=lf*(1-d*.015);if(d*(f-fl)>0)fl=f;}\
  if(c->stop==2&&z[0]==z[0]){double w=NAN;for(int k=0;k<12&&z[k]==z[k];k++)if(d*(px-z[k])/px>=.003){w=z[k];break;}if(w==w&&d*(w-px*(1-d*2*sp/100))>=0){double f=w*.0+w*(1-d*.01);if(d*(f-fl)>0)fl=f;}}}
 LV
 double b5=-1,o5=0,h5=0,l5=0,p=B[0];
 #define FIN(ex,qq,wy,tt) {double _e=(ex),_q=(qq);fee+=_e*_q*FE;double x=real+d*(_e-avg)*_q-fee-fund;O->m=m;O->why=wy;O->end=(tt);O->used=used;return x;}
 #define DELAY(cc) (m+1>=3&&({double _h=h5>(cc)?h5:(cc),_l=l5<(cc)?l5:(cc),_r=_h-_l;_r>0&&_r/o5*100>=.5&&d*(o5-(cc))/_r>.65;}))
 #define ADD(f0,tt) {double f=(f0)*(1+d*cA),aq=c->st[m]*u*lev/f;avg=(avg*q+f*aq)/(q+aq);q+=aq;lf=f;la=tt;O->tf[m]=tt;used+=c->st[m]*u;m++;fee+=f*aq*FE;LV}
 #define PEND(tt) {if(m<c->ns&&d*(p-np)<=0&&!DELAY(p))ADD(p,tt)}
 for(int j=0;j<n;j++){double t=T[j],o=B[(size_t)j*4];double f5=floor(t/300000);if(f5!=b5){b5=f5;o5=o;h5=o;l5=o;}
  p=o;if(fmod(t,28800000)==0&&t>at)fund+=fr*q*o;
  if(MK){MK[((size_t)i*D->mb+j)*2]=real+d*(p-avg)*q-fee-fund;MK[((size_t)i*D->mb+j)*2+1]=used;}
  double dead=at+c->hold*60000;if(c->ns>1&&m>=c->ns){double g=la+c->full*60000;if(g<dead)dead=g;}
  if(t>=dead)FIN(p*(1-d*cR),q,2,t)
  if(rn&&t>=rat+120*60000)FIN(p*(1-d*cR),q,2,t)
  if(rn){if(d*(p-pk)>0)pk=p;double y=pk*(1-d*.3/100);y=d>0?fmax(be,y):fmin(be,y);if(d*(p-y)<=0)FIN(p*(1-d*cR),q,3,t)}
  else if(d*(p-fl)<=0)FIN(p*(1-d*cS),q,1,t)
  else PEND(t)
  for(int k=0;k<K;k++){double b=P[(size_t)j*K+k],tt=t+(k+1)*dt,w[3];int nw=0;
   if(!rn){double Hh=E[((size_t)j*K+k)*2],Ll=E[((size_t)j*K+k)*2+1];if(b>=p){w[nw++]=Ll;w[nw++]=Hh;}else{w[nw++]=Hh;w[nw++]=Ll;}w[nw++]=b;
    for(int g=0;g<nw&&!rn;g++){double y=w[g];
     if(d*(y-p)>=0){if(d*(y-tp)>=0){double f=tp;if(c->tpm)FIN(f,q,4,tt)double q1=q*.2;real+=d*(f-avg)*q1;fee+=f*q1*FE;q-=q1;be=avg*(1+d*(2*TK+RES));pk=tp;rat=tt;rn=1;}}
     else for(;;){int hitF=d*(y-fl)<=0,hitN=m<c->ns&&d*(y-np)<=0&&d*(p-np)>0;if(!hitF&&!hitN)break;double pf=d*(p-fl)<=0?p:fl;
       if(hitN&&(!hitF||d*(np-pf)>=0)){double pn=np;if(DELAY(pn)){if(hitF)FIN(pf*(1-d*cS),q,1,tt)break;}ADD(pn,tt)p=pn;continue;}
       FIN(pf*(1-d*cS),q,1,tt)}
     if(y>h5)h5=y;if(y<l5)l5=y;p=y;}}
   p=b;if(p>h5)h5=p;if(p<l5)l5=p;
   if(rn){if(d*(p-pk)>0)pk=p;double y=pk*(1-d*.3/100);y=d>0?fmax(be,y):fmin(be,y);if(d*(p-y)<=0)FIN(p*(1-d*cR),q,3,tt)}
   else if(d*(p-fl)>0)PEND(tt)
  }}
 p=B[(size_t)(n-1)*4+3];FIN(p*(1-d*cR),q,5,T[n-1]+D->step*60000)
}
// 순환매: 칸 k의 몫은 자기 칸 가격에서 up*간격 만큼 반등하면 팔고, 다시 그 칸까지 오면 다시 산다. 첫 몫(칸 0)이 +tp에 닿으면 모두 끝.
static double rung(const Data*D,int i,const Z*c,R*O){
 const double*h=D->head+(size_t)i*HC,*T=D->time+(size_t)i*D->mb,*B=D->bars+(size_t)i*D->mb*4;const float*P=D->path+(size_t)i*D->mb*D->K;const float*E=D->hl+(size_t)i*D->mb*D->K*2;
 const int n=(int)h[9],K=D->K;const double d=h[1],lev=h[3],atr=h[4]>0?h[4]:NAN,dt=D->step*60000.0/K,cE=14.5e-4,cA=6e-4,cR=12e-4,cS=35e-4,FE=.00047,fr=.0001;
 double base=isnan(atr)?3:fmax(3,atr*1.1),cap=.45*75/lev,sp=fmin(base,cap)*c->spk,u=100.0/c->sum,L[8],q[8],pr[8],cash=0,p=B[0],px=B[0]*(1+d*cE);int on[8]={0},m=1,adds=0;
 for(int k=0;k<c->ns;k++){L[k]=k?L[k-1]*(1-d*sp/100):px;q[k]=c->st[k]*u*lev/L[k];pr[k]=L[k];}
 on[0]=1;cash-=d*px*q[0]+px*q[0]*FE;double tp=px*(1+d*(TK+RES+c->tp/100))/(1-d*TK);O->at=T[0];O->tf[0]=T[0];double used=c->st[0]*u,mu=used;
 #define TOT ({double s=0;for(int k=0;k<c->ns;k++)if(on[k])s+=q[k];s;})
 #define FING(ex,wy,tt) {double s=TOT,e=(ex);O->m=m;O->why=wy;O->end=tt;O->used=mu;return cash+d*e*s-e*s*FE;}
 // 평단 기준 손절선
 #define FL ({double s=0,v=0;int nn=0;for(int k=0;k<c->ns;k++)if(on[k]){s+=q[k];v+=q[k]*pr[k];nn++;}double a=v/s;a*(1-d*(nn>=c->ns?60.:75.)/100/lev);})
 double fl=FL;
 for(int j=0;j<n;j++){double t=T[j],o=B[(size_t)j*4];p=o;if(fmod(t,28800000)==0&&t>T[0])cash-=fr*TOT*o;
  if(t>=T[0]+c->hold*60000)FING(p*(1-d*cR),2,t)
  if(d*(p-fl)<=0)FING(p*(1-d*cS),1,t)
  for(int k=0;k<K;k++){double b=P[(size_t)j*K+k],tt=t+(k+1)*dt,w[3],Hh=E[((size_t)j*K+k)*2],Ll=E[((size_t)j*K+k)*2+1];if(b>=p){w[0]=Ll;w[1]=Hh;}else{w[0]=Hh;w[1]=Ll;}w[2]=b;
   for(int g=0;g<3;g++){double y=w[g];
    if(d*(y-p)>=0){ // 유리한 쪽: 칸마다 자기 익절
     for(int z=c->ns-1;z>0;z--)if(on[z]){double e=pr[z]*(1+d*c->up*sp/100);if(d*(y-e)>=0&&d*(e-p)>=0){cash+=d*e*q[z]-e*q[z]*FE;on[z]=0;used-=c->st[z]*u;}}
     if(d*(y-tp)>=0)FING(tp,4,tt)
    }else for(;;){int z=-1;for(int q2=1;q2<c->ns;q2++)if(!on[q2]&&d*(y-L[q2])<=0&&d*(p-L[q2])>0){z=q2;break;}
      int hF=d*(y-fl)<=0;double pf=d*(p-fl)<=0?p:fl;if(z<0&&!hF)break;
      if(z>0&&(!hF||d*(L[z]-pf)>=0)){double f=L[z]*(1+d*cA);pr[z]=f;on[z]=1;cash-=d*f*q[z]+f*q[z]*FE;used+=c->st[z]*u;if(used>mu)mu=used;if(z+1>m){m=z+1;O->tf[z]=tt;}adds++;p=L[z];fl=FL;continue;}
      FING(pf*(1-d*cS),1,tt)}
    fl=FL;p=y;}
  }}
 p=B[(size_t)(n-1)*4+3];FING(p*(1-d*cR),5,T[n-1]+D->step*60000)
}
int main(int ac,char**av){if(getenv("XC"))XC=atof(getenv("XC"))/1e4;const char*nm=av[1];int N=atoi(av[2]),mb=atoi(av[3]),st=atoi(av[4]),K=atoi(av[5]);uint64_t ps=atoll(av[6]);Data D=load(nm,N,mb,st,K,ps);double*ZT=rd(av[7],(size_t)N*NZ);
 Z*L=calloc(4096,sizeof(Z));int n=0;FILE*f=fopen(av[8],"r");char ln[512];
 while(fgets(ln,512,f)){Z*z=L+n;int off=0,a;if(sscanf(ln,"%d%n",&z->ns,&a)!=1)continue;off+=a;z->sum=0;for(int k=0;k<z->ns;k++){sscanf(ln+off,"%lf%n",z->st+k,&a);off+=a;z->sum+=z->st[k];}
  sscanf(ln+off,"%d %lf %lf %lf %d %d %lf %lf %lf %d %lf",&z->add,&z->spk,&z->zmin,&z->zmax,&z->stop,&z->tpm,&z->tp,&z->hold,&z->full,&z->grid,&z->up);n++;}fclose(f);
 if(getenv("MK")){MK=malloc((size_t)N*mb*2*4);for(size_t q=0;q<(size_t)N*mb*2;q++)MK[q]=NAN;}
 float*X=malloc((size_t)n*N*4*4);double*AT=calloc((size_t)N*2,8);
 #pragma omp parallel for schedule(dynamic,1)
 for(int k=0;k<n;k++)for(int i=0;i<N;i++){R o;memset(&o,0,sizeof o);double x=L[k].grid?rung(&D,i,L+k,&o):runz(&D,i,L+k,ZT+(size_t)i*NZ,&o);float*y=X+((size_t)k*N+i)*4;y[0]=x;y[1]=o.m*10+o.why;y[2]=(o.end-o.at)/60000;y[3]=o.used;if(!k){AT[2*i]=o.at;}}
 if(MK){f=fopen(getenv("MK"),"wb");fwrite(MK,4,(size_t)N*mb*2,f);fclose(f);}
 f=fopen(av[9],"wb");fwrite(X,4,(size_t)n*N*4,f);fclose(f);fprintf(stderr,"%s %d개 x %d신호\n",nm,n,N);}
