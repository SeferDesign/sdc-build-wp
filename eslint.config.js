import { defineConfig } from 'eslint/config';
import stylistic from '@stylistic/eslint-plugin';
import typescriptParser from '@typescript-eslint/parser';

export default defineConfig([
	{
		files: ['**/*.{js,mjs,cjs,jsx,ts,tsx}'],
		plugins: {
			'@stylistic': stylistic
		},
		languageOptions: {
			parserOptions: {
				ecmaVersion: 'latest',
				sourceType: 'module',
				ecmaFeatures: {
					jsx: true
				}
			}
		},
		rules: {
			semi: 1,
			indent: [1, 'tab'],
			'no-multiple-empty-lines': [
				1,
				{
					max: 1
				}
			],
			'no-var': 1,
			'@stylistic/quotes': [1, 'single']
		}
	},
	{
		files: ['**/*.{ts,tsx}'],
		languageOptions: {
			parser: typescriptParser
		}
	}
]);
