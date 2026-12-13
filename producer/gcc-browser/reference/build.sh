#!/usr/bin/env bash
# Build the reference image's own compiler for the browser: Debian's patched
# GCC and binutils sources, configured for the target as Debian configures
# them, hosted on Emscripten. Run inside the reference image (see README.md).
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
work=${GCC_WASM_WORK_DIR:?Set GCC_WASM_WORK_DIR to an isolated build directory}
output=${GCC_WASM_OUT_DIR:?Set GCC_WASM_OUT_DIR to a new compiler output directory}
jobs=${GCC_WASM_JOBS:-2}
[[ $jobs =~ ^[1-9][0-9]*$ ]] || { echo 'GCC_WASM_JOBS must be positive' >&2; exit 2; }
mkdir -p "$work"
work=$(realpath "$work")
[[ ! -e $output ]] || { echo "Output already exists: $output" >&2; exit 2; }
output=$(realpath -m "$output")
case "$output/" in "$work/sources/"*|"$work/emscripten/"*|"$work/build/"*) echo 'Output overlaps build inputs' >&2; exit 2;; esac
for tool in python3 node make gcc-16 g++-16 bison flex xz patch quilt dpkg-source autoconf gawk; do
  command -v "$tool" >/dev/null || { echo "Missing build tool: $tool" >&2; exit 2; }
done
python3 "$script_dir/prepare.py" --work "$work" --minimum-free-gib "${GCC_WASM_MIN_FREE_GIB:-16}"

lock="$script_dir/sources.lock.json"
directory() { node -p "require(process.argv[1]).sources[process.argv[2]].directory" "$lock" "$1"; }
source_root="$work/sources"
gcc_package="$source_root/$(directory gcc)"
gcc_source="$gcc_package/src"
binutils_source="$source_root/$(directory binutils)"
gcc_debian=$(node -p "require(process.argv[1]).sources.gcc.version" "$lock")
gcc_version=$(node -p "require(process.argv[1]).reference.gccVersion" "$lock")

sdk="$work/emscripten/install"
export PATH="$sdk/emscripten:$PATH"
export EM_CONFIG="$work/emscripten.config" EM_CACHE="$work/emscripten-cache"
cat > "$EM_CONFIG" <<EOF
LLVM_ROOT = '$sdk/bin'
BINARYEN_ROOT = '$sdk'
NODE_JS = '$(command -v node)'
EOF
[[ $(emcc --version | head -1) == *"$(node -p "require(process.argv[1]).emscripten.version" "$lock")"* ]] || { echo 'Unexpected Emscripten version' >&2; exit 2; }

build_triple=x86_64-linux-gnu
target=x86_64-linux-gnu
host=wasm32-unknown-emscripten
wasmdeps="$work/host-libraries"
mkdir -p "$work/build" "$wasmdeps" "$output"

# Programs that run during the build stay native and are the reference
# image's own compiler. Everything that ships is compiled by emcc/em++.
export CC_FOR_BUILD=gcc-16 CXX_FOR_BUILD=g++-16 HOST_CC=gcc-16 HOST_CXX=g++-16 BUILD_CC=gcc-16
export CFLAGS_FOR_BUILD='-O2' CXXFLAGS_FOR_BUILD='-O2'
export CONFIG_SITE="$work/emscripten.config.site"
cat > "$CONFIG_SITE" <<'EOF'
am_cv_ar_has_plugin=no
am_cv_ranlib_has_plugin=no
# See ../build.sh: Emscripten's _Unwind_GetIPInfo aborts, so libbacktrace must
# use its nounwind fallback to keep an internal compiler error reportable.
case "${host_alias:-}" in
  wasm32-*-emscripten) ac_cv_func__Unwind_Backtrace=no ;;
esac
EOF
hostflags='-Os -g0 -DHAVE_PSIGNAL=1 -DELIDE_CODE'
# The same module contract as ../build.sh. zlib is each source tree's own copy.
moduleflags='-Os -g0 -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createModule -sENVIRONMENT=worker,node -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain,HEAPU8 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=128MB -sMAXIMUM_MEMORY=2GB -sSTACK_SIZE=16MB'

