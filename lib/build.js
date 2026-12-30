import { default as project, setupConfigWatcher } from './project.js';
import * as utils from './utils.js';
import log from './logging.js';
import { styleText, stripVTControlCharacters } from 'node:util';
import tui, { loadInk } from './tui.js';
import { validateWordPress, logValidation, recordValidation, watchWordPressValidation } from './validation.js';
import { getProblems, getChanges, resetDiagnostics } from './diagnostics.js';
import status from './status.js';

// With validation.failOn "never", diagnostics are still shown but cannot fail the build.
function reportErrorsAsWarnings(type, ...messages) {
	log(type === 'error' ? 'warn' : type, ...messages);
}

// --json prints one machine-readable summary on stdout; all other output goes to stderr.
function printJsonSummary(startedAt) {
	if (!project.argv.json) { return; }
	const clean = entries => entries.map(({ component, message }) => ({ component, message: stripVTControlCharacters(message) }));
	process.stdout.write(`${JSON.stringify({
		success: project.buildErrors.length === 0,
		version: project.version,
		durationMs: Math.round(performance.now() - startedAt),
		components: project.builds,
		errors: clean(project.buildErrors),
		warnings: clean(project.buildWarnings),
		problems: getProblems(),
		changed: getChanges()
	})}\n`);
}

export async function build(watch = false) {
	project.buildErrors = [];
	project.buildWarnings = [];
	resetDiagnostics();
	const finishStatus = watch ? status.start(project) : null;
	tui.setWordPressProjectLabel(await utils.getWordPressProjectLabel(project.path));

	if (watch) {
		tui.setWordPressVersion(null);
		await loadInk();
		tui.init();
		tui.setComponents(project.builds, true);
		const commands = `${styleText('gray', 'Commands:')} ${styleText(['underline', 'green'], 'r')}estart, ${styleText(['underline', 'green'], 'c')}lear cache, ${styleText(['underline', 'green'], 'p')}ause/resume, ${styleText(['underline', 'green'], 'n')}ew component, ${styleText(['underline', 'green'], 'i')}nfo, ${styleText(['underline', 'green'], 'f')}ilter, ${styleText(['underline', 'green'], '/')}search, ${styleText(['underline', 'green'], 'q')}uit`;
		tui.setCommands(commands);
	}

	log('info', 'Started sdc-build-wp');
	const initialBuildTimerStart = performance.now();
	log('info', `Started initial build [${project.builds.join(', ')}]`);
	const validationOptions = {
		root: project.path,
		localProxyURL: project.config.browsersync?.localProxyURL,
		wordpressVersionCommand: project.config.wordpressVersionCommand,
		useCache: project.argv.cache !== false && !project.argv['no-cache']
	};
	const validationSettings = project.config.validation || {};
	const reportOnly = validationSettings.failOn === 'never';
	const validationLog = reportOnly ? reportErrorsAsWarnings : log;
	let validationResult = null;
	if (project.argv['skip-validation'] || validationSettings.enabled === false) {
		log('info', 'Skipped WordPress validation');
	} else {
		validationResult = await validateWordPress(validationOptions);
		tui.setWordPressVersion(validationResult.wordpressVersion);
		recordValidation(validationResult, project.path);
		const errors = logValidation(validationResult, validationLog);
		if (errors && !reportOnly && !watch) {
			process.exitCode = 1;
			printJsonSummary(initialBuildTimerStart);
			process.emit('SIGINT');
			return;
		}
	}

	if (project.builds.includes('cache')) {
		try {
			await project.components.cache.init();
		} catch (error) {
			log('warn', `Failed to initialize cache: ${error.message}`);
		}
	}

	if (watch && project.builds.includes('server')) {
		project.builds.splice(project.builds.indexOf('server'), 1);
		project.builds.unshift('server');
		project.components.server.serve(false);
	}

	const cache = project.builds.includes('cache') ? project.components.cache : null;
	cache?.beginBatch();
	let results;
	try {
		let promisesBuilds = [];
		for (let build of project.builds) {
			if (build === 'cache') { continue; }

			promisesBuilds.push(
				project.components[build].init().catch(error => {
					log(null, error);
					log('error', `Failed to initialize ${build} component`);
					return { failed: true, component: build, error };
				})
			);
		}

		results = await Promise.all(promisesBuilds);
	} finally {
		await cache?.endBatch();
	}

	const failedComponents = results.filter(result => result && result.failed);
	if (failedComponents.length > 0) {
		log('warn', `Continuing without failed components: ${failedComponents.map(f => f.component).join(', ')}`);
		project.builds = project.builds.filter(build => !failedComponents.some(f => f.component === build));
	}

	utils.clearScreen();

	if (watch) {
		project.isRunning = true;
		if (project.builds.includes('server')) {
			project.builds.splice(project.builds.indexOf('server'), 1);
			project.builds.push('server');
		}

		tui.finishInitialLoading();
		log('info', `Finished initial build in ${Math.round((performance.now() - initialBuildTimerStart) / 1000)} seconds`);
		log('info', `Started watching [${project.builds.join(', ')}]`);

		tui.setComponents(project.builds, true);

		if (project.builds.includes('server')) {
			project.components.server.logURLs();
		}

		const watchResults = await Promise.allSettled(
			project.builds.map(build => project.components[build].watch())
		);
		project.validationWatcher = validationResult ? watchWordPressValidation({
			...validationOptions,
			context: validationResult.context,
			ignored: project.chokidarOpts.ignored,
			isRunning: () => project.isRunning
		}, validationLog) : null;

		watchResults.forEach((result, index) => {
			if (result.status === 'rejected') {
				const build = project.builds[index];
				log('error', `Failed to start watcher for ${build}: ${result.reason.message}`);
				log('warn', `Continuing without ${build} watcher`);
			}
		});
		finishStatus();
	} else {
		tui.finishInitialLoading();
		if (project.argv.ci && project.buildErrors.length === 0 && project.buildWarnings.length > 0) {
			log('error', `Build failed: ${project.buildWarnings.length} warning(s) reported in --ci mode`);
		}
		if (project.buildErrors.length > 0) {
			process.exitCode = 1;
			log('warn', `Build failed with ${project.buildErrors.length} error(s)`);
		} else {
			log('info', `Finished initial build in ${Math.round((performance.now() - initialBuildTimerStart) / 1000)} seconds`);
		}
		if (getChanges().length) {
			log('info', `Rewrote ${getChanges().join(', ')}`);
		}
		printJsonSummary(initialBuildTimerStart);
		process.emit('SIGINT');
	}
}

export async function restartBuild(clearCache = false) {
	await utils.stopActiveComponents();
	if (clearCache) { await project.components.cache.clearCache(); }
	utils.clearScreen();
	setupConfigWatcher(); // stopActiveComponents closed the previous config watcher
	await build(true);
}
