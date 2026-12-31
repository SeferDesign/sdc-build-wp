import BaseComponent from './base.js';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { access, readFile } from 'fs/promises';

const execFileAsync = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const FIXER_BATCH_SIZE = 100;

export default class PHPComponent extends BaseComponent {

	constructor() {
		super();
		this.description = `Format and lint php files`;
	}

	isIgnoredPath(entry) {
		return /\/blocks\/[^/]+\/build\/.+\.php$/i.test(entry);
	}

	async hasBuiltCopy(entry) {
		const builtCopy = entry?.replace(/(\/blocks\/[^/]+\/)src\//, '$1build/');
		if (!builtCopy || builtCopy === entry) { return false; }
		return access(builtCopy).then(() => true, () => false);
	}

	async init() {
		await this.discover();
		// Normal builds leave PHP to watch mode; --ci must not pass with broken PHP.
		if (this.project.argv?.ci) {
			await this.reportCheck(await this.check());
		}
	}

	async reportCheck(problems) {
		for (const file of new Set(problems.map(entry => entry.file))) {
			this.report('check', file, problems.filter(entry => entry.file === file));
		}
		if (problems.some(entry => entry.severity === 'error')) {
			this.log('error', 'PHP check failed - see above.');
		} else if (problems.length) {
			this.log('warn', 'PHP files need formatting; --ci does not auto-fix');
		}
	}

	// Returns the syntax error message, null for a valid file, or undefined without a PHP binary.
	async lintSyntax(entry) {
		try {
			await execFileAsync('php', ['-l', entry], { cwd: packageRoot });
			return null;
		} catch (error) {
			if (error.code === 'ENOENT') { return undefined; }
			return [error.stderr, error.stdout].filter(Boolean).join('\n').trim() || error.message;
		}
	}

	syntaxProblem(entry, detail) {
		const match = /(?:PHP )?(?:Parse|Fatal) error:\s*(.+?) in .+? on line (\d+)/.exec(detail);
		return this.diagnostics.problem({
			component: 'php',
			file: entry,
			line: match ? Number(match[2]) : null,
			rule: 'php-syntax',
			message: match ? match[1] : detail.replaceAll(this.project.path, '')
		});
	}

	async check(files = null) {
		const targets = (files ? files.filter(file => this.matchesGlob(file)) : this.globs).filter(file => !this.isIgnoredPath(file));
		if (!targets.length) { return []; }
		const syntax = await this.utils.runWithConcurrency(targets, this.utils.getComponentConcurrency('php'), file => this.lintSyntax(file));
		if (syntax.includes(undefined)) {
			this.log('warn', 'PHP syntax checker not found. Skipping PHP checks.');
			return [];
		}
		const problems = targets.flatMap((file, index) => syntax[index] ? [this.syntaxProblem(file, syntax[index])] : []);
		const valid = targets.filter((file, index) => !syntax[index]);
		// php.enabled turns off formatting; syntax errors are still reported.
		if (this.project.config.php?.enabled === false) { return problems; }
		return [...problems, ...await this.checkFormatting(valid)];
	}

	// Formats the given sources, leaving any with syntax errors for check to report.
	async fix(files) {
		if (this.project.config.php?.enabled === false) { return; }
		const targets = files.filter(file => this.globs.includes(file));
		const syntax = await this.utils.runWithConcurrency(targets, this.utils.getComponentConcurrency('php'), file => this.lintSyntax(file));
		const valid = targets.filter((file, index) => syntax[index] === null);
		if (!valid.length || !await this.hasFixer()) { return; }
		await this.runFixer(valid);
	}

	hasFixer() {
		return access(this.path.resolve(packageRoot, 'vendor/bin/php-cs-fixer')).then(() => true, () => false);
	}

	// Batched so large projects stay under the OS argument-length limit.
	async runFixer(files) {
		for (let index = 0; index < files.length; index += FIXER_BATCH_SIZE) {
			await execFileAsync('php', [...this.getFixerArgs(), ...files.slice(index, index + FIXER_BATCH_SIZE)], {
				cwd: packageRoot,
				maxBuffer: 1024 * 1024 * 10
			});
		}
	}

	async checkFormatting(files) {
		try {
			await access(this.path.resolve(packageRoot, 'vendor/bin/php-cs-fixer'));
		} catch {
			this.log('warn', 'php-cs-fixer was not found in vendor/bin. Skipping PHP format check.');
			return [];
		}
		const problems = [];
		for (let index = 0; index < files.length; index += FIXER_BATCH_SIZE) {
			const batch = files.slice(index, index + FIXER_BATCH_SIZE);
			let stdout;
			try {
				({ stdout } = await execFileAsync('php', [...this.getFixerArgs(), '--dry-run', '--format=json', ...batch], {
					cwd: packageRoot,
					maxBuffer: 1024 * 1024 * 10
				}));
			} catch (error) {
				// Exit status 8 means files need changes; anything else is a failed run.
				if (error.code !== 8) { throw error; }
				stdout = error.stdout;
			}
			for (const { name } of JSON.parse(stdout).files) {
				const reported = this.path.resolve(packageRoot, name);
				const file = batch.find(candidate => candidate === reported || candidate.endsWith(`${this.path.sep}${name}`)) || reported;
				problems.push(this.diagnostics.problem({ component: 'php', severity: 'warning', file, rule: 'php-cs-fixer', message: 'Needs formatting' }));
			}
		}
		return problems;
	}

	getFixerArgs() {
		return [
			'-d',
			'memory_limit=2G',
			'vendor/bin/php-cs-fixer',
			'fix',
			`--config=${this.path.resolve(packageRoot, '.php-cs-fixer.dist.php')}`,
			'--using-cache=no',
			'--show-progress=none'
		];
	}

	async discover() {
		const patterns = this.project.config.phpGlobPath || `${this.project.path}/**/*.php`;
		this.setGlobPatterns(patterns);
		const allPHPFiles = this.project.config.phpGlobPath
			? await Array.fromAsync(this.glob(this.globPatterns))
			: await this.globProjectFiles(this.globPatterns);
		this.globs = allPHPFiles.filter(file => !this.isIgnoredPath(file));
	}

	async checkSyntax(entry) {
		const detail = await this.lintSyntax(entry);
		if (detail === undefined) {
			this.log('warn', 'PHP syntax checker not found. Skipping syntax check.');
			return true;
		}
		this.report('syntax', entry, detail ? [this.syntaxProblem(entry, detail)] : [], { print: false });
		if (detail) {
			this.log(null, detail.replaceAll(this.project.path, ''));
			this.log('error', `Failed to validate ${entry.replace(this.project.path, '')} - See above error.`);
			return false;
		}
		return true;
	}

	async build(entry, options) {
		options = Object.assign({}, {
			lintType: 'fix'
		}, options);
		let entryLabel = `all PHP files`;

		this.start();

		let phpFiles = this.globs;
		let filesToValidate = this.globs;

		if (entry) {
			if (this.isIgnoredPath(entry)) {
				return true;
			}
			entryLabel = entry.replace(this.project.path, '');
			filesToValidate = [entry];
			phpFiles = [entry];
		}

		if (filesToValidate.length === 0) {
			return true;
		}

		let syntaxErrors = false;
		for (const phpFile of filesToValidate) {
			const syntaxValid = await this.checkSyntax(phpFile);
			if (!syntaxValid) {
				syntaxErrors = true;
			}
		}
		if (syntaxErrors) {
			return false;
		}

		const fixerBinPath = this.path.resolve(packageRoot, 'vendor/bin/php-cs-fixer');
		try {
			if (options.lintType === 'fix') {
				try {
					await access(fixerBinPath);
				} catch {
					this.log('warn', 'php-cs-fixer was not found in vendor/bin. Skipping PHP format pass.');
					options.lintType = 'warn';
				}
			}

			if (options.lintType === 'fix') {
				const before = await this.readSources(phpFiles);
				await this.runFixer(phpFiles);
				for (const [file, content] of await this.readSources([...before.keys()])) {
					if (content !== before.get(file)) { this.diagnostics.recordChange(file); }
				}
			}

		} catch (error) {
			// Filter out Time: and Memory: lines from error output
			const filterLines = str => str
				? str.split('\n').filter(line => !line.trim().startsWith('Time:') && !line.trim().startsWith('Memory:')).join('\n').trim()
				: str;
			const filteredStderr = filterLines(error.stderr);
			const filteredStdout = filterLines(error.stdout);
			const detail = [filteredStderr, filteredStdout].filter(Boolean).join('\n') || error.message;
			this.log(null, detail);
			this.log('error', `Failed formatting ${entryLabel.replace(this.project.path, '')} - See above error.`);
			return false;
		}
		// A block source with a built copy reaches the browser when that copy is written, not before.
		if (!await this.hasBuiltCopy(entry)) {
			this.project.components.server?.markupChanged?.();
		}

		this.end({
			itemLabel: entryLabel,
			verb: `Linted (${options.lintType})`
		});
	}

	async readSources(files) {
		const contents = await Promise.all(files.map(async file => {
			try {
				return [file, await readFile(file, 'utf8')];
			} catch {
				return null;
			}
		}));
		return new Map(contents.filter(Boolean));
	}

	async process(entry, options) {
		await this.build(entry, options);
	}

	watch() {
		this.setGlobPatterns(this.project.config.phpGlobPath || `${this.project.path}/**/*.php`);
		this.watchGlobs(async (event, path) => {
			if (this.isIgnoredPath(path)) { return; }
			this.updateWatchedFiles(event, path);
			if (event === 'unlink') { return; }
			if (!this.project.isRunning) { return; }
			try {
				await this.process(path);
			} catch (error) {
				this.log('error', `Failed to process PHP file ${path}: ${error.message}`);
			}
		}, { ignored: [path => this.isIgnoredPath(path) || (!this.project.config.phpGlobPath && this.isDependencyPath(path))] });
	}

}
