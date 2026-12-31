import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { makeTheme, run, startWatch, writeConfig } from './helpers/index.js';

const write = async (root, file, content) => {
	await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
	await fs.writeFile(path.join(root, file), content);
};
const read = (root, file) => fs.readFile(path.join(root, file), 'utf8');
const json = async (root, args) => {
	const result = await run(root, [...args, '--json']);
	return { ...result, data: JSON.parse(result.stdout) };
};
const find = (problems, file, rule) => problems.find(entry => entry.file === file && entry.rule === rule);

test('check passes a clean theme without writing build output', async t => {
	const root = await makeTheme(t);
	const { code, data } = await json(root, ['check', '--skip-validation']);
	assert.equal(code, 0, JSON.stringify(data));
	assert.deepEqual(data.problems, []);
	await assert.rejects(fs.access(path.join(root, 'dist')), { code: 'ENOENT' });
});

test('check locates problems in every language without rewriting sources', async t => {
	const root = await makeTheme(t);
	const sources = {
		'_src/style/main.scss': '.a {\n\tcolor: #zzz;\n}\n',
		'_src/scripts/main.js': 'var y = "a";\nimport x from "./missing.js";\n',
		'broken.php': '<?php function (\n',
		'page.html': '<div><p>x</p>\n</div>\n',
		'blocks/fixture/src/index.js': 'const x = <div>;\n'
	};
	for (const [file, content] of Object.entries(sources)) { await write(root, file, content); }

	const { code, data } = await json(root, ['check', '--skip-validation']);
	assert.equal(code, 1);
	assert.equal(data.success, false);
	assert.equal(find(data.problems, '_src/style/main.scss', 'color-no-invalid-hex').line, 2);
	assert.equal(find(data.problems, '_src/scripts/main.js', 'no-var').severity, 'warning');
	assert.match(find(data.problems, '_src/scripts/main.js', 'esbuild').message, /missing\.js/);
	assert.equal(find(data.problems, 'broken.php', 'php-syntax').line, 2);
	assert.equal(find(data.problems, 'page.html', 'prettier').severity, 'warning');
	assert.ok(find(data.problems, 'blocks/fixture/src/index.js', 'esbuild'));
	for (const [file, content] of Object.entries(sources)) { assert.equal(await read(root, file), content, file); }
});

test('check takes files, compiles the entries behind a partial and names what it cannot check', async t => {
	const root = await makeTheme(t);
	const partial = '_src/style/partials/_tokens.scss';
	await write(root, partial, `${await read(root, partial)}.x {\n\twidth: $nope;\n}\n`);
	await write(root, 'broken.php', '<?php function (\n');
	await write(root, 'notes.txt', 'x');

	const { code, data } = await json(root, ['check', '--skip-validation', partial, 'notes.txt']);
	assert.equal(code, 1);
	assert.equal(find(data.problems, partial, 'sass').line !== null, true);
	assert.equal(find(data.problems, 'broken.php', 'php-syntax'), undefined, 'unrequested files are not checked');
	assert.deepEqual(data.unchecked, ['notes.txt']);

	const missing = await run(root, ['check', '--skip-validation', 'gone.js']);
	assert.equal(missing.code, 1);
	assert.match(missing.output, /gone\.js error: File not found/);
});

test('PHP formatting is a warning that only --ci turns into a failure', async t => {
	const root = await makeTheme(t);
	await writeConfig(root, { php: { enabled: true } });
	await write(root, 'messy.php', '<?php\nif(true){\n    echo 1;\n}\n');

	const normal = await json(root, ['check', '--skip-validation', 'messy.php']);
	assert.equal(normal.code, 0, normal.output);
	assert.equal(find(normal.data.problems, 'messy.php', 'php-cs-fixer').severity, 'warning');
	assert.equal((await run(root, ['check', '--ci', '--skip-validation', 'messy.php'])).code, 1);
});

