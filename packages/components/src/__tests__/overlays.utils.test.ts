import * as assert from 'node:assert';
import type { OverlayPlacement } from '../components/overlays/overlays.utils.js';
import { resolvePlacement } from '../components/overlays/overlays.utils.js';

const ltr = () => false;
const rtl = () => true;

suite('resolvePlacement', () => {
	test('maps logical placements to the physical side for the direction', () => {
		const cases: [OverlayPlacement, string, string][] = [
			['inline-start', 'left', 'right'],
			['inline-start-start', 'left-start', 'right-start'],
			['inline-start-end', 'left-end', 'right-end'],
			['inline-end', 'right', 'left'],
			['inline-end-start', 'right-start', 'left-start'],
			['inline-end-end', 'right-end', 'left-end'],
		];
		for (const [placement, expectedLtr, expectedRtl] of cases) {
			assert.strictEqual(resolvePlacement(placement, ltr), expectedLtr, `${placement} under LTR`);
			assert.strictEqual(resolvePlacement(placement, rtl), expectedRtl, `${placement} under RTL`);
		}
	});

	test('passes physical placements through unchanged in both directions', () => {
		const physical: OverlayPlacement[] = [
			'top',
			'top-start',
			'top-end',
			'right',
			'right-start',
			'right-end',
			'bottom',
			'bottom-start',
			'bottom-end',
			'left',
			'left-start',
			'left-end',
		];
		for (const placement of physical) {
			assert.strictEqual(resolvePlacement(placement, ltr), placement);
			assert.strictEqual(resolvePlacement(placement, rtl), placement);
		}
	});

	test('reads the direction only for a logical placement', () => {
		let reads = 0;
		const counted = () => {
			reads++;
			return true;
		};

		resolvePlacement('bottom-start', counted);
		resolvePlacement('left', counted);
		assert.strictEqual(reads, 0);

		resolvePlacement('inline-end', counted);
		assert.strictEqual(reads, 1);
	});

	test('passes a missing placement through without reading the direction', () => {
		assert.strictEqual(
			resolvePlacement(undefined, () => {
				throw new Error('direction read');
			}),
			undefined,
		);
	});
});
