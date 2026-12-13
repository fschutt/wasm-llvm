#!/usr/bin/env node
// Record what build.sh produced, from which locked inputs, in which image.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { directoryIdentity } from '../../clang-browser/scripts/build-provenance.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
assert(process.argv.length === 4 && process.argv[2] === '--compiler', 'Expected --compiler DIR');
const compiler = path.resolve(process.argv[3]);
const lockBytes = await fs.readFile(path.join(here, 'sources.lock.json'));
const lock = JSON.parse(lockBytes);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const modules = {};
for (const tool of ['cc1', 'cc1plus', 'as', 'ld']) {
	for (const [suffix, extension] of [['Js', 'mjs'], ['Wasm', 'wasm']]) {
		const bytes = await fs.readFile(path.join(compiler, `${tool}.${extension}`));
		assert(bytes.length > 1000, `Unexpected empty/small ${tool}.${extension}`);
		if (suffix === 'Wasm') assert(bytes.subarray(0, 8).equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])), `${tool} is not WebAssembly`);
		modules[`${tool}${suffix}`] = { bytes: bytes.length, sha256: sha256(bytes) };
	}
}
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const receipt = {
	schemaVersion: 1, kind: 'gcc-reference-build-receipt', host: lock.host, target: lock.target,
	gccVersion: lock.reference.gccVersion, reference: lock.reference,
	sourcesLockSha256: sha256(lockBytes),
	sources: Object.fromEntries(Object.entries(lock.sources).map(([name, item]) => [name, { package: item.package, version: item.version }])),
	sourcePatches: Object.entries(lock.sources).flatMap(([source, item]) =>
		(item.patches ?? []).map(({ path: file, sha256: digest, reason }) => ({ source, path: file, sha256: digest, reason }))),
	modules,
	licenses: await directoryIdentity(path.join(compiler, 'licenses')),
	build: {
		nativeCompiler: run('g++-16', ['--version']).split('\n')[0],
		nativeAssembler: run('/usr/bin/x86_64-linux-gnu-as', ['--version']).split('\n')[0],
		emscriptenVersion: lock.emscripten.version, emscriptenArchiveSha256: lock.emscripten.sha256,
		node: process.version
	},
	limits: ['no gcc/g++ driver: the stages are the reference driver\'s own commands, captured separately',
		'no linker plugin and no collect2', 'one translation unit per front-end invocation', 'static ELF only']
};
await fs.writeFile(path.join(compiler, 'compiler-build.json'), `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' });
console.log(JSON.stringify({ gccVersion: receipt.gccVersion, target: receipt.target, modules }));
