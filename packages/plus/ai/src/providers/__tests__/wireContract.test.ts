import * as assert from 'assert';
import { isCancellationError } from '@gitlens/utils/cancellation.js';
import { anthropicProviderDescriptor, ollamaProviderDescriptor, openAIProviderDescriptor } from '../../constants.js';
import { AIError, AIErrorReason, AIRequestError, isAIUnavailableError } from '../../errors.js';
import type { AIModel } from '../../models/model.js';
import type { AIChatMessage, AIChatMessageRole, AIToolDefinition } from '../../models/provider.js';
import { AnthropicProvider } from '../anthropicProvider.js';
import type { AIProviderContext } from '../context.js';
import { OllamaProvider } from '../ollamaProvider.js';
import { OpenAIProvider } from '../openaiProvider.js';

/**
 * End-to-end wire contract for tool calls.
 *
 * The other suites exercise the serialization hooks in isolation, which proves each hook in a vacuum
 * but never asserts what actually reaches the network — so a composition bug (a `fetchCore` override
 * that rewrites the request and drops `tools`, a `system` field that doesn't survive alongside them,
 * a multi-turn replay that only works for a single message) passes everything and fails in the wild.
 *
 * These drive the real providers through the real `sendRequest` → `fetchCore` path against an injected
 * transport, asserting the exact bytes sent and parsing a real-shaped response back. `context.fetch`
 * is the seam, so this needs no API key and runs in CI.
 *
 * What it deliberately cannot prove: that the vendor *accepts* the payload. These encode our belief
 * about each API's rules; only the live endpoint adjudicates.
 */

/** Captures each outgoing request and replays queued responses in order. */
function createTransport(responses: unknown[]) {
	const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
	let call = 0;

	const context: AIProviderContext = {
		gkApiBaseUrl: 'https://api.example.test',
		fetch: (url: string | URL, init?: RequestInit) => {
			sent.push({
				url: String(url),
				headers: (init?.headers ?? {}) as Record<string, string>,
				body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>,
			});
			const body = responses[Math.min(call++, responses.length - 1)];
			return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
		},
		getApiKey: () => Promise.resolve('test-key'),
		getProviderConfig: () => ({ enabled: true }),
		getOrPromptUrl: () => Promise.resolve(undefined),
	};

	return { context: context, sent: sent };
}

const tools: AIToolDefinition[] = [
	{
		name: 'grep',
		description: 'Search the repository',
		parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
	},
];

/** A full agentic turn: system + user, an assistant tool call, and the result answering it. */
const conversation: AIChatMessage<AIChatMessageRole>[] = [
	{ role: 'system', content: 'You resolve conflicts.' },
	{ role: 'user', content: 'Resolve jobs.py' },
	{ role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: 'grep', args: { pattern: 'useTimeout' } }] },
	{ role: 'tool', content: 'src/a.ts:1:useTimeout()', toolCallId: 'call-1', toolName: 'grep' },
];

function send(
	provider: AnthropicProvider | OpenAIProvider,
	model: AIModel<never>,
	messages: AIChatMessage<AIChatMessageRole>[],
) {
	return provider.sendRequest('conflict-resolution', model as never, 'test-key', () => Promise.resolve(messages), {
		signal: new AbortController().signal,
		modelOptions: { outputTokens: 4096 },
		tools: tools,
	});
}

const anthropicModel = {
	id: 'claude-sonnet-5',
	name: 'Sonnet 5',
	maxTokens: { input: 200000, output: 8192 },
	provider: anthropicProviderDescriptor,
} as unknown as AIModel<never>;

const openaiModel = {
	id: 'gpt-4o',
	name: 'GPT-4o',
	maxTokens: { input: 128000, output: 8192 },
	provider: openAIProviderDescriptor,
} as unknown as AIModel<never>;

