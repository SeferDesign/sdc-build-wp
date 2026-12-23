// The Sass variables generated from theme.json. The style build writes them to _theme.scss and
// validation checks their names, so both read this one list.

export function camelToDash(camel) {
	return camel.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
}

const escapePointer = key => key.replace(/~/g, '~0').replace(/\//g, '~1');

// Returns `{ name, pointer, line }` in output order; `pointer` locates the source in theme.json.
export function getThemeTokens(theme) {
	const tokens = [];
	const add = (name, pointer, value, comment = '', trailing = '') => {
		tokens.push({ name, pointer, line: `$${name}: ${value};${comment ? ` // ${comment}` : ''}${trailing}\n` });
	};

	// Nested custom settings flatten like WordPress' --wp--custom--a--b variables.
	const addCustom = (name, value, pointer, cssPath = camelToDash(name)) => {
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			for (const [key, nested] of Object.entries(value)) {
				addCustom(`${name}-${key}`, nested, `${pointer}/${escapePointer(key)}`, `${cssPath}--${camelToDash(key)}`);
			}
			return;
		}
		add(name === 'dirDist' ? 'themeDirDist' : name, pointer, `"${value}"`, `--wp--custom--${cssPath}`);
	};

	const custom = theme.settings?.custom;
	for (const [name, value] of Object.entries(custom || {})) {
		// breakpoints are handled below - see 'fontSizeBase'
		if (!['breakpoints-rem', 'breakpoint-mobile'].includes(name)) {
			addCustom(name, value, `/settings/custom/${escapePointer(name)}`);
		}
	}

	for (const [name, key, property] of [['global-content-size', 'contentSize', 'content-size'], ['global-wide-size', 'wideSize', 'wide-size']]) {
		const value = theme.settings?.layout?.[key];
		if (value) { add(name, `/settings/layout/${key}`, value, `--wp--style--global--${property}`); }
	}

	const fontSizeBase = theme.styles?.typography?.fontSize;
	if (fontSizeBase) {
		add('font-size-base', '/styles/typography/fontSize', fontSizeBase, '--wp--preset--font-size');
		const breakpointsRem = custom?.['breakpoints-rem'];
		if (breakpointsRem) {
			const fontSizeBasePx = /px$/.test(String(fontSizeBase)) ? parseFloat(fontSizeBase) : 16;
			const customBreakpoints = {};
			for (const [breakpoint, value] of Object.entries(breakpointsRem)) {
				const pointer = `/settings/custom/breakpoints-rem/${escapePointer(breakpoint)}`;
				const comment = `--wp--custom--breakpoints-rem--${breakpoint}`;
				if (value.toString().includes('rem')) {
					add(`screen-${breakpoint}`, pointer, value, comment);
				} else {
					add(`screen-${breakpoint}`, pointer, `${value}rem`, `${comment} (without 'rem')`);
				}
				add(`screen-${breakpoint}-px`, pointer, `${parseFloat(value.toString().replace('rem', '')) * fontSizeBasePx}px`);
				customBreakpoints[`screen-${breakpoint}`] = `$screen-${breakpoint}`;
			}
			const mobile = custom['breakpoint-mobile'];
			if (mobile) {
				add('mobile-breakpoint', '/settings/custom/breakpoint-mobile', `$screen-${mobile}`, '--wp--custom--breakpoint-mobile ');
				add('mobile-breakpoint-px', '/settings/custom/breakpoint-mobile', `$screen-${mobile}-px`);
				customBreakpoints.desktop = '$mobile-breakpoint';
				customBreakpoints.mobile = '$mobile-breakpoint-px - 1';
			}
			if (Object.keys(customBreakpoints).length) {
				const map = Object.entries(customBreakpoints).map(([key, value]) => `\t'${key}': ${value}`).join(',\n');
				add('custom-breakpoints', '/settings/custom/breakpoints-rem', `(\n${map}\n)`, '--wp--custom--breakpoints');
			}
		}
	}

	const addPresets = (presets, pointer, prefix, property, comment) => {
		for (const [index, preset] of (presets || []).entries()) {
			add(`${prefix}${preset.slug}`, `${pointer}/${index}/slug`, preset[property], `--wp--preset--${comment}--${preset.slug}`);
		}
	};
	addPresets(theme.settings?.typography?.fontFamilies, '/settings/typography/fontFamilies', '', 'fontFamily', 'font-family');
	const palette = theme.settings?.color?.palette;
	if (palette) {
		addPresets(palette, '/settings/color/palette', '', 'color', 'color');
		const colors = palette.map(({ slug }) => `\t"${slug}": var(--wp--preset--color--${slug}),\n`).join('');
		add('colors', '/settings/color/palette', `(\n${colors})`);
	}
	addPresets(theme.settings?.color?.gradients, '/settings/color/gradients', 'gradient-', 'gradient', 'gradient');

	return tokens;
}
