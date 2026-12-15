import * as assert from 'assert';
import { resolveOnSelectionForeground } from '../graph-theme-bridge.js';

suite('graph-theme-bridge — resolveOnSelectionForeground', () => {
	const light = { background: '#ffffff', foreground: '#616161' };
	const dark = { background: '#1f1f1f', foreground: '#cccccc' };

	test('uses the selection foreground on a dark selection in a light theme (Light+)', () => {
		assert.strictEqual(
			resolveOnSelectionForeground({
				...light,
				selectionBackground: '#0060c0',
				selectionForeground: '#ffffff',
			}),
			'#ffffff',
		);
	});

	test('uses the selection foreground on a light selection in a dark theme', () => {
		assert.strictEqual(
			resolveOnSelectionForeground({
				background: '#2e3440',
				foreground: '#d8dee9',
				selectionBackground: '#88c0d0',
				selectionForeground: '#2e3440',
			}),
			'#2e3440',
		);
	});

	test('keeps the usual colors when the selection has the same polarity as the theme', () => {
		const themes = {
			'Light Modern': { ...light, selectionBackground: '#e8e8e8', selectionForeground: '#000000' },
			'Solarized Light': {
				background: '#fdf6e3',
				foreground: '#616161',
				selectionBackground: '#dfca88',
				selectionForeground: '#6c6c6c',
			},
			'Solarized Light, low contrast text': {
				background: '#fdf6e3',
				foreground: '#657b83',
				selectionBackground: '#dfca88',
				selectionForeground: '#6c6c6c',
			},
			'Quiet Light': {
				background: '#f5f5f5',
				foreground: '#616161',
				selectionBackground: '#c4d9b1',
				selectionForeground: '#6c6c6c',
			},
			'Dark Modern': { ...dark, selectionBackground: '#04395e', selectionForeground: '#ffffff' },
		};
		for (const [name, colors] of Object.entries(themes)) {
			assert.strictEqual(resolveOnSelectionForeground(colors), undefined, name);
		}
	});

	test('judges a translucent selection by what it looks like over the editor background', () => {
		assert.strictEqual(
			resolveOnSelectionForeground({
				...light,
				selectionBackground: 'rgba(0, 0, 0, 0.14)',
				selectionForeground: '#202020',
			}),
			undefined,
		);
		assert.strictEqual(
			resolveOnSelectionForeground({
				...dark,
				selectionBackground: 'rgba(255, 255, 255, 0.13)',
				selectionForeground: '#ededed',
			}),
			undefined,
		);
		assert.strictEqual(
			resolveOnSelectionForeground({
				...light,
				selectionBackground: 'rgba(0, 0, 0, 0.8)',
				selectionForeground: 'rgba(255, 255, 255, 0.9)',
			}),
			'rgba(255, 255, 255, 0.9)',
		);
	});

	test('keeps the usual colors when the selection foreground reads worse than the normal text', () => {
		assert.strictEqual(
			resolveOnSelectionForeground({
				background: '#ffffff',
				foreground: '#000000',
				selectionBackground: '#5aa0e0',
				selectionForeground: '#ffffff',
			}),
			undefined,
		);
	});

	test('keeps the usual colors when the theme leaves a selection color unset', () => {
		assert.strictEqual(
			resolveOnSelectionForeground({ ...light, selectionBackground: '', selectionForeground: '#ffffff' }),
			undefined,
		);
		assert.strictEqual(
			resolveOnSelectionForeground({ ...light, selectionBackground: '#0060c0', selectionForeground: '' }),
			undefined,
		);
	});
});