suite('wire contract — Anthropic tool calls', () => {
	// Anthropic is the only provider with a bespoke tool encoding, and the GitKraken proxy never
	// exercises it: proxied `anthropic:*` models are sent in OpenAI shape and translated server-side.
	// So this path only ever runs for a BYOK key, which is exactly where coverage was thinnest.

	test('sends tools as input_schema, without the OpenAI function envelope', async () => {
		const { context, sent } = createTransport([{ content: [{ type: 'text', text: 'done' }] }]);
		await send(new AnthropicProvider(context), anthropicModel, conversation);

		assert.deepStrictEqual(sent[0].body.tools, [
			{
				name: 'grep',
				description: 'Search the repository',
				input_schema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
			},
		]);
	});

	test('keeps tools alongside the hoisted system prompt and the rewritten token limit', async () => {
		// Three transformations meet on one request: `extractSystemPrompt` hoists `system` out of
		// `messages`, `fetchCore` rewrites `max_completion_tokens` → `max_tokens`, and `tools` is added.
		// Each is covered alone; nothing asserted they coexist.
		const { context, sent } = createTransport([{ content: [{ type: 'text', text: 'done' }] }]);
		await send(new AnthropicProvider(context), anthropicModel, conversation);

		const body = sent[0].body;
		assert.strictEqual(body.system, 'You resolve conflicts.');
		assert.strictEqual(body.max_tokens, 4096, 'Anthropic rejects max_completion_tokens');
		assert.strictEqual('max_completion_tokens' in body, false, 'the rewritten field must not linger');
		assert.ok(Array.isArray(body.tools), 'tools must survive the fetchCore rewrite');
		assert.strictEqual(
			(body.messages as { role: string }[]).some(m => m.role === 'system'),
			false,
			'the system message must not also remain inline',
		);
	});

	test('replays a full tool round-trip as content blocks', async () => {
		const { context, sent } = createTransport([{ content: [{ type: 'text', text: 'done' }] }]);
		await send(new AnthropicProvider(context), anthropicModel, conversation);

		assert.deepStrictEqual(sent[0].body.messages, [
			{ role: 'user', content: 'Resolve jobs.py' },
			{
				role: 'assistant',
				content: [{ type: 'tool_use', id: 'call-1', name: 'grep', input: { pattern: 'useTimeout' } }],
			},
			{
				role: 'user',
				content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'src/a.ts:1:useTimeout()' }],
			},
		]);
	});

	test('parses tool_use content blocks back out of a response', async () => {
		const { context } = createTransport([
			{
				content: [
					{ type: 'thinking', thinking: 'hmm' },
					{ type: 'text', text: 'looking' },
					{ type: 'tool_use', id: 'call-2', name: 'grep', input: { pattern: 'x' } },
				],
			},
		]);
		const rsp = await send(new AnthropicProvider(context), anthropicModel, conversation);

		assert.deepStrictEqual(rsp?.toolCalls, [{ id: 'call-2', name: 'grep', args: { pattern: 'x' } }]);
		// A thinking block precedes the text on reasoning models — the text must be selected by type,
		// never by position, or the reply becomes the thinking trace.
		assert.strictEqual(rsp?.content, 'looking');
	});
});

suite('wire contract — OpenAI tool calls', () => {
	// The control: the shared base path every other tool-enabled provider uses.

	test('sends tools in the function envelope and replays the round-trip inline', async () => {
		const { context, sent } = createTransport([{ choices: [{ message: { content: 'done' } }] }]);
		await send(new OpenAIProvider(context), openaiModel, conversation);

		const body = sent[0].body;
		assert.deepStrictEqual(body.tools, [
			{
				type: 'function',
				function: {
					name: 'grep',
					description: 'Search the repository',
					parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
				},
			},
		]);
		assert.deepStrictEqual(body.messages, [
			{ role: 'system', content: 'You resolve conflicts.' },
			{ role: 'user', content: 'Resolve jobs.py' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call-1',
						type: 'function',
						function: { name: 'grep', arguments: '{"pattern":"useTimeout"}' },
					},
				],
			},
			{ role: 'tool', tool_call_id: 'call-1', content: 'src/a.ts:1:useTimeout()' },
		]);
		// Unlike Anthropic, the system prompt stays inline and there is no top-level `system`.
		assert.strictEqual('system' in body, false);
	});

	test('parses tool_calls back out of a response', async () => {
		const { context } = createTransport([
			{
				choices: [
					{
						message: {
							content: null,
							tool_calls: [
								{
									id: 'call-3',
									type: 'function',
									function: { name: 'grep', arguments: '{"pattern":"y"}' },
								},
							],
						},
					},
				],
			},
		]);
		const rsp = await send(new OpenAIProvider(context), openaiModel, conversation);

		assert.deepStrictEqual(rsp?.toolCalls, [{ id: 'call-3', name: 'grep', args: { pattern: 'y' } }]);
		assert.strictEqual(rsp?.content, '', 'a tool-call-only turn carries no text');
	});
});

