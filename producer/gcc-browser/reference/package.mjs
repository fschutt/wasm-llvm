#!/usr/bin/env node
// Package a reference bundle: the Wasm tools built by build.sh, the reference
// image's own target files, and the reference driver's captured commands.
// The manifest keeps the gcc-toolchain.v1 shape and adds `referenceDriver`.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, identity, readNativeTree, validateGnuSysroot, validateProvenance } from '../../clang-browser/cross/package.mjs';
import { directoryIdentity } from '../../clang-browser/scripts/build-provenance.mjs';
import { deterministicTar } from '../../clang-browser/scripts/package-language-sysroots.mjs';
import { referenceStages, validateReferenceDriver } from './driver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const modules = ['cc1', 'cc1plus', 'as', 'ld'];
const inside = (root, candidate) => {
	const relative = path.relative(root, candidate);
	return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** The sysroot path a captured absolute path opens; the reference image's /lib is its /usr/lib. */
const sysrootPath = (has, name) => {
	const relative = path.posix.normalize(name).slice(1);
	return has(relative) || !has(`usr/${relative}`) ? relative : `usr/${relative}`;
};

/** Every absolute file a captured command names must be in the bundle's tree. */
export function assertDriverInputs(driver, has) {
	for (const [language, { standards }] of Object.entries(driver.languages)) {
		const { stages } = { stages: referenceStages(driver, { language, standard: Object.keys(standards)[0],
			assembly: '/tmp/a.s', object: '/tmp/a.o', output: '/tmp/a.out' }) };
		for (const argument of stages.find((stage) => stage.tool === 'ld').argv) {
			if (!argument.startsWith('/') || argument.startsWith('/tmp/')) continue;
			assert(has(sysrootPath(has, argument)), `The ${language} link names a file the sysroot lacks: ${argument}`);
		}
	}
}

/**
 * Static link inputs no captured command can reach. A static link opens the
 * files its command names, `libNAME.a` for each `-lNAME` in each `-L`
 * directory, and what a linker script among those groups; every other archive
 * and object is never read. Headers are not link inputs and all stay.
 */
export function unreachableLinkInputs(driver, files) {
	const byPath = new Map(files.map((file) => [file.path, file]));
	const resolve = (name) => sysrootPath((relative) => byPath.has(relative), name);
	const reachable = new Set();
	const pending = [];
	const directories = [];
	for (const [language, { standards }] of Object.entries(driver.languages)) {
		const { argv } = referenceStages(driver, { language, standard: Object.keys(standards)[0],
			assembly: '/tmp/a.s', object: '/tmp/a.o', output: '/tmp/a.out' }).find((stage) => stage.tool === 'ld');
		// A dynamic link would also search shared objects; keep everything then.
		if (!argv.includes('-static')) return [];
		directories.push(...argv.filter((argument) => argument.startsWith('-L')).map((argument) => argument.slice(2)));
		for (const argument of argv) {
			if (argument.startsWith('-l')) pending.push(...directories.map((directory) => `${directory}/lib${argument.slice(2)}.a`));
			else if (argument.startsWith('/') && !argument.startsWith('/tmp/')) pending.push(argument);
		}
	}
	while (pending.length) {
		const name = resolve(pending.pop());
		const file = byPath.get(name);
		if (!file || reachable.has(name)) continue;
		reachable.add(name);
		const bytes = Buffer.from(file.bytes);
		if (name.endsWith('.o') || bytes.subarray(0, 8).toString('latin1') === '!<arch>\n') continue;
		// A linker script (GROUP, INPUT, AS_NEEDED ...): follow every path and -lNAME it
		// mentions. Taking more than a script opens only keeps more files.
		for (const [, member, library] of bytes.toString('latin1').replace(/\/\*[^]*?\*\//g, ' ').matchAll(/(?<![^\s(,])(?:(\/[^\s(),]+)|-l([^\s(),]+))/g)) {
			if (member) pending.push(member);
			else pending.push(...directories.map((directory) => `${directory}/lib${library}.a`));
		}
	}
	return files.filter((file) => /\.[ao]$/.test(file.path) && !reachable.has(file.path)).map((file) => file.path);
}

export async function packageReference({ compiler, sysroot, provenance, driver: driverFile, output }) {
	compiler = await fs.realpath(compiler);
	sysroot = await fs.realpath(sysroot);
	const out = path.resolve(output);
	assert(![compiler, sysroot].some((input) => inside(input, out) || inside(out, input)), 'Output must not overlap input trees');
	const profileBytes = await fs.readFile(path.join(here, 'profile.json'));
	const profile = JSON.parse(profileBytes);
	const lockBytes = await fs.readFile(path.join(here, 'sources.lock.json'));
	const lock = JSON.parse(lockBytes);
	const receiptBytes = await fs.readFile(path.join(compiler, 'compiler-build.json'));
	const receipt = JSON.parse(receiptBytes);
	assert.equal(receipt.schemaVersion, 1, 'Unsupported compiler receipt');
	assert.equal(receipt.kind, 'gcc-reference-build-receipt', 'Expected a reference GCC build receipt');
	for (const field of ['host', 'target', 'gccVersion']) assert.equal(receipt[field], profile[field], `Wrong compiler ${field}`);
	assert.equal(receipt.sourcesLockSha256, digest(lockBytes), 'Compiler sources differ from the reference lock');
	assert.deepEqual(receipt.licenses, await directoryIdentity(path.join(compiler, 'licenses')), 'Compiler host dependency notices differ from their build receipt');
	const patchFiles = [];
	for (const patch of receipt.sourcePatches) {
		const bytes = await fs.readFile(path.join(here, patch.path));
		assert.equal(digest(bytes), patch.sha256, `Source patch changed: ${patch.path}`);
		patchFiles.push({ path: `patches/${patch.source}/${path.basename(patch.path)}`, bytes });
	}

	const provenanceBytes = await fs.readFile(provenance);
	const gnu = validateProvenance(JSON.parse(provenanceBytes));
	assert.equal(gnu.gccVersion, profile.gccMajor, 'GNU target installation must match GCC major');
	assert.equal(gnu.compilerVersion, profile.gccVersion, 'GNU target libraries must match the compiler version');
	// The target files must be the locked image's, package for package.
	const imported = new Map(gnu.source.packages.map((item) => [item.name.split(':')[0], item.version]));
	for (const name of ['libc6-dev', 'linux-libc-dev', 'libgcc-16-dev', 'libstdc++-16-dev']) {
		assert.equal(imported.get(name), lock.reference.packages[name], `The sysroot's ${name} is not the reference lock's`);
	}
	const emptyDirectories = [];
	const files = await readNativeTree(sysroot, emptyDirectories);
	const layout = validateGnuSysroot(files, gnu, { linker: 'gnu', emptyDirectories });
	const resourceDir = `${layout.gccInstallation}/include`;
	const names = new Set(files.map((file) => file.path));
	// The reference image's compiler headers come with its target files; they
	// are not generated by this build.
	for (const name of ['stddef.h', 'stdarg.h', 'limits.h', 'syslimits.h', 'stdint.h', 'immintrin.h']) {
		assert(names.has(`${resourceDir.slice('/sysroot/'.length)}/${name}`), `The reference sysroot lacks the compiler header ${name}`);
	}
	const driverBytes = await fs.readFile(driverFile);
	const driver = validateReferenceDriver(JSON.parse(driverBytes));
	assertDriverInputs(driver, (name) => names.has(name));
	// The bundle carries only what the captured links can open.
	const omitted = new Set(unreachableLinkInputs(driver, files));
	const shipped = files.filter((file) => !omitted.has(file.path));

	const assets = {};
	const payloads = [];
	for (const tool of modules) for (const [suffix, extension] of [['Js', 'mjs'], ['Wasm', 'wasm']]) {
		const key = `${tool}${suffix}`, name = `${tool}.${extension}`;
		const bytes = await fs.readFile(path.join(compiler, name));
		assert.deepEqual(identity(bytes), receipt.modules?.[key], `${name} differs from its compiler receipt`);
		if (extension === 'wasm') assert(WebAssembly.validate(bytes), `${name} is not a valid WebAssembly module`);
		else assert(bytes.length > 0 && /\bexport\b/.test(bytes.toString()), `${name} is not an ES module loader`);
		assets[key] = { path: name, ...identity(bytes) };
		payloads.push({ path: name, bytes });
	}
	const notices = await readNativeTree(path.join(compiler, 'licenses'));
	assert(notices.length > 0, 'Compiler host dependency notices are required');
	const tar = deterministicTar(shipped, emptyDirectories);
	assets.sysroot = { path: 'sysroot.tar', ...identity(tar) };
	payloads.push({ path: assets.sysroot.path, bytes: tar });
	const inventoryBytes = Buffer.from(`${JSON.stringify(shipped.map((file) => ({ path: file.path, ...identity(file.bytes) })), null, 2)}\n`);
	const manifest = {
		schemaVersion: 1, kind: profile.id, host: profile.host, target: profile.target,
		compiler: { family: 'gcc', version: profile.gccVersion },
		cpuProfiles: profile.cpuProfiles, linkMode: profile.linkMode, capabilities: profile.capabilities,
		sysrootPath: '/sysroot', gccInstallation: layout.gccInstallation, resourceDir,
		assets, fileCount: shipped.length,
		// In reference mode the sysroot archive is mounted at / instead of at
		// sysrootPath, and these commands run unchanged.
		referenceDriver: driver,
		gnu: { gccVersion: gnu.gccVersion, compilerVersion: gnu.compilerVersion,
			glibcVersion: gnu.glibcVersion, distribution: gnu.distribution,
			source: 'gnu-provenance.json', licenses: gnu.licenseFiles },
		provenance: { compilerReceipt: { path: 'compiler-build.json', ...identity(receiptBytes) },
			gnuReceipt: { path: 'gnu-provenance.json', ...identity(provenanceBytes) },
			sources: { path: 'sources.lock.json', ...identity(lockBytes) },
			profile: { path: 'profile.json', ...identity(profileBytes) },
			referenceDriver: { path: 'reference-driver.json', ...identity(driverBytes) },
			inventory: { path: 'sysroot-files.json', ...identity(inventoryBytes) },
			omittedLinkInputs: [...omitted].sort(),
			reference: lock.reference,
			sourcePatches: receipt.sourcePatches,
			hostLicenseFiles: notices.map((file) => ({ path: `licenses/${file.path}`, ...identity(file.bytes) })) },
		unsupported: profile.unsupported,
		qualification: { status: 'unverified', note: 'reference/verify.mjs compares this bundle with the reference driver inside the reference image; its report names this manifest hash.' }
	};
	await fs.mkdir(path.dirname(out), { recursive: true });
	await fs.mkdir(out);
	payloads.push({ path: 'compiler-build.json', bytes: receiptBytes },
		{ path: 'gnu-provenance.json', bytes: provenanceBytes },
		{ path: 'sources.lock.json', bytes: lockBytes },
		{ path: 'profile.json', bytes: profileBytes },
		{ path: 'reference-driver.json', bytes: driverBytes },
		{ path: 'sysroot-files.json', bytes: inventoryBytes },
		...patchFiles,
		...notices.map((file) => ({ path: `licenses/${file.path}`, bytes: file.bytes })));
	for (const file of payloads) {
		await fs.mkdir(path.dirname(path.join(out, file.path)), { recursive: true });
		await fs.writeFile(path.join(out, file.path), file.bytes, { flag: 'wx' });
	}
	const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
	await fs.writeFile(path.join(out, 'gcc-toolchain.v1.json'), manifestBytes, { flag: 'wx' });
	return { manifestSha256: digest(manifestBytes), assets };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const options = {};
		const args = process.argv.slice(2);
		for (let index = 0; index < args.length; index += 2) {
			const key = { '--compiler': 'compiler', '--sysroot': 'sysroot', '--provenance': 'provenance', '--driver': 'driver', '--output': 'output' }[args[index]];
			assert(key && !options[key] && args[index + 1], 'Usage: node producer/gcc-browser/reference/package.mjs --compiler DIR --sysroot DIR --provenance JSON --driver JSON --output NEW_DIR');
			options[key] = args[index + 1];
		}
		assert(Object.keys(options).length === 5, 'Expected --compiler, --sysroot, --provenance, --driver and --output');
		console.log(JSON.stringify(await packageReference(options), null, 2));
	} catch (error) { console.error(error.message); process.exitCode = 1; }
}
