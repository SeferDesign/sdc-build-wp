import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getThemeTokens } from '../lib/theme-tokens.js';

test('nested custom settings are listed by the variable names the build writes', () => {
	const tokens = getThemeTokens({ settings: { custom: { spacing: { smallGap: '1px' } } } });
	assert.deepEqual(tokens, [{
		name: 'spacing-smallGap',
		pointer: '/settings/custom/spacing/smallGap',
		line: '$spacing-smallGap: "1px"; // --wp--custom--spacing--small-gap\n'
	}]);
});