test('--ci fails on broken PHP and unformatted HTML, even with PHP formatting off', async t => {
	for (const [file, content, rule] of [['broken.php', '<?php function (\n', 'php-syntax'], ['page.html', '<div><p>x</p>\n</div>\n', 'prettier']]) {
		const root = await makeTheme(t);
		await write(root, file, content);
		const { code, data } = await json(root, ['--ci', '--skip-validation']);
		assert.equal(code, 1, JSON.stringify(data));
		assert.ok(find(data.problems, file, rule));
		assert.equal(await read(root, file), content);
	}
});

test('a normal build lists the sources it rewrote', async t => {
	const root = await makeTheme(t);
	await write(root, '_src/scripts/main.js', 'var y = "a";\nconsole.log(y);\n');
	const { code, data } = await json(root, ['--builds=scripts', '--skip-validation']);
	assert.equal(code, 0, JSON.stringify(data));
	assert.deepEqual(data.changed, ['_src/scripts/main.js']);
});

test('status reports no result when watch mode is not running', async t => {
	const root = await makeTheme(t);
	const { code, data } = await json(root, ['status', '--wait']);
	assert.equal(code, 2);
	assert.equal(data.state, 'stopped');
});

test('status --wait follows a watch session through a broken save, a fix and shutdown', async t => {
	const root = await makeTheme(t);
	const session = await startWatch(t, root);
	const source = '_src/style/main.scss';
	const original = await read(root, source);
	assert.equal((await run(root, ['status', '--wait'])).code, 0);

	await write(root, source, `${original}.b {\n\tcolor: #zzz;\n}\n`);
	const broken = await json(root, ['status', '--wait']);
	assert.equal(broken.code, 1, broken.output);
	assert.ok(find(broken.data.problems, source, 'color-no-invalid-hex'));

	await write(root, source, original);
	const fixed = await json(root, ['status', '--wait']);
	assert.equal(fixed.code, 0, fixed.output);
	assert.deepEqual(fixed.data.problems, []);

	await write(root, '_src/scripts/main.js', `${await read(root, '_src/scripts/main.js')}var z = 1;\nconsole.log(z);\n`);
	const rewritten = await json(root, ['status', '--wait']);
	assert.ok(rewritten.data.changed.includes('_src/scripts/main.js'), rewritten.output);

	session.child.kill('SIGTERM');
	await session.exited;
	assert.equal((await run(root, ['status'])).code, 2);
	assert.match(await read(root, '.gitignore'), /\.sdc-build-wp\/status\.json/);
});

test('status options are rejected elsewhere', async t => {
	const root = await makeTheme(t);
	const { code, output } = await run(root, ['--wait']);
	assert.equal(code, 1);
	assert.match(output, /can only be used with status/);
});

test('PHP errors logged after a build reach status until the next build', { timeout: 30000 }, async t => {
	const root = await makeTheme(t);
	await writeConfig(root, { errorLogPath: 'debug.log', php: { enabled: false } });
	const source = '_src/style/main.scss';
	await startWatch(t, root, ['--builds=style,errors', '--skip-validation']);
	assert.equal((await run(root, ['status', '--wait'])).code, 0);
	const status = async expected => {
		const deadline = Date.now() + 10000;
		while (true) {
			const result = await json(root, ['status']);
			if (result.data.runtime.length === expected || Date.now() > deadline) { return result; }
			await new Promise(resolve => setTimeout(resolve, 100));
		}
	};

	const log = path.join(root, 'debug.log');
	await new Promise(resolve => setTimeout(resolve, 500));
	await fs.appendFile(log, '[31-Dec-2026 02:00:00 UTC] PHP Warning:  careful\n[31-Dec-2026 02:00:00 UTC] PHP Stack trace:\n');
	const warned = await status(1);
	assert.equal(warned.code, 0, warned.output);
	await fs.appendFile(log, '[31-Dec-2026 02:00:01 UTC] PHP Fatal error:  boom\n');
	const failed = await status(2);
	assert.equal(failed.code, 1, failed.output);
	assert.deepEqual(failed.data.runtime.map(entry => entry.severity), ['warning', 'error']);
	assert.match((await run(root, ['status'])).output, /PHP errors since the last build[\s\S]*boom/);

	await write(root, source, `${await read(root, source)}\n`);
	const rebuilt = await json(root, ['status', '--wait']);
	assert.equal(rebuilt.code, 0, rebuilt.output);
	assert.deepEqual(rebuilt.data.runtime, []);
});

