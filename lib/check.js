import path from 'node:path';
import { promises as fs } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { validateWordPress, toProblems } from './validation.js';
import { formatProblem, problem, relativeFile } from './diagnostics.js';

export const checkComponents = ['style', 'scripts', 'blocks', 'php', 'html'];

async function checkValidation(project, files, warnings) {
	const settings = project.config.validation || {};
	if (project.argv['skip-validation'] || settings.enabled === false) { return []; }
	const options = {
		root: project.path,
		localProxyURL: project.config.browsersync?.localProxyURL,
		wordpressVersionCommand: project.config.wordpressVersionCommand,
		useCache: project.argv.cache !== false
	};
	const metadata = files?.map(file => relativeFile(file)).filter(file =>
		file === 'theme.json' || path.matchesGlob(file, 'styles/**/*.json') ||
		(path.matchesGlob(file, 'blocks/**/block.json') && !file.split('/').includes('build')));
	if (files && !metadata.length) { return []; }
	const problems = [];
	let context;
	for (const file of metadata || [undefined]) {
		const result = await validateWordPress({ ...options, file, context });
		if (result.skipped) {
			warnings.push({ component: 'validation', message: `Skipping WordPress validation: ${result.skipReason}` });
			break;
		}
		context = result.context;
		problems.push(...toProblems(result, project.path));
	}
	if (settings.failOn === 'never') {
		return problems.map(entry => ({ ...entry, severity: 'warning' }));
	}
	return problems;
}

const readAll = files => Promise.all(files.map(file => fs.readFile(file, 'utf8')));

// Reports problems without writing build output. Sources are only rewritten with `fix`,
// and then only the requested files.
export async function check(project, requested = [], { fix = false } = {}) {
	const startedAt = performance.now();
	project.buildErrors = [];
	project.buildWarnings = [];
	const problems = [];
	let files = null;
	if (requested.length) {
		files = [];
		for (const name of requested) {
			const file = path.resolve(project.path, String(name));
			try {
				if (!(await fs.stat(file)).isFile()) { throw new Error('not a file'); }
				files.push(file);
			} catch {
				problems.push(problem({ component: 'check', file, message: 'File not found' }));
			}
		}
	}

	const components = checkComponents.filter(name => project.builds.includes(name));
	const covered = new Set();
	const before = fix ? await readAll(files) : [];
	for (const name of components) {
		const component = project.components[name];
		try {
			await component.discover();
			if (fix) { await component.fix?.(files); }
			if (files) {
				// Which of the requested files this component knows how to check.
				for (const file of files) {
					if (name === 'blocks' ? /\/blocks\/[^/]+\/src\/.+\.(js|jsx|mjs|ts|tsx)$/.test(file) : component.matchesGlob(file)) {
						covered.add(file);
					}
				}
			}
			if (!files || files.length) {
				problems.push(...await component.check(files));
			}
		} catch (error) {
			problems.push(problem({ component: name, message: `Check could not run: ${error.message}` }));
		}
	}
	const after = fix ? await readAll(files) : [];
	const changed = fix ? files.filter((file, index) => after[index] !== before[index]).map(file => relativeFile(file)) : [];
	const validation = await checkValidation(project, files, project.buildWarnings);
	problems.push(...validation);
	for (const file of files || []) {
		if (file === project.paths.theme.json || validation.some(entry => entry.file === relativeFile(file))) { covered.add(file); }
	}

	const clean = entries => entries.map(({ component, message }) => ({ component, message: stripVTControlCharacters(message) }));
	const warningsFail = project.argv.ci && (project.buildWarnings.length > 0 || problems.length > 0);
	return {
		success: project.buildErrors.length === 0 && !problems.some(entry => entry.severity === 'error') && !warningsFail,
		version: project.version,
		durationMs: Math.round(performance.now() - startedAt),
		components,
		// null means the whole project; otherwise requested files that nothing checks are listed.
		unchecked: files ? files.filter(file => !covered.has(file)).map(file => relativeFile(file)) : null,
		problems,
		changed,
		errors: clean(project.buildErrors),
		warnings: clean(project.buildWarnings)
	};
}

export function printCheck(result) {
	for (const entry of result.problems) { console.log(formatProblem(entry)); }
	if (result.changed.length) { console.log(`Rewrote ${result.changed.join(', ')}`); }
	for (const file of result.unchecked || []) { console.log(`${file}: not checked`); }
	const count = severity => result.problems.filter(entry => entry.severity === severity).length;
	console.log(`${result.success ? 'Check passed' : 'Check failed'}: ${count('error')} error(s), ${count('warning')} warning(s)`);
}

export async function checkCommand(project, files) {
	const result = await check(project, files, { fix: project.argv.fix });
	if (project.argv.json) {
		process.stdout.write(`${JSON.stringify(result)}\n`);
	} else {
		printCheck(result);
	}
	return result.success ? 0 : 1;
}
