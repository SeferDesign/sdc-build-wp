import { check, checkComponents, printCheck } from './check.js';
import { getStatus } from './status-command.js';
import { formatProblem } from './diagnostics.js';

// Answers "is my work good?" from watch mode's result when it has one, and from check otherwise.
export async function verify(project, files) {
	const watch = await getStatus({
		root: project.path,
		wait: true,
		timeout: project.argv.timeout || undefined,
		dist: project.paths.dist
	});
	if (watch.state !== 'idle' || watch.success === null) {
		return { source: 'check', watch: watch.state, ...await check(project, files) };
	}

	const result = { source: 'watch', ...watch };
	// A watch session limited with --builds says nothing about the other components.
	const missing = checkComponents.filter(name => project.builds.includes(name) && !watch.components.includes(name));
	if (!missing.length) { return result; }
	project.builds = missing;
	project.argv['skip-validation'] = true;
	const rest = await check(project, files);
	return {
		...result,
		success: result.success && rest.success,
		problems: [...result.problems, ...rest.problems],
		errors: [...result.errors, ...rest.errors]
	};
}

export async function verifyCommand(project, files) {
	const result = await verify(project, files);
	if (project.argv.json) {
		process.stdout.write(`${JSON.stringify(result)}\n`);
	} else if (result.source === 'check') {
		console.log(`No watch result (${result.watch}), so ran check`);
		printCheck(result);
	} else {
		for (const problem of result.problems) { console.log(formatProblem(problem)); }
		if (!result.problems.length) {
			for (const error of result.errors) { console.log(error.message); }
		}
		for (const entry of result.runtime || []) { console.log(entry.message); }
		if (result.changed.length) { console.log(`Rewrote ${result.changed.join(', ')}`); }
		console.log(result.success ? 'Watch build passed' : 'Watch build failed');
	}
	return result.success ? 0 : 1;
}
