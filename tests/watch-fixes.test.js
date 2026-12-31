import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTheme, writeConfig, run, startWatch } from './helpers/index.js';

const modules = fileURLToPath(new URL('../node_modules', import.meta.url));

async function write(root, file, content) {
	const target = path.join(root, file);
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.writeFile(target, content);
}

const read = (root, file) => fs.readFile(path.join(root, file), 'utf8').catch(() => '');

async function waitForContent(session, root, file, pattern) {
	const deadline = Date.now() + 20000;
	while (!pattern.test(await read(root, file))) {
		assert.ok(Date.now() < deadline, session.getOutput());
		await new Promise(resolve => setTimeout(resolve, 50));
	}
}

for (const flags of [[], ['--no-cache']]) {
	test(`watch mode rebuilds blocks once per save ${flags.join(' ') || 'with the cache'}`, { timeout: 60000 }, async t => {
		const root = await makeTheme(t);
		// Blocks resolve their packages from the project. A local checkout may already have copied a link.
		await fs.symlink(modules, path.join(root, 'node_modules')).catch(error => { if (error.code !== 'EEXIST') { throw error; } });
		await write(root, '_src/scripts/shared.js', 'export const label = \'first\';\n');
		await write(root, 'blocks/shared/src/block.json', JSON.stringify({ apiVersion: 3, name: 'fixture/shared', title: 'Shared', editorScript: 'file:./index.js' }));
		await write(root, 'blocks/shared/src/index.js', 'import { label } from \'../../../_src/scripts/shared.js\';\nconsole.log(label);\n');
		const session = await startWatch(t, root, ['--builds=scripts,blocks', '--skip-validation', ...flags]);
		const builds = () => session.count('Built /blocks/shared');
		const initial = builds();

		await write(root, '_src/scripts/shared.js', 'export const label = \'second\';\n');
		await waitForContent(session, root, 'blocks/shared/build/index.js', /second/);
		await new Promise(resolve => setTimeout(resolve, 1500));
		assert.equal(builds(), initial + 1, session.getOutput());

		await write(root, 'blocks/shared/src/index.js', 'console.log(\'direct\');\n');
		await waitForContent(session, root, 'blocks/shared/build/index.js', /direct/);
		assert.doesNotMatch(session.getOutput(), /Failed to process/);
	});
}

test('watch mode leaves PHP and HTML in nested dependency folders alone', { timeout: 30000 }, async t => {
	const root = await makeTheme(t);
	await writeConfig(root, {});
	const php = '<?php\n$a = array(1);\n';
	const html = '<div><p>x</p></div>\n';
	await write(root, 'inc/vendor/package/file.php', php);
	await write(root, 'inc/node_modules/package/file.html', html);
	await write(root, 'inc/own.php', php);
	const session = await startWatch(t, root, ['--builds=php,html', '--skip-validation']);
	await write(root, 'inc/vendor/package/file.php', php);
	await write(root, 'inc/node_modules/package/file.html', html);
	await write(root, 'inc/own.php', php);
	await session.waitFor('Linted \\(fix\\) /inc/own.php');
	assert.equal(await read(root, 'inc/vendor/package/file.php'), php);
	assert.equal(await read(root, 'inc/node_modules/package/file.html'), html);
});

for (const src of ['_src', 'assets']) {
	test(`theme.json tokens are written under ${src} without an existing partials folder`, async t => {
		const root = await makeTheme(t);
		await writeConfig(root, { paths: { src: { src } } });
		await fs.rm(path.join(root, '_src'), { recursive: true, force: true });
		await write(root, `${src}/style/main.scss`, 'a {\n\tinline-size: 1px;\n}\n');
		const { code, output } = await run(root, ['--builds=style', '--skip-validation']);
		assert.equal(code, 0, output);
		assert.match(await read(root, `${src}/style/partials/_theme.scss`), /\$brand/);
	});
}

test('TypeScript and JSX files are linted and fixed', async t => {
	const root = await makeTheme(t);
	await writeConfig(root, {});
	await write(root, '_src/scripts/typed.ts', 'interface Item { id: number }\nconst item: Item = { id: 1 }\nconsole.log(<Item>item);\n');
	await write(root, '_src/scripts/view.tsx', 'const View = (props: { title: string }) => <h1>{props.title}</h1>\nconsole.log(View);\n');
	await write(root, '_src/scripts/plain.jsx', 'var title = "x"\nconsole.log(<h1>{title}</h1>);\n');
	const { code, output } = await run(root, ['--builds=scripts', '--skip-validation']);
	assert.equal(code, 0, output);
	assert.doesNotMatch(output, /File ignored|Parsing error/);
	assert.match(await read(root, '_src/scripts/typed.ts'), /id: 1 };/);
	assert.match(await read(root, '_src/scripts/view.tsx'), /<\/h1>;/);
	assert.match(await read(root, '_src/scripts/plain.jsx'), /let title = 'x';/);
});

test('check reads legacy settings without migrating them', async t => {
	const root = await makeTheme(t);
	await fs.rm(path.join(root, '.sdc-build-wp'), { recursive: true, force: true });
	const manifest = '{ "name": "legacy", "sdc": { "php": { "enabled": false } } }';
	await write(root, 'package.json', manifest);
	const { code, output } = await run(root, ['check', '--builds=php', '--skip-validation']);
	assert.equal(code, 0, output);
	assert.equal(await read(root, 'package.json'), manifest);
	assert.equal(await read(root, '.sdc-build-wp/config.json'), '');
});

test('legacy settings never replace an existing configuration', async t => {
	const root = await makeTheme(t);
	const manifest = '{ "name": "legacy", "sdc": { "port": 4000 } }';
	await write(root, 'package.json', manifest);
	await writeConfig(root, { port: 5000 });
	const { code, output } = await run(root, ['--builds=fonts', '--skip-validation']);
	assert.equal(code, 0, output);
	assert.match(output, /Ignoring package.json sdc/);
	assert.equal(await read(root, 'package.json'), manifest);
	assert.equal(await read(root, '.sdc-build-wp/config.json'), '{"port":5000}');
});
