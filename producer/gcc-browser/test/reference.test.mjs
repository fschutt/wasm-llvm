import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { captureDriver, driverStages, parseDriverCommands, profileCommand, referenceStages,
	validateProfile, validateReferenceDriver } from '../reference/driver.mjs';
import { assertDriverInputs, unreachableLinkInputs } from '../reference/package.mjs';
import { programStandards } from '../reference/verify.mjs';

const reference = path.join(path.dirname(fileURLToPath(import.meta.url)), '../reference');
const profile = JSON.parse(await fs.readFile(path.join(reference, 'profiles/aonohako.json'), 'utf8'));
const G = '/usr/lib/gcc/x86_64-linux-gnu/16';
const X = '/usr/libexec/gcc/x86_64-linux-gnu/16';

// What `g++ ... -###` prints on the reference image, reduced to its shape.
function driverOutput({ language, standard, piped }) {
	const cpp = language === 'cpp';
	const source = `/tmp/aonohako-compile-0000000000/Main.${cpp ? 'cpp' : 'c'}`;
	const front = ` ${X}/${cpp ? 'cc1plus' : 'cc1'} -quiet -imultiarch x86_64-linux-gnu${cpp ? ' -D_GNU_SOURCE' : ''} -D "ONLINE_JUDGE=1" ${source} -quiet ` +
		`-dumpbase Main.${cpp ? 'cpp' : 'c'} "-mtune=generic" "-march=x86-64" -O2 -Wall "-std=${standard === 'c++03' ? 'c++98' : standard}" -fasynchronous-unwind-tables ` +
		(piped ? '-o - |' : '-o /tmp/ccAbCdEf.s');
	return ['Using built-in specs.', 'COLLECT_GCC=g++', `COLLECT_GCC_OPTIONS='-O2' '-Wall' '-static'`,
		front,
		` as --64 -o /tmp/ccGhIjKl.o${piped ? '' : ' /tmp/ccAbCdEf.s'}`,
		'COMPILER_PATH=/usr/libexec/gcc/x86_64-linux-gnu/16/',
		` ${X}/collect2 -plugin ${X}/liblto_plugin.so "-plugin-opt=${X}/lto-wrapper" "-plugin-opt=-fresolution=/tmp/ccMnOpQr.res" ` +
		`"-plugin-opt=-pass-through=-lgcc" --build-id -m elf_x86_64 "--hash-style=gnu" -static -o Main ${G}/../../../x86_64-linux-gnu/crt1.o ` +
		`${G}/crtbeginT.o -L${G} /tmp/ccGhIjKl.o${cpp ? ' "-lstdc++"' : ''} -lm --start-group -lgcc -lgcc_eh -lc --end-group ${G}/crtend.o`
	].join('\n');
}
const fakeDriver = async (argv) => {
	assert.equal(argv.at(-1), '-###');
	const language = argv[0] === 'g++' ? 'cpp' : 'c';
	return driverOutput({ language, standard: argv.find((argument) => argument.startsWith('-std=')).slice(5), piped: argv.includes('-pipe') });
};

test('driver lines are tokenized as the driver quotes them', () => {
	assert.deepEqual(parseDriverCommands('Using built-in specs.\n /x/cc1 "-D" "A=\\"b c\\"" "p\\\\q" "\\$x" -o - |\n as --64\n'), [
		{ argv: ['/x/cc1', '-D', 'A="b c"', 'p\\q', '$x', '-o', '-'], piped: true },
		{ argv: ['as', '--64'], piped: false }
	]);
	assert.throws(() => parseDriverCommands(' cc1 "unterminated'), /Unterminated/);
	assert.throws(() => parseDriverCommands(' cc1 "a\\nb"'), /Unknown escape/);
	assert.throws(() => parseDriverCommands(' cc1 | as'), /pipe must end/);
});