suite('wire contract — usage mapping', () => {
	const userMessage: AIChatMessage<AIChatMessageRole>[] = [{ role: 'user', content: 'hi' }];

	test('maps OpenAI-shaped cache, reasoning and cost fields', async () => {
		const { context } = createTransport([
			{
				choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
				usage: {
					prompt_tokens: 100,
					completion_tokens: 20,
					total_tokens: 120,
					prompt_tokens_details: { cached_tokens: 60 },
					completion_tokens_details: { reasoning_tokens: 5 },
					cost: 0.01,
				},
			},
		]);
		const rsp = await send(new OpenAIProvider(context), openaiModel, userMessage);

		assert.strictEqual(rsp?.usage?.promptTokens, 100);
		assert.strictEqual(rsp?.usage?.completionTokens, 20);
		assert.strictEqual(rsp?.usage?.totalTokens, 120);
		assert.strictEqual(rsp?.usage?.cacheReadTokens, 60);
		assert.strictEqual(rsp?.usage?.reasoningTokens, 5);
		assert.strictEqual(rsp?.usage?.cost, 0.01);
	});

	test('folds Anthropic cache reads and writes into promptTokens', async () => {
		const { context } = createTransport([
			{
				content: [{ type: 'text', text: 'ok' }],
				usage: {
					input_tokens: 10,
					cache_read_input_tokens: 60,
					cache_creation_input_tokens: 30,
					output_tokens: 20,
				},
			},
		]);
		const rsp = await send(new AnthropicProvider(context), anthropicModel, userMessage);

		assert.strictEqual(rsp?.usage?.promptTokens, 100);
		assert.strictEqual(rsp?.usage?.cacheReadTokens, 60);
		assert.strictEqual(rsp?.usage?.cacheWriteTokens, 30);
		assert.strictEqual(rsp?.usage?.completionTokens, 20);
	});

	test('drops null cache counts and a non-numeric cost', async () => {
		const { context } = createTransport([
			{
				content: [{ type: 'text', text: 'ok' }],
				usage: {
					input_tokens: 10,
					cache_read_input_tokens: null,
					cache_creation_input_tokens: null,
					output_tokens: 20,
					cost: { total_cost: 0.005 },
				},
			},
		]);
		const rsp = await send(new AnthropicProvider(context), anthropicModel, userMessage);

		assert.strictEqual(rsp?.usage?.promptTokens, 10);
		assert.strictEqual(rsp?.usage?.cacheReadTokens, undefined);
		assert.strictEqual(rsp?.usage?.cacheWriteTokens, undefined);
		assert.strictEqual(rsp?.usage?.cost, undefined);
	});

	test('maps the GitKraken credit block, including credits that overflowed to the shared pool', async () => {
		const { context } = createTransport([
			{
				choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
				usage: {
					prompt_tokens: 10,
					completion_tokens: 2,
					total_tokens: 12,
					gk: { used: 1200, shared_used: 200, limit: 5000, resets_on: '2026-11-16T00:00:00Z' },
				},
			},
		]);
		const rsp = await send(new OpenAIProvider(context), openaiModel, userMessage);

		assert.deepStrictEqual(rsp?.usage?.limits, {
			used: 1200,
			sharedUsed: 200,
			limit: 5000,
			resetsOn: new Date('2026-11-16T00:00:00Z'),
		});
	});

	test('never sums or passes through a non-numeric token count', async () => {
		const { context } = createTransport([
			{
				content: [{ type: 'text', text: 'ok' }],
				usage: { input_tokens: 10, cache_read_input_tokens: '60', output_tokens: '20' },
			},
		]);
		const rsp = await send(new AnthropicProvider(context), anthropicModel, userMessage);

		assert.strictEqual(rsp?.usage?.promptTokens, 10);
		assert.strictEqual(rsp?.usage?.completionTokens, undefined);
	});
});

