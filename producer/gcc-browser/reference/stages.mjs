// Run a reference driver's stages with the bundle's Wasm tools in Node. The
// sysroot is laid out as on the reference system (/usr/...), so the commands
// are the reference driver's own, unchanged.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readTarEntries } from '../../../scripts/lib/tar.mjs';
import { requireDirectoryTraversal } from '../qualification/directory-traversal.mjs';
import { referenceStages, validateReferenceDriver } from './driver.mjs';

const sysroots = new WeakMap();
const OUTPUTS = { assembly: '/tmp/program.s', object: '/tmp/program.o', output: '/tmp/program.elf' };

/** Where a consumer offers a precompiled bits/stdc++.h: first on the system include path. */
const HEADER_DIRECTORY = '/pch';
const HEADER = `${HEADER_DIRECTORY}/bits/stdc++.h.gch`;

async function sysrootOf(bundle) {
	if (!sysroots.has(bundle)) {
		const archive = await bundle.readAsset('sysroot');
		sysroots.set(bundle, { archive, entries: readTarEntries(archive) });
	}
	return sysroots.get(bundle);
}

/** One tool in a fresh module, laid out as the reference system. Returns its result and the files it left. */
async function runStage(bundle, driver, { tool, argv }, files, produced) {
	const { archive: sysroot, entries } = await sysrootOf(bundle);
	const wasm = await bundle.readAsset(`${tool}Wasm`);
	await bundle.readAsset(`${tool}Js`);
	const factory = (await import(pathToFileURL(await bundle.assetPath(`${tool}Js`)).href)).default;
	const stdout = [], stderr = [];
	const previous = process.exitCode;
	const module = await factory({ noInitialRun: true, noExitRuntime: false, wasmBinary: wasm,
		print: (line) => stdout.push(String(line)), printErr: (line) => stderr.push(String(line)) });
	const { FS } = module;
	for (const [name, entry] of entries) {
		if (!name) continue;
		const destination = `/${name}`;
		if (entry.directory) FS.mkdirTree(destination);
		else {
			FS.mkdirTree(path.posix.dirname(destination));
			FS.writeFile(destination, sysroot.subarray(entry.offset, entry.offset + entry.size));
		}
	}
	FS.mkdirTree('/tmp');
	FS.mkdirTree(driver.workDirectory);
	for (const [name, bytes] of files) {
		FS.mkdirTree(path.posix.dirname(name));
		FS.writeFile(name, bytes);
	}
	FS.mkdirTree(path.posix.dirname(produced));
	FS.chdir(driver.workDirectory);
	// As on the reference system, a path through a regular file does not exist.
	requireDirectoryTraversal(FS);
	const start = performance.now();
	let exitCode = 0;
	try {
		const returned = module.callMain([...argv]);
		if (Number.isInteger(returned)) exitCode = returned;
	} catch (error) {
		if (error?.name !== 'ExitStatus' || !Number.isInteger(error.status)) throw error;
		exitCode = error.status;
	} finally {
		// Emscripten's Node exit hook records the tool's status on this process.
		process.exitCode = previous;
	}
	const result = { tool, argv, exitCode, milliseconds: performance.now() - start,
		stdout: stdout.join('\n'), stderr: stderr.join('\n') };
	if (exitCode !== 0) return { result };
	const bytes = new Uint8Array(FS.readFile(produced));
	assert(bytes.length > 0, `${tool} produced no ${produced}`);
	return { result, bytes };
}

/**
 * Precompile the reference system's bits/stdc++.h the way its driver does: the
 * C++ compile command with the header in place of the source. GCC searches
 * its C++ directory before the multiarch one.
 */
export async function precompileReferenceHeader(bundle, { standard }) {
	const driver = validateReferenceDriver(bundle.manifest.referenceDriver);
	const [front] = referenceStages(driver, { language: 'cpp', standard, ...OUTPUTS });
	const source = `${driver.workDirectory}/${driver.languages.cpp.source}`;
	const multiarch = front.argv.indexOf('-imultiarch') + 1;
	const major = bundle.manifest.compiler.version.split('.')[0];
	const { entries } = await sysrootOf(bundle);
	const header = [`c++/${major}`, ...(multiarch ? [`${front.argv[multiarch]}/c++/${major}`] : [])]
		.map((directory) => `usr/include/${directory}/bits/stdc++.h`).find((name) => entries.has(name));
	assert(header, 'The reference sysroot has no bits/stdc++.h');
	const argv = front.argv.map((argument, index, all) => argument === source ? `/${header}`
		: all[index - 1] === '-dumpbase' ? 'stdc++.h' : all[index - 1] === '-dumpbase-ext' ? '.h' : argument);
	const { result, bytes } = await runStage(bundle, driver, { tool: front.tool, argv: [...argv, '--output-pch', HEADER] }, new Map(), HEADER);
	return { exitCode: result.exitCode, stages: [result], bytes };
}

/** `precompiledHeader` is offered to the C++ front end as a consumer offers it; GCC uses it only where valid. */
export async function compileReference(bundle, { language, standard, code, precompiledHeader }) {
	const driver = validateReferenceDriver(bundle.manifest.referenceDriver);
	const stages = referenceStages(driver, { language, standard, ...OUTPUTS });
	const source = `${driver.workDirectory}/${driver.languages[language].source}`;
	const files = new Map([[source, typeof code === 'string' ? new TextEncoder().encode(code) : code]]);
	const results = [];
	for (const [index, stage] of stages.entries()) {
		const offered = precompiledHeader && stage.tool === 'cc1plus';
		const { result, bytes } = await runStage(bundle, driver,
			offered ? { tool: stage.tool, argv: ['-isystem', HEADER_DIRECTORY, ...stage.argv] } : stage,
			offered ? new Map([...files, [HEADER, precompiledHeader]]) : files, Object.values(OUTPUTS)[index]);
		results.push(result);
		if (result.exitCode !== 0) return { exitCode: result.exitCode, stages: results };
		files.set(Object.values(OUTPUTS)[index], bytes);
	}
	return { exitCode: 0, stages: results, bytes: files.get(OUTPUTS.output) };
}
