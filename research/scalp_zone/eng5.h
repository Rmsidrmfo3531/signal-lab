// 봉 안의 움직임까지 재현하는 단타 사다리 계산기 v4 (연구 전용)
// 고정 가격 주문(익절·손절·추매)은 봉의 고가·저가를 지나는 순서대로 그 가격에 체결, 추적 익절은 일정 간격 관찰 가격에 체결.
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <math.h>
#define HC 24
#define FF 4
typedef struct {int N,mb,K,step;double*head;double*bars;double*time;float*path;float*hl;} Data; // hl: 칸마다 고가,저가
static double*rd(const char*f,size_t n){FILE*h=fopen(f,"rb");if(!h){perror(f);exit(1);}double*p=malloc(n*8);if(fread(p,8,n,h)!=n){fprintf(stderr,"short %s\n",f);exit(1);}fclose(h);return p;}
static inline uint64_t rotl(uint64_t x,int k){return(x<<k)|(x>>(64-k));}
typedef struct{uint64_t s[2];int has;double g;}Rng;
static inline uint64_t nx(Rng*r){uint64_t a=r->s[0],b=r->s[1],c=a+b;b^=a;r->s[0]=rotl(a,24)^b^(b<<16);r->s[1]=rotl(b,37);return c;}
static inline double un(Rng*r){return((nx(r)>>11)+0.5)*(1.0/9007199254740992.0);}
static double gs(Rng*r){if(r->has){r->has=0;return r->g;}double u=sqrt(-2*log(un(r))),v=6.283185307179586*un(r);r->g=u*sin(v);r->has=1;return u*cos(v);}
static Rng seed(uint64_t s){Rng r;r.has=0;r.g=0;uint64_t z=s*0x9E3779B97F4A7C15ULL+0x1234567;for(int i=0;i<2;i++){z+=0x9E3779B97F4A7C15ULL;uint64_t x=z;x=(x^(x>>30))*0xBF58476D1CE4E5B9ULL;x=(x^(x>>27))*0x94D049BB133111EBULL;r.s[i]=x^(x>>31);}return r;}
static double MIX=0.0;
static void mkpath(Rng*r,double O,double H,double L,double C,int K,double*out,double*hi,double*lo,double vw){
 double R=H-L;int M=K*FF;if(R<=0){for(int k=0;k<K;k++)out[k]=hi[k]=lo[k]=C;return;}
 double U=O>C?O:C,D=O<C?O:C,sd=sqrt((MIX*R*R/2.7726+(1-MIX)*vw)/M),best=1e300,y[512],b[512];
 for(int j=0;j<12;j++){double s=0;for(int k=0;k<M;k++){s+=gs(r)*sd;y[k]=s;}double e=y[M-1],m1=U,m0=D;for(int k=0;k<M;k++){y[k]=O+y[k]-(e-(C-O))*(k+1.0)/M;if(y[k]>m1)m1=y[k];if(y[k]<m0)m0=y[k];}
  double c=fabs(m1-H)+fabs(m0-L);if(H>U&&m1<=U)c+=R;if(L<D&&m0>=D)c+=R;if(c<best){best=c;memcpy(b,y,M*sizeof(double));}}
 double m1=-1e300,m0=1e300;int i1=0,i0=0;for(int k=0;k<M-1;k++){if(b[k]>m1){m1=b[k];i1=k;}if(b[k]<m0){m0=b[k];i0=k;}}
 double a1=m1>U?(H-U)/(m1-U):0,a0=m0<D?(D-L)/(D-m0):0;
 for(int k=0;k<M;k++){double v=b[k];if(v>U)v=U+(v-U)*a1;else if(v<D)v=D-(D-v)*a0;b[k]=v;}b[M-1]=C;
 if(H>U&&a1==0)b[i1]=H;if(L<D&&a0==0&&i0!=i1)b[i0]=L;
 double pv=O,s2=2*sd*sd;for(int k=0;k<K;k++){double h1=pv,l1=pv;for(int f=0;f<FF;f++){double x=b[k*FF+f],e=(x-pv)*(x-pv),m;m=.5*(pv+x+sqrt(e-s2*log(un(r))));if(m>H)m=H;if(m>h1)h1=m;m=.5*(pv+x-sqrt(e-s2*log(un(r))));if(m<L)m=L;if(m<l1)l1=m;pv=x;}out[k]=pv;hi[k]=h1;lo[k]=l1;}
 if(H>U)hi[i1/FF]=H;if(L<D)lo[i0/FF]=L;
}
static void mkall(Data*d,uint64_t sd){d->path=malloc((size_t)d->N*d->mb*d->K*sizeof(float));d->hl=malloc((size_t)d->N*d->mb*d->K*2*sizeof(float));if(!d->path||!d->hl){fprintf(stderr,"mem\n");exit(1);}
 #pragma omp parallel for schedule(dynamic,64)
 for(int i=0;i<d->N;i++){Rng r=seed(sd*1000003ULL+i);int n=(int)d->head[(size_t)i*HC+9];double o[128],hi[128],lo[128];
  for(int j=0;j<n;j++){double*b=d->bars+((size_t)i*d->mb+j)*4;double v=0;int W=d->step==5?2:4,m=0;for(int q=j-W;q<=j+W;q++)if(q>=0&&q<n){double*z=d->bars+((size_t)i*d->mb+q)*4,R=(z[1]-z[2])/z[0];v+=R*R/2.7726;m++;}v=v/m*b[0]*b[0];mkpath(&r,b[0],b[1],b[2],b[3],d->K,o,hi,lo,v);float*q=d->path+((size_t)i*d->mb+j)*d->K,*g=d->hl+((size_t)i*d->mb+j)*d->K*2;for(int k=0;k<d->K;k++){q[k]=(float)o[k];g[2*k]=(float)hi[k];g[2*k+1]=(float)lo[k];}}}}
