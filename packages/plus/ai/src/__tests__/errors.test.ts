import * as assert from 'assert';
import * as l10n from '@vscode/l10n';
import {
	AIError,
	AIErrorReason,
	AIRequestError,
	AuthenticationRequiredError,
	classifyNetworkError,
	isAIUnavailableError,
} from '../errors.js';

function withCause(message: string, cause: unknown, name = 'Error'): Error {
	const err = new Error(message, { cause: cause });
	err.name = name;
	return err;
}

function withCode(code: string): Error & { code: string } {
	const err = new Error(code) as Error & { code: string };
	err.code = code;
	return err;
}

suite('AIError diagnostics', () => {
	test('keeps telemetry text canonical when the display message is translated', () => {
		l10n.config({ contents: { 'Rate limit exceeded.': 'Límite de solicitudes excedido.' } });
		try {
			const error = new AIError(AIErrorReason.RateLimitExceeded);

			assert.strictEqual(error.message, 'Límite de solicitudes excedido.');
			assert.strictEqual(error.diagnosticString, 'Error: Rate limit exceeded');
		} finally {
			l10n.config({ contents: {} });
		}
	});

	test('describes an exhausted quota as the plan’s weekly AI usage', () => {
		const error = new AIError(AIErrorReason.UserQuotaExceeded);

		assert.strictEqual(error.message, 'You’ve reached the weekly AI usage included in your plan.');
		assert.strictEqual(error.diagnosticString, 'Error: You have exceeded your user token limit');
	});

	test('does not send an exhausted quota on an external provider to GitKraken plans or credits', () => {
		const original = new Error('synthetic provider quota failure');
		const error = new AIError(AIErrorReason.UserQuotaExceeded, original, {
			provider: { id: 'vscode', name: 'Copilot' },
		});

		assert.strictEqual(
			error.message,
			'You’ve reached the AI usage limit for Copilot. Check your plan and usage with Copilot, or switch to a different provider.',
		);
		assert.strictEqual(error.original, original);
		assert.deepStrictEqual(error.provider, { id: 'vscode', name: 'Copilot' });
		assert.strictEqual(error.diagnosticString, 'Error: You have exceeded your user token limit');
	});

	test('keeps the weekly plan message for an explicit GitKraken provider', () => {
		const error = new AIError(AIErrorReason.UserQuotaExceeded, undefined, {
			provider: { id: 'gitkraken', name: 'GitKraken AI' },
		});

		assert.strictEqual(error.message, 'You’ve reached the weekly AI usage included in your plan.');
	});

	test('names the provider in the model-unavailable message when one is given', () => {
		const withProvider = new AIError(AIErrorReason.ModelUnavailable, undefined, {
			provider: { id: 'vscode', name: 'Copilot' },
		});
		const without = new AIError(AIErrorReason.ModelUnavailable);

		assert.strictEqual(
			withProvider.message,
			'The selected model is no longer available from Copilot. Switch to a different model and try again.',
		);
		assert.strictEqual(
			without.message,
			'The selected model is no longer available. Switch to a different model and try again.',
		);
		assert.strictEqual(withProvider.diagnosticString, 'Error: Model is no longer available');
	});

	test('a provider does not change the message of other reasons', () => {
		const error = new AIError(AIErrorReason.RateLimitExceeded, undefined, {
			provider: { id: 'vscode', name: 'Copilot' },
		});

		assert.strictEqual(error.message, 'Rate limit exceeded.');
	});
});

