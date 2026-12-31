import path from 'path';
import * as utils from '../utils.js';
import project from '../project.js';
import { createComponentLogger } from '../logging.js';
import DependencyGraph from '../dependency-graph.js';
import * as diagnostics from '../diagnostics.js';
import status from '../status.js';
import chokidar from 'chokidar';
import { glob, stat } from 'node:fs/promises';
import { realpathSync, statSync } from 'node:fs';

const DEPENDENCY_DIRECTORIES = ['node_modules', 'vendor', '.git'];

function expandBraces(pattern) {
	const match = /\{([^{}]+)\}/.exec(pattern);
	if (!match) { return [pattern]; }
	return match[1].split(',').flatMap(option =>
		expandBraces(pattern.slice(0, match.index) + option + pattern.slice(match.index + match[0].length))
	);
}

class BaseComponent {

	constructor() {
		this.description = '';
		this.name = this.constructor.name.replace(/Component$/, '').toLowerCase();
		this.dependencyGraph = new DependencyGraph();
		this.discoveredDependencies = new Map();
		this.timer = null;
		this.path = path;
		this.utils = utils;
		this.project = project;
		this.log = createComponentLogger(this.name);
		this.chokidar = chokidar;
		this.watcher = null;
		this.glob = glob;
		this.files = [];
		this.globs = [];
		this.useCache = true;
		this.diagnostics = diagnostics;
		this.status = status;
	}

	async init() {
		//
	}

	// Finds sources without building them.
	async discover() {
		//
	}

	// Returns problems for `files` without rewriting sources or writing build output.
	async check() {
		return [];
	}

	// Stores one unit's problems and prints them, so one-shot and watch builds explain failures.
	report(unit, file, problems, { print = true } = {}) {
		this.diagnostics.record(this.name, unit, file, problems);
		if (print) {
			for (const problem of problems) { this.log(null, this.diagnostics.formatProblem(problem)); }
		}
	}

	getFormatOnlyRoot() {
		const sourceRoot = this.path.resolve(this.project.path, this.project.paths.src.src);
		try {
			if (statSync(sourceRoot).isDirectory()) { return sourceRoot; }
		} catch (error) {
			if (error.code !== 'ENOENT') { throw error; }
		}
		return this.path.resolve(this.project.path, this.project.paths.dist);
	}

	isDependencyPath(file) {
		return this.path.relative(this.project.path, file).split(this.path.sep).some(segment => DEPENDENCY_DIRECTORIES.includes(segment));
	}

	// Default project-wide globs must not walk dependency directories.
	globProjectFiles(patterns) {
		return Array.fromAsync(this.glob(patterns, {
			exclude: entry => DEPENDENCY_DIRECTORIES.includes(typeof entry === 'string' ? this.path.basename(entry) : entry.name)
		}));
	}

	clearDependencyEntry(entry) {
		this.dependencyGraph.delete(entry);
	}

	setDependencyEntry(entry, dependencies) {
		this.dependencyGraph.set(entry, dependencies);
	}

	// Components that build entries from `this.files` implement scanDependencies(file).
	async rebuildDependencyGraph(entries = null) {
		const groups = entries
			? this.files.filter(group => entries.includes(group.file))
			: this.files;

		const results = await this.utils.runWithConcurrency(
			groups,
			this.utils.getComponentConcurrency(this.name),
			async (group) => ({
				entry: group.file,
				dependencies: [...new Set([
					...await this.scanDependencies(group.file),
					...(this.discoveredDependencies.get(group.file) || [])
				])]
			})
		);

		for (const result of results) {
			this.setDependencyEntry(result.entry, result.dependencies);
		}
	}

	getAffectedEntries(changedPath) {
		const affectedEntries = this.files.some(group => group.file === changedPath) ? [changedPath] : [];
		return [...new Set([...affectedEntries, ...this.dependencyGraph.dependentsOf(changedPath)])];
	}

	setGlobPatterns(patterns) {
		this.globPatterns = [patterns].flat().map(pattern => this.path.resolve(pattern));
	}

	matchesGlob(file) {
		return this.globPatterns.some(pattern => this.path.matchesGlob(file, pattern));
	}

	updateWatchedFiles(event, file) {
		if (event === 'unlink') {
			this.globs = this.globs.filter(entry => entry !== file);
		} else if (!this.globs.includes(file)) {
			this.globs.push(file);
		}
	}

	updateSourceEntry(event, file, extensions, sourceDirectory, prefix) {
		if (event === 'unlink') {
			this.files = this.files.filter(entry => entry.file !== file);
			this.clearDependencyEntry(file);
			return;
		}
		if (this.files.some(entry => entry.file === file)) { return; }
		const configured = this.utils.addEntriesByFiletypes(extensions, this.project).find(entry => entry.file === file);
		if (configured) {
			this.files.push(configured);
		} else if (
			Object.keys(this.project.config.entries || {}).length === 0 &&
			!this.utils.isSassPartial(file) &&
			this.path.dirname(file) === sourceDirectory &&
			extensions.includes(this.path.extname(file))
		) {
			this.files.push({ file, name: `${prefix}/${this.path.parse(file).name}` });
		}
	}

