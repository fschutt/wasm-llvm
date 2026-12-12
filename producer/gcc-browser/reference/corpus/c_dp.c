#include <stdio.h>
#include <string.h>
#include <stdlib.h>
long long dp[1005][1005];
int cmp(const void*a,const void*b){return *(int*)a-*(int*)b;}
int main(void){int n,m;static int w[1005],v[1005];if(scanf("%d %d",&n,&m)!=2)return 1;for(int i=1;i<=n;i++)scanf("%d %d",&w[i],&v[i]);
 for(int i=1;i<=n;i++)for(int j=0;j<=m;j++){dp[i][j]=dp[i-1][j];if(j>=w[i]&&dp[i-1][j-w[i]]+v[i]>dp[i][j])dp[i][j]=dp[i-1][j-w[i]]+v[i];}
 qsort(w+1,n,sizeof(int),cmp);char buf[64];memset(buf,0,sizeof buf);snprintf(buf,sizeof buf,"%lld",dp[n][m]);puts(buf);return 0;}