test('the reference profile reproduces the judge command', () => {
	validateProfile(profile);
	assert.deepEqual(profileCommand(profile, 'cpp', 'c++17'), ['g++', '/tmp/aonohako-compile-0000000000/Main.cpp', '-O2', '-Wall',
		'-lm', '--static', '-pipe', '-DONLINE_JUDGE=1', '-std=c++17', '-o', 'Main']);
	assert.deepEqual(profileCommand(profile, 'c', 'c11'), ['gcc', '/tmp/aonohako-compile-0000000000/Main.c', '-O2', '-Wall',
		'-lm', '--static', '-DONLINE_JUDGE=1', '-std=c11', '-o', 'Main']);
	assert.throws(() => validateProfile({ ...profile, workDirectory: 'tmp' }), /work directory/);
	assert.throws(() => validateProfile({ ...profile, languages: { cpp: { ...profile.languages.cpp, command: ['g++', '{source}', '-o', '{output}'] } } }), /-std=\{standard\}/);
});

test('captured stages keep the driver arguments and drop only what a browser cannot run', async () => {
	const driver = validateReferenceDriver(await captureDriver(profile, fakeDriver));
	assert.equal(driver.languages.cpp.standards['c++03'], '-std=c++98');
	assert.equal(driver.languages.c.standards.c11, '-std=c11');
	const [front, gas, ld] = driver.languages.cpp.stages;
	assert.deepEqual(front, { tool: 'cc1plus', argv: ['-quiet', '-imultiarch', 'x86_64-linux-gnu', '-D_GNU_SOURCE', '-D', 'ONLINE_JUDGE=1', '{source}', '-quiet',
		'-dumpbase', 'Main.cpp', '-mtune=generic', '-march=x86-64', '-O2', '-Wall', '{standard}', '-fasynchronous-unwind-tables', '-o', '{assembly}'] });
	// -pipe: the assembler reads the front end's output, which is a file here.
	assert.deepEqual(gas, { tool: 'as', argv: ['--64', '-o', '{object}', '{assembly}'] });
	assert.equal(ld.tool, 'ld');
	assert(!ld.argv.some((argument) => argument.includes('plugin')));
	assert.deepEqual(ld.argv.slice(0, 7), ['--build-id', '-m', 'elf_x86_64', '--hash-style=gnu', '-static', '-o', '{output}']);
	assert.deepEqual(driver.languages.c.stages[1], { tool: 'as', argv: ['--64', '-o', '{object}', '{assembly}'] });

	const stages = referenceStages(driver, { language: 'cpp', standard: 'c++03', assembly: '/tmp/p.s', object: '/tmp/p.o', output: '/tmp/p.elf' });
	assert.deepEqual(stages[0].argv.slice(-4), ['-std=c++98', '-fasynchronous-unwind-tables', '-o', '/tmp/p.s']);
	assert(stages[0].argv.includes('/tmp/aonohako-compile-0000000000/Main.cpp'));
	assert.deepEqual(stages[2].argv.slice(5, 7), ['-o', '/tmp/p.elf']);
	assert.throws(() => referenceStages(driver, { language: 'cpp', standard: 'c++11x' }), /Standard is not part/);
});

test('a standard that changes more than its own argument is refused', async () => {
	const run = async (argv) => (await fakeDriver(argv)).replace('-O2 -Wall "-std=c++20"', '-O2 -Wall -fcoroutines "-std=c++20"');
	await assert.rejects(captureDriver(profile, run), /-std=c\+\+20 changes more than the standard argument/);
});

test('per-compilation paths may not stay in a captured command', () => {
	const commands = parseDriverCommands(driverOutput({ language: 'c', standard: 'c11', piped: false })
		.replace('-quiet -dumpbase', '-quiet -MF /tmp/aonohako-compile-0000000000/Main.d -dumpbase'));
	assert.throws(() => driverStages(commands, { language: 'c', source: '/tmp/aonohako-compile-0000000000/Main.c', output: 'Main' }), /per-compilation path/);
	const three = parseDriverCommands(driverOutput({ language: 'c', standard: 'c11', piped: false }));
	assert.throws(() => driverStages(three.slice(0, 2), { language: 'c', source: '/tmp/aonohako-compile-0000000000/Main.c', output: 'Main' }), /front end, the assembler and the linker/);
});

