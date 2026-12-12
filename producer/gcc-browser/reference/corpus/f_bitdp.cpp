#include <bits/stdc++.h>
using namespace std;
const int MOD=1e9+7;int n,a[20][20];int dp[1<<20];
long long pw(long long b,long long e){long long r=1;b%=MOD;while(e){if(e&1)r=r*b%MOD;b=b*b%MOD;e>>=1;}return r;}
int dfs(int u,vector<vector<int>>&g,vector<int>&vis){vis[u]=1;int s=1;for(int v:g[u])if(!vis[v])s+=dfs(v,g,vis);return s;}
int main(){scanf("%d",&n);for(int i=0;i<n;i++)for(int j=0;j<n;j++)scanf("%d",&a[i][j]);dp[0]=1;
for(int m=0;m<(1<<n);m++){int i=__builtin_popcount(m);if(!dp[m]||i>=n)continue;for(int j=0;j<n;j++)if(a[i][j]&&!(m>>j&1)){dp[m|1<<j]+=dp[m];if(dp[m|1<<j]>=MOD)dp[m|1<<j]-=MOD;}}
bitset<1024>bs;for(int i=0;i<n;i++)bs|=bs<<a[i][0]|bitset<1024>(1);vector<vector<int>>g(n);for(int i=0;i<n;i++)for(int j=0;j<n;j++)if(a[i][j])g[i].push_back(j);vector<int>vis(n);
__int128 big=(__int128)dp[(1<<n)-1]*pw(3,n);printf("%d %zu %d %lld\n",dp[(1<<n)-1],bs.count(),dfs(0,g,vis),(long long)(big%MOD));}
