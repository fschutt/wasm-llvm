// Turn a reference judge's own `gcc -###` output into the stage commands a
// browser runs. Nothing here decides compiler options: the reference driver
// does, and its commands are copied apart from the names of temporary files.
import assert from 'node:assert/strict';
import path from 'node:path';

const PLACEHOLDERS = ['{source}', '{assembly}', '{object}', '{output}', '{standard}'];
const FRONT_ENDS = { c: 'cc1', cpp: 'cc1plus' };

/** One command per line that starts with a space, quoted as gcc.cc's execute() prints it. */
export function parseDriverCommands(text) {
	const commands = [];
	for (const line of text.split('\n')) {
		if (!line.startsWith(' ')) continue;
		const argv = [];
		let piped = false;
		for (let index = 0; index < line.length;) {
			if (line[index] === ' ') { index += 1; continue; }
			let token = '';
			if (line[index] === '"') {
				index += 1;
				for (;;) {
					assert(index < line.length, 'Unterminated quoted driver argument');
					const character = line[index++];
					if (character === '"') break;
					if (character === '\\') {
						assert(index < line.length && '"\\$'.includes(line[index]), 'Unknown escape in a driver argument');
						token += line[index++];
					} else token += character;
				}
				assert(index === line.length || line[index] === ' ', 'Driver arguments must be separated by spaces');
				argv.push(token);
				continue;
			}
			while (index < line.length && line[index] !== ' ') token += line[index++];
			// The driver prints an unquoted bar between piped commands; a literal
			// bar argument would have been quoted.
			if (token === '|') {
				assert(index === line.length, 'A pipe must end its driver command');
				piped = true;
			} else argv.push(token);
		}
		assert(argv.length > 0, 'Empty driver command');
		commands.push({ argv, piped });
	}
	return commands;
}

function single(argv, predicate, label) {
	const matches = argv.flatMap((argument, index) => (predicate(argument, index) ? [index] : []));
	assert.equal(matches.length, 1, `Expected exactly one ${label} in the driver command`);
	return matches[0];
}

/**
 * Replace what differs between two compilations (source, temporary files, the
 * selected standard) with placeholders. Every other argument is the driver's.
 */
export function driverStages(commands, { language, source, output }) {
	assert(Object.hasOwn(FRONT_ENDS, language), 'Unknown reference language');
	assert.equal(commands.length, 3, 'A reference command must run a front end, the assembler and the linker');
	const [compile, assemble, link] = commands;
	assert.equal(path.posix.basename(compile.argv[0]), FRONT_ENDS[language], 'Unexpected front end');
	assert(/(?:^|-)as$/.test(path.posix.basename(assemble.argv[0])), 'Unexpected assembler');
	assert.equal(path.posix.basename(link.argv[0]), 'collect2', 'Unexpected linker');
	assert(!assemble.piped && !link.piped, 'Only the front end may write to a pipe');

	const front = compile.argv.slice(1);
	front[single(front, (argument) => argument === source, 'source file')] = '{source}';
	// The driver may spell an alias differently for the front end (c++03 is -std=c++98).
	const standardIndex = single(front, (argument) => argument.startsWith('-std='), 'language standard');
	const standardArgument = front[standardIndex];
	front[standardIndex] = '{standard}';
	const frontOutput = single(front, (argument) => argument === '-o', 'front-end output') + 1;
	const assembly = front[frontOutput];
	assert(compile.piped ? assembly === '-' : assembly?.endsWith('.s'), 'Unexpected front-end output');
	front[frontOutput] = '{assembly}';

	const gas = assemble.argv.slice(1);
	const gasOutput = single(gas, (argument) => argument === '-o', 'assembler output') + 1;
	const object = gas[gasOutput];
	assert(object?.endsWith('.o'), 'Unexpected assembler output');
	gas[gasOutput] = '{object}';
	if (compile.piped) gas.push('{assembly}');
	else gas[single(gas, (argument) => argument === assembly, 'assembler input')] = '{assembly}';

	// collect2 only re-runs ld with the same arguments for an ELF target. The
	// LTO plugin sees no LTO object in a plain build, and a browser cannot load it.
	const ld = [];
	for (let index = 1; index < link.argv.length; index += 1) {
		const argument = link.argv[index];
		if (argument === '-plugin') { index += 1; continue; }
		if (argument.startsWith('-plugin-opt=')) continue;
		ld.push(argument);
	}
	ld[single(ld, (argument) => argument === object, 'linker input object')] = '{object}';
	const linkOutput = single(ld, (argument) => argument === '-o', 'linker output') + 1;
	assert.equal(ld[linkOutput], output, 'Unexpected linker output');
	ld[linkOutput] = '{output}';

	const stages = [
		{ tool: FRONT_ENDS[language], argv: front },
		{ tool: 'as', argv: gas },
		{ tool: 'ld', argv: ld }
	];
	const temporary = path.posix.dirname(object);
	const work = path.posix.dirname(source);
	for (const { tool, argv } of stages) for (const argument of argv) {
		const literal = PLACEHOLDERS.reduce((text, name) => text.replaceAll(name, ''), argument);
		assert(!/[{}]/.test(literal), `${tool}: braces in a driver argument would read as a placeholder`);
		assert(!literal.includes(`${temporary}/cc`) && !literal.includes(work),
			`${tool}: a per-compilation path is left in the driver command: ${argument}`);
	}
	return { stages, standardArgument };
}

function checkPath(value, label) {
	assert(typeof value === 'string' && value.startsWith('/') && !/[\\\x00-\x1f\x7f{}]/.test(value) &&
		value.slice(1).split('/').every((part) => part && part !== '.' && part !== '..'), `Invalid ${label}`);
	return value;
}

