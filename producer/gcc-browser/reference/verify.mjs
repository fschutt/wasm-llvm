#!/usr/bin/env node
// Run inside the reference image: compile each corpus program with the image's
// own driver and with the bundle's Wasm tools, and compare the executables.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadBundle, sha256 } from '../qualification/compile.mjs';
import { profileCommand, validateProfile, validateReferenceDriver } from './driver.mjs';
import { compileReference } from './stages.mjs';

const execute = promisify(execFile);
const EXTENSIONS = { '.c': 'c', '.cpp': 'cpp' };

/** A leading `// standards: a b` comment narrows a program to those standards. */
export function programStandards(code, available) {
	const declared = /^\/\/ standards:([^\n]*)\n/.exec(code)?.[1].trim().split(/\s+/);
	if (!declared) return available;
	for (const standard of declared) assert(available.includes(standard), `Corpus names an unknown standard: ${standard}`);
	return declared;
}

export async function verifyReference({ bundle: bundleDirectory, profile: profileFile, corpus, manifestSha256 }) {
	const bundle = await loadBundle(bundleDirectory, manifestSha256);
	const driver = validateReferenceDriver(bundle.manifest.referenceDriver);
	const profile = validateProfile(JSON.parse(await fs.readFile(profileFile, 'utf8')));
	assert.equal(profile.id, driver.profile, 'The bundle was captured from another profile');
	assert.equal(profile.workDirectory, driver.workDirectory, 'The bundle was captured in another work directory');
	const cases = [];
	for (const name of (await fs.readdir(corpus)).sort()) {
		const language = EXTENSIONS[path.extname(name)];
		if (!language || !profile.languages[language]) continue;
		const code = await fs.readFile(path.join(corpus, name), 'utf8');
		const { source, output } = profile.languages[language];
		for (const standard of programStandards(code, profile.languages[language].standards)) {
			await fs.mkdir(profile.workDirectory, { recursive: true });
			await fs.writeFile(path.join(profile.workDirectory, source), code);
			await fs.rm(path.join(profile.workDirectory, output), { force: true });
			const [command, ...args] = profileCommand(profile, language, standard);
			let native;
			try {
				await execute(command, args, { cwd: profile.workDirectory, env: profile.environment, maxBuffer: 16 * 1024 * 1024 });
				native = sha256(await fs.readFile(path.join(profile.workDirectory, output)));
			} catch (error) {
				assert(typeof error.code === 'number', `The reference driver could not run: ${error.message}`);
			}
			const wasm = await compileReference(bundle, { language, standard, code });
			const browser = wasm.exitCode === 0 ? sha256(wasm.bytes) : undefined;
			cases.push({ program: name, language, standard, reference: native ?? 'rejected', browser: browser ?? 'rejected',
				// Both sides must also agree on rejecting a program.
				identical: native === browser,
				milliseconds: Math.round(wasm.stages.reduce((total, stage) => total + stage.milliseconds, 0)),
				...(wasm.exitCode === 0 ? {} : { diagnostics: wasm.stages.at(-1).stderr.slice(0, 2000) }) });
		}
	}
	assert(cases.length > 0, 'The corpus has no program for this profile');
	return { schemaVersion: 1, kind: 'gcc-reference-verification', manifestSha256: bundle.manifestSha256,
		profile: profile.id, cases, identical: cases.filter((entry) => entry.identical).length,
		different: cases.filter((entry) => !entry.identical).length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const options = {};
		const args = process.argv.slice(2);
		for (let index = 0; index < args.length; index += 2) {
			const key = { '--bundle': 'bundle', '--profile': 'profile', '--corpus': 'corpus', '--output': 'output', '--manifest-sha256': 'manifestSha256' }[args[index]];
			assert(key && !options[key] && args[index + 1], 'Usage: node producer/gcc-browser/reference/verify.mjs --bundle DIR --profile JSON --corpus DIR --output NEW_JSON [--manifest-sha256 HEX]');
			options[key] = args[index + 1];
		}
		assert(options.bundle && options.profile && options.corpus && options.output, 'Expected --bundle, --profile, --corpus and --output');
		const report = await verifyReference(options);
		await fs.writeFile(options.output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
		console.log(JSON.stringify({ identical: report.identical, different: report.different }));
		for (const entry of report.cases.filter((item) => !item.identical))
			console.error(`DIFFERENT ${entry.program} ${entry.standard}: reference ${entry.reference}, browser ${entry.browser}`);
		if (report.different) process.exitCode = 1;
	} catch (error) { console.error(error.stack ?? error.message); process.exitCode = 1; }
}
