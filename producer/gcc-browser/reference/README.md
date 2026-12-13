# Reference bundles: the browser reproduces one server's compiler

The generic recipe in the parent directory builds upstream GCC with its own
choice of options and sysroot. A **reference bundle** instead copies one
specific native toolchain, so that the browser produces, from the same source
text, the executable that toolchain's driver produces — byte for byte. The
server is the reference and is never changed; the bundle is rebuilt to follow
it.

The reference implemented here is the compile step of the
[aonohako](https://github.com/seo-rii/aonohako) judge image: Debian trixie with
`gcc-16`/`g++-16` from sid, running `gcc|g++ <source> -O2 -Wall -lm --static …`.

## What has to match, and how

| Part                           | How the bundle matches it                                                                                                                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cc1`, `cc1plus`               | Debian's patched `gcc-16` source package (`debian/rules patch`), configured with the options of Debian's build that affect the target compiler (prefix, sysroot, default PIE, multiarch, multilib, tuning, checking). Hosted on Emscripten instead of x86-64. |
| `as`, `ld`                     | Debian's `binutils` source package with Debian's options. One patch makes BFD's string hash 64-bit on every host; without it a 32-bit host orders hashed sections differently and the linked bytes differ.                                                    |
| Headers, libraries, startfiles | The reference image's own files (`libc6-dev`, `linux-libc-dev`, `libgcc-16-dev`, `libstdc++-16-dev`), kept at their own paths under `usr/`. The consumer mounts them at `/usr`, so every path the compiler embeds or searches is the server's.                |
| Commands                       | Not written by hand. `capture-driver.mjs` asks the reference driver (`-###`) what it runs for each language and standard and records the `cc1`/`as`/`ld` argument lists. The LTO plugin arguments are dropped (nothing here is built with LTO).               |
| Source path                    | The judge compiles `<work directory>/Main.cpp` by absolute path, with that directory as the working directory. The profile fixes the directory name; the consumer writes the source there and changes into it.                                                |

GMP, MPFR, MPC and ISL come from the Debian source packages of the same
snapshot, so constant folding and loop optimisation use the same library
versions as the reference compiler.

Two things in the Debian tree are changed for the Emscripten host, both
recorded in `sources.lock.json`: Debian's `gcc-verbose-lto-link.diff` (which
wraps the compiler link in `/usr/bin/time`) is reverted, and the parent recipe's
two host patches (PCH relocation, x86 builtin table types) are applied. A cross
build would also default to a cross layout for the C++ headers; `build.sh`
restores the native directories and checks that it did.

## Build

Everything runs **inside the reference image** (or an exact replica: the base
image digest and package versions are in `sources.lock.json`, and
`prepare.py` refuses to continue when the installed versions differ). Build
tools, on top of the image: `dpkg-dev make patch quilt autoconf automake m4
bison flex gawk file python3 xz-utils autogen libtool sharutils lsb-release
ca-certificates`, and Node.js 20 or newer. About 16 GiB of disk and 8 GiB of
memory are needed; a four-core machine takes roughly an hour.

```sh
ref=producer/gcc-browser/reference

GCC_WASM_WORK_DIR=/large-disk/work \
GCC_WASM_OUT_DIR=/large-disk/compiler \
GCC_WASM_JOBS=3 bash $ref/build.sh

node $ref/capture-driver.mjs --profile $ref/profiles/aonohako.json \
  --output /large-disk/reference-driver.json
node producer/clang-browser/cross/import-sysroot.mjs --compiler g++-16 --gcc-headers \
  --output /large-disk/sysroot --provenance /large-disk/gnu-provenance.json
node $ref/package.mjs --compiler /large-disk/compiler --sysroot /large-disk/sysroot \
  --provenance /large-disk/gnu-provenance.json --driver /large-disk/reference-driver.json \
  --output /large-disk/bundle

node $ref/verify.mjs --bundle /large-disk/bundle --profile $ref/profiles/aonohako.json \
  --corpus $ref/corpus --output /large-disk/verification.json
```

`--gcc-headers` makes the sysroot importer take every header of GCC's own
include directory and `libatomic_asneeded.a` from the image, because a
reference bundle has no separately built resource-header overlay.

