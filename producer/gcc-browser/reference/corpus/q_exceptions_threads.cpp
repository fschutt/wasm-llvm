#include <atomic>
#include <cstdio>
#include <functional>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>

struct Node {
	virtual ~Node() = default;
	virtual long long eval(const std::map<std::string, long long> &env) const = 0;
};
struct Var : Node {
	std::string name;
	explicit Var(std::string n) : name(std::move(n)) {}
	long long eval(const std::map<std::string, long long> &env) const override {
		auto it = env.find(name);
		if (it == env.end()) throw std::out_of_range("unbound " + name);
		return it->second;
	}
};
struct Div : Node {
	std::unique_ptr<Node> a, b;
	Div(std::unique_ptr<Node> x, std::unique_ptr<Node> y) : a(std::move(x)), b(std::move(y)) {}
	long long eval(const std::map<std::string, long long> &env) const override {
		long long d = b->eval(env);
		if (d == 0) throw std::domain_error("division by zero");
		return a->eval(env) / d;
	}
};

std::atomic<long long> counter{0};
thread_local int depth = 0;

int main() {
	long long x, y;
	if (std::scanf("%lld %lld", &x, &y) != 2) return 1;
	Div tree(std::make_unique<Var>("x"), std::make_unique<Var>("y"));
	std::function<long long()> run = [&] { ++depth; return tree.eval({{"x", x}, {"y", y}}); };
	try {
		counter += run();
		std::printf("%lld %d\n", counter.load(), depth);
	} catch (const std::exception &error) {
		std::printf("error: %s\n", error.what());
	}
}
