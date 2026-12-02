import assert from 'node:assert';
import type { GraphSvgIcon } from '../contracts/state.js';
import { renderHostIcon } from '../hostIcon.js';

suite('renderHostIcon', () => {
	test('the same icon object renders the identical template result for a class', () => {
		const icon: GraphSvgIcon = { viewBox: '0 0 16 16', nodes: [{ tag: 'rect', attrs: { width: 16, height: 16 } }] };

		assert.strictEqual(renderHostIcon(icon, 'a'), renderHostIcon(icon, 'a'));
		assert.notStrictEqual(renderHostIcon(icon, 'a'), renderHostIcon(icon, 'b'));
		assert.notStrictEqual(renderHostIcon({ ...icon }, 'a'), renderHostIcon(icon, 'a'));
	});
});
