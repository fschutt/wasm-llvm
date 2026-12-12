#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
typedef struct{int k;long long v;}E;
static int cmp(const void*a,const void*b){const E*x=a,*y=b;return x->v<y->v?-1:x->v>y->v;}
int main(void){int n;if(scanf("%d",&n)!=1)return 1;char*s=calloc(n+1,1);int*pr=malloc(sizeof(int)*(n+1));int c=0;
for(int i=2;i<=n;i++){if(!s[i])pr[c++]=i;for(int j=0;j<c&&(long long)i*pr[j]<=n;j++){s[i*pr[j]]=1;if(i%pr[j]==0)break;}}
E*e=malloc(sizeof(E)*c);unsigned long long h=1469598103934665603ULL;for(int i=0;i<c;i++){e[i].k=i;e[i].v=(long long)pr[i]*pr[i]%1000003;h=(h^pr[i])*1099511628211ULL;}
qsort(e,c,sizeof(E),cmp);double acc=0;for(int i=0;i<c;i++)acc+=sqrt((double)e[i].v)+log1p(e[i].k);char buf[128];sprintf(buf,"%d %llu %.4f",c,h,acc);puts(buf);free(s);free(pr);free(e);return 0;}