	async discoverSourceEntries(extensions, sourceDirectory, prefix) {
		if (Object.keys(this.project.config.entries || {}).length > 0) {
			const entries = this.utils.addEntriesByFiletypes(extensions, this.project);
			this.files = (await Promise.all(entries.map(async entry => {
				try {
					await stat(entry.file);
					return entry;
				} catch (error) {
					if (error.code !== 'ENOENT') { throw error; }
					this.log('warn', `Configured entry ${entry.file} is missing; skipping its initial build.`);
					return null;
				}
			}))).filter(Boolean);
			return;
		}
		const entries = await Array.fromAsync(this.glob(
			extensions.map(extension => `${sourceDirectory}/*${extension}`)
		));
		this.files = entries
			.filter(file => !this.utils.isSassPartial(file))
			.map(file => ({ file, name: `${prefix}/${this.path.parse(file).name}` }));
	}

	async stopWatching() {
		await this.watcher?.close();
		await this.watchPending;
		if (this.watchTimers) {
			for (const timer of this.watchTimers.values()) { clearTimeout(timer); }
			this.watchTimers.clear();
		}
	}

	watchGlobs(callback, options = {}) {
		const targets = [...new Set(this.globPatterns.flatMap(expandBraces).map(pattern => {
			const segments = pattern.split(this.path.sep);
			const globIndex = segments.findIndex(segment => /[*?[\]{}()]/.test(segment));
			return globIndex === -1
				? pattern
				: segments.slice(0, globIndex).join(this.path.sep) || this.path.parse(pattern).root;
		}))];
		const roots = [...new Set(targets.map(target => {
			let root = target;
			while (true) {
				try {
					statSync(root);
					return root;
				} catch (error) {
					if (error.code !== 'ENOENT') { throw error; }
					const parent = this.path.dirname(root);
					if (parent === root) { throw error; }
					root = parent;
				}
			}
		}))];
		this.watchPending = Promise.resolve();
		this.watcher = this.chokidar.watch(roots, {
			...this.project.chokidarOpts,
			...options,
			ignored: [
				...(this.project.chokidarOpts.ignored || []),
				...(options.ignored || []),
				(file, stats) => {
					if (stats?.isFile()) { return !this.matchesGlob(file); }
					if (stats?.isDirectory()) {
						return !targets.some(target => file === target ||
							file.startsWith(`${target}${this.path.sep}`) ||
							target.startsWith(`${file}${this.path.sep}`));
					}
					return false;
				}
			]
		}).on('all', (event, file) => {
			if (!['add', 'change', 'unlink'].includes(event) || !this.matchesGlob(file)) { return; }
			// The cache watcher only invalidates, so it never counts as building.
			const done = this.name === 'cache' ? () => {} : this.status.begin();
			if (event === 'unlink' && this.name !== 'cache') { this.diagnostics.forget(file); }
			this.watchPending = this.watchPending.then(() => {
				if (!this.watcher.closed) { return callback(event, file); }
			}).catch(error => {
				this.log('error', `Failed to process watched file ${file}: ${error.message}`);
			}).finally(done);
			return this.watchPending;
		}).on('error', error => {
			this.log('error', `File watcher failed: ${error.message}`);
		});
		return this.watcher;
	}

	start() {
		this.timer = performance.now();
	}

	end(options) {
		options = Object.assign({}, {
			verb: 'Built',
			itemLabel: null,
			timerStart: this.timer,
			timerEnd: performance.now(),
			skipTimer: false,
			cached: false
		}, options);

		const cacheIndicator = options.cached ? ' (cached)' : '';
		this.log('success', `${options.verb}${options.itemLabel ? ` ${options.itemLabel}` : ''}${cacheIndicator}${options.skipTimer ? '' : ` in ${Math.round(options.timerEnd - options.timerStart)}ms`}`);
	}
	async shouldSkipBuild(inputFile, outputFile, dependencies = []) {
		if (!this.useCache || !this.project.components.cache || !this.project.components.cache.manifest?.entries) {
			return false;
		}

		const needsRebuild = await this.project.components.cache.needsRebuild(
			inputFile,
			outputFile,
			dependencies
		);

		return !needsRebuild;
	}

	// --ci checks sources without rewriting them.
	get shouldFixSource() {
		return !this.project.argv?.ci;
	}

	// Compilers report canonical paths; map them back so they match watcher events and cache keys
	// when the project is reached through a symlink.
	normalizeProjectPath(file) {
		try {
			const realRoot = realpathSync(this.project.path);
			if (file === realRoot || file.startsWith(`${realRoot}${this.path.sep}`)) {
				return this.project.path + file.slice(realRoot.length);
			}
		} catch {
			// Keep the reported path.
		}
		return file;
	}

	getCachedDiscoveredDependencies(inputFile, outputFile) {
		const entry = this.project.components.cache?.getCacheInfo?.(inputFile, outputFile).entry;
		return Object.keys(entry?.discoveredDependencies || {});
	}

	async updateBuildCache(inputFile, outputFile, dependencies = [], discovered = []) {
		if (!this.useCache || !this.project.components.cache || !this.project.components.cache.manifest?.entries) {
			return;
		}

		await this.project.components.cache.updateCache(inputFile, outputFile, dependencies, discovered);
	}

	clearHashCache(filePaths) {
		if (!this.useCache || !this.project.components.cache || !this.project.components.cache.manifest?.entries) {
			return;
		}

		this.project.components.cache.clearHashCache(filePaths);
	}

	async watch() {
		//
	}

}

export { BaseComponent as default }
