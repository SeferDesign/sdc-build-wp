import path from 'node:path';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { slugify } from './utils.js';

export function getCreationDestination(type, name) {
	const slug = slugify(name.trim());
	switch (type) {
	case 'Block': return `blocks/${slug}`;
	case 'Pattern': return `patterns/${slug}.php`;
	case 'Style variation': return `styles/${slug}.json`;
	default: throw new Error(`Unknown component type: ${type}`);
	}
}

export async function validateCreation(root, type, name) {
	if (!slugify(name.trim())) {
		throw new Error('Enter a name containing letters or numbers.');
	}
	const destination = getCreationDestination(type, name);
	try {
		await lstat(path.join(root, destination));
	} catch (error) {
		if (error.code === 'ENOENT') {
			return;
		}
		throw new Error(`Cannot check ${destination}: ${error.message}`, { cause: error });
	}
	throw new Error(`${destination} already exists. Choose a different name.`);
}

const readTemplate = file => readFile(new URL(`templates/${file}`, import.meta.url), 'utf8');

const scaffolds = {
	'Block': async ({ slug, name }) => {
		const block = JSON.parse(await readTemplate('block/block.json'));
		block.name = `custom/${slug}`;
		block.title = name;
		return {
			'src/block.json': JSON.stringify(block, null, '\t'),
			'src/index.js': await readTemplate('block/index.js')
		};
	},
	'Pattern': async ({ slug, name }) => ({
		'': (await readTemplate('pattern/pattern.php'))
			.replace(/Title:\s.*$/m, `Title: ${name}`)
			.replace(/Slug:\s.*$/m, `Slug: custom/${slug}`)
	}),
	'Style variation': async ({ slug, name }) => ({
		'': JSON.stringify({ ...JSON.parse(await readTemplate('style/style.json')), title: name, slug }, null, '\t')
	})
};

// Writes the new component from its template, never over an existing file.
// Returns its path relative to the project root.
export async function createComponent(root, type, name) {
	const destination = getCreationDestination(type, name);
	const files = await scaffolds[type]({ slug: slugify(name.trim()), name });
	for (const [file, content] of Object.entries(files)) {
		const target = path.join(root, destination, file);
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, content, { flag: 'wx' });
	}
	return destination;
}
