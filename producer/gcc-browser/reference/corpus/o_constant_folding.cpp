// Values the compiler computes itself: floating-point folding goes through
// MPFR and MPC inside the compiler, so the compiler host must not change them.
#include <cmath>
#include <complex>
#include <cstdio>

constexpr long double pi = 3.141592653589793238462643383279502884L;
static const double table[] = { std::sqrt(2.0), std::exp(1.0), std::sin(1e22), std::pow(2.0, 0.5), std::lgamma(10.5), std::cbrt(-27.0) };
static const long double wide[] = { pi * pi, 1.0L / 3.0L, std::sqrt(2.0L), 0x1.fffffffffffffffep+16383L };
static const std::complex<double> root = std::sqrt(std::complex<double>(-4.0, 3.0));

int main() {
	for (double value : table) std::printf("%a\n", value);
	for (long double value : wide) std::printf("%La\n", value);
	std::printf("%a %a\n", root.real(), root.imag());
	__int128 big = static_cast<__int128>(1) << 100;
	unsigned long long seed;
	if (std::scanf("%llu", &seed) != 1) return 1;
	std::printf("%llu %.17g\n", static_cast<unsigned long long>((big + seed) % 1000000007), std::fmod(seed * 0.1, 7.0));
}
