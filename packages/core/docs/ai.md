# Hosting the `@gitkraken/core-gitlens` AI providers

How to run the AI providers under `plus/ai/*` (`@gitlens/ai`) outside GitLens — what the host must supply,
which parts of a GitKraken AI request are the host's job, and what comes back.

Scope: the provider layer only — one request in, one response out. GitLens's AI driver (model selection,
prompt templates, usage reporting, UI) stays in the extension and is not part of this package.

---

## 1. Entry points

| Subpath                                                 | Use it for                                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `plus/ai/providers/gitkrakenProvider.js`                | `GitKrakenProvider` — GitKraken AI, billed to the user's account.             |
| `plus/ai/providers/<name>Provider.js`                   | Bring-your-own-key providers (OpenAI, Anthropic, Gemini, Ollama…).            |
| `plus/ai/providers/context.js`                          | `AIProviderContext`, the one contract a host implements.                      |
| `plus/ai/providers/responseFormatCache.js`              | `clearResponseFormatRejections()` (see §6).                                   |
| `plus/ai/models/model.js`, `plus/ai/models/provider.js` | `AIModel`, `AIActionType`, request and response types.                        |
| `plus/ai/errors.js`                                     | `AIError` / `AIErrorReason`, `AIRequestError`, `AuthenticationRequiredError`. |

Every provider is a class constructed with a context: `new GitKrakenProvider(context)`.

## 2. The context

`AIProviderContext` is the only cross-boundary contract; the package never imports `vscode` and reads no
globals.

| Member               | Required | What it must do                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gkApiBaseUrl`       | yes      | The GitKraken API origin for this environment: `https://api.gitkraken.dev`, or the staging/dev host. The GitKraken provider builds its endpoint URLs on it (§3). Other providers ignore it, but it is required so a non-production host can't silently fall back to production.                                                                         |
| `fetch`              | yes      | A standard Fetch API `fetch`. Every URL it receives is absolute. For the GitKraken provider it must also add the host headers in §3.                                                                                                                                                                                                                    |
| `getApiKey`          | yes      | Return the key for `config.id`, prompting only when `silent` is false. For `gitkraken`, return the GitKraken account access token (or `undefined` when signed out).                                                                                                                                                                                     |
| `getProviderConfig`  | yes      | Return `{ enabled, key?, url? }` for a provider id. Bring-your-own-key providers answer `undefined` from `getApiKey` (so `configured()` is `false`) unless `enabled` is `true`; `key` skips the prompt; `url` is the server for Ollama, Azure and OpenAI-compatible, and replaces OpenAI's chat completions URL. The GitKraken provider never reads it. |
| `getOrPromptUrl`     | yes      | Return or prompt for a server URL (Azure, OpenAI-compatible, Ollama). A host that doesn't prompt can return `undefined`; Ollama then uses `http://localhost:11434`.                                                                                                                                                                                     |
| `defaultTemperature` | no       | Temperature used when neither the call nor the model sets one. GitKraken AI catalog models report `temperature: null`, so none is sent for them.                                                                                                                                                                                                        |

Ollama is the exception to `enabled` gating `getApiKey`: it needs no key, so its `getApiKey` always answers a
placeholder, and its `configured()` checks `enabled` instead.

## 3. GitKraken AI requests

### URLs

The provider builds absolute URLs from `gkApiBaseUrl` (a trailing slash is fine):

| Request         | URL                                                       |
| --------------- | --------------------------------------------------------- |
| `sendRequest()` | `POST {gkApiBaseUrl}/v1/ai-tasks/chat/completions`        |
| `getModels()`   | `GET {gkApiBaseUrl}/v1/ai-tasks/providers/message-prompt` |

The host's `fetch` does not rewrite URLs. A host that routes requests (proxies, dev overrides) sees the same
absolute URL it would build itself.

### Headers

The provider sends what describes the request; the host's `fetch` adds what describes the host and the
signed-in user. Those identity headers belong to every GitKraken API call the host makes, not just AI, so they
live in one place per host.

