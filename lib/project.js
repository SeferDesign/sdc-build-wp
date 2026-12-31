import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { readFile } from 'fs/promises';
import path from 'path';
import { promises as fs } from 'fs';
import chokidar from 'chokidar';
import packageManifest from '../package.json' with { type: 'json' };
import { restartBuild } from './build.js';
import * as utils from './utils.js';
import log from './logging.js';
import * as LibComponents from './components/index.js';
import help from './help.js';
import { validateConfig, mergeWithDefaults } from './config-validator.js';
import tui from './tui.js';
import { validateCreation, createComponent } from './creation.js';
import { runDoctor } from './doctor.js';
import { initProject } from './init.js';
import status from './status.js';
import { statusCommand } from './status-command.js';
import { checkCommand } from './check.js';
import { verifyCommand } from './verify.js';
import { installAgentsHelpers, promptAgentsChoice, agentsChoices } from './agents.js';

let project = {
	config: {},
	argv: null,
	isRunning: false,
	version: packageManifest.version,
	path: process.cwd(),
	// Commands such as --version, --help and doctor must still work outside a project.
	package: await readFile(path.join(process.cwd(), 'package.json'), 'utf8').then(JSON.parse, () => ({})),
	components: {},
	builds: [],
	entries: {}
};

project.sdcDirName = '.sdc-build-wp';
project.cacheDirName = 'cache';
project.configFileName = 'config.json';
project.sdcDir = path.join(project.path, project.sdcDirName);
project.cacheDir = path.join(project.sdcDir, project.cacheDirName);
const configPath = path.join(project.sdcDir, project.configFileName);

// Paths depend on the configuration, so each load derives them again from the defaults.
function applyPaths(config = {}) {
	const src = { src: '_src', fonts: 'fonts', images: 'images', scripts: 'scripts', style: 'style', ...config.paths?.src };
	project.paths = {
		src,
		dist: config.paths?.dist || 'dist',
		theme: {
			json: `${project.path}/theme.json`,
			scss: `${project.path}/${src.src}/${src.style}/partials/_theme.scss`
		},
		nodeModules: `${project.path}/node_modules`,
		composer: {
			vendor: `${project.path}/vendor`
		},
		images: config.imagesPath || `${project.path}/${src.src}/${src.images}`
	};
	project.chokidarOpts = {
		ignoreInitial: true,
		ignored: [
			/(^|[\/\\])\.DS_Store$/,
			project.paths.nodeModules,
			project.paths.composer.vendor,
			project.paths.theme.scss,
			/\/blocks\/[^/]+\/build\/.+\.php$/i,
			project.cacheDir,
			`${project.path}/.git`,
		]
	};
}

applyPaths();