export function validateProfile(profile) {
	assert.equal(profile?.schemaVersion, 1, 'Unsupported reference profile');
	assert(/^[a-z0-9][a-z0-9-]{0,63}$/.test(profile.id ?? ''), 'Invalid reference profile id');
	checkPath(profile.workDirectory, 'work directory');
	assert(profile.environment && Object.entries(profile.environment).every(([name, value]) =>
		/^[A-Z_][A-Z0-9_]*$/.test(name) && typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value)), 'Invalid reference environment');
	const languages = Object.keys(profile.languages ?? {});
	assert(languages.length > 0 && languages.every((name) => Object.hasOwn(FRONT_ENDS, name)), 'Invalid reference languages');
	for (const [name, language] of Object.entries(profile.languages)) {
		assert(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(language.source ?? ''), `${name}: invalid source name`);
		assert(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(language.output ?? ''), `${name}: invalid output name`);
		assert(Array.isArray(language.command) && language.command.length > 1 &&
			language.command.every((argument) => typeof argument === 'string' && argument && !/[\x00-\x1f\x7f]/.test(argument)),
			`${name}: invalid command`);
		for (const placeholder of ['{source}', '{output}'])
			assert.equal(language.command.filter((argument) => argument === placeholder).length, 1, `${name}: the command needs one ${placeholder}`);
		assert.equal(language.command.filter((argument) => argument === '-std={standard}').length, 1, `${name}: the command needs one -std={standard}`);
		assert(Array.isArray(language.standards) && language.standards.length > 0 && new Set(language.standards).size === language.standards.length &&
			language.standards.every((standard) => /^[a-z0-9+]{2,16}$/.test(standard)), `${name}: invalid standards`);
	}
	return profile;
}

export function profileCommand(profile, language, standard) {
	const { command, source, output } = profile.languages[language];
	return command.map((argument) => argument === '{source}' ? `${profile.workDirectory}/${source}`
		: argument === '{output}' ? output
			: argument === '-std={standard}' ? `-std=${standard}` : argument);
}

/**
 * Ask the reference driver what it would run for every language and standard
 * of a profile. `run(argv, { cwd, env })` must resolve to the driver's stderr.
 */
export async function captureDriver(profile, run) {
	validateProfile(profile);
	const languages = {};
	for (const [language, { source, output, command, standards }] of Object.entries(profile.languages)) {
		let stages;
		const arguments_ = {};
		for (const standard of standards) {
			const stderr = await run([...profileCommand(profile, language, standard), '-###'],
				{ cwd: profile.workDirectory, env: profile.environment });
			const captured = driverStages(parseDriverCommands(stderr),
				{ language, source: `${profile.workDirectory}/${source}`, output });
			// Templates stay simple only while the standard changes nothing else.
			if (stages) assert.deepEqual(captured.stages, stages, `${language}: -std=${standard} changes more than the standard argument`);
			else stages = captured.stages;
			arguments_[standard] = captured.standardArgument;
		}
		languages[language] = { source, command, standards: arguments_, stages };
	}
	return { schemaVersion: 1, profile: profile.id, workDirectory: profile.workDirectory, languages };
}

export function validateReferenceDriver(driver) {
	assert.equal(driver?.schemaVersion, 1, 'Unsupported reference driver');
	assert(/^[a-z0-9][a-z0-9-]{0,63}$/.test(driver.profile ?? ''), 'Invalid reference driver profile');
	checkPath(driver.workDirectory, 'work directory');
	const names = Object.keys(driver.languages ?? {});
	assert(names.length > 0 && names.every((name) => Object.hasOwn(FRONT_ENDS, name)), 'Invalid reference driver languages');
	for (const [name, language] of Object.entries(driver.languages)) {
		assert(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(language.source ?? ''), `${name}: invalid source name`);
		const standards = Object.entries(language.standards ?? {});
		assert(standards.length > 0 && standards.every(([standard, argument]) => /^[a-z0-9+]{2,16}$/.test(standard) &&
			typeof argument === 'string' && /^-std=[a-z0-9+:]{2,24}$/.test(argument)), `${name}: invalid standards`);
		assert.deepEqual(language.stages?.map((stage) => stage.tool), [FRONT_ENDS[name], 'as', 'ld'], `${name}: unexpected stages`);
		const required = [['{source}', '{assembly}', '{standard}'], ['{assembly}', '{object}'], ['{object}', '{output}']];
		language.stages.forEach(({ argv }, index) => {
			assert(Array.isArray(argv) && argv.every((argument) => typeof argument === 'string' && !/[\x00-\x1f\x7f]/.test(argument)), `${name}: invalid stage arguments`);
			for (const placeholder of required[index])
				assert.equal(argv.filter((argument) => argument === placeholder).length, 1, `${name}: stage ${index} needs one ${placeholder}`);
		});
	}
	return driver;
}

/** The argv of each stage for one compilation. Used by the Node verifier. */
export function referenceStages(driver, { language, standard, assembly, object, output }) {
	const entry = driver.languages[language];
	assert(entry, 'Language is not part of the reference driver');
	assert(Object.hasOwn(entry.standards, standard), 'Standard is not part of the reference driver');
	const values = { '{source}': `${driver.workDirectory}/${entry.source}`, '{assembly}': assembly, '{object}': object,
		'{output}': output, '{standard}': entry.standards[standard] };
	return entry.stages.map(({ tool, argv }) => ({ tool, argv: argv.map((argument) => values[argument] ?? argument) }));
}