| Header                          | Set by   | Notes                                                                                                                                                                                                                                                                                   |
| ------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Authorization: Bearer <token>` | provider | `sendRequest` uses the `apiKey` argument; `getModels` asks `context.getApiKey(..., silent: true)` and returns `[]` without a request when there is none.                                                                                                                                |
| `Content-Type`, `Accept`        | provider | `application/json`. The provider owns the body format, so it states it; the backend parses the body as JSON either way.                                                                                                                                                                 |
| `GK-Action`                     | provider | The request's `AIActionType` (`review-orient` goes out as `review-changes`). The backend rejects actions outside its allow-list, and prices and reports usage per action.                                                                                                               |
| `GK-Conversation-ID`            | provider | Sent when `sendRequest` gets a `conversationId` (see §4).                                                                                                                                                                                                                               |
| `gk-org-id`                     | host     | **Required.** The active organization. The backend checks that org's AI settings and records usage under it. Without it the backend answers `403.1` `Missing org header`, which reaches the host as an `AIError` with `reason` `Unauthorized`, naming the cause only in its `original`. |
| `Client-Name`, `Client-Version` | host     | Who is calling. **The backend prices each feature use by `Client-Name` and `GK-Action`** (case-insensitive): a client without its own price for an action falls back to the GitKraken client's price, then to the lowest tier. Pick the name deliberately.                              |
| `User-Agent`                    | host     |                                                                                                                                                                                                                                                                                         |
| `GK-Task-Type`                  | nobody   | The chat endpoint defaults it to `message-prompt`, the only task type these providers use. Sending it is redundant.                                                                                                                                                                     |

A minimal GitKraken context:

```ts
const context: AIProviderContext = {
	gkApiBaseUrl: apiBase, // e.g. 'https://api.gitkraken.dev'
	fetch: (url, init) =>
		fetch(url, {
			...init,
			headers: {
				...(init?.headers as Record<string, string>),
				'gk-org-id': orgId,
				'Client-Name': 'my-app',
				'Client-Version': version,
				'User-Agent': userAgent,
			},
		}),
	getApiKey: async () => getAccessToken(),
	getProviderConfig: () => ({ enabled: true }),
	getOrPromptUrl: async () => undefined,
};
```

### Actions

`AIActionType` is a closed union of the actions these providers send. Each is a name on the backend's allow-list,
except `review-orient`, a depth of the review feature that `getBackendActionType` sends as `review-changes`.
`generate-commits` and `compose-changes` look alike but are distinct actions that the backend prices
differently: `generate-commits` is commit composition from GitLens (whose composer also runs on compose-tools),
`compose-changes` is commit composition from GitKraken Desktop and `gk compose`. `generate-taskName` names a task
or branch.

To add an action, add it to the backend's allow-list first; then add it to `AIActionType`, and TypeScript
points at every switch that must handle it.

## 4. Sending a request

```ts
const provider = new GitKrakenProvider(context);
const [model] = await provider.getModels(); // or build an AIModel yourself (see below)
const apiKey = await provider.getApiKey(false);
if (apiKey == null) throw new AuthenticationRequiredError(); // signed out, or sign-in was dismissed

