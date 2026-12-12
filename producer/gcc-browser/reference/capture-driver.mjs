#!/usr/bin/env node
// Run inside the reference image: record what its driver runs for a profile.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { captureDriver, validateProfile } from './driver.mjs';

const execute = promisify(execFile);

export async function captureFromSystem(profile) {
	validateProfile(profile);
	await fs.mkdir(profile.workDirectory, { recursive: true });
	// The driver checks that its input exists even when it only prints commands.
	for (const { source } of Object.values(profile.languages))
		await fs.writeFile(path.join(profile.workDirectory, source), 'int main(void) { return 0; }\n');
	return captureDriver(profile, async (argv, { cwd, env }) =>
		(await execute(argv[0], argv.slice(1), { cwd, env, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 })).stderr);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const args = process.argv.slice(2);
		assert(args.length === 4 && args[0] === '--profile' && args[2] === '--output',
			'Usage: node producer/gcc-browser/reference/capture-driver.mjs --profile JSON --output NEW_JSON');
		const driver = await captureFromSystem(JSON.parse(await fs.readFile(args[1], 'utf8')));
		await fs.writeFile(args[3], `${JSON.stringify(driver, null, 2)}\n`, { flag: 'wx' });
		console.log(JSON.stringify({ profile: driver.profile, languages: Object.keys(driver.languages) }));
	} catch (error) { console.error(error.message); process.exitCode = 1; }
}
