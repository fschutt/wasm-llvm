#include <iostream>
#include <string>
#include <algorithm>
#include <sstream>
#include <set>
#include <iomanip>
#include <vector>
using namespace std;
struct P{string name;int score;double avg;};
int main(){int n;cin>>n;vector<P>v(n);for(auto&p:v)cin>>p.name>>p.score>>p.avg;
sort(v.begin(),v.end(),[](const P&a,const P&b){return a.score!=b.score?a.score>b.score:a.name<b.name;});
set<string>seen;ostringstream os;for(auto&p:v){if(!seen.insert(p.name).second)continue;string r=p.name;reverse(r.begin(),r.end());os<<p.name<<' '<<r<<' '<<fixed<<setprecision(3)<<p.avg<<'\n';}
cout<<os.str();try{cout<<stoi(v.at(0).name)<<'\n';}catch(const exception&e){cout<<"x "<<e.what()<<'\n';}}