suite('wire contract — failures', () => {
	const userMessage: AIChatMessage<AIChatMessageRole>[] = [{ role: 'user', content: 'hi' }];

	function providerWith(fetch: AIProviderContext['fetch']): OpenAIProvider {
		return new OpenAIProvider({
			gkApiBaseUrl: 'https://api.example.test',
			fetch: fetch,
			getApiKey: () => Promise.resolve('test-key'),
			getProviderConfig: () => ({ enabled: true }),
			getOrPromptUrl: () => Promise.resolve(undefined),
		});
	}

	test('a refusal rejects with an AIRequestError carrying status and code', async () => {
		const provider = providerWith(() =>
			Promise.resolve(
				new Response(JSON.stringify({ error: { code: 'invalid_thing', message: 'nope' } }), { status: 400 }),
			),
		);

		await assert.rejects(send(provider, openaiModel, userMessage), (ex: unknown) => {
			assert.ok(ex instanceof AIRequestError);
			assert.strictEqual(ex.status, 400);
			assert.strictEqual(ex.code, 'invalid_thing');
			assert.strictEqual(ex.message, 'Unable to Resolve Conflicts (Preview): (OpenAI) 400: nope');
			return true;
		});
	});

	test('an error envelope on an OK response rejects with an AIRequestError', async () => {
		const provider = providerWith(() =>
			Promise.resolve(
				new Response(JSON.stringify({ error: { code: 502, message: 'upstream down' } }), { status: 200 }),
			),
		);

		await assert.rejects(send(provider, openaiModel, userMessage), (ex: unknown) => {
			assert.ok(ex instanceof AIRequestError);
			assert.strictEqual(ex.code, '502');
			return true;
		});
	});

	test('a network failure rejects with an AIError that reports no network', async () => {
		const provider = providerWith(() =>
			Promise.reject(
				Object.assign(new TypeError('fetch failed'), {
					cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }),
				}),
			),
		);

		await assert.rejects(send(provider, openaiModel, userMessage), (ex: unknown) => {
			assert.ok(ex instanceof AIError);
			assert.strictEqual(ex.reason, AIErrorReason.NoNetwork);
			assert.ok(isAIUnavailableError(ex));
			return true;
		});
	});

	test('an OK response whose body is not JSON rejects with an AIRequestError', async () => {
		const provider = providerWith(() => Promise.resolve(new Response('not json', { status: 200 })));

		await assert.rejects(send(provider, openaiModel, userMessage), (ex: unknown) => {
			assert.ok(ex instanceof AIRequestError);
			assert.strictEqual(ex.status, 200);
			return true;
		});
	});

	test('an OK response that is neither response shape rejects with an AIRequestError', async () => {
		const provider = providerWith(() => Promise.resolve(new Response('{}', { status: 200 })));

		await assert.rejects(send(provider, openaiModel, userMessage), (ex: unknown) => {
			assert.ok(ex instanceof AIRequestError);
			assert.strictEqual(ex.status, 200);
			return true;
		});
	});

	test('an OK response whose body is JSON null rejects with an AIRequestError', async () => {
		const provider = providerWith(() => Promise.resolve(new Response('null', { status: 200 })));

		await assert.rejects(send(provider, openaiModel, userMessage), (ex: unknown) => {
			assert.ok(ex instanceof AIRequestError);
			assert.strictEqual(ex.status, 200);
			return true;
		});
	});

	test('an empty reply is a legitimate response', async () => {
		const { context } = createTransport([{ choices: [{ message: { content: '' }, finish_reason: 'stop' }] }]);

		const rsp = await send(new OpenAIProvider(context), openaiModel, userMessage);
		assert.strictEqual(rsp?.content, '');
	});

	test('an Anthropic response with an empty content array resolves', async () => {
		const { context } = createTransport([{ content: [], stop_reason: 'end_turn' }]);

		const rsp = await send(new AnthropicProvider(context), anthropicModel, userMessage);
		assert.strictEqual(rsp?.content, '');
	});

	test('a body read aborted mid-flight rejects as a cancellation', async () => {
		const response = Object.assign(new Response('{}', { status: 200 }), {
			json: () => Promise.reject(new DOMException('aborted', 'AbortError')),
		});
		const provider = providerWith(() => Promise.resolve(response));

		await assert.rejects(send(provider, openaiModel, userMessage), (ex: unknown) => isCancellationError(ex));
	});
});

