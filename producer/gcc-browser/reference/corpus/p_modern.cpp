// standards: c++20 c++23 c++26
#include <algorithm>
#include <concepts>
#include <cstdio>
#include <numeric>
#include <ranges>
#include <span>
#include <string>
#include <vector>

template <std::integral T>
constexpr T gcd_all(std::span<const T> values) {
	T result = 0;
	for (T value : values) result = std::gcd(result, value);
	return result;
}

int main() {
	int n;
	if (std::scanf("%d", &n) != 1) return 1;
	std::vector<long long> values(n);
	for (auto &value : values) if (std::scanf("%lld", &value) != 1) return 1;
	std::ranges::sort(values, std::ranges::greater{});
	auto even = values | std::views::filter([](long long value) { return value % 2 == 0; }) | std::views::transform([](long long value) { return value / 2; });
	long long sum = 0;
	for (long long value : even) sum += value;
	std::string text = std::to_string(sum);
	std::printf("%s %lld %d\n", text.c_str(), gcd_all<long long>(values), static_cast<int>(std::ranges::count_if(values, [](long long value) { return value < 0; })));
}
