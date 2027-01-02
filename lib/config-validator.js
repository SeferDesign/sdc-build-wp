import path from 'node:path';
import Ajv from 'ajv';
import configSchema from '../config.schema.json' with { type: 'json' };
import log from './logging.js';

const validate = new Ajv({ allErrors: true }).compile(configSchema);

// Styles are written under the entry name and scripts under the file name, so two files can land on one output.
function findEntryCollisions({ entries = {}, formatOnly = {} }) {
	const sources = new Map();
	for (const [name, files] of Object.entries(entries)) {
		for (const file of files) {
			const { name: basename, ext } = path.posix.parse(file);
			let output = null;
			if (ext === '.scss' && !formatOnly.style) {
				output = `${path.posix.normalize(name)}.min.css`;
			} else if (['.js', '.jsx', '.ts', '.tsx'].includes(ext) && !formatOnly.scripts) {
				output = `${basename}.min.js`;
			}
			if (!output) { continue; }
			sources.set(output, (sources.get(output) || new Set()).add(path.posix.join('/', file)));
		}
	}
	return [...sources].filter(([, files]) => files.size > 1).map(([output, files]) => ({ output, files: [...files] }));
}

function validateConfig(config) {
	if (validate(config)) {
		const collisions = findEntryCollisions(config);
		for (const { output, files } of collisions) {
			log('error', `Configuration error at '/entries': ${files.join(' and ')} would both build ${output}`);
		}
		return collisions.length === 0;
	}
	for (const error of validate.errors) {
		const location = `${error.instancePath || '/'}${error.params.additionalProperty ? `/${error.params.additionalProperty}` : ''}`;
		log('error', `Configuration error at '${location}': expected ${error.message}, got invalid value`);
	}
	log('error', 'Configuration validation failed');
	return false;
}

function getDefaultConfig() {
	const errorLogPaths = [
		'../../../../../logs/php/error.log',
		'../../debug.log'
	];

	return {
		errorLogPath: errorLogPaths[0], // default Local by Flywheel error log path
		errorLogPaths,
		formatOnly: { style: false, scripts: false },
		php: {
			enabled: true
		},
		validation: {
			enabled: true,
			failOn: 'error'
		}
	};
}

function mergeWithDefaults(userConfig) {
	const defaults = getDefaultConfig();
	const hasSpecificErrorLogPath = userConfig.errorLogPath !== undefined && userConfig.errorLogPath !== null;

	return {
		...defaults,
		...userConfig,
		errorLogPath: hasSpecificErrorLogPath ? userConfig.errorLogPath : defaults.errorLogPath,
		errorLogPaths: hasSpecificErrorLogPath ? [userConfig.errorLogPath] : defaults.errorLogPaths,
		formatOnly: { ...defaults.formatOnly, ...userConfig.formatOnly },
		php: { ...defaults.php, ...userConfig.php },
		validation: { ...defaults.validation, ...userConfig.validation }
	};
}

export { validateConfig, getDefaultConfig, mergeWithDefaults };