# The versions of GMP, MPFR, MPC and ISL that Debian's compiler links, because
# constant folding is computed by them.
for name in gmp mpfr mpc isl; do
  build="$work/build/$name"
  [[ -f $build/.installed ]] && continue
  mkdir -p "$build"
  cd "$build"
  extra=()
  case "$name" in
    gmp) extra+=(--disable-assembly);;
    mpfr) extra+=(--with-gmp="$wasmdeps");;
    mpc) extra+=(--with-gmp="$wasmdeps" --with-mpfr="$wasmdeps");;
    isl) extra+=(--with-gmp-prefix="$wasmdeps");;
  esac
  emconfigure "$source_root/$(directory "$name")/configure" --build="$build_triple" --host="$host" \
    --prefix="$wasmdeps" --disable-shared --enable-static "${extra[@]}" \
    CC_FOR_BUILD=gcc-16 CFLAGS="$hostflags" CXXFLAGS="$hostflags"
  emmake make -j"$jobs"
  emmake make install
  touch .installed
done

# debian/rules exports these while configuring binutils: ld's emulation
# scripts take their multiarch library search directories from them.
export DEB_TARGET_MULTIARCH=x86_64-linux-gnu DEB_TARGET_MULTIARCH32=i386-linux-gnu DEB_TARGET_MULTIARCHX32=x86_64-linux-gnux32
build="$work/build/binutils"
mkdir -p "$build"
cd "$build"
# Debian's options (debian/rules, amd64) that decide what as and ld write.
# Its plugin, shared-library, NLS and jansson options only concern the host.
if [[ ! -f Makefile ]]; then
  emconfigure "$binutils_source/configure" --build="$build_triple" --host="$host" --target="$target" \
    --prefix=/usr --sysconfdir=/etc --libdir=/usr/lib/x86_64-linux-gnu --with-sysroot=/ \
    --enable-obsolete --enable-default-hash-style=gnu --enable-deterministic-archives \
    --disable-compressed-debug-sections --enable-new-dtags --disable-x86-used-note \
    --disable-default-execstack --with-pkgversion='GNU Binutils for Debian' \
    --enable-targets=i686-linux-gnu,x86_64-linux-gnux32,x86_64-pep --enable-warn-rwx-segments \
    --enable-64-bit-bfd --enable-ld=default --disable-gold --disable-gdb --disable-gdbserver --disable-sim \
    --disable-nls --disable-werror --disable-gprof --disable-gprofng --disable-plugins \
    --disable-shared --disable-debuginfod --without-zstd --disable-jansson \
    CC_FOR_BUILD=gcc-16 CXX_FOR_BUILD=g++-16 CFLAGS="$hostflags" CXXFLAGS="$hostflags" \
    LDFLAGS="$moduleflags" MAKEINFO=true
fi
emmake make -j"$jobs" all-libiberty all-bfd all-opcodes all-libsframe all-zlib MAKEINFO=true
emmake make -j"$jobs" all-gas all-ld MAKEINFO=true
for pair in gas/as-new:as ld/ld-new:ld; do
  install -m644 "$build/${pair%%:*}" "$output/${pair##*:}.mjs"
  install -m644 "$build/${pair%%:*}.wasm" "$output/${pair##*:}.wasm"
done

