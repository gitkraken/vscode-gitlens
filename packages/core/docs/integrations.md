# Consuming `@gitkraken/core-gitlens` integrations

How to read provider data (pull requests, issues, orgs, projects, repos, repository identity) from
`@gitkraken/core-gitlens` as an external consumer — the surface Kepler migrates onto in
[kepler#1322](https://github.com/gitkraken/kepler/issues/1322).

Scope: the **provider-neutral facade** (`plus/integrations/index.js`). It hands back GitLens-owned shapes and
never leaks `@gitkraken/provider-apis` types, so a consumer depends on this package alone.

- Read-API parity decisions and the provider-apis-level contract: [`kepler-read-api-parity.md`](./kepler-read-api-parity.md)
- `@gitlens/git` service wiring (a separate boundary):
  [`library-architecture.md`](https://github.com/gitkraken/vscode-gitlens/blob/core/docs/library-architecture.md)

---

## 1. Entry points

| Subpath                                                  | Use it for                                                                                |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `@gitkraken/core-gitlens/plus/integrations/index.js`     | The session-managed facade: manager factory, public types, and connection helpers.        |
| `@gitkraken/core-gitlens/plus/integrations/lite.js`      | Stateless, token-scoped single reads (no storage/auth lifecycle). See §10.                |
| `@gitkraken/core-gitlens/plus/integrations/constants.js` | Integration ids and simple checks on them. No runtime imports, so webviews can import it. |
| `@gitkraken/core-gitlens/git/models/*.js`                | The returned models (`PullRequestShape`, `IssueShape`, …).                                |

Everything else under `plus/integrations/**` is internal. `IntegrationService`, the integration implementation
classes, and the provider clients are deliberately **not** on the facade: they change without a semver bump. What
`manager.get(...)` hands out are interface-only views, `GitHostIntegration`, `IssuesIntegration` and
`Integration` (their union), with the guards `isIntegration`, `isGitHostIntegration` and `isIssuesIntegration` to
narrow them; use the guards, not `instanceof`.
`manager.js` / `results.js` are not published subpaths either — their types are re-exported through
`index.js`, so import them from there.

> If a type you need to name isn't exported from `index.js`, that's a bug in this package — file it rather
> than re-declaring the shape downstream, which silently drifts.

### 1.1 Integration objects

A view from `manager.get(...)` has the members below, grouped; the doc comments in `publicIntegration.ts` are the
contract.

- **Identity and state** (both kinds): `type`, `id`, `name`, `icon`, `domain`, `maybeConnected`.
- **Connection** (both kinds): `access()`, `connect(source)`, `isConnected()`, `getCredential(source)`, and, on a git
  host, `disconnect()`.
- **Issues and links** (both kinds): `getIssue`, `getLinkedIssueOrPullRequest`, `autolinks()`.
- **Git-host reads** (`GitHostIntegration` only): the current account and an account for a commit, repository
  metadata and default branch, SSH signing keys, pull requests (by id, branch, commit or URL, the current user's,
  and free-text search), stacked pull requests (only where the host has a stacks concept), `mergePullRequest`, and
  the merge-queue actions `enqueuePullRequest` and `dequeuePullRequest` (GitHub.com only; every other host answers
  `unsupported`), with the optional `getMergeQueueEntriesByPullRequestNumber`.

`getCredential(source)` is the only way to a token. It returns `{ providerId, accessToken }`, refreshed first when it
has expired, or `undefined` when the integration isn't connected or the refresh failed. An unexpired token is returned
as is, so one the provider has since revoked still comes back. Session objects and `authProvider` are not exposed.
`sessionFingerprint` (a hash of the session's token) appears only on `IntegrationCacheDescriptor`, which tells a
consumer-owned cache when to invalidate.

The manager members added for integration objects:

- `get(id, domain?)`: the view for an id. A cloud id always resolves; a self-managed one needs `domain` and resolves
  to `undefined` when no connection names that host.
- `connectCloudIntegrations(options?, source?)`: runs the host's cloud connect flow for the given ids (all when
  omitted), re-syncs, and resolves whether a requested integration became connected.
- `manageCloudIntegrations(source?)`: opens the host's cloud integrations management and re-syncs on return.
- `reset()`: resets every integration's local connection state.
- `getMyPullRequests(integrationIds?, cancellation?, options?)` and `getMyIssues(integrationIds?, options?)`: the
  current user's items across integrations, as `IntegrationResult`s.
- `ignoreSSLErrors(integration)`: the `ignoreSSLErrors` setting of the remote configured for that host, if any.
- `github`: the shared `GitHubApi` client, for a host running its own GitHub-backed git provider.
  Host-oriented (it hands out a whole client, not a read), so expect it to narrow.

**Actionable pull requests.** `toActionablePullRequestInput(pr)` turns a `PullRequestShape` into the input
`getActionablePullRequests(...)` categorizes (Launchpad's categories), adding the entity-identifier `uuid` that keys
pins and snoozes. The `ActionablePullRequest*` types are GitLens-owned copies, so the provider SDK stays out of your
types.

**Entity identifiers.** `encodeEntityIdentifier(input)` and `decodeEntityIdentifier(encoded)` are the string form
Launchpad keys pins and snoozes by. `EntityIdentifierInput` is a union with one arm per provider and entity type the
codec encodes, each requiring the fields it can't encode without. `encodeEntityIdentifier` and
`getEntityIdentifierInput(pr)` throw when an arm misses a required field:

- Bitbucket and Bitbucket Server need `repoId`.
- Azure DevOps and Azure DevOps Server need an organization, a project and, for pull requests, `repoId`.
- Jira (and Jira Server) issues need a project (`projectId`).
- Trello issues need an account or organization and a project.
- GitHub and GitLab (and their self-hosted variants) need nothing extra.

Linear isn't encodable, and Jira and Trello have no pull request arm. `getEntityIdentifierInput(pr)` also throws for
a pull request from a provider with no arm.

## 2. Building the runtime

`createIntegrationManager(ctx)` takes one argument: an `IntegrationManagerContext`. It is the **single**
cross-boundary contract — the package never imports `vscode` and has no ambient globals. The extension host's
broader `IntegrationServiceContext` is internal and is not part of the published facade.

| Provider       | Required | What it must do                                                                                                                                                                                                                                                                                    |
| -------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`      | yes      | Global + workspace key/value, plus a secret store (tokens land here).                                                                                                                                                                                                                              |
| `account`      | yes      | The GitKraken account and the GK-cloud connect/manage round-trips. Return `undefined` from `getAccount` if you don't use GK cloud (see below).                                                                                                                                                     |
| `config`       | yes      | `getRemoteConfigs()` (self-managed hosts, SSL/protocol overrides), launchpad knobs, optional `getPullRequestReadOptions()` (`{ mergeQueue: true }` opts GitHub.com reads in to merge-queue data, unless a read says otherwise; `stackMergedLayers: true` to `stack.mergedLayers`), a change event. |
| `http`         | yes      | `fetch` + `wrapForForcedInsecureSSL` + `isWeb` + a User-Agent string.                                                                                                                                                                                                                              |
| `cache`        | no       | `IntegrationManagerCacheProvider`: `getCurrentAccount` is required; the repository, pull-request and issue lookups and `deletePullRequests` are optional (see below). Omit it for correct uncached reads.                                                                                          |
| `repositories` | yes      | `getOpenRemotes()`; used only by the "across open repos" helpers. `async () => []` is fine.                                                                                                                                                                                                        |
| `hooks`        | no       | Auth strategy override, reauth/disconnect prompts, outbound behavioral events.                                                                                                                                                                                                                     |

A complete, type-checked, dependency-free example (including the optional-cache path) lives in
[`tests/fixtures/integrations-consumer/src/consumer.test.ts`](https://github.com/gitkraken/vscode-gitlens/blob/core/tests/fixtures/integrations-consumer/src/consumer.test.ts).
It runs against the packed artifact in CI, so it catches missing exports as well as source-level mistakes:
use that file's `buildRuntime()` as your starting point.

Hosts can implement `http.fetchMutation(input, init, intent)` to route tracker mutations through
their write transport. `HttpWriteIntent` is `'mutation'` for a single write. A GitHub.com parent
replacement emits `'detach'` and `'attach'` on its two separate writes. The intent is a host
argument outside the HTTP request. Preflight, account checks and read-back use `http.fetch`,
including GraphQL reads sent over POST. If the optional method is absent, mutations also use
`http.fetch`.

Each cache method gets the lookup's arguments, an `IntegrationCacheDescriptor`, a loader (called on a miss), and
cache controls (`connectionId`, `etag`, expiry). The optional methods are:

- `getRepositoryMetadata`, `getRepositoryDefaultBranch`: repository lookups.
- `getPullRequestForSha`, `getPullRequestForBranch`, `getPullRequest`: pull-request lookups by commit, branch, or id.
- `getIssue`, `getIssueOrPullRequest`: issue lookups by id.
- `deletePullRequests(scope?)` evicts cached pull requests for the provided `{ id, domain }` installation origin.
  Without a scope, evict all pull requests because a merge can change pull requests no caller can name.

A method you omit means no caching for that read: its loader runs on every call (and `deletePullRequests` is a
no-op). Call a method as `cache.method(...)`; the manager never detaches it, so a class instance works.

The cache descriptor exposes `id`, `domain`, `maybeConnected`, and `sessionFingerprint` without exposing the
integration instance. Key entries by provider and domain, and treat the connection state and fingerprint as the
entry's etag. Enterprise pull request descriptors also carry `installationOrigin` and the fingerprint captured for
the request. Use that origin as the cache namespace so installations that share a hostname stay independent.
For other reads, the state and fingerprint getters reflect the live integration. A lookup without an integration
receives an undefined descriptor. The fixture uses the package's public `PromiseCache` utility, but any cache with
the same behavior is valid.

For a cached-only Enterprise pull request lookup, `GitHostIntegration.getCachedPullRequestScope?(remoteUrl)` accepts
the fetch remote URL. HTTP(S) remotes must match the selected session's scheme, host, and port. SSH and scp
remotes must match its hostname, and the scope uses the session's actual API origin. The optional method returns
`undefined` without a matching established session and makes no authentication or network requests.

### Authentication

Two strategies, both through the same context:

1. **GK cloud (what GitLens does).** Implement `account.connect` / `openManagement` / `fetchGkApi`; the
   package syncs connections, stores per-connection sessions, tracks primaries, and reconciles multi-account
   state on check-in. `refreshConnections()` forces that sync on demand.
2. **Your own tokens.** Return a provider from the `hooks.createAuthenticationProvider` hook.
   `createManualTokenAuthProvider({ id, token, account, domain? })` wraps a static token; for refreshable
   tokens implement `IntegrationAuthenticationProvider` directly. A manual-token session never expires and
   returns `undefined` on `forceNewSession`, so a reauth-on-failure loop terminates.

### Lifecycle

```ts
const manager = createIntegrationManager(runtime);
try {
	/* reads */
} finally {
	manager.dispose(); // tears down cached integrations, auth providers, and every host subscription
}
```

`onDidChange` fires when the configured-connection set changes; `onDidChangeConnectionState` when a
provider connects/disconnects. Both are safe to drive cache invalidation from.

`refreshConnections()` is an authoritative foreground refresh: it rejects if the GK backend connection list
cannot be read and leaves the last known configuration intact. Background check-in remains best-effort.

## 3. Multi-account and self-managed hosts

Three knobs, in precedence order, select **which account and which host** a read runs against:

| Option         | Meaning                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `connectionId` | A specific connection from `getConfigured()`. Wins over everything. An unresolvable one is a `no-connection` warning + `fetchFailed`, never an empty result. |
| `domain`       | Fallback host for a self-managed provider with no configured connection (manual-token/external auth).                                                        |
| neither        | The provider's primary connection; for a self-managed provider, the primary configured host.                                                                 |

An explicitly supplied `connectionId` or `domain` must be non-empty; whitespace does not fall back to the
primary account. For `listOrgs` and `listProjects`, either selector also requires `providerId` because it
cannot be applied unambiguously to a cross-provider fan-out.

`domain` **must** come from your trusted authentication configuration, never from repository or remote data:
it selects which credentials a read uses, and `resolveRepository` deliberately refuses to resolve a
self-managed remote against a host the user hasn't authenticated (`host-mismatch`).
Use the facade's `hostFromDomain()` when comparing a stored URL-shaped domain with a remote host; this is the
same normalization used internally for connection selection.

Use `getConfigured(id?, { cloud?, domain? })` to enumerate connections, `setPrimaryConnection` /
`deleteConnection` to manage them. Both mutations validate that `connectionId` belongs to the requested
provider before calling the token backend; never reuse an id discovered under a different provider.

## 4. The reads

Every read returns `ProviderResult<T>` (`items` + `warnings` + `fetchFailed?`), and every paged read extends
it with `page` + `hasMore` + `cursor?`. **No read throws for a provider-side failure** — see §6.

| Method                       | Returns                      | Scope                                                                                        |
| ---------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------- |
| `listOrgs`                   | `ProviderOrganization`       | Orgs / workspaces / groups / Bitbucket DC projects; issue-tracker resources (Jira sites, …). |
| `listProjects`               | `ProviderOrganization`       | The project tier: Azure DevOps, and issue-tracker projects.                                  |
| `listLinearProjects`         | `ProviderLinearProjectShape` | Linear's own Projects (not its teams), to narrow a Linear issue read with.                   |
| `listRepos`                  | `ProviderRepositoryShape`    | Repos of an `org`, or account-wide user-affiliated repos when `org` is omitted.              |
| `listPullRequestsPage`       | `PullRequestShape`           | With `repos`: those repos' PRs. Without: the user's PRs account-wide.                        |
| `searchPullRequestsPage`     | `PullRequestShape`           | PRs involving the user that match structured criteria, optionally repo/org-scoped.           |
| `countPullRequests`          | `PullRequestCountResult`     | How many PRs match each scope, fetching none where the provider can count. See §5.1.         |
| `listIssuesPage`             | `IssueShape`                 | Same split, for a **git host**'s issues.                                                     |
| `searchIssuesPage`           | `IssueShape`                 | Issues matching structured criteria. Scope requirements vary by provider. See §5.1.          |
| `countIssues`                | `IssueCountResult`           | How many match each scope, fetching none of them. See §5.1.                                  |
| `getIssuesBatch`             | `IssueBatchResult`           | Resolves N issues by coordinate or tracker identifier; an absence is proven.                 |
| `getPullRequestsBatch`       | `PullRequestBatchResult`     | Resolves N PRs by `(owner, repo, number)`, in any state; an absence is proven.               |
| `getPullRequestsForBranches` | `PullRequestBranchResult`    | Each branch's PRs, in any state and fork-aware; an empty list is a proven none.              |
| `getPullRequestCheckLogs`    | `PullRequestCheckLogResult`  | The tail of each check's log, by the `PullRequestCheckRun.id` a batch read returned.         |
| `getPullRequestActivity`     | `PullRequestActivityResult`  | New reviews, inline review comments and conversation comments after a caller-held cursor.    |
| `getPullRequestsForCommits`  | `PullRequestForCommitResult` | The PR each of N commits of one repo belongs to; a row without one is a resolved none.       |
| `listIssueTrackerIssuesPage` | `IssueShape`                 | Jira (Cloud + Data Center) / Linear / Trello / Asana (issues live under resource → project). |
| `sweepPullRequests`          | `ProviderSweepResult`        | Drains **every** page across providers (`maxPages`, default 100).                            |
| `sweepClosedPullRequests`    | `ProviderSweepResult`        | Same, pinned to `['closed','merged']`.                                                       |
| `broadenIssues`              | `ProviderBroadenResult`      | Per-org fan-out for every visible issue, unfiltered by assignee.                             |
| `resolveRepository`          | `ResolveRepositoryResult`    | Remote URL → canonical provider identity (the `gk repo resolve` equivalent).                 |
| `getCurrentAccount`          | `CurrentAccountResult`       | Who a connection is signed in as.                                                            |
| `getSupportedFilters`        | filter capability table      | Static, connection-free. See §7.                                                             |

A provider that cannot serve a surface says so explicitly — a `kind: 'unsupported'` warning (§6) plus
`fetchFailed`, never a silent empty page. That distinction is the whole point of the result
shape: an empty `items` with no warning means "this account genuinely has nothing".

`getIssuesBatch` takes the target form its provider addresses an issue by: `{ key, owner, repo, number, project? }` on
GitHub/GHE, GitLab and Azure DevOps, and `{ key, resourceId, resourceUrl?, identifier }` on Jira (Cloud and Data
Center) and Linear; a call carrying the other form is refused whole. GitHub/GHE resolve up to 25 coordinates per
request; GitLab, Azure DevOps and the trackers cost one request per target. Azure DevOps requires `project` and
ignores `repo`, since work items belong to the project. Rows take the repository-scoped `listIssuesPage` conversion,
except that an Azure DevOps row has no `project`, which only the account-wide read fills from project discovery. What
counts as a proven absence is per host. On GitLab it is a null project or issue, and a miss costs a second request to
confirm it, since provider-apis reports a reply carrying only GraphQL errors the same way; a 404 or an empty response
fails the target. On Azure DevOps it is Azure's own 404 body naming the work item (`WorkItemUnauthorizedAccessException`,
which Azure also uses for a work item this connection cannot read) or the project
(`ProjectDoesNotExistWithNameException`); an HTML 404, a 410 or any other `typeKey` fails the target. Bitbucket and
Bitbucket DC have no issues and refuse. A tracker target's `resourceId` is trusted, so the read performs no resource
discovery. Jira Cloud also requires `resourceUrl`, the site URL returned by `listOrgs`; the REST response only supplies
an API `self` link, so the caller provides the already-known site identity. Linear does not need it, and neither does
Jira Data Center, whose browser link is built from the connection's own base URL. A key asked of several resources is
one call, with one target per resource.

For Jira Data Center a target's `resourceId` is the host — the instance's single resource, as `listOrgs` reports it —
and the call takes the `domain` its siblings take to select the instance. Unlike them it never falls back to the
primary connection: a self-managed tracker requires a `domain` or a `connectionId` with a configured host, and the
whole call is refused (warning + `fetchFailed`) otherwise. Two self-hosted instances routinely share project and
issue keys, and this read's `issue: undefined` is a proven absence a caller may cache, so an answer from whichever
host happens to be primary would be cached under a key that names a different instance. For the same reason, a call
in which any target's `resourceId` names a different host than the one the read resolves to is refused whole rather
than read.

`getPullRequestsBatch` is the pull request counterpart of `getIssuesBatch`, with the same absence/failure contract,
and it serves every git host. Azure DevOps also requires `project` on each target. GitHub/GHE resolve up to 25
targets per request; every other host costs one request per target, and GitLab a second one to confirm a miss. A
target GitHub refuses on its own, e.g. in an org enforcing SAML SSO the token isn't authorized for, fails only that
target. Its rows carry the same fields as the list reads' rows, except on Bitbucket Cloud — which has no single pull
request read in provider-apis, so those rows come from GitLens' own REST read and lack `commentsCount` and the clone
URLs. On GitLab, a miss the confirming read then contradicts fails the target rather than answering
with the confirming read's own, differently-identified row. It is uncached and bypasses the
host's `IntegrationCacheProvider.getPullRequest`, so the caller owns caching the answer.

Both batch reads detect change with **etags**. Every fully read row carries an opaque `etag`, whether or not the
caller sent one; send it back as the target's `etag` on the next call. Compare etags for equality only and never
parse one: core computes it from the item's change state — a pull request's state, draft flag, update time and head
commit (plus, on Azure DevOps, a fingerprint of the fields it changes without an update time, on github.com a
queued pull request's merge-queue state, and on GitHub with `checkRuns` a fingerprint of the head's checks; see below);
an issue's state and update time — and it is not the provider's HTTP ETag. A field the host changes without moving the update
time is not an input unless `etagIncludes` names it. Reactions are such a field: GitHub adds a reaction without
touching the update time, so an `unchanged` issue's `thumbsUpCount` can be stale unless the call listed `'reactions'`,
and an `unchanged` pull request's always can. A row is in one of four states:

- `{ key, pullRequest | issue, etag }` — read in full.
- `{ key, unchanged: true, etag }` — a cheap check proved the caller's copy current and nothing else was fetched.
  Only for a target that sent an `etag`, on a host with a cheap check.
- `{ key }` — proven absent, as before.
- no row, with `fetchFailed` and a warning — unknown, as before.

A dropped target's warning names its key in `targetKeys` (a failed integration call names every target it carried), so
a caller that merges several callers' targets into one call can attribute each failure to the targets it concerns.
Equal warnings merge their keys instead of one being dropped. A warning with no `targetKeys` refused the whole call
before any target was read.

The hosts with a cheap check select only the change state:

- **GitHub/GHE:** one aliased document per 25 targets, like the full read. Assigning or clearing a milestone, or
  applying or removing a label, moves the update time, so the etag sees it; editing the milestone itself (its title,
  due date or state) or renaming or recoloring a label doesn't, and a row that compares unchanged keeps the milestone
  and labels as they were read. Against github.com it also selects each pull request's
  merge-queue entry (its `state` and `enqueuedAt` only), because joining, moving through and leaving the queue don't
  move the update time. Only a queued pull request's etag carries it, with no `etagIncludes` needed, so a pull request
  that isn't queued keeps its queue-free etag plus the read marker described below, under any include set. All of
  this is so only for a read that selects merge-queue data: `mergeQueue: true` on the read, or no `mergeQueue` and a
  host whose `ConfigProvider.getPullRequestReadOptions()` answers `mergeQueue: true`; otherwise the check selects no
  queue state, and no pull request's etag carries a queue entry, a removal or the marker. A read that selected the data
  adds a `merge-queue-read` marker to every etag it computes, queued or not, so its etags and a read without the data's
  never compare equal and a host switching between the two reads each held target in full once (the check selects
  `isMergeQueueEnabled` only so the node says it selected the data; its value is never an input). The estimate
  (`estimatedMergeAt`) isn't an input: GitHub recomputes it as the queue moves, so an `unchanged` queued pull request's
  estimate can be stale, though as a date it keeps counting down. Nor is the `position`, which moves as the entries
  ahead merge, or `mergeQueueRequired`, which only a change to the base branch's rules moves, so an `unchanged` row's
  can be stale. The check also selects each pull request's latest merge-queue event, so a pull request that joined the
  queue and was removed between two checks reads as changed: only a row with a `mergeQueueRemoval` carries it in its
  etag, so every other pull request's etag is unchanged by it.
- **GitLab and GitLab self-managed:** one query per project per 100 iids. That drops to 10 iids when `etagIncludes`
  has `'checks'`, because GitLab resolves every job of each head pipeline for that input. GitLab resets a merge
  request's merge status whenever its target branch moves, so on a busy repository `'mergeable'` changes, and costs a
  full read, more often than the merge request itself does.

- **Azure DevOps and Azure DevOps Server:** work items in one batch request per project per 200 ids; an id the batch
  leaves out falls through to its own full read. Both reads classify the states they read through the same cached
  work item type states (see [Tracker issue state](#tracker-issue-state)), so a check after a full read reads them
  again only once that cache expires. Pull requests can't be batched by id, so the check is one request per pull
  request instead of the full read's two. Azure DevOps keeps no update time on a pull request, so its etag
  also carries a revision: a 64-bit hash of the title, description, target branch and every reviewer with their vote,
  read off the same response at no extra cost. It sees state, draft, closing, new pushes and those edits, including
  a reviewer added or removed and an optional reviewer's vote (plus mergeability when included). It can't see a
  comment or a label, which its full row doesn't carry either, or a vote that keeps the reviewer's state, such as an
  approval becoming an approval with suggestions. A hash collision is the only way an edit it does see can hide,
  at about 2^-64. An Azure DevOps pull request etag from before the revision existed compares unequal once and costs
  one full read. A pull request or work item row marked `viewerUnresolved` (see `viewer` and `viewerUnresolved` below)
  never compares unchanged, so it is read in full again rather than kept without its viewer until it changes.
- **Bitbucket Cloud:** one list request per repository per 50 pull requests, by id and in every state, where the
  full read sends one request per pull request. A pull request missing from the list is proven absent, as the full
  read's 404 would prove it. Bitbucket Cloud's rows carry no mergeability or check rollup, so its etag
  sees state, draft, update time and head commit, plus the participants' review decision when `'reviewDecision'` is
  included; `'mergeable'` and `'checks'` add nothing and cost nothing.
- **Jira Cloud** (the tracker form of `getIssuesBatch`): one bulk fetch per site per 100 keys. Bulk fetch silently
  leaves out a key it can't answer (deleted, not visible, malformed or moved), so such a key falls through to its own
  full read, whose 404 is what proves an absence.
- **Linear** (the tracker form of `getIssuesBatch`): one query per team per 50 issues, archived ones included, where
  the full read checks each issue by ID. The full read returns the trash status with the issue, and an archived
  issue whose status it doesn't return fails that target. Trash is a proven absence in either read. The query matches
  the team's current key, while the full read may also resolve an identifier the issue no longer carries (its team was
  renamed, or it moved), so an issue the query leaves out, or an identifier that isn't a team key and a number, falls
  through to its own full read, which decides whether it is absent. The check also reads each issue's GitHub sync links
  (`syncedWith`) with their coordinates, so a link added, removed or moved changes the etag even when Linear leaves the
  update time alone. A row without `syncedWith`
  (held from before the field, or read while Linear failed to resolve its link list) never compares unchanged, so it is
  read in full again.
  A Linear etag from before labels were read compares unequal once and costs one full read.

Every other host and tracker accepts the `etag`, reads the target in full, and etags the row. On a host with a cheap check, a call is up to three integration calls: the cheap check
of the targets that sent an `etag`, a full read of the rest started alongside it, and a full read of the targets
whose etag no longer matched once the check settles. A call in which no target sends an `etag` makes exactly the one
full read it always made. `getPullRequestsBatch` also takes `etagIncludes`, a list drawn from `'mergeable'`,
`'reviewDecision'` and `'checks'` (the check rollup). Each entry widens every etag to one input GitHub changes without
moving the update time — without `'checks'` a red CI run goes unnoticed — and costs its own fields in the cheap
check, so a caller lists only what it needs; on GitHub the review decision is the costliest
(GitHub computes it per pull request), the rollup next, mergeability cheapest. `getIssuesBatch` takes `etagIncludes`
too, drawn from `'reactions'`: the thumbs-up count, which costs one field in the cheap check on GitHub/GHE (the full
read's own `reactions(content: THUMBS_UP)` selection) and GitLab (`upvotes`). Azure DevOps work items, Jira and Linear
rows carry no real reaction count, so there it widens nothing and costs nothing. Order and repeats don't matter (core sorts and dedupes the list), and an unknown value refuses the whole
call before any request, like a bad target. It changes only which etag is computed (and the cheap check's
selection), and an etag from another set, or from an older scheme, simply compares unequal and costs a full read,
never a false `unchanged`. A target the cheap check fails falls through to the full read, which has the final word and supplies
the warning if it fails too — except on an `auth`, `rate-limit` or `no-connection` failure, which the full read
would only hit again: those targets are dropped with that warning and `fetchFailed`, exactly as a failed full read
drops them. Each target is judged by its own failure, so one target's rate limit never drops another the check only
failed to answer. The cheap check counts toward its connection's failure budget only when the credential is
refused; any other failure of it is left to the full reads, so a call counts at most twice, once per full read.

The sweeps also take `etagIncludes`. With it, each row as complete as a `getPullRequestsBatch` row from the same
provider (judged by [field presence](#field-presence), with no `checkRuns` and the sweep's own `mergeQueue` selection)
carries the `etag` that read would compute with the same `etagIncludes`, so the first batch read of a pull request the
sweep just listed can answer `unchanged`. Only GitHub and GitHub Enterprise rows carry one, since elsewhere a sweep row
and a batch row come from different converters and their etags would never match. Of those, only an account-wide sweep
with `includeReviews` is that complete; a repo-scoped row has no reviews or review decision and carries none. An unknown include refuses the target. A
`getPullRequestsBatch` read with `checkRuns` never matches a sweep's etag (sweeps select no check runs), and a sweep seeds
only the batch reads with its own `mergeQueue` selection.

`getPullRequestsForBranches` answers "which pull requests have this branch as their head" without the user's
relationship to them, so unlike the sweeps it finds a teammate's pull request from the user's branch. A target names
the repository the pull requests are opened against, the branch's short name and, for a branch in a fork,
`headOwner`; one equal to the target's owner means the base repository. On GitLab both are the whole namespace path
(`group/subgroup`). A pull request matches only when its head
repository is that base repository or that fork, so a `main` never claims every fork's `main`. The match is on the
head branch name in every state, so a merged pull request whose branch was deleted is still found, and a fork is
matched by its owner, so a pull request whose fork was deleted still matches that `headOwner`. Each target returns up
to 10, most recently updated first. An empty list without `truncated` is a proven none, a missing base repository included; `truncated` means a
pull request that wasn't returned could still match. GitHub/GHE answer up to 25 distinct repository-and-branch pairs
per request, matching the branch name across every fork; targets that differ only by `headOwner` share one query,
filtered per owner, so a query that fails drops every target that shares it.
A target whose name more forks share than that request returned (`main` or `patch-1`
in a fork-heavy repository) costs one more REST request, which filters by head owner on the server; a match the first
request missed is resolved through `getPullRequestsBatch`'s own read, the answer is the union of both requests'
matches, and the target is `truncated` only when more than 10 truly match. The REST request can't see a pull request
from a deleted fork, so on such a target one that the first request didn't return can't be found, and may be missing
from an answer, even an empty one, that isn't `truncated`. Every other host costs one request per target. GitLab and Azure DevOps, where that request only finds
the matching numbers, then resolve each match (typically 0–1 per branch) through `getPullRequestsBatch`'s own read,
so their rows are exactly its rows; a match that read can't check fails its whole branch. Rows carry the list reads'
fields on GitHub/GHE and Bitbucket DC and the by-id read's on Bitbucket Cloud. Bitbucket DC and Azure DevOps refuse a
`headOwner` naming another owner, since neither can find a fork by its owner. It is uncached and bypasses
`IntegrationCacheProvider.getPullRequestForBranch`.

`listPullRequestsPage`, `searchPullRequestsPage`, `getPullRequestsBatch`, `getPullRequestsForBranches`,
`getPullRequestsForCommits`, `sweepPullRequests` and `sweepClosedPullRequests` also take `mergeQueue`, a per-read override of the host's
`getPullRequestReadOptions().mergeQueue`, for a host that wants queue state on one surface without paying for it on
all of them. `true` selects merge-queue data on GitHub.com for that read, `false` doesn't, and omitting it follows the
host's setting (off when the host has none). Enterprise and every other provider ignore it, as does a read that goes
through provider-apis, which selects none: the repo-scoped `listPullRequestsPage` and the repo-scoped targets of the
sweeps. The point reads on the integration classes (`getPullRequest`, `getPullRequestForBranch`,
`getPullRequestForCommit` and `getIssueOrPullRequest`) don't take it: the host caches their rows under a key that
doesn't carry it, so they follow the host's setting alone. `getPullRequestsBatch`, `getPullRequestsForBranches` and
`getPullRequestsForCommits` resolve it once per call, so the batch's cheap check and full read, the branch read's
by-name query and the batch read that settles a truncated target, and the commit read's chunks, always select the same
data. A read that selects merge-queue data adds a
marker to every etag it computes, so an etag from such a read never equals one from a read that doesn't, even for a
pull request that was never queued. Changing either the per-read option or the host's setting therefore costs one
full read per held target, and a row held without the data is read in full again to gain it. A read that doesn't
select it computes the etag it did before merge-queue data existed.

`getPullRequestsBatch` and `getPullRequestsForBranches` also take `checkRuns`, off by default, which reads the head
commit's individual checks onto each row on GitHub and GitHub Enterprise: `checkRuns`, one `PullRequestCheckRun` per
check run or commit status (`kind`, `name`, `workflowName`, `status`, `conclusion`, `url`, `required`, `startedAt`,
`completedAt`, `hasLog`, and an opaque `id`), empty when the head has no checks. Every other provider ignores it, and the
host can't turn it on for every read. `required` is read on github.com only, and only by `getPullRequestsBatch`: the
branch read's query doesn't know the pull request numbers it needs, so its rows, including those it settles through the
batch read, leave it `undefined`. The first 100 checks come with the row; a head with more costs one more request per
further 100, up to 500, read through the head commit itself, so every page belongs to the same commit. Past 500, or
when a further page fails, the row is set `checkRunsTruncated` with the checks read so far. A field-level error under
the checks keeps the row rather than failing the pull request. One that loses only a check's detail (say, its workflow
refused to a token without Actions read access, which leaves `workflowName` unset) leaves the row complete; one that
loses a whole check sets it `checkRunsTruncated`, with the checks that arrived and paging on. An error on the checks'
connection itself still fails the pull request, since it nulls the whole rollup. `isRequired` can't be
null, so an error there loses its check. None of these is verified live, as GitHub hasn't been seen to raise one there.
Measured on github.com, 8 aliased pull requests with 70 checks cost 1
point and 808 nodes, about 200 ms more than a rollup-only read. By GitHub's rate-limit formula a 25-target batch goes
from 125 requests (1 point) to 150 (2 points), and the cheap check adds one connection per pull request. `isRequired`
showed no measurable cost, though it was measured only on a repository without required checks. With `checkRuns` the
batch read's cheap check selects each check's kind, name, status, conclusion and what its `id` is built from, and both
reads make them etag inputs, so a check that fails or finishes while the rollup and update time stay the same still
reads as changed, and so does a check re-run to the same result, which is a new check run with a new `id`. The cheap
check pages through the same checks as the full read, up to the same 500, at the same one request per further 100.
Both fold them into one 64-bit hash with their count, plus a mark when the row is `checkRunsTruncated`, so the etag
stays the same length at any number of checks, and a hash collision (about 2^-64) is the only way a change can hide.
Only a check lost to an error the cheap check can't hit (an `isRequired` error) makes the two disagree, so such a pull
request is read in full on every check while the error lasts. Like merge-queue data, the option adds a marker to every
etag it computes, so switching it costs each held target one full read.

`getPullRequestCheckLogs` reads the tail of each check's log on GitHub and GitHub Enterprise. A target is
`{ key, owner, repo, checkRunId }`, where `checkRunId` is a `PullRequestCheckRun.id` exactly as a `checkRuns` read
returned it; any other provider refuses (`unsupported` + `fetchFailed`). It has the batch reads' result contract: rows
echo the caller's `key`; a duplicate key, an id no read returned, or a `tailLines` that isn't an integer from 1 to
2000 (default 200) refuses the whole call; and a target whose read fails (auth, rate limit, network, an unmappable
answer) is dropped with a warning naming it in `targetKeys` and `fetchFailed`. Every returned row carries exactly one
of `log` (`text`, `lineCount`, `truncated`, `source`) or `unavailable`. An Actions job returns its job log
(`source: 'actions-job-log'`), its last `tailLines` lines with `\r\n` read as `\n`; when the log is longer than the
256 KiB read, the partial first line is dropped and `truncated` is set. Any other check run returns its output
(`source: 'check-run-output'`): its title, summary and text, joined by blank lines and tailed the same way. A commit
status, a check run without output, and an Actions job whose log storage has nothing (a skipped job) answer
`unavailable: 'no-log'`. When the API has no log for a job, the job itself is read once more: still running answers
`'log-not-ready'`, finished answers `'log-expired'`, and a job the API doesn't know answers `'no-log'`. Those two
reasons were not verified live. On Node, an Actions log costs one REST request (the REST budget, not GraphQL points),
whose redirect isn't followed, then two requests to the log storage, which carry no token, aren't rate-limited, and
download at most 256 KiB. A web host (`isWeb`) can't read a redirect's target, so it follows it and streams the whole
log, keeping the last 256 KiB; that path was not verified live either, and there a skipped job's missing log reads as
`'log-expired'`. A storage that answers a ranged request with the whole log is streamed the same way. Either stream
stops past 20 MiB and answers `unavailable: 'log-too-large'`, since the bytes it read are the log's middle, not its
end. Targets are read in chunks of 25, up to 6 chunks at once. Within a chunk at most 4 Actions logs are read at a
time, and the output of its other check runs takes one GraphQL request (1 point). A status costs no request. Log text is returned raw (an Actions log keeps its
timestamps and `##[group]` markers) and is untrusted: it is whatever the workflow printed.

`getPullRequestActivity` reads the new reviews, inline review comments and conversation comments on each pull request
on GitHub and GitHub Enterprise. A target is `{ key, owner, repo, number, cursor? }`; any other provider refuses
(`unsupported` + `fetchFailed`). It has the batch reads' result contract: rows echo the caller's `key`; a duplicate
key, an empty owner or repo, a non-positive `number`, a cursor no read returned, or a `limit` that isn't an integer
from 1 to 100 (default 30) refuses the whole call; and a target whose read fails is dropped with a warning naming it in
`targetKeys` and `fetchFailed`. A pull request (or repository) that doesn't exist answers `{ key, notFound: true }` with
no items and the cursor sent (or `''`). Every other row carries `items` in GitHub's timeline order, an opaque
`cursor` to send back as the target's `cursor`, and `hasMore`. `limit` counts timeline items, reviews and
conversation comments; each review is followed by its inline comments (`review-comment`, the first 20, with
`commentsTruncated` set on the review when it has more). A reply in an existing inline thread arrives as a review of its own, usually with an empty body, whose
comment names the comment it answers in `inReplyTo`. Without a cursor the read is a baseline: the newest `limit` items,
`hasMore` false, and a cursor after them (after the pull request's creation when it has none). With one, it returns
what was published after it, `limit` at a time in GitHub's timeline order; on `hasMore`, read again with the returned
cursor. An item's time, its `publishedAt`, is when it was published: a review's submission (a review drafted earlier
and submitted later counts from its submission, which is what GitHub's `since` filters on), a conversation comment's
publication, and for an inline comment its review's. The cursor records a time and the items at or after it already
returned, so an item is never returned twice and one published in the same second later is still seen: the newest
item's time when the page is complete; when it is cut, the last item's time, or for a review drafted earlier when it
was drafted, never before the cursor sent, since GitHub orders the timeline by creation rather than publication. A page
with nothing new on it is read past in the same call, up to 4 more pages; only past those does `hasMore` come back with
the cursor sent. Edits are not seen: an item edited after it was returned never comes back. Pending reviews (the viewer's own
drafts) are skipped. `byViewer` says the connection's own account wrote the item; `author` is absent for a deleted
account. It takes one GraphQL request per 25 targets, up to 6 at once, plus one per page read past, which follow their
request one after another; GitHub
charges for the page size asked for rather than the items returned, which at the defaults is estimated at about 1
point per pull request. A new comment or review moves the pull request's update time, so a caller
can gate this read on a batch read's `etag` or `updatedDate`; that was not verified for every kind of activity.

`getPullRequestsForCommits` answers "which pull request does each of these commits belong to" for N commits of one
repository (`owner`, `repo` and, on Azure DevOps, `project`), echoed under each commit's `sha`. A row with a
`pullRequest` found one; a row without one is a resolved none (the host answered, or the SHA is the working tree's
all-zero one, which is never sent), which a caller may cache per SHA; a SHA whose read failed has no row, and the call
sets `fetchFailed` with a warning naming it in `targetKeys`. Bitbucket Cloud answers `404` alike for a commit it doesn't
have (an unpushed one) and for a repository it doesn't have, so its `404` is a none only once another commit of the
repository answered, in the same call, whatever settled first, or in an earlier lookup with the same token;
until then the SHA fails on its own, and a `404` never stops the call. So on Bitbucket Cloud a caller shouldn't pass
commits the remote doesn't have (unpushed ones): a window made only of those can't resolve. An answer without a list,
or with `repo_indexed: false`, means the repository's pull request links aren't indexed yet: it fails the SHA, never
as a none, and stops the call as the missing commit links app does. Every SHA must be a full 40-character commit SHA
in either letter case: anything else, a branch name or a short SHA included, refuses the whole call with a warning,
since a ref the host can't resolve as a commit would otherwise come back as a cacheable none. It takes
`cancellation`, with `searchPullRequestsPage`'s contract: an aborted read sends nothing more and rejects with a
`CancellationError`.

A commit that belongs to several pull requests resolves to the one the single-commit lookup picks, each host its own
way, which the batch keeps rather than normalizes:

| Host                   | Pull request a commit with several resolves to                                                                                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub/GHE             | Of the two most recently updated GitHub associates with the commit (a fork's only when the fork is `owner`'s): `owner`'s own (ignoring case), then a merged one, then the most recently updated. A third is never considered. |
| GitLab                 | Of the first page GitLab lists: an open one, then the most recently updated.                                                                                                                                                  |
| Bitbucket Cloud and DC | Of the first page the host lists: the most recently updated.                                                                                                                                                                  |
| Azure DevOps           | The first the pull request query lists.                                                                                                                                                                                       |

Request cost for N commits, each fan-out run with bounded concurrency:

| Host                   | Requests                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub/GHE             | ⌈N / 25⌉ aliased GraphQL requests.                                                                                                                        |
| Azure DevOps           | ⌈N / 100⌉ pull request queries (the query takes a list of commits; Azure DevOps documents no limit on it), then one read per distinct pull request found. |
| GitLab                 | One project lookup (kept per token), then N.                                                                                                              |
| Bitbucket Cloud and DC | N.                                                                                                                                                        |

There is no cap on N. After the first rate limit or refused credential in a call, the requests it hasn't sent yet are
never sent: their SHAs fail with that reason, under one warning. A `403` stops the call the same way when none of its
SHAs has answered yet, since it is then the repository's refusal, which every SHA would meet; its SHAs fail under one
warning, scoped to the repository on a host that can check the credential (see §6) and the connection's on GitLab. A
`403` after a SHA answered is that commit's own and stops nothing. A credential refused after some SHAs answered is
still the credential's failure: the SHAs it failed carry the connection's `auth` warning, not a scoped one, and it runs
the credential's recovery once for the call. Bitbucket Cloud stops the same way at the first commit it refuses because
the pull request commit links app isn't installed, which every commit then answers, fails the call with a warning that
names the app, and shows the host's `onBitbucketCommitLinksAppMissing` notice once. The reads are a strict form of the
single-commit lookup's own (one that throws on a failed request where the lookup answers `undefined`, so a failure is
never a resolved none), and a host without one reports the surface `unsupported`. Rows are that lookup's (the `point`
projection, without `authoredByMe` or `viewer`). It is uncached and bypasses
`IntegrationCacheProvider.getPullRequestForSha`.

The integration's single-commit lookup (`getPullRequestForCommit`) never caches a failure as a commit without a pull
request, and backs off from asking again: after a failed lookup it sends no request, spends no strike and shows no
notice, and answers `undefined` (or, with `throwOnError`, rejects with a `LookupBackedOffError`) for 30 seconds
after the first failure, doubling with each consecutive failure up to 10 minutes, or until a rate limit's reset time
when the host gives one. A server error, a network failure (a transport `TimeoutError` included), a cancellation whose reason is `timeout`, a
rate limit, Bitbucket Cloud's
missing commit links app or links not indexed yet, a failed GitLab project lookup, and an API client that failed to
load back off the repository; every other failure (Bitbucket
Cloud's `404` before the repository answered, a `403` or another `4xx`, an unrecognized failure) backs off only that
commit. Once a Bitbucket Cloud repository answered for the token, a `404` there is a commit without a pull
request, cached and not backed off. A refused credential (`401`) and any other cancellation never back off, so a
host `fetch` that enforces its own deadline by aborting with a plain `AbortError` reads as a cancellation and is asked
again.
The backoff is kept per credential and host, is cleared by a lookup that succeeds and by a disconnect, reconnect or
refresh, and is bypassed by `expiryOverride: true`. An answer already cached is served during a backoff. GitLab's project lookup backs
off the same way for every read of the project, so for that long a read that answers `undefined` for a failed lookup
(a commit's author, the repository's issues) answers it without asking. The merge request lookup and the repository
metadata read instead never keep a failed lookup as a missing project: the merge request lookup fails on it, and the
repository metadata read (`getRepositoryMetadata`) answers `undefined` without keeping that answer. During the backoff
they send no request, and they ask again once it has passed; `expiryOverride: true` bypasses the backoff for
both. A `401` of the project lookup backs off only the reads that swallow it; these two still ask, so that its refusal
reaches the credential's recovery. The token-scoped read (§10) rejects on a failed lookup and is never backed off.
`getPullRequestsForCommits` is not backed off.

`getCurrentAccount` answers who a connection is signed in as. It returns a single `account?` rather than
`items`, and `account` is never absent without a warning: no session, a failed request, or a provider that refuses
(see §8). Jira Cloud answers with the first site's account, since an Atlassian account id is the same on every site. It goes through the host-supplied
`IntegrationManagerCacheProvider.getCurrentAccount` cache rather than adding a second one.

That account is not always how a pull request names the same person. Azure DevOps Server gives one person a
different identity id in each collection than at the server level, and a pull request's `author`, `reviewRequests`
and `latestReviews` carry the collection's. So the pull request reads resolve the current account per row, and every
row whose `authoredByMe` was resolved also carries `viewer`, the identity it was matched against: per collection on
Azure DevOps Server, the account itself everywhere else. To tell whether a review was requested from the current
user, or which review is theirs, compare the reviewer entries against `viewer`, not against `getCurrentAccount`. A row
whose identity couldn't be resolved has neither field, and its authorship is unknown rather than `false`; on Azure
DevOps it also says so (see `viewerUnresolved` below).

Azure DevOps (Services, per organization) and Azure DevOps Server (per collection) work items carry `viewer` the same
way: the identity a work item's `author` and `assignees` were read with, which is what "assigned to me" and "authored
by me" compare against. Every other provider's issues have none, and are matched against `getCurrentAccount`.

On Azure DevOps and Azure DevOps Server, that identity is read from the organization's `ConnectionData`, which a read
that only enriches its rows with it waits on for at most 10 seconds. When that read fails, answers without an identity
or doesn't answer in time, a pull request or work item row that names someone carries `viewerUnresolved: true` instead
of `viewer` (and, on a pull request, `authoredByMe`): nobody can be matched against its people, `getCurrentAccount`
included, since on those hosts that account's id is the one that may not match. Treat such a row's "mine" questions as
unknown, not as "no". A later read resolves it once the organization answers; one that never does stays unresolved until
its request fails at the transport (the host's `fetch` timeout; about 5 minutes on Node's) or the connection re-syncs,
since reads don't wait on the same hung request again. `viewerUnresolved` is set on no other row, so a row with neither
field still means what it did: a provider with no per-row identity, or a read that resolved none for another reason. The
account-wide pull request reads (`listPullRequestsPage` and the sweeps without `repos`) and a relationship search are
different: they need the identity to filter by, so they wait on it without that bound, and an organization whose
identity can't be read is reported as a failed scope with its rows left out, never as marked rows.

### Field presence

Every pull request and issue row carries `projection`, naming the read that produced it: `point` (a single-item
read), `search` and `search-summary` (the filtered search, and on the host its "my pull requests" and issue searches),
`text-search` (the host's free-text `searchPullRequests`), `account` and `account-summary` (the account-wide list and
sweeps, `account` being a sweep's `includeReviews`, and a tracker's "my issues"), `repos` and `repos-summary` (the
repository-scoped list and sweeps), `project` (a tracker project's issues: `listIssueTrackerIssuesPage`,
`getIssuesForProject`), and `batch` (`getPullRequestsBatch`, `getPullRequestsForBranches`, `getIssuesBatch`).
`getPullRequestsForCommits` rows carry `point`, the single-commit lookup's tag, since they are its rows. Issues
have no `-summary` reads; `broadenIssues` rows carry the tag of the read that served each org. The tag names a read,
not a field set: the same tag can carry different fields on different providers.

Which fields a row carries depends on that read. A field it never fetched is `undefined`, but so is a fetched field that
is empty, and provider-apis' converters still fill a few placeholders (see
[Every other provider](#every-other-provider)), so neither a missing nor a present value says what the read fetched.
`getPullRequestFieldPresence(row)` and `getIssueFieldPresence(row)` answer it per field group:

- `fetched` — the read asked for it and surfaces it, so an empty value means "none".
- `not-requested` — this read didn't ask for it, or doesn't surface it faithfully. **Ignore the value even when one is
  present**; another read may supply it. When merging rows from several reads, take each group from a row that
  fetched it.
- `unavailable` — this host can't supply it on this read.

Both return `undefined` for an untagged row, and for a tag the row's provider never produces. The serialized copies
(`serializePullRequest`, `serializeIssue`) drop fields a table can call fetched, so they carry no tag.

A group is `fetched` only if every field in it is. Pull request groups: `description` (`body`), `reviews`
(`latestReviews`), `reviewRequests` (who is requested; each request's `isCodeOwner` is set only by GitLens' own GitHub
reads, and is `undefined` elsewhere), `reviewDecision`, `assignees`, `labels`, `checks` (`statusCheckRollupState`), `mergeable`
(`mergeableState`), `diffStats` (`additions`, `deletions`, `filesChanged`), `commitCount`, `comments` (`commentsCount`),
`reactions` (`thumbsUpCount`), `access` (`viewerCanUpdate` and `repository.accessLevel`), `authoredByMe` (with `viewer`,
the identity it was matched against), `stack`, `milestone`, `mergeQueue` and `checkRuns` (`checkRuns` and
`checkRunsTruncated`). `statusCheckRollupState`, `commitCount`
and `viewerCanUpdate` live on the `PullRequest` class every row is, not on the `PullRequestShape` type. Issue groups:
`description` (`body`, and `bodyField` where the provider sets it, so take both from the same row), `assignees`,
`labels`, `comments` (`commentsCount`), `reactions` (`thumbsUpCount`), `access` (`repository.accessLevel`) and
`milestone` (on Linear, the issue's project milestone).

Each table below covers a cloud host and its self-managed variant: where a cell reads `cloud / self-managed` the two
differ, and `—` means that host never produces the tag.

#### GitHub and GitHub Enterprise

<!-- field-presence: pull-requests -->

| Group          | point                 | search                | search-summary        | text-search           | account               | account-summary       | repos                   | repos-summary | batch                 |
| -------------- | --------------------- | --------------------- | --------------------- | --------------------- | --------------------- | --------------------- | ----------------------- | ------------- | --------------------- |
| description    | fetched               | fetched               | fetched               | fetched               | fetched               | fetched               | fetched                 | fetched       | fetched               |
| reviews        | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | not-requested           | not-requested | fetched               |
| reviewRequests | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | not-requested           | not-requested | fetched               |
| reviewDecision | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | not-requested           | not-requested | fetched               |
| assignees      | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | fetched                 | fetched       | fetched               |
| labels         | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | fetched                 | fetched       | fetched               |
| checks         | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | fetched / not-requested | not-requested | fetched               |
| mergeable      | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | fetched                 | fetched       | fetched               |
| diffStats      | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | fetched                 | fetched       | fetched               |
| commitCount    | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | fetched                 | not-requested | fetched               |
| comments       | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | fetched                 | fetched       | fetched               |
| reactions      | not-requested         | not-requested         | not-requested         | not-requested         | not-requested         | not-requested         | fetched                 | fetched       | not-requested         |
| access         | not-requested         | fetched               | not-requested         | fetched               | fetched               | not-requested         | not-requested           | not-requested | fetched               |
| authoredByMe   | not-requested         | not-requested         | not-requested         | not-requested         | not-requested         | not-requested         | not-requested           | not-requested | not-requested         |
| stack          | fetched / unavailable | fetched / unavailable | fetched / unavailable | fetched / unavailable | fetched / unavailable | fetched / unavailable | not-requested           | not-requested | fetched / unavailable |
| milestone      | fetched               | fetched               | fetched               | fetched               | fetched               | fetched               | fetched                 | fetched       | fetched               |
| mergeQueue     | fetched / unavailable | fetched / unavailable | fetched / unavailable | fetched / unavailable | fetched / unavailable | fetched / unavailable | not-requested           | not-requested | fetched / unavailable |
| checkRuns      | not-requested         | not-requested         | not-requested         | not-requested         | not-requested         | not-requested         | not-requested           | not-requested | fetched               |

<!-- field-presence: issues -->

| Group       | point   | search  | account | repos         | batch   |
| ----------- | ------- | ------- | ------- | ------------- | ------- |
| description | fetched | fetched | fetched | not-requested | fetched |
| assignees   | fetched | fetched | fetched | fetched       | fetched |
| labels      | fetched | fetched | fetched | fetched       | fetched |
| comments    | fetched | fetched | fetched | fetched       | fetched |
| reactions   | fetched | fetched | fetched | fetched       | fetched |
| access      | fetched | fetched | fetched | not-requested | fetched |
| milestone   | fetched | fetched | fetched | fetched       | fetched |

The cells that aren't obvious from the projection names:

- `account`, `account-summary` and `batch` rows are GitLens' own, the same rows `search` and `search-summary` return,
  so they read like them. That includes `reviewDecision`: where GitHub reports none (the repository requires no
  review), the row has none either, even while a review is requested.
- `repos` rows come from provider-apis, which drops dismissed reviews and code-owner review requests, derives the
  review decision from what is left, and doesn't read `repository.accessLevel`. It does select reactions, which
  GitLens' own reads don't. Its comment count is issue comments only, where `search` counts review
  comments too. On GitHub Enterprise it reads check runs only from server 3.0 on, which the table can't see.
- `authoredByMe` needs the current account, which a read may fail to resolve, so it is never `fetched`.
- `stack` and `mergeQueue` are selected only against github.com, and `mergeQueue` only by a read that asks for it
  (`mergeQueue: true` on the manager read) or, when the read says nothing, a host whose
  `ConfigProvider.getPullRequestReadOptions()` answers `mergeQueue: true`. The `mergeQueue` cells in the tables read
  `fetched` for such a read; for any other read every GitHub.com row answers `not-requested`, which
  `getPullRequestFieldPresence` derives from the row (GitHub's `isMergeQueueEnabled` is non-null, so a row whose read
  selected the merge-queue data always has `mergeQueueRequired` set). A row without `mergeQueue` where the group is
  `fetched` is not queued; `isPullRequestInMergeQueue(pr)` answers that for an open pull request. Its
  `estimatedMergeAt` is GitHub's estimate of the time remaining, fixed to a date when the row was read, so it may be
  in the past on a row held a while, and its `position` is 1-based in enqueue order.
- The `mergeQueue` group also covers `mergeQueueRequired` (the base branch accepts the pull request only through a
  merge queue; `false` is an answer, `undefined` not read) and `mergeQueueRemoval` (`{ reason, removedAt }`: the
  latest removal from the queue, set only while it is the pull request's latest merge-queue event and didn't merge it).
  `reason` is GitHub's own string, passed through (`failed_checks`, `manual`, others undocumented); classify it with
  `getPullRequestMergeQueueRemovalKind` (`failed`, `manual`, `other`). A removal stays on the row however much later
  the pull request changes, so ask `isPullRequestMergeQueueRemovalCurrent(pr)` whether it still describes it: open,
  not queued, and not updated since. Any later update clears it — a comment or a label as well as a push — because
  GitHub's timeline orders commits by commit date, not push time, so it can't say whether a push followed the
  removal; GitHub's removal itself doesn't move the update time.
- `checkRuns` is read only by the batch reads, and only for a read that asks for it (`checkRuns: true`; see §4). The
  `batch` cells read `fetched` for such a read; a `batch` row without `checkRuns` answers `not-requested`, which
  `getPullRequestFieldPresence` derives from the row, since a read that selected check runs always sets it.
- `labels` carries at most 50 labels on GitLens' own rows and 100 on `repos` rows; a pull request with more reports
  only the first 50 or 100. Each label's `color` is GitHub's hex, without `#` on
  GitLens' own rows and with it on `repos` rows, as for issues.
- Cost of the full fragment's `labels(first: 50)`: one more connection per full row. By GitHub's rate-limit formula (a
  request per connection per parent node, summed, divided by 100 and rounded, minimum 1) a 30-row full search page
  goes from 121 requests (1 point) to 151 (2 points), a 25-target batch read from 100 to 125 (1 point), and the filtered
  search's costliest page, ten facets of 2 full rows, from 90 to 110 (1 point). Lite rows and the cheap check don't pay
  it. Measured against `org:microsoft is:pr is:open` on 2027-01-02, 20 full rows took 3.9–5.6s with labels and
  4.1–5.6s without, so the filtered search's time budget holds.
- Cost, which only a read that selects merge-queue data pays (any other pays nothing; see the per-read `mergeQueue`
  option in §4): the merge-queue selection adds one connection per
  pull request (`timelineItems(last: 1)`), one more request per pull request read: a 30-row full search page goes
  from 151 requests (2 points) to 181 (2 points), a 100-row lite page from 1 to 101 (1 point either way), a 25-target
  batch read from 125 to 150 (2 points), and the cheap check's 25 targets from 0 or 25 (with `'checks'`) to 25 or 50
  (1 point either way). The filtered search's pages are bounded per document (20 full rows, 100 lite rows, across all
  facets), so every page of it costs 1 point either way: its costliest, ten facets of 2 full rows or of 10 lite rows,
  goes from 110 requests to 130 and from 10 to 110.

#### Every other provider

What holds for all of them:

- **`summary` and `includeReviews` change nothing.** Only GitHub's reads have a lighter projection, so every other
  provider answers a `-summary` read, or an account-wide sweep without `includeReviews`, with the same fields as the
  full one. The rows still carry the tag of the read that was asked for, and the two tags have the same cells.
- **`reviewDecision` is never `fetched`.** Only GitHub reports a review decision. Elsewhere the row's decision is
  derived from its reviewers' states, which ignores the host's own approval rules (GitLab's approval rules, Azure
  DevOps' branch policies, Bitbucket's merge checks), so derive one from `reviews` and `reviewRequests` instead.
- **`access` and `authoredByMe` are never `fetched`**: no other host's read sets `repository.accessLevel`, and the
  current account may not resolve. No other host has stacks, and no other host's merge queue (GitLab's merge trains
  included) is read yet, so `mergeQueue` is `unavailable` everywhere else, and so is `checkRuns`.
- **Substitutions.** Azure DevOps has no pull request assignees: both of its converters fill `assignees` with the
  reviewers, which `reviews` and `reviewRequests` already hold, so `assignees` is `unavailable` there. Votes are not
  reactions: a Jira issue's or Trello card's votes, and a Bitbucket issue's, land in `thumbsUpCount` (and read 0
  where voting is off), so `reactions` is `unavailable` for them. A GitLab upvote is a thumbs-up award, so it counts,
  and so does an Asana like, which is a thumbs-up on the task.
- **Placeholders.** GitLens' own reads leave a field they didn't fetch `undefined`, but provider-apis' converters,
  which GitLens doesn't own, still fill some: Bitbucket's and Bitbucket Data Center's `mergeableState` is a literal
  Mergeable, GitLab turns a null count into 0, and an Azure DevOps work item's
  `thumbsUpCount` is 0 (GitLens' own batch read of one leaves it `undefined`). Each is `not-requested` or
  `unavailable` in the tables.

<!-- field-presence: gitlab-pull-requests -->

| Group          | point         | search                  | text-search   | account                 | account-summary         | repos                   | repos-summary           | batch                   |
| -------------- | ------------- | ----------------------- | ------------- | ----------------------- | ----------------------- | ----------------------- | ----------------------- | ----------------------- |
| description    | not-requested | fetched                 | not-requested | fetched                 | fetched                 | fetched                 | fetched                 | fetched                 |
| reviews        | not-requested | fetched                 | not-requested | fetched                 | fetched                 | fetched                 | fetched                 | fetched                 |
| reviewRequests | not-requested | fetched                 | not-requested | fetched                 | fetched                 | fetched                 | fetched                 | fetched                 |
| reviewDecision | not-requested | not-requested           | not-requested | not-requested           | not-requested           | not-requested           | not-requested           | not-requested           |
| assignees      | not-requested | fetched                 | not-requested | fetched                 | fetched                 | fetched                 | fetched                 | fetched                 |
| labels         | not-requested | not-requested           | not-requested | not-requested           | not-requested           | not-requested           | not-requested           | not-requested           |
| checks         | not-requested | fetched                 | not-requested | fetched                 | fetched                 | fetched                 | fetched                 | fetched                 |
| mergeable      | not-requested | fetched                 | not-requested | fetched                 | fetched                 | fetched                 | fetched                 | fetched                 |
| diffStats      | not-requested | not-requested           | not-requested | not-requested           | not-requested           | not-requested           | not-requested           | not-requested           |
| commitCount    | not-requested | not-requested           | not-requested | not-requested           | not-requested           | not-requested           | not-requested           | not-requested           |
| comments       | not-requested | fetched / not-requested | not-requested | fetched / not-requested | fetched / not-requested | fetched / not-requested | fetched / not-requested | fetched / not-requested |
| reactions      | not-requested | fetched                 | not-requested | fetched                 | fetched                 | fetched                 | fetched                 | fetched                 |
| access         | not-requested | not-requested           | not-requested | not-requested           | not-requested           | not-requested           | not-requested           | not-requested           |
| authoredByMe   | not-requested | not-requested           | not-requested | not-requested           | not-requested           | not-requested           | not-requested           | not-requested           |
| stack          | unavailable   | unavailable             | unavailable   | unavailable             | unavailable             | unavailable             | unavailable             | unavailable             |
| milestone      | not-requested | fetched                 | not-requested | fetched                 | fetched                 | fetched                 | fetched                 | fetched                 |
| mergeQueue     | unavailable   | unavailable             | unavailable   | unavailable             | unavailable             | unavailable             | unavailable             | unavailable             |
| checkRuns      | unavailable   | unavailable             | unavailable   | unavailable             | unavailable             | unavailable             | unavailable             | unavailable             |

<!-- field-presence: gitlab-issues -->

| Group       | point                   | account       | repos                   | batch                   |
| ----------- | ----------------------- | ------------- | ----------------------- | ----------------------- |
| description | fetched                 | fetched       | fetched                 | fetched                 |
| assignees   | fetched                 | fetched       | fetched                 | fetched                 |
| labels      | fetched                 | fetched       | fetched                 | fetched                 |
| comments    | fetched / not-requested | fetched       | fetched / not-requested | fetched / not-requested |
| reactions   | fetched                 | fetched       | fetched                 | fetched                 |
| access      | not-requested           | not-requested | not-requested           | not-requested           |
| milestone   | fetched                 | not-requested | fetched                 | fetched                 |

- The point reads and the free-text search are GitLens' own, and leave everything but the merge request's identity,
  refs and dates off the row, including the description they select. Every other read is provider-apis'.
- provider-apis turns a null count into 0. GitLab's schema makes the diff stats, the commit count and the comment
  count nullable, so diff stats and commit counts are never `fetched`. GitLab.com's comment count resolver answers 0
  rather than null, so its comment count is; a self-managed version's isn't known to. The account-wide issue read is
  REST, whose comment count is always a number.
- The account-wide issue read's REST normalizer drops the milestone the response carries, so `milestone` is
  `not-requested` on `account`, though the host's "my issues" read, which shares the tag, reads it over GraphQL. It is
  also `not-requested` on GitLens' own merge request reads.

<!-- field-presence: azure-pull-requests -->

| Group          | point         | search        | search-summary    | text-search   | account       | account-summary | repos         | repos-summary | batch         |
| -------------- | ------------- | ------------- | ----------------- | ------------- | ------------- | --------------- | ------------- | ------------- | ------------- |
| description    | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | fetched       |
| reviews        | fetched       | fetched       | — / fetched       | fetched       | fetched       | fetched         | fetched       | fetched       | fetched       |
| reviewRequests | fetched       | fetched       | — / fetched       | fetched       | fetched       | fetched         | fetched       | fetched       | fetched       |
| reviewDecision | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested |
| assignees      | unavailable   | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable   |
| labels         | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested |
| checks         | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested |
| mergeable      | fetched       | fetched       | — / fetched       | fetched       | fetched       | fetched         | fetched       | fetched       | fetched       |
| diffStats      | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested |
| commitCount    | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested |
| comments       | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested |
| reactions      | unavailable   | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable   |
| access         | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested |
| authoredByMe   | not-requested | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested |
| stack          | unavailable   | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable   |
| milestone      | unavailable   | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable   |
| mergeQueue     | unavailable   | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable   |
| checkRuns      | unavailable   | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable   |

<!-- field-presence: azure-issues -->

| Group       | point         | search            | account     | repos       | batch       |
| ----------- | ------------- | ----------------- | ----------- | ----------- | ----------- |
| description | fetched       | — / fetched       | fetched     | fetched     | fetched     |
| assignees   | fetched       | — / fetched       | fetched     | fetched     | fetched     |
| labels      | not-requested | — / not-requested | fetched     | fetched     | fetched     |
| comments    | fetched       | — / fetched       | fetched     | fetched     | fetched     |
| reactions   | unavailable   | — / unavailable   | unavailable | unavailable | unavailable |
| access      | unavailable   | — / unavailable   | unavailable | unavailable | unavailable |
| milestone   | unavailable   | — / unavailable   | unavailable | unavailable | unavailable |

- Azure truncates the description of a pull request it lists (to 400 characters), so only the batch reads, which
  fetch each pull request by id, have it. GitLens' own point reads leave it off the row.
- The point read and Azure DevOps Server's work item search use GitLens' own converter, which drops the tags.
- Work items belong to a project, not a repository, so `access` is `unavailable`.

<!-- field-presence: bitbucket-pull-requests -->

| Group          | point                   | search        | search-summary    | text-search   | account       | account-summary | repos         | repos-summary | batch                   |
| -------------- | ----------------------- | ------------- | ----------------- | ------------- | ------------- | --------------- | ------------- | ------------- | ----------------------- |
| description    | fetched                 | fetched       | — / fetched       | fetched       | fetched       | fetched         | fetched       | fetched       | fetched                 |
| reviews        | not-requested / fetched | fetched       | — / fetched       | fetched       | fetched       | fetched         | fetched       | fetched       | fetched                 |
| reviewRequests | not-requested / fetched | fetched       | — / fetched       | fetched       | fetched       | fetched         | fetched       | fetched       | fetched                 |
| reviewDecision | not-requested           | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested           |
| assignees      | unavailable             | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable             |
| labels         | not-requested           | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested           |
| checks         | not-requested           | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested           |
| mergeable      | not-requested           | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested           |
| diffStats      | not-requested           | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested           |
| commitCount    | not-requested           | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested           |
| comments       | not-requested / fetched | fetched       | — / fetched       | fetched       | fetched       | fetched         | fetched       | fetched       | not-requested / fetched |
| reactions      | unavailable             | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable             |
| access         | not-requested           | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested           |
| authoredByMe   | not-requested           | not-requested | — / not-requested | not-requested | not-requested | not-requested   | not-requested | not-requested | not-requested           |
| stack          | unavailable             | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable             |
| milestone      | unavailable             | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable             |
| mergeQueue     | unavailable             | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable             |
| checkRuns      | unavailable             | unavailable   | — / unavailable   | unavailable   | unavailable   | unavailable     | unavailable   | unavailable   | unavailable             |

<!-- field-presence: bitbucket-issues -->

| Group       | point         | account       |
| ----------- | ------------- | ------------- |
| description | fetched       | fetched       |
| assignees   | fetched       | fetched       |
| labels      | unavailable   | unavailable   |
| comments    | not-requested | not-requested |
| reactions   | unavailable   | unavailable   |
| access      | not-requested | not-requested |
| milestone   | unavailable   | unavailable   |

- Bitbucket Cloud's point and batch reads are GitLens' own, which drop the comment count. The point read for a commit
  selects `+values.*`, which isn't known to bring the participants the reviews come from as the other point reads'
  selections do, so the point reads don't promise them.
- Bitbucket Cloud's issues are its deprecated tracker, which the facade refuses; only the host's own `getIssue` and
  `searchMyIssues` read them. Bitbucket Data Center has no issues.
- Bitbucket Data Center reports a pull request's comment count in its `properties`; a pull request without one there
  reads as having none.

<!-- field-presence: jira-issues -->

| Group       | point         | search        | account       | project       | batch                   |
| ----------- | ------------- | ------------- | ------------- | ------------- | ----------------------- |
| description | fetched       | fetched       | fetched       | fetched       | fetched                 |
| assignees   | fetched       | fetched       | fetched       | fetched       | fetched                 |
| labels      | fetched       | fetched       | fetched       | fetched       | fetched                 |
| comments    | not-requested | not-requested | not-requested | not-requested | fetched / not-requested |
| reactions   | unavailable   | unavailable   | unavailable   | unavailable   | unavailable             |
| access      | unavailable   | unavailable   | unavailable   | unavailable   | unavailable             |
| milestone   | unavailable   | unavailable   | unavailable   | unavailable   | unavailable             |

<!-- field-presence: linear-issues -->

| Group       | point         | account       | project       | batch         |
| ----------- | ------------- | ------------- | ------------- | ------------- |
| description | fetched       | fetched       | fetched       | fetched       |
| assignees   | fetched       | fetched       | fetched       | fetched       |
| labels      | fetched       | fetched       | fetched       | fetched       |
| comments    | not-requested | not-requested | not-requested | not-requested |
| reactions   | not-requested | not-requested | not-requested | not-requested |
| access      | unavailable   | unavailable   | unavailable   | unavailable   |
| milestone   | fetched       | fetched       | fetched       | fetched       |

<!-- field-presence: trello-issues -->

| Group       | point         | project       |
| ----------- | ------------- | ------------- |
| description | not-requested | not-requested |
| assignees   | fetched       | fetched       |
| labels      | fetched       | fetched       |
| comments    | fetched       | fetched       |
| reactions   | unavailable   | unavailable   |
| access      | unavailable   | unavailable   |
| milestone   | unavailable   | unavailable   |

<!-- field-presence: asana-issues -->

| Group       | point         | account       | project       |
| ----------- | ------------- | ------------- | ------------- |
| description | fetched       | fetched       | fetched       |
| assignees   | fetched       | fetched       | fetched       |
| labels      | fetched       | fetched       | fetched       |
| comments    | not-requested | not-requested | not-requested |
| reactions   | fetched       | fetched       | fetched       |
| access      | unavailable   | unavailable   | unavailable   |
| milestone   | unavailable   | unavailable   | unavailable   |

- Tracker issues belong to no repository, so `access` is `unavailable`.
- provider-apis' Jira converter counts the comments embedded in the issue rather than reading their total, so only
  Jira Cloud's batch read, which is GitLens' own by-key read, has a comment count. Jira Data Center's batch read goes
  through provider-apis.
- provider-apis' Linear fragment selects the first ten labels, and no comments or reactions: `labels` is `fetched`, but
  an issue with more than ten reports only ten.
- A Trello card's description is never read. Trello has no batch or account-wide read.
- An Asana task's tags are its labels and its likes, a thumbs-up on the task, its reactions. Its comments are stories, which a task doesn't
  count, so reading them would cost a request per task. Asana has no batch read.

### GitHub.com and GitHub Enterprise Server issue relationships

Call `getIssueRelationships` with `providerId`, `connectionId` and an `issue` containing `owner`, `repo` and
`number`. Supply `expectedNodeId` on the issue to verify its identity. Set `expectedLogin` to have Core verify
the GitHub login with the selected connection. A successful read returns the canonical issue, its nullable
parent, a page of direct children, overall completion progress, and a `connectionProof`. For the next page,
repeat the original scope and pass `pageInfo.endCursor` as `cursor` and the proof as `expectedConnectionProof`.
GitHub’s aggregate completion count on a paginated list can lag a recent write.

For GitHub Enterprise Server, use `CloudGitHubEnterprise`, the selected `connectionId`, the canonical installation
origin as `domain` (including any port, without a trailing slash or API path), and `expectedLogin` on every call.
Every write also requires the read's `installationOrigin` and its `connectionProof` as `expectedConnectionProof`.
The read also returns the viewer's GraphQL node ID as `accountId`. Pass it as `expectedAccountId` to verify
the account before writing, even if a different account now uses the same login. Omit `installationOrigin` for GitHub.com.

Call `writeIssueRelationship` with the same connection, an action, and `parent` and `child` targets. Every write
target includes its repository owner, repository name, issue number and `expectedNodeId`. Use `add` to attach
an issue, `remove` to detach it, or `reorder` with a pinned sibling in either `placement.before` or
`placement.after`. GitHub enforces the credential's permissions at write time. Hosts with their own account
session can pass a synchronous currency check as the second argument to either method. Core checks
it alongside the GitHub credential before each mutation, including the attach that follows a detach.

Hosts that publish the result after further asynchronous work can pass `captureCurrency` as the third
argument to either method. When Core binds the selected credential it calls this callback with a
synchronous `isCurrent()` check. Run that check immediately before publishing issue details. Core withholds
a retired credential’s read results and reports a superseded write receipt as `unknown` with an `unconfirmed`
outcome. An HTTP 401 on a current credential arms recovery for the next operation.

Custom authentication providers must fire `onDidChange` synchronously whenever a credential is retired or
replaced, including sign-out followed by sign-in with the same token. Core uses that signal to retire
outstanding relationship proofs. The event has no connection ID, so a change to one host-managed account
also retires proofs for other accounts from that provider. Looking up another descriptor for the same
credential preserves its proof.

For a replacement, read the child's relationships before approval. Supply the approved old parent as
`replaceParent` on the add and return the read's `connectionProof` as `expectedConnectionProof`.
The proof expires when the selected credential changes or the manager is recreated. GitHub processes the
detach and attach separately. On failure, inspect `phase`, `outcome` and `detached`. A confirmed detach
followed by a failed attach can leave the child parentless. Refresh the child and both parents before
deciding whether to retry. GitHub can hide private resources behind a not-found response.
[GitHub GraphQL issue reference](https://docs.github.com/en/graphql/reference/issues)

### GitHub.com issue links

Call `getIssueLinks` with the same connection fields as `getIssueRelationships`, an `issue` pin and a
`relation`: `blocked-by` and `blocking` are the two views of one directed dependency, and `related` is a
symmetric link that appears on both issues. A successful read returns the canonical issue, a page of linked
issues in GitHub's order (any repository the credential can read), `totalCount`, `pageInfo` and a
`connectionProof`; pass `pageInfo.endCursor` as `cursor` for the next page.

Call `writeIssueLink` with the same connection and `action: 'add'` or `'remove'`. Pass
`relation: 'dependency'` with `blocked` and `blocking` pins, or `relation: 'related'` with `issue` and
`related` pins; every pin carries `owner`, `repo`, `number` and `expectedNodeId`. Blocked-by and blocking
writes both take the normalized `blocked`/`blocking` pair, so one mutation serves either view. The SDK pins
both issues, requires write access on the blocked issue (GitHub lets a read-only issue block it) or on both
related issues, and reads the first 100 current links of the source issue: a link that page proves to be in
the requested state already returns `unchanged: true` without a mutation. Beyond that page the SDK dispatches
anyway, so GitHub can refuse an existing add as `conflict` while a missing remove succeeds with
`unchanged: false`. Only read-only and archived repositories are refused before dispatch; a repository that
reports no viewer permission is dispatched. Two pins with the same node ID return `invalid-input` with
`outcome: 'not-sent'`. GitHub refuses a dependency whose target is already blocked by the source and an
already linked target; those come back as `conflict` with `outcome: 'rejected'`. GitHub accepts longer cycles.
A host selection that retires while the SDK proves `unchanged: true` returns `no-connection` with
`outcome: 'not-sent'`, since nothing was dispatched. The optional second and third arguments behave as for
issue relationships, and GitHub Enterprise Server is unsupported.
[GitHub GraphQL issue reference](https://docs.github.com/en/graphql/reference/issues)

### GitHub.com issue branches

Use the GitHub.com provider and an explicit `connectionId` for all three calls. Pass `expectedLogin` to check
the selected viewer. Both preparation and execution require it. GitHub Enterprise Server is unsupported.

- `getLinkedBranches` takes an `issue` with `owner`, `repo` and `number`. A successful page includes the issue,
  `issueRepositoryId`, `branches`, `totalCount`, `pageInfo` and an opaque `connectionProof`. For the next page,
  pass the issue's `nodeId` as `issue.expectedNodeId`, the proof as `expectedConnectionProof` and
  `pageInfo.endCursor` as `cursor`. Each row identifies the link by `linkedBranchId`. A null `ref` cannot be
  verified for unlinking. Direct the user to the issue's GitHub URL in that case.
- `prepareLinkedBranch` is read-only. For `action: 'create'`, pass the issue and the destination's `owner`,
  `repo`, new branch `name` and `base` branch name, both without the Git ref prefix. The destination can be
  another repository. For `action: 'unlink'`, pass the issue, `linkedBranchId` and the linked ref's `owner`,
  `repo` and `name`. Show the returned `plan` for approval, including the repository, ref and full commit ID.
- `writeLinkedBranch` takes the fields of the approved plan, the same provider, connection and login, and the
  preparation's `connectionProof` as `expectedConnectionProof`. Replacing the credential or restarting the
  manager invalidates the proof. A stale base, changed repository, mismatched link or existing branch stops
  the write before dispatch. Inspect `detail` for the cause. The SDK requires a write role on the issue
  repository and, for creation, on the active destination. GitHub makes the final authorization decision.

Creation passes the approved commit to GitHub. Unlink removes only the issue association, then checks that
the link is absent and the Git ref and commit are unchanged. GitHub cannot guard concurrent ref changes
between the last read and dispatch. The host's `fetchMutation` must refuse redirects and retries. If the
outcome is `unconfirmed`, inspect the issue and branch before taking further action. Never replay the write.
[GitHub GraphQL issue reference](https://docs.github.com/en/graphql/reference/issues)

### GitHub.com issue participants and activity

Use `getIssueParticipants` for the users GitHub lists as participants. Use `getIssueActivity` for the
timeline or pass `source: 'edits'` for visible issue revision metadata. Each connection has its own order
and cursor. Revision metadata can include the initial version. Comment events link to the discussion.
Read comment text with `getIssueComments`.

Both reads require the GitHub.com provider, an explicit `connectionId`, the selected account's
`expectedLogin` and an `issue` with `owner`, `repo` and `number`. The default limit is 30, with a range
of 1 to 100. Each successful page has `items`, the canonical `issue`, the authenticated `viewer`,
`totalCount`, `partial` and `pageInfo`. A missing event actor stays null. Keep any partial flag across
the whole walk. GitHub may hide events even when the visible connection ends. When a read fails,
offer the GitHub issue URL instead of reporting an empty history.

For each next page keep the same account, connection, issue and source. Pass `pageInfo.endCursor`
as `cursor` when `pageInfo.hasNextPage` is true. Copy `issue.nodeId` to `issue.expectedNodeId`,
`issueRepositoryId` to `expectedRepositoryId`, `viewer.nodeId` to `expectedViewerId` and
`connectionProof` to `expectedConnectionProof`. Keep the proof private to the host. A credential
change or manager restart invalidates it.

### GitHub.com issue comments

Use the GitHub.com provider and an explicit `connectionId` for all four calls. Pass `expectedLogin` to check
the selected viewer. Both preparation and execution require it. A malformed request, such as a missing issue, comment
reference or `body`, answers `invalid-input` before Core contacts GitHub.

- `getIssueComments` takes an `issue` with `owner`, `repo` and `number`. A successful page includes the issue,
  `issueRepositoryId`, `comments` oldest first, `totalCount`, `pageInfo` and an opaque `connectionProof`. For the
  next page, pass the issue's `nodeId` as `issue.expectedNodeId`, the proof as `expectedConnectionProof` and
  `pageInfo.endCursor` as `cursor`. Each comment has its `nodeId`, the `databaseId` that GitHub's REST API and
  comment URLs use, the stored Markdown and what GitHub declares for the viewer: `viewerDidAuthor`,
  `viewerCanUpdate`, `viewerCanDelete` and `viewerCannotUpdateReasons`.
- `getIssueComment` reads one comment by `commentId` (node ID) or `databaseId`. `comment` is `null` when GitHub
  resolves the issue and no such comment.
- `prepareIssueComment` is read-only. Pass `action: 'create'` with a `body`, `action: 'edit'` with a `body` and a
  `commentId` or `databaseId`, or `action: 'delete'` with a `commentId` or `databaseId`. A repository comment ID
  says nothing about its issue, so preparation requires that the comment belongs to the given issue and
  repository. `detail` names the cause: `comment-mismatch` for another issue's comment, `pull-request` for a pull
  request conversation comment, `not-issue-comment` for any other node, and `archived`, `locked` or
  `not-permitted` when GitHub does not grant the viewer the change. GitHub can grant either to someone other than
  the author, so show `viewerDidAuthor` and the author with the returned `plan` and `comment`, and state that a
  deletion is permanent.
- `writeIssueComment` takes the fields of the approved plan, the same provider, connection and login, and the
  preparation's `connectionProof` as `expectedConnectionProof`. Replacing the credential or restarting the
  manager invalidates the proof. It repeats every check and stops before dispatch with `comment-changed` when
  the comment's Markdown or last edit time differs from the approved one. `action` alone selects the operation,
  so an edit without a string `body` is refused and never becomes a deletion. An edit whose Markdown already
  matches returns `unchanged: true` and sends no mutation, after the same viewer and comment reads.

Each write sends at most one mutation, then reads the comment back. A creation is confirmed only when the stored
Markdown equals the approved one and GitHub reports the viewer as its author, an edit only when the same comment
holds the approved Markdown, and a deletion only when GitHub reports no node for the comment. The body is sent
unchanged, within the 262,144 UTF-8 bytes GitHub.com accepted in live checks. GitHub's mutations take no expected
version, so a change between the last read and dispatch cannot be refused. The host's `fetchMutation`, or its
`fetch` when it provides no `fetchMutation`, must refuse redirects and retries. If the outcome is `unconfirmed`,
inspect the issue before taking further action. While the connection stays selected, an unconfirmed creation
carries `commentId` only when the mutation answered without errors and named the comment, and an unconfirmed
edit or deletion whose mutation answered without errors carries the approved comment's ID. When the connection
is retired or replaced during the write, the result may have no `commentId`, so keep the approved plan's comment
ID to reconcile. Never replay the write: a repeated creation posts a second comment. Pull request conversations and
review comments are out of scope.
[GitHub REST issue comments](https://docs.github.com/en/rest/issues/comments) and
[GraphQL issue reference](https://docs.github.com/en/graphql/reference/issues)

### GitHub.com pull request conversation comments

Select the GitHub.com provider and an explicit `connectionId`. Identify the `pullRequest` by `owner`, `repo`,
`number` and optional `expectedNodeId`. Supply `expectedLogin` to check the selected account on reads.
Preparation and writes require it. Pass the host selection guard and currency callback as arguments two and
three. Keep diff and review comments on the review flow.

- `getPullRequestComments` returns the canonical pull request, `repositoryId`, general comments oldest first,
  `totalCount`, `pageInfo` and an opaque `connectionProof`. For the next page, pass `pageInfo.endCursor` as
  `cursor`, `pullRequest.nodeId` as `pullRequest.expectedNodeId` and the proof as `expectedConnectionProof`.
- `getPullRequestComment` takes a `commentId` (node ID) or a decimal string `databaseId`. A successful read
  includes the same target and proof, with `comment: null` if the comment is missing. A comment from an issue,
  another pull request or another repository fails the ownership check.
- `preparePullRequestComment` accepts `create` with a Markdown `body`, `edit` with a comment reference and
  `body`, or `delete` with a comment reference. The [issue comment body limits](#githubcom-issue-comments)
  apply. Show the plan, existing comment, author and viewer permissions for approval. Deletion is permanent.
- `writePullRequestComment` takes the approved plan fields, same selection and preparation proof as
  `expectedConnectionProof`. It rechecks the credential, pull request, repository and permissions. A change to
  the approved text or last edit time blocks an edit or deletion. A matching edit returns `unchanged: true`.

Keep proofs private in host memory. After at most one mutation, a fresh read checks the new comment's body
and authorship, the edited text or the deletion. Inspect an `unconfirmed` result before taking further action.
Never retry automatically, since a second creation could post twice.

### GitHub Enterprise Server conversation comments

The eight issue and pull request comment methods above also accept `CloudGitHubEnterprise`. Pass `domain` as the
exact installation origin, including its scheme and any non-default port, plus an explicit `connectionId` and
`expectedLogin`. All eight calls check the selected login on that installation. For a write, spread the approved
`plan` unchanged, preserving its `installationOrigin`, and supply the same `domain`, `connectionId`, `expectedLogin`
and `expectedConnectionProof`. Pass the host selection guard and currency callback in the same positions as for
GitHub.com.

An edit requires both `viewerDidAuthor` and `viewerCanUpdate`. Permanent deletion requires `viewerCanDelete`.
Confirmed results follow a separate provider read on the selected installation. Reconcile an `unconfirmed` write
with a fresh read before taking further action. Review comments, reactions and moderation use their own APIs.

### GitHub.com issue artifacts

Use the GitHub.com provider and an explicit `connectionId` for all four calls. Pass `expectedLogin` to check
the selected viewer. Both preparation and execution require it. GitHub Enterprise Server is unsupported. An
artifact is addressed by its `number` inside the issue; its global `id` is a decimal string that addresses
nothing. The supported types are `generic` (Markdown), `link` (an absolute HTTP or HTTPS URL), `plan` (a
Markdown task list) and `embedded_html` (HTML source). A malformed request answers `invalid-input` before Core
contacts GitHub: a missing issue without a `detail`, and an unknown `type`, a `name` outside GitHub's rules, a
blank `body`, a `link` body that is not an HTTP(S) URL on a creation or an update with neither `name` nor
`body` with one. A `link` body on an update of an existing artifact is checked after Core reads the artifact,
since only the stored type says whether the rule applies. GitHub answers 503 to out-of-range query values, so
Core validates `type`, `page` and `perPage` first.

- `getIssueArtifacts` takes an `issue` with `owner`, `repo` and `number`, an optional `type` filter, `page`
  (1-based) and `perPage` (1 to 100, default 30). A successful page includes the issue, `issueRepositoryId`,
  `repository` (`id`, `nameWithOwner`), `viewer` (`login`, `id`), `artifacts` ordered by number, `page`,
  `perPage`, `hasNextPage`, `capabilities.write` (`allowed`, `denied` or `unverified`) and an opaque
  `connectionProof`. `hasNextPage` comes from GitHub's `Link` header; a full page without the header counts as
  possibly not the last one, so the final page can be empty. For a page after the first, pass the issue's `nodeId` as
  `issue.expectedNodeId` and the proof as `expectedConnectionProof`. Each artifact carries its `id`, `number`,
  `type`, `name`, the stored `body`, GitHub's `bodyHtml`, `description`, `url`, `creator`, `updatedBy`,
  `createdAt` and `updatedAt`. `body`, `bodyHtml`, `description` and `url` are provider data: render them
  through a sanitizing path and never execute `bodyHtml`.
- `getIssueArtifact` reads one artifact by `artifactNumber` with one page of its `versions`, newest first,
  `totalCount` and `hasNextPage` from GitHub's body, paged like the list. A pull request number answers
  `unsupported` with `pull-request`, a missing artifact `not-found` with `artifact-not-found`, and an issue
  GitHub redirects elsewhere `not-found` with `issue-moved`. `movedTo` (`owner`, `repo`, `number`,
  `artifactNumber`) names the destination only when the host transport exposes the redirect's status and
  `Location`, as the Node and Electron host does. The browser host's native fetch answers the probe with an
  opaque redirect that hides both, so the host transport must pass the fetch response `type`
  `'opaqueredirect'` through; Core's transport does, and there `issue-moved` arrives without `movedTo`, which
  no other call recovers in the browser. A bare status 0 without that marker, such as a failed or refused
  request, stays `unknown`.
- `prepareIssueArtifact` sends no mutation. Pass `action: 'create'` with `name`, `body` and an optional `type`
  (default `generic`), `action: 'update'` with `artifactNumber` and `name` and/or `body`, or `action: 'delete'`
  with `artifactNumber`. A creation is validated locally before any request; an update or a deletion reads
  the issue and the artifact, and a `link` body on an update is checked against the stored type after that
  read, because the request carries no type. The returned `plan` pins the issue, `issueRepositoryId`, `viewerId` and, for an update
  or a deletion, the artifact's `id`, `number`, `type`, `name`, `body` and `updatedAt`. Show the returned
  `artifact` and the identities with the plan, and state that a deletion is permanent. `forbidden` means the
  viewer verifiably lacks a write role or the needed scope, or the repository is archived; an `unverified`
  capability goes through and GitHub's answer decides.
- `writeIssueArtifact` takes the fields of the approved plan, the same provider, connection and login, and the
  preparation's `connectionProof` as `expectedConnectionProof`. Replacing the credential or restarting the
  manager invalidates the proof. It repeats every read and stops before dispatch with `conflict` and
  `artifact-changed` when the artifact's identity, type, name, body or update time differs from the approved
  pin, `repository-changed` when the issue's repository node differs and `viewer-changed` when the token
  resolves to another account. `action` alone selects the operation, so an update without `name` and `body`
  is refused and never becomes a deletion. An update never sends `type`, so the artifact keeps it. An update
  whose fields already match returns `unchanged: true` and sends no request.

Each write sends exactly one `POST`, `PATCH` or `DELETE`, then reads the artifact back independently. A
creation and an update are confirmed only when the read-back holds the approved type, name and body, and a
deletion only when GitHub answers 404 for the number. The host's `fetchMutation`, or its `fetch` when it
provides no `fetchMutation`, must refuse redirects and retries. A 4xx answer is `rejected` and applied
nothing; anything else is `unconfirmed`, with `artifactNumber` when GitHub answered the request with success.
`unavailable` reports GitHub's artifact storage answering 502, 503 or 504 and is worth retrying later. Never
replay the write: a repeated creation adds a second artifact. Uploads, attachments and other web-only artifacts
are out of scope. [GitHub REST issue artifacts](https://docs.github.com/en/rest/issues/artifacts)

### GitHub.com issue reactions

Use an explicit GitHub.com `connectionId` and an `issue` with `owner`, `repo` and `number`. Pass `comment: null`
for the issue itself, `comment: { commentId }` for a comment node or `comment: { databaseId }` for the
decimal string from its URL. The comment must belong to that issue and repository. Pull request
conversations and review comments are excluded.

- `getIssueReactions` returns the canonical issue and optional comment, `issueRepositoryId`, `viewer`,
  `viewerCanReact`, aggregate `counts` and the selected account's `viewerReactions`. The eight reaction keys
  are `+1`, `-1`, `laugh`, `hooray`, `confused`, `heart`, `rocket` and `eyes`.
- `prepareIssueReaction` requires `expectedLogin`, `action` (`add` or `remove`) and `content` (one key).
  Keep the returned `plan` for approval. Supply the fourth argument, `captureConnectionProof`, to retain
  the opaque proof privately in the host. The second and third arguments guard the host selection and
  capture the current-session check as for issue comments. Never log the proof or expose it in user or
  agent output.
- `writeIssueReaction` takes the approved plan fields, same provider, connection and login, and the proof
  as `expectedConnectionProof`. It rechecks the credential, viewer, repository, issue and comment before
  dispatch. If the desired state already holds, `unchanged` is true and no mutation is sent. A different
  viewer's reaction of the same type does not affect that decision.

The [GraphQL reaction mutations](https://docs.github.com/en/graphql/reference/reactions) act on the
authenticated viewer and take no expected version. The host transport must reject redirects and retries.
A write sends at most one mutation and requires a matching payload and fresh read of the same target
before reporting success. On `unconfirmed`, read the target again before deciding how to proceed.

### GitHub.com pull request reactions

Select a GitHub.com `connectionId` and a `pullRequest` with `owner`, `repo`, `number` and optional `expectedNodeId`.
Pass `comment: null` for the pull request itself or `{ commentId }` or `{ databaseId }` for one of its general
comments. Review comments and comments from another target are refused.

- `getPullRequestReactions` returns the canonical pull request, `repositoryId`, optional comment, `viewer`,
  `viewerCanReact`, aggregate `counts` and the selected account's `viewerReactions`.
- `preparePullRequestReaction` requires `expectedLogin`, `action` of `add` or `remove` and one of the
  [eight reaction keys](#githubcom-issue-reactions) as `content`. Stop on `unchanged`. Otherwise retain the
  plan and capture the proof privately through the fourth argument, `captureConnectionProof`.
- `writePullRequestReaction` takes the approved plan, original selection and login, and the proof as
  `expectedConnectionProof`. It rechecks the viewer, repository, pull request and any comment. If the
  viewer's reaction already matches, no mutation is sent. Other users' reactions are preserved.

A change requires one matching mutation response and a fresh read of the viewer's own reactions. A change
in the total alone cannot confirm success. Read again after `unconfirmed` and never replay automatically.

### GitHub.com pull request notifications

Select a GitHub.com `providerId`, `connectionId` and `expectedLogin` for every call. Identify the
`pullRequest` with `owner`, `repo`, `number` and an optional `expectedNodeId`. Pass the current host
selection guard and currency callback as arguments two and three.

- `getPullRequestNotification` with `kind: 'subscription'` returns the viewer's effective PR subscription,
  the repository subscription and `viewerCanSubscribe`. Either subscription can be null when unavailable.
  The [PullRequest fields](https://docs.github.com/en/graphql/reference/pulls) do not distinguish a direct
  subscription from a matching inherited preference. A change requires a verified `notifications` scope.
- With `kind: 'thread'`, the same method looks for the viewer's exact PullRequest subject in repository
  notifications. A successful read with `thread: null` means the complete search found no match. A partial
  search or a search exhausted at ten full pages of 100 cannot establish absence. The
  [REST API](https://docs.github.com/en/rest/activity/notifications) accepts `repo` or `notifications`
  and excludes GitHub App tokens and fine-grained personal access tokens.
- `preparePullRequestNotification` takes `action` of `subscribe`, `unsubscribe`, `ignore`, `read` or `done`.
  Only `status: 'ready'` produces a plan and supplies a proof through argument four. Keep the proof in
  memory, separate from the approval, output and logs. Stop on `unchanged` or `no-thread`.
- `writePullRequestNotification` takes the approved plan, the same selection and the proof as
  `expectedConnectionProof`. It rechecks the credential, viewer, repo, PR and current state. Thread changes
  also require the original thread ID and update time and consistent inbox and done membership. A fresh
  read verifies the effect. Keep the target and action on `unconfirmed` and never replay the mutation.

### GitHub.com issue notifications

Pass the GitHub.com provider, an explicit `connectionId` and the selected account's `expectedLogin` on all
three calls. These operations only affect personal notifications about issues. They leave issue subscriptions,
repository watch settings and other accounts alone.

- `getIssueNotifications` takes a `filter` of `inbox` (default), `unread` or `done` and a `limit` of 1 to 30
  (default 10). GitHub paginates before filtering by subject. Follow `pageInfo.nextPage` while
  `pageInfo.hasNextPage` is true even when `items` is empty. A `partial` page can omit inaccessible issues.
  Keep the same filter and limit, set `page` to the returned number and supply the first page's
  `viewer.nodeId` as `expectedViewerId` and its private proof as `expectedConnectionProof`. Hosts exposing
  cursors should bind opaque handles to the original connection and query and retain proofs in memory.
- `prepareIssueNotification` takes `action` (`read` or `done`), `threadId` (decimal string), `updatedAt`,
  `issueRepositoryId`, `viewerId` and the canonical `issue` with `owner`, `repo`, `number` and
  `expectedNodeId`. Use the IDs from the list and pass its proof to pin the credential. Only present the
  returned `plan` for approval when `unchanged` is false.
- `writeIssueNotification` requires the approved plan, the same selection and the preparation proof as
  `expectedConnectionProof`. It rechecks the viewer, credential, thread, repository, issue and membership
  before dispatch. If the requested state already holds it returns `unchanged: true` without a mutation.

On list and prepare, pass the host selection guard and currency callback as arguments two and three and
`captureConnectionProof` as argument four. An unchanged preparation supplies no proof. Keep proofs out of
results, logs, receipts, cursors and approval records.

The [GitHub notifications API](https://docs.github.com/en/rest/activity/notifications) requires a supported
credential with the [notifications or repo scope](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps).
A `forbidden` response can mean a missing scope. GitHub may also hide inaccessible threads behind
`not-found`. Use [GitHub Notifications](https://github.com/notifications) when the operation is unavailable.

The host transport must reject redirects and never retry a mutation. A fresh read verifies `unread` for
read and positive membership in the done list for done. A completed thread can still be fetched by ID.
Verification checks the repository's inbox and done lists around the event timestamp, reading up to
three pages of 100 entries per list. Both lists must be complete and exactly one must contain the thread.
Core then checks the thread again for changes to its identity, timestamp or unread state. Concurrent
updates within one second can share a timestamp. Ambiguous results block dispatch or return
`unconfirmed` after dispatch. Reconcile against fresh lists without replaying the write.

### GitHub.com issue comment moderation

- `getIssueCommentModeration` takes the same GitHub.com connection, issue and comment reference as
  `getIssueComment`. Supply either `commentId` (node ID) or `databaseId` (decimal string). It returns the
  canonical issue and comment, viewer, repository ID, minimization reason, single comment pin and per-action
  capabilities. A missing scope header means unverified access. Authorship and edit or delete rights do
  not establish moderation permissions. Pull request conversations and review comments are excluded.
- `prepareIssueCommentModeration` requires `expectedLogin` and an action. Only `minimize` accepts a
  required `reason` from `supportedReasons`. A different existing reason conflicts. Use `unminimize` to
  restore visibility. Use `pin` and `unpin` for the comment. If another comment occupies the slot, an
  otherwise eligible pin returns `pin-limit`. A matching state returns `unchanged` and needs no write.
- Keep the plan and the fourth argument's connection proof private through approval. Pass the original
  connection and login, `expectedConnectionProof` and the plan to `writeIssueCommentModeration`. Core
  rechecks the account, target, revision and permissions before one mutation and verifies with a fresh read.
  Within a manager, a second moderation write on the same issue returns `conflict` without dispatch while
  the first is running. GitHub can replace a pin or change a minimization reason without a precondition,
  so another client can race the final read. Refresh the conversation after a write. Reconcile
  `unconfirmed` with a read and never retry automatically.

### GitHub.com issue transfers

- `getIssueTransfer` takes a GitHub.com `connectionId`, the source `issue` (`owner`, `repo`, `number`, optional
  `expectedNodeId`) and a `destination` repository (`owner`, `repo`, optional `expectedNodeId`). It returns the
  canonical issue, viewer, both repositories (node ID, owner ID, visibility, issues enabled, archived, locked), the
  GitHub rules a transfer would break in `blockers` (same repository, different owner, private to public, issues
  disabled, archived or locked repositories) and a `transfer` capability that is `allowed` only for a verified
  write role and `repo` scope on both repositories (`public_repo` suffices when both are public). A destination name that resolves to another canonical
  repository is `conflict` with `destination-moved`; a missing one is `not-found` with `destination-not-found`.
  Pull requests are excluded.
- `transferredTo` names an issue the destination already holds for this one, matched by title and creation time
  among the destination issues updated in the last fifteen minutes; its `origin` is `verified` when the source
  address already redirects to that issue and `suspected` otherwise. GitHub completes a transfer asynchronously
  and accepts a repeat meanwhile, which leaves an orphan copy, so `prepareIssueTransfer` and
  `writeIssueTransfer` refuse a repeat with `conflict`: `already-transferred` with the twin's `url` when it is
  verified, `transfer-suspected` with the twin in `candidate` otherwise. Wait for `resolveTransferredIssue` to
  confirm a suspected twin before relinking. Rows that could be the issue without matching it (a renamed copy,
  several matches, a row carrying the source node) and an incomplete read of the destination's recent issues fail
  closed with `unknown`.
- `prepareIssueTransfer` requires `expectedLogin` and returns a plan pinning the issue node, source repository,
  destination node and viewer. Keep the plan and the fourth argument's connection proof private through approval.
- `writeIssueTransfer` rechecks the account, both repositories, eligibility and permissions, dispatches one
  `transferIssue` with `createLabelsIfMissing: false` and verifies the result with a fresh read of the new node.
  The transferred issue has a **new node ID, number and URL**; `previous` keeps the source receipt. GitHub copies
  comments, assignees, reactions, labels present in the destination by name and a milestone matching by name and
  due date a few seconds later; repository pins and labels missing in the destination are dropped. Within one
  manager a second transfer of the same source node, in flight or settled in the last ten minutes, returns
  `conflict` without dispatch. The connection, credential and viewer that transferred it learn, after passing the
  same connection, proof, account, viewer and host currency checks as a dispatch, `already-transferred` with the
  twin's `url` after a verified transfer and `transfer-suspected` while in flight or after an unconfirmed one,
  with the `candidate` when one is known. Any other account gets the bare `conflict`; when the explicit session
  verification right before the answer fails, the result is a bare `no-connection`; a provider lookup error
  earlier in the request keeps the plain failure it caused, such as `unknown`. None of those carry `url` or
  `candidate`. A transfer whose host currency callback throws
  after dispatch keeps a receipt-free `transfer-suspected` entry. The hold lives in one manager for ten minutes;
  it is no replay guarantee across managers or restarts. A lost answer is recovered only once the source address
  redirects to the twin; otherwise the result is `unconfirmed`, with the twin in `candidate` when the destination
  search found one. Never retry an `unconfirmed` transfer: reconcile it with `resolveTransferredIssue`.
- `resolveTransferredIssue` takes the connection and the old `issue` address and follows the single redirect GitHub
  keeps from a transferred issue, on the REST issue path of the same origin only. It returns `moved: true` with the
  issue's current receipt once GitHub has settled the transfer, `moved: false` with the issue itself while it still
  lives at that address (or was never transferred) and `not-found` when the address is gone. Use it to reconcile an
  `unconfirmed` transfer or a stale link without reading the destination.

### GitHub.com issue conversations

- `getIssueConversation` takes a GitHub.com `connectionId` and an `issue` with `owner`, `repo`, `number` and
  optional `expectedNodeId`. It returns the canonical issue and viewer, repository ID, lock and reason,
  repository pin membership, pin count and separate capabilities. Pull requests are excluded.
- `prepareIssueConversation` requires `expectedLogin` and an explicit `action`. Use `lock`, `unlock`, `pin` or
  `unpin`. Only `lock` accepts `lockReason` (`off-topic`, `too heated`, `resolved` or `spam`). Omitting it accepts
  any existing lock. A different reason conflicts. No action closes or reopens the issue or replaces another pin.
  An `unchanged` result is final. Otherwise keep the plan and capture the fourth argument's connection proof
  privately for approval. Never include the proof in output, receipts or logs.
- `writeIssueConversation` takes the plan, original connection and login, and `expectedConnectionProof`.
  It revalidates the session and target, sends at most one mutation and verifies against a fresh read.
  A lock requires moderate access or above. Pinning requires write access and room in the repository's three
  slots. An unverifiable OAuth scope blocks changes. Show the canonical issue URL for unavailable actions.
  Reconcile an `unconfirmed` outcome with a new read. Never replay a write automatically.

### GitHub.com pull request conversations

Select a GitHub.com `connectionId` and a `pullRequest` with `owner`, `repo`, `number` and optional `expectedNodeId`.
Locking restricts who can comment without closing or merging the pull request. Unlocking restores normal
commenting. Repository pins do not apply to pull requests.

- `getPullRequestConversation` returns the canonical pull request, `repositoryId`, viewer, `locked`,
  `lockReason` and separate lock and unlock capabilities. A change requires at least moderate access and
  verified OAuth scope. An unverified capability blocks the change.
- `preparePullRequestConversation` requires `expectedLogin` and `action` of `lock` or `unlock`. Only `lock`
  accepts `lockReason` (`off-topic`, `too heated`, `resolved` or `spam`). Omitting it accepts any existing lock.
  A different explicit reason returns `lock-reason-conflict`. Stop on `unchanged`. Otherwise keep the plan
  for approval and capture the fourth argument's connection proof privately.
- `writePullRequestConversation` takes the approved plan fields, same connection and login, and
  `expectedConnectionProof`. It rechecks the viewer, repository, pull request and lock state, sends at most
  one mutation and verifies the lock and reason with a fresh read. Reconcile `unconfirmed` with another
  read. Never retry automatically.

### GitHub.com issue subscriptions

Use an explicit GitHub.com `connectionId` and an `issue` with `owner`, `repo` and `number`. These calls read and
change the selected account's own subscription to one issue. They never change its repository watch settings or
its notifications inbox. Pull requests and GitHub Enterprise are excluded; GitHub answers `not-found` for a pull
request number.

- `getIssueSubscription` returns the canonical issue, `issueRepositoryId`, `viewer`, `viewerCanSubscribe` and
  these fields. With `expectedLogin`, a read that succeeds for a viewer with another login returns
  `no-connection`.
  - `viewerSubscription` is the effective state: `subscribed`, `unsubscribed` or `ignored`. It includes
    repository watching. `null` means unavailable, never unsubscribed.
  - `viewerThreadSubscriptionStatus` is where that state comes from. `subscribed-to-list` is a watched
    repository and `subscribed-to-thread` is a subscription to the issue itself. `null` means unavailable.
  - `writeCapability` says whether GitHub reports the OAuth `notifications` scope for the credential:
    `granted`, `missing` or `unknown`.
- `prepareIssueSubscription` requires `expectedLogin` and the desired `state`. The login must match, ignoring
  case, the credential and the viewer GitHub returns with the subscription, or the result is `no-connection`.
  A preparation that already failed keeps its reason, so a missing scope is reported as such even when the
  viewer differs. Keep the returned `plan` for approval. The second, third and fourth arguments, including
  `captureConnectionProof`, behave as for issue reactions. Never log the proof or expose it in user or agent
  output. An `unchanged` preparation is complete: it supplies no proof, so discard its plan and prepare again
  for a later change.
- `writeIssueSubscription` takes the approved plan fields, same provider, connection and login, and the proof
  as `expectedConnectionProof`. It rechecks the credential, viewer, repository, issue and scope before dispatch,
  and decides from the one read that precedes the mutation. On that read the plan's `viewerId` identifies the
  account, since a login can be renamed and a node ID cannot, and another `viewerId` is a `conflict`. A result
  whose viewer has another login is never a success: it is `no-connection` when nothing was sent and
  `unconfirmed` after a mutation. A write that already failed keeps its reason.

`unchanged` is true when both the effective state and the issue's own thread status already match, and then no
scope is needed and no mutation is sent. Subscribing to an issue in a watched repository is still a change
while its status is `subscribed-to-list`.

A change requires the `notifications` scope, which `repo` does not include. Without a confirmed grant,
preparation returns no plan and a write sends nothing. Both return `forbidden` with a `detail`:

- `insufficient-scope`: GitHub reports the credential's scopes and `notifications` is not among them. The user
  has to authorize the connection again with that scope.
- `unverified-scope`: GitHub did not report usable scopes, as with credentials other than OAuth tokens. The
  permission is never assumed.

The capability comes only from the scope list GitHub returns in `X-OAuth-Scopes` for that credential, whatever
its type. The list holds comma-separated names with optional spaces or tabs around each one. An empty or blank
list is `missing`. Any other character, an empty name between commas or a repeated name gives `unknown`. Fetch
joins repeated header lines into one list
([RFC 9110 §5.3](https://www.rfc-editor.org/rfc/rfc9110#section-5.3)), which is read as one list. A transport
that hands over the header under more than one key, such as two spellings that differ in case, gives `unknown`.

GitHub can also refuse the mutation itself for the scope. That write returns `insufficient-scope` with
`outcome: 'rejected'`, while the local refusal has `outcome: 'not-sent'`.

A `forbidden` without `detail` means that GitHub denies the viewer the subscription or the resource. The
[`updateSubscription` mutation](https://docs.github.com/en/graphql/reference/activity) takes no expected version.
The host transport must reject redirects and retries. A write sends at most one mutation and requires a matching
payload and a fresh read that shows the requested state with the issue's own thread status. A state inherited
from the repository, such as `subscribed-to-list`, never confirms it. On `unconfirmed`, read the issue again
before deciding how to proceed.

### GitHub.com closing references

Call `getClosingReferences` with the same connection fields as `getIssueRelationships`, an `origin` and one
subject: an `issue` pin reads the pull requests listed in the issue's Development section, and a `pullRequest`
pin reads the issues that pull request closes. `origin` is `manual` for links someone added explicitly and
`derived` for references GitHub detected from a closing keyword. GitHub keeps one origin per issue and pull
request pair, so a pair never appears under both; read each origin for the full list. A successful read
returns the canonical subject, a page of `pullRequests` (with `state`, `isDraft` and `baseRefName`, from any
repository the credential can read) or `issues`, `totalCount`, `pageInfo` and a `connectionProof`; pass
`pageInfo.endCursor` as `cursor` for the next page. A mention without a closing keyword is not a closing
reference and is never returned. `origin` says which rows `writeClosingReference` can remove: only a `manual`
one, and only when GitHub grants the selected account the write. It says nothing about that permission.

Call `writeClosingReference` with the same connection, `action: 'add'` or `'remove'`, and `issue` and
`pullRequest` pins that carry `owner`, `repo`, `number` and `expectedNodeId`. The pins are copied on entry.
Before dispatch the SDK reads both resources, checks their node IDs and kinds, refuses a read-only or archived
issue repository as `forbidden` and reads the first 100 manual and derived references of the issue. It then
sends at most one `addCloseIssueReferences` or `removeCloseIssueReferences` mutation with the node IDs GitHub
returned. GitHub makes the final permission decision: it requires write access on the issue's repository and
accepts a read-only pull request. The write never edits the pull request body, a keyword reference or the
state of either resource. A successful result carries `unchanged` and the `origin` of the pair afterwards
(`null` when it has no reference):

- `add` on a pair the first page shows as linked returns `unchanged: true` with its origin. GitHub records
  nothing when the pair already has a keyword reference, so that pair stays `derived`.
- `remove` on a pair both complete lists show as unlinked returns `unchanged: true`. A pair listed as
  `derived` returns `unsupported` with `outcome: 'not-sent'` and `detail: 'derived-reference'`: only an edit
  of the pull request body removes it, so send the user to the pull request URL.
- When neither first page shows the pair and an origin has more than 100 references, the mutation is
  dispatched and GitHub decides. Its refusal to remove a keyword reference comes back as `unsupported` with
  `outcome: 'rejected'` and the same `detail`.
- GitHub allows 10 manual links per issue and per pull request. When an `add` is dispatched against a full
  side and GitHub answers with its limit refusal, the result is `conflict` with `outcome: 'rejected'` and
  `detail: 'reference-limit'`. An `add` on a pair the first page already shows as linked never reaches that
  check: it returns `unchanged: true` without a mutation.
- A dispatched mutation whose answer cannot prove the requested state returns `outcome: 'unconfirmed'`: a
  success payload that does not show it, an error GitHub does not explain, or a lost response. Read the
  references again before another write; never repeat the write blindly.

A pair linked manually before a closing keyword was added stays `manual`; removing that link leaves the pair
without a reference until the pull request body is saved again. A host selection that retires while the SDK
proves `unchanged: true` returns `no-connection` with `outcome: 'not-sent'`. The mutation is sent with
`redirect: 'error'` through `http.fetchMutation` when the host provides it, so the transport must not follow
a redirect or retry. The optional second and third arguments behave as for issue relationships, and GitHub
Enterprise Server is unsupported.
[Linking a pull request to an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue)

### GitHub issue writes

Use the selected GitHub connection ID from `getConfigured()` together with `providerId`, `owner`, and `repo`.
Core resolves the repository and issue with that account before sending the mutation to GitHub. Issue numbers
are scoped to their repository. For an existing issue, pass its `number` and the `expectedNodeId` from the
issue read. Core verifies that the node still belongs to the requested repository and number.

For GitHub Enterprise Server, use `providerId: 'cloud-github-enterprise'` and pass `domain` with the
selected connection's host and port, or its HTTP(S) origin. Core pins the configured origin before
contacting the instance. Issue and repository node IDs belong to that installation. The instance's GraphQL schema, the
repository's settings, and the credentials determine which operations are available. Deletion also requires
permission under the enterprise and organization policies. Pass `expectedLogin` when the caller has
selected or confirmed an account by login. Core verifies the viewer with the same credential it uses for
the operation and returns `no-connection` if the login differs. Core checks that the selected Server
credential is current again before dispatch.

| Method                    | Operation                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `resolveIssueWriteTarget` | Verify an existing issue and return its canonical `nodeId` and current snapshot. Use it to serialize writes across aliases or transfers. |
| `writeIssue`              | Pass `action: 'create'` with a `title` and an optional `body`.                                                                           |
| `writeIssue`              | Pass `action: 'edit'` with at least one of `title` or `body`. An empty body clears the description.                                      |
| `writeIssue`              | Pass `action: 'set-state'`. Use `state: 'open'` to reopen, or `state: 'closed'` with `reason: 'completed'` or `'not_planned'`.           |
| `deleteIssue`             | Permanently delete the issue if GitHub grants the selected account permission. Obtain confirmation in the calling UI before invoking it. |

An `IssueWriteResult` with `ok: true` contains the canonical owner, repository, issue number, node ID, URL,
title, body, and state. Deletion returns the last verified issue snapshot. GitHub deletes by node ID and can
report a different repository if a transfer happened after preflight. In that case
`deletedFromDifferentRepository: true` preserves the confirmation. Use the node ID to reconcile deletion
and refresh affected lists and details. The snapshot still describes the earlier address.

Pass `intent: 'delete'` to `resolveIssueWriteTarget` before asking for deletion confirmation. It checks whether
the selected account may delete the issue and returns the snapshot to show for confirmation.

An `ok: false` result contains a typed reason. GitHub can report inaccessible private resources as
`not-found`. Check GitHub before retrying an `unknown` result, since GitHub may have applied the mutation
before the response was lost. For an Enterprise failure with `mutationDispatched: false`, Core stopped
before sending a mutation.

### GitHub.com issue templates

Call `listGitHubIssueTemplates` with `providerId: 'github'`, `connectionId`, `expectedLogin`, `owner` and
`repo`. The selected account needs read access to repository contents. An empty `templates` array
means the read succeeded. A failed read must not be presented as an empty list.
Use the returned GitHub node IDs `viewerId` and `repositoryId` internally to scope reusable approvals.
A replacement repository at the same path or another account with the same login needs a new grant.
Pass `expectedViewerId: viewerId` in the template selection to check the reviewed account again before
dispatch. The template ID already binds the repository. Keep both node IDs out of agent responses.

- `markdown` entries come from GitHub's [Repository.issueTemplates](https://docs.github.com/en/graphql/reference/objects/repository#fields).
  Their opaque IDs bind the repository and filename. Treat all template strings as untrusted text.
- `web-form` entries link to YAML files in the default branch's `.github/ISSUE_TEMPLATE` directory.
  GitHub handles form validation, required fields and submission. A filename alone cannot establish that
  GitHub accepts the form. `hasChooserConfig` reports the presence of `config.yml`. Open `chooserUrl`
  for contact links, chooser settings and any inherited options GitHub offers. Core does not infer a
  second repository to read or apply chooser settings to API creation.
- For a blank issue, omit `template` and supply a title as usual. For Markdown, show the effective
  title and body for review. Each explicit argument replaces its default, including `body: ''`.
  A missing body defaults to an empty string. A nonblank title is required after applying defaults.
  Labels, assignees and issue types are never applied by this operation.

Pass the same selection to `writeIssue` with `action: 'create'`, the original explicit arguments and
`template: { id, expectedViewerId: viewerId, reviewedTitle, reviewedBody }`. If the supplied viewer ID
no longer matches, the write returns `no-connection` with `mutationDispatched: false`.
Both methods accept a second argument that returns
whether the host selection is current for this template operation. Core reads the template again and
rejects missing IDs or changed effective content before creating. Use the returned GitHub snapshot.
If the result is `unknown` without `mutationDispatched: false`, reconcile on GitHub before retrying.

### GitHub.com issue clones

Call `getGitHubIssueClonePrefill` with `providerId: 'github'`, `connectionId`, `expectedLogin`,
`source: { owner, repo, number, expectedNodeId? }` and `destination: { owner, repo, expectedNodeId? }`.
The optional source ID pins the issue. The optional destination ID pins the repository. A private or
internal issue cannot be cloned into a more visible repository. Repositories at the same visibility
can still have different audiences. Show both canonical repository names before requesting approval.

The read returns the verified viewer, source, destination, eligible destination choices and reasons
for skipped metadata. Treat every title, body and name as untrusted text. The body retains Markdown
links. Core never downloads or uploads attachments, copies discussions or creates catalog entries.
Keep the successful result as `prefill`. The optional second argument checks the host selection.
The third receives a function that checks whether the selected connection is still current.
Keep that function in memory and include it in the approval and write checks.

After approval call `writeIssue` with the same account, destination `owner` and `repo`,
`action: 'create'`, `clone: { prefill }` and the host check as the second argument. Optional top-level
`title` and `body` replace source values, including an explicit empty body. Omit `template`.
Include only approved IDs from `prefill.eligible` in `clone` as `labelIds`, `assigneeIds`, `issueTypeId`,
`milestoneId` or `projectV2Ids`. Core reads the prefill again, rejects changes and sends a single
`createIssue` mutation. To create a blank issue, omit both `clone` and `template` and provide a title.

Use the returned issue identity and URL to refresh the destination. Each requested ID has a
`metadata` result of `applied`, `omitted` or `unverified` from a separate read of the new issue.
[GitHub can omit metadata when permissions are limited](https://docs.github.com/en/rest/issues/issues#create-an-issue).
A failed verification leaves the confirmed issue intact. Reconcile any missing fields against that
issue and approve any further changes separately. If the creation result is `unknown` without
`mutationDispatched: false`, check the destination for the new issue before doing anything else.

### GitHub Enterprise Server issue and pull request metadata

The assignee, label and milestone methods below and the [pull request metadata methods](#github-pull-request-metadata)
accept `providerId: 'cloud-github-enterprise'`. Pass the exact installation origin in `domain`, including
the scheme and any non-default port, for example `https://git.example.org:8443`. Use the selected
`connectionId` and `expectedLogin` throughout. Use the same server's default GraphQL node IDs as the issue
or pull request read. An issue and a pull request with the same number are different targets.

Every successful Enterprise Server call returns `installationOrigin`. Check it against the approved
`domain` and pass it back unchanged on writes, along with the resource, repository and connection pins.
Reads may omit it. A mismatched origin stops the operation before any provider request. For GitHub.com
omit `installationOrigin` on all calls. GitHub.com results omit the field.

Core checks repository triage permission for assignee and milestone changes on Enterprise Server and
`viewerCanLabel` for labels. A permission refusal returns `forbidden`. An unknown choice can return
`not-assignable`, `not-assigned` or `not-found`. Label and assignee changes affect only the selected IDs.
A fresh read confirms the requested change and includes concurrent additions. If a dispatched write
returns `unknown`, reconcile with a fresh read and never automatically retry it.

### GitHub issue assignees

Use the selected GitHub `providerId`, `connectionId`, `expectedLogin`, `owner`, and `repo` on all three
calls. Core checks the viewer with the selected credential. Each success includes a `connectionProof` and
`repositoryNodeId`. Return these as `expectedConnectionProof` and `expectedRepositoryNodeId` when continuing
a list or submitting an approved change. A manager restart or credential change invalidates the proof.
As with issue relationships, the optional second argument checks whether the host selection is current,
and the third captures a function the host can use to check it again before showing results.

1. Call `listGitHubIssueAssignableUsers` with an optional `query` and `limit` (1 to 100). Each entry in
   `users` has a GitHub `login` and a GraphQL `nodeId`. Pass `nextCursor` as `cursor` with the same query,
   connection proof, and repository ID for the next page.
2. Call `resolveGitHubIssueAssignees` with the issue `number` and, when available, `expectedNodeId` from
   the issue read or creation receipt. This returns the canonical `issue` snapshot and its current
   `assignees`. Include `action` (`add` or `remove`) and one to ten unique `logins` to resolve `selected`
   for approval. Core checks assignment permission when an action is requested. Additions require an
   exact login match among assignable users. If a login search still has more results after ten pages
   of up to 100 candidates, Core returns `unknown` without dispatching. Removals use the current
   assignees, including people who no longer appear in the candidate list.
3. Call `writeGitHubIssueAssignees` with the same scope, both pins, `number`, `expectedNodeId` set to
   `issue.nodeId`, the approved `action`, and the approved `selected` accounts as `assignees`. Core
   rechecks the selection and sends at most one additive or subtractive mutation. An already satisfied
   addition succeeds without a mutation only if all selected users are still assignable. GitHub allows [ten assignees per issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users).
   A successful write returns the issue and all assignees confirmed by a fresh read.

The operation returns `no-connection` if the account differs, `not-assignable` for an unavailable addition,
and `not-assigned` for a removal that no longer matches. Other failures use the issue write reasons.
`mutationDispatched: false` means Core stopped before dispatch. For `unknown` without that flag, read the
issue again before deciding what to do. This includes a read that cannot confirm preservation of other
assignees, even if a concurrent edit could explain the change. Never replay an unconfirmed mutation
automatically. A rejected credential can be refreshed on a later operation. Resolve the selection again
with the same account before submitting another change.

### GitHub issue labels

Use the same GitHub connection, viewer, repository and optional session callbacks as for issue
assignees. Each successful call returns a `connectionProof` and `repositoryNodeId`. Pass them back as
`expectedConnectionProof` and `expectedRepositoryNodeId` to keep the selection tied to that credential
and repository. A label has a display `name` and a GraphQL `nodeId`.

1. Call `listGitHubIssueLabels` with `providerId`, `connectionId`, `expectedLogin`, `owner` and `repo`.
   Use `labels` as repository choices. To continue, pass `nextCursor` as `cursor` with both pins.
2. Call `resolveGitHubIssueLabels` with the same scope, issue `number` and, when available, `expectedNodeId`.
   The result contains the canonical `issue` and its current `labels`. Include `action` (`add` or `remove`)
   and one to 100 distinct `labelNodeIds` to check `viewerCanLabel` and resolve `selected` for approval.
3. Call `writeGitHubIssueLabels` with both pins, the same scope, `number`, `expectedNodeId` set to
   `issue.nodeId`, the approved `action` and the approved `selected` array as `labels`. Core verifies
   each ID, name and repository again. It sends at most one [incremental GitHub mutation](https://docs.github.com/en/graphql/reference/issues#addlabelstolabelable)
   for the labels that still need to change. Adding a present label or removing an absent one succeeds
   without a mutation if the selection is still valid. A fresh read confirms the result and includes
   any labels added concurrently.

Failures use the issue write reasons. A missing, renamed or foreign label returns `not-found` before
dispatch. `mutationDispatched: false` means no write was sent. If the result is `unknown` without this
flag, read the issue again before deciding how to proceed. This includes a failed confirmation or the
loss of an unrelated label. Never replay an unconfirmed write automatically.

### GitHub issue milestones

Use the selected GitHub `providerId`, `connectionId`, `expectedLogin`, `owner`, `repo` and issue
`number` throughout. Pass the same session callbacks as for labels.

1. `listGitHubIssueMilestones` returns the canonical `issue`, a page of `milestones` and the
   independent `current` value, which is null when the issue has no milestone. For subsequent pages,
   pass `nextCursor` as `cursor` and pin `expectedConnectionProof`, `expectedRepositoryNodeId` and
   `expectedNodeId` to the returned `connectionProof`, `repositoryNodeId` and `issue.nodeId`.
2. `resolveGitHubIssueMilestone` reads the current value. Pass a milestone node ID as `milestoneNodeId`
   to assign or explicit `null` to clear. Either intent checks permission and returns
   `selected` for approval. Display the account, issue, current value and requested change.
3. `writeGitHubIssueMilestone` requires all three pins, `selected` as `milestone` and
   `current?.nodeId ?? null` as `expectedCurrentNodeId`. Core rechecks permission, repository and
   milestone identity. A matching state succeeds without dispatch. A different concurrent selection
   invalidates the approval. Core sends at most one [updateIssue](https://docs.github.com/en/graphql/reference/issues#updateissue)
   with only the issue ID and milestone ID or null, then confirms by reading the issue.

A failure with `mutationDispatched: false` means no mutation was sent. Otherwise read the issue
again before deciding what to do. Never retry an uncertain write automatically.

### GitHub issue membership in Projects v2

For GitHub Enterprise Server issue and pull request Projects operations, pass the selected
connection's canonical web origin as `domain`, including any non-default port. Keep the
returned `installationOrigin` with the approval and supply it unchanged on every write.
Use only node IDs returned by that installation and account. A server may lack Projects
or individual field types. Keep ordinary issue and pull request reads independent.

1. Call `listGitHubIssueProjects` with the selected GitHub connection, expected login,
   repository and issue number. The result includes active and archived memberships. Supply
   `projectOwner` to include accessible projects owned by a user or organization.
2. Call `resolveGitHubIssueProject` with the issue node ID, owner, project ID and action.
   Keep the returned repository, viewer and project owner IDs, connection proof and item
   state for the approval. A null item means the issue is absent. Adding an archived item
   leaves it archived. Use `restore` to reactivate it.
3. Pass those values to `writeGitHubIssueProject`. Add uses the issue ID. Remove, archive
   and restore use the project item ID. Removing an item keeps the repository issue.
   A confirmed result includes the observed memberships and whether a mutation was sent.
   After an uncertain outcome, read again before requesting another approval.

GitHub OAuth requires `read:project` or `project` to read and `project` to write.
For `project-scope`, prompt the user to reconnect GitHub with Projects permission.

### GitHub project item Status

1. Pick a membership from `listGitHubIssueProjects`. Pass its `projectOwner` (login),
   `projectId` and `itemId` with the selected connection, expected login and issue
   address to `resolveGitHubIssueProjectStatus`. Display `field.options` and `current`
   using the original GitHub names. A null current value means the field is empty.
2. Resolve with `forWrite: true` before requesting approval. Read-only access can
   display the picker. Writing requires an active item, an open project and update
   permission. An unavailable membership returns `project-unavailable`. A missing,
   issue-linked or non-single-select Status field returns `unsupported`.
3. Keep the connection proof and the viewer, repository, issue, project owner,
   project, item and field IDs from that read. Pass the approved `expectedCurrent`
   and `option` as ID/name pairs to `writeGitHubIssueProjectStatus`. Use explicit
   null for an empty prior value or to [clear the field](https://docs.github.com/en/graphql/reference/projects#clearprojectv2itemfieldvalue).
   A changed selection or stale value returns `project-changed` before dispatch.
4. Core skips a matching value or sends one [field update](https://docs.github.com/en/graphql/reference/projects#updateprojectv2itemfieldvalue)
   or clear. Check the returned issue state and memberships for effects of project
   automation. If confirmation fails after dispatch, refresh the issue and projects
   before seeking a new approval. Never replay a mutation automatically.

### GitHub project item fields

1. Use the same connection, issue address, project owner, project ID and item ID as
   for Status. Call `resolveGitHubIssueProjectFields` to read `fields` for that item.
   Each field includes an ID, name, type, editability and current value. An editable
   field with `current: null` is empty. Treat mirrored issue fields, computed fields
   and unsupported types as read-only. Use the dedicated Status methods above for Status.
2. Resolve with `forWrite: true` and check `editable` before requesting approval.
   Show the selected account, issue, project, field, prior value and proposed change.
   Look up choices by ID in that field's `options`. Send the complete approved field
   as `expectedField` to `writeGitHubIssueProjectField` along with the same connection
   proof and identity pins as Status. Use one of these [field values](https://docs.github.com/en/graphql/reference/projects#projectv2fieldvalue)
   for `value`, or explicit `null` to clear.

   | Type          | Example value                                              |
   | ------------- | ---------------------------------------------------------- |
   | Text          | `{ type: 'text', text: 'Ready for review' }`               |
   | Number        | `{ type: 'number', number: 0 }`                            |
   | Date          | `{ type: 'date', date: '2027-01-15' }`                     |
   | Iteration     | `{ type: 'iteration', iterationId: 'sprint-id' }`          |
   | Single select | `{ type: 'singleSelect', optionId: 'priority-id' }`        |
   | Multi-select  | `{ type: 'multiSelect', optionIds: ['one-id', 'two-id'] }` |

3. Multi-select replaces the full selection. Supply unique option IDs in any order.
   Empty lists and blank text are invalid. Core rechecks access, membership, field
   definition, options and prior value before skipping a matching value or sending
   one mutation. If the approval is stale, resolve again and seek fresh approval.
4. On success, use the returned fields, issue and memberships to refresh the view.
   If the mutation may have been dispatched and confirmation fails, re-read the item
   and issue before requesting another change. Never retry automatically.

Live verification through Kepler's native MCP awaits the GitHub OAuth `project`
scope. Track the remaining checks in [Kepler #6911](https://github.com/gitkraken/kepler/issues/6911).

### GitHub pull request Projects v2

Use the selected GitHub connection and expected login with the pull request's base repository,
number and canonical GraphQL node ID (`expectedNodeId`). `listGitHubPullRequestProjects` returns the
canonical `pullRequest` with its state and active and archived memberships. Supply `projectOwner`
to include the accessible project catalog for that user or organization.

| Action                                         | Resolve before approval                 | Write after approval                  |
| ---------------------------------------------- | --------------------------------------- | ------------------------------------- |
| Add, remove, archive or restore the membership | `resolveGitHubPullRequestProject`       | `writeGitHubPullRequestProject`       |
| Set or clear Status                            | `resolveGitHubPullRequestProjectStatus` | `writeGitHubPullRequestProjectStatus` |
| Set or clear an editable field                 | `resolveGitHubPullRequestProjectFields` | `writeGitHubPullRequestProjectField`  |

Use the repository, viewer, project owner and item pins from the resolved plan and keep the
connection proof in the host. Membership operations use the pull request node ID when adding
and its project item ID when removing, archiving or restoring. Status and field writes require
an active membership in the selected project. Use `forWrite: true` on those resolves before
approval. The option or field definition and its prior value must match the selected project item.
The [Status](#githubcom-project-item-status) and [field value](#githubcom-project-item-fields)
contracts above also apply to pull requests.

Writes require the `project` scope and project update access. After success, refresh with the
returned pull request, memberships and field state. Re-read GitHub after an uncertain result
before seeking a new approval.

### GitHub.com native issue statuses and duplicates

Use the selected GitHub.com connection and the same session callbacks as for issue types.
GitHub's [issue statuses](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses)
are in public preview. An issue can have a null status even when the viewer has access.
The Projects v2 Status field has its own options and permissions.

1. Call `listGitHubIssueStatuses` for the issue. Use the returned IDs and categories.
   Keep the existing `writeIssue` close and reopen actions available without a catalog.
2. Call `resolveGitHubIssueStatus` with the selected `statusNodeId`. For the duplicate
   category, supply a separate `duplicateTarget` by owner, repository and issue number.
   A null `statusNodeId` requests a duplicate closure through `closeIssue` and also requires
   a target. GitHub can accept a closed target or a target in another accessible repository.
3. Bind approval to the login, connection, proof, repository and issue node IDs, selected
   option and resolved target. Pass the original `state`, `stateReason`, `current` and
   `duplicateOf` together as `expected` to `writeGitHubIssueStatus`. Core rechecks the
   selection before sending at most one mutation.
4. Read the resulting state and reason from the response. Only `duplicateOf` confirms
   the link. Setting the duplicate closing reason alone can leave it null.
   Refresh both issues on success or possible dispatch. Never replay an uncertain write.

### GitHub.com organization issue fields

Use the selected GitHub.com connection and the session callbacks above.

1. Call `listGitHubIssueFields` for the owning organization's visible definitions,
   options and populated values. A visible field with no entry has `current: null`.
   An inaccessible or incomplete catalog or value response fails the read. Never infer
   that a hidden field is empty. Text, number and multi-select are read-only pending
   live verification. Use the separate project APIs for project item fields.
2. Call `resolveGitHubIssueField` with the field ID and an explicit `change`. Set a date
   with a YYYY-MM-DD value or a single-select with an option ID. To clear, pass
   `{ action: 'clear' }`. Show the field, old value, selection, issue and account.
3. For `writeGitHubIssueField`, retain the resolved field and current value as
   `expectedField` and `expectedCurrent`, plus the connection proof and the organization,
   repository and issue node IDs. Core checks permission and revalidates the target,
   catalog and previous value. A satisfied request skips dispatch. Otherwise one POST
   or DELETE targets the field. Read back after an uncertain result before requesting
   another approval.

### GitHub.com issue types

Use the GitHub.com connection and session callbacks described above. Keep the same account,
repository and issue throughout the operation.

1. Call `listGitHubIssueTypes` to read the current type and the repository owner's enabled
   `types`. A personal repository or missing catalog returns `catalog-unavailable`. A catalog
   with no enabled types returns `catalog-disabled`.
2. Call `resolveGitHubIssueType` with the issue's `expectedNodeId` and an `issueTypeNodeId`
   from the catalog, or explicit `null` to clear. Core checks `viewerCanType`. An ID outside
   the enabled catalog returns `type-unavailable`. Show the account, issue, `current` and
   `selected` values before approval.
3. Pass `selected` as `issueType`, `current?.nodeId ?? null` as `expectedCurrentNodeId`,
   and the returned connection proof, repository, organization and issue IDs as
   `expectedConnectionProof`, `expectedRepositoryNodeId`, `expectedOrganizationNodeId` and
   `expectedNodeId` to `writeGitHubIssueType`. Omitting `issueType` is invalid. Core rechecks
   these values and skips an already satisfied request. Otherwise it sends one update and
   reads the issue again. If confirmation fails, read the current type before requesting
   another approval.

### GitLab issue writes

For GitLab.com, use `providerId: GitCloudHostIntegrationId.GitLab` and
`baseUrl: 'https://gitlab.com'`. For GitLab Self-Managed, use
`providerId: GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted` and the selected
connection's installation URL with its scheme, port and path prefix if configured,
for example `https://gitlab.example.com:8443/gitlab`. Omit the trailing slash and API
suffix. Pass the selected `connectionId` in both cases.
Discovery accepts a decimal project ID or the full,
unencoded namespace and project path, such as `group/subgroup/project`. The output
identifies the credential's GitLab account and the canonical project. Issue methods also
return the issue's project-local `iid` and global `id` as decimal strings. When starting
from a GraphQL issue read, extract the decimal ID from `gid://gitlab/Issue/<id>`.
The same IID can identify different issues in two projects.

| Method                          | Additional input and result                                                                                                                                                                                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getGitLabIssueCreateOptions`   | Pass `project`. Returns the canonical project, supported creation fields, and `createCapability`.                                                                                                                                                                                  |
| `getGitLabIssueWriteOptions`    | Pass `project`, `iid`, and the optional `expectedIssueId`. Returns the issue, editable fields, and capabilities for edit, close, reopen and delete.                                                                                                                                |
| `resolveGitLabIssueWriteTarget` | Pass the same address. Use `intent: 'delete'` to check permission before showing confirmation.                                                                                                                                                                                     |
| `writeGitLabIssue`              | Pass the canonical `projectId` and `expectedAccountId`. Use `action: 'create'` with `title` and optional `description`. Edit, close and reopen also take the canonical `iid` and `expectedIssueId`. Editing takes a title, a description, or both. An empty description clears it. |
| `deleteGitLabIssue`             | After caller confirmation, pass `projectId`, `expectedAccountId`, `iid`, and `expectedIssueId`. Core verifies the selected account, target and delete permission again, then returns the pre-delete snapshot after GitLab acknowledges deletion.                                   |

Pass the canonical `expectedProjectPath` with a mutation to reject a renamed or moved
project. On Self-Managed installations, permanent deletion uses the Work Item API
and requires its effective `deleteWorkItem` permission and a delete response that
identifies the project. Edits and state changes use their own permission check.

Core reads token scopes and the project's and issue's effective permissions with the
selected credential. Project settings and the issue's current state also affect capability.
Line-start slash commands in descriptions are refused because GitLab can execute them
as other operations. Failures with `mutationDispatched: false` stopped before sending
the write. An `applied: 'maybe'` failure requires reconciliation before another attempt.
A `not-found` response can also mean GitLab hid a resource from the selected account.

### GitLab merge request writes

Use the same scope as GitLab issue writes. Self-Managed calls require
`GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted` and the selected connection's canonical
`baseUrl`, including its installation path. The result identifies the provider, base URL,
connection, authenticated account and canonical target project. `project` and `projectId` always name the
target project. A merge request is addressed by the target project, its project-local `iid`
and its global `id`, all decimal strings. Writes may also pass `expectedProjectPath`, and
a moved or renamed project then reports `conflict`.

| Method                                 | Additional input and result                                                                                                                                                                                                                                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getGitLabMergeRequestCreateOptions`   | Pass `project` and, for a fork, `sourceProject`. Returns both canonical projects, the target's `defaultBranch`, creation fields, draft support and `createCapability`.                                                                                                                                          |
| `getGitLabMergeRequestWriteOptions`    | Pass `project`, `iid`, and the optional `expectedMergeRequestId`. Returns the merge request, editable fields, and capabilities for edit, close, reopen, delete and merge. An open merge request carries the live `targetSha`.                                                                                   |
| `resolveGitLabMergeRequestWriteTarget` | Pass the same address. `intent: 'delete'` checks permission before confirmation. `intent: 'merge'` also returns `merge`: the execution, merge method, squash state and source branch removal a merge would apply.                                                                                               |
| `writeGitLabMergeRequest`              | Pass the canonical `projectId` and `expectedAccountId`. `action: 'create'` takes `sourceBranch`, `targetBranch`, `title`, and optional `description`, `sourceProjectId` and `draft`. Edit, close, reopen and merge take `iid` and `expectedMergeRequestId`. The result `status` names what GitLab acknowledged. |
| `deleteGitLabMergeRequest`             | After caller confirmation, pass `projectId`, `expectedAccountId`, `iid`, and `expectedMergeRequestId`. GitLab lets project owners delete merge requests. Returns the pre-delete snapshot with `status: 'deleted'`.                                                                                              |

A create is posted to the source project and names the target, verifies that both branches
exist, and reports `conflict` with the open merge request GitLab already has between the
two branches. Core looks for it among the first 100 open merge requests with those branch
names; past that, GitLab's own refusal still reports `conflict`, without the merge request.
GitLab enforces that uniqueness, so a create that ended with `applied: 'maybe'` can be
checked by reading again. GitLab marks a draft by its title: `draft: true` adds the
`Draft:` prefix, a title edit keeps the merge request's current draft state, and a title
that would change it is refused as `invalid-input`.

A title or description edit sends the `lock_version` GitLab reported with the merge request
(GitLab 19.7 and later). An edit that raced another title, description or draft change
reports `conflict`, and Core does not send it again. A response without `lock_version` is
edited without that fence.

A delete may pass `expectedState`, and a merge request in another state reports `conflict`.
Core sends a conditional delete based on the `updated_at` it read. GitLab responds with
`conflict` when its conditional check sees a newer update, such as a reopen, edit or comment.
The fence cannot distinguish updates within the millisecond GitLab reported, and GitLab's
check is separate from the deletion. Core requires an `updated_at` timestamp with at
least millisecond precision.

A merge revalidates the caller's `expectedExecution`, `expectedMergeMethod`,
`expectedRemovesSourceBranch`, `expectedSourceProjectId`, both branch names,
`expectedSourceSha`, `expectedTargetSha` and `squash`. The project owns the merge method,
and Core never chooses another. GitLab compares the source commit atomically. Core reads
the target branch and its tip immediately before dispatch, and GitLab offers no atomic
guard for them. The capability's `squash` says what the merge may pass: `required` takes
`squash: true`, `unavailable` takes `false`, and `optional` takes either. A merge request
already set to squash is `required`, because GitLab's merge endpoints cannot turn squashing
off. A source or target change detected before dispatch reports `source-changed` or
`target-changed`. A changed merge method or option reports `conflict`.
`removesSourceBranch` is what the merge asks for: GitLab may keep
a protected source branch, or one the merging user cannot delete.

Core reports `merged` only when GitLab's receipt still names the approved source project,
both branches and the source commit. A merge it cannot tie to them, including one it
observes after GitLab answered `422`, is `applied: 'maybe'`.

`execution: 'merge'` merges directly and returns `status: 'merged'`. Self-Managed direct
merges check the live branch tips, then reread the canonical merge request and project
policy before dispatch. The final permission read must still agree with the merge
request's source project, branches and head. Core passes the approved source-branch
removal setting explicitly.
GitLab checks the source SHA atomically. The target branch, target SHA and project
policy can still change after these reads because GitLab's merge API does not accept
them as preconditions. A receipt with an inconsistent squash result, or a `422` with
an open MR when GitLab could already have persisted the requested squash setting,
is reported as `applied: 'maybe'`.
On installations whose schema lacks `squashReadOnly`, the target's REST squash setting
and the merge request's effective squash state determine the capability. If GitLab omits
the squash policy, merge is unavailable while other operations remain available according
to their permissions. Self-Managed deletion requires the project owner access level and
a timestamp usable by the conditional REST delete endpoint.

On a GitLab.com project with
merge trains, `execution` is `'train'`: Core adds the merge request to the train without
auto-merge and returns `status: 'queued'` while the merge request stays open. Core never
merges around a train, never schedules auto-merge, and never falls back from one execution
to the other. A merge request that is already set to auto-merge, or that cannot join its
train yet, reports merge as unavailable. A train answers the same `409` for a source commit
that moved and for auto-merge enabled meanwhile, so a refused enqueue reports `conflict`.
Core reports `queued` only when the train entry GitLab answers with, or the merge request's
own train status when that page does not hold it, names this open merge request on the
approved target branch. Anything else is `applied: 'maybe'`, and Core does not enqueue again.
On Self-Managed, a project that requires a train reports `unsupported` with the
`merge-train` blocker.

An unavailable or refused merge reports `policy-blocked` with a `blocker` (`conflicts`,
`pipeline`, `approvals`, `discussions`, `draft`, `rebase`, `status-checks`, `checking`,
`merge-train`, `auto-merge` or `other`) and GitLab's `mergeStatus`. `checking` means
GitLab is still computing mergeability, so read again. The other failure rules of
GitLab.com issue writes apply.

What GitLab says about a rejected issue or merge request write is bounded before it reaches
the caller. `fieldErrors` from GitLab name only `title` and `description`, and `messages`
holds at most three entries. Each text is cut to 300 characters, loses control and format
characters, has the connection's token and other credentials replaced with `[redacted]`,
and is dropped when it carries markup. `mergeStatus` is present only when it is a GitLab
status identifier.

### Jira Cloud and Data Center issue writes

Use the tracker methods on `IntegrationManager` from `@gitkraken/core-gitlens/plus/integrations/index.js`.
Each call takes `providerId: IssuesCloudHostIntegrationId.Jira`, the selected `connectionId` and that
connection's `resourceId` (the Atlassian cloud ID). The manager looks up the site's URL with the same
credential used for reads. If you supply `expectedAccountId`, the account returned by Jira's `/myself`
must match. Use the returned `accountId` for subsequent calls. Issue and project keys can repeat across
sites, so retain the cloud ID alongside the canonical issue ID.

For Data Center, use `providerId: IssuesSelfManagedHostIntegrationId.JiraServer` with the selected
`connectionId`, the existing read `resourceId` (the installation host, including any port), and `siteUrl`.
`siteUrl` must be the exact normalized scheme, host, port and full context path returned by discovery,
without a trailing slash. Core binds it to the selected stored session's configured address; it never
uses the caller's URL as an independent destination. Different connections on the same host can name
different context paths. Scheme-less stored addresses use the session's protocol, defaulting to HTTPS.
The returned Data Center `accountId` is `/myself.key`, not the username. Supply it as `expectedAccountId`
to bind subsequent calls; it is mandatory for deletion.

Data Center edit, transition and delete also require `expectedProjectId`, taken from the resolved
receipt's `project.id`. Core checks that project alongside the canonical issue ID, including when
`issue` is a numeric ID. Keep the canonical key too, so moved-key aliases are refused. Cloud callers
do not need the additional project precondition. The methods and success DTOs are shared:

| Method                                | Additional input                                                                                                   | Success                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `getIssueTrackerCreateOptions`        | `project` (key or ID), optional `issueTypeId`                                                                      | Canonical project, its `issueTypes` or the selected type's `fields`, and `truncated`.                                             |
| `getIssueTrackerIssueWriteOptions`    | `issue` (key or ID), optional `expectedIssueId`                                                                    | Issue receipt, `accountId`, editable `fields`, `transitions`, permission flags and `deleteCapability`.                            |
| `writeIssueTrackerIssue`              | `action: 'create'`, `project`, `issueTypeId`, `summary`, optional `description` and `fields`                       | Created issue receipt and `accountId`.                                                                                            |
| `writeIssueTrackerIssue`              | `action: 'edit'`, `issue`, `expectedIssueId`, at least one change in `summary`, `description` or `fields`          | Updated issue receipt and `accountId`.                                                                                            |
| `writeIssueTrackerIssue`              | `action: 'transition'`, `issue`, `expectedIssueId`, `transitionId`, optional `summary`, `description` and `fields` | Updated issue receipt and `accountId`.                                                                                            |
| `resolveIssueTrackerIssueWriteTarget` | `issue`, optional `expectedIssueId` and `intent: 'delete'`                                                         | Canonical issue receipt and `accountId` for a confirmation UI. Delete intent also checks the credential, permission and subtasks. |
| `deleteIssueTrackerIssue`             | `issue`, `expectedIssueId`, `expectedAccountId`                                                                    | Pre-delete issue receipt and `accountId` after Jira acknowledges the delete.                                                      |

Use the metadata for the exact project, issue type or transition you selected. Each field carries its
ID, operations, required and default flags, and any schema or allowed values Jira sends. Create
metadata is read in at most 20 requests of up to 50 entries each. Check `truncated` before treating the
returned list as complete. Pass Jira REST field values as a map keyed by field ID. Use the top-level
inputs for `summary`, `description`, `project` and `issueTypeId`. A transition takes `summary` and `description` only when
its screen sets them. Jira REST v2 accepts Jira wiki markup
strings for rich-text fields. The caller is responsible for converting other formats.

For an existing issue, retain the returned key and canonical ID together. Edit, transition and delete
resolve the address again and send the mutation by canonical ID. A key Jira resolves to a moved issue
or an ID that differs from the observed ID returns `conflict`. Each receipt contains the site, canonical ID
and key, browser URL, project ID and key, issue type, summary, and workflow status ID, name and category.

Before presenting a delete confirmation, resolve with `intent: 'delete'`. Delete checks the same
site, account and issue on execution. Issues with subtasks are refused. For Cloud, the site grant must include
the `delete:issue:jira` granular scope or the `write:jira-work` classic scope, and the user also needs
Jira's Delete Issues permission. The GitKraken Jira grant currently needs an updated scope and
reconnection before delete is available.

Data Center checks the current user's project/issue permissions and the transitions Jira currently
returns, including their editable screen fields. It does not use Cloud OAuth discovery, Cloud scopes
or ADF. Pass a provider-native string description; convert Markdown to Jira wiki markup in the caller.
Create metadata requires Jira 8.4 or newer and uses the project/type-scoped REST v2 endpoints.
Both the documented `start`/`last` and newer `startAt`/`isLast` page formats are supported.
See [Atlassian's create metadata guide](https://developer.atlassian.com/server/jira/platform/jira-rest-api-examples/)
and [Data Center REST reference](https://docs.atlassian.com/software/jira/docs/api/REST/9.17.0/).

Data Center refuses invalid or mismatched configured URLs, redirects and percent-encoded context paths.
Expired stored credentials return `no-connection`; writes do not refresh them. Core checks that the
connection remains current before returning discovery results or dispatching a mutation. For existing
issues it also rechecks issue and project identity after reading permission and workflow metadata.
Jira does not provide an atomic project/issue precondition for these mutations. Subtask cascade
deletion and attachment uploads are outside this API.

Failures have `ok: false` and a typed `reason`. An `invalid-input` result may include `fieldErrors`
and `messages` from Jira. A scope mismatch returns `insufficient-scope` without expiring the read
credential. `mutationDispatched: false` means Core stopped before sending the write. Treat
`applied: 'maybe'` as uncertain and reconcile the issue state before retrying. A successful delete
requires Jira's `204` acknowledgement. Jira can also return `404` when visibility changes. [Jira Cloud REST v2 issue operations](https://developer.atlassian.com/cloud/jira/platform/rest/v2/api-group-issues/)

### Linear issue writes

Import the Linear methods and types from `@gitkraken/core-gitlens/plus/integrations/index.js`. Every
request identifies the `connectionId` and the expected Linear `organizationId`. Use the live workspace
ID from Linear discovery. Success results include the viewer's `accountId` and the workspace's
`id`, `urlKey`, `url` and `name`. Pass `expectedAccountId` to verify a previously observed viewer
and `expectedOrganizationUrlKey` to verify the workspace slug case-insensitively.

| Method                                         | Input beyond the workspace and connection                                               | Success                                                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `getLinearIssueCreateOptions`                  | Team UUID (`teamId`) or exact canonical `teamKey`                                       | Team ID, key and name, plus its live workflow states.                                                              |
| `getLinearIssueWriteOptions`                   | Issue identifier or UUID (`issue`), optional `teamId` and `expectedIssueId`             | Canonical issue, valid workflow states and explicit unknown edit/delete permissions.                               |
| `resolveLinearIssueWriteTarget`                | Same as `getLinearIssueWriteOptions`                                                    | Fresh canonical issue and account identity for confirmation or revalidation.                                       |
| `writeLinearIssue` with `action: 'create'`     | `teamId`, nonblank `title`, optional Markdown `description` and `stateId`               | Created issue receipt.                                                                                             |
| `writeLinearIssue` with `action: 'edit'`       | `teamId`, `issue`, `expectedIssueId`, at least one of `title` or `description`          | Updated issue receipt.                                                                                             |
| `writeLinearIssue` with `action: 'transition'` | `teamId`, `issue`, `expectedIssueId`, `stateId`                                         | Updated issue receipt.                                                                                             |
| `deleteLinearIssue`                            | `teamId`, `issue`, `expectedIssueId`, `expectedAccountId`, `expectedOrganizationUrlKey` | Pre-delete issue receipt and `deletion.trashed: true`, with `deletion.archivedAt` when Linear returns a timestamp. |

The team lookup works independently of the first page of the general team listing. Workflow
discovery fails if the state list cannot be read in full. State entries contain `id`, `name`, Linear's
`type` and the normalized `category`. Creation and transitions accept live state UUIDs belonging to
the selected team. Reserved duplicate states require an issue relation and are excluded from these
options. An omitted initial state lets Linear choose its default. On edit, an omitted description
retains the current value and an empty string clears it.

An issue receipt contains the canonical UUID, identifier, URL, title, update timestamp, team and
current state. Issue discovery and target resolution return the issue's live team. Supply `teamId`
to require a matching team on these reads. Edit, transition and delete require both the team and the
expected issue UUID and dispatch by canonical UUID. Issue identifiers must match the issue's current
identifier case-insensitively. A moved or renamed identifier returns `conflict`; use the UUID in
`issue` to address the issue by its stable ID. A supplied workspace slug or team mismatch also returns
`conflict`. A viewer mismatch returns `forbidden`. Linear evaluates access on each
mutation. GitKraken's OAuth configuration requests `read`, `write`, `issues:create` and
`comments:create`; issue creation, including an initial state, and issue updates use the write grant.
An explicit OAuth scope refusal returns `insufficient-scope`; account or policy denials return
`forbidden`.

Deletion moves the issue and accessible unarchived sub-issues to the trash. Linear retains them for
30 days. Archiving retains issues outside the active list, and immediate permanent deletion requires
workspace entity-management permission. An issue in the trash returns `not-found` during write
option discovery, target resolution and mutation preflight, even if Linear still returns it by ID.
Point and batch issue reads also treat trashed issues as absent. Archived issues outside the trash
read as closed. If their trash status cannot be verified, the read fails.
Receipts include `archivedAt` when available. Archive-only issues remain addressable and Linear
evaluates mutation permissions. A successful create or update response can carry `trashed: true`
if Linear reports the issue in the trash in that receipt. Resolve the issue again before asking for
confirmation and carry the confirmed issue, team, viewer and workspace slug into
`deleteLinearIssue`. Linear has no atomic team precondition for these mutations.

Failures share `IssueTrackerWriteFailure`. `mutationDispatched: false` identifies a refusal before
sending the mutation. If `applied: 'maybe'` is present, reconcile the outcome before another write.
Core sends each mutation once. See [Linear's GraphQL API](https://linear.app/developers/graphql),
[OAuth scopes](https://linear.app/developers/oauth-2-0-authentication),
[GraphQL schema](https://studio.apollographql.com/public/Linear-API/variant/current/schema/reference/objects/Mutation)
and [delete and archive guidance](https://linear.app/docs/delete-archive-issues).

### Asana task writes

Import the Asana methods and types from `@gitkraken/core-gitlens/plus/integrations/index.js`. All calls use the explicitly selected `connectionId` and its OAuth token. Reads accept an optional `expectedAccountId`. Every mutation requires the viewer GID from `getAsanaTaskWriteAccount` or a previous read. Successful calls return the authenticated `account` with its `id`, `name`, and `email`. Every Asana identifier is a GID string.

| Method                                                   | Input beyond the connection and account                                                                                                         | Success                                                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `getAsanaTaskWriteAccount`                               | None                                                                                                                                            | The current Asana user.                                                                                  |
| `getAsanaTaskCreateOptions`                              | Optional `workspaceId`, and optional `projectIds` within that workspace                                                                         | Workspaces with their unarchived projects, or the pinned projects with their sections.                   |
| `resolveAsanaTaskWriteTarget`                            | `task` as a GID or an `app.asana.com` task URL, and optional `workspaceId` and `projectId`                                                      | Current task, workspace, every membership, the pinned project's membership, and individual capabilities. |
| `writeAsanaTask` with `action: 'create'`                 | `workspaceId`, `projectId`, nonblank `name`, optional `notes`, and optional `sectionId` of that project                                         | Created task and its membership in the project.                                                          |
| `writeAsanaTask` with `action: 'edit'`                   | `workspaceId`, `projectId`, `taskId`, optional current `sectionId`, and at least one of `name` or `notes`                                       | Updated task. An omitted value is preserved. An empty `notes` clears the notes.                          |
| `writeAsanaTask` with `action: 'complete'` or `'reopen'` | `workspaceId`, `projectId`, `taskId`, and optional current `sectionId`                                                                          | Updated task with `completed: true` or `false`, respectively.                                            |
| `writeAsanaTask` with `action: 'move'`                   | `workspaceId`, `projectId`, `taskId`, current `sectionId` (or `null`), and `destinationSectionId` of the same project                           | Updated task with both `sourceSection` and `destinationSection`.                                         |
| `deleteAsanaTask`                                        | `workspaceId`, `projectId`, `taskId`, resolved `sectionId`, `completed`, `modifiedAt`, and `membershipProjectIds` values, and `confirmed: true` | Pre-delete task, workspace, project, and membership with `deletion.trashed: true`.                       |

Task receipts include the GID `id`, `name`, `notes`, permalink `url`, `completed`, `modifiedAt`, `workspaceId`, every direct project membership in Asana's order with its nullable section, `inheritedProjects` with the projects a subtask belongs to only through an ancestor (absent when Asana's response omits `effective_memberships`), and the `assignee` with its `id`, nullable `name`, and nullable 60×60 `avatarUrl`. `assignee` is `null` for an unassigned task and absent when Asana's response omits it. Point reads accept task URLs in the `/0/<context>/<task>`, `/1/<workspace>/task/<task>`, and `/1/<workspace>/project/<project>/task/<task>` forms. The task GID is the identity; a URL's workspace or project must agree with explicit pins. The `/0/<context>/` segment can name a project, a tag, My Tasks, or a search, so Core ignores it and mutations rely on the explicit `projectId`. A read without a project works for a generic link and reports `project-required` for every action. [Asana task API](https://developers.asana.com/reference/tasks), [URL formats](https://forum.asana.com/t/upcoming-new-v1-asana-url-format-in-the-browser/1011489)

A task can belong to several projects. Every mutation requires exactly one direct membership in the pinned project, or returns `not-in-project`. A project the task only inherits from an ancestor has no section placement and cannot be pinned for any action, including editing and completion, so pin one of the task's direct projects. Editing and completion change the task in every project. A move changes only the section of the pinned project's membership. The destination section must belong to the pinned project, because adding a task to a section of another project would add the task to that project. Core never requests a membership change, but Asana has no conditional move: if the task is removed from the pinned project between Core's final read and the move, the move adds it back, and the receipt cannot tell that apart from a plain move. [Add task to section](https://developers.asana.com/reference/addtaskforsection), [create a task](https://developers.asana.com/reference/createtask)

Asana has no per-task permission read, so allowed actions are reported as `status: 'unknown'` and Asana decides on dispatch. The GitKraken Asana authorization requests `tasks:write` but not `tasks:delete`, which `DELETE /tasks/{gid}` requires. When the scopes the GitKraken backend reports for the connection omit `tasks:delete`, the delete capability is `insufficient-scope` and `deleteAsanaTask` refuses before dispatch. A 403 is reported as `insufficient-scope` only when Asana names the missing scope; otherwise it is `forbidden`. A 402 returns `payment-required` for premium-only features, and a 451 returns `legal-block`. [OAuth scopes](https://developers.asana.com/docs/oauth-scopes), [errors](https://developers.asana.com/docs/errors)

For deletion, resolve the exact target before presenting it for confirmation. Call `deleteAsanaTask` only after approval and carry the resolved viewer, workspace, project, task, and current section, plus the confirmed `completed` and `modifiedAt` values and the project GIDs of every confirmed membership, both direct and in `inheritedProjects`, because a deleted subtask also disappears from the projects it inherits. Asana does not update `modified_at` when a task joins or leaves a project, so Core refuses with `conflict` when the final read shows a different set of projects, and with `unknown` when a membership in it has no readable project or the read omits `effective_memberships`. Deletion moves the task to the deleting user's trash for 30 days and removes it from every project. [Delete a task](https://developers.asana.com/reference/deletetask)

Core revalidates the session, viewer, project, sections when needed, and finally the task and its membership before dispatch. Asana's write endpoints have no atomic precondition, so an external change can race the final read. A preflight refusal returns `mutationDispatched: false`. A definitive provider rejection returns a typed reason such as `forbidden`, `not-found`, `invalid-input` (with Asana's `messages`), or `rate-limit`. A lost or ambiguous mutation response returns `applied: 'maybe'`. A confirmed mutation whose session check or read-back fails returns `applied: 'yes'` with the `taskId` when known and no receipt; a read-back that does not show the requested change returns `conflict`. A success status with an empty, malformed, HTML, or other non-JSON body, or JSON whose `data` is not an object, proves nothing about Asana and returns `applied: 'maybe'`. Reconcile both outcomes using a read before attempting another write. Completion and moves reuse provider-apis' Asana client over Core's single-attempt request. The integration runtime's `http.fetch` must send `POST /tasks`, `PUT` and `DELETE /tasks/{gid}`, and `POST /sections/{gid}/addTask` in a single attempt.

### Trello card writes

Import the Trello methods and types from `@gitkraken/core-gitlens/plus/integrations/index.js`. All calls use the explicitly selected `connectionId` and its paired Trello app key and token. Discovery and point reads accept an optional `expectedAccountId`. Every mutation requires the Trello member ID from discovery or the read path. Successful calls return the authenticated `account` with its `id`, `username`, and `name`.

| Method                                                      | Input beyond the connection and account                                                                               | Success                                                                                |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `getTrelloCardCreateOptions`                                | Optional `boardId`                                                                                                    | Open boards and lists with allowed or unknown write permissions.                       |
| `getTrelloCardWriteOptions`, `resolveTrelloCardWriteTarget` | `cardId` as a canonical 24-character hexadecimal ID or case-sensitive short link, and optional `boardId` and `listId` | Current card, board, list, the board's open lists, and individual action capabilities. |
| `writeTrelloCard` with `action: 'create'`                   | `boardId`, `listId`, nonblank `name`, and optional `description`                                                      | Created card and destination.                                                          |
| `writeTrelloCard` with `action: 'edit'`                     | `boardId`, `listId`, canonical `cardId`, and at least one of `name` or `description`                                  | Updated card. An omitted description preserves its value. An empty string clears it.   |
| `writeTrelloCard` with `action: 'move'`                     | `boardId`, `listId`, canonical `cardId`, `destinationBoardId`, and `destinationListId`                                | Updated card with both `sourceList` and `destinationList`.                             |
| `writeTrelloCard` with `action: 'archive'` or `'restore'`   | `boardId`, `listId`, and canonical `cardId`                                                                           | Updated card with `closed: true` or `false`, respectively.                             |
| `deleteTrelloCard`                                          | `boardId`, `listId`, canonical `cardId`, resolved `shortLink` and `closed` values, and `confirmed: true`              | Pre-delete card, board, and list with `deletion.permanent: true`.                      |

Card receipts include the canonical `id`, board-local `idShort`, `shortLink`, `url`, `name`, `desc`, `dateLastActivity`, `boardId`, `listId`, and `closed`. Use the canonical `id` for every mutation. Point reads accept the `shortLink` from the `/c/<shortLink>/…` URL and work on visible archived cards and read-only boards. Supplied board and list pins must match the provider's current card coordinates. [Trello card REST operations](https://developer.atlassian.com/cloud/trello/rest/api-group-cards/), [Trello object definitions](https://developer.atlassian.com/cloud/trello/guides/rest-api/object-definitions/)

The GitKraken Trello authorization requests `read`, `write`, and `account`. Active normal members and board admins have board-role permission to write. Trello can still refuse a request under Workspace restrictions. Explicit board observers and inactive or unconfirmed memberships receive `forbidden`. An absent or inconclusive board role is reported as `permission: 'unknown'` or capability `status: 'unknown'`. A paid Workspace admin can edit boards without direct membership, so Trello decides whether to allow those writes. [Trello authorization](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/), [board permissions](https://support.atlassian.com/trello/docs/changing-permissions-on-a-board/), [Workspace admin permissions](https://support.atlassian.com/trello/docs/workspace-admin-capabilities/), [Workspace collaborator limits](https://support.atlassian.com/trello/docs/workspace-user-limit/)

Create discovery reads the member's open boards with their embedded open lists in one request. It includes boards where write permission is unknown. To check a board outside the member's board listing, pass its canonical `boardId`. A pinned board returns a typed failure if it is missing, closed, or inaccessible. Invalid embedded list data is reported in `boardFailures` by board ID. If every candidate has invalid list data, discovery returns `ok: false`, `reason: 'unknown'` and all board failures. An `unknown` failure reason covers unexpected provider responses or an unclassified transport failure. It is separate from the `unknown` board role or action capability reported on a successful discovery. [Member boards API](https://developer.atlassian.com/cloud/trello/rest/api-group-members/#api-members-id-boards-get), [nested lists](https://developer.atlassian.com/cloud/trello/guides/rest-api/nested-resources/#lists-nested-resource), [board lists API](https://developer.atlassian.com/cloud/trello/rest/api-group-boards/#api-boards-id-lists-get), [list API](https://developer.atlassian.com/cloud/trello/rest/api-group-lists/#api-lists-id-get)

Moves use the card update endpoint with `idList` and preserve the canonical ID, short link, and board-local number. Destinations must be different open lists on the pinned board. A different destination board returns `cross-board-move`. A move to the current list returns `invalid-input` before preflight. Restore an archived card before editing or moving it. Cards on a closed board or in a closed list remain resolvable, with mutations refused as `board-closed` or `list-unavailable`. Restore keeps the original list. [Trello card update API](https://developer.atlassian.com/cloud/trello/rest/api-group-cards/#api-cards-id-put)

For permanent deletion, resolve the exact target before presenting it for confirmation. Call `deleteTrelloCard` only after approval and carry the resolved member, board, list, and card IDs, plus the confirmed short link and archived state. The same confirmation applies to open and archived cards. A successful delete is permanent. [Trello delete API](https://developer.atlassian.com/cloud/trello/rest/api-group-cards/#api-cards-id-delete), [Trello archive and delete guidance](https://support.atlassian.com/trello/docs/archiving-and-deleting-cards/)

Core revalidates the pins and session before dispatch. Trello's write endpoints have no atomic precondition for the card's current board or list, so an external change can race the final read. A preflight refusal returns `mutationDispatched: false`. A definitive provider rejection returns a typed reason such as `forbidden`, `not-found`, or `rate-limit`. A lost or ambiguous mutation response returns `applied: 'maybe'`. Reconcile that outcome using a read before attempting another write. The integration runtime's `http.fetch` must send these Trello mutations in a single attempt. Follow-up proxy or connection-recovery attempts would bypass Core's preflight.

### Azure DevOps Services work item writes

Use the work item methods on `IntegrationManager` from `@gitkraken/core-gitlens/plus/integrations/index.js`.
Every request names `GitCloudHostIntegrationId.AzureDevOps`, the selected `connectionId`, the Azure
`organizationId` and `organizationName`, and the `projectId`. Use the IDs and names returned by
Azure discovery. Existing-item operations also take a numeric `workItemId` scoped to that organization
and project.

| Method                       | Additional input                                                                                         | Success                                                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `getWorkItemCreateOptions`   | Optional `workItemType` (Azure type name)                                                                | Enabled type names, or the selected type's fields, states, initial states and optional `bodyField`.                      |
| `getWorkItemWriteOptions`    | `workItemId`                                                                                             | Current work item with revision, editable fields, candidate states, optional `bodyField` and delete capability.          |
| `writeWorkItem`              | `action: 'create'`, `workItemType`, `expectedAccountId`, `fields`                                        | Created work item.                                                                                                       |
| `writeWorkItem`              | `action: 'edit'`, `workItemId`, `expectedAccountId`, `expectedRevision`, `fields`                        | Updated work item.                                                                                                       |
| `writeWorkItem`              | `action: 'set-state'`, `workItemId`, `expectedAccountId`, `expectedRevision`, `state`, optional `fields` | Updated work item with state name and Azure category.                                                                    |
| `resolveWorkItemWriteTarget` | `workItemId`, optional `intent: 'delete'`                                                                | Canonical item and account for confirmation, with capability on delete intent.                                           |
| `deleteWorkItem`             | `workItemId`, `expectedAccountId`, `expectedRevision`                                                    | Confirmed Recycle Bin result with `disposition: 'recycle-bin'`, `restorable: true`, `revision` and optional `deletedAt`. |

Pass the verified `accountId` returned by the options or target call as `expectedAccountId`. It is the Azure
profile ID. The organization-local member ID used for viewer filters has a different purpose. Core resolves
the selected read connection, checks the live Azure profile and the organization/project coordinates, and
rechecks that the selected connection's credential is unchanged before dispatch. A profile that doesn't match
`expectedAccountId` returns `no-connection`. Azure DevOps Services work item writes require an OAuth or Entra
credential that can read the live Azure profile. Core returns `unsupported` without sending a request to
Azure when the selected session has `type: 'pat'`. Before dispatch, an HTTP 401 or 403 that names a missing
scope returns `insufficient-scope`, any other HTTP 401 or a sign-in page returns `no-connection`, and any
other HTTP 403 returns `forbidden`.

Field keys are Azure reference names such as `System.Title` or `Custom.Sponsor`. For rich text, use the
returned `bodyField` such as `Microsoft.VSTS.TCM.ReproSteps` when available. Options report the type's
always-required writable fields, configured defaults and allowed values. A field without a value list has no
`allowedValues`. Azure assigns the area and iteration when a create omits them. `System.AreaPath` and
`System.IterationPath` are never required, and their values must be paths in the selected project. Of the
`System.*` fields, Core accepts only `Title`, `Description`, `AssignedTo`, `Tags`, `Reason`, `History`,
`AreaPath` and `IterationPath`; other fields follow Azure's read-only flag. Edits use `null` to clear a
field. Send the selected state name through `set-state`. Azure applies conditional field and transition
rules at save time. `Removed` is a workflow category that hides the item from boards, while delete moves it
to the Recycle Bin.

Keep the item and revision returned by target resolution across confirmation. Edit and state changes send
the expected revision as a JSON Patch precondition that Azure checks atomically. Azure exposes no such check
on DELETE and doesn't enforce the project in the DELETE path. Before sending the request, Core checks the
delete permission and test artifact types, then rereads the item for its project, revision and type, and
rechecks the credential last. Afterwards it verifies Azure's deletion record, from the DELETE response or
the Recycle Bin, by its item ID, project and revision. A plain success means the approved item was deleted
at the next revision. When the record shows another project, or doesn't show exactly the next revision, the
result is `{ ok: false, reason: 'target-changed', applied: true }`. It carries the deleted item's `project`
and, when Azure reports it, its `revision` under `deleted`, and the Recycle Bin `deletion`. `deletedAt` is an
ISO 8601 UTC timestamp, omitted when Core doesn't recognize Azure's deletion date format.
`deleted.project.id` equals the approved project's ID when only the revision differs; it's absent when Core
couldn't resolve the project. A missing `deleted.revision` means Azure didn't report it. Treat it as a
confirmed deletion that Core can't match to the approved item and revision, not as a success. Core never
sends a second DELETE, a restore or a permanent deletion. The delete capability reflects Azure's project
permission. It's `allowed: 'unknown'` when Azure won't report the permission to the credential, and Azure
decides at dispatch. Test artifacts use a separate Azure deletion flow and return `unsupported` for delete
intent. Core identifies them by type and by Azure's test work item categories.

Failures use `IssueTrackerWriteFailure`, including Azure field errors on `invalid-input` and `conflict`
for stale revisions. A scope refusal leaves the read connection usable. After dispatch, Azure's HTTP 401 or
403 is `insufficient-scope` when Azure names the missing scope and `forbidden` otherwise. An HTTP 429,
including one produced by the host's fetch, is `rate-limit` and never reported as applied. When Core cannot
confirm the result of a dispatched write, it returns `applied: 'maybe'`. Reconcile the provider state before
attempting a new write.

### Azure DevOps Server work item writes

Use the same five work item methods with `providerId: GitSelfManagedHostIntegrationId.AzureDevOpsServer`.
Pass the selected Server `connectionId` and its configured `baseUrl`, including the scheme, port and
context path. If the connection is configured at the collection itself, retain that path in `baseUrl`.
Set `organizationId`, `organizationName` and `collectionUrl` to the collection's ID, name and URL from
`listOrgs`. Pass the `projectId` discovered under that collection and, for an existing item, its numeric
`workItemId`. Core refuses a `baseUrl` or `collectionUrl` that differs from the connection's own, or that
names an Azure DevOps Services host, before sending any request.

The writer uses the selected Server connection's credential. On the first options or target call, omit
`expectedAccountId`. Pin the returned `accountId` for mutations and approvals. That ID identifies the
authenticated user in the selected collection. The installation-level ID from `getCurrentAccount` can
differ. Successful Server results identify the collection in `organization` and include `organization.url`.

Core negotiates the instance's Work Item Tracking REST version and requires the capabilities introduced
in Azure DevOps Server 2019. It reads fields and workflow transitions from the selected project. Azure
enforces the connection's work item scopes, project permissions and process rules at dispatch. An unknown
delete capability means Core could not verify the project permission before dispatch.

Pin the resolved connection, collection, project, account, item and revision across delete confirmation.
Core rereads the item and checks the credential before sending one recoverable DELETE. It reports success
only when the provider confirms the approved project and the next revision. Use the same
`target-changed` and `applied: 'maybe'` handling described above for a changed target or an uncertain result.

### Azure DevOps Services pull request writes

The following `IntegrationManager` methods and their types are exported from
`@gitkraken/core-gitlens/plus/integrations/index.js`.

| Method                                | Input                                                                                                          | Success                                                                                        |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `getAzurePullRequestCreateCapability` | `connectionId`, `organization`, project and repository names or IDs, optional `expectedAccountId`.             | Live Azure profile ID and canonical organization, project and repository.                      |
| `resolveAzurePullRequestWriteTarget`  | The same scope plus the pull request `number`.                                                                 | Live profile ID, pull request snapshot and action capabilities, including allowed merge types. |
| `writeAzurePullRequest`               | `connectionId`, `expectedAccountId`, `organization`, `projectId`, `repositoryId` and one of the actions below. | A typed write status and pull request receipt.                                                 |

- `create` takes fully qualified `sourceRef` and `targetRef` in the selected repository, `title` and optional `description`.
  When `supportsDraft` is true on the create capability, pass `draft: true` to create a draft.
- `publish` and `convert-to-draft` take `number`, `expectedVoteEffect` and `expectedReviewerVotes`.
  Use the action and vote effect from `capabilities.draftTransition` and the sorted nonzero votes from
  `pullRequest.reviewerVotes`. Core compares the PR creator with the selected account's authenticated user ID in the organization.
  It offers transitions for active PRs authored by that user.
  Before asking for confirmation, show that converting to draft clears all votes. Publishing resumes
  review, enables voting and triggers reviewer and policy evaluation. [Azure draft PR workflow](https://learn.microsoft.com/en-us/azure/devops/repos/git/pull-requests?view=azure-devops#draft-pull-requests).
- `edit` takes `number` and at least one of `title` or `description`. Pass an empty description to clear it.
- `abandon` and `reactivate` take `number`.
- `complete` takes `number`, `strategy`, `expectedSourceRef`, `expectedSourceSha`, `expectedTargetRef` and `expectedTargetSha`.
  Strategy values are `noFastForward`, `squash`, `rebase` and `rebaseMerge`.

Use the connection that read the repository or pull request. Keep the returned `accountId` as
`expectedAccountId` and the canonical repository and PR number across confirmation. This API uses Azure
DevOps Services OAuth or Entra credentials with profile, organization and repository access. Writes
require `vso.code_write` or a scope that includes it, such as `vso.code_manage`. A selected PAT reports
`unsupported`. Azure DevOps Server has its own integration. Core checks the live profile and the scope,
then checks that the same credential is still current immediately before dispatch.

Capabilities reflect repository and PR state, applicable blocking merge strategy policies, and the refs
available for confirmation. Azure evaluates the viewer's write permissions and required reviewers and
policies at dispatch. Draft and fork PRs are unavailable for completion through this API. For drafts,
Azure requires a ready PR. The completion contract carries the source ref in the selected repository,
which cannot identify a fork repository.

Core checks the selected user's effective repository permission to contribute to pull requests before
offering a draft action and again before writing. A draft transition rereads the PR and compares the
approved votes before dispatch. Azure provides no atomic vote precondition, so a vote may change
between the read and PATCH. After dispatch, Core reads
the canonical PR again and returns `updated` with `isDraft` and `reviewerVotes` when the state and
vote effect match. An unconfirmed result returns `outcome-unknown`.

Keep both fully qualified refs and SHAs from a resolved target with completion available. In that
snapshot, `targetSha` is the exact live target ref tip. Azure's `lastMergeTargetCommit` describes its
last merge preview and can remain behind the branch tip. Core checks the preview's source commit against
the live source tip and sends Azure the approved SHA in `lastMergeSourceCommit`.

Before dispatch Core checks the strategy and live refs, rereads the PR for retargeting, and checks the
approved target tip again. A conflict from the current preview blocks completion. If the preview targets
an older tip, Azure evaluates the current merge on dispatch. When Azure reports the PR as active with
a queued merge evaluation, completion is unavailable with reason `unknown` before dispatch.
Azure's update API provides no atomic target or PR revision comparison, so the target may
move after the preflight reads.
Completion explicitly requests the selected merge strategy with policy bypass disabled.
See the [Azure DevOps update API](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/update?view=azure-devops-rest-7.1)
and [scoped policy configurations API](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/policy-configurations/get?view=azure-devops-rest-7.1).

`insufficient-scope` identifies an explicit missing-scope response from Azure; ordinary permission
rejections remain `forbidden`, and an expired or rejected credential remains `no-connection` before dispatch.
Azure DevOps Server 2020 has been observed to reject a read-only PAT with an empty `401` response
and a Basic/NTLM challenge. This does not identify a missing scope: it remains `forbidden` after
dispatch or `no-connection` before dispatch. Consumers cannot rely on `insufficient-scope` for that case.
Validation rejections of dispatched writes can include bounded, redacted provider `messages`.
A completion refused explicitly for required reviewers carries `policy: 'required-reviewers'` alongside
`reason: 'policy-blocked'`. When the provider message is generic, Core reads the PR's policy
evaluations to identify a pending or rejected blocking Required reviewers policy. If that optional
read fails, the original policy failure is preserved without additional detail. Other policy refusals
retain the generic reason.
`policy-blocked`, `invalid-input`,
`conflict`, `source-changed`, and `target-changed` distinguish provider and preflight failures.
`completed` confirms Azure reported the PR completed and the merge succeeded. `pending` acknowledges a queued completion.
The typed target read reports the PR as active while Azure still reports the merge queued, even if Azure
sets its PR status to completed. A completed PR status with a failed or unconfirmed merge reports a
failure. Use the typed read to reconcile pending completion before publishing a merged state.
`outcome-unknown` means Core dispatched a write and could not confirm the result. For pending or
uncertain writes, reconcile with a read before attempting another write. Core sends each mutation once.

### Azure DevOps Server pull request writes

The same three Azure PR methods accept an additive `AzureServerPullRequestWriteScope`, discriminated by
`providerId: 'azure-devops-server'`. Existing Services inputs, including inputs without `providerId`,
retain their behavior, and the existing option types keep their Services shape: Server inputs are typed
`AzureServerPullRequestWriteScope`, `AzureServerPullRequestWriteTargetOptions` and
`AzureServerPullRequestWriteOptions`. The Server scope reuses the installation and collection coordinates of
`AzureServerWorkItemWriteScope` and adds `repository` (name or GUID):

```ts
const scope = {
	providerId: GitSelfManagedHostIntegrationId.AzureDevOpsServer,
	connectionId,
	baseUrl, // The selected connection's configured installation or collection URL.
	collectionUrl, // The collection URL returned by listOrgs for that connection.
	organizationId, // The collection's connectionData.instanceId.
	organizationName, // The collection name, including spaces when present.
	projectId, // A project GUID, never an ambiguous project name.
	repository, // Name or GUID within that project.
};
const capability = await manager.getAzurePullRequestCreateCapability(scope);
const target = await manager.resolveAzurePullRequestWriteTarget({ ...scope, number });
```

Use the existing action fields with `writeAzurePullRequest`, replacing `repository` with the canonical
`repositoryId` and setting `expectedAccountId` to the resolved collection's authenticated user ID.
Server receipts retain the existing repository fields and add `repository.server` with `providerId`,
`connectionId`, `baseUrl`, `collectionUrl` and `organizationId`. `repository.organization` is the collection
name. Keep these coordinates and the canonical project/repository GUIDs across confirmation. A repository
URL, including a project-less clone URL, is not a write address: resolve its collection and project through
the selected connection first. Duplicate names in other projects, collections or installations cannot
substitute for the approved GUIDs.

Core matches installation and collection URLs against the selected connection before using its PAT,
then verifies collection `connectionData.instanceId`, collection name and authenticated user. It refuses
Services hosts in Server scopes and sends requests only through that connection's collection address,
with redirects disabled on identity, repository, PR, ref, policy and mutation requests. Both host-root
installations and `/tfs` virtual directories are supported, including a connection configured at its
collection URL. `domain` is only a fallback from trusted connection configuration, as for Server work
items. Azure enforces code write permission at dispatch; capability discovery does not grant it.

| Server release        | Negotiated PR REST API | Completion strategies before policy filtering      | Completion request           |
| --------------------- | ---------------------- | -------------------------------------------------- | ---------------------------- |
| TFS 2018              | 4.x                    | Unavailable                                        | No mutation                  |
| Server 2019           | 5.0                    | `noFastForward`, `squash`                          | Legacy `squashMerge` boolean |
| Server 2020           | 6.0                    | `noFastForward`, `squash`, `rebase`, `rebaseMerge` | Explicit `mergeStrategy`     |
| Server 2022 and later | 7.0 (capped)           | `noFastForward`, `squash`, `rebase`, `rebaseMerge` | Explicit `mergeStrategy`     |

PR resource discovery negotiates the instance's released API and refuses resources below 5.0 or
preview-only PR contracts. Create, edit, abandon and reactivate use that same negotiated version.
The [Microsoft version mapping](https://learn.microsoft.com/en-us/azure/devops/integrate/concepts/rest-api-versioning)
identifies the Server releases. The [5.0 update contract](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/update?view=azure-devops-rest-5.0)
exposes `squashMerge`; the [6.0 update contract](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/update?view=azure-devops-rest-6.0)
and [7.0 update contract](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/update?view=azure-devops-rest-7.0)
expose `mergeStrategy` and both rebase modes. The API deliberately does not infer rebase support from a
Server 2019 update level while using the 5.0 contract.

Server merge policies use the documented [scoped Git policy list API, 5.0-preview.1](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/policy-configurations/list?view=azure-devops-rest-5.0),
which accepts repository, target ref and policy type filters. Blocking policies intersect the available
strategies, including legacy `useSquashMerge` settings. A policy read failure makes completion unavailable;
it never enables all strategies. An unsupported version or unavailable PR resource prevents mutation.
Provider validation, permission and policy failures remain typed failures, with no fallback write.

Server draft actions use the Services action shapes: `create` with `draft`, and `publish` and
`convert-to-draft` with `expectedVoteEffect` and `expectedReviewerVotes`. Core offers each one only for a
released PR REST version on which a real installation confirmed that action, and only when the selected
collection's own `OPTIONS {collection}/_apis/git` discovery reports the `pullRequests` resource
(`9946fd70-0d40-406e-b686-b4744cbbcc37`) with its repository route, that same released version and the
resource revision the confirming installation reported.
Version negotiation alone does not enable a draft action.

| Negotiated PR REST API | Draft create | Publish                        | Convert to draft                 |
| ---------------------- | ------------ | ------------------------------ | -------------------------------- |
| 5.0 (Server 2019)      | Unavailable  | Unavailable                    | Unavailable                      |
| 6.0 (Server 2020)      | Verified     | Verified, draft without a vote | Verified, resets every vote to 0 |
| 7.0 (Server 2022+)     | Unavailable  | Unavailable                    | Unavailable                      |

On Server 2020 a vote on a draft is refused, converting an active PR keeps its reviewers and resets their
votes, and a draft transition on an abandoned PR is refused. Core therefore reports `convert-to-draft` with
`voteEffect: 'clear'` and offers `publish` only while the draft reports no nonzero vote. The Microsoft
[6.0 update contract](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/update?view=azure-devops-rest-6.0)
carries `isDraft` in the request body without listing it as updatable, so these rows record observed
behavior. 5.0 and 7.0 stay unavailable until an installation confirms them.

Where a draft action is available, snapshots and receipts add `isDraft` and `reviewerVotes`. Elsewhere
they are absent, and a missing `isDraft` is never treated as published. The PR author is compared with the
collection's authenticated user, the `accountId` these methods return. Core reads the effective
`PullRequestContribute` permission from the collection before offering a draft action and again before
writing. A denied or unreadable permission never becomes a write.

When Core cannot offer draft creation, the create capability carries `draftUnavailableReason` instead of
`supportsDraft`. When an active PR has no draft transition, `capabilities.draftUnavailableReason` replaces
`draftTransition`. Both fields are Server-only and use the write failure reasons: `unsupported` for an
unverified version, resource or prestate, `forbidden` for a denied permission or another author,
`insufficient-scope` for an explicit missing scope, and `unknown` when discovery or the permission could
not be read. The other capabilities stay available. A `draft` flag of either value, `publish` or `convert-to-draft` sent
without the capability returns that reason before any mutation. A `create` without `draft` keeps its
existing behavior on every supported version.

Each draft write is one request followed by a read of the canonical PR. Core returns `created` or `updated`
only when that read confirms the draft state and votes, and `outcome-unknown` otherwise.

The Services completion invariants described above also apply to Server: approved source/target refs and
SHAs are rechecked (`expectedTargetSha` is the live target ref tip, even when the Server merge preview
reports an older `lastMergeTargetCommit`), policies are never bypassed, queued completion remains `pending`, and uncertain
results remain `outcome-unknown` without retries. Azure does not offer an atomic target-tip or PR-revision
guard. Consumers must reconcile pending or uncertain results with reads before proposing another write.

### Bitbucket Cloud pull request writes

The following `IntegrationManager` methods and their types are exported from
`@gitkraken/core-gitlens/plus/integrations/index.js`.

| Method                                    | Input                                                                                                       | Success                                                                                                                                                   |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getBitbucketPullRequestCreateCapability` | `connectionId`, `workspace` and `repository` (slug or `{UUID}`), optional `expectedAccountId`.              | Live account UUID, canonical workspace and repository, and the repository main branch.                                                                    |
| `resolveBitbucketPullRequestWriteTarget`  | The same scope plus the pull request `number`.                                                              | Live account UUID, pull request snapshot and action capabilities, including merge types.                                                                  |
| `writeBitbucketPullRequest`               | `connectionId`, `expectedAccountId`, `workspaceId`, `repositoryId` (UUIDs) and one of the actions below.    | A typed write status and pull request receipt.                                                                                                            |
| `getBitbucketPullRequestMergeStatus`      | The write address plus `number`, the pending `mergeTaskId` and the approved branches and source SHA.        | `merged`, `pending` or `failed` with a reason, and the pull request snapshot.                                                                             |
| `releaseBitbucketPullRequestWrite`        | The write address plus the held write's `attemptId` and its `sourceBranch` or `number` (and `mergeTaskId`). | Whether Core released the attempt, what its reread observed and the PR it found; `conflict` with that PR while another PR from a create's branch is open. |

- `create` takes `sourceBranch` and `targetBranch` in the selected repository, `title` and optional `description`.
- `edit` takes `number` and at least one of `title` or `description`. Pass an empty description to clear it.
- `decline` takes `number`.
- `merge` takes `number`, `strategy`, `expectedSourceBranch`, `expectedSourceSha`, `expectedTargetBranch` and
  `expectedTargetSha`. Strategy values are Bitbucket's own: `merge_commit`, `squash`, `fast_forward`,
  `squash_fast_forward`, `rebase_fast_forward` and `rebase_merge`.

Branches are plain branch names, as Bitbucket addresses them, not `refs/heads/` refs. SHAs are full 40-character
commit IDs; a resolved target carries them as `sourceSha` and `targetSha` from the live branch tips. Keep the
returned `accountId` (the Bitbucket user UUID, braces included) as `expectedAccountId` and the canonical workspace
and repository UUIDs and PR number across confirmation. Core checks the selected connection's live user and the
repository before every action, and checks that the same credential is still current immediately before dispatch.
Writes require the `pullrequest:write` OAuth scope, which GitKraken's Bitbucket connection grants. Bitbucket
evaluates repository write access and branch restrictions at dispatch, so a capability is not a grant.

Bitbucket Cloud cannot reopen a declined pull request, through its API or its UI, so `capabilities.reopen` is always
`false` and there is no reopen action. Only open pull requests can be edited or declined. Creating from a fork is
not part of this contract; a pull request whose source lives in another repository can be edited and declined, but
reports merge as `unsupported`. Draft pull requests report merge as `policy-blocked`.

Bitbucket can answer a create for a source branch that already has an open pull request by updating that pull
request, and offers neither an idempotency key nor a compare-and-swap. Each integration manager keeps its own record
of the creates and merges made through `writeBitbucketPullRequest` whose outcome it could not confirm
(`outcome-unknown`, or `pending` for a merge), and runs one create or merge at a time per destination: repository
and source branch for a create, repository and PR number for a merge. Edits, declines, GitLens' legacy merge and
other managers are not covered. While such a write is unsettled, the manager sends no other create or merge to that
destination: a create reports `conflict` while any open pull request from the branch exists, and `outcome-unknown`
otherwise; a merge reports `outcome-unknown` while the PR is open; and `resolveBitbucketPullRequestWriteTarget`
reports merge as `unavailable` with `outcome-unknown`. The write that records an entry, a `pending` merge or an
`outcome-unknown` create or merge, carries it as `unsettled`, and so does every `outcome-unknown` the entry causes
later: its opaque `attemptId`, the `accountId` that dispatched it, `dispatchedAt`, and its branches and receipt's
`pullRequestNumber` for a create, or its `number` and `mergeTaskId` for a merge. `unsettled` is a frozen, `readonly`
copy, so changing it cannot change what Core holds or how it settles or releases the attempt.

An entry clears only when the attempt's own receipt or task decides it, when its destination can no longer take
the write (a pull request that is no longer open, since Bitbucket Cloud never reopens one), or when a person
releases it. For a create, the deciding evidence is the pull request its
readable receipt named, found open from the same branch of the repository or no longer open; a create whose receipt
named no pull request never clears on its own, whatever pull requests from its branch show. Any open pull request
from the branch that is not the named one refuses the create with `conflict` and keeps the entry. For a merge, it is
a PR that is no longer open or, when the `202` named a task, that task's own terminal result; a merge recorded
without a task clears only when the PR is no longer open. Any failure once Core called `fetch` for a create or merge
records an entry and reports `outcome-unknown`, whatever the transport reports, a name resolution or connection
error included, and so does a response whose body cannot be read. Waiting has no deadline of its own: a write for a
destination waits for the one before it to settle. `getBitbucketPullRequestMergeStatus` does not wait for an
in-flight merge.

A write that never reached Bitbucket leaves no such evidence, and neither does a create whose receipt named no pull
request or a merge Bitbucket accepted (`202`) whose task has expired, since Bitbucket then answers `PENDING` for it.
`releaseBitbucketPullRequestWrite` clears such an attempt, and is only for a host to call after a person checked in
Bitbucket that the attempt did not arrive or is no longer running: a request still in flight or held by a proxy, or
a merge Bitbucket is still running, can land after the release and duplicate the write. Under the destination's
lock, it checks the attempt first, without reading Bitbucket and without releasing or settling anything. A merge
whose held `mergeTaskId` differs from the release's answers `invalid-input`, whatever the PR's state; then, when
this manager holds an attempt for the destination under another `attemptId`, the release answers `conflict`. Both
carry that attempt as `unsettled` only when the caller's verified account is the one that dispatched it; another
account gets the same refusal without `unsettled` or any detail of the attempt, since it may lack the pull request
read access `resolveBitbucketPullRequestWriteTarget` requires before it shows one. A host that never received an
`attemptId`, because the write threw or its receipt was unreadable, releases through the account that dispatched the
write with its own record's id, shows the `unsettled` attempt the `conflict` returns, and releases again with that
`attemptId`. Otherwise it rereads, whether or not this manager still holds the attempt. The release's own
`mergeTaskId` is read only when the manager holds none, for example after a restart.

A create whose receipt's pull request is open from its branch settles and answers `pull-request-open`. Any other open
pull request from the branch refuses the release with `conflict` and keeps the attempt, since the attempt could still
land once that pull request closes; the failure carries that pull request as `pullRequest` when the reread can show
it, so the host can show it. Once it closes, a person can release the attempt on a reread that finds nothing open.

A merge whose PR is queued refuses with `conflict`. With a task id, only a valid, bare `PENDING` of that task, one
whose `queued_pullrequest` is missing or `null`, lets the release go on; without one, the PR reread alone decides. A
task queued for this pull request, `SUCCESS`, a ref change (`409`) or leaving the merge queue refuses with
`conflict`, the last three also settling the attempt; an empty or malformed body, an unknown status, a queue entry for
another pull request and any other task error refuse with `outcome-unknown`, and a task read that fails (`404`, a rate
limit, a server or network error) answers that typed failure; all of them keep the attempt. A task id that does not
belong to this pull request answers `invalid-input`.

Otherwise it answers `released`, `true` only when this manager held that `attemptId`, and `observed`:
`no-open-pull-request` or `pull-request-open` (its receipt's pull request) for a create, `pull-request-open` for a
merge, or `pull-request-closed` when the reread found the attempt's pull request closed, which settles it. With
`pull-request-open` and `pull-request-closed` it also carries `pullRequest`, the canonical pull request the reread
found, as in a write result. A `pullRequest` in a release result, failure included, is the one the reread found only
when its number is the attempt's (a merge) or it comes from the create's source branch in the repository and targets
its held target branch; it is absent otherwise, when several pull requests from the branch are open and none is the
receipt's, when one has no valid id, or when the read made only to show it fails or finds it no longer open, and
never present with `no-open-pull-request`. An `ok` release means this manager holds no attempt for that destination
any more; with `released: false` it held none for it, so the host can clear its own record of it, for example one
kept across a restart. The connection and repository are checked as for a write. A person may release another
account's attempt with its `attemptId`. A release that names another `attemptId` or `mergeTaskId` tells another
account only that an attempt is held, never its details, though `resolveBitbucketPullRequestWriteTarget` shows the
attempt to any account that can read the pull request. The `attemptId` correlates a release with an attempt; it does
not authorize one. Core does not check who may release, so the host must enforce a person's confirmation of the
exact attempt, and of the account releasing it, at its own trust boundary, especially when agents, delegated users
or MCP tools can reach the call. An approval given for one attempt never carries over to another, and reading the
attempt through a resolve, a write result or a pull request read is not permission to release it. The host should
record who released it, with which account, and what the reread observed.

Core checks for an open pull request from the source branch before dispatch and refuses the create with `conflict`.
It only reports `created` for a `201` receipt authored by the selected account whose `created_on` is no earlier than
the server time Bitbucket sent on that preflight (its `Date` header, rounded down to the second), and that names the
requested branches, title and description, when one was sent; any other receipt, including one without that header,
reports `outcome-unknown`. A browser host only sees `Date` if Bitbucket exposes it to CORS, so creates there may
report `outcome-unknown`. The preflight runs under the destination's lock and saw no open pull request from the
branch, so an upsert of one older than the preflight's second is ruled out. What the rounding leaves is a pull
request another client opened from the branch in that same second without it yet appearing to the preflight, and only
if Bitbucket answers that upsert with `201`; the same holds for one opened between the preflight and the create.
Bitbucket offers no way to tell either apart. A create without a description does not compare it, because Bitbucket
may fill in the repository's default description. Title and description comparisons ignore surrounding whitespace and
line-ending differences.

Merge capabilities come from the target branch's `merge_strategies` and Bitbucket's
[mergeability checks](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/#api-repositories-workspace-repo-slug-pullrequests-pull-request-id-mergeability-checks-get).
A blocking check makes merge unavailable: the PR state or a Git conflict reports `conflict`, missing merge permission
reports `forbidden`, and standard or custom merge checks report `policy-blocked`. When the target branch requires
its merge queue, strategies narrow to the ones the queue accepts. Immediately before dispatch Core reads the
mergeability checks, then rereads the PR and both branch tips, rechecks the approved branches, SHAs, strategy and
blocking checks, and posts the merge with the approved strategy. Bitbucket's merge API has no compare-and-swap on the PR or branch tips, so the
source or target can still move after those reads; Bitbucket's own `409` for a ref that changed during the merge
reports `conflict`. A merged receipt whose source commit is not the approved `expectedSourceSha` reports
`outcome-unknown`, never `merged`. Core follows Bitbucket's own `blocking` verdict for each check, so a check
Bitbucket reports as `UNKNOWN` or `PENDING` without blocking leaves merge available; Bitbucket evaluates it again at
dispatch.

`merged` confirms Bitbucket reported the PR merged. `pending` acknowledges a merge Bitbucket queued or that outlasted
its synchronous timeout (`202`). When the `202` names this pull request's task-status link, `pending` carries its
`mergeTaskId`; a missing or foreign link leaves it out. Reconcile with `getBitbucketPullRequestMergeStatus`, which
checks the same connection, account and repository as a write and takes the approved `expectedSourceBranch`,
`expectedTargetBranch` and `expectedSourceSha`. Its result comes from the task: `merged` only for a `SUCCESS` whose
merged pull request has the approved branches and source commit; `pending` only for a `PENDING` whose own
`queued_pullrequest` is this pull request; `failed` with `conflict` for a `409` or a task error reporting conflicts in
the pull request, and with `policy-blocked` when the pull request left the merge queue without merging. Core settles
a `merged` or `failed` task before reading the pull request again, and a `merged` result carries the task's own merged
pull request. A failed result carries the pull request as read afterwards, which may show another merge, and omits it
when that read fails. Bitbucket answers an unknown or expired
task as `PENDING`, so a bare `PENDING`, an unrecognized task error or a `SUCCESS` that does not match reports
`outcome-unknown`, and Core keeps refusing another merge until the pull request is no longer open or the task settles.
`forbidden` includes
missing privileges and scopes; `rate-limit` includes Bitbucket's throttling `403` and a `403` with `Retry-After` and no
error message. Typed reasons follow the HTTP status even when Bitbucket's error body cannot be decoded. `outcome-unknown` means Core dispatched a write and could not confirm the result, including
Bitbucket's `555` timeout. For pending or uncertain writes, reconcile with a read before attempting another write.
Core sends each mutation once. See the
[pull requests API](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/).

### Bitbucket Data Center pull request writes

The following `IntegrationManager` methods and their types are exported from
`@gitkraken/core-gitlens/plus/integrations/index.js`. They address one Bitbucket Data Center installation through
the selected connection and are separate from the Bitbucket Cloud methods above.

| Method                                          | Input                                                                                | Success                                                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `getBitbucketServerPullRequestCreateCapability` | `BitbucketServerPullRequestWriteScope`.                                              | Live account id, canonical repository with its numeric ids and `serverVersion`, default branch and `draft`. |
| `resolveBitbucketServerPullRequestWriteTarget`  | The same scope plus the pull request `number`.                                       | Live account id, pull request snapshot with its `version`, and action capabilities.                         |
| `writeBitbucketServerPullRequest`               | The scope with `expectedAccountId`, the numeric `repositoryId` and one action below. | A typed write status and pull request receipt, or `deleted` with the number.                                |

```ts
const scope = {
	providerId: GitSelfManagedHostIntegrationId.BitbucketServer,
	connectionId,
	baseUrl, // The selected connection's installation URL, including any context path.
	projectKey, // As the read path reports the repository's owner.
	repositorySlug,
};
const capability = await manager.getBitbucketServerPullRequestCreateCapability(scope);
const target = await manager.resolveBitbucketServerPullRequestWriteTarget({ ...scope, number });
```

- `create` takes `sourceBranch` and `targetBranch` in the selected repository, `title`, optional `description` and
  optional `draft`. Drafts need Bitbucket Data Center 8.18 or later; the capability reports `draft`, and a draft
  create on an older server answers `unsupported`.
- `edit` takes `number`, `expectedVersion` and at least one of `title` or `description`. Pass an empty description
  to clear it.
- `decline`, `reopen` and `delete` take `number` and `expectedVersion`. Only open pull requests decline and only
  declined ones reopen.
- `merge` takes `number`, `expectedVersion`, `expectedSourceBranch`, `expectedSourceSha`, `expectedTargetBranch`,
  `expectedTargetSha` and an optional `strategy`, one of the strategy ids the target lists (`no-ff`, `squash`,
  `ff-only` and so on, as the repository enables them). Without `strategy`, Bitbucket applies the repository's
  default.

Branches are plain branch names; Core sends them as `refs/heads/` refs. SHAs are full 40-character commit ids.
`connectionId` must be one of `getConfigured(GitSelfManagedHostIntegrationId.BitbucketServer)`; any other id, including
another provider's connection, answers `no-connection` before any request. `projectKey` accepts personal projects
(`~username`). `baseUrl` is the connection's own installation URL or configured domain; Core compares it the way a
request reaches it, ignoring host case, a default port, trailing slashes and a `/rest/api/1.0` suffix, and taking the
connection's protocol for a bare host, while the context path must match exactly. Another installation, even on the same
host, answers `not-found` before any repository request, and `domain` is only a fallback from trusted connection
configuration, as for the other self-managed writes. Core reads the installation version from `application-properties`
and the account from the `X-AUSERID` header of the repository read, falling back to Bitbucket's current-user lookup
when needed. It compares that account with `expectedAccountId`:
the numeric Bitbucket user id as a string, the same `id` `getCurrentAccount` and pull request authors report for that
connection. Keep the returned `accountId`, the numeric `repositoryId` and the pull request `number` and `version` across
confirmation; a repository whose id is not `repositoryId` answers `not-found`. Core checks that the same credential is
still current immediately before dispatch, sends every request through that connection's own address with redirects
disabled, and honors the connection's SSL setting. Bitbucket evaluates permissions at dispatch, so a capability is not a
grant: merging needs repository write access, deleting needs the pull request's author (when authors may delete, the
default) or a repository administrator.

Every action on an existing pull request names its `expectedVersion`, Bitbucket's optimistic-locking version. Core
refuses with `stale-version` before dispatch when the pull request it reads is at another version, and Bitbucket
refuses with `409`, also reported as `stale-version`, when the pull request changed in between. Bitbucket raises the
version with every edit, decline, reopen and merge and when a push to either branch rescopes the PR. Writes approved
at an earlier version return `stale-version`. Edits send the current reviewers because Bitbucket's update replaces
the full set. Core refuses the edit if it cannot read the complete reviewer list. Versioned writes can apply only
once at the approved version. After `outcome-unknown`, read the target again before deciding whether to write at its
new version. Bitbucket allows one open pull request per source and target branch pair. A retry while that PR is open
returns `conflict` and includes the existing `pullRequest` when Core can read it. Once the PR closes, reconcile with
a read before retrying an uncertain create.

Merge capabilities come from the repository's enabled merge strategies (`settings/pull-requests`) and Bitbucket's
merge test (`GET .../merge`). A conflicted pull request reports `conflict`; merge-check vetoes report
`policy-blocked` with their `vetoes` (summary and detail); a draft reports `policy-blocked`. When the settings are not
readable, `strategies` is empty and only a merge without `strategy` is accepted. Core rereads the pull request,
requires a positive merge test, checks the strategy, and then rechecks both live branch tips before posting the merge
at the approved version. The merge endpoint accepts the PR version and does not accept atomic SHA preconditions.
Core reports `outcome-unknown` if the merge receipt does not confirm both approved commits.

Delete is available for open and declined pull requests on Bitbucket Server 5.1 and later; a merged pull request
reports `conflict` and an older server `unsupported`. Bitbucket answers a delete on an archived repository with
`409` (`conflict`). Typed reasons follow the HTTP status: `forbidden` for a `401` or `403` from a credential that
authenticated, `invalid-input` for `400`, `not-found` for `404`, `rate-limit` for throttling, and `conflict` for any
other `409`. `outcome-unknown` means Core dispatched the write and could not confirm the result. Core sends each
mutation once. See the
[Bitbucket Data Center REST API](https://developer.atlassian.com/server/bitbucket/rest/v819/api-group-pull-requests/).

### GitHub and GitHub Enterprise Server pull request writes

Use `providerId: 'github'` and the `connectionId` that read the repository or pull request. Pass the
repository’s `owner` and `repo`, plus the `number` and `expectedNodeId` for an existing pull request.
Core checks the node’s repository and number before dispatching the write by canonical node ID. Use
`resolvePullRequestWriteTarget` to obtain that ID and the viewer’s current capabilities. Hosts can
serialize writes and publication on that canonical ID, including across legacy node aliases.
For creation, `getPullRequestCreateCapability` checks the viewer’s repository access and returns
the canonical repository ID. Pass it as `expectedRepositoryId` to prevent selecting a replacement
repository at the same address. For an active repository, `canCreate` is `true` when GitHub reports
a repository role for the viewer, and `undefined` when the role is unavailable. GitHub determines
whether the viewer may create a pull request between the chosen branches when it receives the write.
`draft` is `true` when the repository's plan allows draft pull requests, and `undefined` when GitHub
does not report the plan; treat anything but `true` as unavailable, since the write refuses it as
`unsupported`. On GitHub Enterprise Server it is `false` when the installation does not expose draft
creation or the plan, and `undefined` when Core cannot read the installation's schema. Combine it with
`canCreate` before offering a draft.

For GitHub Enterprise Server, pass `providerId: 'cloud-github-enterprise'`, the connection ID,
the full HTTP(S) installation origin as `domain`, and the expected GitHub login as `expectedLogin`
to all three methods. The origin includes the scheme and any non-default port. The PR write API
accepts installations served from the origin root. A path in the requested domain returns `invalid-input`.
Core accepts `/api` and `/api/v3` as aliases for the root installation on the configured connection
and selected credential. Any other path on either returns `no-connection` before a provider request.
Core verifies the credential's live login and requires `expectedRepositoryId` on create.

| Action for `writePullRequest` | Required input and result                                                                                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create`                      | `headRef` and `baseRef` are branch names in the selected repository. Pass a `title`, optional `body` and optional `draft: true`. Returns `created`.                                                                                                     |
| `edit`                        | Pass at least one of `title` and `body`. An empty body clears the description. Returns `updated`.                                                                                                                                                       |
| `set-state`                   | Pass `state: 'closed'` or `state: 'open'`. Returns `closed` or `reopened`.                                                                                                                                                                              |
| `set-draft`                   | Pass `draft: false` to mark a draft ready for review, or `draft: true` to convert an open pull request back to a draft. Returns `marked-ready` or `converted-to-draft`.                                                                                 |
| `merge`                       | Pass `expectedHeadSha`, `expectedBaseRef` and a `mergeMethod` listed in the direct merge capability. Returns `merged`.                                                                                                                                  |
| `enqueue`                     | Pass `expectedHeadSha` and `expectedBaseRef` for a target with the queue capability. The base branch’s queue configuration selects the strategy. Returns `queued`.                                                                                      |
| `dequeue`                     | GitHub.com only. Pass `expectedLogin`, `expectedRepositoryId`, `expectedHeadSha`, `expectedBaseRef` and `expectedEntryId` for the confirmed queue entry. Returns `dequeued` with `dequeuedEntryId`.                                                     |
| `retarget`                    | GitHub.com only. Pass `baseRef`, a branch of the canonical repository that is not the head, and `expectedBaseRef`. Returns `retargeted`.                                                                                                                |
| `update-branch`               | GitHub.com only. Pass `expectedHeadSha`, `expectedBaseRef` and optionally `expectedBaseSha` for a target with an available `updateBranch` capability. Returns `head-updated` or `head-update-accepted` with `branchUpdate`.                             |
| `enable-auto-merge`           | GitHub.com only. Pass `expectedHeadSha`, `expectedBaseRef` and, for an `autoMerge` capability available `via: 'direct'`, a `mergeMethod` it lists; omit `mergeMethod` for `via: 'queue'`. Returns `auto-merge-enabled` with the snapshot's `autoMerge`. |
| `disable-auto-merge`          | GitHub.com only. Pass `expectedHeadSha`, `expectedBaseRef` and `expectedMergeMethod`, the method of the `enabled` capability. Returns `auto-merge-disabled`.                                                                                            |

The target read is uncached. Core checks active branch restrictions for direct merge and marks that
capability unavailable if it cannot read them. Edit, close and reopen use the viewer’s permissions
on the pull request. GitHub still applies its permissions, checks and policy at the time it receives a
write. The write preflight checks the observed base branch. GitHub checks the expected head atomically
for direct merge and enqueue.
Stacked merge actions can land more than one pull request and are unavailable through this API.

**Leaving a merge queue on GitHub.com.** Pass `intent: 'dequeue'` and `expectedLogin` to
`resolvePullRequestWriteTarget` on the selected connection. Alongside the other capabilities,
`capabilities.dequeue` reports `queued` with the entry's `id`, GitHub `state`, `position` and
`canDequeue`, `not-queued` for confirmed absence, or `unavailable` with a reason. A failed read
does not establish absence. Only offer removal for a queued entry with `canDequeue: true`.
Explain that removing it loses its position. Pin the canonical repository and PR IDs, head SHA,
base branch and entry ID from this read. The position and state can change while the entry waits.

Core checks the live login on both calls. It reads the PR, repository permission and queue entry
together before dispatch, then checks the session again. A missing entry returns `not-queued`,
a replacement returns `entry-changed`, and neither sends a mutation. A merged PR returns
`blocked`. GitHub can also return a generic refusal if the PR leaves the queue just before
the mutation. Refresh the PR after `blocked` before explaining why removal failed.
[GitHub accepts only the PR ID](https://docs.github.com/en/graphql/reference/pulls#dequeuepullrequest),
so a replacement in the gap between the read and the mutation can still be removed.
Core returns `dequeued` only when the receipt identifies the approved entry. The returned
`pullRequest` is the preflight snapshot. Refresh queue state separately. A lost response or a
missing or different receipt returns `outcome-unknown`. Do not replay the request or attribute a
later absence to it. The PR may also have merged or [left the queue independently](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue).

**Branch changes on GitHub.com.** The target's `retarget` capability is `true` for an open pull request
of a writable repository whose viewer can update it. The `updateBranch` capability reports
`{ kind: 'available', behindBy, baseSha }` after Core compares the base branch against the head
(`owner:branch`, so forks compare correctly), or `unavailable` with `up-to-date` (nothing to merge),
`conflict` (GitHub reports the pair as conflicting), `blocked` (closed, merged, queued, unwritable, or
the head repository is gone), `forbidden` or `unknown`. A branch update lands on the head repository: for a fork
Core requires push access there, or `maintainerCanModify` together with write access to the base
repository, before offering or dispatching it. Snapshots carry `headRef`, `headRepository` and
`baseSha` when GitHub reports them, so a host can pin them in an approval. `baseSha` is the current tip
of the base branch (`baseRef.target.oid`), not the pull request's `baseRefOid`, which GitHub leaves at
the base commit of the last synchronization and which does not move when the base branch does. It is a
pin for branch updates only; review submissions pin the base through their own read.

`retarget` refuses without a write with `base-changed` when the observed base differs from
`expectedBaseRef`, `invalid-input` when the new base is the current base or the pull request's own head,
and `base-not-found` when the canonical repository has no such branch; GitHub's own rejection maps to
`base-not-found` or `invalid-input`. GitHub has no atomic precondition for the base, so Core reads it in
the same preflight as the mutation and confirms the new base in the receipt. A lost reply or a receipt
that still shows the old base is settled from one read of the canonical pull request, never by sending
the mutation again: `retargeted` when that read shows the new base, otherwise `outcome-unknown`.

`update-branch` refuses with `head-changed` or `base-changed` when the observed head or base differs
from the pins, and with the capability's reason when the branch is current, conflicting, queued or not
writable; the capability is checked before the base pin, so a base that moved into a conflict or back
to the head is refused with that reason rather than `base-changed`. GitHub checks `expectedHeadOid` atomically; the base SHA, conflict state and permissions are
read before dispatch and can change until GitHub applies the merge, and any other GitHub rejection of
the update maps to `blocked`. GitHub acknowledges the request before merging (the REST route answers
202), so Core reads the head again a few times over about seven seconds, skipping a read that fails in
transit and stopping when the read no longer names the pull request. A reply lost in transit gets the
same reads instead of a second send: the result is `head-updated` when they show the merge commit and
`outcome-unknown` otherwise. `head-updated` means the head now points at a merge commit whose parents are the previous head
and the base tip, either the pinned one or the tip read alongside the head; `branchUpdate.baseSha`
names the base commit that was merged and `branchUpdate.mergeCommitSha` the merge. Another merge of the
previous head stays unconfirmed, and Core cannot tell a matching merge a user pushed in those seconds
from GitHub's. These reads never report an unauthorized token, since the write's outcome stays
uncertain whatever the read's own failure. `head-update-accepted` means GitHub
accepted the request and the merge was not yet confirmed: `branchUpdate` carries `previousHeadSha` and
`baseSha` so a host can confirm later from a fresh read, without sending the update again. Both actions
return `unsupported` on GitHub Enterprise Server before any request.

**Scheduling a merge on GitHub.com (auto-merge).** The target's `autoMerge` capability reports `enabled`
with the scheduled `method`, `enabledAt`, `enabledBy` and `canDisable`; `available` with `via: 'direct'` and
the `methods` and `defaultMethod` the repository and base rules allow (the same set as the direct `merge`
capability), or `via: 'queue'` when the base branch requires a merge queue; or `unavailable` with a reason.
Snapshots carry the scheduled request as `autoMerge` when GitHub reports one. GitHub offers auto-merge only
while a pull request cannot merge yet: a pull request whose merge state is clean or unstable answers
`mergeable`, so offer the direct merge or enqueue instead. A draft, closed, merged or queued
pull request, or an unwritable repository, answers `blocked`; a viewer without write access `forbidden`; a
stacked pull request `unsupported`; a repository whose settings do not allow auto-merge `unsupported` as well
([the setting does not apply where the base requires a queue](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request));
and `unknown` when GitHub reports neither a request nor an eligible state. A conflicting pull request can be
scheduled: GitHub merges it once the conflicts are resolved and its requirements are met.

`enable-auto-merge` schedules the merge; it never merges or enqueues immediately, because GitHub refuses the
request for a pull request it could merge now. Where the base requires a queue, GitHub adds the pull request
to the queue once it is ready and the queue's configuration selects the method
([GitHub ignores `mergeMethod` there](https://docs.github.com/en/graphql/reference/input-objects#enablepullrequestautomergeinput)),
so Core refuses a `mergeMethod` with `invalid-input` for `via: 'queue'` and requires one listed by the
capability for `via: 'direct'` (`invalid-input` without one, `blocked` for one the repository or rules refuse).
It never passes `includeStack`, so a stacked pull request's layers are left alone. A pull request that
already has a request answers `already-enabled` without a write: GitHub keeps the existing method and
answers as if it had applied the new one, so change the method by disabling and enabling again. GitHub
checks `expectedHeadOid` atomically; the base, the permission, the repository setting and the merge state
are read in the preflight and can change until GitHub applies the request. The receipt confirms
`auto-merge-enabled` only when it carries a request, with the requested method for a direct merge; anything
else, a lost reply included, is `outcome-unknown`, and Core never sends the request again.

`disable-auto-merge` cancels the scheduled request. GitHub's mutation takes only the pull request ID and
answers success whether or not a request existed, so Core refuses without a write with `not-enabled` when
GitHub reports no request, `entry-changed` when the scheduled method differs from `expectedMergeMethod`,
`forbidden` when the viewer cannot disable it, and `head-changed` or `base-changed` for stale pins. None of
those checks is atomic with the write: a request enabled or replaced between the preflight and the
mutation is cancelled too. The receipt confirms `auto-merge-disabled` only when it carries no request.
GitHub also cancels a request on its own when someone without write access pushes to the head or changes
the base, so refresh the pull request rather than attributing a missing request to Core's write. Both
actions return `unsupported` on GitHub Enterprise Server before any request.

Every target and snapshot carries GitHub's authoritative `draft`. A draft has no merge capability until
it is marked ready. `markReady` and `convertToDraft` follow the same rule `set-draft` applies before
dispatching: the repository is writable, the pull request is open and not already in that state, and the
viewer authored it or has write access. Converting also needs a plan that allows drafts and a pull request
outside the merge queue. `set-draft` refuses with `blocked` for the state checks, `unsupported` for the plan,
`forbidden` without authorship or write access, and `unknown` when GitHub does not report the viewer's role.
A draft `create` refuses with `unsupported` unless the plan allows drafts, and its receipt is confirmed only
when GitHub reports a draft.

On GitHub Enterprise Server, Core reads the installation's schema with each draft-related read and write
(`resolvePullRequestWriteTarget`, `getPullRequestCreateCapability`, a draft `create` and `set-draft`) and
asks only for the fields it exposes. Each action answers `unsupported` without a write when the installation lacks
what it needs: a draft `create` needs `CreatePullRequestInput.draft` and `Repository.planFeatures`,
marking ready needs `markPullRequestReadyForReview`, and converting needs `convertPullRequestToDraft` and
`Repository.planFeatures`. Each action reports `blocked` for the repository's state or the pull request's
state or draft status, and a draft `create` `invalid-input` for its branches, before `unsupported`.
Without `PullRequest.viewerDidAuthor`, a viewer who can update the pull request but has no write access
gets `unknown` rather than `forbidden`; one who cannot update it still gets `forbidden`. Without `PullRequest.isInMergeQueue` on an installation with merge queues, converting
answers `unknown` for a viewer allowed to change it. With it, `resolvePullRequestWriteTarget` reports a
queued pull request's merge as `blocked` before the viewer's permission, as on GitHub.com; the merge
write itself still answers `forbidden` for a viewer without write access. If the schema read fails, those
reads and writes answer `rate-limit` or `no-connection` for those causes. A write answers `forbidden` for a
refusal and `unknown` otherwise; the capability reads still succeed, with `markReady` and
`convertToDraft` `false` and the create capability's `draft` `undefined`.

If GHES advertises a draft field but its resolver errors, Core reads the target again without draft
fields and reports both draft transitions as unavailable. A failed plan lookup leaves the create
capability's `draft` unknown. Draft writes that encounter these resolver errors return `unknown`
before dispatch. Normal creation and actions with verified permissions remain available.

On GitHub Enterprise Server, Core checks the installed mutation schema, active branch rules and
legacy linear-history policy before offering a merge strategy. It offers enqueue when the branch
requires a queue and the installation supports the expected-head check. If Core cannot establish the
merge policy, edit and state capabilities still reflect the viewer's pull request permissions.
Core checks the base branch again before dispatching a merge or enqueue and verifies that the
receipt matches the approved base. GitHub exposes the atomic check for the head only.

Every confirmed result carries a canonical snapshot with GitHub’s update time and close or merge
time when available. A GitHub.com enqueue receipt carries the snapshot verified at dispatch and the `queued`
status. Consumers should refresh the item and related views for its latest
queue position or merge state. `outcome-unknown` means the write may have reached GitHub. Reconcile it
through a fresh read before retrying. `blocked` means the action was refused by the pull request state or
branch policy. Inaccessible private resources can appear as `not-found`. After GitHub rejects a credential
with HTTP 401, the next operation on that connection can recover it. Core never replays the write.

Enterprise snapshots include the canonical origin in `domain`. An Enterprise enqueue returns the
pull request attached to the queue entry. If the selected credential changes while GitHub processes
a write, a confirmed result still carries its status and adds `credentialChanged: true`. Use that
status to refresh by origin and read the snapshot under the current credential.

### GitHub pull request metadata

Use `providerId: 'github'` for GitHub.com. For [GitHub Enterprise Server](#github-enterprise-server-issue-and-pull-request-metadata),
use `providerId: 'cloud-github-enterprise'`, supply `domain` and preserve the returned `installationOrigin` on writes.
Call `resolveGitHubPullRequestMetadata` with the selected provider, `connectionId`, `expectedLogin`,
the base repository's `owner` and `repo`, the PR `number` and its GraphQL ID as `expectedNodeId`.
Use the base repository even when the head comes from a fork. The result includes the canonical
`pullRequest`, human `assignees`, `otherAssigneeIds`, `labels` and nullable `milestone`. Reviewers
and agent delegation have separate operations.

Set `catalog` to `assignees`, `labels` or `milestones` for one page of `choices`. Assignees accept
`query` and `limit`. Pass `choices.nextCursor` as `cursor` with the same scope, catalog and filters.
For continuations and writes, pass `repositoryNodeId` and `connectionProof` back as
`expectedRepositoryNodeId` and `expectedConnectionProof`. Keep the proof in memory on the host.

To prepare a change, omit `catalog` and provide a `selection`.

| Field           | Selection                                                                        |
| --------------- | -------------------------------------------------------------------------------- |
| Human assignees | `{ field: 'assignees', action: 'add' or 'remove', logins }`                      |
| Labels          | `{ field: 'labels', action: 'add' or 'remove', labelNodeIds }`                   |
| Milestone       | `{ field: 'milestone', milestoneNodeId }` with a node ID to set or null to clear |

Show the effective `selected` change for approval. A null selection needs no write. Pass the approved
value as `change` to `writeGitHubPullRequestMetadata` with the same target and pins. Both operations
accept a host currency check as the second argument and a callback to capture the connection check
as the third. Recheck both before displaying results and before sending the approved request.

A stale selection, including an already applied change, can return `not-found` with
`mutationDispatched: false`. After a single mutation Core reads the PR independently. A lost
reply or a mismatch returns `unknown` with `observed` when the current metadata could be verified.
Reconcile from that snapshot or a fresh read. Never automatically repeat an uncertain write.

### GitHub and GitHub Enterprise Server pull request review requests

**Enterprise Server support is read-only.** Use the same target as `resolvePullRequestWriteTarget` with
`providerId: 'cloud-github-enterprise'`, the installation origin in `domain`, and the selected connection's
`expectedLogin`. Pending requests and user options use GraphQL without schema introspection.
Team options on a personal repository return `not-applicable`. For organizations, Core reads
`Repository.fullDatabaseId` by canonical node ID and uses only `GET /repositories/{id}/teams`.
A missing field or unavailable route returns `unsupported`. The
[3.20 public schema](https://docs.github.com/en/enterprise-server@3.20/graphql/overview/public-schema)
lacks both the repository field and `rerequestReviews`.

Both `capabilities.requestReviews` and `canRequestReviews` are always false on Enterprise Server.
The pending request read reports `requestReviewsUnavailable: 'unsupported'` unless the viewer has
`READ` permission, which reports `'forbidden'`. All three write actions return `unsupported` before
any network request. A successful read does not establish support for incremental writes.

**GitHub.com.** All three methods use `providerId: 'github'`, `connectionId`, `owner`, `repo`,
`number`, `expectedNodeId` and `expectedLogin`. On both hosts, reads check the live login and
return `account-mismatch` on a mismatch. GitHub.com writes also check the live login.
A successful read or options page carries the canonical pull request snapshot. A
successful write carries `snapshot` only when an independent read shows the change.
`resolvePullRequestWriteTarget` reports `capabilities.requestReviews`. It is `true` on GitHub.com when the
repository is writable, the pull request is open, and the viewer has the triage role or higher. It is
`false` when the repository is not writable, the pull request is not open, the viewer is a reader, or on GitHub
Enterprise Server. It is `undefined` only when none of those apply and GitHub does not report the viewer's permission;
`canRequestReviews` follows the same rule. It is a role hint, not a promise: the token's scopes or
fine-grained permissions can still refuse the write (see the permissions table below). The field is
optional so that hosts which build this shape themselves, such as test doubles, keep compiling. The three
methods are required members of `IntegrationManager`; a host that implements the interface itself instead
of using `createIntegrationManager` must add them.

| Method                                | Returns                                                                                                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getPullRequestReviewRequests`        | `reviewRequests`, the complete set of pending requests, with `users`, `teams` and a count of `others`, plus `canRequestReviews`                      |
| `listPullRequestReviewRequestOptions` | One page of eligible `users` or `teams` for `kind: 'user' \| 'team'`, an optional `query`, a `limit` from 1 to 100 (default 30) and `cursor`         |
| `writePullRequestReviewRequests`      | `action: 'request' \| 'remove' \| 're-request'` with explicit `users` (logins) and `teams` (slugs). Returns `requested`, `removed` or `re-requested` |

**Pending requests.** Users carry `id` (node ID), `login`, and `name` and `avatarUrl` when GitHub reports
them. Teams carry `id`, `slug`, `organization` and `name`. Each request has `asCodeOwner`. Requests for bots,
mannequins, enterprise teams and reviewers the viewer cannot see are counted in `others` and cannot be changed
through this API. Core reads every page of `PullRequest.reviewRequests`. Team fields need a connection that can
read the organization's teams (`read:org`); without it, GitHub can refuse the read, which answers `forbidden`.
GitKraken's GitHub OAuth connections request `read:org`; other tokens may lack it.
Core never derives the set from submitted reviews, because GitHub drops a request once that reviewer submits a
review. A successful read is complete. When a page is missing or malformed, the result is a failure (`unknown`)
rather than a partial set.

**Eligible recipients.** Users come from `Repository.collaborators` (affiliation `ALL`) when the viewer has write,
maintain or admin access, since GitHub only lists collaborators to those roles (`coverage: 'collaborators'`).
For triage and moderate viewers, users come from `Repository.assignableUsers`. Their coverage is
`'assignable-users'`, which can miss read-only outside collaborators that GitHub would still accept. A reader
gets `forbidden`. The pull request author is excluded. Teams come from `GET /repositories/{id}/teams` (the repository teams endpoint, by database ID), which
lists teams with repository access that the viewer can see (`coverage: 'repository-teams'`). Core filters them
by slug and name across pages. A personal repository answers an empty page with `coverage: 'not-applicable'`.
Options are the candidates the viewer can see, not a promise that GitHub accepts them, and a missing option
is a coverage limit, not a refusal. A page with a missing or malformed entry, or that reports another page
without its cursor, answers `unknown` rather than a shorter list. A `cursor` appears only when another page
exists. It is bound to the installation, pull request node, connection and login, kind and query. Any other
combination answers `invalid-input`.

GitHub checks each operation against the token separately. GitHub documents fine-grained permissions only for
REST, so the GraphQL rows give the permission of the matching REST endpoint. See
[fine-grained token permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens),
[repository teams](https://docs.github.com/en/rest/repos/repos#list-repository-teams) and
[OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps):

| Operation              | GitHub call                                                               | Classic and OAuth tokens                                   | Fine-grained tokens                                         |
| ---------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| Read pending requests  | GraphQL `PullRequest.reviewRequests`                                      | `repo` for a private repository, plus `read:org` for teams | Pull requests: read                                         |
| User options           | GraphQL `Repository.collaborators` or `assignableUsers`                   | `repo` for a private repository                            | Metadata: read, or Pull requests: read for assignable users |
| Team options           | `GET /repositories/{id}/teams`                                            | `repo`, or `public_repo` for a public repository           | Administration: read                                        |
| `request` and `remove` | `POST` and `DELETE /repositories/{id}/pulls/{number}/requested_reviewers` | `repo`, or `public_repo` for a public repository           | Pull requests: write                                        |
| `re-request`           | GraphQL `rerequestReviews`                                                | `repo`, or `public_repo` for a public repository           | Pull requests: write                                        |

So a token that can request reviews can still fail to list teams. GitHub answers `404` instead of `403` for
a resource the token cannot see, so a `not-found` from the target read or the team options can also mean
missing access rather than a missing pull request or repository.

**GitHub.com writes.** Recipients are deduplicated case-insensitively (up to 100 of each kind), and at least one is
required. Core first reads the target and resolves every user and team, for every action. Recipients GitHub
would refuse or silently ignore answer `invalid-recipient` with `recipients` before any write:

- `not-found`: an unknown login, or a team slug missing in the repository's organization or on a personal repository.
- `author`: requesting or re-requesting the pull request author.
- `not-reviewer`: re-requesting a user who has never submitted a review. A pending draft review does not
  count; approved, changes requested, commented and dismissed reviews do.

`request` sends one `POST /repositories/{id}/pulls/{number}/requested_reviewers` and `remove` one `DELETE` to
the same path, where `id` is the repository's database ID (`fullDatabaseId`) from the first read. GitHub
does not document this ID route; Core verified live that it answers like the owner and name route. A rename, or another
repository taking the name, between the read and the write therefore cannot redirect the write. Both send
only the named recipients, so requests added by others are kept, even if they arrive between the read and
the write. `re-request` sends GraphQL `rerequestReviews` with the resolved node IDs. Core answers `unknown`
without writing when the first read is incomplete: a missing or malformed recipient, author or count of
submitted reviews, a user that is absent without GitHub's `NOT_FOUND` error, or, for `request` and `remove`,
no repository ID. The same applies to every read: a malformed entry anywhere answers `unknown`.
GitHub's REST `requested_reviewers/rerequest` answered HTTP 500 to the refused cases Core probed, so it is not
used. GitHub's GraphQL `requestReviews` without `union: true` replaces the whole set, and it ignores refused
recipients without an error. Core uses neither.

Each write is sent once, without retries or redirects, through the host's `fetchMutation` when it provides
one. A `422` naming non-collaborators answers `invalid-recipient`. The refused recipient is attributed only when the write named exactly one, since GitHub
does not say which one it refused. Other failures are `forbidden`, `rate-limit`, `not-found`,
`invalid-input` (any other `422`), and `blocked` when the pull request is not open or the repository is
archived or locked. A reader gets `forbidden` before the write.

GitHub's receipt for the same pull request confirms a write when it lists every requested or re-requested
user as pending, or every removed recipient as absent. A requested team is confirmed by the receipt alone,
since GitHub refuses an invalid REST team with a `422` and code review assignment can replace the team with
members. A re-requested team must appear in the receipt. A receipt with a malformed entry, or a re-request
receipt that has more than one page, confirms nothing. Otherwise a fresh read must show the change. A lost reply, a server error, a receipt for another
pull request, or a reply that neither the receipt nor the read confirms answers `outcome-unknown`, for
example when `rerequestReviews` ignores a recipient or code review assignment replaces a re-requested team.
Never resend after `outcome-unknown`. Read the requests again instead.

A confirmed write carries `snapshot` (`pullRequest` and the pending `reviewRequests`) only when an
independent read after the write shows the change. A team that code review assignment replaces with members,
a read that lags behind the write, or a failed read leave the result without `snapshot`. When the selected
credential changed during the write or the read, the result has no `snapshot` and carries
`credentialChanged: true`. In every case without a snapshot, refresh before showing the new state.

GitHub documents that requesting a review needs write access, while its repository roles table grants it to
triage. GitHub enforces its own rule when it receives the write. See
[review requests](https://docs.github.com/en/rest/pulls/review-requests),
[requesting a review](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/requesting-a-pull-request-review),
[repository roles](https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/repository-roles-for-an-organization) and
[team review assignment](https://docs.github.com/en/organizations/organizing-members-into-teams/managing-code-review-settings-for-your-team).

### GitHub pull request reviews and threads

Import the types from `@gitkraken/core-gitlens/plus/integrations/index.js`. Call
`getPullRequestReviews(options: PullRequestReviewsOptions)` on the integration manager with
`providerId: 'github'`, `connectionId`, `expectedLogin`, `owner`, `repo`, `number` and the pull request's
`expectedNodeId` from `resolvePullRequestWriteTarget`. Both review methods check the live viewer, installation
and canonical repository and pull request. For GitHub Enterprise Server use
`providerId: 'cloud-github-enterprise'` with `domain` set to the installation's full HTTP(S) origin, including
any port. The origin must match the selected connection. Core sends all requests, including confirmation
reads, to that installation and rejects redirects. Other providers return `unsupported`.

A successful `PullRequestReviewsResult` contains a `PullRequestReviewsSnapshot` with these fields.

- `pullRequest` is the current write target. Capture its `headSha` **when reviewing the diff**. Keep the SHA,
  identity, event, body and all file and line anchors together through confirmation.
- `reviews` lists submitted reviews with node ID, URL, author login, body, submission time, state, reviewed
  commit SHA and `viewerCanDismiss`. The author or commit can be missing. States are `approved`,
  `changes-requested`, `commented` and `dismissed`. GitHub exposes no per-review dismissal flag. Core estimates
  it from review state and repository write access. Unknown permission yields `undefined`. Branch protection
  and rulesets can still prevent dismissal. A REST reply creates a `commented` review with an empty body.
  Core keeps it so consumers can link the reply by `reviewId`. Inline-only submissions can also have an
  empty body, so check the linked comments before hiding an empty review. On GitHub.com, `viewerCanUpdate`
  hints whether the viewer can change the summary. It is false for an empty summary.
- `threads` lists review threads with node ID, resolution, outdated status, current and original line numbers,
  diff sides, path and published comments. A comment's `reviewId` links to its review when available.
  On GitHub.com, use `subjectType` to distinguish a whole file (`FILE`) from a line or range (`LINE`).
  GitHub can report line 1 even for `FILE`. Display only the path for those threads and preserve the
  coordinates for anchor checks. Older Enterprise Server schemas may omit `subjectType`.
  Single-line threads have null `startSide`, `startLine` and `originalStartLine`. An outdated line may have
  only its original coordinates. Use `viewerCanResolve`, `viewerCanUnresolve` and
  `viewerCanReply` as hints. GitHub makes the final access decision. Where the installation reports reply
  targets, a comment's `replyToId` is the root comment ID, or null for the root. On GitHub.com each comment
  also carries `viewerCanUpdate` and `viewerCanDelete` hints. GitHub Enterprise Server omits all three
  edit and delete hints.
- `viewerHasPendingReview` blocks new reviews (`submit`) and immediate replies (`reply`). The `capabilities` flags
  describe new reviews only. They reflect repository availability, open state and the author's restriction
  to comments. Check `capabilities.fileComment` alongside the event flag for whole-file submissions.
  It is true only on GitHub.com with a current head, a live base and an addressable repository.
- On GitHub.com, `pendingReview` is the live viewer's `PullRequestPendingReview`, present only while that viewer
  has a draft. It contains the review node `id`, `body`, nullable reviewed `commitSha` and every draft comment,
  including replies. Each `PullRequestPendingReviewComment` has a node `id`, `body`, `path`, `side`, `line`,
  `startSide`, `startLine`, `originalLine`, `originalStartLine` and `isOutdated`. The same `subjectType` and
  coordinate rules apply as for published threads. GitHub.com returns the owning `threadId` and `replyToId` (the root comment ID for a reply,
  null for a new thread). A published thread can offer `viewerCanReplyPending` while a draft exists.
  Draft comments never appear in the published conversation. Keep draft data private to
  the selected account. GitHub Enterprise Server reports only the pending flag.
- On GitHub Enterprise Server, `supportedActions` reports current support for `comment`, `approve`,
  `requestChanges`, `inline`, `reply`, `resolve`, `unresolve` and `dismiss`. Check the event and also `inline`
  for submissions with anchors. Combine support with the viewer and state checks above. This optional object
  is absent on GitHub.com. An unsupported write returns `{ ok: false, reason: 'unsupported' }`.

Core inspects the installation schema for each operation. Missing or failing optional fields can disable
individual controls without hiding the conversation. Without a diff side the line coordinates are null.
Treat a thread with unavailable outdated status as outdated. For REST operations Core uses positive numeric
IDs from `fullDatabaseId` or `databaseId`. Inline submission requires a successful comparison by repository ID.

Treat every `supportedActions` flag as a hint for this pull request at the time of the read. Never cache
these flags across reads. A failed REST probe can temporarily turn off `inline` or `reply`. If GraphQL
rejects an introspection query, Core omits the optional fields and actions that depend on it. Transport,
authentication, permission and rate-limit errors during discovery fail the read or prevent dispatch.
If discovery fails during confirmation, Core returns the mutation receipt without a snapshot.

On every GHES version, Core checks the REST repository by numeric ID against its GraphQL node ID. Before
posting a reply it also fetches the root comment by numeric ID, matches its node ID and rechecks the thread
and pending review state. Neither REST operation falls back to repository names. A missing ID route during
these checks returns `unsupported`. After both checks, a reply POST returning 404 or 410 means `not-found`
(the target may have disappeared or become inaccessible). A 405 or 501 means `unsupported`. None is retried.

Core follows all GraphQL pages of reviews, threads and nested comments. A page failure fails the read.
Pages can reflect concurrent edits. On GitHub.com, if the pending review and draft comments disagree,
the read returns `pending-review-changed`. Read again before showing the draft or requesting confirmation.
General conversation comments still come from `getPullRequestActivity`,
whose timeline previews omit thread controls. Pending reviewer assignments use `getPullRequestReviewRequests`.

Pass the same target to `writePullRequestReview(options: PullRequestReviewWriteOptions)` with one action.
All actions require a writable repository. Core requires an open pull request for submission and dismissal.
On a closed or merged pull request, Core still allows replies, resolution and reopening when the thread's
viewer flags permit them. Core checks the node type, exact ID and parent pull request before dispatch.

| Action                   | Additional input                                                                                             | Successful receipt                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `submit`                 | `event` of `approve`, `request-changes` or `comment`, full `expectedHeadSha`, optional `body` and `comments` | `submitted`, `reviewId`, `commitSha`, optional `headChanged` |
| `start-pending`          | `expectedHeadSha`, optional summary `body`                                                                   | `saved`, `reviewId`                                          |
| `update-pending`         | `expectedHeadSha`, `expectedPendingReview`, nonblank summary `body`                                          | `saved`, `reviewId`                                          |
| `add-pending-comment`    | `expectedHeadSha`, `expectedPendingReview`, one inline `comment`                                             | `saved`, `reviewId`, `commentId`                             |
| `reply-pending`          | `expectedHeadSha`, `expectedPendingReview`, `threadId`, `expectedAnchor`, nonblank `body`                    | `saved`, `reviewId`, `commentId`                             |
| `edit-pending-comment`   | `expectedHeadSha`, `expectedPendingReview`, `commentId`, nonblank `body`                                     | `saved`, `reviewId`, `commentId`                             |
| `delete-pending-comment` | `expectedHeadSha`, `expectedPendingReview`, `commentId`                                                      | `saved`, `reviewId`, `commentId`                             |
| `submit-pending`         | `expectedPendingReview`, `expectedHeadSha`, explicit `event` as for `submit`, optional replacement `body`    | `submitted`, `reviewId`, `commitSha`, optional `headChanged` |
| `discard-pending`        | `expectedPendingReview`, `expectedHeadSha`                                                                   | `discarded`, `reviewId`                                      |
| `reply`                  | `threadId`, nonblank `body`                                                                                  | `replied`, `threadId`, `commentId`                           |
| `resolve` or `unresolve` | `threadId`                                                                                                   | `resolved` or `unresolved`, `threadId`                       |
| `dismiss`                | `reviewId` for an approval or change request and nonblank `message`                                          | `dismissed`, `reviewId`                                      |
| `edit-review`            | `reviewId`, `expectedBody`, nonblank `body`                                                                  | `review-edited`, `reviewId`                                  |
| `edit-comment`           | `commentId`, `threadId`, `expectedAnchor`, `expectedReplyToId`, `expectedBody`, nonblank `body`              | `comment-edited`, `threadId`, `commentId`                    |
| `delete-comment`         | `commentId`, `threadId`, `expectedAnchor`, `expectedReplyToId`, `expectedBody`                               | `comment-deleted`, `threadId`, `commentId`                   |

**Saving a pending review (GitHub.com only).** Confirm the connection, account, pull request, head SHA,
complete draft and proposed change before each save. Confirm a deletion separately. Start on an open pull
request with `start-pending`. Core omits the review event and returns `pending-review` if a draft exists.
Include a nonblank initial summary if the viewer may need to change it later. GitHub.com rejects updates
once the summary is empty. Core returns `unsupported` for changing an empty summary, clearing a summary,
or deleting the last comment of a draft without a summary (GitHub would discard the review).

Pass the complete `pendingReview` from the last read as `expectedPendingReview` for every subsequent change.
New draft threads require line or range coordinates. Preserve `subjectType` on drafts created elsewhere.
For a draft reply, pass the published thread's `subjectType`, `path`, `side`, `line`, `startSide`, `startLine`,
`originalLine`, `originalStartLine` and `isOutdated` as `expectedAnchor`. Core checks these coordinates and the thread's parent and reply permission. GitHub.com
accepts draft replies to outdated threads, but Core returns `invalid-anchor` for an outdated target.
Both creation paths supply the explicit pending review ID. Editing and deletion address one viewer-owned
draft comment by node ID. A saved receipt includes a snapshot only if a fresh read confirms the same draft,
the requested change and all remaining comments. Reload before continuing if the snapshot is absent.

**Finishing a pending review (GitHub.com only).** Show the viewer the exact draft, including every comment
and anchor, the reviewed commit, the intended event and any replacement summary. Confirm destructive discard
separately. Pass the complete, unchanged `pendingReview` as `expectedPendingReview` and the observed PR head
as `expectedHeadSha` for either action. Core binds the operation to the selected connection, live login,
canonical pull request and viewer-owned pending review. Discard deletes the whole pending review and is allowed even on a closed pull request.

For `submit-pending`, omit `body` to preserve the existing summary or supply a nonblank replacement.
A `comment` needs a summary or draft comments. GitHub.com GraphQL also accepts `approve` and `request-changes`
without text on an existing review. Only a non-author can use those decisions. Submission requires an open
pull request, the reviewed SHA equal to the current head and no outdated anchors. An outdated anchor returns
`invalid-anchor` with its zero-based `commentIndex`. A missing or stale reviewed SHA blocks submission with
`head-changed`. The viewer can still discard a stale draft after reviewing it against the current head.

Core checks the head and draft again before dispatch. A different head returns `head-changed`. A changed,
missing or already submitted draft returns `pending-review-changed`. Refresh and seek fresh confirmation.
GitHub's GraphQL inputs identify the review by ID but offer no conditional head or draft version check.
A concurrent edit, submission or push can still land between the last read and a save, submission or
discard. GitHub's summary and comment edit or delete mutations address a node by ID and cannot require
that it is still pending when the server processes the request. Core never replays these mutations.
A lost response remains `outcome-unknown` even if a subsequent read shows the draft gone. After a successful
receipt, Core only attaches a snapshot when a separate read confirms removal or the submitted review with
the expected event, commit, body and published comments.

#### Editing and deleting published content (GitHub.com only)

Show the viewer the account, repository, pull request, review or comment, file, any applicable lines
and the complete new or deleted text. Confirm a deletion separately. From the last read, pass the current text
as `expectedBody`. For a comment also pass its thread's `id` as `threadId`, the thread's `subjectType`, `path`, `side`,
`line`, `startSide`, `startLine`, `originalLine`, `originalStartLine` and `isOutdated` as `expectedAnchor`,
and the comment's `replyToId` as `expectedReplyToId`. An omitted subject defaults to `LINE`.
The new `body` must differ from `expectedBody`.

Before the mutation Core rereads the review, or the comment and its thread, by node ID under the selected
connection and live login. Each must belong to the canonical pull request. A node that is missing, of
another type or on another pull request returns `not-found`. A pending review or draft comment returns
`blocked`. Use the pending actions for those. Different text, a different reply target, another thread or
different thread coordinates return `target-changed`. Read again and seek fresh confirmation. A false or
missing viewer flag returns `forbidden`. None of these sends a mutation. Published content stays editable
on a closed or merged pull request and while the viewer has a pending review.

GitHub.com rejects any update to a review whose summary is empty, accepts clearing a summary only when the
review has comments, and then rejects every later update. Core returns `unsupported` for changing an empty
summary and for a blank new summary. GitHub rejects a blank comment body. It stores review and comment
text unchanged, including line endings and surrounding whitespace.

Deleting a thread's root comment keeps the thread while replies remain. The thread keeps its node ID,
coordinates and resolution. Its earliest remaining reply becomes the root with a null `replyToId`, and
the other replies point to it. Deleting the only comment removes the thread. GitHub also removes that
comment's review when it has no summary and no other comment. Deleting a reply leaves the rest of the
thread unchanged. If the viewer has a draft reply in a thread whose published comments are all deleted,
the thread remains visible only to that viewer until the draft is submitted or discarded. A deleted
comment cannot be restored. Deleting a whole submitted review is not available on GitHub.

GitHub addresses all three mutations by node ID with no condition on the current text or state. An edit or
deletion made elsewhere between the last check and the mutation can still be overwritten or lost. Core
never replays them. A lost response stays `outcome-unknown` even if a later read shows the new text or the
comment gone, because someone else may have made that change. The snapshot is attached only when a
separate read shows the new text, or no longer lists the deleted comment. Verified on GitHub.com with a
private fixture pull request on 2026-12-17.

#### Picking file and line anchors on GitHub.com

For an open PR, GitHub can retain an earlier `baseRefOid` after a push to the base branch. Core uses
`baseRef.target.oid` and checks that `headRef.target.oid` matches the PR head. If either live ref is
unavailable or the head is inconsistent, the snapshot omits `baseSha`. Refresh before selecting lines.

Capture `baseSha` from the reviews snapshot and `pullRequest.headSha` together. Pass both as
`baseSha` and `headSha` (full lowercase commit IDs) alongside the same review target and live login to
`getPullRequestDiff(options: PullRequestDiffOptions)`. Keep `perPage` fixed (1–100, default 30) and follow
`nextPage` from page 1. Discard all pages on `stale-diff` and reload the review. `diff-unavailable` means
Core could not verify the comparison or GitHub could not render it.

`PullRequestDiffResult` reports the PR's `totalFiles`, the comparison's `fileLimit` and whether the entire
comparison is `complete`. Check `nextPage` separately. A short comparison or any unavailable patch makes
`complete` false even on pages containing only valid hunks. Show that limitation. Binary, rename-only and
omitted patches can all yield `missing-patch`. Malformed or truncated patches that fail hunk or change
counts yield `invalid-patch`. Neither has selectable lines. Both still allow a whole-file comment when
the exact path appears in the comparison.

Use `path` even for renames (`previousPath` is for display). Use `LEFT` with a deletion's `left`, including
in deleted files, and `RIGHT` with an addition or context line's `right`. Context also carries its old
line number for display. Markers have no coordinates. A range needs two selectable endpoints in the
same hunk on the same side with the smaller number first. Send `expectedBaseSha` and `expectedHeadSha`
with the confirmed submission. Core rechecks both around anchor validation. GitHub's review mutation
accepts a commit ID but has no atomic base precondition.

Each page normally costs one viewer query, two canonical target queries and one REST
[comparison](https://docs.github.com/en/rest/commits/commits#compare-two-commits) with Contents read
access. Budget for three GraphQL queries and one REST GET per page. Each query and most GETs also cost
one [secondary rate-limit point](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
Core pages the comparison locally. GitHub returns at most 300 files on the first comparison page and
paginates commits only. The [PR files endpoint](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files)
allows 3,000 files but cannot pin the SHA pair, so Core never fills gaps from that endpoint.

#### Submitting reviews

**New reviews (`submit`).** A change request requires a body. A comment needs a body or at least one
entry in `comments`. Every entry needs a `body` and the exact repository-relative `path`.

- For a whole file on GitHub.com, pass a `PullRequestReviewFileComment` with `subjectType: 'FILE'`.
  Omit all line and side fields. Enterprise Server returns `unsupported` for submissions containing a file comment.
- For a `PullRequestReviewInlineComment`, supply a one-based `line` and `side` (`LEFT` for deletions,
  `RIGHT` for additions or context). The optional `subjectType` is `LINE`. For a range, provide both
  `startLine` and `startSide` on the same side and in the same hunk, starting before the end line.

A review can include both kinds, even on the same path.

```ts
await manager.writePullRequestReview({
	...target,
	action: 'submit',
	expectedBaseSha: baseSha,
	expectedHeadSha: headSha,
	event: 'comment',
	comments: [
		{ subjectType: 'FILE', path: 'image.png', body: 'Please include a higher-resolution image.' },
		{ path: 'src/view.ts', line: 12, side: 'RIGHT', body: 'Use the new image here.' },
	],
});
```

Core compares immutable base and head SHAs by repository ID. An incorrect anchor returns `invalid-anchor`
with the zero-based `commentIndex`. The failure includes `unverifiable: true` for a missing path at GitHub's
300-file comparison limit or a line anchor without a usable patch. Neither failure sends a mutation.
Replying to a published thread uses its root comment ID, even when the thread's original line has moved.

On a private GitHub.com fixture on 2026-12-18, [GraphQL](https://docs.github.com/en/graphql/reference/pulls#draftpullrequestreviewthread)
`addPullRequestReview` with an explicit event and `commitOID` published file and line threads together.
The draft thread input has no `subjectType` field. Sending only `path` and `body` created a `FILE` thread.
With an existing pending review GitHub rejected the mutation and left the draft intact.
In contrast, `addPullRequestReviewThread` created or extended a pending review.
[REST review creation](https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request)
rejected file comments. [REST comment creation](https://docs.github.com/en/rest/pulls/comments#create-a-review-comment-for-a-pull-request)
with `subject_type: file` published one comment on the specified commit and returned 422 with a pending review.
Core submits each new review with one GraphQL mutation.

Core rechecks the target after diff validation. A changed head returns `head-changed` and a changed
base during validation returns `base-changed`. Refresh and seek confirmation for the new diff.
GitHub accepts an older `commitOID` and offers no conditional review submission against the current head.
A push between the final check and submission can therefore leave a published review on the previous commit.
The receipt confirms the reviewed SHA and comment count. `headChanged: true` means the receipt or the
independent read observed another head. False describes only those observations. An absent value means
no head observation was available. Never infer approval of a newer commit from this receipt.

Each action sends one mutation through the host's `fetchMutation` when supplied, with redirects and retries
disabled. A review and all its threads travel together. REST replies target the numeric root because
GraphQL comment mutations can silently append to a pending review. The REST reply path was tested on GitHub.com and
GHES 3.16.1. On other releases the server's behavior if a pending review appears between the final check
and the POST is unverified. A reply receipt without a confirming snapshot does not prove publication.

`PullRequestReviewWriteResult` includes `snapshot` only after a separate read confirms the change. A
submission containing file comments also requires a matching summary and a published root for each
subject, path and comment body under the returned review ID before Core includes the snapshot. A
confirmed receipt survives failed or lagging reads. If the credential changed, `credentialChanged: true`
suppresses the snapshot. Refresh under the current credential. After a lost response Core checks the
target state for resolution and dismissal. A matching body alone cannot identify a submission or reply.
On `outcome-unknown`, reconcile by reading before offering another attempt. Never automatically resend.
Other failures include `pending-review`, `pending-review-changed`, `target-changed`, `account-mismatch`, `no-connection`, `invalid-input`, `blocked`,
`forbidden`, `not-found`, `rate-limit` and `unknown`. GitHub can hide inaccessible resources behind a 404.
After local validation, `invalid-input` can mean GitHub rejected the request, for example when a force-push
removed the reviewed commit or GitHub rejected an anchor. Refresh the pull request and diff before
asking the viewer to confirm another attempt.

**Token permissions.** The table uses the corresponding REST permissions for GraphQL where available.
Thread resolution has no REST equivalent. Its write permission is an estimate. Check GitHub's returned
viewer flags and handle refusals. File and line validation also require access to repository contents.

| Operation                          | GitHub call                                                                  | Classic PAT or OAuth                            | Fine-grained PAT                |
| ---------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------- |
| Read reviews and threads           | GraphQL `reviews`, `reviewThreads`, `comments`                               | `repo` for private repositories                 | Pull requests read              |
| Validate file and line anchors     | REST `GET /repositories/{id}/compare/{base}...{head}`                        | `repo` for private repositories                 | Contents read                   |
| Start or submit review             | GraphQL `addPullRequestReview`                                               | `repo` or `public_repo` for public repositories | Pull requests write             |
| Save summary                       | GraphQL `updatePullRequestReview`                                            | `repo` or `public_repo` for public repositories | Pull requests write             |
| Add draft thread or reply          | GraphQL `addPullRequestReviewThread` or `addPullRequestReviewThreadReply`    | `repo` or `public_repo` for public repositories | Pull requests write             |
| Edit or remove draft comment       | GraphQL `updatePullRequestReviewComment` or `deletePullRequestReviewComment` | `repo` or `public_repo` for public repositories | Pull requests write             |
| Submit or discard a pending review | GraphQL `submitPullRequestReview` or `deletePullRequestReview`               | `repo` or `public_repo` for public repositories | Pull requests write             |
| Reply                              | REST `POST /repositories/{id}/pulls/{number}/comments/{root}/replies`        | `repo` or `public_repo` for public repositories | Pull requests write             |
| Resolve or reopen                  | GraphQL `resolveReviewThread`, `unresolveReviewThread`                       | `repo` or `public_repo` for public repositories | Pull requests write (estimated) |
| Dismiss                            | GraphQL `dismissPullRequestReview`                                           | `repo` or `public_repo` for public repositories | Pull requests write             |
| Edit published summary             | GraphQL `updatePullRequestReview`                                            | `repo` or `public_repo` for public repositories | Pull requests write             |
| Edit or delete published comment   | GraphQL `updatePullRequestReviewComment` or `deletePullRequestReviewComment` | `repo` or `public_repo` for public repositories | Pull requests write             |

See [GraphQL pull requests](https://docs.github.com/en/graphql/reference/pulls),
[reviews](https://docs.github.com/en/rest/pulls/reviews),
[review comments](https://docs.github.com/en/rest/pulls/comments),
[commit comparisons](https://docs.github.com/en/rest/commits/commits#compare-two-commits),
[dismissal rules](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/dismissing-a-pull-request-review)
and [OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps).

## 5. Paging

Two mechanisms live behind one shape, and they are **not** interchangeable:

- **`cursor`** — an opaque continuation. Threading it back guarantees **one upstream request per scope**.
- **`page`** (1-based) — a position. On a cursor-driven read (GitHub's searches and the broaden fan-out,
  plus provider account-wide reads that return continuations), asking for page N _without_ a cursor makes the
  facade drain pages 1..N internally and
  return only page N: correct, but **O(N) upstream requests**. That drain is the supported fallback for a
  consumer that persisted only a page number (e.g. the first read after a restart).

Pass **both**: `page` labels the position in `page.currentPage`, the cursor is what actually advances.

```ts
let cursor: string | undefined;
for (let page = 1; ; page++) {
	const result = await manager.listPullRequestsPage({ providerId, page, cursor });
	consume(result.items, result.warnings);
	if (!result.hasMore) break; // `hasMore` is never true without a usable `cursor`
	cursor = result.cursor;
}
```

Invariants worth relying on:

- `hasMore: true` **always** comes with a `cursor` you can act on. A provider that claims another page but
  hands back no continuation is reported as terminal-but-incomplete: `hasMore: false` + `page.truncated`.
  So `while (hasMore)` cannot spin.
- `page.currentPage` is **positional**, uniform across every paged read. Continue from `cursor`, not from
  `currentPage + 1` — a cursor-only host can't be addressed by number.
- A page past the provider's last one is an **empty page N**, never page N−1 relabeled.
- `page.itemsPerPage` describes the page that came back; don't infer totals or "last page" from it.
- Composite fan-out cursors retain each scope's exact continuation or retry position. Round-trip the cursor
  even after a partial result: healthy scopes advance while a failed scope retries the page it missed.
- A repo-scoped read on a host that reads repository by repository (GitLab, GitLab self-managed, Bitbucket Cloud,
  Bitbucket Data Center and Azure DevOps; Azure DevOps issues per project) keeps at most 6 of those requests in
  flight, whatever the repo count. `scopeConcurrency` on `listPullRequestsPage`, `listIssuesPage` and the pull
  request sweeps lowers or raises it; a sweep runs up to 6 targets at once, each with this bound. GitHub/GHE send
  one query regardless.
- A repo-scoped Azure DevOps pull request read makes one extra request per repository (and fork source) per page to
  fill each row's clone URLs (`refs.base.url`, `refs.head.url`, `cloneHttps`/`cloneSsh`), which `summary` does not
  skip. `includeRemoteInfo: false` on `listPullRequestsPage` and the pull request sweeps drops that lookup and
  those fields; leave it on for rows that will be checked out or matched to local remotes. Other providers ignore it.
- Sweeps drain internally and expose **no** cursor: `hasMore` is always `false`. Gate "this is the complete
  set" on `page.allPages === true`, which is false for _both_ truncation and failure — unlike
  `page.truncated`, which can be misread as a benign cap.
- A sweep's `targets` may hold several targets of one provider, one per connection (two GitHub Enterprise
  installations, two Bitbucket Data Center servers, two github.com accounts), each with its own `repos` and
  `filters` that override the sweep-level ones. Every target of such a provider must name a `connectionId` or,
  on a self-managed host, a `domain` (a cloud provider's read ignores it), since an unnamed one reads the primary
  connection and would read it twice; a repeat throws, matched by host however its `domain` is spelled.
  Read failures per connection from `failedTargets`/`incompleteTargets` — each ref carries the `connectionId`
  and resolved `domain` its `onTargetSettled` event does — and treat `failedProviderIds`/`incompleteProviderIds`
  as the per-provider summary: a provider is failed only when all its targets failed.

### The filtered pull request search

`searchPullRequestsPage` pushes free text to the provider instead of filtering the already-loaded PR page. It is
bounded by repository/organization or by explicit current-user relationships. Relationship and state arrays are
OR sets, so the same read expresses both Kepler's visible scope and its terminal `closed + merged` scope. Inputs
are structured and checked all-or-nothing against the provider's capability table:

```ts
const caps = manager.getSupportedFilters(providerId).pullRequestSearch;
if (caps.relationships.length === 0) return loadedRowsOnlyFallback();

const result = await manager.searchPullRequestsPage({
	providerId: providerId,
	repos: [{ namespace: 'gitkraken', name: 'vscode-gitlens' }],
	criteria: {
		text: 'graph performance',
		relationships: [PullRequestFilter.Author, PullRequestFilter.Assignee, PullRequestFilter.ReviewRequested],
		states: ['closed', 'merged'],
		includeArchived: false,
	},
	page: page,
	cursor: cursor,
});
```

Omit `relationships` to search every PR in the supplied repo/org scope; without such a scope at least one
relationship is mandatory. This is deliberately not `involves:@me`: that GitHub shortcut excludes
`review-requested` but includes `commenter`, so it cannot match the adjacent visible-PR list.

The read is ordered by `criteria.sort`, most-recently-updated-first when omitted; the keys a provider accepts are
`getSupportedFilters().pullRequestSearch.sorts`. On GitHub/GHE a threaded `cursor` is one upstream request (two when
GitHub's gateway times out, see below), since every active relationship × state facet travels as an alias in one
GraphQL document; Bitbucket Data Center
has no such batching and spends one request per repository × relationship facet still being read. A page number
without a cursor walks from page 1. At GitHub's 1,000-result-per-facet ceiling, `page.truncated` is true and
the warning's `omission` carries `totalCount`, `limit`, and `recovery: 'none'`. `totalCount` is the largest
provider-reported pre-ceiling facet count, matching the per-search ceiling's unit; it is not the returned or
still-reachable row count. Free text is sanitized so qualifier-shaped tokens such as `org:other` are removed
rather than allowed to change the structured scope.

The `repos`/`org` scope is held to a stricter rule than that free text, and the same one §5.1 documents: a
scope name carrying a quote, an inner space or a control character is **refused** (warning + `fetchFailed`),
not sanitized, and the refusal names the value; edge whitespace and control characters are stripped and
accepted. `countPullRequests` validates each scope through the same rule, so a count never previews a query
the read would refuse.

`itemsPerPage` is **per relationship × state facet**, not per page — one axis more than §5.1's
per-relationship fan-out, since each facet is its own aliased provider query. A page of a 3-relationship,
2-state search returns up to `6 × itemsPerPage` items before deduplication, and fewer where the facets
overlap; deduplication does **not** bring the page back to the requested size, since it removes only the rows
the facets share. As in §5.1: size the list off `page.itemsPerPage`, not off the value you sent; a provider
may cap the `itemsPerPage` it honors below what you asked for.

On GitHub/GHE what caps it is time. GitHub gives up on a page it can't build in about 11 seconds and answers
502/504 with an HTML gateway page, and the time grows with how many pull requests the page selects and how much
each carries. So a page holds at most **20** pull requests across all of its facets in the full shape and
**100** in the `summary` shape, split evenly across the active facets (a 3-relationship full search gets 6 per
facet), and `itemsPerPage` can only lower a facet's share. If the gateway gives up anyway, the page is asked for
once more at half its size (unchanged once it is one row per facet), and the rest of the walk keeps that size; if
that fails at the gateway too, the read fails (warning + `fetchFailed`) rather than sending the third identical
request that made a failure take about 35 seconds. Other transient failures (503, a network failure) are retried
unchanged as before. A smaller page is a successful one: no warning, `page.itemsPerPage` says how many came back,
and its `cursor` resumes every facet right after the last row it served, so no facet skips or repeats a row. Never
treat a short page as the last; only `hasMore`/`cursor` say that. Facets that overlap are another matter, on every
page of this search: a pull request two facets share (authored and assigned, say) can come back once per facet, on
different pages, so dedupe the accumulated rows by `url`.

Pass `cancellation` to abort the read: the request in flight, a retry waiting to be sent, and any page a
page-number walk still has to read. The read then rejects with a `CancellationError` rather than resolving, so a
cancelled read is never mistaken for a failed or an empty one.

`criteria.changedSince` (GitHub/GHE only; check `pullRequestSearch.changedSince`) turns the search into a change
feed. It takes a UTC timestamp, `YYYY-MM-DDTHH:MM:SSZ`, and returns pull requests in every state updated at or after
it (and within `updatedAfter`, when both are set), oldest update first. It requires `states` omitted or `['all']`,
`sort` omitted or `'updated:asc'`, and at most one relationship; anything else, or a malformed timestamp, is refused
like any unsupported criterion. Every page of the walk also carries `openCount`: the number of open pull requests the
same search with `states: ['open']` and no `changedSince` would report as its total. It is absent when the count
couldn't be read.

To keep a list of open pull requests current with it:

- Advance your cursor to the newest `updatedDate` returned, minus a few minutes. Never use your local clock: the
  search index lags behind the pull requests it indexes. On a walk of more than one page, advance only to the newest
  `updatedDate` of the first page: GitHub's search cursors are positions, so a pull request updated mid-walk moves to
  the end and pushes a row back onto a page already read, and the next pass must read from before it.
- Merge the returned rows into what you hold by number, and drop the ones no longer open.
- Do a full read instead when `openCount` disagrees with the number of open rows you hold, when it is absent, or
  when the read was truncated. Above GitHub's 1,000-result search ceiling a full read can't reach `openCount`, so the
  count can't confirm such a list: narrow the scope.

It sees only what moves a pull request's update time. Checks, mergeability and a push to the base branch don't, so
cover those with `getPullRequestsBatch` etags.

### 5.1 The filtered issue search and its count probe

`searchIssuesPage` answers "every issue in this scope matching X", which no other issue read can: the
account-wide `listIssuesPage` is bound to the user's own relationships, and its repo-scoped path goes through
the SDK read whose over-limit recovery walk can spend up to 128 sequential requests and still return an
incomplete set. Filtered search returns a page of matches with a continuation cursor when more are available.

```ts
const caps = manager.getSupportedFilters(providerId).issueSearch;
if (!caps.relationships.includes('unassigned')) return;

const result = await manager.searchIssuesPage({
	providerId: providerId,
	repos: [{ namespace: 'gitkraken', name: 'vscode-gitlens' }],
	criteria: {
		relationships: ['unassigned'],
		...(caps.updatedAfter ? { updatedAfter: '2026-05-05' } : {}),
	},
});
```

Parts of the contract that are decisions, not incidentals:

- **Git-host searches require a scope.** Pass `repos`, `org`, or a user relationship (`authored` / `assigned` / `mentioned`).
  `any-assignee` and `unassigned` do **not** scope anything — they describe the issue, not the caller, so
  either one alone matches every such issue on the host. A call carrying only those is refused (warning +
  `fetchFailed`), as is one scoping by repository **id**: a search names repositories by path, so ids would
  silently widen the read to the whole org.
- **A scope name must name the same scope after sanitizing.** Unlike the free-form values below, a scope
  carrying a quote, an inner space or a control character is **refused** (warning + `fetchFailed`) rather than
  sanitized, and the refusal names the offending value. Sanitizing answers "what can I still send?", which for
  a scope is the wrong question — the sanitized value may name a real but **different** scope. Leading and
  trailing whitespace and control characters are the exception and are accepted: stripping them does not
  change which scope the query names, so refusing them would reject a name the provider resolves correctly. A
  repository descriptor is checked as its JOINED `namespace/name` path, which is what a `repo:` qualifier
  names — an edge character on a half is an interior character of the path, and both halves must be
  non-empty. `org: ''` still means "no org supplied" and falls through to the remaining scopes. A provider with no
  filtered search at all is reported as such first, so an unusable scope never masks it.
- **Ordering defaults to most recently updated first.** Choose another order from the provider's `issueSearch.sorts`.
- **On GitHub and GHE, `itemsPerPage` is per relationship**, since each becomes its own provider query: a page of an
  N-relationship search returns up to `N × itemsPerPage` items before deduplication, and fewer where they
  overlap. Read `page.itemsPerPage` for what actually came back and size the list off that, not off the value
  you sent; a provider may also cap the `itemsPerPage` it honors below what you asked for.
- **At the result ceiling the read SUCCEEDS.** More matches than the provider will serve is an _omission_, not
  a failure: `fetchFailed` stays absent, and the warning carries `omission.totalCount` (how many matched),
  `omission.limit` (how many are reachable) and `recovery: 'none'` — the rest is unreachable however you page,
  so never offer a "load more" here. Narrowing the criteria is the only way through.

**Jira Cloud and Jira Data Center** search their projects with JQL rather than a git host's search:

- `repos` name projects: `namespace` is the Cloud site id (or the Data Center host) and `name` the project key.
  `org` selects a site. With neither, the search covers every project of every site the connection can see,
  so it needs no other scope; it still implies no relationship to the current user.
- Each connection searches the intersection of its visible projects and the requested scope. If discovery
  succeeds and that intersection is empty, the connection returns a successful empty page without issuing JQL.
  Discovery failures still surface as warnings.
- One cursor walks each site, then each chunk of up to 50 projects, in turn. The requested order holds within
  each of those searches, not across them.
- `relationships` takes only `assigned`, and `text` matches Jira's text search; a text that is exactly an issue
  key also matches that issue. `countIssues` is not available for them.
- A cursor is bound to the connection, account, search criteria and visible projects. Start a new search if any of them change.
  If a request fails and the search advances past that segment, subsequent pages retain its incomplete status.

**Linear** searches the teams of the connection's one workspace:

- `org` and a `repos` entry's `namespace` name the workspace, and `name` a team, each by id, key or display name
  as discovery reported it (a team row of `listProjects` carries its workspace's id as `orgId`). With neither, the
  search covers every team the connection discovered. A workspace or team outside that discovery matches nothing
  and sends no request. `linearProjects` narrows further to Linear Project ids (`listLinearProjects`), ANDed with
  the teams; any other provider refuses it.
- `text` is split on whitespace and every term must appear in the title or description, without regard to case.
  Comments are not searched. `relationships` takes only `assigned`, and `state` and every Linear sort are honored.
- A text that is exactly an issue identifier (`ENG-123`) is also read directly and served first on the first page
  when it is in the selected teams, Projects, state and relationship. One of the workspace's own issue URLs is
  read directly and nothing else.
- Pages are Linear's own, 100 issues each; `itemsPerPage` is not forwarded. `countIssues` is not available.

**Asana** searches tasks with its workspace search, which a workspace without a paid plan refuses (`402`):

- `org` and a `repos` entry's `namespace` are a workspace gid, and `name` a project gid. With neither, one cursor
  walks every workspace the connection discovered. A workspace or project outside that discovery is never
  searched. A project scope matches tasks placed in the project and tasks that inherit it from a parent task; an
  inherited row reports the project Asana lists for it, or its workspace.
- `text` is required. `relationships` takes only `assigned`. The search declares no `sorts` and refuses any
  `sort`: one cursor pages each workspace to its end before the next, oldest created first within a workspace,
  so the result as a whole has no order.
- A text that is a task gid, or a task URL, is read directly and served first, ahead of the text matches, when
  its workspace (and, under a project scope, one of its own project memberships) is in scope. A URL is read
  directly and nothing else. A direct read that fails keeps the text matches and reports the read as failed, on
  Linear too.
- Asana returns at most 100 tasks and no cursor. A full page continues from the creation time of its last task,
  dropping the tasks already served, so a later page can hold fewer than 100. When a full page cannot move that
  time forward (100 tasks created in the same millisecond, a task with no creation time, or tasks out of order)
  the workspace ends there: `page.truncated` with a `pagination-incomplete` omission, and no cursor for it.
- A workspace whose search fails (the `402` included) is a scoped warning with `fetchFailed`; the other
  workspaces' rows are still returned. A workspace list cut short by its page backstop is reported as incomplete. Asana indexes tasks with a delay, so a task missing from a search is not
  evidence that it was deleted.

Trello declares no filtered issue search: its board search takes operators the facade cannot escape, and reports
no cap.

`criteria` is validated all-or-nothing against the capability table before the read runs, exactly like
`filters` (§7). On GitHub and GHE, free-form values (`text`, `labels`, `milestone`) are sanitized so user input cannot inject a
qualifier and re-scope the search; `text` additionally drops tokens containing `:`, since the structured
criteria are the qualifier channel.

**`countIssues`** answers "how many match" without fetching any — what a "this will fetch ~N issues" preview
needs, and what a live count beside an unapplied filter chip needs. Measured against GitHub, 30 counts are a
single rate-limit point, but each batch is still a network request: debounce and cache it if it's driven from
UI state.

```ts
const counts = await manager.countIssues({
	providerId: providerId,
	scopes: [
		{ key: 'unassigned', repos: repos, criteria: { relationships: ['unassigned'] } },
		{ key: 'recent', repos: repos, criteria: { updatedAfter: '2026-05-05' } },
	],
});
```

- Results are echoed under your own `key`, so no positional matching. A **duplicate key refuses the whole
  call** — two results under one key make matching ambiguous for every scope.
- **`count: undefined` means "not reported", never zero.** Render the difference: showing an unknown count as
  0 tells the user a filter matches nothing when it may match thousands. A provider that can't count at all
  refuses rather than fabricating.
- `exceedsProviderLimit` is the signal to warn before starting an expensive fetch.
- Isolation is per scope and per batch: a refused scope (unscoped, id-based repos, inexpressible criteria)
  costs no request and drops only itself, and a failed batch drops only its own scopes — `fetchFailed` is set
  and every other count still comes back.
- One relationship per scope. A relationship set is OR-ed, which a single count can neither sum (it would
  double-count overlaps) nor max (it would under-report), so such a scope is refused. Give each relationship
  its own `key`.

**`countPullRequests`** is the PR twin of `countIssues` — same `key`-echo contract, per-scope/per-batch
isolation, `count: undefined` ≠ zero rule, `exceedsProviderLimit`, and one-relationship-per-scope refusal. It
takes the same `criteria` as `searchPullRequestsPage` and is validated against the same capability table.

```ts
const counts = await manager.countPullRequests({
	providerId: providerId,
	scopes: [{ key: 'mine-open', repos: repos, criteria: { relationships: [PullRequestFilter.Author] } }],
});
```

The one difference is inherent to pull requests: on GitHub/GHE a scope's `states` (open/closed/merged) are
counted as independent searches, so the reported `count` is the **largest** of them — the same total
`searchPullRequestsPage` surfaces — not their sum. Because the result ceiling applies per search, that max is
what `exceedsProviderLimit` compares against. Several states in one scope are therefore fine (they are
disjoint); only several relationships are refused, except on Bitbucket Data Center (below). Azure DevOps Server
reads every state in one drain, so its count is their union (the sum, since states are disjoint), again the total
its search pages through.

Bitbucket Data Center has no count query, no total on its pages and no result ceiling, so it counts by reading
each facet's first page of up to 1,000 pull requests through the same predicates the search applies. Its `count`
is therefore the exact **union** of the requested states — the number of rows the search returns — and when a
facet has more than one page it comes back with `lowerBound: true`: a floor, to be shown as "N+" and treated as
at least that expensive. Absent `lowerBound` means the count is exact, though computed from the rows read rather
than reported by the server. Because it reads the
rows, it also counts several relationships in one scope as their exact union, the same OR the search applies, so
the one-relationship-per-scope refusal does not apply there. Each scope is its own set of requests, so a Bitbucket
Data Center count is not free the way a GitHub one is; debounce and cache it.

## 6. Failures: warnings, `fetchFailed`, `truncated`

A per-provider (or per-connection, or per-scope) failure degrades to a **warning attached to a partial
result** instead of rejecting the call. One provider's expired token never blanks the other providers' data.

`ProviderWarning.kind` (also exported as `ProviderWarningKind`) carries the classifications the facade can
prove from structured errors:

| `kind`             | Meaning                                                                                                                                                                                | Reasonable response                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `auth`             | Token rejected (401/403 that isn't a throttle).                                                                                                                                        | Prompt to reconnect that connection. A scoped one is narrower: see `scope` below.                             |
| `rate-limit`       | Throttled (429, or a 403 whose body says so).                                                                                                                                          | Back off and retry; keep the last snapshot.                                                                   |
| `not-found`        | 404/410/422 on the requested scope, or an issue-tracker `org`/`project` selector that matches nothing (with `selector`, see below).                                                    | Drop that scope; don't reconnect.                                                                             |
| `no-connection`    | The requested `connectionId`/`domain` doesn't resolve.                                                                                                                                 | Re-resolve the target or re-authenticate.                                                                     |
| `unsupported`      | The provider can't serve this capability: a surface, filter, sort, state, search criterion or option combination it can't express.                                                     | Hide or disable the feature for that provider; don't retry or reconnect.                                      |
| `unreadable-items` | Items the provider returned that couldn't be read were left out (a Jira issue `@gitkraken/provider-apis` can't parse); the rest of its `scope` was read. `unreadableItems` names them. | Show the read as incomplete; retrying returns the same gap. A cut read always adds a warning of another kind. |
| `other`            | Catch-all: malformed or contradictory input, truncation, upstream/network failure, or an unclassified error. Read `omission` before treating one as a failure.                         | Preserve the warning and use the result flags; do not assume it is benign or non-retryable.                   |

An `unreadable-items` warning carries `unreadableItems: { keys, complete }`: the identifiers of the items left out (Jira
issue keys), and whether `keys` names all of them. `complete` is `false` when an item left out had no key to report,
when the provider's report of them was malformed (no list of keys, or more than keys in it), or when it said items were
left out and named none, so an identifier absent from `keys` is proven read only when every such warning is `complete`;
one present in `keys` was reported as skipped. Both hold for the spelling the provider returned only, which is also how
a published issue's id spells its key: `keys` doesn't answer a lookup by another case or by a key the issue had before
it moved, so a consumer comparing a key from elsewhere (one parsed from a branch name, say) normalizes the case of both
sides. The read still sets `fetchFailed`, but it retracts no omission: no request failed. On an issue tracker's project
reads it never stands for a read that was also cut short: a project or relationship stopped by the page backstop, a
stalled continuation or a failed page always adds a warning of another kind for it.

`isAuth` is a convenience mirror of `kind === 'auth'`. **Collapsing `kind` into that boolean loses the
rate-limit and not-found distinctions**, which then have to be re-derived from raw provider prose.
Conversely, `other` is intentionally not a complete failure taxonomy. Treat `message` as display/diagnostic
text rather than a stable protocol; use `fetchFailed`, `page.truncated`, and `page.allPages` for completeness
and keep unknown failures conservative.

### `scope` — which part of the read failed

A fan-out read records a failure against the organization, project or repository it happened in.
`ProviderWarning.scope` forwards that attribution (`resourceId`, `projectId`, `repositoryId`, whichever the
provider reported), so a consumer can tell "one organization refused this token" from "the connection's token
is dead" without parsing `message`:

```ts
if (warning.kind === 'auth' && warning.scope == null) {
	promptToReconnect(warning.providerId, warning.connectionId);
} else if (warning.kind === 'auth') {
	// One organization/project/repository refused the credential, e.g. an Azure DevOps organization with
	// third-party OAuth access disabled, one in another Entra tenant, or a Conditional Access policy.
	// Reconnecting cannot fix that, so mark only that scope unavailable and keep the others.
	markScopeUnavailable(warning.providerId, warning.connectionId, warning.scope);
}
```

`kind` and `isAuth` do not change with it: a scoped 401 is still an authentication failure, and `scope` says
how far it reaches. **Its absence means account-wide or unattributed**, so a consumer that ignores the field
keeps its existing behavior. It is set only on warnings derived from a structured scope failure, and names at
least one ID when present; a failure attributed to nothing below the provider carries none. A warning built
from a caught exception never carries one, even when that call targeted a single organization, and an omission
keeps its attribution in `omission.scope` instead. The batch reads (`getIssuesBatch`, `getPullRequestsBatch`,
`getPullRequestsForBranches`, `getPullRequestsForCommits`) are the exception: a refused target's warning names the
scope its target names (for the commit read, every SHA names its one repository) —
the Azure DevOps organization and project, the repository on other git hosts, or the tracker's resource. So is
`resolveRepository`: a `401`/`403` for the one repository it resolves settles as a batch read's refused target does,
so on a host that can check the credential (Azure DevOps, Azure DevOps Server, Bitbucket, Bitbucket Data Center,
GitHub, GitHub Enterprise) an `unauthorized` resolution whose credential checks out carries a warning scoped to that
repository, while on one that cannot (GitLab) it stays the connection's.

A scoped `auth` failure also means **the credential itself was accepted**. A dead token can come back as
nothing but scoped refusals wherever a read reaches its scopes without an uncached request to the connection
first: discovery served from a per-token cache (Azure DevOps, Bitbucket and Jira Cloud cache the account, its
organizations, workspaces or sites, and their projects), or an SDK fan-out across the requested repositories
(Bitbucket Data Center). So when a read's only auth failures are scoped, those providers confirm the credential
with one uncached check before reporting them; a batch read does so only when every target was refused, since a
target that answered already proved the credential. A refused credential fails the whole read instead: an
unscoped `auth` warning, `fetchFailed`, no results served from the cache, and the usual connection recovery.
In a batch read, a `401` for a target of a repository another target of the same call answered from is the
credential dying mid-call, never that repository's refusal: those targets fail under the connection's unscoped
`auth` warning while the answered ones keep their results, the connection recovery runs once for the call, and the
call doesn't reset the failure budget. Every other `401` of that call is then the credential's too, its repository
answered or not. A `401` beside answers from other repositories only stays scoped when the call holds no such `401`,
and a `403` always does.
A refusal the provider pins on the credential itself, like Bitbucket's or Jira Cloud's for a token missing the
OAuth scopes the read needs, is published unscoped too, once for the connection, because a reconnect (consenting
to them again) is what fixes it; the scopes that answered keep their results.

The promise holds for a read that carries no unscoped `auth` warning of its own: one that does already asks for a
reconnect, and its other scoped refusals are not checked. Two cases stay scoped even then. A check that could not
complete or was denied (a network error, a throttle, a `403`, Bitbucket Data Center refusing a credential it
authenticated, or a Bitbucket Data Center project access token, whose user the check cannot find) proves nothing,
so the warnings are published unconfirmed and carry no `cause`, and the next read checks again: a credential the
check can never confirm, like a project access token, costs one check on every read that has scoped refusals. And a
credential confirmed within the last minute is not checked again, so a scope that keeps refusing it costs at most
one extra check a minute, and a revocation can take up to a minute to surface as a connection failure.

`scope.resourceId` is the resource as the read addressed it: its id on most reads, its name on the few that
address it by name (Azure DevOps' repo-scoped reads, Bitbucket's workspace reads). Match it against both
`ProviderOrganization.id` and `name`, and against a project's `orgId` where it has one. A Jira project read's
`scope.projectId` is the project key, on Jira Cloud and Jira Data Center alike (a project's `name` in
`listProjects`); Data Center still reads the project by its numeric id.

Warnings also dedup on `scope` and `cause`, so failures of two scopes stay two warnings.

### `selector` — a selection that no longer exists

A `linearProjects` id absent from a complete workspace Project list is reported with a `kind: 'not-found'`
warning whose `selector` is `{ kind: 'linearProject', value: id }`, after a fresh list confirms the miss.
The requested ids still reach the issue filter, so a missing Project does not suppress issues in the other
selected Projects. The same filter is retained if the list cannot be read completely. Archived Projects are
omitted by the upstream Project list, as in Linear's default paginated API responses.

`listIssueTrackerIssuesPage` reports an `org` or `project` that matches nothing the connection discovered as one
`kind: 'not-found'` warning carrying `selector: { kind: 'org' | 'project', value }` (`ProviderWarningSelector`),
`value` being the selector exactly as passed. The page is empty, not `fetchFailed`, with `hasMore: false` and no
cursor: the site or project was removed, renamed, or this connection can no longer see it, and a retry finds the
same. A project miss under a given `org` is `kind: 'project'`, since the org matched. It carries no `scope`.

It is reported only when discovery was complete. When listing the resources or their projects failed or was
truncated, a missing selection cannot be told apart from one the read did not reach, so the read reports that
failure as before, with no `selector` warning. A `not-found` without `selector` is a request that failed with a
404, 410 or 422; test `selector != null` to tell them apart. Discovery can be served from the connection's
discovery cache (see `scope` above), which predates a site or project created since, so a selection that matches
nothing is checked once more against this connection's lists as the provider holds them now before the read reports
it. That check reads the lists directly, sharing nothing with the cache: it joins no discovery read in flight and
stores nothing. The miss is reported only from it, never from cached lists, `forceSync: true` included, since a read
right after the caches are dropped can still join one started before. When it still matches nothing, the read
reports the miss. When it matches, the cache was stale: the connection's discovery caches are dropped, as `forceSync`
drops them, and the read is made once more over fresh lists, so the site or project created since reads as usual.
That read checks a miss the same way and is not made again: still finding the cache stale, it reports a failure with
a retry cursor. So a read makes at most two such checks and one more read. No verdict is kept: a read that keeps
selecting what is gone checks again each time, so that a selection recreated since is read on the next one. A check that cannot list the selection
completely reports a failure with a retry cursor rather than the miss. It also confirms the connection's credential with an account
lookup on a resource those lists name, made past any lookup in flight, before it reports the miss, since a rejected Jira
Data Center token can read as an account with no projects; when that lookup fails, the read reports the failure,
with a retry cursor, instead. An account whose discovery lists no resource at all has none to look the account up
on, and reports the miss on the lists alone.

A cached list can also still name a selected project deleted since. Jira refuses a search scoped to it ("The value
'…' does not exist for the field 'project'"); the project reads as empty, as any refused project does, and the
refusal drops that site's cached project list, so the next read lists it again and reports the miss when the project
is gone, or reads it under the new id it was recreated with. A paged read whose later windows are taken over the
shorter list can end before a match left on another site, which the next read then reaches. Jira Data Center lists a
project to an administrator who cannot browse it and refuses their search the same way, so such a project keeps
reading as empty, with no warning. Any other refusal of the project read
(401, 403, 5xx, a timeout) stays a failure with no `selector`. So does Jira Data Center's refusal when it names no
authenticated user: only a refusal whose `X-AUSERNAME` names a user other than `anonymous` proves the project gone.

Jira Data Center serves a token it rejects as the anonymous user rather than refusing it: its project list answers
`200 []` and a project search the same refusal a deleted project gets. Any response to a request sent with a
credential that names `anonymous` in `X-AUSERNAME`, in any casing, is therefore read as the credential's rejection on
every Jira Data Center read: an `auth` warning on a `fetchFailed` result (an issue page also keeps its cursor), never
an account with no projects, so a rejected token never reports a `selector`. A 401 already is that rejection, and
keeps its own error and body; a 429 or a 5xx keeps its own error too, since neither proves anything about the
credential.

### `cause` — why a sound credential was refused

A scoped `auth` warning can also say **why** the scope refused, so a consumer recommends the fix instead of a
reconnect. `ProviderWarning.cause` carries a closed `reason` to switch on (also exported as
`ProviderWarningCauseReason`), the provider's own `code` when it reports one, and a `remedyUrl` when this layer
can address the setting behind the refusal. `message` says the same in prose.

```ts
switch (warning.cause?.reason) {
	case 'oauth-app-not-allowed':
		// An admin enables the org's third-party OAuth policy at `remedyUrl`, or the user connects with a PAT.
		suggestAllowingOAuthApps(warning.scope, warning.cause.remedyUrl);
		break;
	case 'access-denied':
		suggestRequestingAccess(warning.scope);
		break;
	case 'conditional-access':
		suggestAskingTheTenantAdmin(warning.scope);
		break;
}
```

| `cause.reason`          | Means                                                                                    | Fixed by                                                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauth-app-not-allowed` | The organization does not let third-party OAuth apps in.                                 | An organization admin enabling **Third-party application access via OAuth** (Azure DevOps; off by default for new organizations), or a PAT, which the policy does not govern. |
| `access-denied`         | The account has no access to that organization or project (not a member, no permission). | Someone who administers it granting access.                                                                                                                                   |
| `conditional-access`    | A Microsoft Entra Conditional Access policy blocked the request (`VS403463`).            | The tenant admin exempting the request.                                                                                                                                       |

It is set **only on a scoped `auth` warning whose credential was confirmed** (see `scope` above), because until
then these refusals look exactly like a dead credential: Azure DevOps answers a third-party OAuth app its
organization disallows with the same bare `401` it gives an expired token. Azure DevOps and GitHub name causes
today, from answers captured against the live services. **Its absence proves nothing**: a refusal this layer cannot name
still carries the provider's own explanation, when it gave one, in `message`, e.g. an organization that only
allowlists global personal access tokens.

GitHub's `oauth-app-not-allowed` is an organization with **OAuth App access restrictions** that has not approved the
OAuth app the token belongs to. GitHub leaves that organization's private repositories out of every listing and search
without an error, and GraphQL answers a lookup of one exactly as it answers a missing repository, so the only read that
can report it is `resolveRepository`: a GitHub miss is confirmed over REST, which refuses such a repository with a
`403` that says why. The resolution is then `unauthorized` with the warning scoped to the repository
(`scope.repositoryId`), and `cause.remedyUrl` is the app's page in the user's authorized OAuth apps, where they ask the
organization to approve it. The restriction belongs to the organization, so one approval fixes every repository it
hid. A GitHub organization enforcing SAML SSO is not this path: GraphQL answers it `FORBIDDEN`, not `NOT_FOUND`, so
its repository resolves `undetermined`, as before. Neither the confirming read nor the credential check raises the
reauthentication prompt (`onReauthenticationRequired`): an organization's restriction is not fixed by
reauthenticating, and a credential the check refuses is reported by the resolution itself, as an unscoped `auth`
warning.

Two causes name a failure that isn't the credential's, so they come on a `kind: 'other'` warning instead, scoped or
not, and need no confirmed credential:

| `cause.reason`        | Means                                                                                                                                                                                                                   | Fixed by                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `unreachable`         | A transport failure (connection refused, DNS, timeout, TLS) or a `5xx` kept the provider from answering.                                                                                                                | A retry once the server is reachable again; reconnecting doesn't help.       |
| `unexpected-response` | The provider, or a gateway in front of it, answered with a 2xx whose JSON isn't the shape the read expects (a JSON error body, `{}`, `null`), e.g. on Jira Cloud's site list, Trello's boards or Linear's organization. | A retry once the provider answers properly again; reconnecting doesn't help. |

A page served instead of data keeps its own message, with no cause. `unexpected-response` is only named where the failed
read goes through core's provider error handling. Two kinds of failure still carry the error's text and no cause: a
scope that one of provider-apis' own fan-outs fails (GitLab issues or pull requests when core hands it several
repositories at once), and the current-user lookup a repository-scoped read makes
to filter by the user.

### `omission` — succeeded, but withheld results

`other` covers two facts with **opposite remedies**: a request that failed, and a request that succeeded while
part of the answer was withheld. `ProviderWarning.omission` is set only for the second, so a consumer can act
on it without parsing `message`:

```ts
if (warning.omission != null) {
	// The read SUCCEEDED — message it as incompleteness, not failure.
	// Whether anything would fetch the rest is a separate question; see `recovery` below.
	// Switch on the VALUE. `!== 'none'` is not "fetchable": `narrow-scope` is not.
	if (warning.omission.recovery === 'page-budget') offerLoadMore(warning.omission);
	else if (warning.omission.recovery === 'narrow-scope') suggestNarrowingTheScope(warning.omission);
}
```

`kind` stays `'other'` for these on purpose: it is the discriminant derived from a caught exception's type, and
adding a member would silently change what `'other'` means for every existing build.

**Its absence proves nothing.** It is never set on a failure — an exception or a structured scope failure —
where it would be a lie. But it is also absent whenever incompleteness was reported without naming what was
left out, so treat a bare `kind: 'other'` warning as unclassified rather than as a proven failure.

The line that matters is whether the request **succeeded**, not whether a tail was left unread. A drain that
stopped on its own accounting succeeded and is capped, so it carries the omission; a drain that was interrupted
mid-read left an unread tail too, but a retry may complete it — that one carries no omission and sets
`fetchFailed`.

`kind` says **why** results are missing:

| `omission.kind`         | What happened                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `provider-limit`        | The provider refuses to serve past a cap (GitHub search's 1,000, Trello's `cards_limit`).                                          |
| `recovery-budget`       | The internal partitioned recovery stopped before visiting every partition.                                                         |
| `pagination-incomplete` | Pages were left unread: an undrained sub-scope, a page budget, or a provider that advertised another page without a usable cursor. |

#### `recovery` — what, if anything, would fetch the rest

**`kind` does not answer that**, and `pagination-incomplete` is why: a drain that stopped at a page budget and
a provider that gave no usable cursor are the same kind, but only the first can be fetched. Gate a "load more"
affordance on `recovery`, never on `kind`:

| `omission.recovery` | Means                                                                                    | What a consumer does                                                       |
| ------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `none`              | Nothing you can call returns the missing items.                                          | Say the results are capped. Do not offer to fetch more.                    |
| `page-budget`       | Re-run the same read with a higher `maxPages` (sweep options).                           | Offer it — but note it re-reads from the start, so make it user-initiated. |
| `narrow-scope`      | A smaller server-side scope can avoid the backstop; no budget or retry reaches the rest. | Suggest narrowing the scope. Do **not** offer to fetch more.               |

`recovery` is **required** — unlike `limit`, `totalCount` and `scope`, it is never absent. An absent value
would be indistinguishable from `none` while actually meaning "this producer didn't say", which is the
ambiguity `omission` exists to remove.

It is also **conservative**: it names only what a producer can prove, so `none` means "not known to be
recoverable", not "proven unrecoverable". Only a sweep that spent its own page budget reports `page-budget`, and
only a broad Jira project query that provably stopped at its own page backstop reports `narrow-scope`.
Already-scoped Jira reads and Linear reads use `none` when they emit an omission because changing the public
scope cannot make those provider requests narrower. Other caps and exhausted budgets also use `none`; a stalled
cursor or failed page may instead be a failure with no omission. A `scope` does not change that. It attributes where results were
withheld, and the SDK reports the same scoped shape both for a scope it merely sampled and for one whose
cursor stalled, so re-reading it is not something this layer can promise.

`limit`, `totalCount` and `scope` are forwarded only when reported; **most omissions carry none of the three**,
so render correctly without them. Two traps: `totalCount` is `number | undefined` and never `null` (the SDK's
`null` is normalized to absent at the boundary), and `limit` on `recovery-budget` is a **request** budget — do
not show it to a user as a number of results.

Warnings dedup on their structure, `omission` included, so two omissions that differ only in kind, recovery or
scope stay two warnings even if their messages ever converge.

| Flag                    | Says                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetchFailed`           | `items` is incomplete because a scope failed, or because a flat hierarchy read was truncated. Distinguishes this from a genuine empty result. |
| `page.truncated`        | The read completed but couldn't confirm it had everything (provider cap, `maxPages` backstop, or a missing continuation).                     |
| `page.allPages`         | Sweeps only: `true` iff every page of every target drained cleanly.                                                                           |
| `failedProviderIds`     | Sweeps/broadens: providers whose requested scopes produced no usable result.                                                                  |
| `incompleteProviderIds` | Sweeps/broadens: providers with a usable result plus a failed, partial, or truncated sibling scope.                                           |
| `failedTargets`         | Sweeps only: the targets (provider, `connectionId`, `domain`) that produced no usable result. Authoritative when a provider has several.      |
| `incompleteTargets`     | Sweeps only: the targets that returned a slice with a gap. Never also in `failedTargets`.                                                     |

An omission pairs with `page.truncated: true` — results are missing — and typically with `fetchFailed: false`,
since nothing failed. But the flags are **per result** and `omission` is **per warning**, so the two can differ
on a fan-out: a sweep where provider A was capped and provider B failed outright reports `fetchFailed: true`
while A's omission stays true for A. Read `omission` on the warning that carries it — its `providerId`,
`domain` and `connectionId` say who it is about — rather than inferring it from the aggregate.

What is guaranteed is the narrower thing: a warning never claims its own read succeeded when it didn't. A drain
that dies mid-read publishes its unread tail with no omission, even if an earlier page had already reported
one.

`resolveRepository` reports through `resolution.status` instead: `resolved` · `not-found` · `unauthorized` ·
`unsupported-provider` · `invalid-remote-url` · `host-mismatch` · `undetermined`. A `resolved` identity
carries the provider's **canonical** owner/name plus `renamed: true` when the local remote is stale (on Azure DevOps,
when the repository or its project is named differently from where it was read). Owner and name are compared as one
path, because the remote and the provider split a GitLab nested group differently. GitLab's lookup doesn't follow a
renamed or moved path, so a stale GitLab remote is `not-found` rather than `renamed`.
It also carries `isFork` and `parent` (the repository a fork was made from, on the same host; `project` only on Azure
DevOps) for GitHub, GitHub Enterprise, Bitbucket Cloud, Bitbucket Data Center, Azure DevOps and gitlab.com, where a
nested group is part of the owner (`group/subgroup`). Self-managed GitLab reports neither, because the field that names
the parent needs GitLab 17.10 and an older server rejects the whole query. Only `isFork: false` means "not a fork": an
identity with no `parent` and no `isFork` is a provider that didn't say, and `isFork: true` with no `parent` is a fork
whose parent the provider didn't name (for example, one the token can't see).

## 7. Filters are all-or-nothing

`filters` (`PullRequestFilter` / `IssueFilter`) narrows repo-scoped reads and account-wide PR/issue reads to
the current user's relationship with the item. A set containing even **one** filter the provider can't
express is **refused whole** —
empty `items` + warning + `fetchFailed` — because falling through unfiltered would return _every_ PR
instead of the user's.

So intersect against the capability table first:

```ts
const supported = manager.getSupportedFilters(providerId); // static, no connection needed
const capability = repos.length === 0 ? supported.pullRequestsAccountWide : supported.pullRequests;
const filters = wanted.filter(f => capability.includes(f));
```

- `pullRequests` — the repo-scoped PR read.
- `pullRequestsAccountWide` — the account-wide PR capability. Always reported, empty at worst. Usually
  the narrower of the two, but **not** a subset of `pullRequests`: `Reviewed` (GitHub `reviewed-by:@me`) is
  account-wide only, because the repo-scoped read has no reviewed-by axis to constrain. So pick the field by
  the read you are about to issue rather than intersecting the two.
- `pullRequestSearch` — the filtered PR search (`searchPullRequestsPage`, and `countPullRequests` over the same
  criteria). Always present; empty `relationships` means the provider has no such search. It declares the exact
  `relationships` and `states`, plus `text`, `updatedAfter`, `createdAfter`, `includeArchived`, `draft`,
  `repositoryScope`, `organizationScope`, and `sorts` — the ordering vocabulary, as `field:direction` keys. A key
  not in `sorts` refuses the whole read, exactly like an inexpressible filter; `updated:desc` is always in it when
  the search exists at all, so omitting `criteria.sort` never refuses. `changedSince` says whether
  `criteria.changedSince` and the `openCount` it returns are supported (GitHub/GHE only; see §5).
- `issues` — the **repo-scoped** git-host read, **and** the issue-tracker read
  (`listIssueTrackerIssuesPage` validates against this field).
- `issuesAccountWide` — the account-wide git-host read only. Usually narrower (GitLab can express
  `Assignee` and `Author`, but not `Mention`), and empty for issue trackers.
- `issueSearch` — the **filtered issue search** (`searchIssuesPage`, and `countIssues` where the count probe is supported).
  A third, wider surface: not bound to the user at all, so it takes relationships the other two
  can't name. Reported as per-criterion flags rather than a list, and **always present** — a provider with no
  filtered issue search reports empty `relationships` and all-false flags, which is the signal to hide the
  surface rather than individual chips.
- `issueStates` — whether the issue-tracker reads take a `state` other than open (`'closed'`, `'all'`). True for
  Jira, Jira Data Center and Linear, which narrow server-side on every page of their drains, and for Asana, whose
  only state is completion (an open read leaves completed tasks out server-side; a closed one is filtered from every
  task, so its pages can come back short); false for Trello,
  which can only read open cards and refuses the other two (warning + `fetchFailed`). An omitted `state` reads
  open issues on every tracker.

It's a _capability_ table, not a recommendation: passing fewer filters than listed is fine.

PR filter composition depends on the read:

- **Repo-scoped** members are combined as provider query constraints (normally an intersection). To build
  `Author ∪ Assignee ∪ ReviewRequested`, issue one paged read per facet and union the results.
- **Account-wide** members are an exact OR union. The facade fans out or post-filters provider-native
  relationship slices as required, preserving one composite cursor where the provider pages. A sweep target's
  `filters` overrides the sweep-level set, which lets a cross-provider caller request each provider's exact
  supported subset without leaking provider query syntax.

On the account-wide issue read, `filters` **replaces** the provider's own definition of "my issues"
(GitHub authored ∪ assigned ∪ mentioned; Azure assigned ∪ authored; GitLab assigned-to-me), so
`[Assignee]` means `assignee:@me` wherever it's expressible. `includeAllAssignees`
does the opposite (drops the user scope); passing both on that account-wide read is refused as contradictory.

`searchIssuesPage`'s `criteria.relationships` follows the same all-or-nothing rule and the same OR semantics
(one provider query per member, unioned and deduped), with two additions that are **not** about the user:
`any-assignee` (assigned to anyone) and `unassigned` (assigned to nobody). They partition the scope between
them, so requesting both is refused. Note that "all visible issues" is the **omitted** relationship set, not
`any-assignee` — which excludes unassigned issues.

`ReviewRequested` and `Reviewed` are different questions: the first is a request still waiting on you, the
second is a PR you have already reviewed (so it is waiting on the author). A "needs my review" surface wants
both, as separate reads. The review row itself rides along only where the full projection does — the
filtered search, or a sweep with `includeReviews` — not from `Reviewed` on its own.

On Azure DevOps (+ Server), `ReviewRequested` and `Assignee` also find open pull requests whose reviewer is a group the
user is a member of: a team (which is how a branch policy usually requires a review), a security group such as
`[project]\Contributors`, a group reached through another, or a group of another project. Azure's reviewer filter only
matches the identity it names, so these reads ask once per organization (collection) for every group the user is in
(`_apis/identities` with expanded membership, then `_apis/identitybatch` per 100 groups; this needs the Identity read
scope, `vso.identity`, which the connection declares), keep that set for five minutes, and read each project's open
pull requests once without a reviewer filter. A pull request is kept when it names the user, or names one of the user's
groups and the user didn't write it: a group asked to review the user's own pull request isn't asking the user. A
group's request carries `isMyGroup: true` on its `reviewRequests` (or `latestReviews`) entry, while a request to the
user by name does not.

Closed and merged pull requests are every pull request a project ever had, so they are still read through Azure's
filter for the user: a group's request is only followed while the pull request is open. The cost of an open read is the
same number of pull request requests as before (one read of each project's open pull requests in place of the filtered
one), plus the group read when the kept set has expired. When the groups can't be read, the reads keep what names the
user and report the organization (collection) as a scoped failure: the account-wide read with a warning and
`fetchFailed`, the Server filtered search with a warning and `page.truncated`, and its count as uncounted.

`includeReviewRequested` is a legacy account-wide breadth option used only when no explicit `filters` are
supplied. It remains useful for Bitbucket Cloud, where the reviewer slice requires an expensive
O(workspaces × repos) fan-out; prefer `filters: [ReviewRequested]` when an exact relationship is required.

Aggregate account-wide PR reads use a lightweight list shape. Stable list fields, body, and branch refs are
preserved; optional enrichments such as reviews, checks, and stats may be absent.

`includeReviews: true` on an account-wide **sweep** opts back into the full projection (review decision,
review requests, and `latestReviews` — each with the `commitOid` it was submitted against, so a consumer can
tell a review still at the tip from one the PR has moved past). GitHub/GHE only: no other provider's
account-wide read has a projection switch, so those targets return their native shape and the option is a
breadth request rather than a guarantee — it never refuses. It costs a heavier GraphQL selection, so the read
drops to the reduced 30-node page and pages for the rest; budget `maxPages` accordingly. That cost is per
**sweep**, not per relationship: every state × relationship facet uses the heavy selection and each facet is
its own request per page, and the selection dominates the smaller page. So ask for it on a narrow sweep — the
relationships that need the review, typically `Reviewed` (plus `ReviewRequested` when the reviewed commit of a
pending request matters) — and read the rest as a separate lightweight sweep.

It does not change WHICH pull requests come back: every GitHub account-wide read takes the same route
regardless of the option (the Launchpad ignored-repository and included/ignored-organization qualifiers apply
either way), so the option is purely projection plus its page cost. What it does scale with is the relationship
count, since one document holds every facet: five relationships × four states is 20 full-projection selections.

`listPullRequestsPage` has no projection switch. Scoped to `repos` it goes through the provider's repo-scoped
read, which on GitHub selects `latestReviews` but drops dismissed reviews (see [Field presence](#field-presence));
account-wide (no `repos`) it is always the lite shape and no option opts it back in. `commitOid` is absent from
both: only the full projection populates it.

The paginated read that does carry the full projection is `searchPullRequestsPage` with
`criteria.relationships` on GitHub/GHE (Bitbucket Data Center also exposes the search, with its native row shape):
its results always include the review projection with `commitOid`, it honors `itemsPerPage` up to its page budget,
and one threaded cursor page is one upstream request (two after a gateway timeout) — every relationship × state facet
travels in the same query,
unlike the account-wide read, which spends one request per facet per page. So a surface that pages
incrementally should ask the search read for `Reviewed` (and `ReviewRequested` as its own read) rather than
reach for `includeReviews`, which only exists on the all-at-once sweep.

## 8. Provider capability matrix

Derived from the provider models and `providersMetadata`. ✓ supported · ✗ reported unsupported
(warning + `fetchFailed`) · — not applicable. Self-managed variants inherit their cloud family's hooks unless a
footnote says otherwise.

| Surface                      | GitHub / GHE | GitLab / self-hosted | Bitbucket | Bitbucket DC | Azure DevOps (+ Server) | Jira (+ DC) | Linear | Trello | Asana |
| ---------------------------- | :----------: | :------------------: | :-------: | :----------: | :---------------------: | :---------: | :----: | :----: | :---: |
| `listOrgs`                   |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      ✓      |   ✓    |   ✓    |   ✓   |
| `listProjects`               |      —       |          —           |     —     |      —       |            ✓            |      ✓      |   ✓    |   ✓    |   ✓   |
| `listLinearProjects`         |      —       |          —           |     —     |      —       |            —            |      —      |   ✓    |   —    |   —   |
| `listRepos` (`org`)          |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      ✗      |   ✗    |   ✗    |   ✗   |
| `listRepos` (account-wide)   |      ✓       |          ✓           |     ✗     |      ✓       |            ✗            |      ✗      |   ✗    |   ✗    |   ✗   |
| PRs, repo-scoped             |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      ✗      |   ✗    |   ✗    |   ✗   |
| PRs, account-wide            |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      ✗      |   ✗    |   ✗    |   ✗   |
| PR `states` account-wide     |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      —      |   —    |   —    |   —   |
| `searchPullRequestsPage`     |      ✓       |          ✗           |     ✗     |      ✓       |           ✗²            |      ✗      |   ✗    |   ✗    |   ✗   |
| `countPullRequests`          |      ✓       |          ✗           |     ✗     |      ✓       |           ✗²            |      ✗      |   ✗    |   ✗    |   ✗   |
| Issues, repo-scoped          |      ✓       |          ✓           |     ✗     |      ✗       |            ✓            |      —      |   —    |   —    |   —   |
| Issues, account-wide         |      ✓       |          ✓           |     ✗     |      ✗       |            ✓            |      —      |   —    |   —    |   —   |
| `searchIssuesPage`           |      ✓       |          ✗           |     ✗     |      ✗       |           ✗²            |      ✓      |   ✓    |   ✗    |   ✓   |
| `countIssues`                |      ✓       |          ✗           |     ✗     |      ✗       |           ✗²            |      ✗      |   ✗    |   ✗    |   ✗   |
| `getIssuesBatch`             |      ✓       |          ✓           |     ✗     |      ✗       |            ✓            |      ✓      |   ✓    |   ✗    |   ✗   |
| `getPullRequestsBatch`       |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      ✗      |   ✗    |   ✗    |   ✗   |
| `getPullRequestsForBranches` |      ✓       |          ✓           |     ✓     |      ✓¹      |           ✓¹            |      ✗      |   ✗    |   ✗    |   ✗   |
| `getPullRequestCheckLogs`    |      ✓       |          ✗           |     ✗     |      ✗       |            ✗            |      ✗      |   ✗    |   ✗    |   ✗   |
| `getPullRequestActivity`     |      ✓       |          ✗           |     ✗     |      ✗       |            ✗            |      ✗      |   ✗    |   ✗    |   ✗   |
| `getPullRequestsForCommits`  |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      ✗      |   ✗    |   ✗    |   ✗   |
| Issues by `org`/`project`    |      ✗       |          ✗           |     ✗     |      ✗       |            ✓            |      ✓      |   ✓    |   ✓    |   ✓   |
| `listIssueTrackerIssuesPage` |      —       |          —           |     —     |      —       |            —            |      ✓      |   ✓    |   ✓    |   ✓   |
| `broadenIssues`              |      ✓       |          ✓           |     ✗     |      ✗       |            ✓            |      ✗      |   ✗    |   ✗    |   ✗   |
| `resolveRepository`          |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      ✗      |   ✗    |   ✗    |   ✗   |
| `getCurrentAccount`          |      ✓       |          ✓           |     ✓     |      ✓       |            ✓            |      ✓      |   ✓    |   ✓    |   ✓   |

Bitbucket Data Center exposes its projects through `listOrgs`: both `id` and `name` are the project key.
Pass that key as `org` to `listRepos` to select a project, or omit `org` to enumerate all accessible repositories,
including personal repositories. It has no additional project tier, so `listProjects` is not applicable.
Project discovery drains up to 20 pages and reports `fetchFailed` with warnings if incomplete. Repository
discovery returns one page with an opaque continuation cursor; reuse it with the same connection and `org`.
Both reads deduplicate results across pages and retain the configured installation URL, including its context path.
A link the server returns is kept only when it names that entry on the configured installation; otherwise the web and
HTTPS links are rebuilt from the configured URL and an SSH link, whose host and port cannot be derived, is omitted.

Jira Data Center inherits Jira Cloud's row. `getCurrentAccount` reads the immutable user key from the selected
connection's full installation URL. For reads addressed by host, `domain` selects the instance and
every read below is scoped to that one connection; a paged read that omits it gets the primary configured host,
while `getIssuesBatch` refuses instead (see §4). `listOrgs` returns exactly one resource — the
instance itself, synthesized from the configured host rather than fetched — and its projects carry the project key
as `key` (the numeric id when the server reports none), which is what `listProjects` publishes as `name` and what
`project` selects; reads address the project by id regardless. Project autolinks use the real key, skipping
projects whose key fell back to the numeric id. Dashed commit references (`PROJ-12`) and underscored branch
references (`PROJ_12`) both point to `<configured instance URL>/browse/PROJ-12`, retaining any context path.

`getAutolinkReferences({ providerId, connectionId?, domain?, forceSync? })` supports Jira Cloud and Data Center.
It returns a `RefSet` tuple containing provider metadata and references for that one connection, or `undefined`
when the target cannot be resolved or discovery failed or was incomplete. Each call awaits uncached discovery
with one resolved session; callers own coalescing and caching. `forceSync: true` refreshes the session and
retires discovery started before or during that refresh. Refreshing a secondary connection does not change the
primary session. Empty references mean complete discovery found no projects with links. Internal decoration
readers retain their separate tolerant cache. Match references in the host with `getAutolinks` or `getBranchAutolinks` from
`git/utils/autolink.utils.js`; references may hold compiled regexes and are not a wire format. Match separate
references independently if distinct projects sharing an issue number must both be retained, since
`getAutolinks` keys its result by the numeric suffix.

`getAutolinks(message, refsets, { maxResults })` stops static-reference materialization when the result map
reaches the requested number of distinct entries, including entries inserted by dynamic callbacks. Omit the
option for existing unlimited behavior; zero returns no results. A limited call resets its cached regex so
subsequent calls still start at the beginning. Dynamic parse callbacks run to completion and can exceed the
requested count; this option cannot limit work inside them. Jira references from this facade are static. Consumers can request
one result beyond their display budget to detect overflow, then yield between reference batches to bound
work across large catalogs.

¹ Branches in the base repository only: a target whose `headOwner` names another owner is refused, since Bitbucket DC
finds a branch's pull requests only through the repository the branch lives in, and an Azure DevOps fork shares its
organization.

² Refused by Azure DevOps (cloud) only: Azure DevOps Server serves the filtered searches and their counts.

Repo-scoped PR filters: GitHub/GHE `Author, Assignee, ReviewRequested, Mention` · GitLab `Author, Assignee,
ReviewRequested` · Bitbucket + Bitbucket DC `Author, ReviewRequested` · Azure `Author, Assignee,
ReviewRequested`.
Account-wide PR filters: GitHub/GHE `Author, Assignee, ReviewRequested, Reviewed, Mention` · GitLab
`Author, Assignee, ReviewRequested` · Bitbucket + Bitbucket DC `Author, ReviewRequested` · Azure
`Author, Assignee, ReviewRequested`. `Reviewed` is the one member that is account-wide only — no provider
exposes a reviewed-by axis on the repo-scoped read, so it is absent from the repo-scoped list above.
PR **search** capabilities (`getSupportedFilters().pullRequestSearch`): GitHub/GHE express relationships
`Author, Assignee, ReviewRequested, Reviewed, Mention`, states `open, closed, merged, all`, `text`, `updatedAfter`,
`createdAfter`, `includeArchived`, `draft`, repository/organization scopes, and sorts
`updated:desc|asc, created:desc|asc`. Bitbucket Data Center expresses relationships `Author, ReviewRequested,
Reviewed`, states `open, closed, merged, all`, `text` (title or description), `includeArchived`, `draft`, the
repository scope, and sorts `updated:desc|asc` — no assignee or mention (its pull requests have neither), no date
filters, no `created` order, and no organization scope, since it has no project-wide pull-request list. Azure DevOps
Server expresses relationships `Author, Assignee, ReviewRequested` (the last two both read Azure's reviewers, since
it has no separate assignee), the same four states, `text` (title or description), `updatedAfter`, `createdAfter`,
`draft`, repository/organization scopes and `updated:desc|asc, created:desc|asc`; not `Reviewed`, `Mention` or
`includeArchived`. Every other provider — including Azure DevOps Services — declares empty lists and false flags,
so the read is refused rather than returning a page that did not
apply a requested criterion or scope. `updatedAfter` /
`createdAfter` are ISO `YYYY-MM-DD` and are the most effective narrowing on a large scope — the way to bound a broad
closed-PR read, rather than capping page iterations. `draft` is tri-state: `true` returns only drafts, `false` only
ready-for-review PRs, and omitting it places no constraint — so a consumer sending `draft: false` must not treat it
as "unset". The sort vocabulary is narrower than the issue search's on purpose: a merged page can only be re-ordered
by a field a normalized pull request carries, and GitHub PRs have neither a priority nor a relevance that ranks
stably under the result ceiling.
Issue filters: GitHub/GHE + Azure + Jira `Author, Assignee, Mention` · GitLab `Author, Assignee` ·
Linear + Trello + Asana `Assignee` · Bitbucket family none. With no filter, Linear's user-scoped tracker read is the viewer's
assigned issues plus the GitHub-synced issues the viewer created (a GitHub issue attachment, and `syncedWith` not
`[]`), since Linear's GitHub Issues sync gives the copy of a GitHub issue its author (when linked) as creator but no
assignee; `Assignee` by name reads the assigned issues only.
Account-wide issue filters: GitHub/GHE `Author, Assignee, Mention` · Azure `Author, Assignee` · GitLab
`Assignee, Author` · everything else none.
Issue **search** criteria (`getSupportedFilters().issueSearch`): GitHub/GHE express all of them —
relationships `authored, assigned, mentioned, any-assignee, unassigned`, plus `text`, `labels`, `milestone`,
`updatedAfter`, `createdAfter`, `withoutLinkedPullRequest`, `state`. Azure DevOps Server expresses relationships
`authored, assigned, any-assignee, unassigned`, `text` (a title substring), `labels` (whole tags), `updatedAfter`,
`createdAfter` and `state`, and sorts `updated`, `created`, `closed`, `comments` and `title` in both directions —
not `mentioned` (`@RecentMentions` only reaches back 30 days), `milestone` or `withoutLinkedPullRequest`, and not
`priority`/`resolved`, whose process-template fields an on-premises collection may not define. Jira Cloud and Data Center support
`text`, `state` and the `assigned` relationship, with `created`, `updated`, `resolved`, `priority`, `dueDate` and
`title` sorts in both directions. Every other provider
declares none, so the read is refused there rather than serving a list that was never narrowed. GitLab and Azure
DevOps Services could express most of it, so the gap is unimplemented rather than impossible.

> `supportedCloudIntegrationDescriptors.supports` (in `constants.ts`) describes what GitLens _advertises in
> its connect UI_, including enrichment-only capabilities. It is **not** the read-capability answer — use
> `getSupportedFilters` and this matrix.

## 9. Per-provider behavior worth designing around

### Tracker issue state

`IssueShape.state` remains the normalized `'opened' | 'closed'` value used by existing consumers. Tracker issues also
carry the provider's own workflow state in the optional `providerState` field; it is display data and is not added to
`IssueOrPullRequest`, because pull requests' normalized `'opened' | 'closed' | 'merged'` state is complete.

The field mirrors what `provider-apis` provides, except for Azure DevOps' `category` (below). `name` is the
provider's untranslated display name, `color` is omitted when the provider returns `null`, and `category` is only
present where the provider supplies it:

| Provider     | `name`              | `color` | `category`                               |
| ------------ | ------------------- | ------- | ---------------------------------------- |
| Jira Cloud   | Status name         | Yes     | Yes, from the stable status-category key |
| Jira DC      | Status name         | Yes     | Yes, from the stable status-category key |
| Linear       | Workflow state name | Yes     | Yes, mapped from the Linear state type   |
| Trello       | Card list name      | No      | No                                       |
| Asana        | Section name        | No      | `DONE` once the task is completed        |
| Azure DevOps | Work-item state     | No      | Yes, from the work item type's states    |
| GitHub       | `open` / `closed`   | No      | No                                       |
| GitLab       | `opened` / `closed` | No      | No                                       |

For Jira, every read maps the category from the status category's `key` (`new`, `indeterminate`, `done`), which Jira
does not localize, never from its translated `name`, so a Spanish `Listo` closes an issue and `Por hacer` doesn't.
Jira's fourth category, "No Category" (`undefined`), and an unknown key read as `TO_DO`: an issue in one is open, as
the open-state JQL (`statusCategory != Done`) lists it. Jira never reports `closedDate`, so `closed` is decided by the
category alone.

`category` is `TO_DO`, `IN_PROGRESS`, `DONE` or `CANCELED`. `CANCELED` is abandoned work (canceled, duplicate,
removed): it closes an issue as `DONE` does, and stays its own value so a consumer can tell the two outcomes apart.
Linear reports its canceled and duplicate states as `CANCELED`.

Azure DevOps reports a state in its `Removed` category as `CANCELED`, `Completed` and `Resolved` as `DONE`,
`InProgress` as `IN_PROGRESS` and `Proposed` as `TO_DO`. No work item read carries the category, so every one (by id,
the cheap etag check and the project list, on Azure DevOps Server too) classifies its rows from their type's states
(`GET …/_apis/wit/workItemTypes/{type}/states`, with a version selected from the installation's REST resource metadata;
Services and Server 2020 use `6.0-preview.1`), keyed on the raw `System.State`, and caches each read for five minutes per host, project, type and
credential. The category, never the name, decides: a state named `Canceled` in the `Completed` category is `DONE`, and
a state its type doesn't list has no category. When a states read fails, a project list keeps its rows (the failed
type's without a category) and reports the project as a partial collection with a failure scoped to it; a read by id
and the cheap etag check fail instead. List selection uses the same metadata before pagination, matching both
work item type and state name. A closed read includes Removed, Completed and Resolved categories even without closed
or resolved dates. Failed workflows fall back to dates with partial metadata; failures are cached for 30 seconds
before retrying. List, identity and native presentation reads share one cache, including workflow expiry and HTTP
proxy invalidation.

TFS 2018 uses its advertised REST versions and collection-level work item routes. A work item must report the
requested project, so a collection-level read cannot answer for another project's coordinate. If the type's states
omit categories, core supplements them from the project's `backlogconfiguration.workItemTypeMappedStates`, using
only explicit type/state pairs. Unmapped states, including Removed on some processes, remain unknown; neither
state names, colors nor absence from the backlog imply a category. A point or etag read of such a state fails.
Project lists retain mapped row categories and report incomplete workflows as partial collections; selection for
an incomplete workflow retains the SDK's date fallback. Exact state-filtered searches and counts refuse incomplete
workflow metadata. `criteria.state: 'all'` skips that selection requirement, although search hydration still fails
if a returned row's state has no category. Legacy identity strings remain opaque values, never inferred GUIDs.

`listIssuesPage` accepts `state: 'open' | 'closed' | 'all'` for Azure DevOps Services and Server, on repository,
project and account-wide reads. Omitted means open only. `getSupportedFilters(providerId).issueStates` declares this
capability. Other git hosts retain their open-only list default and refuse non-open state requests on this facade.

A known Azure workflow category determines normalized `state` and `closed`, with `CANCELED` closing like `DONE`.
A historical closed date remains available as data but does not close an issue whose category is now open.
Identity and list reads fall back to the closed date only when the category is unknown. Legacy workflows that
needed backlog mappings instead refuse point reads and cheap etag checks for an absent or uncategorized current
state, even when all returned states received mappings. Other providers keep their existing derivation.

### Sprints and iterations

`IssueShape.iterations` carries the sprints or iteration an issue belongs to. It is additive and optional, and an
absent value means **this read could not report one**, not that the issue has no sprint — coverage varies per read,
not just per provider:

| Provider     | Read                              | `iterations`                                    |
| ------------ | --------------------------------- | ----------------------------------------------- |
| Jira         | Project-scoped issue reads        | Yes, every sprint the issue belongs to          |
| Jira         | Point, account-wide, issue-by-key | No — none of those field lists requests sprints |
| Azure DevOps | Direct and SDK-backed reads       | Yes, one iteration                              |
| Others       | —                                 | No                                              |

Jira's sprint field is a per-instance custom field that `provider-apis` resolves by its display name, so a site that
renames or localizes it reports no sprints even on the reads that ask for it.

The metadata each provider supplies differs, and nothing is invented to even it out. Jira reports `isActive` and the
sprint dates; Azure reports only a path, so its iterations carry `id` and `name` alone. An absent `isActive`
therefore means **unknown**, not inactive — don't filter iterations out with it.

`id` is a sprint id on Jira and the verbatim iteration path on Azure, so it is only meaningful within one provider's
project — don't correlate on it across providers, and don't persist it: Azure rewrites the path when an iteration
node is renamed or re-parented. Both Azure routes produce the identical `id` for the same work item, because the
direct read mirrors `provider-apis`' own normalization.

### Issue body format

`IssueShape.body` is not normalized to one markup language. Jira descriptions come from REST v2 as wiki markup,
while GitHub, GitLab, and Linear descriptions are Markdown. Jira issues therefore set
`bodyFormat: 'jira-wiki'`; an omitted `bodyFormat` means consumers should preserve the existing behavior and treat
`body` as Markdown. The `'markdown'` value is reserved for providers that need to make that format explicit.

Two exceptions carry HTML with `bodyFormat` omitted: Azure DevOps work items and Bitbucket Cloud issues
(`content.html`). Their `bodyFormat` is left unset rather than changed, so check the provider before treating either
as Markdown.

An Azure DevOps work item's body is its first rich text field with content: `System.Description`, then the built-in
description fields (`Microsoft.VSTS.TCM.ReproSteps`, `Microsoft.VSTS.Common.AcceptanceCriteria`,
`Microsoft.VSTS.CMMI.Symptom`), then additional HTML fields declared by the organization's field catalog, custom fields
first. Every read uses provider-apis' shared selector. `bodyField` names the selected field
(`{ id: 'Microsoft.VSTS.TCM.ReproSteps', name: 'Repro Steps' }`) so a host can label the body; it is absent when no body
is available and for other providers. The catalog is read only when no built-in field describes the work item, and
kept for an hour per organization, credential and client (provider-apis keeps its own for list rows). An unavailable
or malformed catalog leaves the body to the built-in fields rather than failing the work item; the caller's
cancellation still propagates.
An empty Description is preserved when no field has visible content. Direct reads share a catalog cache scoped to
the installation, collection, credential and authentication mode, cleared on HTTP proxy changes.

Rendering and conversion remain consumer concerns. In particular, the Jira body is neither ADF nor converted to
Markdown by this package.

- **GitHub / GHE** — cursor-only everywhere. The filtered PR search aliases each requested relationship × state
  facet into one GraphQL request per page, dedupes facet overlap, and sorts the page most-recently-updated-first.
  With no relationships it searches every PR in the required repo/org scope. The
  account-wide issue read is three searches (`author:@me`, `assignee:@me`, `mentions:@me`) behind one composite
  cursor; the filtered account-wide `listPullRequestsPage` read is one search per state × relationship facet
  behind a composite cursor that resumes only active facets. Each search caps
  at GitHub's own 1,000-result ceiling, surfaced as `page.truncated` — and on the filtered searches additionally
  as an omission carrying the total match count (§5.1).
  `includeAllAssignees` is refused on the **account-wide** issue read: it becomes `assignee:*`, which needs a
  scope to mean anything (unscoped it matches millions of issues across all of GitHub) and that read has none
  to offer. Any scope works, though — one repository, several, or an org — so "assigned to anyone over these
  repos" is `searchIssuesPage` with `relationships: ['any-assignee']`.
- **GitLab / self-hosted** — numbered per-repo cursors for repo-scoped reads. Account-wide PR state selection
  is forwarded to each relationship query. Account-wide issues can independently narrow to assignee or author;
  the unfiltered read unions both.
- **Bitbucket Cloud** — no issues at all on this surface (tracker deprecated; use Jira). No account-wide
  repo walk (list per workspace). The account-wide PR read drains every workspace and returns **one
  aggregate page** (no cross-workspace cursor), so `itemsPerPage` doesn't apply. The review-requested slice
  is opt-in via `includeReviewRequested: true`, because it costs an O(workspaces × repos) fan-out.
- **Bitbucket Data Center** — projects are the org tier; repositories can be listed by project or account-wide.
  Discovery follows exact `nextPageStart` offsets, with cursors bound to the connection and scope. It has no
  issues. Pull-request reads use the SDK's 1-based page numbers, carried inside their own opaque cursors.
  The filtered PR search reads each requested repository × relationship as its own request (a relationship
  without repositories reads the user's dashboard; `Reviewed` there is two requests, the reviewer and the
  participant lists, because the dashboard only filters by review status together with a role), follows each
  facet's own `nextPageStart`, and binds its
  cursor to the connection, the configured installation URL and the query. Every criterion is re-checked on the
  rows returned, so a server that ignores one (`draft` before 8.18) narrows instead of widening. A repository that
  fails becomes a scoped warning with `fetchFailed` while the others still answer, and is retried once, at the
  page it missed, on the next page; if the retry fails too it is dropped and reported on every later page, so one
  that never answers can't hold `hasMore` open. A 401, or a 403 on the dashboard, is the credential and fails the
  read; a 403 on one repository is that repository refusing the token, reported for it alone. Several states
  (and `closed`, which is `DECLINED` plus `SUPERSEDED`) are read as every state and filtered, rather than costing
  a request each.
- **Azure DevOps** — org + project scoped. Repo-scoped reads accept one org per call. Account-wide reads
  drain every project of every org and return one aggregate page; a failed project becomes a scoped warning
  while its siblings survive. Only Azure can narrow an account-wide issue read by `org`/`project`.
  `resolveRepository` needs a project in the remote URL; a repository named after its project is also served without
  it (`{collection}/_git/{repo}`, the clone URL TFS 2018 reports), which reads as that project. Azure DevOps Server uses the trusted connection's
  `baseUrl`, including its installation path. A repository's virtual directory must match that path and is
  applied once; a connection addressed at the host root takes the repository's own virtual directory. An address
  that also names a collection (`https://server/tfs/DefaultCollection`) reads that collection without repeating it:
  discovery reports it as the one collection visible there, since Azure only lists collections at the server level,
  and another collection's repositories need an address without the collection. Installation paths match case-insensitively, as IIS serves them. An SSH remote
  that names no virtual directory is read against the whole address, since it can't tell a virtual directory from
  another collection named there. Behind a virtual directory the project-less form, `{vdir}/{collection}/_git/{repo}`,
  is equally a full path whose collection is `{vdir}` and project `{collection}`. When the connection's address is that
  virtual directory (or its parent, for an address naming the collection), the integration settles it against the
  collections discovery reports, over HTTPS and SSH alike, reading it as the project-less form only when the segment
  before `_git` is a listed collection and the one before it isn't; any other path reads as parsed, without discovery.
  When the collections can't be read the path is read as parsed, and a read that finds nothing then fails rather than
  answer, so the miss isn't cached.
  A repository scope a consumer passes (`repos` on the repo-scoped, search and count reads, and the `owner`/`project`/`repo`
  of the batch and branch reads) is settled against the same collections when it splits the path as the remote parser
  does: collection `{vdir}` and project `{collection}`, with the connection addressed at `{vdir}` (or at
  `{vdir}/{collection}`). The repository name is required for it, since it names the project. A scope that names its
  collection and project is read as given. So is one whose collections can't be read, and a batch or branch read that
  then finds nothing for it fails that target rather than report it absent. A pull request or issue list that finds
  nothing for it keeps the other scopes' items but reports that scope in a warning and marks the page incomplete.

  Azure DevOps Server also has the filtered searches and their counts, with the collection applied exactly once
  whichever way the address is written. Scope names are encoded as URL segments (collections, projects,
  repositories) or escaped as WIQL string literals (a repository's project in the work-item query), never spliced
  into a qualifier syntax, so names with spaces or quotes are accepted there.
  - **Work items** (`searchIssuesPage` / `countIssues`) run ONE WIQL query per page over ONE collection, with every
    relationship OR-ed in it, so an item matching two relationships is one row and the count is the exact size of
    the same match set. `org` names the collection; without it the repositories' collection is used, and without
    either the only collection the account can see. A search across several collections is refused (pass `org`),
    as is one whose repositories name a project the collection doesn't have. Repositories bound the query by
    their project, since work items belong to projects. The page reads the first 20,000 matches (Azure's documented
    query result limit), bounded with `$top`; past that it is `truncated` with a `provider-limit` omission carrying
    `limit` and `sort` but no `totalCount`, and the count reports `exceedsProviderLimit: true` with no `count` rather
    than the limit. Verified against Azure DevOps Server 2020 with 20,014 matches. A server that refuses the match set
    even with `$top` (`VS402337`) fails the page (warning + `fetchFailed`, "narrow the search"), since no bounded query
    could serve that order's first window; its count still reports `exceedsProviderLimit`.
    A pagination pages through the ids its first page queried, kept while it keeps reading (5 minutes after the last
    page, 30 at most, among the 50 most recently read paginations); every first page queries its own, so a pagination of the same query started later never
    replaces it. A continuation whose snapshot is gone is refused (warning + `fetchFailed`) rather than resumed
    against a fresh query, where an item moved by the `updated` order could be skipped. Restart without the cursor.
    A cursor is bound to its query and refused under another one. `page` without a cursor walks from page 1 against
    a fresh query. Requests negotiate REST versions from the installation's resource metadata, including TFS 2018.
    Exact state-filtered searches and counts require complete workflow categories; `state: 'all'` skips that
    selection requirement, but every hydrated row in a legacy workflow that needed backlog mappings still needs an
    authoritative category.
  - **Pull requests** (`searchPullRequestsPage` / `countPullRequests`) drain every facet — each repository, or each
    project of the `org` (every visible project when only relationships bound the search), times each
    relationship — reading up to 1,000 pull requests per facet, then apply text, draft and dates, union by repository
    identity (so pull request #1 in two projects stays two rows) and order the result. A pagination pages through
    the drain its own first page read while it keeps reading (5 minutes after the last page, 30 at most, among the 50
    most recently read paginations), from a
    keyset cursor; a later first page of the same query drains anew without replacing it. A continuation whose drain
    is gone, or handed to another connection, is refused like an expired work-item snapshot, since a re-drain could
    move a pull request whose close date changed past the position already served. The count reuses the drain a
    first page of the same query read within the last minute, and drains afresh otherwise, so a polled count stays
    live. A facet that exceeds the drain bound makes the result `truncated` with no total, and its count `undefined`.
    Dates that aren't `YYYY-MM-DD` are refused before anything is read, and in a count only for their own scope. A facet whose
    read fails fails the whole search rather than serving a union with a hole in its order. Text matches the title
    or the first 400 characters of the description (all a pull request list returns), and `updatedAfter` compares
    Azure's close date (or creation date while open), since Azure reports no last-activity date. `itemsPerPage`
    is per page here, not per facet. A repository name of `.` or `..` is refused rather than resolved as a path.

- **Jira (Cloud + Data Center) / Linear / Trello / Asana** — `listIssueTrackerIssuesPage` pages by **project**: `itemsPerPage` counts projects (default
  20), each drained in full. Passing none of `page`/`cursor`/`itemsPerPage` aggregates every matched project
  in one page. A single project exceeding its internal drain backstop shows up as `page.truncated`. On Jira it gets a
  warning of its own, naming it in its message and its `omission.scope`, published even when another project failed
  (when a request of the read failed, the omission is retracted as on every read, and only the message names it);
  Linear, Trello and Asana report one warning for the page, only when nothing failed.
  A Jira issue `@gitkraken/provider-apis` can't read is dropped from its page and reported instead: its siblings are
  served, with `fetchFailed`, an `unreadable-items` warning scoped to its project and naming its key, and
  `page.truncated` (never `narrow-scope`); a project that dropped one is not retried.
  Trello's issue `id` is the card's `idShort` — unique per board only, so correlate across boards by
  `nodeId`. For Trello, boards are both the resource and the project, so `listOrgs` and `listProjects`
  return the same set; Linear's resource is the organization and its projects are teams. Asana's resources are the
  workspaces and its projects their unarchived projects; an Asana task's `id` is its gid, unique across Asana.
  Asana's task list takes a project or an assignee but not both, so a user-scoped Asana read reads the viewer's tasks
  once per workspace and splits them into its projects: a task in no project, or only in a project outside the read,
  is not in it. provider-apis reports only the first project Asana lists for a task, so a task in several projects is
  listed under that one alone, and is missing from the read when that project isn't in it (archived, beyond
  discovery, or not selected), even if another of its projects is. When that read can't finish, each project is
  drained and filtered to the viewer instead, which lists such a task under every requested project it is in, and a
  project busy enough to reach its backstop is `page.truncated` with no narrower scope to retry.
  Linear's own Projects (Linear's `Project` entity, which can span teams) are a separate read, `listLinearProjects`:
  drained across Linear's pages up to 2,000, cached per connection for five minutes or until `forceSync`, and
  reported `fetchFailed` with a warning when the drain could not finish. Pass their `id`s as
  `listIssueTrackerIssuesPage`'s `linearProjects` to narrow a Linear read to issues in any of them, server-side.
  It narrows each team's read rather than replacing the team window, so it combines with `org`/`project`,
  `includeAllAssignees`, `state` and `sort`, and a team's backstop counts only the issues in those Projects. Every
  other tracker refuses it (warning + `fetchFailed`), as it does an empty id. A cursor records the Projects it was
  minted under and is refused under others, as it is under another `state`.
  Thread the returned cursor verbatim: it can combine the next untouched project window with discovery/project
  retries, preserve a caller's aggregate-all mode, and suppress projects already emitted before discovery
  recovered. `hasMore` reports only untouched forward progress. A cursor can therefore remain with
  `hasMore: false`; reusing it is an explicit manual retry of failed work, not a normal paging loop. It tracks
  projects by resource and id, so a project whose key is renamed between pages is neither read again nor dropped.
  A resource discovery (Jira Cloud sites, the Linear organization, Trello boards) that answers with no data and no
  error is incomplete, not an empty account: the page is `page.truncated` with a retry cursor and a "completeness
  could not be confirmed" warning, and `listOrgs` / `listProjects` report the provider `fetchFailed`. A discovery
  answering `[]` means no resources, and an unconnected tracker reads as empty.
  `org` and `project` select by identifier. Linear and Trello match any of a resource's or project's id, name or key.
  Jira (Cloud and Data Center) matches only the canonical key, and Asana only the gid, so a removed selection matches
  nothing instead of resolving to another resource that carries the old value as a name or id. A selector that matches
  nothing returns an empty page with a `selector` warning (see `selector` above). For Jira, `org` is the site's id
  (`listOrgs`' `id`, or `listProjects`' `orgId`), never its label, and `project` is the project key, which is
  `listProjects`' `name` for Jira. For Asana, pass the workspace or project gid, never its display name.
  `listProjects({ org })` itself still matches any identifier, since it only lists what a caller can then select.

Self-managed descriptors keep `domain` as the normalized host and expose the configured installation address
in `baseUrl`. Provider requests use the selected connection's address, including during account discovery.
HTTPS repository resolution requires the configured host, web port, and installation path; the installation
prefix is removed before parsing the repository identity. Without a `connectionId`, the connection whose
installation path is the longest prefix of the remote resolves it (the primary on a tie); a remote under an
installation that an unpinned read can't reach through its own session resolves as `host-mismatch` rather
than through another installation's session. SSH resolution uses the configured web address and
port, since the SSH endpoint can use a different port and omit the web installation path. If several configured
web authorities share an SSH hostname, select one with `connectionId` or a trusted `domain`.

**`broadenIssues` vs `searchIssuesPage`.** `broadenIssues` now reads each org through the org-scoped
filtered search where the provider declares one (GitHub/GHE, Azure DevOps Server), so it no longer discovers
repositories first and no longer routes through the SDK read's recovery walk — one request per page, per org. A
provider with no filtered search (Azure DevOps Services, GitLab) still takes the repository drain, since refusing
the org would be worse. It remains the read for "fan out across these orgs, whatever repos they turn out to contain", with
per-provider attribution (`broadenedProviderIds` / `failedProviderIds` / `incompleteProviderIds`) that the
single-provider search doesn't produce; reach for `searchIssuesPage` when you want ONE scope with an order
you control.

If you do migrate: broaden means **all visible** — it drops the assignee constraint entirely, so unassigned
issues are included. The equivalent is therefore an **omitted** `relationships`, **not**
`['any-assignee']` — `assignee:*` means "has some assignee" and would silently exclude every unassigned issue.

The same warning holds for `IssueShape.id` generally: it's the provider's **display** number/key (rendered
as `#{id}`, used for branch names). `nodeId` is the stable provider-native id, but its uniqueness scope is
provider-specific (Azure work-item ids are organization-scoped). For cross-scope correlation, key by
provider/domain plus repository or project identity and `nodeId`; `url` is also unique for the provider reads
that require one.

A Linear row also carries `syncedWith`: the GitHub issues Linear's two-way GitHub Issues sync keeps it in sync
with, so a host reading both providers can show the pair once. Each link's `id` is the GitHub issue's database id
(its REST `id`), which a GitHub row doesn't carry (its `nodeId` is the GraphQL node ID), so match a GitHub row on
`owner`/`repo`/`number`, comparing `owner` and `repo` case-insensitively as GitHub does. A link carries no
coordinates when Linear reports it without them or failed to resolve that link's details. Linear's link names no host
and Linear also syncs with GitHub Enterprise Cloud, so the same coordinates on two hosts can't be told apart from the
row alone. `[]` means synced with nothing; an absent field means unknown, not unsynced.

## 10. Token-scoped reads (`lite.js`)

For a consumer that already holds a provider token and wants one stateless read — no storage, no session
lifecycle, no OAuth:

```ts
import { createTokenScopedGitHostIntegration } from '@gitkraken/core-gitlens/plus/integrations/lite.js';

const api = createTokenScopedGitHostIntegration(
	GitCloudHostIntegrationId.GitHub,
	{ accessToken: token },
	{ fetch: fetch },
);
const metadata = await api.getRepositoryMetadata('gitkraken', 'vscode-gitlens');
```

Supports `getRepositoryMetadata` + `getDefaultBranch` for GitHub/GHE, GitLab/self-hosted, Bitbucket Cloud,
and Azure DevOps (+ Server). **Not** Bitbucket Data Center. A self-managed id requires `token.domain`
(it throws otherwise, rather than building a malformed base URL). Azure encodes the repo as
`"{project}/_git/{repoName}"`; a repository named after its project and addressed without the project is
`"{repoName}/_git/{repoName}"`.

## 11. Checklist for a new consumer

1. Start from `buildRuntime()` in the consumer fixture; implement `storage` for real. Add
   `cache.getCurrentAccount` when the manager is long-lived or provider identity reads are frequent.
2. Pick an auth strategy (§2) and verify `getConfigured()` reflects your connections.
3. Thread `connectionId` through every read if you support multiple accounts per provider.
4. Persist the **opaque `cursor`**, not just a page number (§5).
5. Branch on specific `warning.kind` values (`unsupported` means hide the feature, not retry), handle `other` conservatively, and gate caching on
   `fetchFailed` / `page.allPages` (§6).
6. Intersect repo-scoped and account-wide `filters` against their distinct `getSupportedFilters` fields (§7).
7. Treat "unsupported" as a first-class outcome per provider (§8) — don't render it as an error.
8. `dispose()` the manager with the owning scope.

## 12. Development and publication prerequisite

The current `core` branch depends on the provider fixes used by this facade: GitLab author filtering and PR
state forwarding, GitHub search-completeness metadata, Bitbucket Data Center page normalization, and
self-managed Azure project-scoped repository lookup. During coordinated development, a local
`provider-apis` worktree/link may temporarily supply those fixes; that link is a test setup, not a publishable
dependency contract.

Before publication, replace any local link with the released `@gitkraken/provider-apis` version containing
the verified fixes and regenerate the workspace catalog/lockfile. Do not publish or bump
`@gitkraken/core-gitlens` until that dependency is released and the Kepler migration has been verified end to
end against the packed artifact.