test('check --fix rewrites only the named files', async t => {
	const root = await makeTheme(t);
	await writeConfig(root, { php: { enabled: true } });
	const php = '<?php\nif(true){\n    echo 1;\n}\n';
	await write(root, 'messy.php', php);
	await write(root, 'other.php', php);
	await write(root, 'vendor/pkg/file.php', php);
	await write(root, 'page.html', '<div><p>x</p>\n</div>\n');
	await write(root, '_src/scripts/main.js', 'var y = "a";\nconsole.log(y);\n');
	const { code, data } = await json(root, ['check', '--fix', '--skip-validation', 'messy.php', 'vendor/pkg/file.php', 'page.html', '_src/scripts/main.js']);
	assert.equal(code, 0, JSON.stringify(data));
	assert.deepEqual(data.changed, ['messy.php', 'page.html', '_src/scripts/main.js']);
	assert.equal(find(data.problems, 'messy.php', 'php-cs-fixer'), undefined);
	assert.equal(await read(root, 'other.php'), php);
	assert.equal(await read(root, 'vendor/pkg/file.php'), php);
	assert.match(await read(root, '_src/scripts/main.js'), /let y = 'a';/);
	assert.equal((await run(root, ['check', '--fix'])).code, 1);
});

test('check resolves block imports, including those of a changed shared file', async t => {
	const root = await makeTheme(t);
	await write(root, 'blocks/fixture/src/style.scss', '');
	await write(root, '_src/scripts/shared.js', 'export const label = 1;\n');
	await write(root, 'blocks/fixture/src/index.js', "import { registerBlockType } from '@wordpress/blocks';\nimport './style.scss';\nimport { label } from '../../../_src/scripts/shared.js';\nregisterBlockType('a/b', { title: label });\n");
	const check = files => json(root, ['check', '--builds=blocks', '--skip-validation', ...files]);
	const clean = await check([]);
	assert.equal(clean.code, 0, clean.output);

	await write(root, '_src/scripts/shared.js', 'export const renamed = 1;\n');
	const renamed = await check(['_src/scripts/shared.js']);
	assert.equal(renamed.code, 1, renamed.output);
	assert.match(renamed.data.problems[0].message, /label/);

	await write(root, 'blocks/fixture/src/index.js', "import './missing.js';\nimport '../../../_src/scripts/shared';\n");
	const broken = await check([]);
	assert.equal(broken.code, 1, broken.output);
	assert.match(broken.output, /missing\.js/);
	assert.match(broken.output, /full file name/);
});

test('verify uses watch mode when it is running and check when it is not', { timeout: 30000 }, async t => {
	const root = await makeTheme(t);
	await write(root, 'broken.php', '<?php function (\n');
	const stopped = await json(root, ['verify', '--skip-validation', '_src/style/main.scss']);
	assert.equal(stopped.code, 0, stopped.output);
	assert.equal(stopped.data.source, 'check');
	assert.equal(stopped.data.watch, 'stopped');

	await startWatch(t, root, ['--builds=style', '--skip-validation']);
	const watched = await json(root, ['verify', '--builds=style', '_src/style/main.scss']);
	assert.equal(watched.code, 0, watched.output);
	assert.equal(watched.data.source, 'watch');

	// This watch session does not cover PHP, so verify checks it.
	const partial = await json(root, ['verify', 'broken.php']);
	assert.equal(partial.code, 1, partial.output);
	assert.equal(partial.data.source, 'watch');
	assert.ok(find(partial.data.problems, 'broken.php', 'php-syntax'));
});
