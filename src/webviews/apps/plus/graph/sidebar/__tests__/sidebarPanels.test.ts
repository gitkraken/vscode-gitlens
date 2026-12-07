import * as assert from 'assert';
import { visibleSidebarPanels, visibleSidebarRailEntries } from '../sidebarPanels.js';

suite('visibleSidebarRailEntries', () => {
	test('places the display-mode toggles after the panels, with Health directly below Visualizations', () => {
		const entries = visibleSidebarRailEntries(false, true);
		const panels = visibleSidebarPanels(false);

		assert.deepStrictEqual(
			entries.slice(0, panels.length),
			panels.map(panel => ({ kind: 'panel', panel: panel })),
		);
		assert.deepStrictEqual(entries.slice(panels.length), [
			{ kind: 'displayMode', mode: 'kanban' },
			{ kind: 'displayMode', mode: 'visualizations' },
			{ kind: 'displayMode', mode: 'health' },
		]);
	});

	test('omits the Health toggle when Repository Health is unavailable', () => {
		const entries = visibleSidebarRailEntries(false, false);
		assert.ok(!entries.some(e => e.kind === 'displayMode' && e.mode === 'health'));
		assert.deepStrictEqual(entries.at(-1), { kind: 'displayMode', mode: 'visualizations' });
	});

	test('drops worktree-backed panels for virtual repositories', () => {
		const entries = visibleSidebarRailEntries(true, false);
		assert.ok(!entries.some(e => e.kind === 'panel' && (e.panel === 'worktrees' || e.panel === 'stashes')));
	});
});
