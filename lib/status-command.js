import path from 'node:path';
import { promises as fs } from 'node:fs';
import { statusPathFromRoot } from './status.js';
import { formatProblem } from './diagnostics.js';

// A watcher needs a moment to notice a save, so a result only counts once sources have settled.
const SOURCE_SETTLE_MS = 1000;
const STATUS_SETTLE_MS = 500;
const POLL_MS = 150;
const SOURCE_FILE = /\.(scss|sass|css|js|jsx|mjs|ts|tsx|php|html|json|jpe?g|png|gif|webp|avif|svg|woff2?|ttf|otf|eot)$/i;

async function newestSourceChange(root, dist) {
	const skipped = new Set(['node_modules', 'vendor', '.git', '.sdc-build-wp']);
	let newest = 0;
	const walk = async directory => {
		for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch(() => [])) {
			const full = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				const relative = path.relative(root, full).split(path.sep).join('/');
				if (!skipped.has(entry.name) && relative !== dist && !/^blocks\/[^/]+\/build$/.test(relative)) { await walk(full); }
			} else if (SOURCE_FILE.test(entry.name)) {
				newest = Math.max(newest, (await fs.stat(full).catch(() => null))?.mtimeMs || 0);
			}
		}
	};
	await walk(root);
	const config = await fs.stat(path.join(root, '.sdc-build-wp/config.json')).catch(() => null);
	return Math.max(newest, config?.mtimeMs || 0);
}

function isRunning(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === 'EPERM';
	}
}

async function readStatus(root) {
	let status;
	try {
		status = JSON.parse(await fs.readFile(path.join(root, statusPathFromRoot), 'utf8'));
	} catch (error) {
		if (error.code !== 'ENOENT') { throw error; }
		return { state: 'stopped', success: null };
	}
	if (status.state === 'stopped' || !isRunning(status.pid)) { return { ...status, state: 'stopped', success: null }; }
	return status;
}

export async function getStatus({ root, wait = false, timeout = 60, dist = 'dist' }) {
	const deadline = Date.now() + timeout * 1000;
	while (true) {
		const status = await readStatus(root);
		if (!wait || ['stopped', 'paused'].includes(status.state)) { return status; }
		if (status.state === 'idle' && Date.now() - status.updatedAt >= STATUS_SETTLE_MS &&
			Date.now() - await newestSourceChange(root, dist) >= SOURCE_SETTLE_MS) {
			return status;
		}
		if (Date.now() >= deadline) { return { ...status, success: null, timedOut: true }; }
		await new Promise(resolve => setTimeout(resolve, POLL_MS));
	}
}

function failedOnlyAtRuntime({ errors, problems, runtime = [] }) {
	return !errors.length && !problems.some(problem => problem.severity === 'error') && runtime.some(entry => entry.severity === 'error');
}

// 0: the last build is clean. 1: it has errors. 2: there is no result to rely on.
export async function statusCommand(options) {
	const status = await getStatus(options);
	const code = status.state !== 'idle' || status.success === null ? 2 : status.success ? 0 : 1;
	if (options.json) {
		process.stdout.write(`${JSON.stringify(status)}\n`);
		return code;
	}
	const summary = status.timedOut ? `Timed out waiting for watch mode (${status.state})` : {
		stopped: 'Watch mode is not running',
		paused: 'Watch mode is paused',
		building: 'Watch mode is building',
		idle: status.success ? 'Last build succeeded' : failedOnlyAtRuntime(status) ? 'PHP errors since the last build' : 'Last build failed'
	}[status.state];
	console.log(summary);
	if (code !== 2) {
		for (const problem of status.problems) { console.log(formatProblem(problem)); }
		if (!status.problems.length) {
			for (const error of status.errors) { console.log(error.message); }
		}
		for (const entry of status.runtime || []) { console.log(entry.message); }
		if (status.changed.length) { console.log(`Rewrote ${status.changed.join(', ')}`); }
	}
	return code;
}
