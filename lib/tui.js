import { styleText, stripVTControlCharacters } from 'node:util';
import log from './logging.js';
import { slugify } from './utils.js';
import project from './project.js';
import { getCreationDestination, validateCreation } from './creation.js';
import wrapAnsi from 'wrap-ansi';

// Ink and React only matter in watch mode, so they are loaded when the interface is first needed.
let React, Box, Text, renderInk, useInput, useWindowSize, useBoxMetrics, usePaste, useAnimation, useFocus, useFocusManager, useStdin;

export async function loadInk() {
	if (React) { return; }
	const [react, ink] = await Promise.all([import('react'), import('ink')]);
	React = react.default;
	({ Box, Text, render: renderInk, useInput, useWindowSize, useBoxMetrics, usePaste, useAnimation, useFocus, useFocusManager, useStdin } = ink);
}

const sgrMouseRegex = /(?:\x1b)?\[<(\d+);(\d+);(\d+)([mM])/g;
const headerColumnGap = 2;
// Every render filters and wraps the whole history, so long watch sessions keep only the newest.
export const MAX_LOG_HISTORY = 5000;
const loadingFrames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function getDisplayLogLines(message) {
	// Keep color/style codes, but never let diagnostic output move the terminal cursor.
	const text = message.split(/(\x1b\[[\d;:]*m)/).map((part, index) =>
		index % 2 ? part : stripVTControlCharacters(part).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
	).join('').replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
	const lines = text.split('\n');
	if (lines.length > 1 && lines.at(-1) === '') {
		lines.pop();
	}
	let styles = '';
	return lines.map(line => {
		const styledLine = styles + line;
		for (const [code] of line.matchAll(/\x1b\[[\d;:]*m/g)) {
			styles = code === '\x1b[0m' || code === '\x1b[m' ? '' : styles + code;
		}
		return styles ? styledLine + '\x1b[0m' : styledLine;
	});
}

function LoadingSpinner() {
	const { frame } = useAnimation({ interval: 80 });
	return React.createElement(Text, null, loadingFrames[frame % loadingFrames.length]);
}

function LogPanel({ tui, rows, short }) {
	const panelRef = React.useRef(null);
	const metrics = useBoxMetrics(panelRef);
	const { columns } = useWindowSize();
	tui._logColumns = Math.max(1, Math.floor(metrics.width || columns) - 4);
	const { isFocused } = useFocus({ id: 'logs', autoFocus: true, isActive: !tui.hasPrompt() });
	useInput((input, key) => {
		if (key.eventType === 'release') { return; }
		if (key.upArrow) { tui.scrollLogs(1); }
		if (key.downArrow) { tui.scrollLogs(-1); }
		if (key.pageUp) { tui.scrollLogs(rows); }
		if (key.pageDown) { tui.scrollLogs(-rows); }
	}, { isActive: isFocused && !tui.hasPrompt() });
	const lines = tui.getVisibleLogEntries(rows);
	return React.createElement(
		Box,
		{ ref: panelRef, borderStyle: 'round', borderTop: !short, borderColor: isFocused ? 'cyan' : 'blue', paddingX: 1, flexDirection: 'column', flexGrow: 1, flexBasis: 0, minWidth: 0, minHeight: 0, overflow: 'hidden' },
		lines.map((line, index) => React.createElement(Text, { key: `log-${index}`, wrap: 'wrap' }, line.message))
	);
}

function FilterPanel({ tui, compact, rows }) {
	const { isFocused } = useFocus({ id: 'filter', isActive: !tui.hasPrompt() });
	const choices = [null, ...tui.components];
	const selectedIndex = Math.max(0, choices.indexOf(tui.selectedComponent));
	const visibleCount = Math.max(1, rows);
	const startIndex = Math.max(0, Math.min(selectedIndex - visibleCount + 1, choices.length - visibleCount));
	const visibleChoices = choices.slice(startIndex, startIndex + visibleCount);
	useInput((input, key) => {
		if (key.eventType === 'release') { return; }
		if (key.upArrow || key.leftArrow) {
			tui.selectComponent(choices[(selectedIndex - 1 + choices.length) % choices.length]);
		}
		if (key.downArrow || key.rightArrow) {
			tui.selectComponent(choices[(selectedIndex + 1) % choices.length]);
		}
		if (key.escape) { tui.selectComponent(null); }
	}, { isActive: isFocused && !tui.hasPrompt() });
	return React.createElement(
		Box,
		{ borderStyle: 'round', borderColor: isFocused ? 'cyan' : 'blue', paddingX: 1, flexDirection: 'column', width: compact ? undefined : 20, height: compact ? 4 : undefined, flexShrink: 0, overflow: 'hidden' },
		React.createElement(Text, { bold: isFocused, wrap: 'truncate-end' }, 'Filter'),
		compact
			? React.createElement(Text, { wrap: 'truncate-end' }, `< ${tui.selectedComponent || 'All'} >`)
			: visibleChoices.map(component => React.createElement(Text, { key: component || 'all', color: component === tui.selectedComponent ? 'cyan' : undefined, wrap: 'truncate-end' }, `${component === tui.selectedComponent ? '>' : ' '} ${component || 'All'}`))
	);
}

function PromptPanel({ tui }) {
	const { isFocused } = useFocus({ id: 'prompt', isActive: tui.hasPrompt() && tui._activePrompt.type !== 'creation' });
	useInput((input, key) => {
		if (key.eventType !== 'release' && !(key.ctrl && input === 'c')) {
			tui.handlePromptInput(input, key);
		}
	}, { isActive: isFocused && tui.hasPrompt() && tui._activePrompt.type !== 'creation' });
	usePaste(text => tui.handlePaste(text), { isActive: isFocused && tui.hasPrompt() });
	if (tui._activePrompt?.type === 'creation') {
		return React.createElement(CreationPanel, { tui });
	}
	return tui.hasPrompt() ? React.createElement(
		Box,
		{ borderStyle: 'round', borderColor: isFocused ? 'cyan' : 'blue', paddingX: 1, marginTop: 1, flexDirection: 'column' },
		tui.getPromptRenderLines().map((line, index) => React.createElement(Text, { key: `prompt-${index}` }, line))
	) : null;
}

function CreationField({ id, children, onInput, onPaste }) {
	const { isFocused } = useFocus({ id });
	useInput((input, key) => {
		if (key.eventType !== 'release' && !key.tab && !key.escape && !(key.ctrl && input === 'c')) {
			onInput(input, key);
		}
	}, { isActive: isFocused });
	usePaste(text => onPaste?.(text), { isActive: isFocused });
	return React.createElement(
		Box,
		{ borderStyle: 'round', borderColor: isFocused ? 'cyan' : 'blue', paddingX: 1 },
		React.createElement(Text, { wrap: 'truncate-end' }, children)
	);
}

function CreationPanel({ tui }) {
	const types = ['Block', 'Pattern', 'Style variation'];
	const [typeIndex, setTypeIndex] = React.useState(0);
	const [name, setName] = React.useState('');
	const [error, setError] = React.useState('');
	const [isValidating, setValidating] = React.useState(false);
	const validating = React.useRef(false);
	const { focus } = useFocusManager();
	const prompt = tui._activePrompt;
	const finish = result => {
		const resolve = tui._activePrompt.resolve;
		tui.setPrompt(null);
		resolve(result);
	};
	const submit = async () => {
		if (validating.current) { return; }
		validating.current = true;
		setValidating(true);
		const trimmedName = name.trim();
		try {
			await validateCreation(project.path, types[typeIndex], trimmedName);
			if (tui._activePrompt === prompt) {
				finish({ type: types[typeIndex], name: trimmedName });
			}
		} catch (validationError) {
			if (tui._activePrompt === prompt) {
				setError(validationError.message);
				focus('creation-name');
			}
		} finally {
			validating.current = false;
			if (tui._activePrompt === prompt) { setValidating(false); }
		}
	};
	useInput((input, key) => {
		if (key.escape && key.eventType !== 'release') { finish(null); }
	});
	return React.createElement(
		Box,
		{ borderStyle: 'round', borderColor: 'cyan', paddingX: 1, marginTop: 1, flexDirection: 'column' },
		React.createElement(Text, { bold: true }, 'New component'),
		React.createElement(CreationField, {
			id: 'creation-type',
			onInput: (input, key) => {
				if (validating.current) { return; }
				if (key.upArrow || key.leftArrow) { setTypeIndex(index => (index + types.length - 1) % types.length); }
				if (key.downArrow || key.rightArrow) { setTypeIndex(index => (index + 1) % types.length); }
				setError('');
				if (key.return) { focus('creation-name'); }
			}
		}, `Type: < ${types[typeIndex]} >`),
		React.createElement(CreationField, {
			id: 'creation-name',
			onPaste: text => { if (!validating.current) { setName(value => value + sanitizePastedName(text)); setError(''); } },
			onInput: (input, key) => {
				if (validating.current) { return; }
				if (key.return) { submit(); }
				else if (key.backspace || key.delete) { setName(value => Array.from(value).slice(0, -1).join('')); setError(''); }
				else if (!key.ctrl && !key.meta && !key.super && !key.hyper && input) { setName(value => value + input); setError(''); }
			}
		}, `Name: ${name}`),
		React.createElement(Text, { color: 'gray', wrap: 'truncate-end' }, `Slug: ${slugify(name.trim()) || '(enter a name)'}`),
		React.createElement(Text, { color: 'gray', wrap: 'truncate-end' }, `Destination: ${slugify(name.trim()) ? getCreationDestination(types[typeIndex], name) : '(enter a name)'}`),
		React.createElement(Box, null,
			React.createElement(CreationField, { id: 'creation-submit', onInput: (input, key) => { if (key.return) { submit(); } } }, 'Create'),
			React.createElement(CreationField, { id: 'creation-cancel', onInput: (input, key) => { if (key.return) { finish(null); } } }, 'Cancel')
		),
		isValidating ? React.createElement(Text, { color: 'gray' }, 'Checking destination...') : null,
		error ? React.createElement(Text, { color: 'red' }, error) : null,
		React.createElement(Text, { color: 'gray' }, 'Tab: fields | Arrows: type | Enter: confirm | Esc: cancel')
	);
}

function sanitizePastedName(text) {
	return text.replace(/\r\n|[\r\n\t]/g, ' ').replace(/[\x00-\x1f\x7f-\x9f]/g, '');
}

export function TUIRoot({ tui }) {
	const { rows: terminalRows, columns: terminalColumns } = useWindowSize();
	const headerRef = React.useRef(null);
	const promptRef = React.useRef(null);
	const headerMetrics = useBoxMetrics(headerRef);
	const promptMetrics = useBoxMetrics(promptRef);
	const header = tui.getHeaderLayout();
	const isInitialLoading = tui.isInitialLoading();
	const [isFilterVisible, setFilterVisible] = React.useState(false);
	const compact = terminalColumns < 90;
	const short = terminalRows < 16 || compact;
	const availableLogRows = Math.max(0, Math.floor(terminalRows - headerMetrics.height - promptMetrics.height - (short ? 1 : 2) - (compact && isFilterVisible ? 4 : 0)));
	const { focus, activeId } = useFocusManager();
	const previousPanel = React.useRef('logs');
	const hadPrompt = React.useRef(false);
	const { stdin } = useStdin();
	const hasPrompt = tui.hasPrompt();
	if (!hadPrompt.current && (activeId === 'logs' || activeId === 'filter')) {
		previousPanel.current = activeId;
	}
	hadPrompt.current = hasPrompt;
	const promptType = tui._activePrompt?.type;
	React.useEffect(() => {
		if (promptType === 'search') {
			previousPanel.current = 'logs';
		}
		focus(hasPrompt ? (promptType === 'creation' ? 'creation-type' : 'prompt') : (previousPanel.current === 'filter' && isFilterVisible ? 'filter' : 'logs'));
	}, [hasPrompt, promptType, focus]);
	React.useEffect(() => {
		focus(isFilterVisible ? 'filter' : 'logs');
	}, [isFilterVisible, focus]);
	React.useEffect(() => {
		let pendingMouseInput = '';
		const handleStdinData = chunk => {
			const data = pendingMouseInput + chunk.toString();
			sgrMouseRegex.lastIndex = 0;
			const reports = Array.from(data.matchAll(sgrMouseRegex), ([report]) => report);
			if (reports.length && tui.isInitialized && tui.isMouseEnabled && !tui.hasPrompt()) {
				tui.handleMouseData(reports.join(''));
			}
			const reportStart = data.lastIndexOf('\x1b[<');
			const trailing = reportStart === -1 ? '' : data.slice(reportStart);
			if (/^\x1b\[<(?:\d{1,3}(?:;\d{0,3}){0,2})?$/.test(trailing)) {
				pendingMouseInput = trailing;
			} else if (data.endsWith('\x1b[')) {
				pendingMouseInput = '\x1b[';
			} else if (data.endsWith('\x1b')) {
				pendingMouseInput = '\x1b';
			} else {
				pendingMouseInput = '';
			}
		};
		stdin.on('data', handleStdinData);
		return () => stdin.off('data', handleStdinData);
	}, [stdin, tui]);

	usePaste(() => {}, { isActive: !hasPrompt });

	useInput((input, key) => {
		if (!tui.isInitialized) {
			return;
		}

		if (key.eventType === 'release') {
			return;
		}

		if (key.ctrl && input === 'c') {
			tui.dispatchCommand(input, key);
			return;
		}

		if (!hasPrompt && input === 'f' && !key.ctrl && !key.meta && !key.shift && !key.super && !key.hyper) {
			setFilterVisible(visible => !visible);
			return;
		}

		if (!hasPrompt && input === '/' && !key.ctrl && !key.meta && !key.super && !key.hyper) {
			tui.showSearch();
			return;
		}

		if (!hasPrompt && !key.escape && !key.tab && !key.upArrow && !key.downArrow && !key.leftArrow && !key.rightArrow && !key.pageUp && !key.pageDown) {
			tui.dispatchCommand(input, key);
		}
	});

	return React.createElement(
		Box,
		{ flexDirection: 'column', height: terminalRows, maxHeight: terminalRows, width: terminalColumns, maxWidth: terminalColumns, overflow: 'hidden' },
		React.createElement(
			Box,
			{
				ref: headerRef,
				borderStyle: 'round',
				borderColor: 'blue',
				paddingX: 1,
				flexDirection: 'column',
				flexShrink: 0,
				maxHeight: Math.max(0, terminalRows - promptMetrics.height - 1),
				overflow: 'hidden'
			},
			React.createElement(
				Box,
				{ flexDirection: 'row', flexWrap: 'wrap' },
				React.createElement(Text, { bold: true, color: 'blue' }, 'SDC Build WP'),
				React.createElement(Text, { color: 'gray' }, ` v${project.version}`),
				tui.wordpressProjectLabel ? React.createElement(Text, { color: 'gray' }, ` | ${tui.wordpressProjectLabel}`) : null,
				!short && tui.wordpressVersion ? React.createElement(Text, { color: 'gray' }, ` | WP v${tui.wordpressVersion}`) : null,
				short ? React.createElement(Box, { flexGrow: 1 }) : null,
				short
					? React.createElement(
						Text,
						{ color: 'gray' },
						'[',
						React.createElement(Text, { color: 'green', underline: true }, 'i'),
						'] info'
					)
					: null
			),
			!short && (header.titleLine || header.urlLine)
				? React.createElement(
					Box,
					{
						flexDirection: 'row',
						flexWrap: 'wrap',
						columnGap: headerColumnGap
					},
					header.titleLine ? React.createElement(Text, { key: 'header-title' }, header.titleLine) : null,
					header.urlLine ? React.createElement(Text, { key: 'header-url' }, header.urlLine) : null
				)
				: null,
			header.detailLines
				.filter(line => !short || line !== tui.commands)
				.map((line, index) => React.createElement(Text, { key: `header-${index}` }, line)),
			isInitialLoading
				? React.createElement(
					Text,
					{ color: 'cyan' },
					React.createElement(LoadingSpinner),
					' Initial loading...'
				)
				: null
		),
		React.createElement(
			Box,
			{
				flexDirection: compact ? 'column' : 'row',
				flexGrow: 1,
				flexShrink: 1,
				minHeight: 0,
				overflow: 'hidden'
			},
			React.createElement(LogPanel, { tui, rows: availableLogRows, short }),
			isFilterVisible ? React.createElement(FilterPanel, { tui, compact, rows: availableLogRows }) : null
		),
		React.createElement(
			Box,
			{ ref: promptRef, flexDirection: 'column', flexShrink: 0, maxHeight: terminalRows, overflow: 'hidden' },
			React.createElement(PromptPanel, { tui })
		)
	);
}

export class TUI {
	constructor() {
		this.app = null;
		this.isInitialized = false;
		this.urls = {
			local: '',
			external: ''
		};
		this.commands = '';
		this.wordpressVersion = null;
		this.wordpressProjectLabel = null;
		this.components = [];
		this.selectedComponent = null;
		this.searchQuery = '';
		this.watchMode = false;
		this.isPaused = false;
		this.isMouseEnabled = true;
		this._logHistory = [];
		this._logLines = [];
		this._logScrollOffset = 0;
		this._activePrompt = null;
		this._isInitialLoading = false;
		this._renderScheduled = false;
		this.commandHandler = null;
	}

	init() {
		if (!process.stdin.isTTY || !process.stdout.isTTY) {
			return;
		}
		if (this.isInitialized) {
			this._isInitialLoading = true;
			this.render();
			return;
		}

		this._isInitialLoading = true;
		this.isInitialized = true;
		this.app = renderInk(React.createElement(TUIRoot, { tui: this }), {
			exitOnCtrlC: false,
			stdin: process.stdin,
			stdout: process.stdout,
			patchConsole: true,
			alternateScreen: true,
			incrementalRendering: true
		});

		this.setMouseCaptureEnabled(this.isMouseEnabled);

		this.render();
	}

	isInitialLoading() {
		return this._isInitialLoading;
	}

	finishInitialLoading() {
		if (!this._isInitialLoading) {
			return;
		}

		this._isInitialLoading = false;
		this.render();
	}

	handleMouseData(data) {
		sgrMouseRegex.lastIndex = 0;

		let match;
		while ((match = sgrMouseRegex.exec(data)) !== null) {
			const code = Number(match[1]);
			const action = match[4];

			if ((code & 64) === 64) {
				const isScrollDown = (code & 1) === 1;
				this.scrollLogs(isScrollDown ? -3 : 3);
				continue;
			}

			const isButtonPress = action === 'M';
			const isDragEvent = (code & 32) === 32;

			if (isButtonPress && !isDragEvent) {
				this.disableMouseCapture();
				break;
			}
		}
	}

	setMouseCaptureEnabled(isEnabled) {
		if (!process.stdout?.isTTY) {
			return;
		}

		if (isEnabled) {
			process.stdout.write('\x1b[?1000h\x1b[?1002h\x1b[?1006h');
			return;
		}

		process.stdout.write('\x1b[?1000l\x1b[?1002l\x1b[?1006l');
	}

	getHeaderLayout() {
		const detailLines = [];
		const statusMessages = [];

		let titleLine = '';
		if (this.components.length > 0) {
			titleLine = styleText('gray', 'Components: ') + styleText('cyan', this.components.join(', '));
		}

		let urlLine = '';
		if (this.urls.local || this.urls.external) {
			if (this.urls.local) {
				urlLine = `${styleText('gray', 'Local:')} ${styleText('green', this.urls.local)}`;
			}
			if (this.urls.external) {
				if (urlLine) {
					urlLine += '  ';
				}
				urlLine += `${styleText('gray', 'External:')} ${styleText('green', this.urls.external)}`;
			}
		}

		if (this.commands) {
			detailLines.push(this.commands);
		}

		if (this.isPaused) {
			statusMessages.push(styleText(['bold', 'yellow'], 'PAUSED'));
		}

		if (this.searchQuery && this._activePrompt?.type !== 'search') {
			statusMessages.push(styleText('cyan', `Search: ${this.searchQuery}`));
		}

		if (!this.isMouseEnabled) {
			statusMessages.push(styleText(['bold', 'yellow'], 'TEXT SELECT') + styleText('yellow', ' - Press [ENTER] to enable scroll.'));
		}

		if (statusMessages.length > 0) {
			detailLines.push(statusMessages.join(styleText('gray', ' | ')));
		}

		return {
			titleLine,
			urlLine,
			detailLines
		};
	}

	setURLs(local, external) {
		this.urls.local = local;
		this.urls.external = external;
		this.render();
	}

	setCommands(commands) {
		this.commands = commands;
		this.render();
	}

	setWordPressVersion(version) {
		this.wordpressVersion = version || null;
		this.render();
	}

	setWordPressProjectLabel(label) {
		this.wordpressProjectLabel = label || null;
		this.render();
	}

	setPaused(isPaused) {
		this.isPaused = isPaused;
		this.render();
	}

	setComponents(components, watchMode = false) {
		this.components = components;
		if (!components.includes(this.selectedComponent)) {
			this.selectedComponent = null;
			this._logScrollOffset = 0;
		}
		this.watchMode = watchMode;
		this.render();
	}

	selectComponent(component) {
		if (component !== null && !this.components.includes(component)) {
			throw new Error(`Unknown log component: ${component}`);
		}
		this.selectedComponent = component;
		this._logScrollOffset = 0;
		this.render();
	}

	log(message, component = null) {
		message = String(message);
		this._logHistory.push({ message, component });
		for (const line of getDisplayLogLines(message)) {
			this._logLines.push({ message: line, component, searchText: stripVTControlCharacters(line).toLowerCase() });
		}
		for (const history of [this._logHistory, this._logLines]) {
			if (history.length > MAX_LOG_HISTORY) { history.splice(0, history.length - MAX_LOG_HISTORY); }
		}
		if (!this.isInitialized) {
			log(null, message);
			return;
		}

		this.render();
	}

	getLogHistory() {
		return this._logHistory.map(entry => entry.message).join('\n');
	}

	getFilteredLogHistory() {
		const query = this.searchQuery.toLowerCase();
		return this._logLines.filter(entry =>
			(this.selectedComponent === null || entry.component === this.selectedComponent) &&
			(!query || entry.searchText.includes(query))
		);
	}

	setSearchQuery(query) {
		this.searchQuery = query;
		this._logScrollOffset = 0;
		this.render();
	}

	getVisibleLogEntries(maxRows) {
		if (maxRows <= 0) {
			return [];
		}
		const history = this.getWrappedLogHistory();
		if (history.length === 0) {
			if (this.searchQuery) {
				return [{ message: 'No matching logs.', component: null }];
			}
			return [{ message: this.selectedComponent ? `No ${this.selectedComponent} logs yet.` : '', component: null }];
		}

		const maxOffset = Math.max(0, history.length - maxRows);
		this._logScrollOffset = Math.max(0, Math.min(this._logScrollOffset, maxOffset));

		const endIndex = history.length - this._logScrollOffset;
		const startIndex = Math.max(0, endIndex - maxRows);
		return history.slice(startIndex, endIndex);
	}

	getVisibleLogLines(maxRows) {
		return this.getVisibleLogEntries(maxRows).map(entry => entry.message);
	}

	getWrappedLogHistory() {
		const history = this.getFilteredLogHistory();
		if (!this._logColumns) { return history; }
		return history.flatMap(entry => wrapAnsi(entry.message, this._logColumns, { hard: true, wordWrap: false, trim: false })
			.split('\n').map(message => ({ ...entry, message })));
	}

	scrollLogs(delta) {
		const nextOffset = this._logScrollOffset + delta;
		const maxOffset = Math.max(0, this.getWrappedLogHistory().length - 1);
		this._logScrollOffset = Math.max(0, Math.min(nextOffset, maxOffset));
		this.render();
	}

	render() {
		if (!this.isInitialized || !this.app) {
			return;
		}
		if (this._renderScheduled) {
			return;
		}
		this._renderScheduled = true;
		setImmediate(() => {
			this._renderScheduled = false;
			if (this.isInitialized && this.app) {
				this.app.rerender(React.createElement(TUIRoot, { tui: this }));
			}
		});
	}

	// Components read the prompt while rendering, so React has to redraw in the same tick. If it
	// redraws one on its own first, it sees no tracked change and drops that render's focus and
	// input effects for good, leaving a prompt that ignores keys.
	setPrompt(prompt) {
		this._activePrompt = prompt;
		if (this.isInitialized && this.app) {
			this.app.rerender(React.createElement(TUIRoot, { tui: this }));
		}
	}

	dispatchCommand(input, key) {
		if (this.commandHandler) {
			Promise.resolve().then(() => this.commandHandler(input, key)).catch(error => {
				log('error', `Failed to handle watch command: ${error.message}`);
			});
		}
	}

	handlePaste(text) {
		if (!['input', 'search'].includes(this._activePrompt?.type)) {
			return;
		}
		this._activePrompt.value += sanitizePastedName(text);
		if (this._activePrompt.type === 'search') {
			this.setSearchQuery(this._activePrompt.value);
		}
		this.render();
	}

	hasPrompt() {
		return Boolean(this._activePrompt);
	}

	getPromptRenderLines() {
		if (!this._activePrompt) {
			return [];
		}

		if (this._activePrompt.type === 'menu') {
			const promptLines = [this._activePrompt.prompt];
			for (let i = 0; i < this._activePrompt.options.length; i++) {
				const isSelected = i === this._activePrompt.selectedIndex;
				const prefix = isSelected ? styleText(['bold', 'green'], '>') : ' ';
				promptLines.push(`${prefix} ${this._activePrompt.options[i]}`);
			}
			promptLines.push(styleText('gray', 'Use arrows to choose. Enter to confirm. Esc/q to cancel.'));
			return promptLines;
		}

		if (['input', 'search'].includes(this._activePrompt.type)) {
			const cursor = styleText(['bold', 'cyan'], '_');
			return [
				this._activePrompt.prompt,
				`${styleText('gray', '>')} ${this._activePrompt.value}${cursor}`,
				styleText('gray', this._activePrompt.type === 'search' ? 'Enter: keep search | Esc: restore previous | Empty search: clear' : 'Type your value, Enter to submit, Esc to cancel.')
			];
		}

		if (this._activePrompt.type === 'info') {
			return [
				styleText(['bold', 'cyan'], 'Build information'),
				`${styleText('gray', 'Components:')} ${this.components.join(', ') || '(none)'}`,
				`${styleText('gray', 'Local URL:')} ${this.urls.local || '(not available)'}`,
				`${styleText('gray', 'External URL:')} ${this.urls.external || '(not available)'}`,
				this.commands,
				styleText('gray', 'Enter/Esc: close')
			];
		}

		return [];
	}

	handlePromptInput(input, key) {
		if (!this._activePrompt) {
			return;
		}

		if (this._activePrompt.type === 'info') {
			if (key.return || key.escape) {
				this.setPrompt(null);
			}
			return;
		}

		if (this._activePrompt.type === 'menu') {
			if (key.upArrow) {
				this._activePrompt.selectedIndex = (this._activePrompt.selectedIndex - 1 + this._activePrompt.options.length) % this._activePrompt.options.length;
				this.render();
				return;
			}
			if (key.downArrow) {
				this._activePrompt.selectedIndex = (this._activePrompt.selectedIndex + 1) % this._activePrompt.options.length;
				this.render();
				return;
			}
			if (key.return) {
				const selectedIndex = this._activePrompt.selectedIndex;
				const selectedValue = this._activePrompt.options[selectedIndex];
				const resolve = this._activePrompt.resolve;
				this.setPrompt(null);
				resolve({ value: selectedValue, index: selectedIndex });
				return;
			}
			if (key.escape || input === 'q') {
				const resolve = this._activePrompt.resolve;
				this.setPrompt(null);
				resolve(null);
			}
			return;
		}

		if (['input', 'search'].includes(this._activePrompt.type)) {
			if (key.return) {
				const resolve = this._activePrompt.resolve;
				const value = this._activePrompt.value;
				this.setPrompt(null);
				resolve(value);
				return;
			}
			if (key.escape) {
				if (this._activePrompt.type === 'search') {
					this.searchQuery = this._activePrompt.previousQuery;
					this._logScrollOffset = this._activePrompt.previousOffset;
				}
				const resolve = this._activePrompt.resolve;
				this.setPrompt(null);
				resolve(null);
				return;
			}
			if (key.backspace || key.delete) {
				this._activePrompt.value = Array.from(this._activePrompt.value).slice(0, -1).join('');
				if (this._activePrompt.type === 'search') {
					this.setSearchQuery(this._activePrompt.value);
				}
				this.render();
				return;
			}
			if (!key.ctrl && !key.meta && !key.super && !key.hyper && !key.tab && input) {
				this._activePrompt.value += input;
				if (this._activePrompt.type === 'search') {
					this.setSearchQuery(this._activePrompt.value);
				}
				this.render();
			}
		}
	}

	async showMenu(options, prompt = 'Choose an option:') {
		if (!this.isInitialized) {
			return null;
		}

		return new Promise((resolve) => {
			this.setPrompt({
				type: 'menu',
				options,
				prompt,
				selectedIndex: 0,
				resolve
			});
		});
	}

	showInfo() {
		if (!this.isInitialized || this.hasPrompt()) {
			return;
		}
		this.setPrompt({ type: 'info' });
	}

	async showCreation() {
		if (!this.isInitialized) {
			return null;
		}
		return new Promise(resolve => {
			this.setPrompt({ type: 'creation', resolve });
		});
	}

	showSearch() {
		if (!this.isInitialized || this.hasPrompt()) {
			return;
		}
		this.setPrompt({
			type: 'search',
			prompt: 'Search logs:',
			value: this.searchQuery,
			previousQuery: this.searchQuery,
			previousOffset: this._logScrollOffset,
			resolve: () => {}
		});
	}

	async showInput(prompt = 'Enter value:') {
		if (!this.isInitialized) {
			return null;
		}

		return new Promise((resolve) => {
			this.setPrompt({
				type: 'input',
				prompt,
				value: '',
				resolve
			});
		});
	}

	getState() {
		return {
			urls: { ...this.urls },
			commands: this.commands,
			components: [...this.components],
			selectedComponent: this.selectedComponent,
			searchQuery: this.searchQuery,
			watchMode: this.watchMode,
			isPaused: this.isPaused,
			isMouseEnabled: this.isMouseEnabled
		};
	}

	setState(state) {
		if (state) {
			this.urls = { ...state.urls };
			this.commands = state.commands;
			this.components = [...state.components];
			this.selectedComponent = this.components.includes(state.selectedComponent) ? state.selectedComponent : null;
			this.searchQuery = state.searchQuery ?? '';
			this._logScrollOffset = 0;
			this.watchMode = state.watchMode;
			this.isPaused = state.isPaused;
			this.isMouseEnabled = state.isMouseEnabled ?? true;
			this.render();
		}
	}

	enableMouseCapture() {
		if (this.isMouseEnabled) {
			return;
		}
		this.isMouseEnabled = true;
		this.setMouseCaptureEnabled(true);
		this.render();
	}

	disableMouseCapture() {
		if (!this.isMouseEnabled) {
			return;
		}
		this.isMouseEnabled = false;
		this.setMouseCaptureEnabled(false);
		this.render();
	}

	async destroy() {
		if (!this.isInitialized) {
			return;
		}

		const app = this.app;
		this.app = null;
		this.isInitialized = false;

		this.setMouseCaptureEnabled(false);

		this.isMouseEnabled = true;
		this._activePrompt?.resolve(null);
		this._activePrompt = null;
		this._logScrollOffset = 0;
		this._isInitialLoading = false;

		if (app) {
			const exited = app.waitUntilExit();
			app.unmount();
			await exited;
			app.cleanup();
		}

		if (process.stdout.isTTY) {
			process.stdout.write('\x1b[?25h');
			process.stdout.write('\x1b[0m');
		}
	}
}

const tui = new TUI();
export default tui;