export async function init() {

	project.components = Object.fromEntries(Object.entries(LibComponents).map(([name, Class]) => [name, new Class()]));

	project.argv = yargs(hideBin(process.argv))
		.help(false)
		.version(false)
		.strictOptions()
		.option('help', { alias: 'h', type: 'boolean' })
		.option('version', { alias: 'v', type: 'boolean' })
		.option('watch', { alias: 'w', type: 'boolean' })
		.option('builds', { alias: 'b', type: 'string' })
		.option('cache', { type: 'boolean' })
		.option('clear-cache', { type: 'boolean' })
		.option('doctor', { type: 'boolean' })
		.option('fix', { type: 'boolean' })
		.option('force', { type: 'boolean' })
		.option('skip-validation', { type: 'boolean' })
		.option('production', { type: 'boolean' })
		.option('ci', { type: 'boolean' })
		.option('json', { type: 'boolean' })
		.option('wait', { type: 'boolean' })
		.option('timeout', { type: 'number' })
		.check(argv => {
			// check, verify and status take over the command line; the first two take files.
			if (['check', 'verify'].includes(argv._[0]) || (argv._[0] === 'status' && argv._.length === 1)) { return true; }
			const allowed = ['doctor', 'agents', 'init'];
			const unknown = argv._.filter(command => !allowed.includes(command) && !(argv._.includes('agents') && agentsChoices.includes(command)));
			if (unknown.length) { throw new Error(`Unknown command: ${unknown.join(', ')}`); }
			return true;
		})
		.argv;

	if (project.argv.help || project.argv.h) {
		help();
		process.exit(0);
	}
	if (project.argv.version || project.argv.v) {
		log(null, await utils.getThisPackageVersion());
		process.exit(0);
	}
	const command = project.argv._[0];
	const takesFiles = ['check', 'verify'].includes(command);
	if (project.argv.watch && (takesFiles || command === 'status')) {
		log('error', `${command} cannot be combined with --watch`);
		process.exitCode = 1;
		return false;
	}
	if (command === 'status') {
		try {
			const config = await fs.readFile(configPath, 'utf8').then(JSON.parse).catch(() => ({}));
			process.exitCode = await statusCommand({
				root: project.path,
				wait: project.argv.wait,
				timeout: project.argv.timeout || undefined,
				json: project.argv.json,
				dist: config.paths?.dist
			});
		} catch (error) {
			log('error', `Failed to read watch status: ${error.message}`);
			process.exitCode = 2;
		}
		return false;
	}
	const isDoctor = !takesFiles && (project.argv.doctor || project.argv._.includes('doctor'));
	if ((project.argv.wait && command !== 'status') || (project.argv.timeout !== undefined && !['status', 'verify'].includes(command))) {
		log('error', '--wait can only be used with status, and --timeout with status or verify');
		process.exitCode = 1;
		return false;
	}
	if (project.argv.fix && !isDoctor && command !== 'check') {
		log('error', '--fix can only be used with doctor or check');
		process.exitCode = 1;
		return false;
	}
	if (project.argv.fix && command === 'check' && (project.argv._.length === 1 || project.argv.ci)) {
		log('error', project.argv.ci ? '--fix cannot be combined with --ci' : 'check --fix needs the files to fix');
		process.exitCode = 1;
		return false;
	}
	if (!takesFiles && project.argv._.includes('init')) {
		try {
			const results = await initProject({ root: project.path, force: project.argv.force, legacyConfig: project.package.sdc });
			for (const result of results) {
				log(result.status === 'created' ? 'success' : 'info', `${result.path}: ${result.message}`);
			}
			log('info', 'Add browsersync.localProxyURL to the configuration for live reload, then run sdc-build-wp --watch');
		} catch (error) {
			log('error', `Failed to initialize project: ${error.message}`);
			process.exitCode = 1;
		}
		return false;
	}
	if (!takesFiles && project.argv._.includes('agents')) {
		let choice = project.argv._.find(command => agentsChoices.includes(command));
		try {
			if (!choice) {
				choice = await promptAgentsChoice();
			}
			if (!choice) {
				log('info', 'Cancelled agents helpers install');
				return false;
			}
			const result = await installAgentsHelpers({ root: project.path, choice });
			log(result.status === 'skipped' ? 'info' : 'success', result.message);
		} catch (error) {
			log('error', `Failed to install agents helpers: ${error.message}`);
			process.exitCode = 1;
		}
		return false;
	}
	if (isDoctor) {
		const builds = project.argv.builds ? String(project.argv.builds).split(',') : Object.keys(project.components);
		const unknown = builds.filter(name => !Object.hasOwn(project.components, name));
		if (unknown.length) { throw new Error(`Unknown build components: ${unknown.join(', ')}`); }
		const checks = await runDoctor({ root: project.path, builds, legacyConfig: project.package.sdc, fix: project.argv.fix });
		for (const check of checks) {
			log(check.status === 'pass' ? 'success' : check.status === 'error' ? 'error' : 'warn', `${check.name}: ${check.message}`);
		}
		process.exitCode = checks.some(check => check.status === 'error') ? 1 : 0;
		return false;
	}

	if (project.argv.watch && (project.argv.ci || project.argv.json)) {
		log('error', '--ci and --json run a single build and cannot be combined with --watch');
		process.exit(1);
	}
	if (project.argv.ci || project.argv.production) {
		process.env.NODE_ENV = 'production';
	}

	// check and verify change no configuration, so they read legacy settings without migrating them.
	if (project.package.sdc && !takesFiles) {
		await convertPackageToConfig();
	}

	await loadConfig();
	setupConfigWatcher();

	if (takesFiles) {
		project.builds = project.argv.builds ? String(project.argv.builds).split(',') : Object.keys(project.components);
		const unknown = project.builds.filter(name => !Object.hasOwn(project.components, name));
		if (unknown.length) {
			log('error', `Unknown build components: ${unknown.join(', ')}`);
			process.exitCode = 1;
			return false;
		}
		const run = command === 'verify' ? verifyCommand : checkCommand;
		process.exitCode = await run(project, project.argv._.slice(1));
		return false;
	}

	if (project.argv['clear-cache']) {
		try {
			await project.components.cache.init();
			await project.components.cache.clearCache();
		} catch (error) {
			log(null, error);
			log('error', `Failed to clear cache`);
		}
		process.exit(0);
	}

	const disableCache = project.argv.cache === false || project.argv['no-cache'];
	if (disableCache) {
		Object.values(project.components).forEach(component => {
			if (component.useCache !== undefined) {
				component.useCache = false;
			}
		});
	}

	project.builds = project.argv.builds ? (Array.isArray(project.argv.builds) ? project.argv.builds : project.argv.builds.split(',')) : Object.keys(project.components).filter(component => component !== 'cache');
	const unknownBuilds = project.builds.filter(component => !Object.hasOwn(project.components, component));
	if (unknownBuilds.length > 0) {
		throw new Error(`Unknown build components: ${unknownBuilds.join(', ')}. Available: ${Object.keys(project.components).join(', ')}`);
	}

	if (!disableCache && !project.builds.includes('cache')) {
		project.builds = ['cache', ...project.builds];
	}

	process.on('unhandledRejection', (reason, promise) => {
		log('error', `Unhandled Promise Rejection: ${reason}`);
		if (!project.argv.watch) { process.exitCode = 1; }
	});

	process.on('uncaughtException', async (error) => {
		log('error', `Uncaught Exception: ${error.message}`);
		log('warn', 'Attempting graceful shutdown');

		// Clean up terminal state
		if (process.stdin.isTTY) {
			try {
				process.stdin.setRawMode(false);
				process.stdin.pause();
				process.stdin.removeAllListeners('data');
			} catch (e) {
				// Ignore errors
			}
		}

		if (process.stdout.isTTY) {
			process.stdout.write('\x1b[?25h');
			process.stdout.write('\x1b[0m');
		}

		await tui.destroy();
		await utils.stopActiveComponents();
		process.exit(1);
	});

	// Quitting through [q], a finished one-shot build or Ctrl+C emits SIGINT without a name. Termination
	// signals get the conventional 128+n exit code. A repeated signal forces an immediate exit, and a
	// hung shutdown is cut off so a supervisor's SIGTERM can never be ignored.
	const signalExitCodes = { SIGHUP: 129, SIGTERM: 143 };
	let isShuttingDown = false;
	const shutdown = async function(signal) {
		if (isShuttingDown) {
			if (signal) { process.exit(process.exitCode || signalExitCodes[signal] || 1); }
			return;
		}
		isShuttingDown = true;
		if (signalExitCodes[signal] && !process.exitCode) {
			process.exitCode = signalExitCodes[signal];
		}
		if (signal) {
			setTimeout(() => process.exit(process.exitCode || 1), 5000).unref();
		}
		await project.components.cache?.flushManifest();
		status.stop();
		if (project.isRunning) {
			await utils.stopActiveComponents();
			project.isRunning = false;
			utils.clearScreen();
		}
		if (project.configWatcher) {
			await project.configWatcher.close();
			project.configWatcher = null;
		}

		if (process.stdin.isTTY) {
			try {
				process.stdin.setRawMode(false);
			} catch (e) {
				// Ignore errors if raw mode is already off
			}
			process.stdin.pause();
			process.stdin.removeAllListeners('data');
		}

		await tui.destroy();

		if (tui.getLogHistory) {
			const logDump = tui.getLogHistory();
			if (logDump && logDump.trim()) {
				log(null, logDump);
			}
		}
		log('info', `Exited sdc-build-wp`);

		if (process.stdout.isTTY) {
			process.stdout.write('\x1b[?25h');
			process.stdout.write('\x1b[0m');
			process.stdout.write('\n');
		}

		process.stdout.write('');
		setTimeout(() => process.exit(process.exitCode || 0), 100);
	};
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
		process.on(signal, shutdown);
	}

	process.on('exit', () => {
		if (process.stdin.isTTY) {
			try {
				process.stdin.setRawMode(false);
			} catch (e) {
				// Ignore errors
			}
		}
		if (process.stdout.isTTY) {
			process.stdout.write('\x1b[?25h');
			process.stdout.write('\x1b[0m');
		}
	});

}

