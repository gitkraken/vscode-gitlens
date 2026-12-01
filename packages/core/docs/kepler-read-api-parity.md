# Kepler read-API parity

Authoritative decision record for the read-API parity gaps tracked in
[#5435](https://github.com/gitkraken/vscode-gitlens/issues/5435) (follow-up to #5430), so Kepler
([gitkraken/kepler#1325](https://github.com/gitkraken/kepler/issues/1325), epic
[#1322](https://github.com/gitkraken/kepler/issues/1322)) can migrate its provider reads off the `gk` CLI
onto `@gitkraken/core-gitlens` with a clear contract.

The baseline provider-side prerequisites landed in `@gitkraken/provider-apis` **0.50.0** (GKDEV-3535,
GKDEV-3536, GKDEV-3537, GKDEV-3538). The current `core` branch additionally requires the unreleased
provider changes described in [`integrations.md` §12](./integrations.md#12-development-and-publication-prerequisite).

Verdict legend: **first-class** (honored) · **best-effort** (honored where the provider exposes it cheaply,
otherwise `undefined`) · **n/a** (provider has no such concept).

For how to actually consume the resulting facade — runtime wiring, the paging/warning contracts, and the
per-provider capability matrix — see [`integrations.md`](./integrations.md). This
document stays the decision record for the parity gaps themselves.

## 1. Per-connection reads

`getMyIssuesForRepos` / `getMyPullRequestsForRepos` accept an optional trailing `connectionId` and read with
that connection's token (mirroring the `connectionId` added to the session-based `searchMy*` reads in #5430).
Omitting it preserves the provider's primary-connection behavior. The `providersApi` token path
(`TokenOptInfo` → `getProviderToken` → `getSession`) resolves the requested connection's cloud session; an
unresolvable or locally-disconnected connection degrades to "no results" without calling the provider.

## 2. Pagination

`PagedResult.paging` now carries `page` / `pageSize` / `nextPage` / `totalPages` / `totalCount` alongside the
existing `cursor` / `more`. Reads accept `page` / `pageSize`.

| Provider         | Paging   | `hasMore`   | `currentPage` / `totalPages` / `totalCount` | `pageSize` honored  |
| ---------------- | -------- | ----------- | ------------------------------------------- | ------------------- |
| GitHub           | cursor   | first-class | `undefined` (cursor)                        | yes (`maxPageSize`) |
| GitLab           | cursor   | first-class | `undefined` (cursor)                        | yes (`first`)       |
| Jira             | cursor   | first-class | `undefined` (cursor)                        | yes (`maxResults`)  |
| Bitbucket        | numbered | first-class | first-class                                 | yes                 |
| Bitbucket Server | numbered | first-class | first-class                                 | yes                 |
| Azure DevOps     | numbered | first-class | first-class                                 | yes                 |

**Kepler mapping:** cursor providers can't report a page number; consume `hasMore` for "next page exists" and
carry the opaque `cursor` forward. For numbered providers, `currentPage` + `totalPages`/`totalCount` map
directly to Kepler's `{ currentPage, itemsPerPage }`.

**Multi-repo caveat:** the repo-mode providers (GitLab, Bitbucket, Bitbucket Server, Azure) fan a
`getMy*ForRepos` call out across repos and aggregate the results under a single composite cursor. There the
numbered metadata (`currentPage`/`totalPages`/`totalCount`) is not aggregated — pagination continues via
that composite cursor plus `hasMore`. An explicit `page` applies only to the first request per repo; on
continuation the per-repo cursor takes over (it is not clobbered). The numbered metadata is surfaced on the
direct single-call read path.

## 3. PR state selector (open / closed / merged)

`getMyPullRequestsForRepos` and `searchMyPullRequests` accept a `PullRequestStateFilter`
(`open`|`closed`|`merged`|`all`); issue reads accept an `IssueStateFilter` (`open`|`closed`|`all`). Omitted =
open-only (unchanged). All providers honor it (providers that can't express an arbitrary combination in one
query filter the normalized results).

| Provider         | Paginated (`getMy*ForRepos`) | Search (`searchMyPullRequests`)                                          |
| ---------------- | ---------------------------- | ------------------------------------------------------------------------ |
| GitHub           | first-class (SDK `states`)   | first-class (search query `is:open`/`is:closed is:unmerged`/`is:merged`) |
| GitLab           | first-class                  | first-class (SDK `states`)                                               |
| Bitbucket        | first-class                  | first-class (BBQL state clause + authored `states`)                      |
| Bitbucket Server | first-class                  | first-class (SDK `states`)                                               |
| Azure DevOps     | first-class                  | first-class (SDK `states`)                                               |
| Jira (issues)    | first-class                  | n/a (Jira has no PRs)                                                    |

## 4. Assignee / reviewer filters

- **`includeAllAssignees` (issues):** `getMyIssuesForRepos` option; when `true` it drops the current-user
  assignee constraint (returns all-assignee issues). First-class for all issue providers (it is an omission).
- **Reviewer inclusion (PRs):** the `ReviewRequested` filter routes to the field each provider reads.

| Provider         | Reviewer filter                                      | Keyed by   |
| ---------------- | ---------------------------------------------------- | ---------- |
| GitHub           | `reviewRequestedLogin`                               | login      |
| GitLab           | `reviewRequestedLogin` (multi-assignee also honored) | login      |
| Bitbucket        | `reviewerId`                                         | account id |
| Bitbucket Server | `reviewerLogin`                                      | login      |
| Azure DevOps     | `reviewerId`                                         | account id |

**Caveat:** the reviewer key differs (login vs account id); `getMyPullRequestsForRepos` picks the right one
per provider from the resolved current user, so callers don't special-case it.

## 5. Clone URLs + fork / cross-repository

`PullRequestRef` carries optional `cloneHttps` / `cloneSsh` / `isFork`; `PullRequest.refs.isCrossRepository`
is always present.

| Provider         | Clone URLs                  | `isCrossRepository` | `isFork`                   |
| ---------------- | --------------------------- | ------------------- | -------------------------- |
| GitHub           | first-class                 | first-class         | best-effort                |
| GitLab           | first-class                 | first-class         | `undefined`                |
| Bitbucket        | first-class                 | first-class         | `undefined`                |
| Bitbucket Server | first-class                 | first-class         | `undefined`                |
| Azure DevOps     | per read path (see caveats) | first-class         | best-effort (`forkSource`) |

**Caveats:** Azure reports clone URLs differently per read path. The SDK-backed reads carry both fields, but
only with an opt-in extra lookup; `getMyPullRequestsForRepos` requests `includeRemoteInfo` for Azure
automatically. The direct reads (`getPullRequest*`, linked issue/PR) carry `cloneHttps` on both refs with no
extra request, taken from the provider's own `remoteUrl`, and never carry `cloneSsh` — Azure's SSH URL
answers on a different host than the API base, so the URL trust boundary cannot vouch for it. Where clone
URLs are unavailable the fields are `undefined`; reconstruct from the repository `webUrl`. Prefer
`isCrossRepository` (always present) over `isFork` (best-effort, provider-dependent).

## 6. Org / project scoping

`ProviderScope { org?, project?, resourceId?, repos? }` is a single normalized scope. `resolveProviderScope`
dispatches on the provider's `PagingMode` to the provider-appropriate inputs (project inputs for
Azure-issues/Jira; repo inputs for the rest). The underlying `ProviderReposInput` / `PagingMode` are
unchanged.

**Caveat:** Azure DevOps is scoped within a single organization; multi-org scoping remains unsupported (the
existing single-org guard stands).

## 7. Filtered issue search + count probe

Gap raised by [kepler#1745](https://github.com/gitkraken/kepler/issues/1745) Part 2 (the "All visible" issue
explorer). Kepler needed three things no existing read provided, and the reason is one asymmetry: the PR side
had a free-text, repo-scoped, relationship-optional search primitive (`searchPullRequests` /
`searchMyPullRequestsPage`) and the issue side had none. Every issue read was either bound to `@me` or routed
through `getIssuesForRepos`, which is the 128-request `recoverOverLimitSearch` path — the source of the
reported 116 s / 88 omissions.

**`searchIssuesPage`** (`IssueShape`, one request per page) is the issue counterpart. Structured
`IssueSearchCriteria` rather than a raw query string: a raw string is exactly why `searchPullRequests` is
GitHub-only in practice and why its capability is undeclarable, and Kepler has to render filter chips and hide
the unsupported ones, which needs a typed model plus `getSupportedFilters().issueSearch`.

**`countIssues`** answers "how many match" with zero issues transferred, which is what makes the cost dialog
and the live count label affordable. Verified against the live GitHub API: 30 aliased counts cost **1**
rate-limit point.

Decisions worth recording, because each closes off a plausible-looking alternative:

- **A separate method, not `countOnly` on the read.** Transferring zero issues is the whole value; a flag
  would return a `ProviderPagedResult` whose `items`, `cursor` and `hasMore` are all meaningless.
- **A sibling read, not a mode of `listIssuesPage`.** That read is already two divergent branches around a
  contract where `filters` replaces the provider's definition of "my issues"; `any-assignee` / `unassigned`
  aren't "my issues" at all. Same reasoning as `broaden.ts` / `sweeps.ts` being separate files.
- **`sort:updated` is a contract, not an option.** Kepler's cap policy ("the 1.000 most recent") is only
  correct under a guaranteed order; an option invites picking relevance order and then truncating to an
  arbitrary subset.
- **The result ceiling is an omission, not a failure.** `fetchFailed` absent, `recovery: 'none'`, and
  `omission.totalCount` populated — which is the number in Kepler's "This will fetch ~19.240 issues". The
  `ProviderWarningOmission.totalCount` field already existed and was documented as "Only GitHub's search cap
  does today"; it simply had never been populated on this path, because `searchMyIssues` computed
  `issueCount > 1000` into a boolean and discarded the number.
- **Scope is mandatory, and `any-assignee` / `unassigned` do not count as one.** They describe the issue, not
  the caller (measured: unscoped `no:assignee` is tens of millions of results).

**Corrected along the way:** the source claimed GitHub honors `assignee:*` only for a single repository, which
was the standing argument for refusing a multi-repo "assigned to anyone" read. Measured
(`is:issue is:open archived:false`): kepler 111 + vscode-gitlens 133 = **244** for both repos together, and
`org:gitkraken` 315. Any scope works; only the unscoped form is meaningless (6.7 M), which is what the guards
actually refuse.

**Provider coverage:** GitHub/GHE, and Azure DevOps Server through one collection-scoped WIQL query (#5876; see
[`integrations.md` §9](./integrations.md#9-per-provider-behavior-worth-designing-around) for what it declares).
GitLab and Azure DevOps Services declare no `issueSearch` capability, so the read is refused there rather than
serving an unnarrowed list — unimplemented, not impossible: GitLab maps to `search` / `updated_after` / `labels` /
`milestone` with one relationship per REST call (its `assignee_username` + `author_username` compose with AND, so
relationships must stay separate drains).

**`countPullRequests`** is the PR twin, closing the asymmetry the audit flagged: the PR side had
`searchPullRequestsPage` but no count probe, so an explicit "search everywhere" on PRs ran blind while the same
action on issues showed a number. It reuses GitHub's `issueCount`-on-a-zero-node `search` — the same primitive
`countIssues` uses — over `PullRequestSearchCriteria`, with the same `key`-echo, per-scope isolation, and
one-relationship-per-scope rules. The one PR-specific decision: a scope's `states` are counted as independent
searches, so the reported count is the **largest** of them (the total `searchPullRequestsPage` itself surfaces
via `Math.max` over facets), not their sum, and `exceedsProviderLimit` compares that max against the per-search
ceiling. GitHub/GHE, Bitbucket Data Center and Azure DevOps Server, matching `searchPullRequestsPage`. Bitbucket
Data Center counts by reading, so it reports the exact union (a floor with `lowerBound` past its first page) and
accepts several relationships in one scope; Azure's count is the union of the states from the same facet drain its
search pages through, or `undefined` past the drain bound.

**Since done:** `broadenIssues`' inner per-org read WAS swapped onto the filtered search (#5804). Only that
inner read changed — the fan-out keeps its own result type, per-org cursor bundle and per-provider
attribution — and its "all visible" breadth maps to an OMITTED relationship set, not to `any-assignee`,
which excludes unassigned issues. A provider that declares no filtered search keeps the repository drain.
See the note in `reads/broaden.ts` and
[`integrations.md` §9](./integrations.md#9-per-provider-behavior-worth-designing-around).

**Batch issue resolution (#5802, #5810).** `getIssuesBatch` resolves N issues by identity in one call, for the
identity question a search cannot answer: "which issue does this branch name reference". It uses the point read
rather than a search, so there is no result ceiling and no ordering — and an absent slot is a PROVEN absence
rather than "not found within a page budget", which is what lets a consumer CACHE a miss. A target that failed —
its whole request, or just that target, e.g. in an org enforcing SAML SSO the token isn't authorized for — is not
returned at all, so the two stay distinguishable; caching a failure as an absence is the bug that distinction
prevents.

A target takes the form its provider addresses an issue by. GitHub/GHE take `(owner, repo, number)` coordinates,
aliased up to 25 per request. A tracker issue is addressed by `(resourceId, ABC-123)` — no owner, no repo, and an
identifier that is not a number — so Jira (Cloud and Data Center) and Linear take
`{ key, resourceId, resourceUrl?, identifier }` targets, each answered by the single-issue read the tracker already
implements. That replaces a scoped page-walk over `listIssueTrackerIssuesPage`, which cannot prove absence without
draining the whole scope, where a miss is the common outcome. A key asked of several resources is one call with one
target per resource. `resourceId` is trusted, so the read performs no resource discovery; Jira Cloud also requires
`resourceUrl`, because the issue response's `self` is an API endpoint rather than a browser link. Trello refuses:
its single-issue read can fall back to a capped board scan for a numeric identifier, where a "not found" cannot be
told from a card beyond the cap. Bitbucket and Bitbucket DC, which have no issues, refuse too.

GitLab and Azure DevOps take the same coordinates as GitHub, plus `project` on Azure DevOps, whose work items belong to
the project rather than to a repository, so `repo` is ignored there. They cost one request per target and replace a
scoped page-walk over `listIssuesPage`, which could not prove absence either. Neither host's existing single-issue
read could, so each has a strict one. A GitLab miss costs a second request, because provider-apis reports a reply
carrying only GraphQL errors the same way as a missing issue. An Azure DevOps miss is trusted only on Azure's own
not-found body: `WorkItemUnauthorizedAccessException` (TF401232, "does not exist, or you do not have permissions to
read it", so absent means not visible to this connection) or `ProjectDoesNotExistWithNameException`. An HTML 404, a
410 or any other failure fails the target. Rows match the repository-scoped `listIssuesPage` rows, except that an
Azure DevOps row has no `project`.

A self-hosted Jira (Data Center, #5872) is served by the same tracker targets once the call carries the host:
`getIssuesBatch` takes the `domain` its paged siblings take, and a target's `resourceId` is the host itself (the
instance's single resource; a call with any target naming another host than the read resolves to is refused whole).
It does NOT fall back to the primary connection the way the paged reads do — a self-managed tracker requires a
`domain` or a `connectionId` with a configured host and the call is refused otherwise — because its proven absence
is cacheable and two self-hosted instances routinely issue the same keys, so an answer from whichever host is
primary would be cached under a key naming a different instance. The branch-association resolver
(`getIssueFromGitConfigEntityIdentifier`) follows the same rule from the other side: its resolver receives the
identifier's `domain`, and a Jira Data Center identifier without one is dropped rather than resolved.

**Batch pull request resolution.** `getPullRequestsBatch` is the identity read for pull requests: N
`(owner, repo, number)` coordinates, plus `project` on Azure DevOps, in any state. Before it the facade had only
list, search, count and sweep reads for pull requests, so a consumer found one by scanning its repository's most
recently updated pull requests per state and matching the URL — and an older merged pull request could be neither
found nor proven gone. Same absence/failure contract as `getIssuesBatch`. It serves every git host, Bitbucket and
Bitbucket DC included: GitHub/GHE alias up to 25 point reads into one document, while GitLab, Bitbucket, Bitbucket
DC and Azure DevOps have no batch form and cost one request per target. A GitLab miss costs a second request, because
provider-apis' GitLab read reports a reply that carries only GraphQL errors the same way as a missing merge
request, so its `null` alone does not prove absence; an Azure DevOps miss is trusted only when Azure's own error
body names the pull request, repository or project as not found, not on any other 404 or a 410. Rows take the
list reads' conversion on every host but Bitbucket Cloud, which has no single pull request read in provider-apis
and so answers from GitLens' own REST read instead, missing `commentsCount` and the clone URLs. On
GitLab, a miss the confirming read then contradicts fails the target rather than answering with the confirming
read's own, differently-identified row. The read is uncached and does not go through
`IntegrationCacheProvider.getPullRequest`, whose key carries no connection, so the consumer's cache is the only
one holding the answer.

**Change detection.** Kepler refreshes the pull requests and issues on screen every few minutes, and most refreshes
find nothing changed, yet each re-read the full GitHub projection (2.6–3.7 s for ~50 pull requests). Both batch
reads now hand back an opaque `etag` on every fully read row; a target that sends it back is first checked
cheaply, and comes back `{ key, unchanged: true, etag }` when it still matches, so only what moved is read in full.
One call still answers everything — known and new targets mix freely — and core alone defines "changed". The cheap
check exists on GitHub/GHE, GitLab, Azure DevOps (self-managed too for both), Bitbucket Cloud, Jira Cloud and Linear; every other host reads in full and etags the row. `etagIncludes` (any of
`'mergeable'`, `'reviewDecision'`, `'checks'`) widens the etag to those inputs, which GitHub changes without moving
`updatedAt`; each costs its own fields in the cheap check, the review decision most. A cheap
check that fails never answers `unchanged`: it falls through to the full read, or, on an auth, rate-limit or
connection failure, drops its targets as a failed read does. See
[`integrations.md` §4](./integrations.md#4-the-reads).

**Pull requests by branch.** `getPullRequestsForBranches` answers "which pull requests have this branch as their
head, in this repository" with no relationship to the user. Before it, Kepler correlated a local branch by matching
the account-wide sweep, which holds only pull requests the user authored, is assigned or reviews — so a teammate's
pull request from the user's branch never correlated — and a cold card paid for that whole sweep before showing
anything. It matches on the head branch name in every state, so a merged pull request whose branch was deleted is
still found, and on the head repository, the base one or the `headOwner` fork, so a same-named branch in another
fork never correlates; a `headOwner` equal to the owner means the base repository, so Kepler can pass the owner of
the remote the branch was pushed to. Up to 10 per branch; an empty list without `truncated` is a proven none a
consumer can cache, and a failed target is dropped with `fetchFailed`. GitHub/GHE answer up to 25 distinct
repository-and-branch pairs per request, however many `headOwner`s ask each one (so a pair whose query fails drops
every target that names it), plus one REST request for each branch whose name more forks share than that request returned, so a fork's
`main` settles instead of reading `truncated` on every refresh. That REST request can't see a pull request from a
deleted fork, so on such a branch one the first request didn't return can be missing from a proven none; every other host costs one request per branch. GitLab and Azure DevOps resolve each match (typically
0–1 per branch) through `getPullRequestsBatch`'s own read, so a pull request's `url`, and so its identity, is the
same whichever read found it. Bitbucket DC and Azure DevOps serve base-repository branches only and refuse a
`headOwner` naming another owner.

**Current account resolution.** `getCurrentAccount` answers who a connection is signed in as, on
demand. Before it, Kepler learned the viewer's account only when its `IntegrationManagerCacheProvider`
`getCurrentAccount` hook fired during some other read, so "is this pull request mine" could stay unanswered until
something else resolved the account. The read goes through that same hook, so there is still one cache. `account`
is never absent without a warning. Jira Data Center looks up the user key at the selected connection's
full installation URL.

**Kepler-side follow-up:** `ProviderScopeFilter` carries a single `repo?: string` today and needs the criteria
set; the `provider-data` adapter then routes "All visible" to `searchIssuesPage` + `countIssues`.
