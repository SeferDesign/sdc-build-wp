import path from 'node:path';
import { realpathSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

// Structured problems, shared by `check`, `--json` and the watch status file. Each is
// { component, severity, file, line, column, rule, message }, with 1-based line and column.
// Results are stored per unit of work (a linted file, a compiled entry, a block), so rebuilding
// one replaces only what it reported before.
const results = new Map();
const changed = new Map();
// A rewrite triggers a second watch rebuild, so it stays listed for a moment afterwards.
const CHANGE_WINDOW_MS = 5000;

export function relativeFile(file, root = process.cwd()) {
	if (!file) { return null; }
	let base = root;
	const absolute = path.resolve(root, file);
	try {
		// Compilers report canonical paths, which differ when the project is reached through a symlink.
		const real = realpathSync(root);
		if (absolute.startsWith(`${real}${path.sep}`)) { base = real; }
	} catch {
		// Keep the given root.
	}
	return path.relative(base, absolute).split(path.sep).join('/') || '.';
}

export function problem({ component, severity = 'error', file = null, line = null, column = null, rule = null, message }) {
	return { component, severity, file: relativeFile(file), line, column, rule, message: stripVTControlCharacters(String(message)).trim() };
}

export function record(component, unit, file, problems = []) {
	const key = `${component}:${unit}:${relativeFile(file)}`;
	if (problems.length) {
		results.set(key, problems);
	} else {
		results.delete(key);
	}
}

export function forget(file) {
	const relative = relativeFile(file);
	for (const key of results.keys()) {
		const target = key.split(':').slice(2).join(':');
		if (target === relative || target.startsWith(`${relative}/`)) { results.delete(key); }
	}
}

export function recordChange(file) {
	changed.set(relativeFile(file), Date.now());
}

export const getProblems = () => [...results.values()].flat();
export const getChanges = () => [...changed.keys()];

export function pruneChanges() {
	for (const [file, time] of changed) {
		if (Date.now() - time > CHANGE_WINDOW_MS) { changed.delete(file); }
	}
}

export function resetDiagnostics() {
	results.clear();
	changed.clear();
}

export function formatProblem({ file, line, column, severity, message, rule }) {
	const location = [file, line, column].filter(value => value !== null).join(':');
	return `${location ? `${location} ` : ''}${severity}: ${message}${rule ? ` (${rule})` : ''}`;
}

export function fromStylelint(result) {
	const problems = [...result.warnings, ...(result.invalidOptionWarnings || [])];
	return problems.map(warning => problem({
		component: 'style',
		severity: warning.severity === 'warning' ? 'warning' : 'error',
		file: result.source,
		line: warning.line ?? null,
		column: warning.column ?? null,
		rule: warning.rule ?? null,
		// Stylelint repeats the rule name at the end of the message.
		message: String(warning.text).replace(warning.rule ? ` (${warning.rule})` : '', '')
	}));
}

export function fromESLint(result) {
	return result.messages.map(message => problem({
		component: 'scripts',
		severity: message.severity === 2 ? 'error' : 'warning',
		file: result.filePath,
		line: message.line ?? null,
		column: message.column ?? null,
		rule: message.ruleId ?? null,
		message: message.message
	}));
}

export function fromSass(error, entry) {
	const url = error.span?.url;
	return problem({
		component: 'style',
		file: url?.protocol === 'file:' ? decodeURIComponent(url.pathname) : entry,
		line: error.span ? error.span.start.line + 1 : null,
		column: error.span ? error.span.start.column + 1 : null,
		rule: 'sass',
		message: error.sassMessage || error.message
	});
}

export function fromESBuild(messages, { component = 'scripts', severity = 'error', file = null } = {}) {
	return messages.map(message => problem({
		component,
		severity,
		file: message.location?.file || file,
		line: message.location?.line ?? null,
		column: message.location ? message.location.column + 1 : null,
		rule: 'esbuild',
		message: message.text
	}));
}