`package.mjs` leaves out the archives and startfiles that no captured link can
open. A static link reads the files its command names, `libNAME.a` for each
`-lNAME` in each `-L` directory, and what a linker script among those groups
(`libm.a` groups `libm-2.43.a` and `libmvec.a`); nothing else under the library
directories is ever read, so leaving it out cannot change an executable. For the
judge image that is 27 files, `libstdc++exp.a` (15 MB) the largest: the sysroot
archive goes from 66.8 MB to 50.5 MB, and from 15.1 MB to 11.6 MB compressed.
The manifest lists them (`provenance.omittedLinkInputs`). Every header stays.
`gnu-provenance.json` stays the import receipt: the archive holds its files
less those, and `sysroot-files.json` lists what it holds.

Sources are fetched from `snapshot.debian.org` by the hashes in the lock, and
Emscripten from the release archive named there. Outputs must be new
directories.

## The bundle

The manifest keeps the `gcc-toolchain.v1` shape of the generic bundle and adds
`referenceDriver`: the work directory and, per language, the source file name,
the `-std=` argument for each standard and the three stage commands with
`{source}`, `{assembly}`, `{object}`, `{output}` and `{standard}` placeholders.
`@wasm-idle/gcc` runs exactly those stages when a compile request sets
`reference: true`; it accepts only the code, the language and the standard, so
nothing in the browser can choose a different option.

A consumer may precompile `bits/stdc++.h` and offer it to the C++ front end
(`-isystem /pch` before the captured arguments), although the server never
does. The header is made the way the reference driver makes one — the captured
C++ command with the header in place of the source — and GCC restores from it
the state it had after reading the header, so the executable is the same.
That is verified, not assumed: see below.

To host a bundle, publish the directory with `gcc-toolchain.gzip.v1.json` (from
`wasm-idle`'s `scripts/prepare-gcc-cross-compressed.mjs`) and keep the
uncompressed `cc1.wasm`, `cc1plus.wasm`, `as.wasm` and `ld.wasm` beside their
`.gz` files. With `streamingTools: true`, `@wasm-idle/gcc` compiles those files
while they download, pinned by the manifest's SHA-256 as Subresource Integrity,
and the browser keeps the compiled code with its HTTP cache entry: a returning
visit's first C++ compile in Chromium took 1.9 to 2.8 seconds instead of 3.8 to
4.0. Serve them as `application/wasm`, cacheable, with CORS for the page's origin
and an HTTP `Content-Encoding` (brotli: 8.1 MB for the C++ tools, against
9.6 MB of `.gz`). A host that cannot only costs the warm start: the browser then
loads the `.gz` files.

## Verification

`verify.mjs` compiles every corpus program under every standard of the profile
twice — with the image's native driver and with the bundle's Wasm tools (in
Node, through `stages.mjs`) — and compares the executables' SHA-256. A program
both sides reject counts as agreement; a program only one side accepts is a
difference. A first-line comment `// standards: c++20 c++23` narrows a program
to the standards it is written for. The command exits non-zero on any
difference.

Every C++ case is then compiled a third time with a precompiled
`bits/stdc++.h` offered as a consumer offers it, and must give the same
executable again. The report records each standard's header (size, hash, time)
and each case's time with it. In a browser the front end of a `bits/stdc++.h`
program runs about two and a half times faster with the header (1.5 s to
0.65 s for C++17); the times in this report also include laying out the
sysroot for every stage in Node.

The corpus covers the standard library paths competitive programs use (I/O,
containers, strings, `bits/stdc++.h`, policy-based data structures), GCC
pragmas and target attributes, exceptions and threads, `libm` and constant
folding, assertion file names, include paths that pass through a regular file,
and programs that strict `-std=` modes reject.

## Limits

- **`__FILE__`.** The judge compiles in a directory whose name is random per
  job, so a program that embeds its own path (`assert`, `__FILE__`) does not
  compile to the same bytes twice on the server either. The bundle uses the
  profile's fixed directory. Such programs behave the same but hash differently.
- **The reference moves.** The judge image installs its compiler from Debian sid
  without pinning. When the image is rebuilt, update `sources.lock.json` to the
  versions in the new image and rebuild; `prepare.py` and `package.mjs` both
  refuse a mismatch rather than produce a bundle for a different compiler.
- **Archives read as data.** A program that reads one of the omitted archives
  as data (`#embed`, `.incbin`) compiles on the server and is rejected here.
- **Reference mode only.** This bundle is verified through its captured driver
  commands. The generic request options of `@wasm-idle/gcc` (free choice of
  optimisation level, CPU, emit kind) are not verified against it.
- **Module bytes.** The lock fixes every input, but the Wasm modules are not yet
  shown to be bit-reproducible across machines. What is verified is the bundle's
  output, not the bundle's own hash.
