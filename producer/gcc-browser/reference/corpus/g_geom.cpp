#include <bits/stdc++.h>
using namespace std;
typedef long double ld;struct Pt{double x,y;bool operator<(const Pt&o)const{return x<o.x||(x==o.x&&y<o.y);}};
double cross(const Pt&o,const Pt&a,const Pt&b){return (a.x-o.x)*(b.y-o.y)-(a.y-o.y)*(b.x-o.x);}
int main(){int n;cin>>n;vector<Pt>p(n);for(auto&q:p)cin>>q.x>>q.y;sort(p.begin(),p.end());vector<Pt>h(2*n);int k=0;
for(int i=0;i<n;i++){while(k>=2&&cross(h[k-2],h[k-1],p[i])<=0)k--;h[k++]=p[i];}for(int i=n-2,t=k+1;i>=0;i--){while(k>=t&&cross(h[k-2],h[k-1],p[i])<=0)k--;h[k++]=p[i];}
h.resize(k-1);ld area=0,per=0;for(size_t i=0;i<h.size();i++){auto&a=h[i],&b=h[(i+1)%h.size()];area+=(ld)a.x*b.y-(ld)b.x*a.y;per+=hypotl(a.x-b.x,a.y-b.y);}
cout<<fixed<<setprecision(9)<<(double)fabsl(area)/2<<' '<<(double)per<<' '<<atan2(h[0].y,h[0].x)<<'\n';}
