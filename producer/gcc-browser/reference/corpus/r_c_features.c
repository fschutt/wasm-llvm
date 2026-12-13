#include <complex.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct item { uint32_t key; double weight; char name[12]; };

static int by_key(const void *a, const void *b) {
	const struct item *x = a, *y = b;
	return (x->key > y->key) - (x->key < y->key);
}

int main(void) {
	int n;
	if (scanf("%d", &n) != 1 || n < 0 || n > 100000) return 1;
	struct item *items = calloc((size_t)n + 1, sizeof *items);
	if (!items) return 1;
	for (int i = 0; i < n; i++) {
		if (scanf("%u %lf %11s", &items[i].key, &items[i].weight, items[i].name) != 3) return 1;
	}
	qsort(items, (size_t)n, sizeof *items, by_key);
	double total = 0;
	unsigned long long mix = 1469598103934665603ULL;
	for (int i = 0; i < n; i++) {
		total += items[i].weight * sqrt((double)items[i].key);
		for (size_t j = 0; j < strlen(items[i].name); j++) mix = (mix ^ (unsigned char)items[i].name[j]) * 1099511628211ULL;
	}
	double complex z = cexp(I * total);
	printf("%.9f %.9f %llu %a\n", creal(z), cimag(z), mix, ldexp(3.141592653589793, 3));
	free(items);
	return 0;
}