export function keypressListen() {
	if (!process.stdin.isTTY) { return; }

	let isHandlingCommand = false;

	const handler = async (input, key) => {
		if (key.ctrl && input === 'c') {
			process.emit('SIGINT');
			return;
		}
		if (isHandlingCommand || key.ctrl || key.meta || key.shift || key.super || key.hyper) { return; }
		isHandlingCommand = true;
		try {
			switch (key.return ? '\r' : input) {
			case '\r': // [Enter]/[Return]
				if (tui.isInitialized && !tui.isMouseEnabled) {
					tui.enableMouseCapture();
					break;
				}
				log(null, '');
				break;
			case '\u0003': // [Ctrl]+C
			case 'q':
				process.emit('SIGINT');
				return;
			case 'p':
				utils.clearScreen();
				if (project.isRunning) {
					project.isRunning = false;
					log('warn', 'Paused build process');
					tui.setPaused(true);
					status.setPaused(true);
				} else {
					log('success', 'Resumed build process');
					tui.setPaused(false);
					// Saves and config edits made while paused were skipped, so build everything again.
					await loadConfig({ reload: true });
					await restartBuild();
				}
				break;
			case 'c':
				log('info', 'Restarted build process');
				await restartBuild(true);
				break;
			case 'r':
				log('info', 'Restarted build process');
				await restartBuild();
				break;
			case 'n': // New menu
				await handleCreateNew();
				break;
			case 'i':
				tui.showInfo();
				break;
			}
		} finally {
			isHandlingCommand = false;
		}
	};

	tui.commandHandler = handler;
}

