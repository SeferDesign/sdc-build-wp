// based heavily on Nick Salloum's 'node-pretty-log'
// https://github.com/callmenick/node-pretty-log
import { styleText } from 'node:util';
import { default as project } from './project.js';
import tui from './tui.js';
import status from './status.js';

function getTime() {
	return new Date().toLocaleTimeString('en-US');
}

function writeLog(component, type, ...messages) {
	let icon, time = null;
	let prefix = '';

	switch (type) {
		case 'success':
			icon = styleText('green', '✔');
			time = styleText('gray', getTime());
			break;
		case 'error':
			project.buildErrors?.push({ component, message: messages.join(' ') });
			// PHP runtime errors from the log tail are not build failures.
			if (component !== 'errors') { status.error(component, messages.join(' ')); }
			icon = styleText('red', '✖');
			time = styleText(['bgRed', 'gray'], getTime());
			if (project.builds.includes('server') && project.isRunning) {
				project.components.server.server?.notify('ERROR', 2500);
			}
			break;
		case 'warn':
			project.buildWarnings?.push({ component, message: messages.join(' ') });
			icon = styleText('yellow', '⚠');
			time = styleText(['bgYellow', 'gray'], getTime());
			break;
		case 'php':
			icon = styleText('blue', 'ℹ');
			time = styleText('gray', getTime());
			prefix = styleText('gray', 'PHP:  ');
			break;
		case 'info':
			icon = styleText('blue', 'ℹ');
			time = styleText(['bgBlue', 'gray'], getTime());
			break;
	}

	let messagesString = messages.join(' ');

	const logMessage = [icon, time, prefix, messagesString].filter(Boolean).join(' ');
	if (tui.isInitialized) {
		if (!type && messagesString.includes('\n')) {
			messagesString.split('\n').forEach(line => {
				if (line.trim()) {
					tui.log(line, component);
				}
			});
			return;
		}
		tui.log(String(logMessage), component);
	} else if (project.argv?.json) {
		console.error(logMessage); // stdout is reserved for the JSON summary
	} else {
		switch (type) {
			case 'error':
				console.error(logMessage);
				break;
			case 'warn':
				console.warn(logMessage);
				break;
			default:
				console.log(logMessage);
		}
	}
}

function log(type, ...messages) {
	writeLog(null, type, ...messages);
}

export function createComponentLogger(component) {
	return (type, ...messages) => writeLog(component, type, ...messages);
}

export default log;
