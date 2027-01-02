import assert from 'node:assert/strict';
import { test } from 'node:test';
import project from '../lib/project.js';
import { validateConfig, getDefaultConfig, mergeWithDefaults } from '../lib/config-validator.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test('config accepts defaults and typed overrides without mutating defaults', () => {
	assert.ok(project);
	assert.equal(validateConfig({}), true);
	assert.equal(validateConfig({
		imagesPath: '_src/images',
		errorLogPath: 'debug.log',
		entries: { main: ['/main.js'] },
		buildConcurrency: { total: 2, scripts: 1 },
		php: { enabled: false }
	}), true);
	const defaults = getDefaultConfig();
	const merged = mergeWithDefaults({ php: { enabled: false }, errorLogPath: 'custom.log' });
	assert.deepEqual(merged.errorLogPaths, ['custom.log']);
	assert.equal(merged.php.enabled, false);
	assert.equal(defaults.php.enabled, true);
	assert.deepEqual(mergeWithDefaults({}).errorLogPaths, defaults.errorLogPaths);
	assert.deepEqual(mergeWithDefaults({ errorLogPath: null }).errorLogPaths, defaults.errorLogPaths);
	assert.equal(validateConfig({ formatOnly: { style: true, scripts: false } }), true);
	assert.deepEqual(mergeWithDefaults({ formatOnly: { style: true } }).formatOnly, { style: true, scripts: false });
	assert.deepEqual(defaults.formatOnly, { style: false, scripts: false });
});

for (const [name, config] of [
	['image path', { imagesPath: 42 }],
	['error log path', { errorLogPath: [] }],
	['entries', { entries: [] }],
	['concurrency', { buildConcurrency: { total: 'two' } }],
	['PHP enabled', { php: { enabled: 'yes' } }],
	['format-only object', { formatOnly: true }],
	['format-only array', { formatOnly: [] }],
	['format-only style', { formatOnly: { style: 'yes' } }],
	['format-only scripts', { formatOnly: { scripts: 1 } }]
]) {
	test(`config rejects invalid ${name} and reports the error`, t => {
		const output = [];
		t.mock.method(console, 'log', value => output.push(String(value)));
		t.mock.method(console, 'error', value => output.push(String(value)));
		assert.equal(validateConfig(config), false);
		assert.match(output.join('\n'), /expected .* got/);
		assert.match(output.join('\n'), /Configuration validation failed/);
	});
}

test('unknown nested config keys are rejected', t => {
	const output = [];
	t.mock.method(console, 'error', value => output.push(String(value)));
	assert.equal(validateConfig({ php: { futureOption: true } }), false);
	assert.match(output.join('\n'), /php\/futureOption/);
});

test('schema validates all supported configuration fields and rejects malformed values', t => {
	t.mock.method(console, 'error', () => {});
	assert.equal(validateConfig({
		$schema: '../../node_modules/sdc-build-wp/config.schema.json',
		paths: { src: { src: 'src', fonts: 'fonts' }, dist: 'build' },
		fontsPath: 'assets/fonts', styleGlobPath: ['src/**/*.scss'],
		sassGlobPath: '**/*.scss', scriptsGlobPath: '**/*.js',
		phpGlobPath: ['**/*.php'], htmlGlobPath: '**/*.html', port: 3001,
		browsersync: { localProxyURL: 'https://example.loc', location: 'end', open: false, tunnel: false, watchEvents: ['change'] }
	}), true);
	for (const config of [null, [], { typo: true }, { paths: { typo: 'src' } },
		{ buildConcurrency: { total: 0 } }, { buildConcurrency: { total: -1 } },
		{ buildConcurrency: { total: 1.5 } }, { entries: { main: 'main.js' } },
		{ entries: { main: [42] } }, { php: null }, { port: 65536 },
		{ browsersync: { localProxyURL: 'example.loc' } }]) {
		assert.equal(validateConfig(config), false, JSON.stringify(config));
	}
});

test('custom version and help options do not trigger the yargs reserved-word warning', async () => {
	const cli = new URL('../index.js', import.meta.url).pathname;
	for (const option of ['--version', '-v', '--help']) {
		const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, option], {
			cwd: project.path,
			timeout: 15000,
			env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
		});
		assert.doesNotMatch(stderr, /reserved word|yargs\.version/);
		if (option === '--help') {
			assert.match(stdout, /SDC Build WP/);
		} else {
			assert.ok(stdout.split(/\r?\n/).includes(project.version), stdout);
		}
	}
});

test('entries that would overwrite each other are rejected', () => {
	assert.equal(validateConfig({ entries: { 'style/main': ['/a/main.scss', '/a/other.scss'] } }), false);
	assert.equal(validateConfig({ entries: { one: ['/a/view.js'], two: ['/b/view.ts'] } }), false);
	assert.equal(validateConfig({ entries: { main: ['/a/main.scss', '/a/main.js'], again: ['a/main.js'] } }), true);
});