async function handleCreateNew() {
	if (!project.isRunning) {
		log('warn', 'Build process paused. Press [p] to resume if needed. Continuing creation.');
	}


	const creation = await tui.showCreation();
	if (!creation) { return; }
	const { type, name } = creation;
	try {
		await validateCreation(project.path, type, name);
	} catch (error) {
		log('error', error.message);
		return;
	}

	try {
		const destination = await createComponent(project.path, type, name);
		log('success', `Created ${type.toLowerCase()} at ${destination}`);
		const created = `${project.path}/${destination}`;
		const { blocks, php } = project.components;
		if (type === 'Block' && blocks && !blocks.watcher) {
			blocks.addBlock(created);
		} else if (type === 'Pattern' && php?.watcher) {
			php.watcher.add(created);
		} else if (type === 'Pattern' && php?.globs && !php.globs.includes(created)) {
			php.globs.push(created);
		}
	} catch (error) {
		log(null, error);
		log('error', `Failed to create ${type.toLowerCase()}`);
	}
}

export async function convertPackageToConfig() {
	if (!project.package.sdc) { return; }
	const config = `${path.basename(project.sdcDir)}/${project.configFileName}`;
	try {
		await fs.mkdir(project.sdcDir, { recursive: true });
		await fs.writeFile(configPath, JSON.stringify(project.package.sdc, null, '\t'), { flag: 'wx' });
		log('success', `Converted package.json sdc to ${config}`);
		delete project.package.sdc;
		await fs.writeFile(path.join(project.path, 'package.json'), JSON.stringify(project.package, null, '\t'));
		log('success', 'Updated package.json to remove sdc');
	} catch (error) {
		if (error.code === 'EEXIST') {
			log('warn', `Ignoring package.json sdc because ${config} exists`);
			return;
		}
		log('error', `Failed to convert package.json sdc to ${config}: ${error.message}`);
		process.exit(1);
	}
}

// On startup an unusable config is fatal; on a live reload the previous config stays in effect.
export async function loadConfig({ reload = false } = {}) {
	const abort = () => {
		if (!reload) { process.exit(1); }
		log('warn', 'Keeping the previous configuration');
		return false;
	};
	let rawConfig;
	try {
		rawConfig = JSON.parse(await fs.readFile(configPath, 'utf-8'));
	} catch (error) {
		if (error.code !== 'ENOENT') {
			log(null, error);
			log('error', `Failed to load config: ${error.message}`);
			return abort();
		}
		rawConfig = project.package.sdc;
		if (!rawConfig) { log('warn', 'No config file found, using defaults'); }
	}
	if (rawConfig && !validateConfig(rawConfig)) {
		log('error', 'Configuration validation failed');
		return abort();
	}
	project.config = mergeWithDefaults(rawConfig || {});
	project.entries = project.config.entries || {};
	applyPaths(project.config);
	return true;
}

export function setupConfigWatcher() {
	if (!project.argv?.watch || project.configWatcher) { return; }
	const configWatcher = chokidar.watch(configPath, {
		ignoreInitial: true,
		persistent: true
	});
	configWatcher.on('change', async () => {
		if (!project.isRunning) { return; }
		if (await loadConfig({ reload: true }) === false) { return; }
		await restartBuild();
	});
	configWatcher.on('error', (error) => {
		log(null, error);
		log('warn', `Config file watcher error`);
	});
	project.configWatcher = configWatcher;
}

export default project;
