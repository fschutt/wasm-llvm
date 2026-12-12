#include <bits/stdc++.h>
using namespace std;
typedef long long ll;
struct Seg{int n;vector<ll>t;Seg(int n):n(n),t(2*n){}void upd(int i,ll v){for(t[i+=n]=v;i>1;i>>=1)t[i>>1]=t[i]+t[i^1];}ll qry(int l,int r){ll s=0;for(l+=n,r+=n;l<r;l>>=1,r>>=1){if(l&1)s+=t[l++];if(r&1)s+=t[--r];}return s;}};
int main(){ios::sync_with_stdio(false);cin.tie(nullptr);int n,q;cin>>n>>q;Seg s(n);for(int i=0;i<n;i++){ll x;cin>>x;s.upd(i,x);}
 unordered_map<string,int> cnt; priority_queue<pair<ll,int>> pq; double acc=0;
 while(q--){int t,a,b;cin>>t>>a>>b;if(t==1)s.upd(a,b);else{ll r=s.qry(a,b);pq.push({r,a});acc+=sqrt((double)r);cout<<r<<'\n';}cnt[to_string(t)]++;}
 printf("%.6f %zu %d\n",acc,pq.size(),cnt["1"]);}
