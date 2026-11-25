import * as assert from 'assert';
import type { ReactiveControllerHost, TemplateResult } from 'lit';
import type { JumpToastHostDeps } from '../jumpToastController.js';
import { JumpToastController } from '../jumpToastController.js';

suite('JumpToastController hidden ref pattern toast', () => {
	const sha = 'a'.repeat(40);

	function createController(): {
		controller: JumpToastController;
		calls: string[];
	} {
		const calls: string[] = [];
		const host = new EventTarget() as EventTarget & ReactiveControllerHost;
		Object.assign(host, {
			addController: () => {},
			removeController: () => {},
			requestUpdate: () => {},
			updateComplete: Promise.resolve(true),
		});
		const deps = {
			graph: () => undefined,
			graphState: () => ({ ensureLoading: false }),
			showCommitDetails: (id: string) => {
				calls.push(`details:${id}`);
				return Promise.resolve();
			},
			showHiddenCommits: (id: string, pattern: string) => {
				calls.push(`show:${id}:${pattern}`);
				return Promise.resolve(false);
			},
			openHiddenRefPatternsSettings: () => {
				calls.push('settings');
				return Promise.resolve();
			},
		} as unknown as JumpToastHostDeps;
		return { controller: new JumpToastController(host, deps), calls: calls };
	}

	function renderToast(controller: JumpToastController): {
		actions: readonly string[] | undefined;
		run: (index: number) => void;
	} {
		const result = controller.render() as TemplateResult;
		const actions = result.values.find(v => Array.isArray(v)) as readonly string[] | undefined;
		const handler = result.values.find(v => typeof v === 'function') as (e: unknown) => void;
		return { actions: actions, run: index => handler({ detail: { index: index } }) };
	}

	test('offers Open Details, Show Hidden Commits… and Settings when the pattern is known', () => {
		const { controller, calls } = createController();

		controller.revealHidden(sha, 'refs/agents/*');
		const { actions, run } = renderToast(controller);

		assert.deepStrictEqual(actions, ['Open Details', 'Show Hidden Commits…', 'Settings']);

		run(0);
		run(1);
		run(2);
		assert.deepStrictEqual(calls, [`details:${sha}`, `show:${sha}:refs/agents/*`, 'settings']);

		controller.hostDisconnected();
	});

	test('offers Open Details and Settings when the pattern is unknown', () => {
		const { controller, calls } = createController();

		controller.revealHidden(sha, undefined);
		const { actions, run } = renderToast(controller);

		assert.deepStrictEqual(actions, ['Open Details', 'Settings']);

		run(1);
		assert.deepStrictEqual(calls, ['settings']);

		controller.hostDisconnected();
	});

	test('a wrapper navigation failure offers the same actions', () => {
		const { controller } = createController();

		controller.onNavigationFailed(
			new CustomEvent('gl-graph-navigation-failed', {
				detail: {
					sha: sha,
					source: 'jump',
					reason: { kind: 'hidden', hidden: 'refPattern', pattern: 'refs/prefetch/*' },
				},
			}),
		);

		assert.deepStrictEqual(renderToast(controller).actions, ['Open Details', 'Show Hidden Commits…', 'Settings']);

		controller.hostDisconnected();
	});
});
