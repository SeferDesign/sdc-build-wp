import BaseComponent from './base.js';
import { promises as fs } from 'fs';

// The compilers are loaded on first use so commands that skip scripts start quickly.
const loadESBuild = () => import('esbuild');
const loadESLint = async () => {
	const [{ ESLint }, config] = await Promise.all([import('eslint'), import('../../eslint.config.js')]);
	return { ESLint, config: config.default[0] };
};

export default class ScriptsComponent extends BaseComponent {

	constructor() {
		super();
		this.description = `Lint and process script files`;
		this.isBuilding = false;
	}

	getScriptPatterns() {
		return this.project.config.scriptsGlobPath || (this.project.config.formatOnly?.scripts
			? `${this.getFormatOnlyRoot()}/**/*.{js,jsx,ts,tsx}`
			: `${this.project.path}/${this.project.paths.src.src}/${this.project.paths.src.scripts}/**/*.{js,jsx,ts,tsx}`);
	}

	async init() {
		await this.discover();
		await this.process();
	}

	async discover() {
		if (!this.project.config.formatOnly?.scripts) {
			await this.discoverSourceEntries(['.js', '.jsx', '.ts', '.tsx'],
				`${this.project.path}/${this.project.paths.src.src}/${this.project.paths.src.scripts}`, this.project.paths.src.scripts);
		}
		this.setGlobPatterns(this.getScriptPatterns());
		this.globs = await Array.fromAsync(
			this.glob(this.globPatterns)
		);
	}

	scanDependencies(file) {
		return this.utils.getAllJSDependencies(file);
	}

	getBuildOptions(entry) {
		return {
			platform: 'browser',
			format: 'iife',
			globalName: 'sdcBuild',
			treeShaking: true,
			entryPoints: [entry],
			logLevel: 'silent',
			bundle: true,
			metafile: true,
			minify: true,
			outdir: `${this.project.paths.dist}/${this.project.paths.src.scripts}/`,
			entryNames: '[dir]/[name].min',
			loader: {
				'.js': 'jsx',
				'.jsx': 'jsx'
			},
			plugins: [],
			sourcemap: process.env.NODE_ENV == 'production' ? false : true
		};
	}

	async runESLint(files, fix) {
		const { ESLint, config } = await loadESLint();
		const eslint = new ESLint({
			cwd: this.project.path,
			fix,
			overrideConfigFile: true,
			overrideConfig: config
		});
		return { ESLint, eslint, results: await this.utils.withBuildSlot(() => eslint.lintFiles(files)) };
	}

	async check(files = null) {
		const targets = files ? files.filter(file => this.matchesGlob(file)) : this.globs;
		const problems = [];
		if (targets.length) {
			const { results } = await this.runESLint(targets, false);
			problems.push(...results.flatMap(result => this.diagnostics.fromESLint(result)));
		}
		if (this.project.config.formatOnly?.scripts) { return problems; }

		await this.rebuildDependencyGraph();
		const entries = files
			? [...new Set(files.flatMap(file => this.getAffectedEntries(file)))]
			: this.files.map(group => group.file);
		if (!entries.length) { return problems; }
		const esbuild = await loadESBuild();
		const bundled = await this.utils.runWithConcurrency(entries, this.utils.getComponentConcurrency('scripts'), async entry => {
			try {
				const result = await esbuild.build({ ...this.getBuildOptions(entry), absWorkingDir: this.project.path, write: false });
				return this.diagnostics.fromESBuild(result.warnings, { severity: 'warning', file: entry });
			} catch (error) {
				return this.diagnostics.fromESBuild(error.errors || [{ text: error.message }], { file: entry });
			}
		});
		return [...problems, ...bundled.flat()];
	}

	async build(entry, options) {
		return this.utils.withBuildSlot(() => this.buildEntry(entry, options));
	}

	async buildEntry(entry, options) {
		let entryLabel = `/${this.project.paths.dist}/${this.project.paths.src.scripts}/${this.utils.entryBasename(entry).replace(/\.js$|\.jsx$|\.ts$|\.tsx$/g, '.min.js')}`;
		let outFile = `${this.project.path}${entryLabel}`;

		this.start();

		let dependencies = this.dependencyGraph.get(entry);
		if (!dependencies) {
			dependencies = await this.utils.getAllJSDependencies(entry);
			this.setDependencyEntry(entry, dependencies);
		}

		this.clearHashCache([entry, ...dependencies]);

		if (await this.shouldSkipBuild(entry, outFile, dependencies)) {
			this.report('build', entry, []);
			this.discoveredDependencies.set(entry, this.getCachedDiscoveredDependencies(entry, outFile));
			this.end({
				itemLabel: entryLabel,
				cached: true
			});
			return true;
		}

		try {
			const esbuild = await loadESBuild();
			const result = await esbuild.build(this.getBuildOptions(entry));
			this.report('build', entry, this.diagnostics.fromESBuild(result.warnings, { severity: 'warning', file: entry }), { print: false });
			if (result.warnings.length > 0) {
				const warnings = await esbuild.formatMessages(result.warnings, { kind: 'warning', color: false });
				this.log('warn', warnings.join('\n').trim());
			}
			if (process.env.NODE_ENV == 'production') {
				await fs.rm(`${outFile}.map`, { force: true });
			}

			// The metafile lists every bundled input, including packages and aliased paths.
			const bundledFiles = Object.keys(result.metafile?.inputs || {})
				.filter(input => !input.includes(':'))
				.map(input => this.path.resolve(this.project.path, input));
			this.discoveredDependencies.set(entry, bundledFiles);
			await this.updateBuildCache(entry, outFile, dependencies, bundledFiles);
			this.setDependencyEntry(entry, [...new Set([...dependencies, ...bundledFiles])].filter(file => file !== entry));
		} catch (error) {
			this.report('build', entry, this.diagnostics.fromESBuild(error.errors || [{ text: error.message }], { file: entry }), { print: false });
			this.log(null, String(error.message || error.stack || error));
			this.log('error', `Failed building ${entryLabel} - See above error.`);
			return false;
		}

		this.end({
			itemLabel: entryLabel
		});
	}