test('a bundle must hold every file its link names', async () => {
	const driver = await captureDriver(profile, fakeDriver);
	const present = new Set(['usr/lib/x86_64-linux-gnu/crt1.o', 'usr/lib/gcc/x86_64-linux-gnu/16/crtbeginT.o', 'usr/lib/gcc/x86_64-linux-gnu/16/crtend.o']);
	assertDriverInputs(driver, (name) => present.has(name));
	present.delete('usr/lib/x86_64-linux-gnu/crt1.o');
	assert.throws(() => assertDriverInputs(driver, (name) => present.has(name)), /names a file the sysroot lacks/);
});

test('a bundle leaves out the archives no captured link can open', async () => {
	const driver = await captureDriver(profile, fakeDriver);
	const archive = Buffer.from('!<arch>\n');
	const lib = 'usr/lib/x86_64-linux-gnu', gcc = G.slice(1);
	const files = [
		[`${lib}/crt1.o`], [`${gcc}/crtbeginT.o`], [`${gcc}/crtend.o`],
		[`${gcc}/libstdc++.a`], [`${gcc}/libgcc.a`], [`${gcc}/libc.a`],
		// A script may name a library by -lNAME, inside AS_NEEDED, like Debian's libatomic_asneeded.
		[`${gcc}/libgcc_eh.a`, Buffer.from('/* GNU ld script */\nINPUT ( AS_NEEDED ( -latomic ) )\n')], [`${gcc}/libatomic.a`],
		// libm.a is a linker script; what it groups is reachable through it.
		[`${gcc}/libm.a`, Buffer.from(`/* GNU ld script\n*/\nOUTPUT_FORMAT(elf64-x86-64)\nGROUP ( /${lib}/libm-2.43.a /${lib}/libmvec.a )\n`)],
		[`${lib}/libm-2.43.a`], [`${lib}/libmvec.a`],
		[`${gcc}/libstdc++exp.a`], [`${gcc}/crtbeginS.o`], [`${lib}/libresolv.a`],
		['usr/include/stdio.h', Buffer.from('/* header */')], ['usr/include/odd.a', Buffer.from('not under a library directory')]
	].map(([name, bytes = archive]) => ({ path: name, bytes }));
	assert.deepEqual(unreachableLinkInputs(driver, files).sort(),
		[`${gcc}/crtbeginS.o`, `${gcc}/libstdc++exp.a`, 'usr/include/odd.a', `${lib}/libresolv.a`].sort());
	// A link that is not static may open shared objects too: nothing is left out.
	const dynamic = structuredClone(driver);
	for (const language of Object.values(dynamic.languages)) {
		const link = language.stages.find((stage) => stage.tool === 'ld');
		link.argv = link.argv.filter((argument) => argument !== '-static');
	}
	assert.deepEqual(unreachableLinkInputs(dynamic, files), []);
});

test('a reference driver that is not the captured shape is refused', async () => {
	const driver = await captureDriver(profile, fakeDriver);
	const broken = structuredClone(driver);
	broken.languages.cpp.stages[2].argv.push('{object}');
	assert.throws(() => validateReferenceDriver(broken), /needs one \{object\}/);
	assert.throws(() => validateReferenceDriver({ ...driver, workDirectory: '/tmp/../etc' }), /work directory/);
});

test('a corpus program may narrow its standards', () => {
	assert.deepEqual(programStandards('int main(){}\n', ['c11', 'c23']), ['c11', 'c23']);
	assert.deepEqual(programStandards('// standards: c23\nint main(){}\n', ['c11', 'c23']), ['c23']);
	assert.throws(() => programStandards('// standards: c2y\n', ['c11', 'c23']), /unknown standard/);
});

test('the lock pins every patch it applies', async () => {
	const lock = JSON.parse(await fs.readFile(path.join(reference, 'sources.lock.json'), 'utf8'));
	const { createHash } = await import('node:crypto');
	for (const item of Object.values(lock.sources)) {
		assert(Object.keys(item.files).some((name) => name.endsWith('.dsc')));
		for (const sha256 of Object.values(item.files)) assert.match(sha256, /^[a-f0-9]{64}$/);
		for (const patch of item.patches ?? []) {
			const bytes = await fs.readFile(path.join(reference, patch.path));
			assert.equal(createHash('sha256').update(bytes).digest('hex'), patch.sha256, patch.path);
		}
	}
});
