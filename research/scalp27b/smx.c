// sm.c of the finished study with three things added and nothing else changed (checked trade by trade in simx.py): the take-profit's own `epst`
// (how far the price must go past a waiting order before it counts as filled), what of each trade was funding and what was cost, and the same
// for each hour, long and short apart (X6: price, funding, cost of the longs, then of the shorts, open positions included).
#include <math.h>
#include <stdlib.h>
#include <string.h>
typedef struct{int N,K,off,sides,in,out,delay,emode,etime,xmode,xtime,maxhold,cool,nadd,top,unit,ref;double elim,xlim,stop,tp,trA,trD,addat,addw,fee,mfee,slip,gross,thin,thout,eps,gap,esc,epst;}P;
typedef struct{int s,d,k,st,eb,eu,xb,xu,e5,na,why;double w,w0,px,p1,lim,xlim,atr,ec,fd,pk,hi,lo;}Pos;
typedef struct{int s,d,e5,x5,why,k,na;double r,w,px,xp,fd,co;}Tr;
typedef struct{double v;int s,k,c;}It;
static int up(const void*a,const void*b){double x=((It*)a)->v,y=((It*)b)->v;return x<y?-1:x>y?1:((It*)a)->s-((It*)b)->s;}
static double sl(int k,double m){return (k<20?5:k<100?10:20)*m;}
#define BAR(s,q,f) D[s][(long)(q)*5+(f)]
int sm(int nseg,const float**D,const int*B5,const int*L5,const float**FH,int H0,int TOP,const short*J,const float*S,const float*A,const float*W,int btc,int i0,int i1,const P*p,double*E,double*LO,double*GR,double*NT,Tr*T,int cap,double*X6){
 Pos*q=calloc(1200,sizeof(Pos));int nq=0,nt=0;It*it=malloc(TOP*sizeof(It));int*rk=malloc(nseg*sizeof(int)),*kk=malloc(nseg*sizeof(int)),*cl=malloc(nseg*sizeof(int)),*ns=calloc(nseg,sizeof(int)),*ls=malloc(nseg*sizeof(int));double*sc=malloc(nseg*sizeof(double));double real=0,rp[6]={0};
 for(int j=0;j<nseg;j++){kk[j]=TOP;cl[j]=-1;ls[j]=-1;}
 #define DROP(x) q[x]=q[--nq]
 #define SHUT(x,pr,bp,ww) {Pos*a=&q[x];double rr=a->d*((pr)/a->px-1)*a->w,cc=a->w*((pr)/a->px)*(bp)/1e4,net=rr-a->ec-cc-a->fd;int z6=a->d>0?0:3;rp[z6]+=rr;rp[z6+1]+=a->fd;rp[z6+2]+=a->ec+cc;real+=net;if(nt<cap)T[nt]=(Tr){a->s,a->d,a->e5,b,ww,a->k,a->na,net,a->w,a->px,(pr),a->fd,a->ec+cc};nt++;if((ww)=='S'||(ww)=='T'){int z=a->s;ns[z]=ls[z]>=0&&i-ls[z]<720?ns[z]+1:1;ls[z]=i;cl[z]=i+(int)fmin(p->cool*pow(p->esc,ns[z]-1),2160);}DROP(x);}
 for(int i=i0;i<i1;i++){int b0=i*12,w=i-H0,b=b0;const short*jr=J+(long)w*TOP;const float*sr=S+(long)w*TOP,*ar=A+(long)w*TOP,*wr=W?W+(long)w*TOP:0;
  for(int x=0;x<nq;x++){Pos*a=&q[x];if(a->st==0)continue;int u=b0-B5[a->s];if(u<L5[a->s]&&u>=0)a->fd+=a->d*a->w*BAR(a->s,u,0)/a->px*FH[a->s][u/12];}
  if(((i-p->off)%p->K+p->K)%p->K==0){int g=0;for(int j=0;j<nseg;j++)rk[j]=-1;
   for(int k=0;k<p->top&&k<TOP;k++)if(jr[k]>=0&&jr[k]!=btc&&isfinite(sr[k]))it[g++]=(It){sr[k],jr[k],k,k};
   if(g>=25){qsort(it,g,sizeof(It),up);for(int r=0;r<g;r++){rk[it[r].s]=r;kk[it[r].s]=it[r].k;sc[it[r].s]=it[r].v;}
    int hv[2]={0,0};
    for(int x=0;x<nq;x++){Pos*a=&q[x];int r=rk[a->s],o=0;if(r<0)o='U';else{if((a->d>0?g-1-r:r)>=p->out)o='R';if(p->thout>-900&&a->d*sc[a->s]<p->thout)o='C';}
     if(p->maxhold&&a->st==1&&b0-a->e5>=p->maxhold*12)o='H';
     if(o&&a->st==0){DROP(x);x--;continue;}
     if(o&&a->st==1){a->st=2;a->why=o;a->xb=b0+p->delay;a->xu=p->xmode?a->xb+p->xtime:a->xb;int u=b0-1-B5[a->s];double c=u>=0&&u<L5[a->s]?BAR(a->s,u,3):a->px;a->xlim=c*(1+a->d*p->xlim*a->atr);}
     if(a->st<2)hv[a->d>0]++;}
    for(int d=1;d>=-1;d-=2){if(!(p->sides&(d>0?1:2)))continue;
     for(int r=0;r<g&&r<p->in&&hv[d>0]<p->N;r++){It*a1=&it[d>0?g-1-r:r];if(p->thin>-900&&d*a1->v<p->thin)break;int s=a1->s,no=cl[s]>i;for(int x=0;x<nq&&!no;x++)no=q[x].s==s;int u=b0-1-B5[s];if(no||u<0||u>=L5[s])continue;
      double c=BAR(s,u,3),at=ar[a1->k];if(!(at>0))continue;Pos n={0};n.s=s;n.d=d;n.k=a1->k;n.w0=p->gross/p->N*(wr?wr[a1->k]:1);if(!(n.w0>0))continue;n.atr=at;n.eb=b0+p->delay;n.eu=p->emode?n.eb+p->etime:n.eb;n.lim=c*(1-d*p->elim*at);q[nq++]=n;hv[d>0]++;}}
   }}
  for(int x=0;x<nq;x++){q[x].hi=-1;q[x].lo=1e300;}
  for(b=b0;b<b0+12;b++)for(int x=0;x<nq;x++){Pos*a=&q[x];int u=b-B5[a->s];
   if(u>=L5[a->s]){if(a->st==0){DROP(x);x--;continue;}double pr=BAR(a->s,L5[a->s]-1,3)*(1-a->d*.01);SHUT(x,pr,p->fee,'X');x--;continue;}
   double o=BAR(a->s,u,0),h=BAR(a->s,u,1),l=BAR(a->s,u,2),sp=sl(kk[a->s],p->slip);int d=a->d,fresh=0;
   if(a->st==0){if(b<a->eb)continue;double pr=0,bp=0;if(p->ref&&b==a->eb)a->lim=o*(1-d*p->elim*a->atr);
    if(b>=a->eu){if(p->emode==2){DROP(x);x--;continue;}pr=o;bp=p->fee+sp;fresh=1;}
    else if(d>0?l<a->lim*(1-p->eps):h>a->lim*(1+p->eps)){pr=a->lim;bp=p->mfee;fresh=2;}
    if(!pr)continue;
    a->st=1;a->px=a->p1=pr;a->w=a->w0;a->ec=a->w*bp/1e4;a->e5=b;a->pk=pr;}
   double un=p->unit?a->atr:1;
   // add-ons on the way against the position
   while(a->na<p->nadd&&a->st==1){double lv=a->p1*(1-d*p->addat*un*(a->na+1)),X=p->stop>0?a->px*(1-d*p->stop*un):(d>0?0:1e300);if(d>0?lv<=X:lv>=X)break;if(!(d>0?l<lv*(1-p->eps):h>lv*(1+p->eps)))break;double add=a->w0*pow(p->addw,a->na+1),n=a->w/a->px+add/lv;a->ec+=add*p->mfee/1e4;a->w+=add;a->px=a->w/n;a->na++;if(!fresh)fresh=2;}
   if(p->stop>0){double X=a->px*(1-d*p->stop*un);if(d>0?l<=X:h>=X){double pr=d>0?fmin(X,o):fmax(X,o);pr+=p->gap*((d>0?l:h)-pr);SHUT(x,pr,p->fee+2*sp,'S');x--;continue;}}
   if(p->trA>0&&fresh==0&&d*(a->pk/a->px-1)>=p->trA*un){double X=a->pk*(1-d*p->trD*un);if(d>0?l<=X:h>=X){double pr=d>0?fmin(X,o):fmax(X,o);pr+=p->gap*((d>0?l:h)-pr);SHUT(x,pr,p->fee+2*sp,'T');x--;continue;}}
   if(p->tp>0&&fresh!=2){double X=a->px*(1+d*p->tp*un);if(d>0?h>X*(1+p->epst):l<X*(1-p->epst)){SHUT(x,X,p->mfee,'P');x--;continue;}}
   if(a->st==2&&b>=a->xb){if(p->ref&&b==a->xb)a->xlim=o*(1+d*p->xlim*a->atr);if(b>=a->xu){SHUT(x,o,p->fee+sp,a->why);x--;continue;}if(d>0?h>a->xlim*(1+p->eps):l<a->xlim*(1-p->eps)){SHUT(x,a->xlim,p->mfee,a->why);x--;continue;}}
   a->pk=d>0?fmax(a->pk,h):fmin(a->pk,l);if(h>a->hi)a->hi=h;if(l<a->lo)a->lo=l;}
  double op=0,lo=0,gr=0,net=0,o6[6];memcpy(o6,rp,sizeof(o6));
  for(int x=0;x<nq;x++){Pos*a=&q[x];if(a->st==0)continue;int u=b0+11-B5[a->s];if(u>=L5[a->s])u=L5[a->s]-1;double c=BAR(a->s,u,3),v=-a->ec-a->fd,z=a->hi<0?c:(a->d>0?a->lo:a->hi);int z6=a->d>0?0:3;o6[z6]+=a->d*(c/a->px-1)*a->w;o6[z6+1]+=a->fd;o6[z6+2]+=a->ec;op+=v+a->d*(c/a->px-1)*a->w;lo+=v+a->d*(z/a->px-1)*a->w;gr+=a->w;net+=a->d*a->w;}
  E[i-i0]=real+op;LO[i-i0]=real+lo;GR[i-i0]=gr;NT[i-i0]=net;memcpy(X6+(long)(i-i0)*6,o6,sizeof(o6));}
 free(q);free(it);free(rk);free(kk);free(cl);free(ns);free(ls);free(sc);return nt;}
