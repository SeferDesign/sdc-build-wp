import BaseComponent from './base.js';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { access } from 'fs/promises';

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
		const patterns = this.project.config.phpGlobPath || `${this.project.path}/**/*.php`;
		this.setGlobPatterns(patterns);
		const allPHPFiles = this.project.config.phpGlobPath
			? await Array.fromAsync(this.glob(this.globPatterns))
			: await this.globProjectFiles(this.globPatterns);
		this.globs = allPHPFiles.filter(file => !this.isIgnoredPath(file));
		// await this.process(null, { lintType: 'warn' }); // this errors "Fatal error: Allowed memory size"
	}

	async checkSyntax(entry) {
		try {
			await execFileAsync('php', ['-l', entry], { cwd: packageRoot });
		} catch (error) {
			if (error.code === 'ENOENT') {
				this.log('warn', 'PHP syntax checker not found. Skipping syntax check.');
				return true;
			}
			const detail = [error.stderr, error.stdout].filter(Boolean).join('\n').trim() || error.message;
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

		const configPath = this.path.resolve(packageRoot, '.php-cs-fixer.dist.php');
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
				const fixArgs = [
					'-d',
					'memory_limit=2G',
					'vendor/bin/php-cs-fixer',
					'fix',
					`--config=${configPath}`,
					'--using-cache=no',
					'--show-progress=none'
				];
				// Batched so large projects stay under the OS argument-length limit.
				for (let index = 0; index < phpFiles.length; index += FIXER_BATCH_SIZE) {
					await execFileAsync('php', [...fixArgs, ...phpFiles.slice(index, index + FIXER_BATCH_SIZE)], {
						cwd: packageRoot,
						maxBuffer: 1024 * 1024 * 10
					});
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
		}, { ignored: [(path) => this.isIgnoredPath(path)] });
	}

}
