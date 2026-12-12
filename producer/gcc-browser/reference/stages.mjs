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

export async function compileReference(bundle, { language, standard, code }) {
	const driver = validateReferenceDriver(bundle.manifest.referenceDriver);
	const stages = referenceStages(driver, { language, standard, ...OUTPUTS });
	const source = `${driver.workDirectory}/${driver.languages[language].source}`;
	if (!sysroots.has(bundle)) {
		const archive = await bundle.readAsset('sysroot');
		sysroots.set(bundle, { archive, entries: readTarEntries(archive) });
	}
	const { archive: sysroot, entries } = sysroots.get(bundle);
	const files = new Map([[source, typeof code === 'string' ? new TextEncoder().encode(code) : code]]);
	const results = [];
	for (const [index, { tool, argv }] of stages.entries()) {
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
		for (const [name, bytes] of files) FS.writeFile(name, bytes);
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
		results.push({ tool, argv, exitCode, milliseconds: performance.now() - start,
			stdout: stdout.join('\n'), stderr: stderr.join('\n') });
		if (exitCode !== 0) return { exitCode, stages: results };
		const produced = Object.values(OUTPUTS)[index];
		const bytes = new Uint8Array(FS.readFile(produced));
		assert(bytes.length > 0, `${tool} produced no ${produced}`);
		files.set(produced, bytes);
	}
	return { exitCode: 0, stages: results, bytes: files.get(OUTPUTS.output) };
}