suite('classifyNetworkError', () => {
	test('returns undefined for non-Error inputs', () => {
		assert.strictEqual(classifyNetworkError(undefined), undefined);
		assert.strictEqual(classifyNetworkError(null), undefined);
		assert.strictEqual(classifyNetworkError('boom'), undefined);
		assert.strictEqual(classifyNetworkError({ code: 'ENOTFOUND' }), undefined);
		assert.strictEqual(classifyNetworkError(42), undefined);
	});

	test('returns undefined for unrelated Errors', () => {
		assert.strictEqual(classifyNetworkError(new Error('boom')), undefined);
		assert.strictEqual(classifyNetworkError(new TypeError('something else')), undefined);
		assert.strictEqual(classifyNetworkError(withCode('EACCES')), undefined);
	});

	test('classifies known no-network codes as NoNetwork', () => {
		for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN']) {
			assert.strictEqual(classifyNetworkError(withCode(code)), AIErrorReason.NoNetwork, code);
		}
	});

	test('classifies UND_ERR_CONNECT_TIMEOUT as NoNetwork', () => {
		assert.strictEqual(classifyNetworkError(withCode('UND_ERR_CONNECT_TIMEOUT')), AIErrorReason.NoNetwork);
	});

	test('classifies known mid-request failure codes as Unreachable', () => {
		for (const code of ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET']) {
			assert.strictEqual(classifyNetworkError(withCode(code)), AIErrorReason.Unreachable, code);
		}
	});

	test('falls back to NoNetwork for `TypeError: fetch failed` with no recognizable cause code', () => {
		const err = new TypeError('fetch failed');
		assert.strictEqual(classifyNetworkError(err), AIErrorReason.NoNetwork);
	});

	test('walks the cause chain — outer wrapper, network code on cause', () => {
		const inner = withCode('ENOTFOUND');
		const outer = withCause('Unable to do thing', inner);
		assert.strictEqual(classifyNetworkError(outer), AIErrorReason.NoNetwork);
	});

	test('walks the cause chain — undici-style TypeError with coded cause', () => {
		const cause = withCode('ECONNRESET');
		const top = new TypeError('fetch failed', { cause: cause });
		assert.strictEqual(classifyNetworkError(top), AIErrorReason.Unreachable);
	});

	test('a specific code on cause wins over the fetch-failed fallback', () => {
		const cause = withCode('ECONNRESET');
		const top = new TypeError('fetch failed', { cause: cause });
		// fallback would say NoNetwork, but ECONNRESET on cause is Unreachable
		assert.strictEqual(classifyNetworkError(top), AIErrorReason.Unreachable);
	});

	test('stops at depth 5 — code at depth 6 returns undefined', () => {
		let current: Error = withCode('ENOTFOUND');
		// depth 5 (the 6th link): build 5 wrappers, so the ENOTFOUND error is at depth 5
		for (let i = 0; i < 5; i++) {
			current = withCause('wrap', current);
		}
		assert.strictEqual(classifyNetworkError(current), undefined);
	});

	test('code at depth 4 (within window) is detected', () => {
		let current: Error = withCode('ENOTFOUND');
		// 4 wrappers, ENOTFOUND ends up at depth 4
		for (let i = 0; i < 4; i++) {
			current = withCause('wrap', current);
		}
		assert.strictEqual(classifyNetworkError(current), AIErrorReason.NoNetwork);
	});

	test('does not loop on self-referencing cause', () => {
		const err = new Error('cycle') as Error & { cause?: unknown };
		err.cause = err;
		// Should terminate (depth limit), and return undefined since no match
		assert.strictEqual(classifyNetworkError(err), undefined);
	});

	test('breaks on non-Error in cause chain', () => {
		const err = withCause('top', { code: 'ENOTFOUND' });
		// Cause is a plain object, not an Error — loop should break and return undefined.
		assert.strictEqual(classifyNetworkError(err), undefined);
	});

	test('non-string code on Error is ignored', () => {
		const err = new Error('weird') as Error & { code: unknown };
		(err as { code: unknown }).code = 42;
		assert.strictEqual(classifyNetworkError(err), undefined);
	});
});

suite('AIRequestError', () => {
	test('is not read as a network failure whatever code the provider sent', () => {
		assert.strictEqual(classifyNetworkError(new AIRequestError('x', 502, 'ECONNREFUSED')), undefined);
	});

	test('is not read as a network failure when another error wraps it', () => {
		const wrapped = new Error('x', { cause: new AIRequestError('y', 502, 'ECONNREFUSED') });
		assert.strictEqual(classifyNetworkError(wrapped), undefined);
	});
});

suite('isAIUnavailableError', () => {
	test('treats an expired GitKraken session as unavailable', () => {
		assert.strictEqual(isAIUnavailableError(new AuthenticationRequiredError()), true);
	});

	test('keeps request-shaped failures and unrelated errors out', () => {
		assert.strictEqual(isAIUnavailableError(new AIError(AIErrorReason.RequestTooLarge)), false);
		assert.strictEqual(isAIUnavailableError(new AIError(AIErrorReason.NoRequestData)), false);
		assert.strictEqual(isAIUnavailableError(new Error('boom')), false);
		assert.strictEqual(isAIUnavailableError(undefined), false);
	});

	test('treats unauthorized as unavailable', () => {
		assert.strictEqual(isAIUnavailableError(new AIError(AIErrorReason.Unauthorized)), true);
	});
});