	async process(entries = null, options = {}) {
		this.isBuilding = true;
		try {
			if (this.project.config.formatOnly?.scripts) {
				const lintTargets = options.lintTargets || entries || this.globs;
				if (lintTargets.length === 0) { return []; }
				const lintResult = await this.lint(lintTargets, { logSuccess: true });
				if (lintResult instanceof Error) { throw lintResult; }
				return lintResult;
			}
			const groups = entries
				? this.files.filter(group => entries.includes(group.file))
				: this.files;

			if (groups.length === 0) {
				if (options.lintTargets?.length) {
					const lintResult = await this.lint(options.lintTargets);
					if (lintResult instanceof Error) { throw lintResult; }
				}
				return [];
			}

			const lintTargets = options.lintTargets || (entries ? entries : this.globs);
			const lintResult = await this.lint(lintTargets);
			if (lintResult instanceof Error) {
				throw lintResult;
			}

			this.clearHashCache(lintTargets);
			await this.rebuildDependencyGraph(entries);

			return await this.utils.runWithConcurrency(
				groups,
				this.utils.getComponentConcurrency('scripts'),
				group => this.build(group.file)
			);
		} finally {
			this.isBuilding = false;
		}
	}

	watch() {
		this.setGlobPatterns(this.getScriptPatterns());
		this.watchGlobs(async (event, path) => {
			this.updateWatchedFiles(event, path);
			if (!this.project.config.formatOnly?.scripts) {
				this.updateSourceEntry(event, path, ['.js', '.jsx', '.ts', '.tsx'],
					`${this.project.path}/${this.project.paths.src.src}/${this.project.paths.src.scripts}`, this.project.paths.src.scripts);
			}
			if (!this.project.isRunning) { return; }
			try {
				if (this.project.config.formatOnly?.scripts) {
					if (event !== 'unlink') { await this.process([path]); }
					return;
				}
				if (['unlink', 'unlinkDir'].includes(event)) {
					await this.process();
					return;
				}

				const affectedEntries = this.getAffectedEntries(path);
				if (affectedEntries.length > 0) {
					await this.process(affectedEntries, { lintTargets: [path] });
				} else {
					await this.process(null, { lintTargets: [path] });
				}
				if (this.project.components.blocks && (path.endsWith('.js') || path.endsWith('.jsx') || path.endsWith('.ts') || path.endsWith('.tsx'))) {
					await this.checkAndRebuildAffectedBlocks(path);
				}
			} catch (error) {
				this.log(null, String(error.stack || error));
				this.log('error', `Failed to process scripts`);
			}
		});
	}

	async checkAndRebuildAffectedBlocks(changedPath) {
		if (!this.project.components.blocks || !this.project.components.blocks.globs) {
			return;
		}
		const affectedBlocks = this.project.components.blocks.getAffectedBlocks(changedPath);

		if (!affectedBlocks.size) { return; }
		await this.utils.runWithConcurrency(
			[...affectedBlocks],
			this.utils.getComponentConcurrency('blocks'),
			async (blockPath) => {
			try {
				if (this.project.components.server?.server) {
					this.project.components.server.server.notify('Building block...', 5000);
				}
				const built = await this.project.components.blocks.process(blockPath);
				if (built) {
					this.project.components.server?.server?.notify('Built', 500);
				}
			} catch (error) {
				//
			}
			}
		);
	}

	async lint(targets, { logSuccess = false } = {}) {
		const filesToLint = Array.isArray(targets) ? targets : [targets];
		if (filesToLint.length === 0) { return true; }
		const timerStart = performance.now();
		try {
			const { ESLint, eslint, results: lintresults } = await this.runESLint(filesToLint, this.shouldFixSource);
			await ESLint.outputFixes(lintresults);
			for (const result of lintresults) {
				if (result.output !== undefined) { this.diagnostics.recordChange(result.filePath); }
				this.report('lint', result.filePath, this.diagnostics.fromESLint(result), { print: false });
			}
			if (lintresults.some(result => result.errorCount > 0)) {
				this.log('error', 'Script lint errors remain after automatic fixes');
			} else if (!this.shouldFixSource && lintresults.some(result => result.warningCount > 0)) {
				this.log('warn', 'Script lint warnings found; --ci does not auto-fix');
			}
			const formatter = await eslint.loadFormatter('stylish');
			const formatterOutput = formatter.format(lintresults);
			if (formatterOutput) {
				const cleanedOutput = formatterOutput.replace(`${this.project.path}/${this.project.paths.src.src}/${this.project.paths.src.scripts}/`, '');
				this.log(null, cleanedOutput)
			}
			if (logSuccess && lintresults.every(result => result.errorCount === 0)) {
				this.end({
					verb: 'Formatted',
					itemLabel: filesToLint.length === 1
						? filesToLint[0].replace(this.project.path, '')
						: `${filesToLint.length} script files`,
					timerStart
				});
			}
			return true;
		} catch (error) {
			this.log(null, error.stack || error);
			return error;
		}
	}

}
