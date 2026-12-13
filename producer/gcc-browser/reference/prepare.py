#!/usr/bin/env python3
"""Check the reference image against the lock and unpack the locked sources.

Runs inside the reference image. Debian source packages come from the locked
snapshot, are verified by SHA-256 and unpacked with dpkg-source, so each tree
has the distribution's own patches applied before this producer's.
"""
import argparse
import hashlib
import json
import pathlib
import shutil
import subprocess
import tarfile
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent


def file_sha256(path: pathlib.Path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def fetch(url: str, destination: pathlib.Path, sha256: str):
    if not destination.exists():
        temporary = destination.with_name(destination.name + '.partial')
        print(f'Downloading {url}', flush=True)
        with urllib.request.urlopen(url, timeout=300) as response, temporary.open('wb') as output:
            shutil.copyfileobj(response, output)
        # A cut-short or wrong download must not take the final name, or every rerun fails on it.
        if file_sha256(temporary) != sha256:
            temporary.unlink()
            raise RuntimeError(f'Digest mismatch: {url}')
        temporary.rename(destination)
    if file_sha256(destination) != sha256:
        raise RuntimeError(f'Digest mismatch: {destination}')


def check_reference(reference: dict):
    """The bundle is only meaningful for the image whose compiler it reproduces."""
    for package, version in reference['packages'].items():
        result = subprocess.run(['dpkg-query', '-W', '-f=${Version} ${db:Status-Status}', package],
                                capture_output=True, text=True)
        if result.returncode != 0 or result.stdout != f'{version} installed':
            raise RuntimeError(f'This image has {package} {result.stdout.strip() or "missing"}; the lock describes {version}. '
                               'Build in the reference image, or update the lock to the image being reproduced.')
    dumped = subprocess.check_output(['g++-16', '-dumpfullversion'], text=True).strip()
    if dumped != reference['gccVersion']:
        raise RuntimeError(f'Reference compiler reports {dumped}, expected {reference["gccVersion"]}')


def apply_patch(tree: pathlib.Path, patch: pathlib.Path, strip: int, reverse=False):
    command = ['patch', '--batch', '--fuzz=0', '--no-backup-if-mismatch', f'-p{strip}', '--input', str(patch)]
    command.append('--reverse' if reverse else '--forward')
    subprocess.run([*command, '--dry-run'], cwd=tree, check=True, stdout=subprocess.DEVNULL)
    subprocess.run(command, cwd=tree, check=True)


def verify_patched(tree: pathlib.Path, patches: list):
    for patch in patches:
        if file_sha256(HERE / patch['path']) != patch['sha256']:
            raise RuntimeError(f"Patch digest mismatch: {patch['path']}")
        for name, sha256 in patch['files'].items():
            if file_sha256(tree / name) != sha256:
                raise RuntimeError(f'Patched source differs from the lock: {tree / name}')


def prepare_source(name: str, item: dict, snapshot: str, work: pathlib.Path):
    downloads = work / 'downloads'
    destination = work / 'sources' / item['directory']
    tree = destination / item.get('tree', '.')
    stamp = destination / '.gcc-reference-source.json'
    identity = json.dumps(item, sort_keys=True)
    if destination.exists():
        if not stamp.exists() or stamp.read_text() != identity:
            raise RuntimeError(f'Refusing unknown source directory; use a fresh work directory: {destination}')
        verify_patched(tree, item.get('patches', []))
        return
    for filename, sha256 in item['files'].items():
        fetch(f"{snapshot}/{item['pool']}/{filename}", downloads / filename, sha256)
    descriptor = next(filename for filename in item['files'] if filename.endswith('.dsc'))
    # The descriptor's own digest is locked above; it names the other files' digests.
    subprocess.run(['dpkg-source', '--no-check', '-x', str(downloads / descriptor), str(destination)], check=True)
    if name == 'gcc':
        # Debian ships the upstream tarball inside its source package and applies
        # its series from debian/rules; this is the tree its compiler is built from.
        with (destination / 'patch.log').open('w') as log:
            subprocess.run(['debian/rules', 'patch'], cwd=destination, check=True, stdout=log, stderr=subprocess.STDOUT)
    if name == 'gmp':
        # The DFSG tarball has no doc directory, which GMP's configure still names.
        (destination / 'doc').mkdir(exist_ok=True)
        (destination / 'doc/Makefile.in').write_text(
            'all install check clean distclean:\n\t@true\n.PHONY: all install check clean distclean\n')
    for reverted in item.get('reverted', []):
        apply_patch(tree, destination / reverted['path'], reverted['strip'], reverse=True)
    for patch in item.get('patches', []):
        apply_patch(tree, (HERE / patch['path']).resolve(), 1)
    verify_patched(tree, item.get('patches', []))
    stamp.write_text(identity)


def prepare_emscripten(emscripten: dict, work: pathlib.Path):
    sdk = work / 'emscripten'
    stamp = sdk / '.gcc-reference-sha256'
    if sdk.exists():
        if not stamp.exists() or stamp.read_text().strip() != emscripten['sha256']:
            raise RuntimeError(f'Refusing unknown Emscripten directory: {sdk}')
        return
    archive = work / 'downloads' / 'wasm-binaries.tar.xz'
    fetch(emscripten['url'], archive, emscripten['sha256'])
    with tarfile.open(archive) as source:
        for member in source.getmembers():
            if pathlib.PurePosixPath(member.name).parts[:1] != ('install',):
                raise RuntimeError(f'Unexpected archive root in {archive}: {member.name}')
        source.extractall(sdk, filter='tar')
    version = (sdk / 'install/emscripten/emscripten-version.txt').read_text().strip().strip('"')
    if not version.startswith(emscripten['version']):
        raise RuntimeError(f'Unexpected Emscripten version: {version}')
    stamp.write_text(emscripten['sha256'] + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work', type=pathlib.Path, required=True)
    parser.add_argument('--minimum-free-gib', type=int, default=16)
    args = parser.parse_args()
    work = args.work.resolve()
    lock = json.loads((HERE / 'sources.lock.json').read_text())
    check_reference(lock['reference'])
    work.mkdir(parents=True, exist_ok=True)
    available = shutil.disk_usage(work).free
    if available < args.minimum_free_gib * 1024**3:
        raise RuntimeError(f'Build requires {args.minimum_free_gib} GiB free; {available / 1024**3:.2f} GiB available at {work}')
    (work / 'downloads').mkdir(exist_ok=True)
    (work / 'sources').mkdir(exist_ok=True)
    for name, item in lock['sources'].items():
        prepare_source(name, item, lock['reference']['snapshot'], work)
    prepare_emscripten(lock['emscripten'], work)
    print(json.dumps({'sourcesVerified': list(lock['sources']), 'emscripten': lock['emscripten']['version']}))


if __name__ == '__main__':
    main()