suite('wire contract — Ollama failures', () => {
	const userMessage: AIChatMessage<AIChatMessageRole>[] = [{ role: 'user', content: 'hi' }];

	const ollamaModel = {
		id: 'llama3',
		name: 'llama3',
		maxTokens: { input: 8192, output: 8192 },
		provider: ollamaProviderDescriptor,
	} as unknown as AIModel<'ollama'>;

	function sendTo(response: Response) {
		const provider = new OllamaProvider({
			gkApiBaseUrl: 'https://api.example.test',
			fetch: () => Promise.resolve(response),
			getApiKey: () => Promise.resolve('test-key'),
			getProviderConfig: () => ({ enabled: true }),
			getOrPromptUrl: () => Promise.resolve(undefined),
		});
		return provider.sendRequest(
			'conflict-resolution',
			ollamaModel,
			'test-key',
			() => Promise.resolve(userMessage),
			{
				signal: new AbortController().signal,
			},
		);
	}

	test('a body that is not JSON rejects with an AIRequestError', async () => {
		await assert.rejects(sendTo(new Response('not json', { status: 200 })), (ex: unknown) => {
			assert.ok(ex instanceof AIRequestError);
			assert.strictEqual(ex.status, 200);
			return true;
		});
	});

	test('a reply with no content rejects with an AIRequestError', async () => {
		await assert.rejects(
			sendTo(new Response(JSON.stringify({ message: { content: '' } }), { status: 200 })),
			(ex: unknown) => ex instanceof AIRequestError,
		);
	});

	test('a body read aborted mid-flight rejects as a cancellation', async () => {
		const response = Object.assign(new Response('{}', { status: 200 }), {
			json: () => Promise.reject(new DOMException('aborted', 'AbortError')),
		});

		await assert.rejects(sendTo(response), (ex: unknown) => isCancellationError(ex));
	});
});

suite('wire contract — non-object tool arguments', () => {
	function openAIToolCall(args: string): unknown {
		return {
			choices: [
				{
					message: {
						content: null,
						tool_calls: [{ id: 'c', type: 'function', function: { name: 'grep', arguments: args } }],
					},
				},
			],
		};
	}

	for (const args of ['null', '[1,2]', '"text"', '3']) {
		test(`OpenAI arguments ${args} become {}`, async () => {
			const { context } = createTransport([openAIToolCall(args)]);
			const rsp = await send(new OpenAIProvider(context), openaiModel, conversation);

			assert.deepStrictEqual(rsp?.toolCalls?.[0].args, {});
		});
	}

	test('OpenAI object arguments still come through', async () => {
		const { context } = createTransport([openAIToolCall('{"pattern":"z"}')]);
		const rsp = await send(new OpenAIProvider(context), openaiModel, conversation);

		assert.deepStrictEqual(rsp?.toolCalls?.[0].args, { pattern: 'z' });
	});

	for (const input of [null, []]) {
		test(`Anthropic tool_use input ${JSON.stringify(input)} becomes {}`, async () => {
			const { context } = createTransport([
				{ content: [{ type: 'tool_use', id: 'c', name: 'grep', input: input }] },
			]);
			const rsp = await send(new AnthropicProvider(context), anthropicModel, conversation);

			assert.deepStrictEqual(rsp?.toolCalls?.[0].args, {});
		});
	}
});

suite('wire contract — temperature', () => {
	const okResponse = { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] };

	async function sendWithTemperature(
		model: AIModel<never>,
		modelOptions: { outputTokens?: number; temperature?: number | null },
	): Promise<Record<string, unknown>> {
		const { context, sent } = createTransport([okResponse]);
		await new OpenAIProvider(context).sendRequest(
			'generate-commitMessage',
			model,
			'test-key',
			() => Promise.resolve([{ role: 'user', content: 'hi' }]),
			{ signal: new AbortController().signal, modelOptions: modelOptions },
		);
		return sent[0].body;
	}

	test('a request temperature of null sends none', async () => {
		const body = await sendWithTemperature(openaiModel, { temperature: null });

		assert.ok(!('temperature' in body));
	});

	test('a request temperature is sent', async () => {
		const body = await sendWithTemperature(openaiModel, { temperature: 0.3 });

		assert.strictEqual(body.temperature, 0.3);
	});

	test('no request temperature sends the 0.7 default', async () => {
		const body = await sendWithTemperature(openaiModel, { outputTokens: 4096 });

		assert.strictEqual(body.temperature, 0.7);
	});

	test('a model temperature of null sends none even when the request passes one', async () => {
		const body = await sendWithTemperature(
			{ ...openaiModel, temperature: null },
			{
				temperature: 0.3,
			},
		);

		assert.ok(!('temperature' in body));
	});
});
