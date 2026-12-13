// assert() and __FILE__ put the source path in the executable. The profile's
// work directory fixes that path here; a judge that compiles each job in a
// directory with a random name does not reproduce its own output for these.
#include <cassert>
#include <cstdio>

int main() {
	int n;
	if (std::scanf("%d", &n) != 1) return 1;
	assert(n >= 0);
	std::printf("%s %d\n", __FILE__, n);
}