static Data load(const char*nm,int N,int mb,int stepMin,int K,uint64_t sd){char f[256];Data d;d.N=N;d.mb=mb;d.K=K;d.step=stepMin;
 sprintf(f,"%s.head",nm);d.head=rd(f,(size_t)N*HC);sprintf(f,"%s.bars",nm);d.bars=rd(f,(size_t)N*mb*4);sprintf(f,"%s.time",nm);d.time=rd(f,(size_t)N*mb);
 for(int i=0;i<N;i++){int n=(int)d.head[(size_t)i*HC+9];double p0=d.bars[(size_t)i*mb*4];for(int j=0;j<n*4;j++)d.bars[(size_t)i*mb*4+j]/=p0;}
 mkall(&d,sd);return d;}
typedef struct{int ns;double st[6],sum;int spMode;double spv;int tpMode;double tp;double partial,trail;int slMode;double sl,slFull;double hold,full,runHold;double lim,limMin;
 double cE,cA,cT,cR,cS,fee,feeL,fr,through;int noDelay;}Cfg;
static Cfg now(void){Cfg c;memset(&c,0,sizeof c);c.ns=4;double s[4]={4,2,4,6};memcpy(c.st,s,sizeof s);c.sum=16;c.spMode=0;c.spv=3;c.tpMode=0;c.tp=.8;c.partial=20;c.trail=.3;c.slMode=0;c.sl=75;c.slFull=60;c.hold=360;c.full=180;c.runHold=120;c.lim=0;c.limMin=5;c.cE=14.5e-4;c.cA=6e-4;c.cT=0;c.cR=12e-4;c.cS=35e-4;c.fee=.00047;c.feeL=.0002;c.fr=.0001;c.through=1e-4;return c;}
typedef struct{int filled,steps,reason;double min;double tpGap;}Out; // reason 1 손절 2 시간 3 추적 4 전량익절 5 자료끝
#define TK .0006
#define RES .0004
static inline double defA(double a){return isnan(a)?1.5:a;}
static double run(const Data*D,int i,const Cfg*c,Out*O){
 const double*h=D->head+(size_t)i*HC,*T=D->time+(size_t)i*D->mb,*B=D->bars+(size_t)i*D->mb*4;const float*P=D->path+(size_t)i*D->mb*D->K;const float*E=D->hl+(size_t)i*D->mb*D->K*2;
 const int n=(int)h[9],K=D->K;const double d=h[1],lev=h[3],atr=h[4]>0?h[4]:NAN,dt=D->step*60000.0/K;
 double sp;if(c->spMode==0){double base=isnan(atr)?c->spv:fmax(c->spv,atr*1.1),cap=.45*75/lev;sp=fmin(base,cap);}else if(c->spMode==1)sp=c->spv;else sp=c->spv*defA(atr);
 const double tpn=c->tpMode==0?c->tp:c->tp*defA(atr),u=100.0/c->sum;int j0=0,k0=-1;double px,at,pm=0;
 if(O){O->filled=0;O->tpGap=NAN;}
 if(c->lim>0){double L=B[0]*(1-d*c->lim/1e4),T1=L*(1-d*c->through),end=T[0]+c->limMin*60000;int ok=0;double a=B[0];
  for(int j=0;j<n&&T[j]<end&&!ok;j++){a=B[(size_t)j*4];if(d*(a-T1)<=0){ok=1;j0=j;k0=0;break;}for(int k=0;k<K;k++){if(T[j]+k*dt>=end)break;if(d*(E[((size_t)j*K+k)*2+(d>0?1:0)]-T1)<=0){ok=1;j0=j;k0=k;break;}}}
  if(!ok)return NAN;px=L;at=T[j0]+(k0+1)*dt;}
 else if(c->lim<0){double L=B[0]*(1-d*c->lim/1e4),end=T[0]+c->limMin*60000;int ok=0;
  for(int j=0;j<n&&T[j]<end&&!ok;j++){double a=B[(size_t)j*4];if(d*(a-L)>=0){ok=1;j0=j;k0=0;L=a;break;}for(int k=0;k<K;k++){if(T[j]+k*dt>=end)break;if(d*(E[((size_t)j*K+k)*2+(d>0?0:1)]-L)>=0){ok=1;j0=j;k0=k;break;}}}
  if(!ok)return NAN;pm=L;px=L*(1+d*c->cE);at=T[j0]+(k0+1)*dt;}
 else{px=B[0]*(1+d*c->cE);at=T[0];}
 double q=c->st[0]*u*lev/px,avg=px,lf=px,la=at,fee=px*q*(c->lim>0?c->feeL:c->fee),fund=0,real=0,pk=0,be=0,rat=0;int m=1,rn=0;double tp,fl,np;
 #define LV {tp=avg*(1+d*(TK+RES+tpn/100))/(1-d*TK);double lp=c->slMode==0?((c->ns>1&&m>=c->ns)?c->slFull:c->sl)/100/lev:c->slMode==1?c->sl/100:c->slMode==2?c->sl*defA(atr)/100:10;fl=avg*(1-d*lp);np=lf*(1-d*sp/100);}
 LV
 double b5=-1,o5=0,h5=0,l5=0,p=B[0];
 #define FIN(ex,qq,why,tt) {double _e=(ex),_q=(qq);fee+=_e*_q*c->fee;double x=real+d*(_e-avg)*_q-fee-fund;if(O){O->filled=1;O->steps=m;O->reason=why;O->min=((tt)-at)/60000;}return x;}
 #define DELAY(cc) (m+1>=3&&!c->noDelay&&({double _h=h5>(cc)?h5:(cc),_l=l5<(cc)?l5:(cc),_r=_h-_l;_r>0&&_r/o5*100>=.5&&d*(o5-(cc))/_r>.65;}))
 #define ADD(f0,tt) {double f=(f0)*(1+d*c->cA),aq=c->st[m]*u*lev/f;avg=(avg*q+f*aq)/(q+aq);q+=aq;lf=f;la=tt;m++;fee+=f*aq*c->fee;LV}
 #define PEND(tt) {if(m<c->ns&&d*(p-np)<=0&&!DELAY(p))ADD(p,tt)}
 for(int j=j0;j<n;j++){double t=T[j],o=B[(size_t)j*4];int ks=0,skip=0;
  double f5=floor(t/300000);if(f5!=b5){b5=f5;o5=o;h5=o;l5=o;}
  if(j==j0&&c->lim!=0){ // 지정가 체결 칸: 체결가에서 그 칸의 끝 가격으로 이어짐
   for(int k=0;k<k0;k++){double v=E[((size_t)j*K+k)*2];if(v>h5)h5=v;v=E[((size_t)j*K+k)*2+1];if(v<l5)l5=v;}ks=k0;p=c->lim>0?px:pm;skip=c->lim>0?1:2;}
  else{p=o;if(fmod(t,28800000)==0&&t>at)fund+=c->fr*q*o;
   double dead=at+c->hold*60000;if(c->ns>1&&m>=c->ns){double g=la+c->full*60000;if(g<dead)dead=g;}
   if(t>=dead)FIN(p*(1-d*c->cR),q,2,t)
   if(rn&&t>=rat+c->runHold*60000)FIN(p*(1-d*c->cR),q,2,t)
   if(rn){if(d*(p-pk)>0)pk=p;double z=pk*(1-d*c->trail/100);z=d>0?fmax(be,z):fmin(be,z);if(d*(p-z)<=0){if(O)O->tpGap=d*(p*(1-d*c->cR)/tp-1)*1e4;FIN(p*(1-d*c->cR),q,3,t)}}
   else if(d*(p-fl)<=0)FIN(p*(1-d*c->cS),q,1,t)
   else PEND(t)
  }
  for(int k=ks;k<K;k++){double b=P[(size_t)j*K+k],tt=t+(k+1)*dt,w[3];int nw=0;
   if(!rn){double Hh=E[((size_t)j*K+k)*2],Ll=E[((size_t)j*K+k)*2+1];int up=b>=p;
    if(skip){up=b>=(k>0?P[(size_t)j*K+k-1]:o);if(skip==1){w[nw++]=d>0?Ll:Hh;if(d>0?up:!up)w[nw++]=d>0?Hh:Ll;}else{w[nw++]=d>0?Hh:Ll;if(d>0?!up:up)w[nw++]=d>0?Ll:Hh;}skip=0;} // 체결 뒤: 불리한 극값, 그다음에 온 유리한 극값
    else if(up){w[nw++]=Ll;w[nw++]=Hh;}else{w[nw++]=Hh;w[nw++]=Ll;}
    w[nw++]=b;
    for(int g=0;g<nw&&!rn;g++){double y=w[g];
     if(d*(y-p)>=0){if(d*(y-tp)>=0){double f=tp*(1-d*c->cT);if(c->partial>=100)FIN(f,q,4,tt)double q1=q*c->partial/100;real+=d*(f-avg)*q1;fee+=f*q1*c->fee;q-=q1;be=avg*(1+d*(2*TK+RES));pk=tp;rat=tt;rn=1;}}
     else for(;;){int hitF=d*(y-fl)<=0,hitN=m<c->ns&&d*(y-np)<=0&&d*(p-np)>0;if(!hitF&&!hitN)break;
       double pf=d*(p-fl)<=0?p:fl;
       if(hitN&&(!hitF||d*(np-pf)>=0)){double pn=np;if(DELAY(pn)){if(hitF)FIN(pf*(1-d*c->cS),q,1,tt)break;}ADD(pn,tt)p=pn;continue;}
       FIN(pf*(1-d*c->cS),q,1,tt)}
     if(y>h5)h5=y;if(y<l5)l5=y;p=y;}
   }
   p=b;if(p>h5)h5=p;if(p<l5)l5=p;
   if(rn){if(d*(p-pk)>0)pk=p;double z=pk*(1-d*c->trail/100);z=d>0?fmax(be,z):fmin(be,z);if(d*(p-z)<=0){if(O)O->tpGap=d*(p*(1-d*c->cR)/tp-1)*1e4;FIN(p*(1-d*c->cR),q,3,tt)}}
   else if(d*(p-fl)>0)PEND(tt)
  }}
 p=B[(size_t)(n-1)*4+3];FIN(p*(1-d*c->cR),q,5,T[n-1]+D->step*60000)
}
