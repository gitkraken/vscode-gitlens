import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import type { ProviderRequestFunction } from '../providers/models.js';
import { TrelloCardWriteError, TrelloCardWriteTransport } from '../providers/trelloCardWriteTransport.js';
import { isPinnedWriteConnectionCurrent } from '../providers/utils/writeTransport.js';

suite('Pinned write transport safety', () => {
	test('refuses retirement in the microtask before dispatch', async () => {
		let retired = false;
		let retirementChecks = 0;
		let requests = 0;
		const transport = new TrelloCardWriteTransport(
			async () => {
				requests++;
				throw new Error('Unexpected dispatch');
			},
			{
				appKey: 'key',
				accessToken: 'token',
				isCurrent: () => Promise.resolve(true),
				isRetired: () => {
					if (++retirementChecks === 2) {
						queueMicrotask(() => {
							retired = true;
						});
					}
					return retired;
				},
			},
		);
		await assert.rejects(transport.mutate('PUT', 'cards/card', { closed: true }), ex => {
			assert.ok(TrelloCardWriteError.is(ex));
			assert.deepEqual(ex.failure, { ok: false, reason: 'no-connection', mutationDispatched: false });
			return true;
		});
		assert.equal(requests, 0);
	});

	test('refuses retirement while checking the current connection', async () => {
		let retired = false;
		assert.equal(
			await isPinnedWriteConnectionCurrent({
				isCurrent: async () => {
					retired = true;
					return true;
				},
				isRetired: () => retired,
			}),
			false,
		);
	});

	test('does not check a connection already retired', async () => {
		let checks = 0;
		assert.equal(
			await isPinnedWriteConnectionCurrent({
				isCurrent: async () => {
					checks++;
					return true;
				},
				isRetired: () => true,
			}),
			false,
		);
		assert.equal(checks, 0);
	});

	for (const status of [202, 204, 500]) {
		test(`reports unexpected mutation status ${status} as uncertain`, async () => {
			let requests = 0;
			const request: ProviderRequestFunction = async <T>(_options: unknown, intent?: string) => {
				requests++;
				assert.equal(intent, 'mutation');
				return { body: undefined as T, status: status, statusText: '', headers: {} };
			};
			const transport = new TrelloCardWriteTransport(request, {
				appKey: 'key',
				accessToken: 'token',
				isCurrent: () => Promise.resolve(true),
				isRetired: () => false,
			});
			await assert.rejects(transport.mutate('PUT', 'cards/card', { closed: true }), ex => {
				assert.ok(TrelloCardWriteError.is(ex));
				assert.deepEqual(ex.failure, { ok: false, reason: 'unknown', applied: 'maybe' });
				return true;
			});
			assert.equal(requests, 1);
		});
	}
});
