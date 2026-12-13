#include <bits/stdc++.h>
using namespace std;
int main(){int n;cin>>n;vector<int>a(n);for(auto&x:a)cin>>x;sort(a.begin(),a.end());map<int,int>m;for(int x:a)m[x]++;for(auto&[k,v]:m)cout<<k<<" "<<v<<"\n";}
