import path from 'node:path';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { getProblems, getChanges, pruneChanges, resetDiagnostics } from './diagnostics.js';

// Watch mode publishes what it is doing to .sdc-build-wp/status.json, so tools can ask whether
// the latest save built instead of starting a second build.
export const statusPathFromRoot = '.sdc-build-wp/status.json';

let file = null;
let details = {};
let pending = 0;
let paused = false;
let generation = 0;
let logged = [];
let runtime = [];
let builtAt = 0;
// Enough to diagnose a request without letting a noisy log grow the file.
const MAX_RUNTIME = 20;

// `touch` is off for PHP log lines: they are not build activity, so `status --wait` must not wait on them.
function write(state, { touch = true } = {}) {
	if (!file) { return; }
	if (touch) { builtAt = Date.now(); }
	const problems = getProblems();
	const content = {
		pid: process.pid,
		state: state || (paused ? 'paused' : pending > 0 ? 'building' : 'idle'),
		...details,
		updatedAt: builtAt,
		success: pending > 0 ? null : logged.length === 0 && ![...problems, ...runtime].some(entry => entry.severity === 'error'),
		errors: logged,
		problems,
		runtime,
		changed: getChanges()
	};
	const temporary = `${file}.${process.pid}.tmp`;
	try {
		writeFileSync(temporary, `${JSON.stringify(content, null, '\t')}\n`);
		renameSync(temporary, file);
	} catch {
		// The status file is a convenience; failing to write it must not break the build.
	}
}

function ignoreInGit(root) {
	const gitignore = path.join(root, '.gitignore');
	try {
		const content = existsSync(gitignore) ? readFileSync(gitignore, 'utf8') : '';
		if (content.split('\n').some(line => line.trim() === statusPathFromRoot)) { return; }
		writeFileSync(gitignore, `${content}${content && !content.endsWith('\n') ? '\n' : ''}${statusPathFromRoot}\n`);
	} catch {
		// Leave an unwritable .gitignore alone.
	}
}

// Marks one unit of work as running; call the returned function when it finishes.
function begin() {
	if (!file) { return () => {}; }
	const started = generation;
	if (pending++ === 0) {
		logged = [];
		runtime = [];
		pruneChanges();
		write();
	}
	let finished = false;
	return () => {
		// A restart drops work that was queued before it.
		if (finished || started !== generation) { return; }
		finished = true;
		if (--pending === 0) { write(); }
	};
}

let listening = false;

const status = {
	// Starts publishing for a watch session and returns the initial build's finish function.
	start(project) {
		file = path.join(project.path, statusPathFromRoot);
		details = { version: project.version, components: project.builds.filter(name => name !== 'cache') };
		generation++;
		pending = 0;
		paused = false;
		resetDiagnostics();
		mkdirSync(path.dirname(file), { recursive: true });
		ignoreInGit(project.path);
		if (!listening) {
			process.on('exit', () => status.stop());
			listening = true;
		}
		return begin();
	},
	begin,
	error(component, message) {
		if (!file) { return; }
		logged.push({ component, message });
		if (pending === 0) { write(); }
	},
	// A line from the PHP error log, kept until the next build starts.
	runtime(severity, message) {
		if (!file || runtime.some(entry => entry.message === message)) { return; }
		runtime = [...runtime, { severity, message }].slice(-MAX_RUNTIME);
		write(undefined, { touch: false });
	},
	setPaused(value) {
		paused = value;
		write();
	},
	stop() {
		if (!file) { return; }
		pending = 0;
		write('stopped');
		file = null;
	}
};

export default status;
