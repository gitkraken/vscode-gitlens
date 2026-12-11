import * as assert from 'node:assert/strict';
import type { HttpProvider, HttpWriteIntent } from '../index.js';

type RecordedRequest = { url: string; init?: RequestInit; intent?: HttpWriteIntent };

export function recordHttpRequests(http: HttpProvider, withMutationTransport = true): RecordedRequest[] {
	const requests: RecordedRequest[] = [];
	const fetch = http.fetch.bind(http);
	http.fetch = (input, init) => {
		requests.push({ url: String(input), init: init });
		return fetch(input, init);
	};
	if (withMutationTransport) {
		http.fetchMutation = (input, init, intent) => {
			assert.ok(!('intent' in init) && !('writeIntent' in init));
			requests.push({ url: String(input), init: init, intent: intent });
			return fetch(input, init);
		};
	}
	return requests;
}

export function assertRestWriteIntents(requests: readonly RecordedRequest[], methods: readonly string[]): void {
	assert.deepEqual(
		requests.filter(r => r.intent != null).map(r => [r.init?.method, r.intent]),
		methods.map(method => [method, 'mutation']),
	);
}

export function graphqlOperation({ init }: RecordedRequest): string {
	assert.equal(init?.method, 'POST');
	assert.ok(typeof init.body === 'string');
	const { query } = JSON.parse(init.body) as { query: string };
	return query.trimStart();
}
