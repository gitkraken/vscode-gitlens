import * as assert from 'assert';
import { signalObjectState, signalState } from '../signal-utils.js';

suite('signal-utils', () => {
	test('signalState hands afterChange the instance, not the prototype', () => {
		const seen: unknown[] = [];

		class Host {
			readonly marker = 'instance';

			@signalState<number | undefined>({ afterChange: (target, value) => seen.push([target, value]) })
			accessor value: number | undefined;
		}

		const host = new Host();
		host.value = 7;

		assert.strictEqual(host.value, 7);
		// A hook reaching for instance state — or calling a method that does — sees `undefined` when it's
		// handed the prototype, which is how the row-marker reconcile started throwing
		assert.deepStrictEqual(seen, [[host, 7]]);
		assert.strictEqual((seen[0] as [Host, number])[0].marker, 'instance');
	});

	test('signalObjectState hands afterChange the instance, not the prototype', () => {
		const seen: unknown[] = [];

		class Host {
			readonly marker = 'instance';

			@signalObjectState<{ count: number }>({ afterChange: (target, value) => seen.push([target, value]) })
			accessor value: { count: number } = { count: 0 };
		}

		const host = new Host();
		host.value = { count: 3 };

		assert.strictEqual(host.value.count, 3);
		assert.deepStrictEqual(seen, [[host, { count: 3 }]]);
	});

	test('signalState seeds each instance from the accessor initializer', () => {
		class Host {
			@signalState()
			accessor mode: string = 'normal';

			@signalState()
			accessor items: string[] = [];
		}

		const a = new Host();
		const b = new Host();

		assert.strictEqual(a.mode, 'normal');
		assert.notStrictEqual(a.items, b.items);
	});

	test('signalState keeps instances independent', () => {
		class Host {
			@signalState()
			accessor value: number | undefined;
		}

		const a = new Host();
		a.value = 1;
		const b = new Host();

		assert.strictEqual(a.value, 1);
		assert.strictEqual(b.value, undefined);
	});

	test('signalObjectState keeps instances independent and seeds from the initializer', () => {
		class Host {
			@signalObjectState()
			accessor value: { count: number } = { count: 0 };
		}

		const a = new Host();
		a.value = { count: 5 };
		const b = new Host();

		assert.strictEqual(a.value.count, 5);
		assert.strictEqual(b.value.count, 0);
	});

	test('signalState works on an instance built without its constructor', () => {
		class Host {
			@signalState()
			accessor value: number = 1;
		}

		const fake = Object.create(Host.prototype) as Host;
		assert.strictEqual(fake.value, undefined);

		fake.value = 2;
		assert.strictEqual(fake.value, 2);
	});
});