build="$work/build/gcc"
mkdir -p "$build"
cd "$build"
# GCC's configure asks an assembler and a linker which features the target
# has. The reference image's own are the ones its compiler was configured with.
probe_as=/usr/bin/x86_64-linux-gnu-as
probe_ld=/usr/bin/x86_64-linux-gnu-ld
# Debian's options (gcc -v in the image) that decide what cc1 and cc1plus do:
# default PIE, multiarch, the multilib list, tuning, the offload defaults that
# add -foffload-options, the sysroot and the installation prefix. Languages
# other than C and C++, the driver, plugins, LTO and the target libraries are
# not built: the bundle uses the image's own target files.
if [[ ! -f Makefile ]]; then
  emconfigure "$gcc_source/configure" --build="$build_triple" --host="$host" --target="$target" \
    --with-pkgversion="Debian $gcc_debian" --with-bugurl=file:///usr/share/doc/gcc-16/README.Bugs \
    --enable-languages=c,c++ --prefix=/usr --with-gcc-major-version-only \
    --libexecdir=/usr/libexec --libdir=/usr/lib --with-sysroot=/ \
    --enable-threads=posix --enable-gnu-unique-object --enable-default-pie --enable-multiarch \
    --with-arch-32=i686 --with-abi=m64 --with-multilib-list=m32,m64,mx32 --enable-multilib \
    --with-tune=generic --enable-linker-build-id --enable-checking=release \
    --enable-offload-targets=nvptx-none=/build/reproducible-path/gcc-16-$gcc_version/debian/tmp-nvptx/usr,amdgcn-amdhsa=/build/reproducible-path/gcc-16-$gcc_version/debian/tmp-gcn/usr \
    --enable-offload-defaulted --without-cuda-driver \
    --with-as="$probe_as" --with-ld="$probe_ld" \
    --with-gmp="$wasmdeps" --with-mpfr="$wasmdeps" --with-mpc="$wasmdeps" --with-isl="$wasmdeps" \
    --disable-bootstrap --disable-shared --disable-nls \
    --disable-libssp --disable-libada --disable-libquadmath \
    --disable-libgomp --disable-libvtv --disable-libstdcxx --disable-libsanitizer \
    --disable-libatomic --disable-libcc1 --disable-libitm --disable-lto --disable-plugin \
    --disable-gcov --disable-c++-tools --disable-libgdiagnostics --without-zstd \
    --disable-werror --disable-fixincludes \
    CC_FOR_BUILD=gcc-16 CXX_FOR_BUILD=g++-16 CFLAGS="$hostflags" CXXFLAGS="$hostflags" \
    GCC_FOR_TARGET=gcc-16 CXX_FOR_TARGET=g++-16 MAKEINFO=true
fi
# A compiler built for another host looks for the C++ headers in the cross
# layout (<prefix>/<target>/include/c++). The reference compiler is native, so
# give both directories their native value before anything is compiled.
emmake make -j"$jobs" configure-gcc CFLAGS="$hostflags" CXXFLAGS="$hostflags" \
  GCC_FOR_TARGET=gcc-16 CXX_FOR_TARGET=g++-16 MAKEINFO=true
sed -i -E 's|^(gcc_gxx(_libcxx)?_include_dir = \$\(libsubdir\)/\$\(libsubdir_to_prefix\))'"$target"'/|\1|' gcc/Makefile
native_directories() {
  [[ $(grep -c -E '^gcc_gxx(_libcxx)?_include_dir = \$\(libsubdir\)/\$\(libsubdir_to_prefix\)include/c\+\+/' gcc/Makefile) == 2 ]] ||
    { echo 'GCC does not use the native C++ header directories; use a fresh build directory' >&2; exit 2; }
}
native_directories
emmake make -j"$jobs" all-gcc CFLAGS="$hostflags" CXXFLAGS="$hostflags" \
  GCC_FOR_TARGET=gcc-16 CXX_FOR_TARGET=g++-16 MAKEINFO=true
# Link again with the module contract after the ordinary build graph succeeded.
rm -f gcc/cc1 gcc/cc1plus
emmake make -j"$jobs" -C gcc cc1 cc1plus \
  CFLAGS="$hostflags" CXXFLAGS="$hostflags" LDFLAGS="$moduleflags" MAKEINFO=true
native_directories
for tool_name in cc1 cc1plus; do
  install -m644 "$build/gcc/$tool_name" "$output/$tool_name.mjs"
  install -m644 "$build/gcc/$tool_name.wasm" "$output/$tool_name.wasm"
done

mkdir "$output/licenses"
for name in gcc binutils gmp mpfr mpc isl; do
  package="$source_root/$(directory "$name")"
  mkdir "$output/licenses/$name"
  install -m644 "$package/debian/copyright" "$output/licenses/$name/debian-copyright"
  tree="$package"
  [[ $name == gcc ]] && tree="$gcc_source"
  while IFS= read -r -d '' notice; do
    install -m644 "$notice" "$output/licenses/$name/$(basename "$notice")"
  done < <(find "$tree" -maxdepth 1 -type f \( -name 'COPYING*' -o -name 'COPYRIGHT*' -o -name 'LICENSE*' \) -print0)
done
install -m644 "$sdk/emscripten/LICENSE" "$output/licenses/emscripten-LICENSE"
node "$script_dir/build-receipt.mjs" --compiler "$output"
printf 'Reference GCC Wasm compiler built: %s\n' "$output"