const response = await provider.sendRequest('generate-commitMessage', model, apiKey, getMessages, {
	signal: controller.signal,
	conversationId: sessionId,
});
```

- `getModels()` answers `[]` on any failure, not only when signed out: a refused request (an expired session,
  say) is logged and swallowed. Check that a model came back before using it.
- `getMessages(maxInputTokens, retries)` is called once per attempt, except that a resend which only strips a
  rejected `responseFormat` reuses the prompt already built.
- **A too-large request** is retried up to 3 times with a smaller `maxInputTokens`, then fails with `reason`
  `RequestTooLarge`. Each retry resends the same prompt unless `getMessages` honours `maxInputTokens` or `retries`,
  so a host with a fixed prompt should throw `new AIError(AIErrorReason.RequestTooLarge)` when `retries > 0`.
- `conversationId`: one ID per user-visible session, reused for every request in it. The backend charges its
  per-feature fee once per conversation, so **with no `conversationId` every request pays the fee**. It also keys its
  Gemini thought-signature cache by it. It must match `[A-Za-z0-9_:.-]{1,128}`. Only the GitKraken provider sends it.
- `responseFormat`: a JSON schema the provider enforces natively when the model supports it; the prompt must
  still describe the JSON, because a rejected schema is stripped and the request resent (§6).
- `tools`: offered only by providers with `supportsTools`. Tool calls come back on `response.toolCalls`. When
  replaying a conversation, keep each call's `providerSignature` on the assistant message — the GitKraken
  proxy issues these (`thought_signature`), and the upstream rejects the next turn's tool results without them.
  If the upstream rejects tools, the provider retries once without them and sets `response.toolsRejected`.
  Arguments that aren't a JSON object arrive as `{}`, so the tool can report the problem to the model.

The response carries `content`, `finishReason` (set only for `length`, `content_filter` or `refusal`),
`toolCalls`, and `usage` (§5).

### Building an `AIModel`

A host that doesn't take its models from `getModels()` can build one. For GitKraken AI:

| Field              | Effect                                                                                                                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | Must be on the backend's list, or it answers `400` `invalid model`.                                                                                                                                                                                                                                                       |
| `temperature`      | `null` never sends one, even if the caller passes one. `undefined` sends the caller's `modelOptions.temperature`, else `context.defaultTemperature`, else `0.7`. So a host that wants "the caller's value or nothing" has to put it on the model: `temperature: callerTemperature ?? null`.                               |
| `maxTokens.input`  | Only seeds the retry arithmetic: it is the first `maxInputTokens` that `getMessages` receives. Nothing enforces it.                                                                                                                                                                                                       |
| `maxTokens.output` | Caps every request's output: the provider sends the smaller of this and `modelOptions.outputTokens` as `max_completion_tokens`. Reasoning models count their thinking against the cap, so a tight one can leave no room for the answer. `0` sends `modelOptions.outputTokens` alone, or no cap when the call passes none. |

## 5. Token usage

`response.usage` has the same fields for every provider; each is filled only when the provider's response
carries it.

| Field                                 | Meaning                                                                                                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `promptTokens`                        | All input tokens, including cache reads and writes.                                                                                                                                              |
| `completionTokens`, `totalTokens`     | As the provider reports them.                                                                                                                                                                    |
| `cacheReadTokens`, `cacheWriteTokens` | The part of `promptTokens` read from, or written to, the prompt cache.                                                                                                                           |
| `reasoningTokens`                     | Reasoning tokens; whether `completionTokens` includes them varies by provider.                                                                                                                   |
| `cost`                                | The cost the provider reports for the request.                                                                                                                                                   |
| `limits`                              | GitKraken AI only: credits used against the user's allowance, the limit, when it resets, and `sharedUsed`: credits that overflowed to the organization's shared pool once the allowance ran out. |

Where they come from:

| Response shape                                                                                | Reads                                                                                                                                          |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| GitKraken AI                                                                                  | `completion_tokens_details.reasoning_tokens` and the `gk` credit block. The backend sends no cache counts and no cost.                         |
| OpenAI-style (OpenAI, Azure, xAI, DeepSeek, Gemini, Mistral, Hugging Face, OpenAI-compatible) | `prompt_tokens_details.cached_tokens`, `completion_tokens_details.reasoning_tokens`, when the endpoint returns them.                           |
| OpenRouter                                                                                    | The above, plus `prompt_tokens_details.cache_write_tokens` and `cost` (OpenRouter credits, which are USD-denominated).                         |
| Anthropic                                                                                     | `cache_read_input_tokens`, `cache_creation_input_tokens`. Anthropic counts these beside `input_tokens`, so they are added into `promptTokens`. |
| Ollama                                                                                        | Prompt and completion counts only.                                                                                                             |

## 6. Errors, cancellation, caches and logging

**Errors.** A failed request throws one of these, each told apart with `instanceof`:

| Error                         | When                                                                                                                                                                                                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AIError`                     | The failure has a known meaning, which `reason` gives: authorization, quota, entitlement, organization denial, rate limit, oversized request, capacity, or no network (`NoNetwork`, `Unreachable`).                                                                                           |
| `AuthenticationRequiredError` | GitKraken answered `401`: the session expired or the token is no good.                                                                                                                                                                                                                        |
| `AIRequestError`              | A provider answered and refused the request, or answered with a body that isn't JSON or holds no reply, with nothing more specific to classify it by. `status` is the HTTP status and `code` the provider's own code, such as GitKraken's `500.1`. The message names the action and provider. |
| `Error`                       | Anything else: a bug. The message names the action and provider, and `cause` holds the underlying error.                                                                                                                                                                                      |

A loop over many requests should stop on `isAIUnavailableError(ex)`, which answers `true` when every remaining request
would fail the same way: an `AuthenticationRequiredError`, or an `AIError` other than `RequestTooLarge` and
`NoRequestData`.

A GitKraken entitlement denial (`403.2`) is an `AIError` with `reason` `UserQuotaExceeded` when the
entitlement has an allowance, or `NoEntitlement` when it is `0`. Either way, `entitlement` carries what the
backend reported: the entitlement's `id`, its allowance (`limit`) and what has been used against it (`used`).

**Cancellation.** Abort through `options.signal`. The provider turns the `AbortError` that `fetch` rejects
with into a `CancellationError` (`isCancellationError()` from `utils/cancellation.js`). Call `controller.abort()`
without a reason: given one, `fetch` rejects with that reason instead of an `AbortError`, and it surfaces as an
ordinary failure. `getModels()` takes no signal.

**Response-format cache.** When a model rejects a native JSON schema, the provider strips it, resends, and
remembers the rejection for that provider, model and schema in a module-level cache, so later requests skip
the doomed attempt. Call `clearResponseFormatRejections()` when the account or organization changes, and
whenever you re-fetch a provider's models: what the backend supports can change with either.

**Logging.** Providers log through the package's `Logger` (`utils/logger.js`). Until the host calls
`Logger.configure(provider)`, those calls go nowhere — including the error logs for failed requests.
