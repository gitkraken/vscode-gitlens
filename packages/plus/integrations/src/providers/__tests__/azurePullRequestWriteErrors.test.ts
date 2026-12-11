import * as assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { toAzurePullRequestWriteFailure } from '../azurePullRequestWriteErrors.js';

suite('Azure pull request write errors', () => {
	test('preserves ordinary permission denials and expired-token failures', () => {
		for (const status of [401, 403]) {
			assert.deepEqual(
				toAzurePullRequestWriteFailure({
					response: {
						status: status,
						headers: { 'www-authenticate': 'Bearer error="invalid_token", scope="vso.code_write"' },
					},
				}),
				{ ok: false, reason: status === 401 ? 'no-connection' : 'forbidden' },
			);
		}
	});

	test('redacts credentials and account identities before bounding validation detail', () => {
		const secrets = [
			'selected-token',
			'Basic OnNlbGVjdGVkLXRva2Vu',
			'OnNlbGVjdGVkLXRva2Vu',
			'collection-local-user',
		];
		const message = `TF401398: Invalid branch. ${secrets.join(' ')} user 'DOMAIN\\alice' alice@example.test 12345678-1234-1234-1234-123456789abc`;
		const result = toAzurePullRequestWriteFailure(
			{ response: { status: 400, body: { message: message, token: 'never-forward' } } },
			{ complete: false },
			secrets,
		);
		assert.equal(result.reason, 'invalid-input');
		assert.ok(result.messages?.[0].startsWith('TF401398: Invalid branch.'));
		for (const value of [...secrets, 'DOMAIN', 'alice', '12345678', 'never-forward']) {
			assert.ok(!JSON.stringify(result).includes(value), value);
		}
		const long = toAzurePullRequestWriteFailure(
			{ response: { status: 400, body: { message: `${'x'.repeat(495)}selected-token` } } },
			{ complete: false },
			secrets,
		);
		assert.equal(long.messages?.[0].length, 500);
		assert.ok(!long.messages?.[0].includes('selec'));
	});

	test('does not forward HTML, malformed bodies, huge messages or transport errors', () => {
		for (const body of [
			'<html>sign in</html>',
			{ message: '<html>sign in</html>' },
			null,
			{ message: 3 },
			{ message: 'x'.repeat(2001) },
		]) {
			assert.deepEqual(
				toAzurePullRequestWriteFailure({ response: { status: 400, body: body } }, { complete: false }, []),
				{ ok: false, reason: 'invalid-input' },
			);
		}
		assert.deepEqual(
			toAzurePullRequestWriteFailure(
				{ response: { status: 503, body: { message: 'private upstream error' } } },
				{ complete: true },
				[],
			),
			{ ok: false, reason: 'outcome-unknown' },
		);
	});

	for (const status of [401, 403]) {
		for (const headers of [
			{ 'www-authenticate': 'Bearer error="insufficient_scope"' },
			{ 'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="vso.code_write"' },
		]) {
			test(`distinguishes an explicit scope challenge from permissions (${status}, ${Object.keys(headers)[0]})`, () => {
				assert.deepEqual(toAzurePullRequestWriteFailure({ response: { status: status, headers: headers } }), {
					ok: false,
					reason: 'insufficient-scope',
				});
			});
		}
	}

	test('distinguishes required reviewers without reclassifying generic policies', () => {
		assert.deepEqual(
			toAzurePullRequestWriteFailure(
				{
					response: {
						status: 400,
						body: {
							message:
								'The pull request needs to be approved by all required reviewers before it can be completed.',
						},
					},
				},
				{ complete: true },
			),
			{
				ok: false,
				reason: 'policy-blocked',
				policy: 'required-reviewers',
			},
		);
		assert.deepEqual(
			toAzurePullRequestWriteFailure(
				{ response: { status: 400, body: { message: 'Branch policies have not been satisfied' } } },
				{ complete: true },
			),
			{
				ok: false,
				reason: 'policy-blocked',
			},
		);
	});

	for (const message of [
		'The pull request needs a minimum number of approvals (1) from other users before it can be completed.',
		"This pull request requires an explicit override to bypass policies that aren't currently passing.",
	]) {
		for (const status of [400, 403]) {
			test(`recognizes observed generic policy refusals without a typeKey (${status}, ${message})`, () => {
				assert.deepEqual(
					toAzurePullRequestWriteFailure(
						{ response: { status: status, body: { message: message } } },
						{ complete: true },
						[],
					),
					{ ok: false, reason: 'policy-blocked', messages: [message] },
				);
			});
		}
	}
});
