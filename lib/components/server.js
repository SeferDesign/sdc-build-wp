import BaseComponent from './base.js';
import path from 'path';
import { fileURLToPath } from 'url';
import { readFile } from 'fs/promises';
import { globSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { styleText } from 'node:util';
import tui from '../tui.js';

// browser-sync is loaded on first use so one-shot builds start quickly.
const require = createRequire(import.meta.url);

export default class ServerComponent extends BaseComponent {

	constructor() {
		super();
		this.description = `Run a dev proxy server for live reloading`;
		this.usedOptions = {};
		this.watchedFiles = [];
		this.outputHashes = new Map();
		this.markupTimer = null;
		// Watched paths are project-relative, so ignore patterns must be too.
		this.ignoredFiles = [
			`**/${this.project.sdcDirName}/${this.project.cacheDirName}/**`,
			`node_modules/**`,
			`vendor/**/*`,
			`**/*.map`,
			// Only versions block assets; a real JS or CSS change rewrites those files too.
			`blocks/*/build/**/*.asset.php`
		];
	}

	get server() {
		this.instance ??= require('browser-sync').create('SDC WP Build Server');
		return this.instance;
	}

	set server(instance) {
		this.instance = instance;
	}

	// On unless a project turns it off.
	get hotMarkup() {
		return this.project.config.browsersync?.hotMarkup !== false;
	}

	async init() {
		this.watchedFiles = [
			`${this.project.paths.dist}/**/*`,
			`blocks/*/build/**/*`,
			`**/*.html`,
			`**/*.json`
		];
		if (!this.project.config.php.enabled) {
			this.watchedFiles.push(`**/*.php`);
		}
		const libDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
		const scripts = ['page-script.js', ...(this.hotMarkup ? ['hot-markup.js'] : [])];
		this.project.pageScript = (await Promise.all(scripts.map(script => readFile(path.join(libDirectory, script), 'utf8')))).join('\n');
	}

	isBuildOutput(file) {
		return [`${this.project.paths.dist}/**`, 'blocks/*/build/**'].some(pattern => path.matchesGlob(file, pattern));
	}

	// Builds often rewrite a file with the same content, which is no reason to update the browser.
	isUnchangedOutput(file) {
		if (!this.isBuildOutput(file)) { return false; }
		let hash;
		try {
			const absolute = path.resolve(this.project.path, file);
			if (!statSync(absolute).isFile()) { return false; }
			hash = createHash('sha1').update(readFileSync(absolute)).digest('hex');
		} catch {
			return false;
		}
		const unchanged = this.outputHashes.get(file) === hash;
		this.outputHashes.set(file, hash);
		return unchanged;
	}

	recordOutputs() {
		this.outputHashes.clear();
		for (const file of globSync([`${this.project.paths.dist}/**/*`, 'blocks/*/build/**/*'], { cwd: this.project.path })) {
			this.isUnchangedOutput(file);
		}
	}

	// PHP or HTML changed: patch the page, or reload it when hotMarkup is off.
	markupChanged() {
		if (!this.hotMarkup) {
			this.server.reload();
			return;
		}
		clearTimeout(this.markupTimer);
		this.markupTimer = setTimeout(() => this.server.sockets?.emit('sdc:markup'), 100);
	}

	serve(watch = false) {

		let thisProject = this.project;
		let bsOptions = {
			logPrefix: '',
			logFileChanges: false,
			logLevel: 'silent',
			port: this.project.config.port || 3000,
			proxy: this.project.config.browsersync?.localProxyURL,
			files: watch ? this.watchedFiles : [],
			watchOptions: {
				cwd: this.project.path,
				ignored: this.ignoredFiles,
				ignoreInitial: true
			},
			reloadDelay: 0,
			reloadDebounce: 100,
			reloadOnRestart: true,
			watchEvents: this.project.config.browsersync?.watchEvents || ['add', 'change', 'unlink', 'addDir', 'unlinkDir'],
			open: this.project.config.browsersync?.open || false,
			https: (process.env.SSL_KEY_PATH && process.env.SSL_CRT_PATH ? {
				key: process.env.SSL_KEY_PATH,
				cert: process.env.SSL_CRT_PATH
			} : false),
			ui: false,
			tunnel: this.project.config.browsersync?.tunnel,
			notify: {
				styles: {
					pointerEvents: 'none',
					userSelect: 'none',
					opacity: '0.5',
					top: 'auto',
					bottom: '0',
					borderRadius: '5px 0px 0px'
				}
			},
			snippetOptions: {
				rule: {
					match: thisProject.config.browsersync?.location == 'end' ? /<\/body>/ : /<body[^>]*>/,
					fn: function (snippet, match) {
						const proxyURL = new URL(thisProject.config.browsersync?.localProxyURL || '');
						const rawDomain = proxyURL.host || 'localhost';
						const tmpPrefix = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
						const rawDomainWithPreSuf = `${tmpPrefix}${rawDomain}`;
						const exposeProxyScript = `<script>window.localProxyURLWithPreSuf = '${rawDomainWithPreSuf}';window.localProxyURL = window.localProxyURLWithPreSuf.replace('${tmpPrefix}', '');<\/script>`;
						const customScript = `<script async>${thisProject.pageScript}</script>`;
						const allScripts = snippet + exposeProxyScript + customScript;
						return thisProject.config.browsersync?.location == 'end' ? allScripts + match : match + allScripts;
					}
				}
			}
    };

		this.server.init(bsOptions, (err, bs) => {
			if (err || !bs) {
				this.log('error', `Failed to start BrowserSync server: ${err?.message || 'no instance returned'}`);
				this.log('warn', 'Continuing without live reload server');
				return;
			}
			this.usedOptions = bs.options.toJS();
			try {
				this.setupSocketHandlers(this);
			} catch (setupError) {
				this.log('error', `Failed to setup socket handlers: ${setupError.message}`);
			}
		});
	}

	setupSocketHandlers(serverComponent) {
		this.server.sockets.on('connection', (socket) => {
			socket.on('sdc:redirectAdminFromPort', (data) => {
				this.log('info', `Port redirecting (${data.port}) from ${data.from} to ${data.to}`);
			});
		});
	}

	logURLs() {
		if (!this.usedOptions.urls) { return; }
		let localURL = this.usedOptions.urls.local;
		if (this.usedOptions.proxy) {
			localURL = localURL.replace('localhost', this.usedOptions.proxy.url.hostname);
		}

		if (tui.isInitialized) {
			tui.setURLs(localURL, this.usedOptions.urls.external || '');
		} else {
			this.log('info', `Local server:    ${styleText('green', localURL)} (${this.usedOptions.urls.local})`);
			if (this.usedOptions.urls.external) {
				this.log('info', `External server: ${styleText('green', this.usedOptions.urls.external)}`);
			}
		}
	}

	async watch() {
		try {
			this.recordOutputs();
			this.server.watch(this.watchedFiles, {
				ignored: this.ignoredFiles,
				ignoreInitial: true
			}, (event, file) => {
				if (!this.project.isRunning) { return; }
				try {
					if (['add', 'addDir', 'change'].includes(event)) {
						if (this.isUnchangedOutput(file)) { return; }
						if (/\.(php|html)$/.test(file)) {
							this.markupChanged();
							return;
						}
						this.server.reload(file);
						if (file.split('.').pop() == 'css') {
							this.server.notify('Style updated', 500);
							return;
						}
					} else if (['unlink', 'unlinkDir'].includes(event)) {
						this.outputHashes.delete(file);
						this.server.reload();
					}
					this.server.notify('Reloading...', 10000);
				} catch (reloadError) {
					this.log('warn', `Failed to reload ${file}: ${reloadError.message}`);
				}
			});
		} catch (watchError) {
			this.log('error', `Failed to start file watcher: ${watchError.message}`);
			throw watchError;
		}
	}

}
