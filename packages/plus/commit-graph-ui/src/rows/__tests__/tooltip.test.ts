import * as assert from 'assert';
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { DelegatedTooltipController } from '../tooltip.js';

class FakeHost implements ReactiveControllerHost {
	updates = 0;
	readonly controllers: ReactiveController[] = [];
	readonly updateComplete = Promise.resolve(true);

	addController(controller: ReactiveController): void {
		this.controllers.push(controller);
	}

	removeController(): void {}

	requestUpdate(): void {
		this.updates++;
	}
}

function fakeTarget(dataset: Record<string, string>): HTMLElement & { isConnected: boolean } {
	return { dataset: dataset, isConnected: true } as unknown as HTMLElement & { isConnected: boolean };
}

function textOf(value: unknown): string {
	if (value == null) return '';
	if (typeof value === 'string' || typeof value === 'number') return String(value);
	if (Array.isArray(value)) return value.map(textOf).join('');
	if (typeof value === 'object' && 'values' in value) {
		return textOf((value as { values: unknown[] }).values);
	}
	return '';
}

function shownText(tooltip: DelegatedTooltipController): string {
	const { _content, _text } = tooltip as unknown as { _content: unknown; _text: string };
	return _content != null ? textOf(_content) : _text;
}

async function openOn(tooltip: DelegatedTooltipController, target: HTMLElement): Promise<void> {
	tooltip.showForTarget(target);
	await new Promise(resolve => setTimeout(resolve, 320));
	assert.strictEqual(tooltip.isOpen, true);
}

suite('DelegatedTooltipController', () => {
	let host: FakeHost;
	let tooltip: DelegatedTooltipController;

	setup(() => {
		host = new FakeHost();
		tooltip = new DelegatedTooltipController(host, {
			isDraggingColumn: () => false,
			renderRefMetadataTooltip: () => undefined,
			hideScrollMarkerTooltip: () => {},
		});
	});

	teardown(() => {
		tooltip.hostDisconnected();
	});

	test('refreshes an open tooltip in place when its anchor detail changes', async () => {
		const target = fakeTarget({ tooltip: 'Upstream origin/main', tooltipDetail: '1 ahead' });
		await openOn(tooltip, target);
		assert.match(shownText(tooltip), /1 ahead/);

		target.dataset.tooltipDetail = '2 ahead, 3 behind';
		const before = host.updates;
		tooltip.refreshIfChanged();

		assert.strictEqual(tooltip.isOpen, true);
		assert.strictEqual(host.updates, before + 1);
		assert.match(shownText(tooltip), /2 ahead, 3 behind/);
		assert.doesNotMatch(shownText(tooltip), /1 ahead/);
	});

	test('refreshes a scalar tooltip in place when its text changes', async () => {
		const target = fakeTarget({ tooltip: 'Old', tooltipIcon: 'cloud' });
		await openOn(tooltip, target);

		target.dataset.tooltip = 'New';
		tooltip.refreshIfChanged();

		assert.strictEqual(tooltip.isOpen, true);
		assert.strictEqual(shownText(tooltip), 'New');
	});

	test('does nothing when the anchor is unchanged', async () => {
		const target = fakeTarget({ tooltip: 'Upstream origin/main', tooltipDetail: '1 ahead' });
		await openOn(tooltip, target);

		const before = host.updates;
		const content = (tooltip as unknown as { _content: unknown })._content;
		tooltip.refreshIfChanged();

		assert.strictEqual(host.updates, before);
		assert.strictEqual((tooltip as unknown as { _content: unknown })._content, content);
		assert.strictEqual(tooltip.isOpen, true);
	});

	test('does nothing while closed or before the show delay elapses', () => {
		const target = fakeTarget({ tooltip: 'Upstream', tooltipDetail: '1 ahead' });
		tooltip.showForTarget(target);
		assert.strictEqual(tooltip.isOpen, false);

		target.dataset.tooltipDetail = '2 ahead';
		const before = host.updates;
		tooltip.refreshIfChanged();

		assert.strictEqual(host.updates, before);
	});

	test('hides when the anchor is no longer connected', async () => {
		const target = fakeTarget({ tooltip: 'Upstream', tooltipDetail: '1 ahead' });
		await openOn(tooltip, target);

		target.isConnected = false;
		tooltip.refreshIfChanged();

		assert.strictEqual(tooltip.isOpen, false);
	});

	test('scheduleRefresh coalesces to one frame, and only while open', async () => {
		const frames: FrameRequestCallback[] = [];
		const g = globalThis as unknown as Record<string, unknown>;
		const savedRaf = g.requestAnimationFrame;
		const savedCaf = g.cancelAnimationFrame;
		g.requestAnimationFrame = (cb: FrameRequestCallback) => frames.push(cb);
		g.cancelAnimationFrame = () => {};
		try {
			const target = fakeTarget({ tooltip: 'Upstream', tooltipDetail: '1 ahead' });
			tooltip.scheduleRefresh();
			assert.strictEqual(frames.length, 0);

			await openOn(tooltip, target);
			target.dataset.tooltipDetail = '2 ahead';
			tooltip.scheduleRefresh();
			tooltip.scheduleRefresh();
			assert.strictEqual(frames.length, 1);
			assert.match(shownText(tooltip), /1 ahead/);

			frames[0](0);
			assert.strictEqual(tooltip.isOpen, true);
			assert.match(shownText(tooltip), /2 ahead/);

			tooltip.scheduleRefresh();
			assert.strictEqual(frames.length, 2);
		} finally {
			tooltip.hostDisconnected();
			g.requestAnimationFrame = savedRaf;
			g.cancelAnimationFrame = savedCaf;
		}
	});

	test('hides when the anchor no longer carries a tooltip', async () => {
		const target = fakeTarget({ tooltip: 'Upstream', tooltipDetail: '1 ahead' });
		await openOn(tooltip, target);

		delete target.dataset.tooltip;
		delete target.dataset.tooltipDetail;
		tooltip.refreshIfChanged();

		assert.strictEqual(tooltip.isOpen, false);
	});
});
