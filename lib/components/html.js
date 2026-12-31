import BaseComponent from './base.js';
import { promises as fs } from 'fs';
import { fileURLToPath } from 'url';

const prettierConfigFile = fileURLToPath(new URL('../../.prettierrc.json', import.meta.url));
// Prettier is loaded on first use so commands that skip HTML start quickly.
const loadPrettier = () => import('prettier');

export default class HTMLComponent extends BaseComponent {

	constructor() {
		super();
		this.description = `Format html files`;
	}

	async init() {
		await this.discover();
		// Normal builds leave HTML to watch mode; --ci checks it.
		if (this.project.argv?.ci) {
			const problems = await this.check();
			for (const problem of problems) { this.report('check', problem.file, [problem]); }
			if (problems.some(problem => problem.severity === 'error')) {
				this.log('error', 'HTML check failed - see above.');
			} else if (problems.length) {
				this.log('warn', 'HTML files need formatting; --ci does not auto-fix');
			}
		}
	}

	async getPrettierOptions(prettier, filePath) {
		return { ...await prettier.resolveConfig(filePath, { config: prettierConfigFile }), filepath: filePath };
	}

	parseProblem(file, error) {
		return this.diagnostics.problem({
			component: 'html',
			file,
			line: error.loc?.start?.line ?? null,
			column: error.loc?.start?.column ?? null,
			rule: 'prettier',
			// Prettier appends a code frame after the first line.
			message: String(error.message).split('\n')[0]
		});
	}

	async check(files = null) {
		const targets = files ? files.filter(file => this.matchesGlob(file)) : this.globs;
		if (!targets.length) { return []; }
		const prettier = await loadPrettier();
		const problems = await this.utils.runWithConcurrency(targets, this.utils.getComponentConcurrency('html'), async file => {
			try {
				if (await prettier.check(await fs.readFile(file, 'utf8'), await this.getPrettierOptions(prettier, file))) { return null; }
				return this.diagnostics.problem({ component: 'html', severity: 'warning', file, rule: 'prettier', message: 'Needs formatting' });
			} catch (error) {
				return this.parseProblem(file, error);
			}
		});
		return problems.filter(Boolean);
	}

	async formatFile(prettier, file) {
		const content = await fs.readFile(file, 'utf8');
		const formatted = await prettier.format(content, await this.getPrettierOptions(prettier, file));
		if (formatted === content) { return false; }
		await fs.writeFile(file, formatted, 'utf8');
		return true;
	}

	// Files that do not parse are left for check to report.
	async fix(files) {
		const targets = files.filter(file => this.globs.includes(file));
		if (!targets.length) { return; }
		const prettier = await loadPrettier();
		for (const file of targets) {
			await this.formatFile(prettier, file).catch(() => {});
		}
	}

	async discover() {
		this.setGlobPatterns(this.project.config.htmlGlobPath || `${this.project.path}/**/*.html`);
		this.globs = this.project.config.htmlGlobPath
			? await Array.fromAsync(this.glob(this.globPatterns))
			: await this.globProjectFiles(this.globPatterns);
	}

	async build(entry, options) {
		options = Object.assign({}, {
			formatType: 'write'
		}, options);
		let entryLabel = `all html files`;

		this.start();

		let filesToFormat = this.globs;

		if (entry) {
			entryLabel = entry.replace(this.project.path, '');
			filesToFormat = [entry];
		}

		let formattedCount = 0;
		let needsFormattingCount = 0;

		let currentFile = null;
		try {
			const prettier = await loadPrettier();
			for (const filePath of filesToFormat) {
				currentFile = filePath;
				if (options.formatType === 'check') {
					const fileContent = await fs.readFile(filePath, 'utf8');
					if (!await prettier.check(fileContent, await this.getPrettierOptions(prettier, filePath))) {
						needsFormattingCount++;
					}
				} else if (await this.formatFile(prettier, filePath)) {
					this.diagnostics.recordChange(filePath);
					formattedCount++;
				}
				this.report('format', filePath, []);
			}

			if (options.formatType === 'check' && needsFormattingCount > 0) {
				this.log('warn', `${needsFormattingCount} html file${needsFormattingCount > 1 ? 's' : ''} need${needsFormattingCount === 1 ? 's' : ''} formatting`);
				return false;
			}

			if (formattedCount > 0 && !entry) {
				entryLabel = `${formattedCount} html file${formattedCount > 1 ? 's' : ''}`;
			}
		} catch (error) {
			if (currentFile) { this.report('format', currentFile, [this.parseProblem(currentFile, error)], { print: false }); }
			this.log(null, error);
			this.log('error', `Failed formatting ${entryLabel.replace(this.project.path, '')} - ${error.message}`);
			return false;
		}

		this.project.components.server?.markupChanged?.();

		this.end({
			itemLabel: entryLabel,
			verb: options.formatType === 'check' ? 'Checked' : 'Formatted'
		});
	}

	async process(entry, options) {
		await this.build(entry, options);
	}

	watch() {
		this.setGlobPatterns(this.project.config.htmlGlobPath || `${this.project.path}/**/*.html`);
		this.watchGlobs(async (event, path) => {
			this.updateWatchedFiles(event, path);
			if (!this.project.isRunning) { return; }
			if (!['unlink', 'unlinkDir'].includes(event)) {
				try {
					await this.process(path);
				} catch (error) {
					this.log('error', `Failed to process html file ${path}: ${error.message}`);
				}
			}
		}, {
			ignored: [path => !this.project.config.htmlGlobPath && this.isDependencyPath(path)],
			awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 }
		});
	}

}
