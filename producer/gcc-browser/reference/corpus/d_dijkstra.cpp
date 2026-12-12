#include <bits/stdc++.h>
using namespace std;
using ll=long long;
int main(){ios::sync_with_stdio(0);cin.tie(0);int n,m;cin>>n>>m;vector<vector<pair<int,int>>>g(n+1);for(int i=0;i<m;i++){int a,b,c;cin>>a>>b>>c;g[a].push_back({b,c});g[b].push_back({a,c});}
vector<ll>d(n+1,LLONG_MAX);priority_queue<pair<ll,int>,vector<pair<ll,int>>,greater<>>pq;d[1]=0;pq.push({0,1});
while(!pq.empty()){auto[c,u]=pq.top();pq.pop();if(c>d[u])continue;for(auto[v,w]:g[u])if(d[v]>c+w){d[v]=c+w;pq.push({d[v],v});}}
for(int i=1;i<=n;i++)cout<<(d[i]==LLONG_MAX?-1:d[i])<<" \n"[i==n];}
