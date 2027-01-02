# Change Log

All notable changes to `@gitkraken/core-gitlens` will be documented in this file.

The format is based on [Keep a Changelog](http://keepachangelog.com/) and this project adheres to [Semantic Versioning](http://semver.org/).

## [Unreleased]

## [0.124.0] - 2027-01-02

### Added

- Support GitHub Enterprise Server Projects v2 memberships, Status and field edits for issues and pull requests on the selected installation ([#6862](https://github.com/gitkraken/vscode-gitlens/issues/6862))

## [0.123.0] - 2027-01-02

### Added

- Adds `labels` to GitHub and GitHub Enterprise pull requests on the full reads (search, account, batch, branch and repository-scoped reads) and a `labels` field-presence group, with no extra request per pull request ([#6859](https://github.com/gitkraken/vscode-gitlens/issues/6859))

## [0.122.0] - 2027-01-02

### Added

- Adds support for reading, attaching, detaching, reordering and reparenting sub-issues on GitHub Enterprise Server using the selected installation and account ([#6856](https://github.com/gitkraken/vscode-gitlens/issues/6856))

## [0.121.0] - 2027-01-02

### Added

- Adds support for listing and changing labels, assignees and milestones on GitHub Enterprise Server issues and pull requests using the selected installation and account ([#6853](https://github.com/gitkraken/vscode-gitlens/issues/6853))

## [0.120.0] - 2027-01-01

### Added

- Adds support for reading, creating, editing and deleting issue and pull request conversation comments on GitHub Enterprise Server using the selected installation and account ([#6848](https://github.com/gitkraken/vscode-gitlens/issues/6848))

## [0.119.0] - 2027-01-01

### Added

- Adds GitHub.com pull request conversation comments, personal reactions and conversation locks, with permission checks before each change and a fresh read to verify it ([#6845](https://github.com/gitkraken/vscode-gitlens/issues/6845))

## [0.118.1] - 2027-01-01

### Fixed

- Fixes GitHub.com pull request notifications that could no longer be marked as read or done after later activity on the pull request ([#6841](https://github.com/gitkraken/vscode-gitlens/issues/6841))

## [0.118.0] - 2027-01-01

### Added

- Adds personal GitHub.com pull request subscriptions and notification threads, with independent permission checks and verified single-thread read and done actions ([#6841](https://github.com/gitkraken/vscode-gitlens/issues/6841))

## [0.117.0] - 2027-01-01

### Added

- Adds GitHub.com pull request Projects v2 membership, Status and field reads and writes, with canonical pull request and project item checks before dispatch and independent verification afterward ([#6838](https://github.com/gitkraken/vscode-gitlens/issues/6838))

## [0.116.0] - 2026-12-31

### Added

- Adds GitHub.com pull request metadata reads and writes for human assignees, labels and milestones, with paginated repository choices, pinned selections and an independent read after each mutation ([#6834](https://github.com/gitkraken/vscode-gitlens/issues/6834))

## [0.115.0] - 2026-12-31

### Added

- Adds GitHub.com pull request auto-merge: an `autoMerge` capability on the write target that reports the scheduled request or how a merge could be scheduled, and `enable-auto-merge` and `disable-auto-merge` actions that pin the head, base and method, refuse pull requests GitHub could merge now and confirm the request from the receipt ([#6331](https://github.com/gitkraken/vscode-gitlens/issues/6331))

## [0.114.0] - 2026-12-31

### Added

- Adds a GitHub.com merge queue entry read and a dequeue action that verifies the returned entry against the one the caller approved ([#6829](https://github.com/gitkraken/vscode-gitlens/issues/6829))

## [0.113.0] - 2026-12-31

### Fixed

- Fixes GitHub.com pull request branch updates pinning the base commit of the pull request's last synchronization instead of the live tip of the base branch, and settles a lost retarget or branch update reply from a read of the pull request when that read confirms the change ([#6330](https://github.com/gitkraken/vscode-gitlens/issues/6330))

## [0.112.0] - 2026-12-31

### Added

- Adds GitHub.com pull request base retargeting and head branch updates with pinned refs and SHAs, a compare-based update capability, fork permission checks and a read-back that distinguishes an accepted update from a confirmed merge commit ([#6330](https://github.com/gitkraken/vscode-gitlens/issues/6330))

## [0.111.0] - 2026-12-31

### Added

- Adds GitHub.com issue clone previews with destination metadata choices and verifies the new issue and selected metadata after creation ([#6308](https://github.com/gitkraken/vscode-gitlens/issues/6308))

## [0.110.0] - 2026-12-30

### Added

- Adds GitHub.com issue artifact listing, version history, creation, updates and deletion ([#6307](https://github.com/gitkraken/vscode-gitlens/issues/6307))

## [0.109.0] - 2026-12-30

### Added

- Adds stable account and repository IDs to GitHub.com issue template discovery and an optional viewer check before creation ([#6306](https://github.com/gitkraken/vscode-gitlens/issues/6306))

## [0.108.0] - 2026-12-30

### Added

- Adds GitHub.com issue template discovery, links to web forms and reviewed Markdown defaults for issue creation ([#6306](https://github.com/gitkraken/vscode-gitlens/issues/6306))

## [0.107.0] - 2026-12-30

### Added

- Adds GitHub.com issue transfer eligibility, per-rule blockers, a verified transfer to another repository of the same owner that returns the issue's new canonical node, number and URL, and a resolver that follows the redirect GitHub keeps from a transferred issue's old address ([#6305](https://github.com/gitkraken/vscode-gitlens/issues/6305))

## [0.106.0] - 2026-12-29

### Added

- Adds GitHub.com issue comment moderation state, per-action permissions and verified minimize, unminimize, pin and unpin actions ([#6304](https://github.com/gitkraken/vscode-gitlens/issues/6304))

## [0.105.0] - 2026-12-28

### Added

- Adds GitHub.com issue conversation state and verified lock, unlock, pin and unpin actions for a selected account ([#6303](https://github.com/gitkraken/vscode-gitlens/issues/6303))

## [0.104.1] - 2026-12-27

### Fixed

- Fixes false conflicts when GitHub filters a personal issue notification one second away from its reported update time ([#6302](https://github.com/gitkraken/vscode-gitlens/issues/6302))
- Prevents false confirmation when GitHub returns incomplete or contradictory notification lists or the issue thread changes during verification ([#6302](https://github.com/gitkraken/vscode-gitlens/issues/6302))

## [0.104.0] - 2026-12-27

### Added

- Adds personal GitHub.com issue notifications to `IntegrationManager`. The selected account can list its issue threads and mark a single verified thread as read or done ([#6302](https://github.com/gitkraken/vscode-gitlens/issues/6302))

## [0.103.0] - 2026-12-27

### Added

- Adds the selected account's personal subscription to a GitHub.com issue, with its effective state, thread status and write capability, and verified changes to subscribed, unsubscribed or ignored to `IntegrationManager`. Changes require a connection with the `notifications` scope ([#6301](https://github.com/gitkraken/vscode-gitlens/issues/6301))

### Fixed

- Fixes GitHub.com issue operations rejecting with the raw storage error when the selected connection cannot be read from storage; they return `unknown` instead ([#6301](https://github.com/gitkraken/vscode-gitlens/issues/6301))

## [0.102.0] - 2026-12-26

### Added

- Adds paginated GitHub.com issue participants, timeline events and visible edit metadata for a selected account to `IntegrationManager` ([#6300](https://github.com/gitkraken/vscode-gitlens/issues/6300))

## [0.101.0] - 2026-12-26

### Added

- Adds GitHub.com issue and comment reaction counts, viewer participation and verified add and remove operations for a selected account to `IntegrationManager` ([#6299](https://github.com/gitkraken/vscode-gitlens/issues/6299))

## [0.100.0] - 2026-12-25

### Added

- Adds GitHub.com issue comment reads with the viewer's declared capabilities, and creation, editing and permanent deletion that verify the comment belongs to the pinned issue and read the result back, to `IntegrationManager` ([#6298](https://github.com/gitkraken/vscode-gitlens/issues/6298))

## [0.99.0] - 2026-12-25

### Added

- Adds GitHub.com issue Development branch reads, creation from a pinned commit and unlinking that preserves the Git branch to `IntegrationManager` ([#6297](https://github.com/gitkraken/vscode-gitlens/issues/6297))

## [0.98.0] - 2026-12-24

### Added

- Adds GitHub.com closing reference reads (the pull requests that close an issue and the issues a pull request closes, by manual or keyword-derived origin) and single manual link writes to `IntegrationManager` ([#6296](https://github.com/gitkraken/vscode-gitlens/issues/6296))

## [0.97.0] - 2026-12-23

### Added

- Adds GitHub.com issue dependency and related-issue reads and single-link writes to `IntegrationManager` ([#6295](https://github.com/gitkraken/vscode-gitlens/issues/6295))

## [0.96.0] - 2026-12-22

### Added

- Adds GitHub.com organization issue field discovery and targeted date and single-select updates to `IntegrationManager` ([#6293](https://github.com/gitkraken/vscode-gitlens/issues/6293))

## [0.95.0] - 2026-12-21

### Added

- Adds native GitHub.com issue status selection and verified duplicate links to `IntegrationManager` ([#6292](https://github.com/gitkraken/vscode-gitlens/issues/6292))

## [0.94.0] - 2026-12-21

### Added

- Adds discovery, editing and clearing of GitHub.com Projects v2 fields on repository issue items to `IntegrationManager` ([#6291](https://github.com/gitkraken/vscode-gitlens/issues/6291))

## [0.93.0] - 2026-12-21

### Added

- Adds GitHub.com Projects v2 Status discovery, selection and clearing for a repository issue's project item to `IntegrationManager` ([#6290](https://github.com/gitkraken/vscode-gitlens/issues/6290))

## [0.92.0] - 2026-12-21

### Added

- Adds GitHub.com Projects v2 membership management for repository issues to `IntegrationManager` ([#6289](https://github.com/gitkraken/vscode-gitlens/issues/6289))
  - Lists accessible projects by owner and distinguishes archived items from missing memberships.
  - Adds, removes, archives or restores one item and verifies the result with the selected account.

## [0.91.0] - 2026-12-21

### Added

- Adds GitHub.com issue type discovery, assignment and clearing to `IntegrationManager` ([#6288](https://github.com/gitkraken/vscode-gitlens/issues/6288))

## [0.90.0] - 2026-12-21

### Added

- Adds GitHub.com issue milestone management to `IntegrationManager` ([#6286](https://github.com/gitkraken/vscode-gitlens/issues/6286))
  - Lists repository milestones and returns the issue's current milestone on every page.
  - Assigns or clears a milestone with the selected account and confirms the result by reading the issue again.

## [0.89.0] - 2026-12-20

### Added

- Adds GitHub.com issue label management to `IntegrationManager` (plus/integrations, plus/git-github) ([#6285](https://github.com/gitkraken/vscode-gitlens/issues/6285))
  - `listGitHubIssueLabels` pages through repository labels. `resolveGitHubIssueLabels` returns the issue's current labels and checks selected label IDs for approval.
  - `writeGitHubIssueLabels` verifies the account, issue and approved labels, adds or removes only the requested labels and confirms the result.

## [0.88.0] - 2026-12-18

### Added

- Adds GitHub.com issue assignee management to `IntegrationManager` (plus/integrations, plus/git-github) ([#6287](https://github.com/gitkraken/vscode-gitlens/issues/6287))
  - `listGitHubIssueAssignableUsers` searches assignable users by repository and returns a page of logins and node IDs.
  - `resolveGitHubIssueAssignees` reads current assignees and resolves a selection for approval. `writeGitHubIssueAssignees` checks the same account and issue, adds or removes only the selected users, and verifies the result.

## [0.87.0] - 2026-12-18

### Added

- Adds whole-file comments to GitHub.com pull request reviews (plus/integrations) ([#6648](https://github.com/gitkraken/vscode-gitlens/issues/6648))
  - `writePullRequestReview` accepts `subjectType: 'FILE'` alongside line and range comments in a single submission, including on binary files, pure renames and files without a patch
  - `getPullRequestReviews` reports `capabilities.fileComment` and distinguishes `FILE` from `LINE` on threads and pending comments

## [0.86.0] - 2026-12-18

### Added

- Adds Linear and Asana support to `searchIssuesPage` (plus/integrations) ([#6535](https://github.com/gitkraken/vscode-gitlens/issues/6535))
  - Linear matches every term of `text` in an issue's title or description, over the selected teams of the connection's workspace, narrowed by `state`, the `assigned` relationship and the new `linearProjects` option. An issue identifier or one of the workspace's issue URLs is also read directly
  - Asana searches each workspace of the connection, or the workspaces and projects named, one workspace after another. A full page of 100 tasks continues from its last creation time and ends as `page.truncated` when that cannot be proved; a workspace without a paid plan is a scoped warning with `fetchFailed`
  - `getSupportedFilters().issueSearch` reports both. Asana's `sorts` is empty and any `sort` is refused, since its pages have no order across workspaces
- Adds `orgId` to the Linear team rows of `listProjects`: the id of the connection's workspace, which `searchIssuesPage` takes as `org` or a `repos` entry's `namespace` (plus/integrations)

## [0.85.0] - 2026-12-17

### Added

- Adds edits and deletion of published GitHub.com pull request review content (plus/integrations) ([#6647](https://github.com/gitkraken/vscode-gitlens/issues/6647))
  - `writePullRequestReview` can edit a submitted review's summary and edit or delete a published review comment
  - `getPullRequestReviews` reports `viewerCanUpdate` per review and `viewerCanUpdate`, `viewerCanDelete` and `replyToId` per comment

## [0.84.1] - 2026-12-17

### Changed

- Reads Linear issue trash status from the issue read itself instead of a second request for archived issues (plus/integrations)

## [0.84.0] - 2026-12-17

### Added

- Adds Jira Cloud and Jira Data Center support to `searchIssuesPage`: free-text search across a site's projects, narrowed by project, site, state and the `assigned` relationship (plus/integrations) ([#5958](https://github.com/gitkraken/vscode-gitlens/issues/5958))

## [0.83.2] - 2026-12-17

### Fixed

- Fixes GitHub.com inline reviews using a stale comparison after a push to the base branch (plus/integrations) ([#6643](https://github.com/gitkraken/vscode-gitlens/issues/6643))

## [0.83.1] - 2026-12-17

## [0.83.0] - 2026-12-17

### Added

- Adds `getPullRequestDiff` for paged GitHub.com review hunks and `expectedBaseSha` for inline submissions (plus/integrations) ([#6643](https://github.com/gitkraken/vscode-gitlens/issues/6643))

## [0.82.0] - 2026-12-16

### Added

- Adds support for starting and editing a pending GitHub.com pull request review without publishing it (plus/integrations) ([#6679](https://github.com/gitkraken/vscode-gitlens/issues/6679))
  - `writePullRequestReview` can start a draft, update its summary, add an inline comment or reply, and edit or delete a draft comment
  - `getPullRequestReviews` identifies each draft comment's thread and reply target with `threadId` and `replyToId`

## [0.81.3] - 2026-12-16

## [0.81.2] - 2026-12-16

### Fixed

- Releases retired Jira Cloud secondary-account tokens from project eviction counters after a refresh ([#6333](https://github.com/gitkraken/vscode-gitlens/issues/6333))

## [0.81.1] - 2026-12-16

## [0.81.0] - 2026-12-16

### Added

- Adds support for the viewer's pending GitHub.com pull request review (plus/integrations) ([#6646](https://github.com/gitkraken/vscode-gitlens/issues/6646))
  - `getPullRequestReviews` returns the draft and its anchored comments in `pendingReview`, separate from published reviews and threads
  - `writePullRequestReview` accepts `submit-pending` and `discard-pending` with the expected draft and pull request head

### Changed

- GitHub.com review reads and writes require the exact pull request node ID from `resolvePullRequestWriteTarget`. Resolve the target again if you have a legacy ID.
- If the pending review and its draft comments disagree during a read, `getPullRequestReviews` returns `pending-review-changed`. Read again to obtain a consistent snapshot.

## [0.80.0] - 2026-12-13

### Added

- Adds GitHub Enterprise Server pull request reviews and review threads (plus/integrations) ([#6650](https://github.com/gitkraken/vscode-gitlens/issues/6650))
  - `getPullRequestReviews` reports `supportedActions` for the selected installation. Pass its full origin as `domain` to both review methods
  - `writePullRequestReview` supports review decisions, inline comments, replies, thread resolution and reopening, and dismissal where available. Core checks repository and root comment IDs on the selected installation before each reply. Live verification covered GHES 3.16.1
  - With the installation origin in `domain`, both methods now send requests to GitHub Enterprise Server. Omitting `domain` still answers `unsupported` without a request. Hosts that relied on the earlier refusal for every GHES connection must check the provider themselves, and should read `supportedActions` from each snapshot before offering an action
  - Direct importers of `@gitkraken/core-gitlens/plus/git-github/api/pullRequestReviews.js` must pass a `ReviewRequestTransport` to `getGitHubPullRequestReviews`, which took a GraphQL callback in 0.79.0. The `IntegrationManager` signatures are unchanged

## [0.79.0] - 2026-12-13

### Added

- Adds GitHub.com pull request reviews and review threads (plus/integrations) ([#6328](https://github.com/gitkraken/vscode-gitlens/issues/6328))
  - `getPullRequestReviews` reads submitted reviews, published threads and viewer capabilities for the selected connection and pull request
  - `writePullRequestReview` submits an approval, change request or comment with optional inline threads on the reviewed commit. It also replies to threads, resolves or reopens them and dismisses submitted reviews
  - Inline anchors are checked against the reviewed diff. Receipts identify the affected review, thread or reply, and only a confirming read supplies a snapshot
  - Both methods require `expectedLogin` and answer `account-mismatch` for another login, and GitHub Enterprise Server connections answer `unsupported`. Hosts that implement `IntegrationManager` themselves instead of using `createIntegrationManager` must add the two methods

## [0.78.0] - 2026-12-13

### Added

- Adds read-only GitHub Enterprise Server support for pull request review requests (plus/integrations) ([#6640](https://github.com/gitkraken/vscode-gitlens/pull/6640)):
  - `getPullRequestReviewRequests` reads pending requests for the selected installation and account. The optional `requestReviewsUnavailable` field distinguishes an unsupported operation from a known permission refusal
  - `listPullRequestReviewRequestOptions` pages eligible users. Organization team options require `Repository.fullDatabaseId` and the repository teams endpoint by ID
  - `writePullRequestReviewRequests` continues to return `unsupported` on GitHub Enterprise Server

## [0.77.0] - 2026-12-12

### Added

- Adds GitHub.com pull request review requests to the pull request write contract (plus/integrations) ([#6327](https://github.com/gitkraken/vscode-gitlens/issues/6327)):
  - `getPullRequestReviewRequests` reads every pending request for the canonical pull request: users by node ID and login, teams by node ID, slug and organization, and whether each one comes from a code owner. Requests for other reviewer types are counted. A successful read is always complete
  - `listPullRequestReviewRequestOptions` pages eligible users (repository collaborators for writers, or assignable users for triage) and teams with repository access. Pages are searchable, report their coverage, exclude the author, and use a cursor bound to the pull request, account, kind and query
  - `writePullRequestReviewRequests` requests, removes or re-requests reviews from explicit users and teams. It sends each write once and touches only the named recipients. It addresses REST writes by the repository's immutable ID, prevalidates unknown logins and teams, the author and re-requests for users who never submitted a review, and reports them as `invalid-recipient`. It confirms the write from GitHub's receipt or a fresh read and returns a snapshot of the pending requests only when that read shows the change
  - `resolvePullRequestWriteTarget` reports the optional `capabilities.requestReviews`. All three methods require `expectedLogin` and answer `account-mismatch` for another login, and GitHub Enterprise Server connections answer `unsupported`. Hosts that implement `IntegrationManager` themselves instead of using `createIntegrationManager` must add the three methods

### Changed

- GitHub.com GraphQL issue writes and review re-requests fail on a redirect instead of following it, like GitHub Enterprise Server writes (plus/integrations) ([#6327](https://github.com/gitkraken/vscode-gitlens/issues/6327))

## [0.76.0] - 2026-12-11

### Added

- Adds draft creation, publication and conversion for Azure DevOps Server installations that expose the verified REST 6.0 pull request resource. Callers can check which action is available and why an action is unavailable. Before returning a pull request to draft, Core rechecks the reviewer votes that Azure will clear. It reads the pull request after each draft write to confirm the result (plus/integrations) ([#6379](https://github.com/gitkraken/vscode-gitlens/issues/6379)).

### Fixed

- Ignores Git filesystem monitor daemon events in linked worktrees while continuing to observe worktree creation, removal and metadata changes (git) ([#6607](https://github.com/gitkraken/vscode-gitlens/pull/6607)).

## [0.75.0] - 2026-12-11

### Added

- Adds Azure DevOps Services pull request draft creation, publication and conversion to the selected account's write capabilities. Callers can inspect the reviewer votes that returning an active pull request to draft will clear. Core rechecks those votes before writing and verifies the resulting draft state (plus/integrations) ([#6604](https://github.com/gitkraken/vscode-gitlens/issues/6604)).

## [0.74.2] - 2026-12-11

### Fixed

- Keeps GitHub Enterprise Server pull requests editable and normal pull request creation available when an advertised draft field fails to resolve. Merging remains available when Core can verify the merge policy and queue state (plus/git-github) ([#6599](https://github.com/gitkraken/vscode-gitlens/issues/6599)).

## [0.74.1] - 2026-12-11

### Fixed

- Identifies Azure pull request refusals for required reviewers from observed provider messages and blocking policy evaluations, including generic Server 2022 refusals and HTTP 200 merge rejections (plus/integrations) ([#6385](https://github.com/gitkraken/vscode-gitlens/issues/6385)).

## [0.74.0] - 2026-12-11

### Added

- Adds GitHub Enterprise Server pull request drafts to the pull request write contract (plus/integrations, plus/git-github) ([#6586](https://github.com/gitkraken/vscode-gitlens/issues/6586)):
  - `writePullRequest` accepts `draft: true` on `create` and the `set-draft` action on an Enterprise Server installation, with the same refusals and receipt checks as GitHub.com plus the installation origin, expected login and requested branches
  - Core reads the installation's schema for each draft read and write and asks the installation only for the fields it exposes; it answers `unsupported`, without a write, when a draft create lacks `CreatePullRequestInput.draft` or `Repository.planFeatures`, marking ready lacks `markPullRequestReadyForReview`, or converting lacks `convertPullRequestToDraft` or `Repository.planFeatures`
  - `resolvePullRequestWriteTarget` reports `markReady` and `convertToDraft`, and `getPullRequestCreateCapability` reports `draft`, for an Enterprise Server installation; they are `false` when the installation lacks the fields, and the capability's `draft` is `undefined` when its schema cannot be read; a rate-limited or rejected credential on that read answers `rate-limit` or `no-connection`
  - Without `PullRequest.viewerDidAuthor`, a viewer who can update the pull request but has no write access gets `unknown` instead of `forbidden`; without `PullRequest.isInMergeQueue` on an installation with merge queues, converting to a draft answers `unknown`; with it, `resolvePullRequestWriteTarget` reports a queued pull request's merge as `blocked` before checking the viewer's permission, as on GitHub.com

### Fixed

- Fixes the Linear issue etag cheap check reporting an issue unchanged after one of its labels was renamed, which doesn't move the issue's `updatedAt` in Linear. The cheap check now reads each issue's first ten labels, and both sides of the etag list their names and colors; the labels rule moves to 2, so a Linear row a caller holds from before is read in full once (plus/integrations) ([#6593](https://github.com/gitkraken/vscode-gitlens/issues/6593))

## [0.73.0] - 2026-12-11

### Added

- Adds optional `HttpProvider.fetchMutation` and the public `HttpWriteIntent` type for tracker writes. The host can route those writes separately while reads, including GraphQL queries sent over POST, continue through `fetch`. GitHub.com parent replacement emits distinct `detach` and `attach` intents. Hosts that omit the optional method continue to receive writes through `fetch` (plus/integrations) ([#6577](https://github.com/gitkraken/vscode-gitlens/issues/6577))

### Changed

- Changes `@gitkraken/provider-apis` to 0.74.0 for the GitHub.com issue relationship mutation transport (plus/integrations)

## [0.72.0] - 2026-12-10

### Changed

- Changes `@gitkraken/provider-apis` to 0.73.1, which also brings 0.72.0's Linear issue labels and 0.73.0's case-insensitive Linear `labels` filter. A Linear issue now carries its first ten `labels` (one with more reports only ten), and `getIssueFieldPresence` answers `labels: 'fetched'` for it instead of `not-requested`. A Linear etag now carries a labels rule, so a Linear row a caller holds from before is read in full once (plus/integrations)

### Fixed

- Fixes Azure DevOps pull requests reading their `codeReviewId` as the pull request `number` instead of the `pullRequestId` Azure shows. A host that stored such a number must re-derive it from the pull request's `id` or URL, since core reads a pull request by the number it is given (plus/integrations) (GKDEV-3694)

## [0.71.0] - 2026-12-10

### Added

- Adds an optional `options.force` to `createTag` on the git tags sub-provider, passing `--force` to `git tag` so an existing tag can be moved (git, git-cli) ([#4256](https://github.com/gitkraken/vscode-gitlens/issues/4256))
- Adds GitHub.com pull request drafts to the pull request write contract (plus/integrations) ([#6329](https://github.com/gitkraken/vscode-gitlens/issues/6329)):
  - `writePullRequest` takes `draft?: boolean` on `create`; an omitted or `false` value sends the same create input as before, and a draft is refused as `unsupported` unless the repository's plan allows drafts, and its receipt is confirmed only when GitHub reports it as a draft, otherwise the result is `outcome-unknown`
  - a new `set-draft` action marks a draft ready for review (`draft: false`, status `'marked-ready'`) or converts an open pull request back to a draft (`draft: true`, status `'converted-to-draft'`) for the selected connection and canonical node; it answers `blocked` when the pull request is not open, already in that state or in the merge queue, `forbidden` without write access or authorship, `unknown` when GitHub does not report the viewer's permission, and `unsupported` on a plan without drafts or one GitHub does not report
  - `PullRequestWriteSnapshot` carries the authoritative `draft`, `resolvePullRequestWriteTarget` reports `markReady` and `convertToDraft`, and `getPullRequestCreateCapability` reports `draft` from the repository's plan
  - GitHub Enterprise Server answers `unsupported` for drafts and transitions, and reports them unavailable

### Fixed

- Fixes `parseGitRemoteUrl` returning no host for an SSH remote written as `host:path` without a user, such as an SSH host alias `myalias:org/repo.git`. It now parses like `user@host:path`, while one-letter Windows drive prefixes (`C:\path`, `C:/path`) and `scheme://` URLs still don't match (git) ([#6564](https://github.com/gitkraken/vscode-gitlens/issues/6564))

## [0.70.8] - 2026-12-07

### Fixed

- Fixes `getCommitPatchIds` caching "no patch id" for a full SHA not fetched yet, so the commit had no id even after a fetch (git-cli)

## [0.70.7] - 2026-12-06

### Added

- Adds `lazyFetch?: boolean` to `getPotentialMergeConflicts`, as on `getDiffStatus`; a read git refuses to download for answers the new `ConflictDetectionErrorReason` `'lazyFetchDisabled'` and is never cached (git, git-cli)
- Adds `errors?: 'throw'` to `getCommitPatchIds` and `getDiffPatchId`, so a failed read rejects instead of answering `undefined`: with `LazyFetchRefusedError` when `lazyFetch: false` made git refuse a download, otherwise with its own error. Input they refuse before running git, an unsupported `verbatim` and a result over `limit` still answer `undefined` (git, git-cli)

### Changed

- **Breaking (git, git-cli)** — `getPotentialMergeConflicts` takes `options` before `cancellation`: `getPotentialMergeConflicts(repoPath, branch, targetBranch, options?, cancellation?)`. A caller passing a cancellation positionally must pass `undefined` for `options` first. `ConflictDetectionErrorReason` gains `'lazyFetchDisabled'`, which breaks a host's exhaustive `switch` or `Record` over it

## [0.70.6] - 2026-12-06

### Added

- Adds `lazyFetch?: boolean` to `getDiffStatus`, `getChangedFilesCount`, `getChangedFilesCountByCommit`, `getCommitPatchIds` and `getDiffPatchId`; `false` keeps git from downloading missing objects in a partial clone, so the read fails instead, as it would offline (git 2.45+; older git downloads regardless) (git, git-cli)

### Fixed

- Fixes delegated ignore handling turning off with `extensions.worktreeConfig`, which `git sparse-checkout init` sets, by reading and watching the checkout's own `config.worktree`. A checkout with `index.sparse` still gets no ignore watch inputs, since listing its tracked-but-ignored paths expands the sparse index (about 1 s per index change at 400k files); the `.gitignore` listing and conflicted-file reads pass `--sparse` (git 2.35+), so they no longer expand a sparse index whose working tree matches its cone (git, git-cli)

## [0.70.5] - 2026-12-06

### Added

- Adds `untrackedInSubmodules?: boolean` to `getDiff` and `getParsedDiff`, as on `getDiffStatus`, so a submodule holding only untracked files reads as a `Subproject commit … -dirty` hunk; applied only when the diff reads the working tree (git, git-cli)

## [0.70.4] - 2026-12-06

### Added

- Adds `untrackedInSubmodules?: boolean` to `hasWorkingChanges` and `getDiffStatus`. With it, a submodule whose only change is untracked files counts as modified, as `git status` reports it; a `diff.ignoreSubmodules` the user set decides instead, and a submodule's own `submodule.<name>.ignore` still applies. Off by default, matching `git diff` (git, git-cli)

### Fixed

- Fixes a worktree summary with `summaryDirtyFromStatus` flipping its dirty flag for a submodule holding only untracked files as its working tree's watch state changed or as it was subscribed: reads without a status now count such a submodule as dirty too, as the status does (git, git-cli)

## [0.70.3] - 2026-12-06

### Fixed

- Fixes concurrent git reads that differ only in a `-c` config, such as two `getDiffStatus` calls with different `renameLimit`s, sharing one git process and both getting its answer; cached results are likewise kept apart by their configs (git-cli)
- Fixes `getStatus` with `reuseGeneration` reusing an outdated status for up to a poll interval (60 seconds by default) after git ran outside core, while the checkout's `.git` directory is polled in place of its watcher. `RepositoryWatchService.isWorkingTreeWatched` is now `false` while `getWatchMode` is `'poll'`, so such a checkout runs git for each status read and its summary's dirty read, and `createCliGitService` advances the status generation as the watch mode changes (git, git-cli)

## [0.70.2] - 2026-12-06

### Fixed

- Fixes a subscribed worktree summary with `summaryDirtyFromStatus` reading a full `git status` on every working-tree change, where it used to run `git diff --quiet`, while its working tree isn't reliably watched (a polled or `unreliable` watcher, or one still starting). It can't share the host's status then, so it reads the dirty flag as it does without `summaryDirtyFromStatus` (git)

## [0.70.1] - 2026-12-05

### Fixed

- Fixes `getStatus` with `reuseGeneration` returning an outdated status, possibly forever, for a checkout nothing watches, since nothing advances its status generation. It now reuses a read only while the checkout's working tree and git directory are reliably watched, as answered by the new `Cache.setStatusReuseGate`, which `createCliGitService` sets from the new `RepositoryWatchService.isWorkingTreeWatched`; with no gate set it always reads. A checkout watched again advances its status generation, so a status read before the gap isn't reused after it: `onDidChangeWorkingTree` also fires as a working tree's watch goes live and reliable (git, git-cli)

## [0.70.0] - 2026-12-05

### Added

- Adds `reuseGeneration?: boolean` to `getStatus`. With it, a read answers without running git from one with the same options, also made with it, that already settled in the current status generation. Without it, reads stay point-in-time. It is meant for callers the watcher drives, since the watcher advances the generation on every working-tree change (git, git-cli)
- Adds `summaryDirtyFromStatus` to `createCliGitService` (and `dirtyFromStatus` to `WorktreeSummaryServiceOptions`). With it, a subscribed worktree's summary reads its dirty flag with `git status --porcelain=v2 -unormal` (through `getStatus` with `reuseGeneration`), not `git diff --quiet HEAD` plus `ls-files --others`. A host that also calls `getStatus({ untracked: 'normal', reuseGeneration: true })` on each working-tree change then costs one status per change instead of two reads; on a 13k-file checkout the dirty re-read was a third of all git processes per change. Off by default, since a full status costs more than the early-exiting `git diff --quiet` unless the host shares it. With it, a submodule holding only untracked files makes a subscribed summary dirty, as `git status` reports it (git, git-cli)
- Adds `getChangedFilesCountByCommit(repoPath, shas, options?: { priority }, cancellation?)` to the diff provider: each commit's `--shortstat` against its first parent for many commits in one `git log` process, where `getChangedFilesCount` runs one `git diff` per commit (git, git-cli)

### Changed

- `refreshIndexAfterWrites` now also refreshes a checkout's index when a `getStatus` read of the whole checkout finds entries git had to re-check, as git's trace2 output (`refresh/sum_lstat`) reports, beyond the files the status lists as changed in the working tree. This covers git run outside core, such as a `git worktree add` or `git checkout` from a terminal or an agent, which left status and diff reads at 350–620 ms on an 11.7k-file checkout until something rewrote the index; after a refresh they take ~10 ms. A read of a healthy index schedules none, so an outside `git add` or `git commit` costs a refresh only when it left entries git can't trust. Such a refresh waits until the checkout has had no such read for 2 seconds, runs at most once per checkout per 10 seconds, is skipped while a rebase, merge, cherry-pick or revert is paused, and, while reads find no more entries than it last ran for, is retried only after 30 seconds, doubling with each such refresh up to 30 minutes until a read finds none, so a refresh that failed or found the index locked still gets another try while entries no refresh clears, such as each clean submodule's, cost one twice an hour at most. A checkout with fewer than 1000 index entries, or with `core.preloadIndex` off, gets none (git-cli)

## [0.69.0] - 2026-12-05

### Added

- Adds Asana task write discovery, point reads by GID or URL, creation, editing, completion, same-project section moves, and confirmed deletion to `IntegrationManager`; task receipts include the assignee and a subtask's inherited projects ([#6275](https://github.com/gitkraken/vscode-gitlens/issues/6275)).

### Changed

- Changes refreshed cloud integration sessions to report the scopes the GitKraken backend stores for the connection instead of the integration's default scopes ([#6275](https://github.com/gitkraken/vscode-gitlens/issues/6275)).

## [0.68.0] - 2026-12-05

### Added

- Adds Trello card write discovery, creation, editing, same-board moves, archiving, restoration, and confirmed permanent deletion to `IntegrationManager` ([#6274](https://github.com/gitkraken/vscode-gitlens/issues/6274)).

### Fixed

- Preserves configured credentials when secret storage temporarily fails to read them.

## [0.67.0] - 2026-12-05

### Added

- Adds Linear issue writes to `IntegrationManager`, including team and workflow discovery, create, edit, transition, and recoverable deletion. Linear point and batch reads now treat trashed issues as absent ([#6273](https://github.com/gitkraken/vscode-gitlens/issues/6273)).

## [0.66.0] - 2026-12-04

### Added

- Adds GitLab Self-Managed merge request discovery and writes to `IntegrationManager`, including create, edit, close, reopen, direct merge and authorized permanent deletion. Operations use the selected account and installation and validate canonical project and merge request identities. Direct merge checks the current refs and project policy. Merge train projects report that direct merge is unavailable ([#6264](https://github.com/gitkraken/vscode-gitlens/issues/6264)).

## [0.65.0] - 2026-12-04

### Added

- Adds GitLab Self-Managed issue write discovery, creation, editing, closing, reopening, and permanent deletion when available. `IntegrationManager` uses the selected account and installation and verifies the project and issue identities before writing ([#6263](https://github.com/gitkraken/vscode-gitlens/issues/6263)).

## [0.64.1] - 2026-12-03

### Fixed

- Restores ordinary working-tree watching when the active provider rejects a delegated Git ignore refresh, including when a newer change invalidates the refresh inputs ([#6473](https://github.com/gitkraken/vscode-gitlens/issues/6473)).

### Changed

- Includes the common Git directory's config file in `configWatchPaths` for standard and linked checkouts. Providers can observe effective config changes when the repository config is a symlink and its target changes outside the metadata watch.

## [0.64.0] - 2026-12-03

### Added

- Adds GitLab.com merge request write discovery, creation between exact projects and branches, title and description editing, close, reopen, merge, and permanent deletion to `IntegrationManager`. The API uses the selected account and verifies the project and merge request identities before writing. It revalidates the target branch tip, uses GitLab's source SHA guard, and follows the project policy for direct merges and merge trains (plus/integrations) ([#6262](https://github.com/gitkraken/vscode-gitlens/issues/6262))

## [0.63.0] - 2026-12-03

### Added

- Allows a native filesystem watcher to prune ignored files while preserving tracked edits. Providers opt in with `supportsTrackedGitIgnorePaths` and receive checkout-relative `protectedPaths` alongside `protectedDirectories`. Providers observe `configWatchPaths` for changes to system and global Git configuration, including creation of a config file. Providers also report newly discovered nested `.gitignore` files or signal overflow. Core requires live checkout and common metadata watches, verifies delivered ignore matches against the checkout index when a checker is available, delivers potential tracked edits when no checker is available, and rescans when protection changes ([#6454](https://github.com/gitkraken/vscode-gitlens/issues/6454)).

- Adds `PullRequestStackInfo.mergedLayers` — how many of a stack's layers have already merged, since GitHub keeps merged layers in the stack's `size` at their positions. `getStackedMergeCount` now subtracts it, so a layer whose lower layers merged counts only what its merge still lands. The repository stacks read always sets it; GitHub.com GraphQL reads set it only for a host that opts in with `getPullRequestReadOptions()` answering `stackMergedLayers: true` (one more connection per pull request read, a rate-limit point per 100 rows), and with it the pull request etag includes the merged layers, so a held row whose lower layers merge reads as changed; otherwise it is `undefined` and counts are as before (git, plus/git-github, plus/integrations)
- Adds `indexLockWait: 'extended'` to `GitRunOptions` and `GitOperationRunOptions`, which keeps retrying a write that finds `index.lock` held by another process for about 3s instead of 0.7s, for a write the user started and is waiting on. The staging writes (`stageFile`, `stageFiles`, `stageDirectory`, `unstageFile`, `unstageFiles`, `unstageDirectory`, `stageAll`, `unstageAll`) now take run options (git, git-cli) ([#6352](https://github.com/gitkraken/vscode-gitlens/issues/6352))

### Changed

- **Breaking (git, git-cli)** — The staging writes (`stageFile`, `stageFiles`, `stageDirectory`, `unstageFile`, `unstageFiles`, `unstageDirectory`, `stageAll`, `unstageAll`) reject with a `StageError` (reason `'indexLocked'`, with `action` saying stage or unstage) when another process still held `index.lock` after the wait, where they rejected with git-cli's `GitError`; git's error stays on `.original`. Every other failure rejects as before, and a cancellation or a rejecting `beforeIndexLockRetry` still rejects as thrown ([#6352](https://github.com/gitkraken/vscode-gitlens/issues/6352))

## [0.62.0] - 2026-12-03

### Fixed

- Preserves working-tree change notifications for tracked files that match Git ignore rules. For Git CLI checkouts, watchers keep these paths observable and confirm ignore matches against the index before filtering events ([#6466](https://github.com/gitkraken/vscode-gitlens/issues/6466)).

## [0.61.1] - 2026-12-03

### Changed

- Reduces native repository watcher traffic from Git fsmonitor daemon artifacts and Watchman cookies (git) ([#6453](https://github.com/gitkraken/vscode-gitlens/issues/6453))

## [0.61.0] - 2026-12-02

### Added

- Lets filesystem watcher providers manage Git ignore pruning per checkout. Core supplies the effective rules and the directories that need tracked-file coverage, then reconciles the working tree when the provider finishes refreshing. Unsupported inputs use Core-managed pruning ([#6454](https://github.com/gitkraken/vscode-gitlens/issues/6454)).

## [0.60.1] - 2026-12-02

### Fixed

- Fixes false conflict reports while Azure DevOps Services and Server evaluate the merge of a reactivated pull request (plus/integrations) ([#6386](https://github.com/gitkraken/vscode-gitlens/issues/6386))

## [0.60.0] - 2026-12-01

### Added

- Adds GitLab.com issue write discovery, creation, title and description editing, close, reopen, and permanent deletion to `IntegrationManager`. The API uses the selected account's effective permissions and verifies the canonical project and issue identities before dispatch (plus/integrations) ([#6261](https://github.com/gitkraken/vscode-gitlens/issues/6261), [#6433](https://github.com/gitkraken/vscode-gitlens/pull/6433), [gitkraken/kepler#5427](https://github.com/gitkraken/kepler/issues/5427))

## [0.59.0] - 2026-12-01

### Added

- Adds Jira Data Center issue write options and create, edit, transition, and delete operations to `IntegrationManager`. Writes verify the configured connection, full installation URL, account, and canonical project and issue identities. The API discovers required fields and workflow transitions, reports refused or unconfirmed writes, and uses the installation's current account (plus/integrations) ([#6272](https://github.com/gitkraken/vscode-gitlens/issues/6272), [#6427](https://github.com/gitkraken/vscode-gitlens/pull/6427), [gitkraken/kepler#5438](https://github.com/gitkraken/kepler/issues/5438))

### Fixed

- Preserves redacted provider validation messages in Azure DevOps Services and Server pull request write failures, distinguishes explicit missing-scope responses from permission failures, and identifies required-reviewer policy refusals without changing the existing policy reason (plus/integrations) ([#6385](https://github.com/gitkraken/vscode-gitlens/issues/6385))
- Fixes `isGitUnanswered` reading a failed git lookup as git's answer: when the locator rejected with `UnableToFindGitError` or `InvalidGitConfigError`, a repository lookup answered "not a repository" and the untrusted bare clone check was skipped. Both errors now count as no answer from git, so callers reject rather than remember a wrong answer (git-cli)

## [0.58.0] - 2026-11-30

### Added

- Adds Bitbucket Data Center pull request creation, title and description edits, declining, reopening, merging and deleting to `IntegrationManager`. Writes verify the selected connection and installation, the live account, and the repository's numeric id; every action on an existing pull request names its expected `version`, so a stale one reports `stale-version` and a retry after an uncertain result cannot apply twice. Merges follow the repository's enabled strategies and Bitbucket's merge checks, report vetoes, and recheck the approved branches and commits before dispatch; drafts need 8.18 or later and deletes 5.1 or later (plus/integrations) ([#6270](https://github.com/gitkraken/vscode-gitlens/issues/6270), [gitkraken/kepler#5436](https://github.com/gitkraken/kepler/issues/5436))

## [0.57.0] - 2026-11-30

## [0.56.1] - 2026-11-30

### Fixed

- Fixes Bitbucket Cloud pull request creation, and releasing an uncertain create, refusing with `conflict` on a source branch whose earlier pull requests are merged, declined or superseded. Bitbucket Cloud ignores the `state` parameter once `q` is set, so the open pull request check now filters on state inside `q` and on each returned pull request (plus/integrations) ([#6269](https://github.com/gitkraken/vscode-gitlens/issues/6269), [gitkraken/kepler#5435](https://github.com/gitkraken/kepler/issues/5435))

## [0.56.0] - 2026-11-30

### Added

- Adds Bitbucket Cloud pull request creation, title and description edits, declining, and merging to `IntegrationManager`. Writes verify the selected connection, account, workspace, and repository. Merge strategies follow the target branch and Bitbucket's blocking merge checks, merges recheck the approved branches and commits before dispatch, pending merges keep their task id for `getBitbucketPullRequestMergeStatus`, and the manager refuses another create or merge to a destination whose earlier write it could not confirm until `releaseBitbucketPullRequestWrite` or evidence about that attempt settles it, and reports the attempt it holds as `unsettled` (plus/integrations) ([#6269](https://github.com/gitkraken/vscode-gitlens/issues/6269), [gitkraken/kepler#5435](https://github.com/gitkraken/kepler/issues/5435))

### Fixed

- Fixes `getPausedOperationStatus` reporting a clean cherry-pick, merge, rebase or multi-commit pick or revert as still in progress after it ended, when it was read while the run's operation files briefly existed and no paused-operation change followed their removal. The git dir is now checked on every read, so a stale "in progress" answer is corrected on the next read, and an unforced read re-runs the operation's git commands only when its files change or HEAD, a branch or a tag moves, including a linked worktree's HEAD reported from another worktree (git)
- Fixes `getPausedOperationStatus` reporting step 0 of 0 for a rebase stopped with the apply backend (`git rebase --apply`), which keeps its step counters in other files than the merge backend (git)

## [0.55.0] - 2026-11-29

### Added

- Adds `etagIncludes` to `sweepPullRequests` and `sweepClosedPullRequests` on GitHub and GitHub Enterprise, which puts `getPullRequestsBatch`'s `etag` on each row as complete as a batch row, so a caller can seed its batch reads from the sweeps it already runs (plus/integrations) ([#6372](https://github.com/gitkraken/vscode-gitlens/issues/6372))
- Adds `changedSince` to `searchPullRequestsPage` criteria on GitHub and GitHub Enterprise, which returns the pull requests in every state updated since a timestamp, oldest first, with the scope's current `openCount` on every page, so a caller can keep its open pull requests current without re-reading them all (plus/integrations) ([#6372](https://github.com/gitkraken/vscode-gitlens/issues/6372))

## [0.54.0] - 2026-11-27

### Added

- Adds Azure DevOps Server pull request creation, title and description edits, abandonment, reactivation, and completion to `IntegrationManager`. Writes verify the selected installation, collection, project, repository, and account. Completion strategies follow the negotiated Server API and blocking policies (plus/integrations) ([#6268](https://github.com/gitkraken/vscode-gitlens/issues/6268), [#6370](https://github.com/gitkraken/vscode-gitlens/pull/6370), [gitkraken/kepler#5434](https://github.com/gitkraken/kepler/issues/5434))

### Fixed

- Keeps Azure DevOps Server work item write discovery on the verified installation by refusing redirects (plus/integrations) ([#6370](https://github.com/gitkraken/vscode-gitlens/pull/6370))

## [0.53.0] - 2026-11-27

### Added

- Adds GitHub.com parent and sub-issue reads and writes to `IntegrationManager`. Hosts can page through direct children, read progress, and attach, detach or reorder issues using an explicit connection. Replacing a parent requires the approved previous parent and the credential proof from a relationship read (plus/integrations) ([#6294](https://github.com/gitkraken/vscode-gitlens/issues/6294))

## [0.52.0] - 2026-11-27

### Added

- Adds Azure DevOps Server work item writes to `IntegrationManager`. The selected connection can discover work item types, editable fields and allowed states, create or update items, and move verified items to the Recycle Bin. Writes verify the installation, collection, project and account. Updates check the work item revision, and deletion checks the approved revision and verifies the outcome (plus/integrations) ([#6267](https://github.com/gitkraken/vscode-gitlens/issues/6267), [#6361](https://github.com/gitkraken/vscode-gitlens/pull/6361), [gitkraken/kepler#5433](https://github.com/gitkraken/kepler/issues/5433))

## [0.51.1] - 2026-11-26

### Fixed

- Fixes missing pull requests assigned to reviewer groups for Azure DevOps Services organizations connected with a personal access token by sending group membership and identity lookups to the Services identity host (plus/integrations) ([gitkraken/kepler#5749](https://github.com/gitkraken/kepler/issues/5749))

## [0.51.0] - 2026-11-26

### Added

- Adds Azure DevOps Services pull request writes to `IntegrationManager`. The selected OAuth connection can resolve available actions, create or edit pull requests, abandon or reactivate them, and complete them with an allowed merge strategy. Completion checks the reviewed refs before sending the request and reports pending, confirmed, or uncertain outcomes (plus/integrations)

## [0.50.0] - 2026-11-25

### Added

- Adds Azure DevOps Services work item writes to `IntegrationManager`. Discover project types, fields and workflow states, then create, edit, change state or move verified work items to the Recycle Bin on the selected connection (plus/integrations)

## [0.49.0] - 2026-11-25

### Fixed

- Saves the git dirs `getRepositoryInfo` finds, which it didn't before, skipping the save when a repository at the path read or any of its parents was closed during the lookup. A host that saved them itself can drop that save, which kept the old repository's git dirs for a path re-created as another repository's checkout (git-cli)
- Drops the git runs in flight for a repository when it is closed, and every run in flight when the cache is reset, so a lookup made after either starts its own run instead of joining one that started before it and getting the old answer. `Cache` now fires `onDidUnregisterRepoPath` and `onDidReset`, which `CliGitProvider` listens to (git, git-cli)
- Rejects `getGitDir` when its path is closed while the git dir is read, instead of answering the old repository's git dir without caching it. This is a contract change: a caller that awaits it without a catch now sees the rejection (git-cli)
- Lists each `KeymapDispatcher.sheetEntries` row once when several registrars register the same bindings on one dispatcher (utils)

## [0.48.0] - 2026-11-24

### Added

- Adds `createRegistrar` to `KeymapDispatcher`, a handle whose scopes, bindings and overlays live under scope names private to it and are all removed by its `dispose`, and a `root` option that leaves keydowns from outside that element alone (utils)
- Adds `msUntilFromNowChanges` to `utils/date.js`, the time until `fromNow` reads differently; `getPluralLocale` to `utils/plural.js`; and `utils/wheel.js` with `normalizeWheelDelta` (utils)

### Changed

- `pausedOperationStatusStringsByType` translates its labels when they are read instead of at import, so they follow a translator configured after load (utils)

## [0.47.1] - 2026-11-24

### Fixed

- Reports absent refs and unrelated histories as typed conflict detection errors when Git cannot run a merge-tree check (git-cli)

## [0.47.0] - 2026-11-24

### Added

- Adds Jira Cloud issue writes to `IntegrationManager`: `getIssueTrackerCreateOptions`, `getIssueTrackerIssueWriteOptions`, `writeIssueTrackerIssue` (create, edit and workflow transitions), `deleteIssueTrackerIssue` and `resolveIssueTrackerIssueWriteTarget`. Each call names the connection and the site's cloud ID and uses the same credential as reads. Create and edit metadata, available transitions and the account's permissions come from Jira; writes go by the canonical issue ID, so a moved key, a stale ID or the same key on another site is refused without writing. Failures carry typed reasons, including Jira's field errors, unavailable transitions and a missing delete scope that leaves the credential valid (plus/integrations)
- Adds GitHub Enterprise Server pull request writes to `IntegrationManager`. Create, edit, close, reopen, merge, and enqueue use the selected installation and verified login. Core checks the server's merge capabilities and the target branch's policy before offering merge or enqueue. Confirmed Enterprise receipts include the installation origin (plus/integrations, plus/git-github)

## [0.46.0] - 2026-11-23

### Added

- Extends `IntegrationManager.resolveIssueWriteTarget`, `writeIssue`, and `deleteIssue` to GitHub Enterprise Server. The caller supplies the installation, connection and repository. The write can verify the expected login with the selected credential. Create, edit, close, reopen, and delete return typed receipts or display-safe failure reasons. Deletion depends on the installation's schema and the viewer's permissions. For a GHES `unknown` result, `mutationDispatched: false` means the failure happened before the write was sent (plus/integrations, plus/git-github)
- Adds `plus/integrations/constants.js` to the published entry points: integration ids, enums and pure id predicates, with no runtime imports, so it is safe in browser bundles (plus/integrations)
- Expands the `plus/integrations/index.js` facade into the full integrations API GitLens itself now consumes. `IntegrationManager` adds `get` (interface-only `GitHostIntegration`/`IssuesIntegration` views, no provider classes; a git host's view carries `mergePullRequest`, `enqueuePullRequest` and `dequeuePullRequest`, which 0.34.0 left unreachable from the facade, and the optional `getMergeQueueEntriesByPullRequestNumber`), `getIntegrationsForAccountWideRead`, `isConnectedForAccountWideRead`, `connectCloudIntegrations`, `manageCloudIntegrations`, `reset`, `getMyPullRequests`, `getMyIssues`, `ignoreSSLErrors` and `github`. The facade also exports:
  - the `isIntegration`/`isGitHostIntegration`/`isIssuesIntegration` guards
  - the integration-id and remote helpers (including `isAzureProviderId`, `getAzureRepositoryIdentity` and `splitOwnerAndRepo`), and provider metadata
  - a neutral entity-identifier codec (`encodeEntityIdentifier`/`decodeEntityIdentifier` and the git-config helpers)
  - neutral actionable pull request types with `getActionablePullRequests`

  None of these signatures reference `@gitkraken/provider-apis` types (plus/integrations)

- Adds optional pull request, issue and repository lookups to `IntegrationManagerCacheProvider`. A lookup the cache omits runs uncached. Each one receives an `IntegrationCacheDescriptor`, which adds `maybeConnected` and `sessionFingerprint` to `IntegrationAccountCacheDescriptor` (now an alias of it) so a cache can invalidate on a reconnect or a token change (plus/integrations)

### Changed

- `IssueCountScope.repos` and `PullRequestCountScope.repos` are typed with the package's own `ProviderRepositoriesInput` instead of a provider-apis repository input (plus/integrations)
- `getBranchMergedStatus` caches its check against a remote target and its check against that target's local branch separately, so when only one of them moves (a fetch moving the remote target) the other isn't rerun, saving a full merged check of git runs. It also resolves the local branch only when the branch isn't merged into the remote target (git)

### Fixed

- Resolves self-managed repository remotes that spell out their web protocol's default port, such as an HTTPS remote with `:443`, against the configured host (plus/integrations)

## [0.45.0] - 2026-11-23

### Added

- Adds GitHub.com pull request writes to `IntegrationManager` in `@gitkraken/core-gitlens/plus/integrations/index.js`. `resolvePullRequestWriteTarget` verifies the selected connection and canonical pull request and reads the viewer’s available actions and merge methods. `writePullRequest` creates a pull request from two branches in the selected repository, edits its title or body, closes or reopens it, merges it directly, or adds it to the required merge queue. Merge and queue actions require the observed head SHA and base branch. Confirmed writes return a typed receipt and failures return a reason safe to display. (plus/integrations, plus/git-github)

## [0.44.0] - 2026-11-23

### Added

- Adds `intent: 'delete'` to `IntegrationManager.resolveIssueWriteTarget` for GitHub.com. The same read that validates the target also asks GitHub whether the connection may delete the issue, and answers `forbidden` when it may not, so a host can refuse before asking the user to confirm a deletion GitHub would reject. Without it the read is unchanged (plus/git-github, plus/integrations)
- Adds `issue` to a successful `IntegrationManager.resolveIssueWriteTarget` result: the issue as GitHub reports it in that read (owner, repository, number, node ID, URL, title, body and state), so a host can show what it resolved without a second read (plus/integrations)
- Adds `getPullRequestsForCommits` to `IntegrationManager`: the pull request each of several commits of one repository belongs to, so a host can map a history window to its pull requests in a few requests instead of one per commit. Takes `{ providerId, owner, repo, project?, shas, connectionId?, domain?, mergeQueue?, cancellation? }` and returns `{ sha, pullRequest? }` rows: a row without a `pullRequest` is a resolved none (the host answered; on Bitbucket Cloud a `404` only once another commit of the repository answered), safe to cache per SHA, while a SHA whose read failed has no row and sets `fetchFailed` with a warning naming it in `targetKeys`. Every SHA must be a full 40-character commit SHA, or the whole call is refused; the working tree's all-zero SHA is a resolved none and never sent. GitHub/GHE resolve up to 25 commits per request and Azure DevOps up to 100 per query plus one read per pull request found, while GitLab and Bitbucket cost one request per commit, with bounded concurrency; after a rate limit, a refused credential, or a `403` before any SHA answered (on every host but GitLab, which can't check the credential, a refusal scoped to the repository), and on Bitbucket Cloud an answer that the repository's links aren't indexed yet, the requests not yet sent are skipped and their SHAs fail with it. A credential refused after some SHAs answered fails the rest as the credential's failure, not as the repository's refusal. A commit with several pull requests resolves to the one `getPullRequestForCommit` picks, which differs by host. Uncached (plus/integrations, plus/git-github)

### Changed

- Changes the integrations' single-commit pull request lookup (`getPullRequestForCommit`) and GitLab's project lookup to back off after a failure instead of asking again on every lookup: for 30 seconds after the first failure, doubling with each consecutive failure up to 10 minutes, or until a rate limit's reset time, a lookup sends no request, spends no disconnect strike and shows no notice, and answers `undefined` (with `throwOnError`, a `LookupBackedOffError`). A server error, network failure, lookup rejected with a timeout-reason cancellation, rate limit, Bitbucket Cloud's missing commit links app or links not indexed yet, failed GitLab project lookup, or API client that failed to load backs off the repository; any other failure backs off only that commit; a refused credential (`401`) and any other cancellation never back off, except that a `401` of GitLab's project lookup backs off a commit's author read and the repository's issue reads, while the merge request lookup and the repository metadata read still ask so the credential's recovery runs. The backoff is kept per credential and host, cleared by a successful lookup and by a disconnect, reconnect or refresh, and bypassed by `expiryOverride: true`, which also bypasses it for the repository metadata read; `getPullRequestsForCommits` and the token-scoped read (`lite.js`) are not affected (plus/integrations)

### Fixed

- Fixes GitHub's single-commit pull request lookup (`getPullRequestForCommit`) comparing the repository owner with GitHub's login case-sensitively: an `owner` in another letter case dropped a pull request opened against the owner's own fork, and didn't prefer the owner's pull request over another's (plus/git-github)
- Fixes Bitbucket Cloud's single-commit pull request lookup (`getPullRequestForCommit`) losing the real error of a failed request. Its error handling re-read a response body that had already been read, so every `4xx` failed with a `TypeError` instead: a refused credential never reached session recovery, a rate limit wasn't recognized as one, and the notice that the Bitbucket pull request commit links app must be installed was never shown. A `5xx` or network failure was kept in the lookup's per-SHA cache as a commit without a pull request. Bitbucket answers `404` alike for a commit it doesn't have (an unpushed one) and for a missing repository, so a `404` now answers none only once another commit of the repository answered with the same token; before that it fails, costs no disconnect strike, and is backed off for that commit only. An answer without a list, or with `repo_indexed: false`, means the repository's pull request links aren't indexed yet: it fails rather than answering none. Every other failure, a commit refused for the missing app included, surfaces as a failure that isn't cached. A `401` reaches session recovery, while a `403` or another `4xx` neither spends a disconnect strike nor expires the session, as a refusal of one repository says nothing about the credential. The commit links notice shows again, once per workspace rather than for every commit looked up (plus/integrations)
- Fixes GitLab's project lookup keeping a failed request as a missing project until its cache was reset, so a commit's merge request and author, the repository's metadata and its issues all answered none for that repository: a failure is no longer kept, and a read asks again once the lookup's backoff has passed (see Changed); until then a read of the project answers as it does for a failed lookup, without asking. A read that shares a lookup another read started no longer fails as cancelled when that other read is cancelled. The single-commit merge request lookup (`getPullRequestForCommit`) now reports a failed project lookup as a failure rather than as a commit without a merge request, so its per-SHA cache doesn't keep it, and a refused credential still asks to re-authenticate only once rather than on every read. The repository metadata read (`getRepositoryMetadata`) no longer keeps a failed project lookup as a repository without metadata: it still answers `undefined` for it, but its cache doesn't keep that answer, and the token-scoped read (`createTokenScopedGitHostIntegration`) now rejects on a failed lookup instead of answering none (plus/integrations)
- Fixes Bitbucket Data Center's and Azure DevOps' single-commit pull request lookups (`getPullRequestForCommit`) keeping a failed request in the lookup's per-SHA cache as a commit without a pull request: Data Center did so for every failure and Azure DevOps for every failure but a refused credential, so a server error during a restart hid the commit's pull request for good. Now only a `404` answers none. A failure isn't cached and is asked again on the next lookup; a `401` reaches session recovery, while a `403` or another `4xx` neither spends a disconnect strike nor expires the session. A Data Center answer without a pull request list is a failure too (plus/integrations)
- Fixes the integrations' single-commit pull request lookups (`getPullRequestForCommit`) answering a commit without a pull request, which the lookup's per-SHA cache keeps, when the host's API client failed to load, and Azure DevOps' doing so when the pull request its query found reads back empty: both are now failures, which aren't cached and spend no disconnect strike (plus/integrations)
- Fixes the batch reads (`getPullRequestsBatch`, `getPullRequestsForBranches` and `getIssuesBatch`) reporting a credential that expired partway through a call as a repository refusing access: a `401` for a target of a repository another target of the same call answered from was published as that repository's scoped `auth` warning, the failure budget was reset, and the connection's recovery never ran. Such targets now fail under the connection's `auth` warning, as does every other `401` of that call, the recovery runs once for the call, and the budget isn't reset; a `401` beside answers from other repositories only, in a call without such a `401`, and every `403`, still settle as before (plus/integrations)

## [0.43.0] - 2026-11-21

### Added

- Adds `IntegrationManager.resolveIssueWriteTarget` for GitHub.com. Validates the selected connection, repository, issue number, and expected node in one read and returns the canonical node ID so callers can serialize writes across aliases.
- Adds optional `capturedAt` and `captureId` read provenance to issues and pull requests, preserving the capture pair through conversion, enrichment, and cursor replay so consumers can identify the provider read that supplied the facts (git, plus/integrations, plus/git-github) ([#6312](https://github.com/gitkraken/vscode-gitlens/issues/6312))

### Fixed

- Preserves a confirmed GitHub.com issue deletion when GitHub reports that the issue belonged to a different repository at deletion. The result keeps the last verified issue identity and sets `deletedFromDifferentRepository` so callers can refresh by node ID without treating that address as current.

## [0.41.0] - 2026-11-21

### Added

- Adds `checkRuns` to `IntegrationManager.getPullRequestsBatch` and `getPullRequestsForBranches` for GitHub and GitHub Enterprise. With it on, each fully read row carries its head commit's individual checks (`PullRequestShape.checkRuns`: each check run or commit status with its status, conclusion, links, times, whether it has a log, and on github.com's batch read whether it is required), reading past the first 100 up to 500 and marking `checkRunsTruncated` beyond that. Each check's state is an etag input, so a check that changes under an unchanged rollup no longer compares `unchanged`, and the new `checkRuns` field-presence group says whether a row's read fetched them. Off by default, so no existing read changes its query, cost or etag (git, git-github, plus/integrations)
- Adds `IntegrationManager.getPullRequestCheckLogs` for GitHub and GitHub Enterprise: the last lines (`tailLines`, default 200) of each check's log, by the `PullRequestCheckRun.id` a `checkRuns` read returned. An Actions job returns its job log, read on Node with one REST request plus two ranged, unauthenticated storage requests downloading at most 256 KiB; any other check run returns its output (title, summary and text), 25 to a GraphQL request; a commit status answers `unavailable: 'no-log'` without a request. A check with nothing to read answers `'no-log'`, a job still running `'log-not-ready'`, a job whose log is gone `'log-expired'`, and a log the host would only serve whole that is over 20 MiB `'log-too-large'`. Targets are read in chunks of 25, up to 6 at once, with at most 4 Actions logs read at a time in each. Same result contract as `getPullRequestsBatch`; every other provider refuses (git, git-github, plus/integrations)
- Adds `IntegrationManager.getPullRequestActivity` for GitHub and GitHub Enterprise: each pull request's new reviews, inline review comments and conversation comments after a caller-held cursor, in timeline order, with each review followed by its inline comments. A first read without a cursor returns the newest `limit` items (default 30, up to 100) as a baseline; every row returns an opaque `cursor` to send back and `hasMore` when more items follow. Items are matched by when they were published (a review by its submission), so edits are not seen, and pending reviews are skipped. One GraphQL request per 25 pull requests, up to 6 at once, plus one for each page with nothing new on it (up to 4), which follow their request one after another. A missing pull request answers `notFound`. Same result contract as `getPullRequestsBatch`; every other provider refuses (git, git-github, plus/integrations)

### Fixed

- Fixes `WorktreeSummaryService` leaving a subscribed worktree's summary `dirty` on a clean tree after a short-lived untracked file, such as a build tool's temp file, when the file watcher dropped its creation and deletion as one batch, so no event read it again until some unrelated change. When the dirty flag rests on untracked files alone, the summary now reads it once more about a second later; that second read never schedules another, so untracked files that stay cost one extra read after each burst of changes (git)

## [0.40.0] - 2026-11-20

### Added

- Adds `IntegrationManager.writeIssue` and `deleteIssue` for GitHub.com. Create and edit issues, close as completed or not planned, reopen, or permanently delete with GitHub's permission. Writes use the specified connection and resolve the repository and issue before mutating them. Success returns the canonical issue identity and URL, and refusals report a typed reason (plus/integrations)

### Fixed

- Fixes a user-scoped Asana tracker read (`listIssueTrackerIssuesPage` without `includeAllAssignees`, and `IssuesIntegration.getIssuesForProjects*` with `options.user`) leaving out the viewer's tasks that are in several projects: the shared "my tasks" read filed each task under only the first project Asana lists for it, so a sprint board whose tasks are also on each customer's own board showed only the tasks that live on it alone. A task is now filed under every requested project it is in, with its section in that project as its state, read from the `Issue.projectMemberships` that `@gitkraken/provider-apis` 0.69.0 reports (plus/integrations)

### Changed

- Changes `@gitkraken/provider-apis` to 0.69.0, which also brings 0.68.0's breaking Linear changes. The Linear account core reads for the viewer now carries their avatar, and its `username` is still Linear's display name (plus/integrations)

## [0.39.0] - 2026-11-16

### Added

- Adds `GitOptions.getQuietNetworkEnvironment`, a host hook for the ssh askpass of the network reads core runs without a person present (`branches.getDefaultBranchName`, `branches.setRemoteHeadIfMissing`, `remotes.probeRemote`). They blanked `SSH_ASKPASS` per call, so behind a `ProxyJump` host that asks for a password or a code the hop's ssh sent an empty answer to each prompt, each a failed sign-in. When the hook returns an environment, core drops its own `SSH_ASKPASS*` defaults for those reads and uses the host's (`{}` means the inherited askpass); the other quiet keys stay. Without it nothing changes (git-cli)

## [0.38.4] - 2026-11-15

### Added

- Adds `paths` to `diff.getDiff` and `diff.getParsedDiff`: limits the diff to those repo-relative paths, matched literally and exactly as given (a name with glob characters matches only itself, and a backslash is a file-name character rather than a separator), batched to fit the command line, with each batch's output joined in order. A host that already holds exact names, such as the ones `diff.getDiffStatus` returns, can now read the hunks of a file whose name holds a backslash on Linux or macOS, where `uris` rewrote it to a different path and found nothing. An empty list resolves `undefined` without running git, `paths` wins over `uris`, and a rename whose two sides fall in different batches reads as a delete and an add (git, git-cli)
- Adds `literalPath` to the options of `revision.getRevisionContent`: reads `path` as a repo-relative path exactly as given, with no splitting or separator rewriting, so a host can read the bytes of a file whose name holds a backslash on Linux or macOS, at a commit or from the index. Without it a `\` is still read as a separator (git, git-cli, git-github)

## [0.38.3] - 2026-11-15

### Fixed

- Fixes `diff.getParsedDiff` (and `filterDiffFiles`) misreading the paths of some files. A path holding ` b/` (`Plan b/notes.md`) was split at the wrong place, so the file came back under a shorter path and as a rename of a longer one, and a path git C-quotes (one holding a `"`, `\`, tab or newline) kept its quotes and escapes, with the `a/` or `b/` prefix inside them. The paths now come from the `+++`, `---`, `rename` and `copy` lines, and the `diff --git` line only for a section with none of them, split where its two halves match, so a file is named exactly as `git diff --numstat -z` names it (git)
- Fixes `status.getStatus` returning an untracked, modified or renamed file whose name git C-quotes (`"u-quo\"te.txt"`) under its quoted form, so the name matched no file on disk. The status is now read with `-z`, which git never quotes (git-cli)
- Fixes `revision.getTreeForRevision` and `revision.getTreeEntryForRevision` returning the entry of a path git C-quotes under its quoted form, and splitting a path holding a tab at it. The tree is now read with `-z` (git-cli)
- Fixes `diff.getPreviousComparisonUrisForRange` not finding the file in the log of a line range when its path holds ` b/` or git C-quotes it, which read that file's paths from the same split (git-cli)
- Fixes the file lists read from `git log` (the files of `commits.getLog` and `commits.getCommit` commits and of `stash.getStash` and `stash.getStashCommitFiles` stashes, the file names of the graph's rows, and the lookups that follow a file through its history, such as `diff.getPreviousComparisonUris`) naming a file git C-quotes (one holding a `"`, `\`, tab or newline) by its quoted form, so the name matched no file on disk. Each name is now unquoted as git writes it, including a rename in which git quoted one side or both, which it writes as `old => new` rather than the compact `prefix/{old => new}`. A name holding a newline can still split a record (git-cli)
- Fixes `blame.getBlame` (and the streamed blame) naming a file git C-quotes, and the path it was renamed from, by their quoted forms (git-cli)
- Fixes `diff.getDiffStatus` leaving a created, deleted, copied or type-changed file at status `M` or `R` when git quotes its name in the `--summary` lines it reads statuses from (git)
- Fixes `diff.getDiffFiles` throwing for a created or deleted file whose name holds a tab, listing a created or deleted file whose name holds a `\` twice, and naming a renamed one with its `\` turned into `/` (git)
- Reclaims Jira Cloud and Linear discovery data for retired credentials during later cache writes, while preserving active-account last-known autolinks and rejecting delayed reads from retired sessions (integrations)

## [0.38.2] - 2026-11-14

### Added

- Adds `statMany` to `UnwatchedCacheValidatorOptions`: the stats a validation needs together for a repository are made as one call of at most 128 paths, one reading per path (`BatchedStat`), where each was a call of its own. A batch that fails is read one path at a time with `stat`, which must read a file the same way, as are all stats for 30 seconds after; failed batches count in `unwatchedValidation.statBatchesFailed.count`. Adds `StatWorkerPool` (`git-cli/exec/statWorkers.js`), up to 4 worker threads that make a batch's stats back to back, serving a batch on the calling thread while no worker is free or one is starting, and `statLocal`, which reads a path as its workers do. Adds `disposables` to `GitService.createSingleton`'s options, disposed with the service (git, git-cli)

### Changed

- Speeds up the reads `validateUnwatchedCaches` checks for a repository no `.git` watcher covers: its git dirs' stats are one batch on a worker thread rather than one thread-pool round trip each, about 1.4 ms instead of 15 ms for an idle repository with 80 worktrees. The validator now stats, lists and reads the local file system directly, as git reads it, rather than through `context.fs`. A batch counts once in `unwatchedValidation.fsCalls.count`, and a worker stuck on a hung mount holds a thread as a stuck stat did (git, git-cli)

### Fixed

- Fixes a Windows kill whose `taskkill` fails to launch keeping Node alive for 5 seconds, from a time limit that was cleared only when `taskkill` exited (utils)

## [0.38.1] - 2026-11-14

### Fixed

- Fixes git time limits and cancellation not stopping git on Windows when it waits on something other than its input, such as a remote that accepts the connection and never answers. Git for Windows' `cmd\git.exe` runs the real git as its child, and killing only that launcher left git running with the output pipes open, so the run settled only when git ended on its own. The default spawner now ends the whole process tree (`taskkill /T /F`, launched only when it kills) and reports the kill as Node does. A host `spawn` (`GitOptions.spawn`) has to end the tree itself (utils, git-cli)

## [0.38.0] - 2026-11-13

### Added

- Adds `Cache.setRepoPathRegistrar`, which has a checkout registered before its first read through `GitService.forRepo`, so a host that registers checkouts in the background no longer has a linked worktree read as a repository of its own and its reads thrown away at registration. A host sets it once it has the service, as a function that resolves the checkout's git dir through `forRepo(path).config.getGitDir()` and calls `registerRepoPath`, and that answers `undefined`, synchronously, for a path it declines. Each per-repository sub-provider method that answers only a promise then starts once the registration settles; the others (synchronous ones, async iterables, and the git dir reads a registrar makes) call straight through. Concurrent first reads share one ask, a failing registrar lets the read go ahead unregistered, and a slow one is waited on for at most 10 seconds. The watch service's gitignore filter waits the same way before it reads the shared ignore config. Adds `GitProvider.ensureRegistered` and `Cache.ensureRegistered`; a host that sets no registrar sees no change (git, git-cli)
- Adds `paths` to `diff.getDiffStatus`: limits the status to those paths, matched literally (a name with glob characters matches only itself), batched to fit the command line. An empty list resolves `undefined` without running git, `paths` wins over `path` (for the untracked files `includeUntracked` merges in too), and a file reached by overlapping paths is listed once. A rename whose two sides fall in different batches reads as a delete and an add. A GitHub repository filters its comparison by the same rule, keeping a rename whole when either side is among the paths (git, git-cli, git-github)
- Adds `renames` and `similarityThreshold` to `diff.getDiff` and `diff.getParsedDiff`: `renames: true` passes `-M` (at `similarityThreshold` or the configured one), as `getDiffStatus` always does, so the hunks agree with its list; `renames: false` passes `--no-renames`; omitted, `diff.renames` decides as before (git, git-cli)

### Changed

- **Breaking (git)** — `shouldIgnoreWorkingTreePath` (`git/watching/watcherPatterns.js`) takes a path relative to the checkout's root rather than an absolute one, and matches only whole `.git` and `node_modules` segments and a segment starting `.watchman-cookie-`: given an absolute path it would again judge the folders above the checkout. Adds `createWorkingTreeNoiseFilter(repoPath)`, which returns the check for absolute event paths under that checkout
- **Breaking (git-cli)** — `config.getConfigRegex` rejects when git could not read the configuration (the run failed to start, timed out or exited abnormally) where it answered an empty map; git's "no key matched" is still an empty map. A caller that read a failure as "nothing set" must catch it and pick its own fallback (see the fix below)
- Changes a git run that is given no input to start with stdin closed (`stdio[0]` is `'ignore'`) rather than with a pipe it never wrote to, which saves a pipe for every git process. A host `spawn` (`GitOptions.spawn`) now sees `'ignore'` for those runs, as it already did for streamed ones (utils, git-cli)
- Speeds up the untracked half of `status.hasWorkingChanges`, which worktree summaries read `dirty` from, on a checkout with a large untracked folder: git reports an untracked folder as one entry (`ls-files --directory --no-empty-directory`) rather than listing every file in it before the first one is read. The answer is the same. It applies on git 2.27 or later, where git's directory walk was reworked; older git lists every file as before. Adds the `git:ls-files:directory` feature (git, git-cli)
- Changes the cached git results (merge bases, ref and revision lookups, single-commit reads, the remotes listing) to stay cached across an index or working-tree change, which none of them read: a `git add` in one worktree, a fetch that moves no ref (`lastFetched`), or a `clearCaches` of `blame`, `diff`, `fileLog` or `tracking`, no longer drops them for every worktree of the repository. Ref, config, stash, status and worktree changes clear them as before, and a run that names `FETCH_HEAD` is never cached (git, git-cli)
- Speeds up a single-commit read (`commits.getCommit`) of a merge commit or a stash: on git 2.31 or later it diffs the commit against its first parent only (`--diff-merges=first-parent`), where `-m` had git diff it against every parent and core kept the first. The commit and the files returned are the same; older git keeps `-m`. Adds the `git:log:diff-merges` feature (git, git-cli)
- Changes `validateUnwatchedCaches` to take the first baselines of a repository's registered worktrees together: the first validation of a worktree nothing validated yet also reads the git dirs of its unwatched, never-validated siblings (up to 64 a validation), so the repository's shared entries (branch list, refs, default branch, cached git results) are cleared once, where each worktree's first read or watcher attach cleared them again and re-ran the ref listing. A sibling still checks its own git dir at its first read, against that baseline. Worktrees registered after that first validation take theirs as before (git)
- Changes `validateUnwatchedCaches` so a linked worktree registered after its repository's first validation no longer clears the repository's shared entries (branch list, refs, default branch, cached git results) at its own first validation: once the common git dir holds a reading of that worktree's HEAD, its first report clears only its own entries, costing a read of its current branch where it cost a ref listing for every worktree registered late. More than three such worktrees in one validation still clear the shared entries once, which the ref listing then re-seeds. Adds `Cache.applyLinkedWorktreeChanges` for it (git)
- Changes a change to what a repository's checkouts share (a ref moving, a tag, a remote) to evict the shared ref listing, its ref tips and tags, a remote's default branch and the cached git results once rather than once per watched checkout. Every watched checkout reports such a change, each after its own debounce, and each report evicted them again, so a read made between two reports was thrown away and repeated. A watcher's event now carries `observedAt` (`WatcherRepoChangeEvent.observedAt`, an ordinal from `nextChangeOrdinal` in `git/watching/changeOrdinal.js`, absent for a change a host injects or a rescan reports), `Cache.onRepositoryChanged` and `applyRepositoryChanges` take it, and a report skips the shared entries that an eviction after its change already dropped whole. Each checkout's own entries, and every shared entry not known to be read from git alone, are evicted by every report as before; a host that doesn't pass `observedAt` sees no change. Adds `RepoPromiseCacheMap.has` (git, git-cli, utils)
- Changes a cached git run (`caching` in `GitRunOptions`) to keep an answer that git gives as an exit code the caller listed in `expectedExitCodes`, as it keeps one that exits 0, for the same lifetime and with the same sharing of a run in flight. The base read's `merge-base` (no fork point, or no common ancestor, exit 1) and `getSymbolicReferenceName` / `getSymbolicReferenceNameOrMissing` (no upstream or no such ref, exit 1) no longer spawn git again on every read to be told "no" again; a ref, config or HEAD change clears them like any other cached result. A non-zero exit the caller did not list, a run that did not exit and a run cancelled or aborted are still not kept (git-cli)
- Changes `branches.getAheadOfBaseAfterBaseMove` to also re-measure a base that is a remote-tracking ref (`origin/main`) when the local default branch tracking it (`main`) moved: alone (a merge, a commit, a reset), keeping the previous answer, or together with the base (a pull). Every worktree measured against `origin/main` read its base in full on each such move (4 git processes each); now each spawns none of its own. The worktrees share a read of `main`'s reflog, and, unless `main` is at the base's tip, one count of the checked-out branches past `main`'s tip and one past each fork point. It answers only when `main` provably still loses to the base, because HEAD shares nothing past the base's fork point with `main`'s tip or reflog. Still read in full: a `main` that holds the branch's own commits, a `main` with an empty reflog or one that doesn't end at its tip, a base that isn't the default branch's tracking ref, another branch tracking `main` locally, an `upstream` remote's copy of the base, a shallow repository, and a rewritten base moving along with `main`; and, where counts are needed, a HEAD that no checked-out branch is at, or git before 2.41. A worktree summary still reads the base in full once its last full read is five minutes old or twenty shortcut answers back, and never re-measures an answer whose full read fell back past a read that failed inside it, which `getAheadOfBase` now marks `provisional` (git, git-cli)
- Adds `branches.getAheadOfBaseAfterCommit`, which carries a `getAheadOfBase` answer past one ordinary commit on the branch, answering it one commit further ahead only when that provably equals a full read: one `rev-list --parents` shows the new HEAD's only parent is the HEAD last read and that no tip or reflog value of a ref the base depends on reaches it. A worktree summary tries it when HEAD moved on the same branch with nothing else its base depends on moved (by the tips it was read from), in a watched worktree or one without a subscription. Each commit read its base in full (4 git processes or more); now it runs 1. The count carried must be the last HEAD's, so for a host that validates unwatched caches (`validateUnwatchedCaches`, which sets `Cache.setReadValidator`) `getAheadOfBase` on a branch checked out in the checkout read now measures every count, fork point and merge base from the branch's tip as the cached ref list gives it, the list the summary's own HEAD comes from, rather than from HEAD as git finds it, which a commit landing during the read has moved, and reports that commit as `AheadOfBase.measuredFrom` (absent for a detached HEAD, a branch the list doesn't name or place there, or git before 2.23); for any other host nothing keeps that list current, so the count is taken from HEAD as before and reports no `measuredFrom`. An answer measured from the last HEAD is carried as it is, the carried answer is measured from the new HEAD, and only one measured from elsewhere, which includes the first carry after a full read by a host that doesn't validate, costs a second process, a `rev-list --count` of the last HEAD past the base's tip. A reset or fast-forward onto such a commit is carried the same way. Still read in full: an amend, a merge, a rebase, a move onto a commit with another parent or one a depended-on ref's tip or reflog holds, several commits between reads, a detached HEAD, a base or default branch that changed, a created-from branch or `upstream` copy of a candidate that appeared, a branch with nothing counted past its fork point, a fork point off the base's history, a preferred target, the default branch measured against an upstream it contains, a commit whose subject reads as the branch's creation, and a shallow, grafted, reftable or replace-ref repository. A worktree summary still reads the base in full once it has carried an answer for five minutes or twenty shortcut answers since its last full read, and never carries an answer marked `provisional` (git, git-cli)
- Speeds up a full base read (`branches.getAheadOfBase`, which a worktree summary runs when it subscribes) by two git processes in each linked worktree. The name a branch was created from is read from the branch's reflog file rather than by `git reflog show --grep-reflog`. A local branch's upstream (`main@{u}`) is asked once in the main checkout and shared by the repository's worktrees, where each worktree asked its own, once the base read has the config listing (as a worktree summary's does). The answers are the same. Git is still asked in each worktree when its config can differ from the main checkout's (`extensions.worktreeConfig`, or a conditional include other than `gitdir:` or `hasconfig:`). It is still asked for the created-from name in a reftable repository, when the reflog file can't be read or parsed, and for a branch the cached ref list doesn't name (git-cli)
- Changes `branches.getLocalBranchByUpstream`, `tags.getTag`, `refs.hasBranchOrTag` and the branch check in `patch.applyUnreachableCommitForPatch` (and so `getBranchMergedStatus` and `refs.getReference`) to answer from the branch and tag lists the repository's worktrees share, mapping only the branch or tag they return or a predicate judges, so they no longer build and keep a worktree's own copy of either list. The answers are the same, including a worktree's current, detached or rebasing branch, and `hasBranchOrTag` now reads the tags only when no branch matched. Adds `Cache.getSharedTags`, `branches.hasBranch` and `tags.hasTag` (git, git-cli)
- Changes `branches.getDefaultBranchName` (without `local`), when `refs/remotes/<remote>/HEAD` is missing, to run `git remote set-head -a` and `git ls-remote --symref` without credential prompts and with a 10 second limit, where they could prompt and wait out a full minute. A failed attempt (the host unreachable, a login refused, the limit passed) is not repeated for that remote for a minute, or until the repository's cached default branch is dropped (a change to its remotes or branches, a close or reset): the lookup answers `undefined` from its local `symbolic-ref` read without launching either, and keeps no answer. A caller cancelling during either run now rejects the lookup, which answered `undefined` before. `Cache`'s drop stamps (`getDropStamp`, `isDroppedSince`) now cover `'defaultBranchName'`, kept per repository (git, git-cli)
- Changes a page of commits read with file details and a page size (`commits.getLog`) to have the time limit a git run has (`GitOptions.gitTimeout`, 60 seconds by default) on its first attempt, where it had none. A page that runs out of time is read again with git's default rename limit (`-l1000` after `-M`, over core's unlimited `diff.renameLimit`) and returned, so only a commit with more rename candidates than that shows its edited, moved files as a delete and an add; exact and same-name moves, and every other commit on the page, keep their renames. The single-commit read (`getLog` with a limit of one, `commits.getCommit`), which failed every time on such a commit, is read again the same way when it runs out of time. The repository then reads its pages and single commits that way for ten minutes before trying unlimited renames again. A caller cancelling is not a timeout and is not remembered, and the second read gets no limit of its own. `GitLog` carries no flag that renames were limited (git-cli)
- Changes how a repository whose main checkout and a linked worktree are both watched watches its common git dir: the main checkout's `.git` watcher now also tells the linked worktrees of the files they share (config, refs, `packed-refs`, `FETCH_HEAD`, `info/exclude`, the worktree list), so the host's `FileWatchingProvider` is asked for one watcher fewer on that directory, and each shared change is classified, the shared config read and the worktree list rescanned once rather than twice. The shared-files watcher is created only while no main checkout is watched; when one watcher takes the shared files over from the other, the outgoing one keeps telling the linked worktrees of them for a few seconds beside the new one, so a watch the host places asynchronously misses nothing in between. A polled repository likewise polls the common dir once, and a polled linked worktree now hears a change to a ref only the main checkout names, as a watched one does. Adds `isGitDirCommonPath` to `git/watching/watcherPatterns.js` (git)
- Changes `diff.getDiffStatus` to read an unborn `HEAD` (a repository before its first commit) and a root commit's missing parent (`<sha>^` against `<sha>`, as a pair or a range) against the empty tree, as `diff.getDiff` already does for an unborn `HEAD`, instead of failing; a root commit is told by having no parent (`rev-list --parents`), never from git's error text (git-cli)
- Changes `diff.getDiff` of a single commit with no `from` to diff a root commit against the empty tree instead of failing on its missing `<sha>^` (git-cli)
- Changes git diff reads to ignore a repository's `diff.noprefix`, `diff.srcPrefix`, `diff.dstPrefix`, `diff.interHunkContext`, `diff.suppressBlankEmpty` and `diff.submodule`, as they already ignore `diff.mnemonicPrefix`, and `diff.getDiff` to skip an external diff tool (`--no-ext-diff`), as `getDiffStatus` already does, so every caller gets the same hunks whatever the config: file headers keep their `a/` and `b/` prefixes, hunks join by git's default rule, a blank context line keeps its leading space, and a submodule change is a normal `diff --git` section rather than a log glued onto the previous file. This also fixes `getParsedDiff` finding no files under `diff.noprefix` or custom prefixes, numbering every line after a blank context line one too low under `diff.suppressBlankEmpty`, and reading a submodule's log as context lines of the previous file under `diff.submodule=log`, and `getDiff` failing or answering the tool's output under `diff.external` (git-cli)

### Fixed

- Fixes Jira Cloud and Linear autolinks losing known links after failed discovery or restoring older partial lists during overlapping reads. Links now follow the latest cached sites, projects, teams and organization, including site removals and renamed workspace URLs ([#6202](https://github.com/gitkraken/vscode-gitlens/issues/6202)) (plus/integrations)

- Fixes Linear autolinks keeping an incomplete team list cached for the whole discovery TTL instead of retrying discovery ([#6177](https://github.com/gitkraken/vscode-gitlens/issues/6177)) (plus/integrations)
- Fixes Jira Cloud and Linear autolinks re-reading, and waiting on, the provider on every call while the sites, a site's projects, the Linear organization or its teams can't be read whole; that set is now kept, with the last prefixes of a site that failed, and retried in the background after a minute ([#6183](https://github.com/gitkraken/vscode-gitlens/issues/6183)) (plus/integrations)
- Fixes Jira Cloud and Linear autolinks after a newer read replaces a site's project list or the team list while an autolink build is in flight: a render no longer joins the build started before the replacement, an older read landing last no longer puts its list back for the discovery TTL nor answers with it, a later build's empty fallback no longer blocks the set the retired build kept, a Jira site whose projects keep failing keeps the prefixes of its last list stored once the replacement dropped the set, and the same list read again no longer drops a complete set nor retires the build in flight ([#6184](https://github.com/gitkraken/vscode-gitlens/issues/6184)) (plus/integrations)
- Fixes a git run never settling when its output could not be decoded: output longer than the engine's longest string, a non-UTF-8 `encoding` with no `decode` configured, or a `decode` that throws. The run now rejects with that error. Before, its caller waited for good, identical runs joined it, and it kept one of the queue's process slots (utils, git-cli)
- Fixes working-tree changes never being reported for a checkout under a folder whose name ends in `.git` (a bare repository with its worktrees inside it, `app.git/feature`) or under a `node_modules` folder: the watch service matched its `.git` and `node_modules` noise filter against the whole path, so every change in such a checkout was dropped. It now judges only the path inside the checkout, and only whole `.git` and `node_modules` segments, so a tracked folder such as `fixtures/repo.git/` is reported too. `shouldIgnoreWorkingTreePath` (`git/watching/watcherPatterns.js`) follows, see Changed (git)
- Fixes a page of commits coming back empty when one of its commits changed a very large number of files (around 100,000 or more): collecting that commit's files overflowed the call stack, which failed the whole read (git-cli)
- Fixes caches that are written without a read never dropping their expired entries or holding to their capacity, so they grew for the life of the process: the config key caches (keyed by branch name, per checkout) and the copies a linked worktree keeps of answers its repository shares (merged status, contributors, branch overviews, stashes). `PromiseCache.set` now trims as `getOrCreate` does, and writes made together share one trim rather than each running its own pass over the cache (utils, git)
- Fixes a removed checkout leaving an empty cache behind in every per-repository cache it had used: `RepoPromiseCacheMap` now drops a repository's cache once an eviction empties it, so `size` counts only repositories that hold entries. One still holding an in-flight entry stays, and a new caller still joins that entry (utils)
- Fixes six reads keeping a failed git read as their answer until an unrelated change cleared it: `tags.getTags` and `refs.getRefTips` (no tags, no tips, after a ref listing that failed), `remotes.getBestRemotesWithProviders` (no remotes, after a failed remote listing), `commits.getInitialCommitSha`, `config.getCurrentUser` (no user, after a read that threw) and `contributors.getContributorsStats`. A failed read now answers as before but isn't kept, so the next call reads again; a real empty answer (no refs, no remotes, a repository with no commits yet) is still kept and costs no git process on a repeat. `getInitialCommitSha` now answers `undefined`, not an empty string, when there is none. A read of the current user that keeps failing (a bad config line, a run past its time limit) is retried after a minute, or at once when the config changes, rather than on every call (git, git-cli)
- Fixes `contributors.getContributorsStats` entries read without `since` or `timeout` never expiring: they passed an undefined lifetime that overrode the cache's default hour (git-cli)
- Fixes core's working-tree reads rewriting a checkout's index: `status.hasWorkingChanges` and `getWorkingChangesState` (which worktree summaries read `dirty` from), `diff.getDiff`, `getDiffStatus`, `getChangedFilesCount` and `getDiffForFile` each ran a `git diff` that, when a tracked file's timestamps had moved but its content had not (a formatter rewriting the same bytes, a tool touching files), refreshed the index and wrote it. That briefly held `index.lock` in a checkout where a user's or an agent's `git add` or commit could then fail, and the write came back as an index change that ran the read again. On git 2.46 or later they now run with `diff.autoRefreshIndex=false`, as `git status` already ran with `GIT_OPTIONAL_LOCKS=0`; their answers are unchanged, and git compares such a file's content on each read until a git command refreshes the index. An older git reads such a file as changed with that setting, so it keeps refreshing. Adds the `git:diff:autoRefreshIndex:off` feature and `Git.getDiffReadConfigs` (git, git-cli)
- Fixes `validateUnwatchedCaches` serving a stale branch list after an unwatched linked worktree switched branches: the branch list read from any other checkout kept showing the old branch as checked out there, until the worktree list or that worktree itself was read. The common git dir reported the move as a `worktreeHead`, which clears the worktree list but nothing shared, and only the worktree's own report cleared the rest. A linked worktree's HEAD move seen in the common git dir is now applied as that worktree's own `head` report, at the next validation in its repository, or when its watcher leaves without having reported it. Only a read from an unwatched checkout validates: for a repository read solely through watched checkouts, see the fix for a watcher's report of another worktree's checkout (git)
- Fixes four shared git reads rejecting a caller that never cancelled when the first caller to ask cancelled: `commits.getInitialCommitSha`, `getLeftRightCommitCount`, `getCommitReachability` and `getLogShas` ran their one shared git process under the first caller's abort signal, so that abort killed it and every caller riding along got a `CancellationError`. The process now stops only when every caller has aborted, and a caller that aborts is itself rejected. `Cache.getInitialCommitSha` takes the caller's `cancellation` and hands its factory the shared `signal` (git, git-cli)
- Fixes a failed `git config --get-regexp` being kept as "no matching keys": `config.getConfigRegex` now rejects when the run failed to start, timed out or exited abnormally, and still answers an empty map, kept, for git's exit code 1 (no key matched). `config.getCurrentUser` answers no user for a failed read rather than the environment or operating-system user, and keeps nothing; `config.getSigningConfig` answers its defaults for a failed read, uncached; a failed read in `branches.getCurrentBranchReference`'s default-branch fallback is not kept; and the follow-remote-HEAD step after a fetch skips a failed read and tries again after the next fetch. Adds `HoldOffMap` (`utils/holdOffMap.js`), a bounded map of keys held off for a fixed wait, which the failed-read waits here are kept in (git, git-cli, utils)
- Fixes `excludeIgnoredUris` and `getIgnoredUrisFilter` answering from gitignore rules that had since changed in a repository nothing watches: only a working-tree watcher refreshed the kept rules, so an edited `.gitignore`, `info/exclude`, global excludes file or `core.excludesFile` was never seen. Both now check the files the rules were read from, at the cost of one stat each, and reload when one changed (git-cli)
- Fixes the move of legacy `branch.*.gk-*` keys from `.git/config` into `.git/gk/config` being abandoned for good after one failed read: the empty `.git/gk/config` that marks a repository as migrated was created before the legacy keys were read, so a `git config` run that failed once left the marker behind and the stored merge bases and targets were never moved. The marker is now created only after the read succeeds, and a failed read is tried again in the next session (git-cli)
- Fixes the worktree summary service re-running the whole base read on every change in a worktree once that read had failed, file saves included, each holding one of the repository's read slots for as long as git took to fail again. A change now reads only what it affects. The base is read again at once when something it depends on changes (one of its refs, HEAD, its stored merge targets or config inputs), and otherwise with the next change once a wait is over, which starts at a few seconds and doubles with each failure in a row up to five minutes. `WorktreeSummary.stale` stays set until a base read succeeds, and a failed read of anything else still reads everything next time. A worktree read without a subscription reuses the fresh parts of its last read the same way (git)
- Fixes `maxBuffer` being ignored by git runs: `runSpawn` collected stdout and stderr without limit whatever the option said. A run given a `maxBuffer` whose stdout or stderr passes it is now killed and rejects with a `RunError` whose `code` is `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`. A run given none is unlimited, as before, and the option's documentation now says so (git, utils)
- Fixes the branch list read from a watched checkout showing a branch as still checked out in a linked worktree that had switched branches outside core, until the worktree list was read: the watcher's report of that worktree's HEAD (`worktreeHead`) cleared the worktree list and that worktree's current branch, but not the shared ref listing and branch lists that say which branch is checked out where. It now drops those for the repository, and so does core's own `worktrees.createWorktree` and `deleteWorktree`, whose new or removed worktree on an existing branch went unseen the same way. The cost is one ref listing for the repository at the next branch-list read after another worktree's checkout, however many of its checkouts are watched: each watched checkout reports the move, and a report skips the drop when one after its change already made it (`observedAt`). A branch first checked out there also has its cached base read again (`branches.getBaseBranchName`), once the next ref listing shows it there, where it stayed "no base" for up to five minutes. An empty `movedWorktrees` passed to `Cache.onRepositoryChanged` or `applyRepositoryChanges` is now taken as naming no worktree known, as when it is absent (git, git-cli)
- Fixes a hung `git ls-files` leaving `status.hasWorkingChanges` (its untracked check), `getWorkingChangesState` and `hasConflictingFiles` waiting until the status read's backstop, twice the git timeout, gave up on it. The two streamed checks (`ls-files --others` and `ls-files --unmerged`) now carry the limit a git run has (`GitOptions.gitTimeout`, 60 seconds by default), kill git when it passes, and reject with the `CancellationError` (reason `timeout`) a timed-out run rejects with (git-cli)
- Fixes ignore rules going stale after a nested `.gitignore` that matches its own rules (one containing `*`, say) was edited or deleted. The working-tree watcher skipped a change to a nested `.gitignore` when the file itself read as ignored, so the old rules kept hiding changes; it now skips one only when its directory is ignored, as git does (git)
- Fixes a git read cancelled partway through its output being returned, and sometimes kept, as a complete answer. A page of commits came back short with no more to load, a file's history or contributors list was served cut short to later callers, and a commit graph refresh replaced the window with a truncated one. A stream whose caller aborts now rejects with a `CancellationError`, as a run does, so a host that cancels such a read gets that rejection where it got a short result; a reader that stops early still ends quietly, a cancelled graph page keeps its rows and reports more to load, and a contributors read that ran out of its own time now says `timedout` rather than `cancelled` and is not kept. A stream its own time limit or an outside SIGTERM killed now rejects with a `CancellationError` too (reason `timeout` or `unknown`, wrapping the `CancelledRunError` it rejected with before), as a run does, so a page of commits that runs out of time outside the rename fallback rejects where it answered `undefined`; a reader that already stopped still ends quietly when git is killed afterwards. A git error after a reader stopped early, which nothing awaited, no longer surfaces as an unhandled promise rejection; it is still logged, and a reader that breaks out of `git.stream` itself still gets it (git-cli)
- Fixes a caller that never cancelled getting a `CancellationError` from a read every earlier caller had abandoned. Once all of them cancelled, a linked worktree's next caller of a read it shares with its repository (tags, remotes, worktrees, stashes, contributors, branch overviews, merged status) started a fresh read but was still handed the worktree's copy of the abandoned one, and `commits.getLogForPath` could serve such an entry too. A worktree's copy is now reused only while it was made from the shared read in use, and `PromiseCache.get` and `PromiseMap.get` no longer return an entry in flight whose callers have all cancelled (utils, git)
- Fixes `ops.pull` announcing every local and remote-tracking branch as possibly moved: it named no ref, so a host had to refresh each worktree of the repository in full after any pull, and every worktree's summary checked its refs' tips again. A pull now reads the refs it may move before and after it runs, as a fetch does (every local branch, tags, the stash, and what the remotes' fetch refspecs store; two `for-each-ref` processes, plus one `git config` read of the refspecs when it isn't cached yet), and names those that moved: a fast-forward of `main` names `refs/heads/main` and `refs/remotes/origin/main`, so the other worktrees hear only those, and the ones following neither skip their refresh. A ref kind nothing moved is left out, a tag the pull fetched is announced as `tags`, by name, the stash an autostash left when restoring it conflicted as `stash`, and a fast-forward-only pull of a branch checked out nowhere names that branch, as `fetch` does. A pull that leaves HEAD detached (a rebase that stopped on a conflict) also announces `worktrees` and `worktreeHead`, as a checkout does, so the other worktrees stop showing its branch as checked out there, and a pull that rewrote the HEAD file (a rebase that replayed commits) announces `worktreeHead` too, since its siblings' watchers report that rewrite; both are told from the HEAD file read before and after the pull, with no git process, so they hold whichever way the pull was configured to rebase. When either read fails, or a ref of no kind an announcement can name moved, the pull announces its branches unnamed, as before. A fetch's or pull's second read no longer joins an identical one started before the write, which answered as if nothing moved, so the fetch announced nothing (git-cli)

## [0.37.1] - 2026-11-10

### Fixed

- Fixes GitHub/GHE pull request text searches for exactly open and merged matches filling their ten-result limit with open pull requests before considering merged ones. This combination now selects and combines matches newest-created first, overriding unquoted `sort:` qualifiers in the search text. Other state combinations and the filtered, paged search keep their existing behavior ([#5980](https://github.com/gitkraken/vscode-gitlens/issues/5980)) (plus/git-github)

## [0.37.0] - 2026-11-10

### Added

- Adds `getBranchReflogWork` to `utils/branch.utils.js`: from a local branch's reflog (newest first, as `refs.getReflogEntries` reads it), whether the branch has work authored on it (`'work'`), was created here and never had any (`'none'`), or can't be told (`'unknown'`: an empty or expired reflog, or a branch created from the same-named remote branch). Every entry counts as work except a move that adds none: the branch's creation, a reset or rename, a fast-forward merge or pull, a fetch, a clone, or a rebase that replayed nothing. It tells a branch whose work was fast-forward merged apart from a new one, which `getBranchMergedStatus` reports alike, as merged (git)
- Adds `getBranchLandedState` to `utils/branchLanded.utils.js`, with the `BranchLandedPullRequestCandidate` and `BranchLandedState` types: from a branch's tip sha and its pull requests, whether its work landed through a merged pull request. The head sha decides, never recency: an open pull request at the tip means the branch is live (`live`), a merged one at the tip means it landed, and otherwise the merged pull request with the fewest new commits decides between landed (none) and a successor (some). A pull request without a head sha never decides (git)
- Adds `cancellation` to `IntegrationManager.searchPullRequestsPage`: aborting it cancels the request in flight, a retry waiting to be sent and any page a page-number walk still has to read, and the read rejects with a `CancellationError` rather than resolving as a failed or empty page (plus/integrations)

### Changed

- **Breaking (plus/git-github, plus/integrations)** — On GitHub/GHE the filtered pull request search (`searchPullRequestsPage`) holds at most 20 pull requests a page across all of its relationship × state facets in the full shape, and 100 in the `summary` shape, split evenly across the active facets (at least one each), and `itemsPerPage` can only lower a facet's share. The full-shape default was 30 per facet with an explicit maximum of 100, so a single-facet page now holds up to 20 rather than 30 (or 100), a 3-relationship search 6 per facet rather than 30, and an explicit `summary` size of 100 over two states 50 per facet. GitHub gives up on a page it can't build in about 11 seconds, answering 502/504 with an HTML gateway page, and the time grows with the pull requests the page selects: measured on `org:microsoft is:pr is:open`, 20 full rows took 5 to 7 seconds while 30 failed in some runs and 100 in every run. A page with more to read always carries a `cursor`; a smaller page is not the last one and carries no warning, and `page.itemsPerPage` reports what came back. Size a list from `hasMore`/`cursor` and `page.itemsPerPage`, never from the size you asked for ([#5978](https://github.com/gitkraken/vscode-gitlens/issues/5978))

### Fixed

- Fixes the filtered pull request search on GitHub/GHE failing after about 35 seconds whenever GitHub's gateway timed out building a page, by sending the same expensive request three times. A page whose request gets a 502/504 is now asked for once more at half its size (unchanged once it is one row per facet), and a second gateway failure fails the read (warning + `fetchFailed`, as before) instead of a third identical request. A page that recovers is smaller but no facet skips or repeats a row, since every facet resumes from the last row it served, and the rest of the walk keeps the halved size so its later pages don't time out first; the reduced size travels in the cursor. Other transient failures (503, a network failure) retry unchanged as before ([#5978](https://github.com/gitkraken/vscode-gitlens/issues/5978)) (plus/git-github)

## [0.36.0] - 2026-11-09

### Added

- Adds `revision.getTrackedFilesRaw`, the whole index listing as the raw bytes `git ls-files -z` prints (an unmerged path once per stage), for a host that parses it elsewhere, such as in a worker, instead of having `getTrackedFiles` split and dedupe it into strings on the calling thread. Rejects when git fails, and with a `CancellationError` when aborted (git, git-cli)
- Adds `branches.getCurrentHead`, which reads what a worktree has checked out (`GitCurrentHead`: the branch, or the one a paused rebase is rebasing, read from the rebase's own `head-name`; with `sha: true`, the commit; and whether a rebase is paused) fresh on every call, from the worktree's own `HEAD` file, falling back to `git symbolic-ref` when that file can't say (a reftable repository, a symlinked `HEAD`, or a branch that is itself a symbolic ref). It never reads or fills core's current-branch caches, so it answers right after a checkout no watcher has reported yet, and never walks the index as a status read does (git, git-cli)

### Fixed

- Fixes two identical git runs in flight at once sharing one process when one asked for text and the other for raw bytes or another encoding, which handed one of them output of the wrong type; a raw-bytes run is now never shared, so a caller that transfers its buffer to a worker can't empty another caller's (git-cli)

## [0.35.0] - 2026-11-08

### Changed

- **Breaking (plus/git-github, plus/integrations)** — GitHub.com pull request reads no longer select merge-queue data unless the host opts in with `ConfigProvider.getPullRequestReadOptions` (`{ mergeQueue: true }`; `GitHubApiConfig.getPullRequestReadOptions` for a `GitHubApi` built directly), or per read with `mergeQueue` on `listPullRequestsPage`, `searchPullRequestsPage`, `getPullRequestsBatch`, `getPullRequestsForBranches`, `sweepPullRequests` and `sweepClosedPullRequests` (`true` selects it, `false` doesn't, omitted follows the host; the host-cached point reads follow the host alone, and a repo-scoped list or sweep goes through provider-apis, which selects none). Without the selection (`mergeQueue: false`, or neither the read nor the host asking for it), rows carry no `mergeQueue`, `mergeQueueRequired` or `mergeQueueRemoval`, `getPullRequestFieldPresence` answers `mergeQueue: 'not-requested'`, the etag cheap check selects no queue state, and no pull request's etag carries queue state or a removal (so a pull request joining, moving through or leaving a queue, or joining and being removed between two checks, no longer reads as changed), and reads cost what they did before 0.34.0 (the `timelineItems(last: 1)` connection, one rate-limit request per row, is gone: e.g. a 30-row full search page is 1 point instead of 2 and a 25-branch `getPullRequestsForBranches` chunk 10 instead of 13). `getMergeQueueEntriesForBranches`, `enqueuePullRequest` and `dequeuePullRequest` are unaffected. A read with merge-queue data adds a marker to every etag it computes, so an etag stored by a read made the other way compares changed once and is read in full again, as does every 0.34.0 etag once a read selects the data. A read without it computes the etag it did before 0.34.0, so under such a read a held 0.34.0 etag of a pull request that wasn't queued or removed still compares unchanged, and its row keeps the merge-queue fields it was read with until it next changes

## [0.34.0] - 2026-11-08

### Added

- Adds `mergeQueue` (`PullRequestMergeQueueEntry`) to pull requests read from GitHub.com, set while a pull request waits in its base branch's merge queue: its `state` (`PullRequestMergeQueueState`), `enqueuedAt`, `estimatedMergeAt` when GitHub gives an estimate (GitHub's time remaining, fixed to a date when the pull request is read, so a held entry counts down; it may be past on an entry held a while), and the queue's `url`. A queued pull request's `state` stays `opened`. Field presence gains a `mergeQueue` group, `fetched` wherever `stack` is and `unavailable` on GitHub Enterprise, which isn't asked for it, and on every other provider; absent `mergeQueue` means not queued only where that group is `fetched`. Adds `isPullRequestInMergeQueue` to tell whether an open pull request is queued. On GitHub.com a queued pull request's batch-read etag also covers its queue state and enqueue time, which GitHub changes without moving the update time, with no `etagIncludes` needed; the cheap check selects them there, and a pull request that isn't queued keeps exactly the etag it had before, under any `etagIncludes` (git, plus/git-github, plus/integrations)
- Adds `position` (1-based, in enqueue order) to `PullRequestMergeQueueEntry`, and `mergeQueueRequired` and `mergeQueueRemoval` (`PullRequestMergeQueueRemoval`: GitHub's raw `reason` and `removedAt`) to pull requests read from GitHub.com, all under the `mergeQueue` field presence group. `mergeQueueRemoval` is set only while the pull request's latest merge-queue event is a removal that didn't merge it; adds `getPullRequestMergeQueueRemovalKind` to classify its reason (`failed`, `manual`, `other`) and `isPullRequestMergeQueueRemovalCurrent` to tell whether it still describes the pull request (open, not queued, not updated since). The read selects one more connection per pull request (`timelineItems(last: 1)`) against github.com, costing one more rate-limit request per row. On GitHub.com a removed pull request's batch-read etag also covers its removal time, so a pull request that joined and left the queue between two checks reads as changed; any other pull request keeps exactly the etag it had, under any `etagIncludes`. On upgrade, a pull request whose latest merge-queue event is already such a removal gets a new etag once, so a stored etag reads it as changed one time (git, plus/git-github, plus/integrations)
- Adds `GitHubApi.enqueuePullRequest` and `dequeuePullRequest`, which add a pull request to its merge queue at the expected head and remove it, on GitHub.com only, answering a `PullRequestMergeQueueActionResult`: `queued` (with the new entry), `dequeued`, or `failed` with a `PullRequestMergeQueueActionFailureReason` (`already-queued`, `head-changed`, `not-allowed`, `permission`, `unsupported`, `unknown`) and GitHub's message, for logs. A FORBIDDEN refusal is the account's `permission` and doesn't prompt to re-authenticate. Neither is ever retried. `GitHostIntegration` gains `enqueuePullRequest` and `dequeuePullRequest` beside `mergePullRequest`, answering `unsupported` on every other host; like `mergePullRequest`, it is reachable through neither `index.js` nor `lite.js` (plus/git-github, plus/integrations)
- Adds per-repository trust: `GitOptions.isTrusted` now takes the path a run targets (`(repoPath: string) => boolean`) so a host serving several repositories can refuse one while the others run. A refused path rejects with `WorkspaceUntrustedError` before any git process starts, for `run` and `stream` alike. The path is the run's `cwd` resolved to an absolute, normalized path (the process's working directory when it has none or an empty one), so a `..` segment can't lead it out of a trusted folder, and, when a run re-scopes itself with `-C`, that target too, even behind a global option that takes a separate value such as `--attr-source`; an absolute `-C` target is asked about alone, since git applies it before reading anything, so the starting directory isn't. A working directory that no longer exists (the process's own was deleted) refuses with `WorkspaceUntrustedError`, and `WorkspaceUntrustedError.path` carries the path the host refused (none for that case). A run that moves its repository another way is asked about where it moves it as well: a leading `--git-dir` (the git dir path itself, so `/repo/.git` for a host that trusts `/repo`) or `--work-tree`, and `GIT_DIR`, `GIT_COMMON_DIR` or `GIT_WORK_TREE` in the run's own `env` (every key spelling one, without regard to case), each resolved against the directory the run ends up in, and one refused path refuses the run. Only an answer of exactly `true` trusts; a predicate that returns anything else refuses, and no predicate trusts every path. The config provider's no-git fallbacks (`getRepositoryInfo`'s empty answer, reading git dirs without git) apply per repository. A trusted bare repository inside a refused folder still resolves as bare, rather than rejecting. A refused path's fallback git dir and its current user aren't kept, and `onGitDirResolveFailed` doesn't fire for it, so once the host trusts the path the next call reads them; a host that starts trusting a path should still reset that repository's caches, since nothing tells core the answer changed. `CliGitProvider` and `createCliGitService` now keep a host's `gitOptions.isTrusted` instead of overwriting it; a `context.workspace.isTrusted` flag still wins and answers for every path, so a single-workspace host such as VS Code behaves as before. Adds `Git.isPathTrusted(repoPath)` (git-cli)
- Adds `validateUnwatchedCaches` to `createCliGitService`, off by default: before a read of a cache that only a change report, core's own writes or an explicit clear drops in time (branches, current branch and its reference, refs and their tips, tags, remotes, worktrees, stashes, gk config, paused operation, and the best remotes, default and base branch names, merge targets, branch metadata, initial commit and resolved revisions derived from them, commit counts, reachability, branch overviews, contributors, the current user, the ahead-of-base and gitignore config listings, and the git runs core caches, many keyed by ref names), a repository whose `.git` directory nothing watches has the files a watcher would report statted, with its ref directories and worktree admin entries listed, and what moved applied as a watcher event would, at most once per 250ms per repository; a watched repository costs nothing. A repository is validated even when nothing resolved its git dir yet, which is then read from its own files without running git (one only git can answer for, as a bare repository or a submodule, isn't validated until a read resolves it, and its files are looked at again for it only every 30 seconds), and adding, removing or changing a worktree under an `ignoredWorktreeFolders` folder clears nothing. A read waits at most 1000ms for those stats (`validateUnwatchedCaches: { timeoutMs }` changes it) and is then served from the cache as is, its reads not waiting again until that validation settles; the stats run one at a time per repository and two at once overall, and one outstanding past that timeout stops counting against the two, so a hung mount doesn't stop other repositories' validations, while the stats hold no more than all but two of Node's file-system threads (`UV_THREADPOOL_SIZE`, default 4; the validator's `maxFsThreads`), so at the default pool size two hung stats still stop them. A linked worktree's first validation reports only what its own git dir can, leaving the shared entries to the common git dir's. A path that can't be read counts as moved as it becomes unreadable and again once it reads, and a directory that can't be listed (or a ref folder nested too deep for one validation) is listed again at the next validation, so neither clears every cache on each read. Built from `UnwatchedCacheValidator` (`watching/unwatchedCacheValidator.js`), which validates again as a watcher attaches and, as one detaches or at the next validation once it is suspended, applies what moved in a common git dir that a sibling's validation left to it; `RepositoryWatchService.isRepoWatched` and `onDidChangeRepoWatched`, which tell when a repository's `.git` directory starts and stops being watched (a repository whose watch session is suspended counts as unwatched meanwhile, without being announced); `Cache.setReadValidator`, which registers what runs before those reads (and, as its second argument, what it costs, which `Cache.getResourceUsage` reports: `UnwatchedCacheValidator.getResourceUsage` counts the validations run and those that cleared anything, the reads served as is after a timed-out wait, the git dir lookups and file-system calls, the calls stuck on a hung mount and the git dirs kept, under `unwatchedValidation.*`), with `Cache.validateBeforeRead` for a read made without the cache's wrappers; and `ConfigGitSubProvider.resolveGitDirWithoutGit`, which caches a git dir read from a repository's own files, never running git (rejecting when its answer may differ if asked again soon: a read that failed in a way that may pass, as a share that timed out, or a repository closed mid-read). `GitDirProbeTarget` takes an `isRacy` option, under which a reading too recent to trust counts as moved at the next poll, given the path it was read from; the validator trusts a whole-second reading once two seconds passed since it first saw it, so a file system whose clock runs ahead of ours doesn't have every reading counted as moved (git, git-cli)

### Fixed

- Fixes `getCommitReachability` keeping the tags a commit is reachable from across a tag created or deleted: a `'tags'` change now clears the reachability cache too, as a branch change does (git)

## [0.33.0] - 2026-11-06

### Added

- Adds `Cache.getDropStamp` and `Cache.isDroppedSince`, with the `DropStampedCacheKey` type, so a read can tell that a `'currentBranchReference'` or `'currentUser'` entry it would cache was dropped while it ran; `getDropStamp(key, repoPath)` gives the stamp of that entry's last drop, to key a read shared by calls with no drop of it between them (git)
- Adds `WatcherRepoChangeEvent.movedWorktrees`: for a `'worktreeHead'` change, the admin ids (the `<id>` of `.git/worktrees/<id>`) of the linked worktrees whose `HEAD` moved outside core's own writes, `undefined` when any linked worktree's may have. `Cache.onRepositoryChanged` and `Cache.applyRepositoryChanges` take it as `options.movedWorktrees` (`applyRepositoryChanges` also takes `options.announced` for core's announcement of its own write), `WatcherRepoChangeEvent.with` takes it as a third argument, `AnnouncedRepositoryChanges.movedWorktrees` and `noteSelfWrite`'s `options.movedWorktrees` name the linked worktrees a write moved, `Cache.getLinkedWorktreeId` gives a registered linked worktree's admin id, and `utils/repository.utils.js` exports `parseWorktreeAdminPath` and `getWorktreeAdminId` (git)

### Removed

- **Breaking (git)** — Removes `getPathFromProviderIdentity` from `models/repositoryIdentities.js`: nothing called it, and it doubled the path for the identities the pull request and issue builders make, which set `repoOwnerDomain` to `repoDomain`

### Fixed

- Fixes `getGitDir` answering a checkout's old git dirs after it was unregistered while they were being read: the read put its answer back, so a path re-created as another repository's checkout, or one that vanished mid-read and fell back to `<path>/.git`, kept the old answer until it was unregistered again. A read in flight across `unregisterRepoPath` or `Cache.reset()` now answers only its own caller, and a call made after either reads again rather than joining it. `Cache.getCloseGeneration` now advances on `reset()` for every path, one never registered included (git, git-cli)
- Fixes `getBranch(path, name)` placing a branch at `path` after `path` switched away from it, when only a `'branch'` eviction followed the checkout (a paused rebase, merge or revert, or a caller's own `evictCaches(path, 'branch')`), so the shared branch list wasn't read again. A branch that isn't current at `path` but that the list places there now has `worktree: false` (unless `path`'s current branch couldn't be read), so from the main checkout that branch is a new object rather than the shared list's own, and `getBranch` names `path` for its current branch even when the list places that branch in another worktree. No refs are read again. `getBranches` keeps the list's placements, as it already did for the current branch, since they are how a stale list is noticed against `git worktree list`, so for such a branch `getBranch` no longer answers exactly as `getBranches` does; until a `'branches'` eviction, `getBranches` and another worktree's view keep the worktree the last list read gave a branch (git-cli)
- Fixes `getCurrentUser` keeping the old user after a config change that landed while the user was being read: the read put its answer back after the `'config'` eviction had dropped it, so the old user (or "no user") stayed cached until the next config change. A read in flight across a `'config'` or full eviction, `unregisterRepoPath` or `Cache.reset()` now answers only its own caller, and a call made after the drop reads again rather than joining it (git-cli)
- Fixes `getBranch()` naming the branch a linked worktree left after a checkout there that only another worktree's watcher saw (reported as `'worktreeHead'`), which cleared only the worktree list, so the worktree's current branch, including one a ref listing seeded for an unregistered worktree, stayed until something else evicted it. A watcher's report of `worktrees/<id>/HEAD`, or of an entry added or removed, now names the worktree (`movedWorktrees`), and a registered worktree it names is cleared as its own `'head'` change would clear it; no other worktree is touched. A report that can't name one (a rescan, an overflow) drops the current branch reference, current branch and branch list of each linked worktree but the reporter, and one naming a worktree that isn't registered drops those of the unregistered worktrees the repository's latest ref listing reported; either way the main checkout's are kept, as is everything the worktrees share, and a listing read before the report no longer seeds what it dropped. An unregistered worktree also loses its current branch once its repository's ref listing stops reporting it, or the repository's last checkout is unregistered, since no report could find it after. Core's own writes (a checkout, rebase or bisect step, a worktree added or removed) name the worktree they moved, so they drop no other worktree's, and a checkout outside core in another worktree landing at the same moment is no longer taken for the write's echo (git, git-cli)
- Fixes `getDefaultWorktreePath` answering from a checkout's old git dirs when called after the checkout was unregistered while an earlier call was still reading them: the later call joined the earlier one rather than reading again (git-cli)
- Fixes GitLab's `searchPullRequests` ignoring `options.repos` and searching the whole instance: a search scoped to repositories now searches each one's project (by its whole URL-encoded path, so a nested group's too), interleaves the projects' results by relevance, drops duplicates and keeps the single search's cap of 20. A project that's gone contributes nothing, one that fails is skipped with the others still answered, and the search rejects only when every project fails (plus/integrations)
- Fixes `getGitLabPullRequestIdentityFromMaybeUrl` keeping only the last two segments of a merge request URL's project path, so a nested group's `acme/platform/kepler` came back as `platform/kepler`: the whole path before `/-/merge_requests/<n>` is now the project, less a host. Adds `splitOwnerAndRepo`, which splits a GitLab project path at its last slash (plus/integrations)
- Fixes the GitLab remote provider's autolinks, file links and cross-fork merge requests for repositories in nested groups: `acme/platform/kepler#12` linked as `platform/kepler`, `parseRemoteFileUri` returned `undefined` for a nested group's file URL, and a merge request from a fork into `acme/platform/kepler` looked up project `acme/platform` for its target. Each now takes everything before the last slash as the owner (git)
- Fixes `Git` remembering a failed git lookup for the rest of the process: once the locator rejected (git not installed yet, a transient spawn failure), every `path()`, `version()` and `run()` rejected with that error until restart. Callers in flight together still share one lookup, and the next call looks again (git-cli)
- Fixes `RepositoryWatchService` dropping the working-tree changes it held while a repository's gitignore filter loaded, when that load failed. They're now replayed through the filter as after a successful load; a filter that failed to load keeps the rules it had and errs toward "not ignored" (git)
- Fixes an integration that disconnected itself after too many failed requests never firing `onDidChangeConnectionState` or the `connection.onStateChanged` hook: consumers kept treating it as connected, and when it reconnected the `connected` event was swallowed as a repeat. It now fires `disconnected`, and still doesn't persist the disconnect, so the integration reconnects on the next start (plus/integrations)

## [0.32.0] - 2026-11-05

### Changed

- **Breaking (git, git-cli)** — `config.getRepositoryInfo`, `config.getGitDir` and `GitService.validateRepo` reject when git gives no answer: it ran past its time limit (a `CancellationError` with reason `timeout`), was killed, or couldn't start in a folder that exists (a `GitError` whose `exitCode` isn't 128, which is what git exits with when it refuses). They resolved as if git had said the path wasn't a repository, so a caller that treats `{ valid: false }` or `[]` as that answer now also needs to handle a rejection. What git itself refuses still answers as before, with `[]`, `{ valid: false }` and a kept `<path>/.git`: not a repository, an invalid `.git` file, a linked worktree whose git dir is gone, an unreadable config. So does a path that isn't a folder, and an unsafe repository still answers `[false]`. `Git.rev_parse__show_toplevel` and `Git.rev_parse__work_tree_of_git_dir` reject for the same reasons (git, git-cli)

### Fixed

- Fixes a git timeout, a killed git or a failed spawn while resolving a git dir leaving a checkout on the wrong one for good: `getGitDir` kept `<path>/.git`, which is a file in a linked worktree, with no common git dir, until the checkout was unregistered or the cache was reset, so a watch on it followed the wrong path and `.git/gk/config` reads and writes went to the wrong place. This reached only the layouts `getGitDir` asks git about, such as a worktree inside another repository's working tree, a submodule or a bare repository. It now keeps nothing, so the next call reads again, and `onGitDirResolveFailed` no longer fires for it. Reads and writes of `.git/gk/config` report this as they do any other failed read or write, rather than rejecting: a read answers empty without being kept and a write is skipped, or rejects with `throwOnError`, and the legacy config migration waits for a later read (git-cli)
- Fixes `getRepositoryInfo` and `Git.rev_parse__show_toplevel` answering for the wrong repository when a read after their first got no answer: a bare repository could resolve to the repository around it, and a `.git` folder could resolve as a bare repository, either of which a host could register. They now reject. So does the bare clone check in an untrusted workspace, which went ahead without it when git gave no answer (only a `Git` given to `CliGitProvider` without a trust check can reach it) (git-cli)
- Fixes a run hanging for good once git couldn't be located: a failed run left its entry behind, and an identical run after it waited on that entry rather than rejecting (git-cli)
- Fixes `WorktreeSummaryService` leaving a worktree with no summary until its last subscriber left when finding its git dir failed in a way other than a timeout, since with no watch placed no event could read it again: a reader now tries the start once more, however it failed (git)

## [0.31.0] - 2026-11-06

### Added

- Adds `milestone` to `IssueOrPullRequest` (so to issues and pull requests) and a trailing `milestone` constructor parameter to `Issue` and `PullRequest`: an `IssueMilestone` with `id`, `title`, `state` (`open`/`closed`), `dueDate` and `url`, `null` when the read asked and the item has none, `undefined` when it didn't ask. GitLens' own GitHub/GHE issue and pull request fragments select it, and the provider-apis rows map the one GitHub, GitLab and Linear (a project milestone) already normalize. `id` is the GitHub node id or GitLab global id, unique on the host, never the per-repository number. Adds a `milestone` field presence group for issues and pull requests: `fetched` on every GitHub/GHE read, on GitLab's provider-apis reads and on Linear, `not-requested` on GitLens' own GitLab merge request reads and GitLab's account-wide issue read (its REST normalizer drops it), `unavailable` elsewhere. `serializeIssue` and `serializePullRequest` copy it (git, plus/git-github, plus/integrations)

### Changed

- **Breaking (plus/integrations)** — `refs.head.repo` and `refs.base.repo` on GitLab's `getPullRequest` and `searchPullRequests` rows hold the repository's name rather than its whole path, on flat paths too: `r`, was `group/r`. The whole path sat beside an owner that was already the namespace, so `getRepositoryIdentityForPullRequest` named `group/group/r`; it now names `group/r`, and these rows match the provider-apis rows. A consumer using either field as the whole path should join `owner` and `repo`

### Fixed

- Fixes GitLab's `getPullRequest` and `searchPullRequests` naming the wrong repository for a merge request in a nested group: `acme/platform/kepler` read as owner `acme` and repo `platform`, dropping `kepler`. `repository` now carries owner `acme/platform` and repo `kepler`, as `resolveRepository` and the provider-apis reads do. `getPullRequestForBranch` and `getPullRequestForCommit` named `repository` however the caller split the path, which for a remote's descriptor is owner `acme` and repo `platform/kepler`; they now name the same owner and repo as the other reads (plus/integrations)

## [0.30.0] - 2026-11-05

### Changed

- Changes `getGitDir` to walk the folders above a checkout once for all the checkouts in one folder resolved within a few seconds of each other, rather than once each, when deciding whether a repository above could track the checkout as a submodule. The git dir and common git dir it reports aren't affected. A checkout resolved within those seconds can take a sibling's answer from before a superproject was created around them, and so report no `parentUri`. As before, `getGitDir` keeps each checkout's answer until it is unregistered or the cache is reset, so a superproject created after a checkout was resolved isn't seen either way. Adds `Cache.superprojects`, cleared wherever `gitDir` is, and an optional `superprojects` cache to `readGitDirs` (git, git-cli)
- Changes `getBranch`, with or without a name, to answer from the branch list a repository's worktrees share and copy only the branch it returns, rather than keeping a copy of the whole list for each worktree it was asked about, so memory for these reads no longer grows as worktrees times branches. It answers as `getBranches` does for that worktree. A named read from a linked worktree now returns a new object on each call, where it returned the same one until the list was read again; from the main checkout, a branch that isn't current is still the shared list's own object. `getBranches` still keeps a list for each worktree it is asked about. Adds `Cache.getSharedBranches`, which reads that shared list, and `Cache.isSharedBranchesKept`, which tells whether a list it returned is still the cached one, so a current branch answered from a list that was refused isn't cached; in a repository with no commits, where the list is never kept, the current branch is now cached rather than read again on every call (git, git-cli)
- Changes `Cache.setCurrentBranchReferenceIfAbsent` to take the ref record the reference was read from (a record from `Cache.getRefs`), rather than the whole listing, and to seed only when that listing started after the worktree's reference was last dropped, so a listing read across a checkout no longer brings the old branch back. A record from a copy of the listing still seeds; a record `Cache.getRefs` didn't return seeds nothing (git)

### Fixed

- Fixes `WorktreeSummaryService` treating a git command that ran past its time limit, or was killed from outside, as a caller cancelling, which dropped the read. A first read cut short that way left the worktree with no summary and no error, so every `getSummary`/`getSummarySnapshot` threw a bare "No summary available" until some git event queued another read. It now counts as the read's failure: a reader with no summary to answer reads once more, joining a read in flight, then rejects with the `CancellationError` (reason `timeout`) if that read is cut short too; a new subscriber reads once more too. A refresh cut short that way now marks the value `stale` and fires once, as any failed refresh does, where it left the value looking current without the change it was reading until the next event; the next event reads everything. A base read cut short fails only the base, as any failed base read does, so the summary still comes back with the other fields, `stale`, and a cut-short read of the base's config inputs or a remote's `HEAD` symref counts as unknown, where either dropped the whole read. A reader's own cancellation still rejects only that reader, as a cancellation, and aborts no read (git)
- Fixes `IntegrationManager.resolveRepository` reporting every GitLab repository in a nested group as `renamed: true`, on gitlab.com and self-managed: the remote split `acme/platform/kepler` into owner `acme` and name `platform/kepler` where the provider names owner `acme/platform` and name `kepler`, and the two were compared part by part. It now compares the whole path (ignoring case), so `renamed` is `true` only when the path the provider answers with differs. GitLab's lookup doesn't follow a renamed or moved path, so a stale GitLab remote still resolves as `not-found` (plus/integrations)
- Fixes `IntegrationManager.resolveRepository` misreading a remote URL with a trailing slash, which git accepts: GitLab resolved it as `not-found` and Bitbucket Cloud as `renamed: true`. The slash is now dropped before the path is read (plus/integrations)
- Fixes a worktree read before it was registered keeping its own copies of what its repository's checkouts share (branch list, refs, tags, the `.git/gk/config` reconcile baseline and so on) after `registerRepoPath`, where nothing reads them again: registering it now drops them, and a read still in flight at that point no longer puts back the `.git/gk/config` baseline or merge target tracking under its own path (git)
- Fixes `getBranch()` and `getBranches()` naming the old branch as current after a `'branch'` eviction (a rebase, merge or revert that pauses, or a caller's own `evictCaches(path, 'branch')`) when that worktree's branch list was cached, since only a `'branches'` eviction cleared it. A `'branch'` eviction now drops that worktree's list and keeps the list its repository's worktrees share, so it reads no refs again; until a `'branches'` eviction, `getBranches` marks the new current branch, and every other branch, with the `worktree` the last list read gave it (so `false` for a branch that wasn't checked out then), while `getBranch` names the worktree for the current branch. A repository-wide `clearCaches(undefined, 'branch')` drops every worktree's list too, and a read issued after the eviction no longer joins one already in flight (git, git-cli)

## [0.29.0] - 2026-11-04

### Added

- Adds Asana as an issue integration (`IssuesCloudHostIntegrationId.Asana`): an `AsanaIntegration` with workspaces as resources and their unarchived projects as projects, tasks mapped to the shared issue shape (open is incomplete, closed is completed), "my issues" read per workspace from the tasks assigned to the user, cloud auth via the shared provider, Asana issue entity identifiers keyed by workspace for branch associations, the `gl-provider-asana` glyph, and Asana in the supported cloud-integration descriptors/lists. Asana's task list can't be ordered, so it advertises no issue sorts, and a tracker read scoped to the user reads the user's tasks once per workspace and splits them into its projects (plus/integrations)
- Adds `trimTrailingSlashes` to `utils/path.js`, trimming every trailing `/` where `trimTrailingSlash` trims one, in a linear scan (utils)
- Adds a repository's fork status and parent to the identities `IntegrationManager.resolveRepository` returns, by bumping `@gitkraken/provider-apis` to 0.67.0: `isFork` and `parent` are now set for GitHub, GitHub Enterprise, Bitbucket Cloud, Bitbucket Data Center and Azure DevOps, where core 0.28.0 read fields the SDK didn't return yet, and for gitlab.com, where a nested group is part of the owner (`parent.owner: 'group/subgroup'`). Self-managed GitLab leaves both `undefined`, because the field that names the parent needs GitLab 17.10 and an older server rejects the whole query. A consumer patching the SDK to return these fields can drop the patch (plus/integrations)

### Changed

- Changes how `@gitkraken/provider-apis` 0.67.0 loads for a consumer of core under Node ESM: it now ships an ESM build, so `import` resolves to `dist/*.mjs` while `require` still gets the CommonJS build, and core binds its factory through the new named `makeProviderAPIs` export, which is the same function in both (plus/integrations)
- **Breaking (git, git-cli)** — `getAheadOfBase`'s `base.ahead` counts HEAD's commits past `base.forkPoint`, the ones `<forkPoint>..HEAD` lists, so the two agree: past a fork point its base was rebased off, the commits the base replayed no longer count (a stacked branch of a rebased three-commit parent with one commit of its own is 1 ahead, was 4). Everywhere else it's the count from the merge base, as before (git-cli)
- Speeds up `getAheadOfBaseAfterBaseMove` for a base rebased off the fork point, such as the parent of a stacked branch: its forward moves are now re-measured, by the count past the fork point and the fork point settled again, rather than each worktree on it reading the base in full until the base's reflog entry for it expires. Two worktrees on such a base take 7 git processes between them besides the ref list, remotes, symref and config reads both take, where reading in full took 16, after re-measures that ran 4 before declining (git-cli)
- Speeds up `getAheadOfBaseAfterBaseMove`'s check that a base only moved forward: it reads the base's reflog from its file, sharing the read and its cache with `getAheadOfBase`, so it runs 1 git process, shared by every worktree on the base, where it ran 3 (`reflog`, a `rev-parse` of the value before its oldest entry, and the walk of what the reflog reaches); a base with no reflog file has no entries to read, as git finds too, so it runs the walk alone. A reftable repository has no reflog files, so it asks git for the reflog and the value before its oldest entry: 3 processes, as before, and the same share by every worktree, but repeated whenever any ref in the repository changes, since the table list that stamps the read changes with each; the same holds when the file can't be read (git-cli)
- Changes the cached read of a base's reflog to keep each entry's old and new value and whether its message shows a move forward, rather than the whole message (git-cli)
- Shares `getAheadOfBase`'s merge-base and patch reads of two commits between the worktrees of a repository, so worktrees on one rewritten base settle its fork point with one read of each (git-cli)

### Removed

- Removes `getWindowsShortPath` from `utils/env/node/exec.js` and its re-export from `git-cli/exec/exec.js`; it has had no callers since 2023 (utils, git-cli)

### Fixed

- Fixes trimming trailing slashes in `getIgnoredPaths`/`getIgnoredEntries` path handling and in self-managed host and URL normalization taking quadratic time on a long run of `/` that doesn't end the value; results are unchanged (git-cli, plus/integrations)
- Fixes `IntegrationManager.resolveRepository` reporting every Azure DevOps and Azure DevOps Server repository as `renamed: true`: it compared the provider's bare repository name with the remote's `{project}/_git/{repo}` path, which never match. It now compares the repository names and the projects (ignoring case), so `renamed` is `true` only when Azure names the repository or its project differently from the remote. A Server remote whose path the integration reads as a different collection and project than the parser did (a repository named after its project behind a virtual directory) is compared against the collection and project it was read at, so the re-read is not a rename but a later rename of either still is (plus/integrations)
- Fixes `IntegrationManager.resolveRepository` reporting a GitLab repository as `not-found` when the reply carried only GraphQL errors, such as a rejected query, because the SDK threw the same message as for a missing project. With `@gitkraken/provider-apis` 0.67.0 the SDK keeps those errors, so that reply now resolves as `undetermined` with a warning, and only a null project with no errors is `not-found` (plus/integrations)
- Fixes `getAheadOfBase` reporting a fork point past its base's tip when the base was moved back off a commit in the branch's history (a merged pull request undone by resetting `main`), which hid the branch's commits from that commit down. A base HEAD contains has its tip as the fork point. Any other base that left the commit git's `--fork-point` names behind (a rebased upstream or parent, or a base reset and moved on, including when another pull request landed before both were undone) has the commits that commit holds and the base lacks compared by patch with the base's 256 newest first-parent commits and what they merge: the fork point is the newest of them below which each has a copy of the same patch in the base, so it stays where all do (a cleanly rebased upstream or parent, or a pull request undone and re-landed by cherry-pick), and is the merge base where the oldest has none (a commit landed and dropped), which shows the dropped commits as the branch's. A merge among them, a copy deeper in the base, or a comparison that fails or runs past 10 seconds counts them as the branch's too (one that ran out of time is tried again after 10 minutes), so does a parent amended with new changes until the stacked branch is rebased; an empty commit the base dropped can still be left out while the base holds an unrelated empty one, since git takes any two empty commits as the same patch. The reflog only skips the comparison where its answer is known: read from its file, a base whose reflog shows every move since the fork point forward, or that has no reflog, adds no git process, and one moved back to a commit HEAD contains adds none. Any other base, however many moves its reflog holds (pushes, whose messages say nothing of their direction), or whose reflog has a gap or can't be read, takes one ancestry check of the fork point against its tip, cached and shared by every worktree on the base: the fork point stays when the tip holds it, and otherwise the comparison follows, then the merge base or the count past the fork point it settles on, three processes in all. A reftable repository's reflog isn't read for this, since it has no files: each tip the base moves to takes the ancestry check, to the same answers. A read that fails takes the merge base, counted from it, and isn't kept past the failure; git's answer stays only when that read fails too. (git-cli)
- Fixes `getAheadOfBase` and `getMergeTarget` choosing a base by git's `--fork-point` readings before correcting them, so a base moved back off one of the branch's commits could still win: a stacked branch whose default branch was fast-forwarded onto one of its commits and reset back was measured against the default, counting its parent's commits as its own. Candidates are now compared by their corrected fork points, so the parent stays the base, and a rebased parent keeps its fork point in the comparison. A local base wins over its tracking ref only by forking past git's reading of that ref, so a stale `main` left at a commit `origin/main` held and dropped (by `git pull` or `branch -f`) still defers to it, while one with unpushed work past that commit still wins; work pushed and then dropped from the remote reads as dropped, and shows as the branch's. `getMergeTarget`'s `forkPoint` is now corrected too, where it was git's reading; with no count taken, a tip the branch contains is its fork point too. The chosen base is settled once, for both the choice and the count. Candidates whose reflog shows they only moved forward add no git process; one moved back to a commit the branch contains adds one (the ancestry check), a local base settled below git's reading up to one more against its tracking ref, and a rewritten one its patch comparison and merge base too. In a reftable repository a candidate that only moved forward takes the ancestry check too (git-cli)

## [0.28.0] - 2026-11-02

### Added

- Adds `isFork?: boolean` and `parent?: { owner: string; name: string; project?: string }` to `RepositoryIdentity` (`IntegrationManager.resolveRepository`), the repository a fork was made from, on the same host as the identity (`project` is set only for Azure DevOps). `resolveRepository` reads them from the `isFork` and `parent: { namespace, name, project? }` fields of the `@gitkraken/provider-apis` repository for GitHub, GitHub Enterprise, Bitbucket Cloud, Bitbucket Data Center and Azure DevOps, which the SDK does not return yet: until it does, both stay `undefined`, and a consumer can patch the SDK to return them. `isFork` is `true` for a fork and `false` only when the provider reports the repository is not one; `parent` is set only for a fork whose parent it names (a named parent alone reports a fork). A missing `parent` is never proof of "not a fork" unless `isFork` is `false`, and `undefined` means the provider didn't say (plus/integrations)

## [0.27.0] - 2026-11-02

### Changed

- **Breaking (plus/git-github)** — `GitHubApi.getPullRequestsForBranches` takes one query per base repository and branch, with `headOwners` listing every head owner to answer from it (`undefined` for the base repository), instead of one target per `headOwner`. Each answer's `pullRequests` now holds one list per head owner, in `headOwners` order, and `truncated` is the query's, shared by its owners. A caller passing targets with `headOwner` must group them into queries

### Fixed

- Fixes `getPullRequestsForBranches` on GitHub and GitHub Enterprise sending the same GraphQL query once per target when targets differ only by `headOwner`, since the owner filter runs on the returned rows. One branch in a repository with 12 fork remotes sent 144 aliases where 12 distinct queries would do, draining a user's GraphQL quota in about 20 minutes. Targets naming the same repository (ignoring case) and branch now share one aliased query, so a request carries up to 25 distinct repository-and-branch queries however many owners ask them; results stay one per target, in order. A query that fails now drops every target that shares it, while the other targets still answer (plus/integrations, plus/git-github)

## [0.26.0] - 2026-11-02

### Added

- Adds `refreshIndexAfterWrites?: boolean` to `CliGitProviderOptions` and `createCliGitService`'s options, off by default. When on, `checkout`, `restore`, `merge`, `pull`, `reset`, `cherryPick`, `revert`, `rebase`, `createWorktree`, `clone`, stash apply, pop and push, and abort and continue of a paused operation refresh the checkout's index in the background when the write rewrote it, including one that stops on conflicts. Files written in the index's own second are "racily clean", so every later status or diff re-hashed them (~600 ms on 8,000 files) until something rewrote the index, which core's status reads (run with `GIT_OPTIONAL_LOCKS=0`) never do. Once the clock passes that second, one `git status --porcelain -uno --ignore-submodules=all` with optional locks on and rename detection off writes the refreshed index (~7 ms reads after). A write that left the index alone (already up to date, a soft reset) schedules none; writes to one checkout share one refresh. Each costs a background status of the whole checkout, worth it only where that checkout will be read again, so it is off by default (git-cli)
- Adds `scheduleIndexRefresh?(repoPath)` to `GitOperationsSubProvider` (`service.forRepo(path).ops?.scheduleIndexRefresh?.()`), for a host that rewrote a checkout through a raw git command: it joins the per-checkout background index refresh core's own writes schedule under `refreshIndexAfterWrites`, and runs whether or not that is on (git, git-cli)

### Changed

- Changes `getGitDir` to read the git dir and common git dir of a main or linked worktree from disk (its `.git` folder or file, `commondir`), instead of spawning `git rev-parse`, with the same answer. It still asks git for any other layout: a submodule, a bare repository, a worktree nested inside another repository's working tree (including its own main checkout), a `.git` file without `commondir`, `core.worktree`, `core.bare` or an `include` in its config, `GIT_DIR`/`GIT_COMMON_DIR`/`GIT_WORK_TREE`/`GIT_CEILING_DIRECTORIES` in git's environment, a folder owned by another user (not checked on Windows, where the process has no uid), or an untrusted workspace. Resolving N sibling worktrees now runs no git process (was N). `onGitDirResolveFailed` fires only when git is asked (git-cli)
- Changes `WorktreeSummaryService` to check a subscribed worktree's own branch, its upstream and the ahead/behind counts against it as core's cached `getBranch` answers them, and its base tips against core's cached ref list (one `for-each-ref` shared by the repository's checkouts), when a change may have moved them without naming them — a packed-refs rewrite (deleting a packed branch, `git pack-refs`), a ref directory, an overflow or a poll — and to read only the groups whose refs moved. Deleting a packed branch now costs each subscribed worktree no git process of its own (was ~6–8: `diff --quiet HEAD`, `ls-files --others`, `merge-base --fork-point` ×2, `@{u}`, `rev-list --left-right --count`). A base ref the check finds moved is re-measured rather than read in full (git)

## [0.25.0] - 2026-10-30

### Added

- Adds `Git.rev_parse__work_tree_of_git_dir(gitDir)`, resolving the working tree in `gitDir`'s parent folder that uses `gitDir` as its git dir, or `undefined` when none does (a bare repository) (git-cli)
- Adds `scopeConcurrency?: number` to `IntegrationManager.listPullRequestsPage` (repo-scoped reads only), `listIssuesPage`, and `sweepPullRequests`/`sweepClosedPullRequests`, setting the most per-repository requests (per-project for Azure DevOps issues) one provider read keeps in flight. Defaults to 6; a value that isn't a finite number of at least 1 falls back to the default, and a fraction is truncated. A sweep runs up to 6 targets at once, each with this bound (plus/integrations)
- Adds `includeRemoteInfo?: boolean` to `IntegrationManager.listPullRequestsPage` (repo-scoped reads only) and `sweepPullRequests`/`sweepClosedPullRequests` (repo-scoped targets), an opt-out for the Azure DevOps lookup that fills each row's clone URLs. `false` saves one request per repository (and fork source) per page, at the cost of rows carrying no `refs.base.url`/`refs.head.url` (empty) and no `cloneHttps`/`cloneSsh`. Defaults to `true`, the existing behavior; other providers ignore it (plus/integrations)
- Adds several targets per provider to `IntegrationManager.sweepPullRequests`/`sweepClosedPullRequests`, one per connection (for example two GitHub Enterprise installations, two Bitbucket Data Center servers or two github.com accounts): `targets` now accepts any number of `ProviderSweepTarget`s of one provider as long as each names a `connectionId` or, on a self-managed host, a `domain`, and a repeat (matched by host however its `domain` is spelled) or an unnamed target beside a named one of the same provider throws a `TypeError`. `ProviderSweepTarget.repos` gives each target its own repositories, overriding the sweep-level `repos` (an empty array reads that target account-wide), and `ProviderSweepResult.failedTargets`/`incompleteTargets` (`ProviderSweepTargetRef[]`: `providerId`, `connectionId`, resolved `domain`) attribute failures per connection, with `failedProviderIds` now listing a provider only when every one of its targets failed and `incompleteProviderIds` any provider with a failed or incomplete target beside one that returned. A sweep with one target per provider is unchanged (plus/integrations)
- Adds the `plus/notifications` subpaths (`context.js`, `errors.js`, `models.js`, `notificationsService.js` and `presentation.js`): a client and state holder for GitKraken `notifications-service-v2` notifications filtered by product, with a host-implemented `NotificationsContext`. See [`docs/notifications.md`](./docs/notifications.md) (plus/notifications)

### Changed

- Bounds the repository and project fan-out of repo-scoped pull request and issue reads (`listPullRequestsPage`, `listIssuesPage` and the pull request sweeps) to 6 requests in flight, instead of one request per repository at once. This applies to the hosts that read repository by repository: pull requests on GitLab, GitLab self-managed, Bitbucket Cloud, Bitbucket Data Center and Azure DevOps, and issues on GitLab, GitLab self-managed and Azure DevOps (per project). Results, ordering and per-repository failure isolation are unchanged; GitHub/GHE already send one query whatever the repo count (plus/integrations)

### Fixed

- Fixes self-managed integration reauthentication disconnecting other connections of the same provider: forced reauthentication now validates and disconnects only the selected connection's token (plus/integrations)
- Fixes `getRepositoryInfo` (and `Git.rev_parse__show_toplevel`) resolving a path inside a repository's `.git` folder — `.git/refs`, `.git/rebase-merge` during a rebase — to that `.git` folder as a bare repository when the repo's config has no `core.bare` line, so a host registered it as a second repository named `.git`. Git guesses "bare" from inside a git dir when `core.bare` is unset; a git dir whose parent folder is a working tree using it now resolves to that working tree. Real bare repos, including a bare clone named `.git` beside its worktrees and a `.bare` folder behind a `.git` file, still resolve to themselves (git-cli)
- Fixes Bitbucket Data Center repo-scoped pull request reads (`listPullRequestsPage` with `repos` and the pull request sweeps with `repos`) reading only the first page of each repository: a repository with more open pull requests than one page (50 by default) came back `page.truncated` and was never continued, and `page: 2` re-read page 1. Bitbucket Data Center now reads repository by repository like the other numbered hosts, with a continuation cursor per repository, `page` honored, the 6-in-flight bound, and a failed repository attributed as its own scope with its cause (plus/integrations)
- Fixes GitHub GraphQL throttling (HTTP 200 with an `errors` entry of type `RATE_LIMITED` or `RATE_LIMIT`) being reported as `kind: 'other'` instead of `'rate-limit'` on repo-scoped GitHub and GitHub Enterprise pull request and issue reads (`listPullRequestsPage`, `listIssuesPage` and the pull request sweeps with `repos`), which provider-apis serves and throws without a response status. Core's own GitHub reads now also classify a rate limit that isn't the first GraphQL error (plus/integrations, plus/git-github)
- Fixes one connection's failed requests disconnecting another connection of the same provider: an integration counted the failures that disconnect it after five (a 4xx, a server error or timeout, or a refused token its forced refresh could not recover) in one budget shared by every connection it reads, so a secondary account read by `connectionId` (e.g. a second target of one provider in `sweepPullRequests`) failing five times dropped the primary account's session and announced the disconnect, and a success on any connection wiped every other connection's count. The budget is now per connection: a read naming the primary's `connectionId` shares the primary's, only the primary's limit disconnects, and a secondary that reaches it keeps reporting each failure on its own reads (plus/integrations, git, plus/git-github)
- Fixes `getIgnoredPaths` throwing for the whole batch when git refuses one path in it, such as a path beyond a symlink (`fatal: pathspec '...' is beyond a symbolic link`), inside a submodule, outside the repository, or empty. Git answers every path before the one it refuses, so only the paths after it are asked again, less the rest of a folder refused for a symlink or submodule: a refused path counts as not ignored, even alone, and each path is answered once, in one `check-ignore` run plus one per refusal. It still rejects, after one run, when git fails for any other reason, and on cancellation (git-cli)
- Fixes `fetch`, `pull` and `push` with a remote-tracking branch reference that carries an `upstream` (as a host's remote branch refs may, with the remote's own name) using that name as the branch to fetch or push to, e.g. `git fetch upstream upstream`: `getBranchTrackingWithoutRemote` now returns `undefined` for a remote-tracking branch, and `fetch` reads the branch's own name (git, git-cli)
- Fixes a git command that fails to launch, such as one run in a folder that no longer exists, keeping the Node process alive for the full git timeout (60 seconds by default): Node clears a spawn's timeout timer only when the process exits, which a failed launch never does, so a short-lived host could hang before exiting. The default spawner now also clears it when the process closes, as Node itself does in [nodejs/node#65506](https://github.com/nodejs/node/pull/65506). A custom `spawn` still receives `timeout` and handles it itself ([#6105](https://github.com/gitkraken/vscode-gitlens/pull/6105)) (git-cli)

## [0.24.0] - 2026-10-28

### Changed

- Changes Linear's user-scoped tracker read (`listIssueTrackerIssuesPage` without `includeAllAssignees`, and `IssuesIntegration.getIssuesForProject*` with `options.user`) to also return the GitHub-synced issues the viewer created, not only those assigned to them. Linear's two-way GitHub Issues sync makes the author of a GitHub issue (one who linked their GitHub account to Linear) the creator of its Linear copy but assigns no one the GitHub issue doesn't, so the Linear copy of a GitHub issue the user filed was never read and a host showed only its GitHub copy. Only issues with a GitHub issue attachment and a GitHub sync link (`syncedWith` not `[]`) widen, so the rest of what the viewer created in Linear stays out; a synced row whose link list Linear failed to resolve is kept rather than silently dropped. Asking for `filters: [IssueFilter.Assignee]` by name still reads only assigned issues. Still one query per page; the wider match can take more pages. Requires `@gitkraken/provider-apis` with `LinearGetIssuesInput.githubSyncedCreators`; an older one ignores it and reads assigned issues only ([gitkraken/kepler#4480](https://github.com/gitkraken/kepler/issues/4480)) (plus/integrations)

## [0.23.0] - 2026-10-28

### Added

- Adds `IntegrationManager.listLinearProjects(options?: { connectionId?; forceSync? })`, returning `ProviderResult<ProviderLinearProjectShape>` (`{ id; providerId; name; state; url }`): the Linear workspace's Projects, Linear's own `Project` entity, apart from the teams `listProjects` returns for Linear. Drained across Linear's pages up to 2,000 Projects and cached per connection like the team list; a drain it could not finish keeps what it read and is reported with a warning and `fetchFailed`, and is not cached ([#6100](https://github.com/gitkraken/vscode-gitlens/issues/6100)) (plus/integrations)
- Adds `linearProjects?: string[]` to `listIssueTrackerIssuesPage`, narrowing a Linear read server-side to issues in any of those Projects (by `listLinearProjects`' `id`). It narrows each team's read rather than replacing the team window, so it combines with `org`/`project`, `includeAllAssignees`, `state` and `sort`, and a narrowed team that hits its backstop still reports `page.truncated`. Other trackers refuse it with a warning and `fetchFailed`, and a cursor minted under other Projects is refused ([#6100](https://github.com/gitkraken/vscode-gitlens/issues/6100)) (plus/integrations)

## [0.22.1] - 2026-10-28

### Fixed

- Reports Jira issue reads against unknown sites or invalid installation paths as failures, preserving genuine missing-issue responses as absences ([#5981](https://github.com/gitkraken/vscode-gitlens/issues/5981)) (plus/integrations)

## [0.22.0] - 2026-10-27

### Added

- Adds Jira Data Center project autolinks for commit messages and branch names, preserving installation context paths and skipping projects without a real key ([#6015](https://github.com/gitkraken/vscode-gitlens/issues/6015)) (plus/integrations)
- Adds `IntegrationManager.getAutolinkReferences` for connection-scoped Jira Cloud and Data Center references, with awaited cold discovery and `forceSync` invalidation. Match references with the existing `git/utils/autolink.utils.js` helpers (plus/integrations)
- Adds an optional `maxResults` budget to `getAutolinks` for bounded static-reference materialization, preserving unlimited matching by default (git)

## [0.21.0] - 2026-10-27

### Added

- Adds `syncedWith?: IssueSyncedWith[]` to `IssueShape`/`Issue`: on a Linear row, the GitHub issues Linear's two-way GitHub Issues sync keeps it in sync with, so a host reading both providers can show a synced pair once instead of twice. Each entry is `{ provider: 'github'; id; owner; repo; number }`, where `id` is the GitHub issue's database id (its REST `id`) as Linear stored it, and `owner`, `repo` and `number` are all set, or all absent when Linear reports the link without them or failed to resolve that link's details. A GitHub row's `nodeId` is its GraphQL node ID, not that id, so a host matches a GitHub row on the coordinates, comparing `owner` and `repo` case-insensitively as GitHub does; Linear's link names no host and Linear also syncs with GitHub Enterprise Cloud, so the same coordinates on two hosts can't be told apart from the row alone. `[]` on a Linear row synced with nothing; absent on every other provider, and on a Linear row whose link list Linear failed to resolve, so absence means unknown rather than unsynced. Requires `@gitkraken/provider-apis` with `Issue.syncedWith` (GKDEV-3662) ([gitkraken/kepler#4428](https://github.com/gitkraken/kepler/issues/4428)) (git, plus/integrations)

### Changed

- Changes a Linear row's `getIssuesBatch` etag to list its sync links, each as its GitHub issue id and coordinates, which the cheap check now reads too, so a link added or removed, or its coordinates filled in or changed, is seen even when Linear leaves the update time alone. Every Linear etag a host holds from before misses once and costs one full read. A row without `syncedWith` never compares unchanged, and an issue whose link list Linear failed to resolve on the cheap check falls through to its full read rather than failing its team's check, unless the failure is throttling ([gitkraken/kepler#4428](https://github.com/gitkraken/kepler/issues/4428)) (plus/integrations)

## [0.20.2] - 2026-10-27

### Fixed

- Fixes Jira issues losing their actual project id, name and site resource id when the provider supplies no namespace. The project's `resourceName` stays empty when no site display name is available; no site or project identity is synthesized. Other providers retain their namespace requirement ([#5964](https://github.com/gitkraken/vscode-gitlens/issues/5964)) (plus/integrations)

## [0.20.1] - 2026-10-26

### Changed

- Imports `EntityIdentifierUtils` and `GitProviderUtils` from the `@gitkraken/provider-apis` main entry instead of its `/entity-identifiers` and `/provider-utils` subpaths. Those subpaths are standalone bundles that repeat code the main entry already ships, and core already loads the main entry, so a host that bundles core carried both copies. Same functions and behavior; a Node ESM consumer still links both names through the main entry's CommonJS export list ([#6086](https://github.com/gitkraken/vscode-gitlens/issues/6086)) (plus/integrations)

## [0.20.0] - 2026-10-26

### Added

- Adds `requestFailed?: boolean` and `unexpectedGap?: boolean` to `ProviderPagedResult`, so a host can tell why a paged read is incomplete without reading its warnings. `requestFailed` is `fetchFailed` without the failures that only name items a successful read left unreadable, which those items' own warnings already report. `unexpectedGap` is set when the provider promised another page without a usable cursor or page position, or repeated the cursor it was given, including on a page walked internally to reach a requested page number. Both are set to an explicit boolean by `listPullRequestsPage`, `listIssuesPage` and `listIssueTrackerIssuesPage`, so their absence means a read that doesn't report them yet ([gitkraken/kepler#4398](https://github.com/gitkraken/kepler/issues/4398)) (plus/integrations)

## [0.19.0] - 2026-10-26

### Added

- Adds `viewerUnresolved?: true` to `IssueShape`/`Issue` and `PullRequestShape`/`PullRequest`: set on an Azure DevOps or Azure DevOps Server work item or pull request that names someone when the user's identity in its organization (collection) couldn't be read, because its `ConnectionData` failed, answered without an identity or took more than 10 seconds. Such a row has no `viewer` and, on a pull request, no `authoredByMe`, and a host should treat whether it's the user's as unknown rather than match it against `getCurrentAccount`, whose id is the one that may not match there. Every read that stamps `viewer` on those rows sets it: `listIssuesPage`, `getIssuesBatch`, the work item point read and Azure DevOps Server's `searchIssuesPage`; the repository-scoped `listPullRequestsPage` and sweeps, `getPullRequestsBatch`, `getPullRequestsForBranches` and Azure DevOps Server's `searchPullRequestsPage` without a current-user relationship. The account-wide pull request reads and a relationship search still report such an organization as a failed scope instead, since they filter by that identity. Absent on every other row, so a row with neither field still means what it did. A pull request row marked this way never compares unchanged on `getPullRequestsBatch`'s etag check, as a work item already didn't, so it's read in full again once the identity can be read ([#6083](https://github.com/gitkraken/vscode-gitlens/issues/6083)) (git, plus/integrations)

### Fixed

- Fixes Azure DevOps Server's `searchPullRequestsPage` without a current-user relationship leaving its rows without `viewer` and `authoredByMe`: it now resolves the user's identity in the collection of each row it serves, as the other pull request reads do ([#6083](https://github.com/gitkraken/vscode-gitlens/issues/6083)) (plus/integrations)

## [0.18.0] - 2026-10-25

## [0.17.0] - 2026-10-25

### Added

- Adds `ignoredWorktreeFolders` to `CliGitProviderOptions` and `createCliGitService`: folders, relative to a repository's common git dir, whose worktrees core acts as if didn't exist, for a tool's throwaway worktrees (sync-tools' `sync-tools-worktrees`, say). They are matched under the common git dir as spelled and as it resolves through symlinks. They are left out of worktree lists, and adding, removing, locking, unlocking or moving one (by absolute path, in a `notify: 'infer'` run; the typed worktree writes still announce it) announces no `worktrees` change, so it no longer evicts every checkout's cached git results. The `.git` watchers leave the folders unwatched, so a throwaway checkout inside `.git` costs the watcher nothing. Nothing is ignored unless registered (git, git-cli)
- Adds `readDirectory` to `GitService.createSingleton`'s options, shaped like `FileSystemProvider.readDirectory`, which `createCliGitService` passes from the host's file system. With it and `readFile`, the watcher lists and reads a repository's worktree admin entries once as it starts, so an ignored worktree's reports, every HEAD move of a rebase in one included, reach no session, while a known worktree's reports are told at once without a read (git, git-cli)
- Adds `WorktreeSummaryService.getSummarySnapshot(repoPath, { probeDirty?, cancellation? })`, which answers a worktree's summary with `dirtyReadAt`, when its dirty flag was read: `undefined` for a subscribed worktree, whose summary follows its working tree. For a worktree without a subscription, `probeDirty` reads the dirty flag whatever its inputs say (git)
- Adds `onDidStart` to `FileWatcherOptions`, passed to working-tree watchers only, with or without polling: a provider that places its watch asynchronously calls it once the watch is live, and core rescans the working tree once for whatever changed meanwhile (git)
- Adds `stat` to `WorktreeSummaryServiceOptions`, which `GitService` fills from `watchPolling.stat`: with it, a worktree without a subscription re-reads its dirty flag only when its index file moved (git)
- Adds `GitWorktree.branchName`: the branch `git worktree list` names, set even when the branch list has no match for it, which `GitWorktree.name` now falls back to (git, git-cli)
- Adds a `force` option to `worktrees.getWorktrees(repoPath, options?, cancellation?)` and `worktrees.getWorktree(repoPath, predicate, options?, cancellation?)`: it re-reads `git worktree list` and evicts only the cached worktree list, for the repository and its sibling worktrees, unless a read whose git process hasn't started yet is pending, which it joins. Clearing the `'worktrees'` and `'branches'` cache types to get a fresh list made every sibling worktree re-run its branch, ref and log reads (git, git-cli)
- Adds `onSpawn` to `GitRunOptions`, called once when the git process starts, after any wait in core's queue; a call sharing an identical run in flight is told when that run starts (git, git-cli)
- Adds the `'worktreeHead'` repository change, a linked worktree's HEAD moving (a checkout in a worktree whose own `.git` isn't watched), which the `.git` watchers report beside `'worktrees'` for a worktree's `HEAD` and for an admin entry created or removed (a watcher may report a removal as its directory alone), and `git worktree add`, `remove` and `prune` (typed or `notify: 'infer'`) announce; and the `'worktreeList'` cache type, which evicts only the cached worktree list, for the repository and its sibling worktrees (git, git-cli)

### Changed

- **Breaking (git, git-cli)** — `worktrees.getWorktrees` and `worktrees.getWorktree` take `options` before `cancellation`, `getWorktrees(repoPath, options?, cancellation?)` and `getWorktree(repoPath, predicate, options?, cancellation?)`, like `branches.getBranch`. A caller passing a cancellation positionally must move it
- **Breaking (git, git-cli)** — `RepositoryChange` gains `'worktreeHead'` and `CachedGitTypes` gains `'worktreeList'`, which breaks a host's exhaustive `switch` or `Record` over either. A host that refreshed on a linked worktree's checkout by `'worktrees'` still hears it, since its report carries both
- Changes a lock or unlock of a worktree, typed or raw, a raw `git worktree move` or `repair`, and a watcher's report of a worktree's `locked` file, a `gitdir` written or an admin entry's directory changed, to evict only the cached worktree list rather than every worktree's cached git results and merge targets. An add, remove or prune, or a worktree's HEAD moving, still evicts them all (git, git-cli)
- Changes a `'providers'`-only cache reset, which only touches remote-provider metadata, to leave in-flight git runs joinable in core's typed writes and `notifyChanged`, as it already did in GitLens (git, git-cli)
- Changes a checkout, switch, rebase, bisect or `stash branch` core runs (typed or `notify: 'infer'`), and its move of a detached HEAD, to announce `'worktrees'` and `'worktreeHead'` beside its own kinds, so every other worktree takes the watchers' report of the rewritten HEAD for the write's own: it no longer hears it a second time as an outside change, nor evicts every worktree's cached git results again for it. A commit on a branch, which leaves the HEAD file as it was, announces neither (git-cli)
- Changes `getSummary` of a worktree without a subscription to answer from its last read, kept for the 256 most recently asked, rather than reading every field afresh each time (4 to 7 git processes): it re-reads only what its inputs say moved since, all of them read from core's caches, so nothing moved means no git. HEAD's branch or commit moving reads everything; the upstream's tip or name, the branch; a ref the base depends on (for a remote's `HEAD` symref, where it points), the base, re-measured from the previous one as for a subscribed worktree; the config inputs the base read consulted, the branch and the base; the index file (with `stat`), the dirty flag; and core's own write of the branch's merge target or base, the stored base values. Only a `.git` watch of the worktree (or core's own writes) keeps those caches current, so a host watches the `.git` of a worktree it asks about. Concurrent reads of one worktree share a read, which still takes no read slot, so it never waits behind subscribed worktrees' runs; a caller after core's write of a merge target or base gets a read of its own. A subscription drops the last read, and so does a failed read (git)

### Fixed

- Fixes a write that creates or removes the directory holding its ref (the first `team/…` branch, say) also reaching watchers as an outside change of every branch: the watcher's report of that directory is now the write's own (git)
- Fixes the first move of a base after a clone, or after the reflog lost the entries before it, re-measuring every worktree in full instead of in one shared read (git-cli)
- Fixes a worktree list pairing a worktree with no branch, or a stale one, after a change the branch caches missed (a branch `git worktree add -b` created outside core, a worktree that switched branches, a commit), so a `pull` of a branch checked out in another worktree fetched into it and failed: where `git worktree list` contradicts the cached branch list, core re-reads the branches once, first dropping the branch caches of a worktree whose branch changed, and announces an unnamed `heads` change so a host's views of the branches refresh too. A contradiction the fresh branch list still shows (a layout where git's two listings never agree) isn't re-read again until the worktree list changes (git-cli)
- Fixes a worktree whose HEAD points outside `refs/heads/` getting a garbled branch name; it has none (git-cli)

## [0.16.5] - 2026-10-24

### Added

- Adds `viewer` to `IssueShape` and `Issue`: the current account as the issue's `author` and `assignees` identify it, where that can differ from the account `getCurrentAccount` returns. Set on Azure DevOps and Azure DevOps Server work items that name someone, from `listIssuesPage` (account-wide and repository-scoped), `getIssuesBatch` and the point read, and on Azure DevOps Server also from `searchIssuesPage`, to the user's identity in the work item's organization (collection). It's read from the organization's `ConnectionData`, with the same credential that read the rows, through the per-credential, per-organization cache the pull request reads use, so a host matches "assigned to me" and "authored by me" correctly for accounts whose profile id differs from that identity. A work item that names no one gets none, nor does one whose organization's identity can't be read within 10 seconds; such a row's `getIssuesBatch` etag never compares unchanged, so it's read in full again rather than kept without a viewer, and every Azure work item etag held from before this change is read in full once. Absent for every other provider ([gitkraken/kepler#4291](https://github.com/gitkraken/kepler/issues/4291)) (git, plus/integrations)

## [0.16.4] - 2026-10-23

### Added

- Adds `branches.getMergeTarget(branch, options?)`: the ref any branch, checked out or not, is measured against, by `getAheadOfBase`'s rules, so every host names the same target. It answers `{ ref, forkPoint, tier }`, where `tier` adds `'pr'` and `'inferred'` to `AheadOfBaseTier`. Beyond `skipUserTarget` and `preferredTarget` it takes a host's sources: `getAssociatedPullRequest` (read only when no stored target is usable, tried after the detected target and recorded as it unless the pull request is stacked or the branch is a remote-tracking one), `inferBase` (VS Code's `vscode-merge-base`, and for a branch created from `HEAD` the branch HEAD was on when it was first checked out, read from that branch's worktree and never stored), `defaultBranch: 'remote'` (asks the remote only when local refs name no default), `getFallbackDefaultBranch` and `keepSelfAtTip`. Answers are cached against the ref tips, stored keys and config they were read from, so a warm call runs no git and a branch moving elsewhere re-measures nothing (git, git-cli, git-github)
- Adds `getFallbackDefaultBranch` to `getBranchContributionsOverview`'s options (git, git-cli, git-github)

### Changed

- Changes `getBranchContributionsOverview` to measure against `getMergeTarget`, so its target follows `getAheadOfBase`'s rules: an out-of-date local target defers to its upstream, the default branch is read from local refs (`upstream`, then `origin`) before the remote, the default branch measures against its own upstream, and a branch is measured against the branch it was created from until that branch merges (git-cli, git-github)
- Changes `getAheadOfBase` to keep a candidate whose check failed or timed out, rather than one git confirms is gone, so its count rejects instead of quietly measuring against the next candidate (git-cli)
- Changes `getBaseBranchName` to no longer record its reflog guess as `gk-merge-base`, where every host read it as a base the branch was launched from (git-cli)

### Removed

- Removes `BranchTargetInfo` from `git/models/branch.js`; `branches.getMergeTarget` answers the merge target it described (git)

### Fixed

- Fixes `getReflogEntries`' `grep` matching nothing when the user's `grep.patternType` is `fixed`, which left `getBaseBranchName` with no reflog guess: the pattern is now always read as a basic regular expression (git-cli)
- Fixes `getBaseBranchName` overwriting a recorded `gk-merge-base` with a reflog guess when checking the recorded branch failed rather than found it gone, and reading the checkout guess from the main worktree's HEAD reflog instead of the branch's own worktree (git-cli)
- Fixes `getAheadOfBase` measuring a branch created from a full ref (`git switch -c topic refs/heads/develop`) against that ref as-is, never against its fresher upstream: the base is now its short name (`develop`), weighed against its tracking ref like any other (git-cli)

## [0.16.3] - 2026-10-23

### Fixed

- Fixes a fetch that moves nothing reporting `refs/remotes/<remote>/HEAD` as changed, which refreshed every worktree whose base follows it: since git 2.48 every fetch locks that ref to check the remote's default branch, and a ref's lock file counted as a change of the ref. A branch, remote-tracking, tag or replace ref's lock no longer counts; its rename over the ref, or a `packed-refs` rewrite, does. The stash's lock still counts, since `git reflog expire` (as `gc` runs it) and `git reflog delete` rewrite its entries under it without touching the ref (git)
- Fixes a fetch that moves a worktree's base still costing every worktree based on it a `rev-list --count` of its own to re-measure the base: with git 2.41 or later, each now finds its HEAD's count in one `for-each-ref` shared by every worktree the move reached, counting each local branch a worktree has checked out past the new tip by commit, so a detached HEAD at such a branch's commit and branches at one commit find theirs too, and an unrelated old or orphan branch (`gh-pages`) can't make the shared walk deeper than any worktree's own count. A count that differs from the previous one reads the base in full as before, with no process of the worktree's own, and an equal one is kept without one when the base's reflog reaches nothing off the new tip's history and the fork point is the old or new tip or a commit the reflog holds. Otherwise (another fork point, such as a merge base or one whose reflog entry expired, commits off the new tip's history, a HEAD at a commit no checked-out branch points at, or older git) the worktree runs its own `rev-list --count` as before. The shared read also asks for a commit-graph write, which speeds up its walk over every branch (git-cli)

## [0.16.2] - 2026-10-23

### Fixed

- Fixes REST version and work item route failures on TFS 2018 for native issue, pull request and reviewer-group reads. Work item categories use explicit server metadata; unavailable categories keep list results partial and exact state-filtered searches unsupported ([#6048](https://github.com/gitkraken/vscode-gitlens/issues/6048)).

## [0.16.1] - 2026-10-23

### Added

- Adds `GitOptions.spawn`, which launches the git process of every run and stream in place of Node's `spawn` (locating git still uses `execFile`), so a host whose process is large can start git from a helper process: on Linux a spawn forks the calling process, blocking its event loop for a time that grows with its memory. Exports `ProcessSpawner`, `ProcessSpawnOptions` and `SpawnedProcess` for it (git-cli, utils)

### Fixed

- Fixes a fetch that moves a remote-tracking ref making every worktree that asks for its push target re-run `rev-parse` to find its checked-out branch, one git process per worktree on top of the one shared ref list read: `getPushTarget` without a branch now takes the branch from the worktree's own `HEAD` file, so it runs no git process and is never older than the file. A `HEAD` file that can't say (reftable, an unreadable file, a branch that is a symbolic ref to another, such as a `master` kept pointing at `main`, or a HEAD kept as a symlink by `core.preferSymlinkRefs`, which reads as an object id like a detached HEAD but which the git dir's listing flags as a link) resolves the branch with git as before (git, git-cli)
- Fixes a raw git write run with `notify: 'infer'` (a sync rebase, a compose run or an undo) making every worktree of the repository re-read its refs, because it announced whole ref kinds with no names: such a write now names the refs its argv proves it moved, as typed writes do since 0.15.5, so a host can skip worktrees that don't follow them. `update-ref` names its ref, and a write to a ref outside `refs/heads`, `refs/tags`, `refs/remotes` and `refs/stash` (a tool's own bookkeeping, such as `refs/undo/*`) announces nothing, as `updateReference` already did, and the file watcher no longer reports such a ref as an index, config or `HEAD` change when its name holds one of those words (`refs/kepler/sync/resolved/fix-index`); `branch`, `tag`, `checkout -b`/`switch -c`, `worktree add -b` and a plain `checkout <name>` name their branch or tag, with a branch's config change confined to its own section; `stash` writes name `refs/stash` (and `stash branch` the branch it creates), and `stash create` and `stash apply` move no ref; a detached checkout, a full-SHA checkout and every `worktree` subcommand other than `add` announce no branch. A `commit`, `reset`, `merge`, `cherry-pick`, `revert` or `am`, and a `rebase` with update-refs provably off, read the worktree's `HEAD` file before and after the run, without running git: on one branch both times they name it, and detached both times (a sync's scratch worktree) they announce no branch move at all; a `HEAD` kept as a symlink by `core.preferSymlinkRefs`, which reads as its branch's object id as a detached one does, counts as neither, so its branch move is announced unnamed. Anything the argv can't prove (`update-ref --stdin`, a rename of the current branch, a rebase that may update other branches) stays unnamed. With 60 linked worktrees, a sync rebase and apply of one branch went from ~420 git processes to ~65 and its undo from ~385 to ~30, none of them in the other worktrees (git, git-cli)
- Fixes `updateReference` and `deleteReference` announcing their ref unnamed (a remote's `HEAD`, which an update moves through to the branch it points to, stays unnamed), and typed `reset`, `merge`, `cherryPick` and `revert` announcing their branch unnamed: they now name it, as `commit` does, and a detached HEAD's move announces no branch move. Such a move, raw or typed, still resets that worktree's branch and worktree lists, blame, diffs and contributors (git, git-cli)
- Fixes `Git.stream` rejecting a stream its own `timeout` killed with a `CancelledRunError` whose reason is `'unknown'` rather than `'timeout'`, so a caller that branches on the reason read it as an outside kill; `run` already reported `'timeout'` (git-cli)

## [0.16.0] - 2026-10-22

### Fixed

- Fixes a fetch that moves a worktree's base (usually `origin/main`) making every worktree summary based on it re-read its base, four or five git processes each: when the base ref is the only dependency that moved, by name, and it only fast-forwarded since the last read (by its reflog, since a commit of the branch's that the base held in between moves the fork point), the summary recounts ahead with one `rev-list --count`, past the new tip, the previous fork point and whatever the base's reflog reaches off the new tip's history, and, when the count is unchanged, keeps the target, tier and fork point, updating only the base's commit. The reflog and ancestry check is shared by every worktree of the repository, and anything else (the branch landing, a force-push, another dependency or an unnamed ref change moving, a base name another ref now also answers to, a remote `HEAD` retargeted so the default branch resolves differently, a fork point the base's reflog supplied, possibly since expired, a reflog entry holding the branch's commits, a shallow repository) re-reads the base in full. Adds an optional `GitBranchesSubProvider.getAheadOfBaseAfterBaseMove` for it, and an optional `AheadOfBase.defaultBranch`, the default branch a read resolved (`null` for none), which the re-measure compares and keeps (git, git-cli)
- Fixes a `.git/config` write that leaves a worktree's base alone making its summary re-read it anyway, and every checkout list its config: a write confined to another branch's section (a task's new branch) woke no summary but left each one's config key stale, so the next unrelated write (`core.*`) re-read every base, 46 git processes over 8 linked worktrees, and any unconfined write listed the config once per checkout. A summary now keys its base on the remotes, `init.defaultBranch`, conditional includes and the tracking of only the branches its base read depended on, and the checkouts of a repository share one `git config` listing, read in the main checkout, unless it shows config that can differ by checkout (`extensions.worktreeConfig`, or an `includeIf` other than `hasconfig:` and `gitdir:`, such as `onbranch:`), when each checkout lists its own as before. A `gitdir:` include stays shared, as the common identity setup, so an edit to a file only some checkouts include goes unseen there until a change the shared listing sees. That write now costs 3 git processes, an unrelated write lists the config once rather than once per checkout, and a fetch after a write to another branch's section costs each linked worktree 1 process rather than 2 or 3. Adds an optional `GitBranchesSubProvider.getAheadOfBaseConfigEntries`, the entries `getAheadOfBaseConfigKey` is taken from, which a summary filters; with a provider without it, a summary keys on the whole snapshot as before (git, git-cli)
- Fixes `getConfig` and `getConfigRegex` serving every worktree of a repository the answer of whichever one read first, so with `extensions.worktreeConfig` a worktree's own `config.worktree` values (its user identity or signing settings, read by `getCurrentUser` and `getSigningConfig`, or its pull and rebase settings) were missed or taken from another worktree: both are now cached per worktree, and a config write clears every worktree's entries (git, git-cli)
- Fixes `createWorktree` announcing nothing about a branch git created on its own, from a branch name that exists only on a remote or, with no commitish, named after the path: it now announces `heads` with the branch's `refs/heads/<name>` and resets the branch and config caches, as with `createBranch`, and leaves the tracking config to the watcher's `.git/config` report. An add cancelled, timed out or refused a retry by the host, whose output (and so the name of any branch git created) is lost, announces `heads` unnamed (git-cli)

## [0.15.7] - 2026-10-22

### Added

- Adds `bodyField` to `IssueShape` and `Issue`: the provider field `body` was read from, for providers whose issues keep it in different fields. Set on Azure DevOps work items (`{ id: 'Microsoft.VSTS.TCM.ReproSteps', name: 'Repro Steps' }`), so a host can label the body by its field; absent for other providers and when there is no body (git, plus/integrations)

### Fixed

- Fixes Azure DevOps work items whose type keeps its content outside Description (Repro Steps on Agile, Scrum and CMMI Bugs, Acceptance Criteria, a custom HTML field on an inherited process) reading with no `body`. The body is now the work item's first rich text field with content: Description, then the built-in description fields, then any other `html` field from the organization's field catalog (custom fields first), in every read (lists, `getIssue`, `getIssuesBatch` and the work item search), as provider-apis converts its list rows. The catalog is read only for a work item no built-in field describes, once per organization and credential, kept for an hour; a failed read leaves the body to the built-in fields rather than failing the read. An Azure work item's etag now carries the rule its body is read by, so `getIssuesBatch` reads a row held from before in full once ([#6047](https://github.com/gitkraken/vscode-gitlens/issues/6047)) (plus/integrations)

## [0.15.6] - 2026-10-22

### Fixed

- Fixes integration warnings carrying internal JavaScript error text (`response.body.map is not a function`, `Cannot read properties of undefined (reading 'id')`) when a provider answers a read with a 2xx whose JSON is not the shape the read expects, such as a gateway's JSON error on Jira Cloud's site list, Trello's boards or Linear's organization. The warning now reads "Expected data but the provider returned an unexpected response" and carries the new `cause.reason: 'unexpected-response'` on an `other` warning with `isAuth: false`; a scope failure of a fan-out core runs itself, such as Jira's per-site project reads, names the same cause. The read still fails as before, with the same `fetchFailed` and retry cursor, and the original error is logged. HTML pages, Linear GraphQL errors, transport failures and authentication, rate-limit and not-found failures keep their warnings ([#6046](https://github.com/gitkraken/vscode-gitlens/issues/6046)) (plus/integrations)

## [0.15.5] - 2026-10-22

### Added

- Adds optional `refs` and `options.configConfinedToRefs` to `GitServiceHooks.repository.onChanged`: `refs` are the full ref names a write created, moved or deleted, and a ref kind with names among them is fully described by them, so a host can skip work for refs it doesn't follow; `configConfinedToRefs` says the write changed `.git/config` only in the `branch.<name>` sections of the local branches `refs` names. Siblings sharing the repository hear the names and the flag with the shared kinds. Branch create, delete, rename and upstream changes, `checkout -b`, a worktree's new branch, a commit (its branch, read from the worktree's `HEAD` before and after the run, and named only when both agree) and stash writes (`refs/stash`, by a pop only when it dropped the entry) name their refs; a host that ignores them treats every kind as unnamed, as before (git, git-cli)

### Changed

- Changes how the watch layer tells a write's own reports from outside changes once announcements name refs: a raw report is the write's echo only when every ref it names, or every branch whose config section it changed, is among those the write announced (or it reports `HEAD`, which a commit locks, under a write that announced `head`), and it arrives within the debounce delay of the announcement, so an outside change to another ref or config section, or a later change to the same ref, is kept and reaches its subscribers unannounced. A watch group now diffs the shared `.git/config` by section on each report (one read for every worktree of the repository) and delivers a change confined to `branch.<name>` sections as confined to those branches (`WatcherRepoChangeEvent.configBranches`, `mayHaveChangedConfig`), whoever wrote it; anything else, an unreadable or unparsable file, a read that doesn't settle within 5 seconds, or another config file is unconfined. Ref-filtered subscriptions and worktree summaries narrow a confined change like a named ref (git)

### Fixed

- Fixes worktree summaries keeping an outdated ahead-of-base target after checkout-specific Git configuration changes. Each checkout now compares its effective configuration, including branch-conditional includes, with the configuration used for its current base.
- Fixes a fetch announcing `remotes` to every worktree of the repository, and resetting the branch and tag caches, whether or not anything moved, so each worktree summary re-read its base after every fetch: in a Kepler daemon with ~60 worktrees one task launch cost ~490 git processes. A fetch now compares the refs it can write (its refspecs' destinations, the fetched remotes' configured destinations, symref targets included, and tags) before and after it runs, announces nothing when none moved, and otherwise names exactly what moved; a snapshot it can't read falls back to the previous announcement (git-cli)
- Fixes deleting, creating or renaming a branch making every worktree of the repository re-read its base, since the write's `.git/config` change and the watcher's later report of it reached every subscriber; one task removal cost ~460 git processes over ~60 worktrees (git, git-cli)

## [0.15.4] - 2026-10-22

### Added

- Adds an optional `getPushTarget` to `GitBranchesSubProvider`: where a branch (the checked-out one by default) pushes to and its upstream, each as a full ref name with its commit, read from the cached ref list so a warm call runs no git. The destination is git's own `%(push)`, which follows `push.default`, `remote.pushDefault`, `branch.<name>.pushRemote`, push refspecs and mirror remotes, and is named even before its ref exists (with no commit). `known: false` means the ref list couldn't be read; a detached HEAD has no destination. The shared `for-each-ref` now reads `%(push)` for every ref, so `RefRecord` gains a `push` field (git, git-cli)
- Adds an optional `getAheadOfBaseConfigKey` to `GitBranchesSubProvider`, an opaque snapshot of the Git config inputs to `getAheadOfBase` (every branch's tracking, the remotes and `init.defaultBranch`, not the stored gk merge targets or base): two equal snapshots mean that config can't have changed the base. `undefined` means it couldn't be read; the CLI provider reads it once for every worktree of a repository, and a provider without it leaves a worktree summary re-reading its base on every config change (git, git-cli)

### Changed

- Changes the `ref` that `WatchGroupHooks.onRepoChanged` and `RepositoryWatchSession.pushRepoChanges` take to `string | false`, where `false` reports a `.git/config` (or `config.worktree`) change that moved no ref. Its change kinds (`config`, `remotes`) still clear caches as before, but the event's `mayHaveChangedRef` no longer answers `true` for every remote-tracking ref because of it. A poll now also reads the `refs/remotes` directory, which `git remote remove` and `git remote rename` change whether the remote's refs are loose or packed, so a polled repository still reports a removed or renamed remote's refs as possibly moved, while a config write alone, like `git branch --set-upstream-to`, names no ref (git)
- Changes `getGkConfig`, `getGkConfigRegex`, `getStoredDetectedMergeTargetBranchName` and `getStoredUserMergeTargetBranchName` to log at trace level rather than debug, and a gk config lookup to no longer enter (and log) the one-time `.git/gk/config` migration once it ran for the repository: they are served from the cached map, and a cold read's `git config` still logs its own line (git-cli)

### Fixed

- Fixes Azure DevOps filtered work item searches failing across large sets of project workflows or when workflow metadata changes during pagination. Search and count queries stay within the server's query length limit, preserve its ordering, and can be canceled without interrupting other reads ([#6041](https://github.com/gitkraken/vscode-gitlens/issues/6041)).
- Fixes every checkout sharing a `.git/gk/config` re-reading the whole file (a `git config --get-regex` each) when the watcher reports a change to it, core's own writes included, so a branch-activity stamp reported by three checkouts read it four times. A report of a file unchanged since the cached map was read (same inode, size and change times, with the read's stat taken safely after the file's last change: 2 seconds for a filesystem keeping whole-second times, 50 ms otherwise) now keeps the map, and still diffs it against the reconcile's baseline, so a read landing between another process's write and its report doesn't lose the change; a changed file is re-read as before (git, git-cli)
- Fixes `getAheadOfBase` spawning a failing `git rev-parse <ref>@{u}` on every read whose candidate base is a remote-tracking ref or a tag (`origin/main`, the usual default branch), since git can't cache a failed lookup: a candidate the cached ref list shows can't have an upstream is no longer asked for one, and the result is unchanged. The base a branch's reflog says it was created from is checked the same way (git-cli)
- Fixes a `.git/config` write making every subscribed worktree summary of the repository re-read its base at once, a full `getAheadOfBase` each: in a Kepler daemon over ~100 worktrees of one repository, one write cost ~65 reads in a burst. A summary now keeps its base when the config inputs to it (every branch's tracking, the remotes and `init.defaultBranch`), its stored merge targets, HEAD and upstream are unchanged, and at most four summaries of a repository, and eight across repositories, read at once, so a burst in one repository, or reads hung in it, never holds up another repository's summaries, and a start over many repositories never runs four reads for each. The config read itself (`git config --null --get-regexp`) is shared by every worktree of the repository rather than spawned by each, and any config change hard-evicts it, core's own writes included, so a read after the change never joins one that started before it (git, git-cli)
- Fixes Azure DevOps Services account-wide pull request reads (`listPullRequestsPage`, the sweeps and the Launchpad search) returning no authored or review-requested pull requests, and failing the group read with "Azure DevOps returned no group membership for the current user", for accounts whose profile id differs from their identity in an organization: the creator and reviewer filters, the group read and each row's `viewer` and `authoredByMe` now use the user's identity in that organization, read from its `ConnectionData` once per credential and organization (in parallel, dropped on a re-sync), as Azure DevOps Server already did per collection; `getPullRequestsBatch` and `getPullRequestsForBranches` match authorship the same way. An organization whose identity can't be read is reported as a failure scoped to it while the others' pull requests are kept, as Azure DevOps Server already did per collection; an organization or collection refusing the credential (a 401 or 403) is now scoped the same way, where it failed the whole read, and a credential refused everywhere still fails it. A row with reviewers or assignees but no author now gets a `viewer`, and its `authoredByMe` is `undefined` rather than `false`, for every provider ([#6032](https://github.com/gitkraken/vscode-gitlens/issues/6032)) (plus/integrations)
- Fixes Azure DevOps Server repository scopes that a caller parsed from a remote. Before, they were settled once to order `listIssuesPage` and then again for the read. Now the read gets the scopes that were counted, and a discovery that expires in between can't change them. Other fixes in the same reads:
  - A scope that settles to a repository the connection doesn't serve is read as given and flagged as unsettled. A batch or branch miss for it is now rejected, and a list read reports it in a warning, instead of reporting a proven absence.
  - When the connection addresses a collection, a scope naming that collection is read as given while the collection list can't be read. Before, it was flagged as unsettled, and its batch and branch misses were rejected. The address is presumed to name a collection when its collection list answers 404 and the collection's own connection data can't be read, for as long as that failed discovery is kept.
  - A connection path segment with an encoded `/` no longer splits into two virtual directory segments, which left a scope below it unsettled.

  `resolveRepositoryScopes` now returns `{ repos, unsettled }`. A failure to settle is reported as `{ error }` instead of returning the scopes as given ([#6040](https://github.com/gitkraken/vscode-gitlens/issues/6040)) (plus/integrations)

## [0.15.3] - 2026-10-21

### Fixed

- Fixes Azure DevOps work items reporting an open state when their workflow category is unavailable and no closed date is known, including cheap etag reads. Filtered work item searches and counts now select by workflow category, so Removed work items without closed dates appear under Closed ([#6041](https://github.com/gitkraken/vscode-gitlens/issues/6041)).

## [0.15.2] - 2026-10-20

### Changed

- Changes the `'unreadable-items'` warning for a Jira or Jira Data Center issue that `@gitkraken/provider-apis` can't read to take its `unreadableItems` from the structured `skippedItems` of the failure instead of parsing its message, so a page that skipped more than ten issues now names every one of them and reports `complete: true`, where it named ten and reported `complete: false`, and a key-looking token in an error reason no longer adds a key. `complete` is `false` when a skipped issue had no key, when the SDK's report was malformed (no list of keys, or more than keys in it), or when it said issues were skipped and named none. `keys` holds the spelling Jira returned, which is also how a published issue's id spells its key, and doesn't answer a lookup by another case or by a key the issue had before it moved, so compare case-normalized on both sides. The raw `CollectionMetadata` a drained read returns (`getIssuesForProjectWithTruncationResult`, `searchMyIssuesWithTruncationResult`) now merges `skippedItems` across the pages of a drain (keys in order, totals added) and across the reads of a user's relationships, which are merged into one failure per scope however they word it or split the skipped issues over their pages (keys in order; `total` is the larger of their totals, at least the keys named), so a user's relationships publish one warning for a project's skipped issues, with the message of the report that names more keys. The `total` of a drain is the sum of its pages' totals, so a key repeated across pages that shifted counts once per page. Before, the pages of a drain were folded into the first page's failure. A failure that carries `skippedItems` is never classified by its message, so a skipped issue whose own error names a status (`401`) is not an authentication failure, and a failure that doesn't carry it is no longer taken for a skip, whatever its message says. Failures no longer carry the `unreadableItems` property #6011 added to them; the warning still does ([#6035](https://github.com/gitkraken/vscode-gitlens/issues/6035)) (plus/integrations)

## [0.15.1] - 2026-10-19

### Added

- Adds `cancellation` to `getTreeForRevision`, as its fourth argument after `options`, so a host lazy-loading a folder tree can abort the read for a folder the user collapsed; an aborted read rejects with a `CancellationError` rather than answering empty, and a read only joins an identical concurrent one with the same signal. The GitHub provider ignores it (git, git-cli)

### Changed

- Changes `push` of a commit `reference` (not a branch) onto the current branch, without `publish`, to push to the branch's upstream on the remote rather than to a remote branch named like the local one. The two differ when local `foo` tracks `origin/bar`: the commit now goes to `bar`, where it used to create or move `foo`. This changes GitLens's own push of a single commit too (git-cli)

### Fixed

- Fixes a `beforeIndexLockRetry` rejection reaching the host wrapped in the typed write's own error, such as a generic `CommitError` "Unable to commit" with the host's error only as its `original`: `commit`, `reset`, `restore`, `checkout` and every other typed write that takes run options now rethrow the host's rejection unchanged. Reject with an `Error` (an object), since only an object can be told apart from git's own failure (git-cli)
- Fixes `push`, `fetch` with a branch, and a `fastForward: 'only'` `pull` of a branch checked out nowhere targeting the wrong branch on the remote, and `GitBranch.trackingWithoutRemote` naming it wrong, when a custom fetch refspec stores it under another name (remote `origin` fetching into `refs/remotes/mirror/*`): they now use the upstream's name on the remote, which branch reads report as `GitTrackingUpstream.remoteBranch` (and `remoteBranch` on a branch reference's `upstream`) from git's `%(upstream:remoteref)` on Git 2.23+; older Git keeps stripping the remote from the upstream's name. (git, git-cli)
- Fixes `GitBranch.remoteName`, `trackingWithoutRemote` and the push, fetch and pull resolution splitting an upstream such as `team/fork/feature` at its first `/` on Git older than 2.23, which can't report the upstream's remote: branch reads there now resolve it against the repository's remotes, read once and only when an upstream's name leaves the remote ambiguous (git-cli)
- Fixes `splitRemoteBranchName` dropping a leading `remotes/` from every name, so a remote named `remotes` (or `remotes/x`) never matched: the name is now matched as given first, and the `remotes/` prefix is stripped only when no remote matches (git)
- Fixes a `commit` being retried, re-running its hooks, when a commit hook's own git command lost `index.lock` to another process and printed git's lock failure as the run's first output: a run is now retried only when git itself exited on the held lock (exit code 128), since a failed hook makes `commit` exit 1 (git-cli)
- Fixes the graph confusing local branches with remote-tracking ones by their short names: a local `team/fork/work` beside remote `team/fork` showed as a remote branch, and a local and a remote branch of the same short name (local `origin/x` beside remote `origin`'s `x`) both resolved to one of them, losing the local branch's current-branch and worktree markers; a branch tracking a local branch also got an upstream id that matched no branch. The graph's log now reads full ref names (`--decorate=full`, whatever `log.decorate` says), so each tip is exactly a local branch, a remote branch or a tag, and refs from other namespaces (`refs/pull/*`) no longer show as local branches (git-cli)
- Fixes `getIgnoredEntries` with `paths` scoped inside an ignored folder answering with the enclosing folder (`node_modules/` for `node_modules/pkg`), or throwing for a scope with a trailing `/` or a file inside it, which made git fail: a scope that is itself ignored is now answered as one entry in the caller's scope (`node_modules/pkg/`, or the file's path), at the cost of one `check-ignore` run per scoped call (git-cli)
- Fixes a branch tracking a local branch with a `/` in its name (`release/2.0`) being read as on remote `release`, so `fetch` with that branch ran a failing `git fetch release 2.0`, a `fastForward: 'only'` `pull` failed the same way, `GitBranch.remoteName` named a remote that doesn't exist, and publishing such a branch pushed it onto the remote under its local upstream's name (moving the remote's `main` for a branch tracking local `main`): branch reads now keep that git reported the upstream as a local branch, as `GitTrackingUpstream.local` (and `local` on a branch reference's `upstream`), so such a branch has no remote and no remote list is read for it. A branch reference that carries neither `local` nor `remote` on its upstream (one a host built itself) is now looked up in the branch list rather than guessed from the upstream's name. A remote git reports wins over the ref's prefix, so a fetch refspec that writes into `refs/heads/` isn't mistaken for a local upstream, and the current-branch read used before the branch list is loaded reports the same fields; the fetch does nothing and the pull rejects with `PullError` reason `noUpstream` (git, git-cli)
- Fixes the worktree summary's upstream `remote` and `branch` being worked out from the upstream's name against the repository's remotes, so a local upstream named like a remote's branch (`release/2.0` beside remote `release`) got a remote, and a custom fetch refspec got none: it now uses what git reported, `local`, `remote` and `remoteBranch`, and reads the remotes only when git reported neither (git)
- Fixes a `push` with no resolvable remote running a bare `git push` that follows `push.default`, which can push somewhere the caller didn't pick, and a branch reference read before its remote was removed pushing to a folder named like that remote, which git takes as a repository path: a push with a `reference` whose upstream is a local branch, names a remote the repository no longer has (or the remote list can't be read), or has no remote at all, and a push of the current branch with no upstream (which rejected with reason `other`), now reject with a `PushError` with reason `noUpstream` before running git (git-cli)

## [0.15.0] - 2026-10-19

### Added

- Adds `ProviderWarning.selector` (`ProviderWarningSelector`): `listIssueTrackerIssuesPage` now reports an `org` or `project` that matches nothing the connection discovered as one `kind: 'not-found'` warning with `selector: { kind: 'org' | 'project', value }`, on an empty page that is not `fetchFailed` and has no cursor, where it returned an empty page with no warning. Only a complete discovery reports it; when listing the resources or projects failed or was truncated, the read reports that failure as before. A miss is checked against the connection's lists as the provider holds them now, read directly and sharing nothing with the cache, and reported only from them, with `forceSync` too, once an account lookup on a resource they name confirms the connection's credential; when the check matches, the cache was stale, so it is dropped and the read made once more, and a site or project created since is read rather than reported. A selected Jira project deleted while the cached project list still names it reads as empty, as before, and its refusal drops that list, so the next read reports the miss; on Jira Data Center the refusal counts only when it names the user it authenticated (`X-AUSERNAME`), and fails the read otherwise. A `not-found` without `selector` is still a 404, 410 or 422 ([#6014](https://github.com/gitkraken/vscode-gitlens/issues/6014)) (plus/integrations)

### Changed

- Changes Jira Data Center project-scoped failures to name the project by its key in `scope.projectId`, as Jira Cloud does, where they named its numeric id; the project is still read by id ([#6014](https://github.com/gitkraken/vscode-gitlens/issues/6014)) (plus/integrations)
- Changes `listIssueTrackerIssuesPage`'s cursor to track projects by resource and id only, no longer also by key, so a project whose key is renamed between pages is neither read again nor dropped. A cursor from an earlier version still resumes its projects ([#6014](https://github.com/gitkraken/vscode-gitlens/issues/6014)) (plus/integrations)

### Fixed

- Fixes a Jira Data Center token the server rejects being read as projects that no longer exist on a `listIssueTrackerIssuesPage` read of every assignee: Jira Data Center serves such a token as the anonymous user and refuses its project searches with the same `400` "does not exist for the field 'project'", which read each project as empty, an unfailed page, and dropped the cached project list. A refusal that names no authenticated user in `X-AUSERNAME` is now a failed read, with a retry cursor, and keeps the list ([#6014](https://github.com/gitkraken/vscode-gitlens/issues/6014)) (plus/integrations)
- Fixes a Jira Data Center token the server rejects being read as an account with no projects: Jira Data Center serves such a token as the anonymous user, answering its project list with `200 []`, so `listProjects` returned an empty catalog and `listIssueTrackerIssuesPage` reported a selected site or project as a `selector` miss. A response that names `anonymous` in `X-AUSERNAME` to a request sent with a credential is now an authentication failure (`kind: 'auth'`) on every Jira Data Center read, and on every other read through `@gitkraken/provider-apis`; a 401 keeps its own error and body, and a throttle or a server failure its own error. A Bitbucket Data Center refusal naming `anonymous` no longer counts as one from a credential that authenticated ([#6014](https://github.com/gitkraken/vscode-gitlens/issues/6014)) (plus/integrations)
- Fixes a Linear team list or Jira Data Center project list that comes back with no data being read as an account with no teams or projects, an empty success: `listProjects` now reports it as `fetchFailed` with a completeness warning, and `listIssueTrackerIssuesPage` as `truncated` with a retry cursor, so a selected team or project is never reported as missing on its account ([#6014](https://github.com/gitkraken/vscode-gitlens/issues/6014)) (plus/integrations)
- Fixes a Jira Cloud site, Linear organization or Trello board discovery that answered with no data and no error reading as an account with nothing to read: `listIssueTrackerIssuesPage` returned an empty page with no warning, not `truncated` and without a retry cursor, and `listOrgs` / `listProjects` returned an empty list as complete. The discovery is now reported as incomplete, with a "Result completeness could not be confirmed" warning: the issues page is `truncated` and carries a retry cursor, and `listOrgs` / `listProjects` mark the provider `fetchFailed`. A discovery answering `[]` still means no resources, and an unconnected tracker still reads as empty ([#6024](https://github.com/gitkraken/vscode-gitlens/issues/6024)) (plus/integrations)
- Fixes Azure DevOps Server `listPullRequestsPage` and `listIssuesPage` reporting an empty result as complete for a repository scope named as collection `{vdir}` and project `{collection}` (a `{vdir}/{collection}/_git/{repo}` remote) while the collections can't be read. They now report that scope in a warning and mark the page incomplete, as the batch and branch reads already fail it; the searches and their counts re-read the collections and refuse a scope they can't place ([#6021](https://github.com/gitkraken/vscode-gitlens/issues/6021)) (plus/integrations)

## [0.14.0] - 2026-10-18

### Added

- Adds a `paths` option to `getTrackedFiles` and `getTreeForRevision`, and to `getIgnoredEntries` (see Changed), that limits the read to repo-relative folders or files, matched literally, so a host showing a file tree can load one folder at a time and git walks only that folder. An empty `paths` answers empty without running git; without `paths` each read is unchanged. `getTrackedFiles` also takes `cancellation`, and `getTreeForRevision` lists a scope's ancestor folders with it. The GitHub provider still lists only a tree's root, so there `paths` only filters that root listing (git, git-cli, plus/git-github)
- Adds a `beforeIndexLockRetry(lockError)` run option, also on `GitOperationRunOptions` (so `commit`, `reset`, `restore`, `checkout` and the other typed writes that take run options accept it), called before core retries an index write that found `index.lock` held by another process, after the wait and right before the next attempt. The index may have changed while the other process held the lock, so a host can re-check what the retry will act on, such as the staged set a `commit` records; rejecting gives up with that rejection as the run's failure in every `errors` mode, and throwing `lockError` back opts out of the retry. It must not write the index through core, and a run carrying it is never shared with an identical concurrent run (git, git-cli)

### Changed

- Changes `getIgnoredEntries` to take `options?: { paths?: readonly string[]; priority?: GitCommandPriority }` before `cancellation`, the same shape as `getIgnoredPaths`. A host passing `cancellation` as the second argument must move it to the third (git, git-cli)
- Changes branch reads to report a local branch's upstream remote exactly, as `GitTrackingUpstream.remote` (and `remote` on a branch reference's `upstream`), from git's `%(upstream:remotename)` on Git 2.23+ at no extra cost. `GitBranch.remoteName`, `trackingWithoutRemote`, `getBranchNameAndRemote` and `getBranchTrackingWithoutRemote` prefer it, so a host renaming or deleting a branch's remote counterpart no longer parses the upstream itself; it is `undefined` for a local upstream and on older Git, where the first-`/` split remains. Remote-tracking branches (`refs/remotes/...`) are still split at the first `/`, since git has no remote to report for them (git, git-cli)
- Changes `getIgnoredPaths` to take `options?: { priority?: GitCommandPriority }` before `cancellation`, so a caller waiting on the answer (opening a file) can run it as `'interactive'`. A host passing `cancellation` as the third argument must move it to the fourth (git, git-cli)

### Fixed

- Fixes an index-writing run being retried when the held `index.lock` was reported by something the run started rather than by git itself, such as a commit hook whose own `git add` lost the race, which re-ran the whole commit, hooks included: a run is now retried only when git's failure to take the lock is the first thing it printed (git-cli)
- Fixes `getIgnoredEntries` leaving out the ignored entries inside a new untracked folder (a `newpkg/node_modules/` or `newpkg/debug.log` beside an untracked `newpkg/index.ts`), which `git status --ignored` lists. It still lists with `ls-files`, and asks `git status --ignored` only about new untracked folders, without taking `index.lock`, so it never walks the whole repository's ignored trees (`node_modules/` and the like) the way a whole-repository `git status --ignored` does. On Git 2.16+ that `status` uses `--ignored=matching`, which reports a folder an ignore rule matches without walking it, and folds the result back to the same entries (git-cli)
- Fixes `push`, `fetch` with a branch, and a `fastForward: 'only'` `pull` of a branch checked out nowhere splitting an upstream such as `team/fork/feature` at its first `/`, so a remote whose own name contains a `/` was pushed to or fetched from as remote `team` and branch `fork/feature`: the remote is now the longest of the repository's remotes that prefixes the name, read only when the name leaves that ambiguous. The same applies to a branch's PR-base merge target and to remote branch tips in the graph. Adds `splitRemoteBranchName(name, remoteNames)` (git, git-cli)
- Fixes `getIgnoredPaths` reading each path as a pathspec, so a file named `:secret` was answered as `secret` (and reported ignored when `secret` is): a path starting with `:` is now checked as that exact file and comes back in the caller's spelling (git-cli)

## [0.13.0] - 2026-10-18

### Added

- Adds `GitPausedOperationsSubProvider.hasPausedOperation(repoPath, cancellation?)`, which answers whether git's dir holds a sentinel of any in-progress operation (merge, cherry-pick, revert, rebase, `git am`, or a sequencer run with a `todo`) from presence alone. Unlike `getPausedOperationStatus`, it is also `true` for states that can't be described, such as a stopped `git am`, a rebase between steps, or a sequencer it can't parse, and it rejects when git's dir can't be read rather than answering `false` (git, git-cli)
- Adds a `paths` option to `getUntrackedFiles` to limit the read to repo-relative files or folders. Paths match literally, so a folder named like a glob (`[id]/`) doesn't pull in its siblings; long lists are split to fit the command line; and an empty array answers empty without running git (git, git-cli)
- Adds `getAheadBehindCounts(repoPath, base, options?: { remotes?: boolean; refs?: readonly string[] }, cancellation?)` to `GitBranchesSubProvider`, returning how far every branch has diverged from `base` as a `Map<string, { ahead: number; behind: number }>` keyed by full ref name (`refs/heads/x`, plus `refs/remotes/<remote>/x` with `remotes`); symbolic refs such as `refs/remotes/origin/HEAD` are left out. `refs` limits it to those full ref names, so a host counts only the branches it shows. It uses one `for-each-ref` on Git 2.41+; before that, one `for-each-ref` and one `rev-parse` plus a background-priority count for each distinct branch tip not at `base`, remembering each count by its pair of commits (outside shallow clones) so a repeat call recounts only the tips that moved. It rejects when `base` can't be resolved or the counts can't be read (git, git-cli)
- Adds the `git:for-each-ref:ahead-behind` git feature (Git 2.41), for `%(ahead-behind:<commit>)` in `for-each-ref` formats (git, git-cli)
- Adds the `git:worktree:list:lock-reason` git feature (Git 2.31), for `worktree list --porcelain` printing a lock's reason (git, git-cli)
- Adds `getIgnoredEntries(repoPath, cancellation?)` to `GitProvider`, which lists the working tree's ignored entries as `git status --ignored` does: repo-relative `/`-separated paths, with a directory whose contents are all ignored as one entry with a trailing `/`, sorted and not capped (git, git-cli)
- Adds `getIgnoredPaths(repoPath, paths, cancellation?)` to `GitProvider`, an exact `git check-ignore` of which of the given repo-relative paths are ignored, returned as a `Set<string>`. A tracked file isn't reported, and it answers where the in-memory `GitIgnoreFilter` errs toward not-ignored (git, git-cli)
- Adds `getMergedBranches(repoPath, into, options?: { remotes?: boolean }, cancellation?)` to `GitBranchesSubProvider`, returning the full ref names (`refs/heads/x`, plus `refs/remotes/<remote>/x` with `remotes`) of the branches whose tips are reachable from `into`, in one `for-each-ref --merged`. It is ancestry only, so a squash-merged or cherry-picked branch isn't included (use `getBranchMergedStatus` for that heuristic), and a branch whose tip equals `into`'s is. Symbolic refs are left out, and it rejects when `into` can't be resolved (git, git-cli)
- Adds `GitProvider.onDidAnnounceChanges`, which fires `AnnouncedRepositoryChanges` (`{ repoPath, changes }`) as the provider announces one of its own writes, once per path (sibling worktrees included), after the write finished and its caches were evicted. `GitService` forwards it to its watch service (git, git-cli)
- Adds an opt-in polling fallback for paths a watcher can't watch (WSL `/mnt` drives, network shares, FUSE mounts, UNC paths). A host passes `watchPolling: WatchPollingOptions` to `createCliGitService` or `GitService.createSingleton(watchingProvider, { watchPolling })`; it requires `stat(path)` and takes optional `isActive`, `intervalMs` (60000), `activeCheckMs` (5000, used only with `isActive`), `getRefs` and `getWorkingTreeFingerprint`. With no option nothing changes (git, git-cli)
- Adds `FileWatcherOptions.onDidChangeReliability` and the `FileWatcherReliability` type (`'reliable' | 'unreliable' | 'unwatchable'`), through which a `FileWatchingProvider` reports that a watcher is only partly trusted (polled beside) or can't watch (polled instead); core polls the git dir of such a watcher and feeds the changes through the same classification as native events, and rescans when a watcher recovers from `unwatchable`. It is passed only when the host opted into polling (git)
- Adds `RepositoryWatchService.getWatchMode(repoPath)`, returning `'poll'` while a watcher is polled in place of a native one, `'events'` while watched natively, and `undefined` when nothing watches the repository, and `onDidChangeWatchMode`, which fires `{ repoPath, mode }` as it changes between `'events'` and `'poll'` while the repository is watched (git)
- Adds `forkPoint`, `tier` (`AheadOfBaseTier`: `'user'`, `'detected'`, `'recorded'`, `'created'` or `'default'`) and `reason` to `getAheadOfBase`'s result, and `forkPoint` and `tier` to `WorktreeSummaryBase`. `forkPoint` is where HEAD forked from the base, so a host can cut a diff or log at the fork rather than at the base's tip; `tier` says which source decided the base; and `reason` (`'none'`, `'self'` or `'unborn'`), set when there is no base, tells nothing being found from the branch being its own base at HEAD's commit and from an unborn HEAD. All three come from work the read already does, so no git run is added (git, git-cli)
- Adds a one-time `git remote set-head -a` after a fetch or pull core runs, on Git before 2.48, for each remote that fetch read with its configured refspecs and whose `refs/remotes/<remote>/HEAD` symref (the default branch the base reads) is missing — Git 2.48 and later create it on such a fetch themselves. It runs at most once per repository and remote, isn't awaited by the fetch, can't prompt (credential, askpass and SSH prompts off) and gives up after 10 seconds; core otherwise never contacts a remote for the default branch (git-cli)
- Adds the `skipUserTarget` and `preferredTarget` options to `getAheadOfBase`, and the `'preferred'` tier (`AheadOfBaseTier`). `skipUserTarget` leaves the user's merge target out, giving the automatic order a merge-target picker shows and letting a host tell whether the user's pick matches it. `preferredTarget` is tried before every other source, also on a detached HEAD, so a diff or log can run against a target picked for the moment; it is measured like a recorded one (as itself or its tracking ref, whichever forked nearer), and tier `'preferred'` tells the host it was used; any other tier, or no base, means it fell through to the usual order as unusable (git, git-cli)

### Changed

- Changes the warning for a Jira or Jira Data Center issue that `@gitkraken/provider-apis` can't read to `kind: 'unreadable-items'`, a new `ProviderWarningKind` member, where it was `'other'`, so it is recognized by its kind rather than its message. It carries `unreadableItems: { keys, complete }` (the new `ProviderWarningUnreadableItems`): the keys of the issues left out, read from provider-apis' message, and whether they are all of them. The read still sets `fetchFailed`, but no longer retracts the omissions of the read, since no request failed. The `ProviderWarningKind` union widened, so an exhaustive `switch` on it needs a new case ([#6011](https://github.com/gitkraken/vscode-gitlens/issues/6011)) (plus/integrations)
- Changes `listIssueTrackerIssuesPage` to report a Jira project cut short by its page backstop with one warning per project, naming it in the message and in `omission.scope`, where it reported one warning for the whole page. A relationship of a user-scoped Jira read stopped by the backstop is now a `pagination-incomplete` omission scoped to its project rather than an unscoped one, with the omission's message. So is a Jira project read stopped by the backstop after a page that dropped an issue, where it was a failure. Linear and Trello keep the warning for the whole page ([#6011](https://github.com/gitkraken/vscode-gitlens/issues/6011)) (plus/integrations)
- Changes setting an upstream, renaming or deleting a branch, creating one from a remote-tracking start point without `noTracking` (including `checkout` and `createWorktree` with `createBranch`), where git's default `branch.autoSetupMerge` writes its tracking, adding or removing a remote, and `setConfig` (for the repository's own config, not `global` or a custom `file`) to announce `config` through `hooks.repository.onChanged` along with `heads` or `remotes`, where they announced only those (or nothing), since each rewrites `.git/config`. A host that emitted the config change itself after these writes should stop, or it announces it twice. A raw `git branch` run with `notify: 'infer'` announces `config` only for a rename, copy, delete, upstream, `--track` or `--edit-description` form (git, git-cli)
- Changes `getUntrackedFiles` to take an `options` parameter (`{ paths?: readonly string[] }`) before `cancellation`: `getUntrackedFiles(repoPath, options?, cancellation?)`. A caller passing a cancellation signal as the second argument must pass `undefined` for `options` first (git, git-cli)
- Changes typed writes to announce through `hooks.repository.onChanged` (and reset their caches) once git has run, whether it succeeded or failed, where they announced only on success. A commit refused by a hook, a half-finished `reset`, `restore` or `checkout`, a merge or rebase that failed for a reason other than conflicts, a rejected branch push or delete, and a failed stash, tag, remote or worktree write can still change HEAD, the index or refs, so a host that emitted the change itself in a `finally` block should stop. A write that rejects its arguments before calling git still announces nothing (git-cli)
- Changes `Git.rev_parse__git_dir` to reject with git's error on any failure other than "not a git repository", where it resolved `undefined` for every failure. It still resolves `undefined` when git reports the path isn't in a repository, and now also when the path doesn't exist, so a caller that treated `undefined` as "not a repository" must now also handle a rejection for dubious ownership, a timeout or cancellation, or a missing git binary (git-cli)
- Changes `push` to pass `-u` (`--set-upstream` when publishing) only when the push establishes tracking (publishing, or a branch whose upstream is missing), where it passed `-u` for any branch with an upstream and so rewrote the same tracking into `.git/config` on every push. The push now announces `config` only when it sets tracking, so a host that ran its own push to avoid the config write and its watcher events no longer needs to (git-cli)
- Changes index-writing git runs (`add`, `checkout`, `commit`, `mv`, `read-tree`, `reset`, `restore`, `rm`, `switch`, `update-index`, and `apply` with `--index`, `--cached` or `--3way` but not `--check`) to run one at a time per checkout, in arrival order, and to retry up to three times (after 100, 200 and 400ms) when `index.lock` is held by another process, where a second write, or another process's, made git fail at once. Multi-step and long-running verbs (`stash`, `merge`, `rebase`, `cherry-pick`, `revert`, `am`, `pull`) and runs with their own `GIT_INDEX_FILE` are left out. A host that queued and retried its own index writes can drop that (git-cli)
- Changes announcements to reach every registered worktree of the repository: a write in one worktree now also announces, through `hooks.repository.onChanged` and with each sibling's own caches and status clock reset (the shared caches are reset once, for the write's checkout, before any path is announced), the part of its changes that worktrees share (`heads`, `tags`, `stash`, `remotes`, `worktrees`, `config`) to each sibling. An empty or `unknown` change reaches them as every shared kind, and `closed` reaches none. Each path hears a write once, so a host that re-announced shared changes for the main checkout itself should stop (git-cli)
- Changes the watcher to report core's own writes once: a write's announcement now replaces the watcher's pending changes of the kinds it announced and fires the announced kinds as the watch session's one event for the write (every kind a watcher reports for an empty or `unknown` announcement), merging the write's late `.git` echo into it, so subscribers no longer re-read status, log and refs for that echo. Watcher changes are never dropped: one of an announced kind arriving after the announced event fired, or later than the debounce delay after the announcement, is reported as usual, so an outside change right after a write (a `git push` just after a fetch) still refreshes. Other kinds, injected changes, overflow rescans and working-tree changes pass untouched. The event's new `WatcherRepoChangeEvent.announced` names the kinds that come only from such announcements, which `hooks.repository.onChanged` already delivered with their caches evicted, so a host that handled the hook can skip them; a kind the watcher or an injected change also reported in the same window isn't among them, save the write's own echo, and `WatcherRepoChangeEvent.getUnannouncedChanges()` returns the rest. `createCliGitService` skips those kinds when it applies the event to the provider's cache, so what a host re-read after the hook is kept (git, git-cli)
- Changes the announcement of a write to evict everything the watcher's echo used to for the write's own checkout, so a host without a model that reinjects changes doesn't keep stale caches (git-cli)
- Changes `getAheadOfBase`'s default branch to prefer the `upstream` remote over `origin`, then the first remote, reading the local `HEAD` symref of the first of them that has one (so an `upstream` added after cloning, which has none, doesn't hide `origin`'s), else guessing `<remote>/main` then `<remote>/master` in the same remote order, and using the remote ref (`<remote>/<name>`) when no local branch of that name exists, where it read only `origin/HEAD` and only as a local branch; and on the default branch itself it now measures against the branch's upstream — `upstream/<branch>` when an `upstream` remote has it, else `<branch>@{u}` — as `tier: 'upstream'` (a new `AheadOfBaseTier` member), so unpushed commits on `main` count, where it reported no base. It answers no base with `reason: 'self'` when there is no upstream or it sits at HEAD's commit, and never contacts the network (git, git-cli)
- Changes `getAheadOfBase` to take `branch: string | undefined` and, for a detached HEAD (`undefined`, or a detached-HEAD name as before), to measure against the default branch, tier `'default'`, with no self check, where it answered no base. The worktree summary now reports that base for a detached HEAD too (git, git-cli)
- Changes `getAheadOfBase` to take an `options` parameter before `cancellation`: `getAheadOfBase(repoPath, branch, options?, cancellation?)`. A caller passing a cancellation signal as the third argument must pass `undefined` for `options` first (git, git-cli)
- Changes `getAheadOfBase` to measure a branch with no stored merge target or recorded base against the branch git's reflog says it was created from (`git switch -c feat upstream/main`), as `tier: 'created'` (a new `AheadOfBaseTier` member), so a fork's branch cut from `upstream/main` no longer counts the commits `origin` hasn't caught up on. Only a local or remote-tracking branch counts — not `HEAD`, a sha, a tag, or the branch's own remote copy (`git switch feat` from `origin/feat`) — and the default branch itself still measures against its own upstream. The default branch wins, as `tier: 'default'`, when HEAD forked strictly nearer to it (a branch cut from one since merged and rebased onto the default), so a stacked branch keeps its unmerged parent. Both are also compared with the `upstream` remote's copy (`upstream/main`), which wins when HEAD forked strictly nearer to it, keeping the tier; a synced fork keeps `main` or `origin/main`. Nothing is written back. The reflog is read once per branch per session, only when no stored target resolves; a branch with a usable created-from also reads the default's fork points alongside, and the `upstream` comparison costs one fork-point read (none when that copy sits at the compared branch's or its tracking ref's tip), with `dependsOn` then naming `refs/remotes/upstream/<name>` (git, git-cli)
- Changes `onDidChangeMergeTargets` to also fire for core's own writes of a branch's merge target, detected target or recorded base, once per write, naming the branch, and only when the value changed — not for the saves core makes itself while answering a read; the watcher's later report of the same write doesn't fire it again. A host that raised its own merge-target change after calling `storeUserMergeTargetBranchName`, `storeMergeTargetBranchName` or `storeBaseBranchName` can stop, and a listener must not write merge keys back in response, or it loops (git, git-cli)
- Changes the worktree summary to re-read its base as soon as core writes the branch's merge target or base, so `getSummary` right after an awaited store returns the new base; the watcher's later report of the same write doesn't recompute it again. Only the writing repository's summaries re-read, through the new optional `GitProvider.getCommonPath` (git, git-cli)

### Fixed

- Fixes Azure DevOps Services and Server issue lists omitting Removed or Completed work items without closure dates. State filters now reach project and account-wide reads, and workflow metadata is shared with identity and presentation reads. The metadata is kept for 5 minutes per project, work item type and token; a failed metadata read is kept for 30 seconds, so reads in that window fail with the same error before the next one retries ([#6013](https://github.com/gitkraken/vscode-gitlens/issues/6013)) (plus/integrations)
- Fixes `listIssueTrackerIssuesPage` publishing no warning for a Jira project, or a relationship of a user-scoped Jira read, cut short by the page backstop when the read also failed, which an issue another project or relationship couldn't read is enough for: the skipped issue then stood for the whole gap. The cut is now reported for its project whatever else failed. A Jira issue that can't be read is no longer published as an authentication, rate-limit or not-found failure, nor as an unreachable server, when its own error names an HTTP status ([#6011](https://github.com/gitkraken/vscode-gitlens/issues/6011)) (plus/integrations)
- Fixes Azure DevOps remotes in the legacy `{org}.visualstudio.com/DefaultCollection/{project}/_git/{repo}` form (any casing of `DefaultCollection`) having no `providerDesc` and a `repoDesc.name` that kept the collection segment, so every pull request, work item and commit author read threw `Invalid Azure repository descriptor`. The provider now maps them to `owner: '{org}'` and `name: '{project}/_git/{repo}'`. Remotes with no project segment (`{org}.visualstudio.com/DefaultCollection/_git/{repo}`, `{org}.visualstudio.com/_git/{repo}` and `dev.azure.com/{org}/_git/{repo}`) resolve with the project named after the repository, and their `#` work item autolink points at the organization rather than a malformed URL. `parseAzureHttpsUrl` follows the same rules and returns percent-decoded names; it now also throws for a URL with segments after the repository name (a pull request page, for one), which its unanchored match used to accept; `getAzurePullRequestIdentityFromMaybeUrl` now reads a pasted dev.azure.com or visualstudio.com pull request URL with that same parser (so the legacy and project-less forms resolve, `_git` matches in any casing, and a dev.azure.com URL with more than an organization and a project before `_git` no longer resolves); Server URLs keep their own rules ([#5999](https://github.com/gitkraken/vscode-gitlens/issues/5999)) (git, plus/integrations)
- Fixes Azure DevOps Server repository scopes a consumer parsed from a remote cloned without the project segment behind a virtual directory (`{vdir}/{collection}/_git/{repo}`), named as collection `{vdir}` and project `{collection}`, reading nothing: the repo-scoped pull request and issue reads (`listPullRequestsPage`, `listIssuesPage`), `searchPullRequestsPage` / `searchIssuesPage` and their counts, `getPullRequestsForBranches` and the pull request and issue batch and etag reads were refused or answered 400 "A project name is required in order to reference a Git repository by name". The integration now settles such a scope against the collections it discovers, as it settles a remote's own descriptor since #6000 ([#6009](https://github.com/gitkraken/vscode-gitlens/issues/6009)) (plus/integrations)
- Fixes Azure DevOps remotes of a repository named after its project and cloned without the project segment (`{collection}/_git/{repo}`, the clone URL TFS 2018 reports) never reading pull requests, linked pull requests or commit authors. On a server at the host root the remote now has a project, so `repoName` reads `{repo}/_git/{repo}` and `providerDesc` is set where both were missing; behind a virtual directory, over HTTPS or SSH, the Azure DevOps Server integration tells the collection from a virtual directory by the collections it discovers, and `resolveRepository` reports the repository's own collection and project. A failed or canceled `getDefaultBranch` or `getRepositoryMetadata` lookup is no longer cached as an answer (a missing repository still is), as a failed pull request lookup already wasn't ([#6000](https://github.com/gitkraken/vscode-gitlens/issues/6000)) (git, plus/integrations)
- Fixes a worktree's lock reason reading as a bare `locked: true` on Git before 2.31, which prints `locked` without the reason: `getWorktrees` now reads the reason from the worktree's admin `locked` file, only on Git before 2.31 (git-cli)
- Fixes lock and prunable reasons with unusual characters (e.g. a newline or a tab) arriving C-quoted: `parseGitWorktrees` now unquotes them (git-cli)
- Fixes `onCurrentBranchAccessed`, `onCurrentBranchModified` and `onCurrentBranchAgentActivity` dropping calls: each kept only its last call across every repository for 2.5 minutes, so of two checkouts stamped close together only one was recorded, minutes later. They now record each repository's branch, at most once per key per 5 minutes per branch, write one at a time per repository, and return a promise that settles once the write is done (it never rejects), so a host that wrote the `gk-last-*` keys itself can call them instead. The interface now also documents what each stamp means (`gk-last-modified`: the working tree or index changed while on the branch, not only commits) (git, git-cli)
- Fixes `getBranches`, `getBranch` and `getWorktrees` returning a branch's old `lastAccessedDate`, `lastModifiedDate`, `agentLastActivityAt` and disposition after `onCurrentBranchAccessed`, `onCurrentBranchModified`, `onCurrentBranchAgentActivity` or a `setGkConfig` of one of those keys wrote a new value, until the next ref or config change: core's write now updates the cached branch lists, current branches and worktrees of the repository and its worktrees in place, with no re-read, and clears them only for a branch's first stamp or while one of them is still being read. `GitWorktree.effectiveDate` is no longer memoized, so it follows (git, git-cli)
- Fixes a write to `.git/gk/config` failing on the file's lock when another write landed at the same moment (a merge-target pick beside an activity stamp or a disposition, say), so the user's pick was rejected: `setGkConfig`, `removeGkConfigBranchSection`, `renameGkConfigBranchSection` and the legacy-key migration now write each repository's file one at a time (a key's writes in call order), and every `git config` run (`.git/config` and `.git/gk/config` alike, from any caller) retries up to three times (after 100, 200 and 400ms) when another process holds the file's lock, where git failed at once. Other verbs that write config, such as `branch -m`, aren't retried, since they can fail after a partial change (git-cli)
- Fixes `getBranches` and `getBranch` keeping a branch's old `lastAccessedDate`, `lastModifiedDate`, `agentLastActivityAt` and disposition after another process (another host sharing the repository) changed them in `.git/gk/config`, until the next ref change: the watcher's reconcile of that file now also tracks these keys and updates the cached branches in place when one changed (clearing them only where it can't), never for core's own write, and never firing `onDidChangeMergeTargets` (git, git-cli)
- Fixes a git run's own `timeout` being ignored when the host disabled the default timeout (`gitTimeout: 0`), so a run with its own cap, such as `getContributorsStats` given a `timeout`, or the background `remote set-head` after a fetch, could run unbounded (git-cli)

## [0.12.0] - 2026-10-16

### Added

- Adds `orgId` to `ProviderOrganization`: the parent's stable id where `org` is only its label. `listProjects` sets it on Jira projects (the site's id, or the Data Center instance's domain), which is what `listIssueTrackerIssuesPage` takes as `org` for Jira (plus/integrations)
- Adds `isTerminalIssueStateCategory`, whether an issue state category ends the issue: `DONE` or `CANCELED` (git)
- Adds the workflow state and its category to Azure DevOps work items (`providerState`, and `issueType` on the native point and search reads), with `Removed` reported as `CANCELED`. The category is read from the work item type's states endpoint (`api-version=6.0-preview.1`, which Azure DevOps Server 2020 requires) and cached per host, project, type and credential for 5 minutes (GKDEV-3655) (plus/integrations)

### Changed

- Changes `listProjects` to publish a Jira project's key as its `name`, where it published the display name, so the item names what the project reads take; the display name is no longer on the item (plus/integrations)
- Changes `listIssueTrackerIssuesPage`'s `org` and `project` to select Jira sites and projects only by their canonical key (a site's id, a project's key), no longer also by a site's label or a project's name or id: a remembered selection whose site or project was removed selected another one that carried the old value as a name or id. Linear and Trello still match any identifier (plus/integrations)
- Changes `IssueProviderState.category` to also be `CANCELED`, for abandoned work (canceled, duplicate, removed): `toIssueShape` and `fromProviderIssue` close it as they close `DONE`. Linear's canceled and duplicate states now report `CANCELED` where they reported `DONE`, so a consumer that tests `category === 'DONE'` for a closed issue should test `isTerminalIssueStateCategory` instead (git, plus/integrations)
- Changes a user-scoped Jira Cloud read of a single project to read that project on its own instead of through the multi-project search, at the same cost, so a failure partway through its pages is attributed to the project rather than only to the site, and its truncation is reported per project (plus/integrations)
- Changes Azure DevOps work items to close by their state's category as well as their closed date, on the full reads and the cheap etag check alike: a work item in a `Completed`, `Resolved` or `Removed` state with no closed date now reads closed, and its etag changes once. Every work item read now needs its type's states: when that read fails, a project list keeps its rows (the failed type's without a category) as a partial collection with a failure scoped to the project, while a read by id (`getIssuesBatch`) and the cheap etag check fail. A project list keeps only the work items in the states it asked for: provider-apis selects open ones by their dates, so a `Removed` work item with no closed or resolved date is now left out of an open list rather than listed closed, and a closed-only list still doesn't select it. The native work item path asks for the states endpoint with the same `api-version`. Snapshots cached before this change carry no category and can't be reclassified until they are refreshed (GKDEV-3655) (plus/integrations)
- Changes Jira Data Center projects to carry their project key, which `listProjects` publishes as `name` and `listIssueTrackerIssuesPage` selects by, where they carried the display name (provider-apis now reports the key of `/rest/api/2/project`, GKDEV-3654); a project without one falls back to its numeric id. A Data Center project selection saved as its display name must be picked again, and a page cursor from before this change is best restarted: it re-reads the projects it had completed and no longer recognizes the ones it was retrying (plus/integrations)

### Fixed

- Fixes Jira and Jira Data Center issues in a done status category reading as open (`closed: false`, `state: 'opened'`) on every read but the batch read by key, with no `providerState.category`, so a closed lookup missed them and an open one returned them (gitkraken/kepler#4010). `@gitkraken/provider-apis` 0.65.1 maps the category from the status category's stable `key` rather than its localized `name`, and no longer reads an unrecognized one as `DONE` (GKDEV-3656), so `toIssueShape` now trusts it for Jira as for every other tracker: an issue closes when its category is `done`, and stays open in any other, Jira's "No Category" included, whatever language the instance uses. Every Jira read now reports `providerState.category`, and a Jira Data Center issue in a done category changes its `getIssuesBatch` etag once (plus/integrations)
- Fixes Jira and Jira Data Center searches failing a whole page when one issue's type hides a field such as Fix versions or Comment, so Stories and Sub-tasks vanished from issue lists while Epics showed: such an issue is now read, one that still can't be read is dropped and reported (next entry) instead of failing its page, and a page whose every issue is unreadable comes back partial instead of ending the drain. By bumping `@gitkraken/provider-apis` to 0.65.0, which also brings the Linear and Jira Data Center changes above (GKDEV-3652, GKDEV-3653) (plus/integrations)
- Fixes Jira and Jira Data Center issue reads discarding the collection metadata of each search page, so an issue `@gitkraken/provider-apis` drops because it can't read it (GKDEV-3652, e.g. one whose type hides a field the normalizer needed) vanished with no warning. Project reads (`listIssueTrackerIssuesPage`, `IssuesIntegration.getIssuesForProject*`) keep its siblings and now report the drop as a `provider` failure scoped to its project: `fetchFailed`, a warning, and the project `truncated` with recovery `none`. A user-scoped search across projects that hits one is read project by project; on Jira Data Center a search that names a single project is read as that project from the start, so a dropped issue costs no second read. A run of pages that dropped issues is reported once per scope, naming the first page's keys and how many more pages dropped issues, rather than once per page. A page whose every issue was unreadable no longer loses its failure to a later page error, and a project read the page backstop stopped after such a page also reports the backstop. `searchMyIssuesWithTruncationResult` (account-wide, which no facade read reaches for these trackers) carries the same metadata on both hosts; on Jira Cloud each site is drained on its own, so a site whose read failed keeps what it read and is reported as that site's failure (a refused one going through the scoped auth check) instead of being only logged, and a site the page backstop stopped makes the read `truncated`. The metadata comes from `@gitkraken/provider-apis` 0.65.0 ([#5992](https://github.com/gitkraken/vscode-gitlens/issues/5992)) (plus/integrations)
- Fixes Jira Cloud's per-project issue read addressing the project by its display name, which JQL resolves against project keys first, so a project named like another project's key read that project's issues; it now reads by key, as the multi-project search does, and attributes its failures to the key (plus/integrations)
- Fixes Azure DevOps repository-scoped issue reads (`listIssuesPage({ repos })`, `getMyIssuesForRepos`) dropping a project read's own collection metadata and truncation, so a project read that came back incomplete was reported as complete (plus/integrations)
- Fixes the Linear cheap etag check treating a `duplicate` issue as open while the full read closes it, which made the two compute different etags (plus/integrations)

## [0.11.1] - 2026-10-16

### Added

- Adds tip commits to `WorktreeSummary`: `sha` is HEAD's commit (`undefined` before the first commit) and `base.sha` is the base ref's tip, so a host can key on commits rather than counts. A commit and a fast-forward of the base that leave every count the same now change the summary and fire. `getAheadOfBase` answers the tip as `base.sha`, resolved from the cached ref list in git's own order (a tag before a same-named branch), and its `dependsOn` now names that tag too, so the tag moving recomputes the base. Both come from reads the summary already does, except that a recompute of only the base re-reads the shared ref list when the ref move that triggered it cleared that list (git, git-cli)
- Adds `baseDependsOn` to `WorktreeSummary`: the full ref names whose movement can change the base answer, as `getAheadOfBase` reports them, taken from the summary's own base read and given with or without a base. A host can narrow a watch subscription's `relevantRefs` to it without reading the base again, and a change to the list alone fires (git)
- Adds `targetKeys` to `ProviderWarning`: a batch read's warning (`getPullRequestsBatch`, `getIssuesBatch`, `getPullRequestsForBranches`) names the keys of the targets it concerns — the target that was refused or failed, or every target of an integration call that failed as a whole — so a caller that merges several callers' targets into one call can hand each failure only to its own targets. A warning without it refused the whole call before any target was read. Equal warnings merge their keys rather than one being dropped (plus/integrations)

### Fixed

- Fixes `getAheadOfBase` answering a stale count against a tag-named base after the tag moved: a tag change now clears the cached commit counts and merge bases, which are keyed by ref name, as a branch move already did (git)

## [0.11.0] - 2026-10-15

### Added

- Adds `maxWaitMs` to `RepositoryWatchSession.subscribe` and `subscribeToWorkingTree`, and `defaultRepoMaxWaitMs` / `defaultWorkingTreeMaxWaitMs` to `RepositoryWatchService`'s options: a flush happens no later than that long after the first pending change, however long activity continues. Across subscribers the shortest delay and the shortest max-wait win; `Infinity` opts a subscriber out of the cap (git)
- Adds which refs moved to `WatcherRepoChangeEvent`: `refs` holds the full ref names (or ref directories, or `HEAD`/`ORIG_HEAD`) whose files changed, and `mayHaveChangedRef(ref)` answers conservatively, treating a change with no name (a `packed-refs` rewrite, a `config` change, an injected change) as moving every ref of its kind. `RepositoryWatchSession.subscribe` takes `relevantRefs`, a list read at delivery, which narrows that subscription's events to changes that may move a listed ref, so a linked worktree's subscriber can skip sibling branches' commits; other subscribers and cache invalidation still see every change (git)
- Adds `branches.getAheadOfBase(branch)`: how far HEAD has moved past the base its branch was cut from, and which ref it was measured against. Bases are tried in trust order (the user's merge target, the detected one, the recorded `gk-merge-base`, then the local default branch), only recorded values count (never a reflog guess), and a target that no longer resolves falls through. Each is measured as itself or its tracking ref, whichever forked nearer HEAD, so a stale local `main` doesn't count commits `origin/main` already has. A base that is the branch itself, by name or as its copy on one of the repo's remotes, at HEAD's own commit answers no base rather than 0 ahead. It answers `{ base, dependsOn }`: `base` is the ref and count, `undefined` when there is no base (also on a detached HEAD or one with no commit yet), and `dependsOn` lists the refs whose movement can change the answer, given even without a base so a watcher learns when one appears. A count that can't be read rejects with git's error rather than answering no base (git, git-cli)
- Adds an exclude set to the file-watcher seam, so a native watcher can prune ignored directories before making any OS watch: `FileWatchingProvider.createWatcher` takes `options.excludes` (directories relative to the base path, each pruned with its subtree; globs or literal paths), and a provider that prunes natively sets `supportsExcludes`. Core always passes `**/node_modules` and `**/.git` for the working tree and the `.git` subtrees nothing reads (`objects`, `logs`, `hooks`, …) for `.git` watchers; for a `supportsExcludes` provider it adds the directories an ignore rule matches, read from git (new `GitProvider.getIgnoredDirectories`), and re-creates the working-tree watcher, new before old, when ignore rules change or an ignored directory appears after it started (a first build's `dist/`) (git, git-cli)
- Adds an `overflow` reason to `FileWatchEvent`, so a watcher that dropped events can make core resync: on the working tree it becomes an incomplete change (consumers refresh everything) and reloads the ignore rules, since a lost `.gitignore` edit would leave them stale; on a `.git` watcher every kind a watcher can report, which clears every cache type and refreshes every subscriber without unregistering the repository; and on `RepositoryInitWatcher` an `onDidCreate` for the overflowed path so the host rescans it for repositories. A reported directory now stands for everything beneath it, and `RepositoryWorkingTreeChangeEvent.changed(uri)` matches a file under a changed directory, since a native watcher can miss the files of a just-created directory (git)
- Adds `WorktreeSummaryService` (`GitService.summaries`, present when a `watchingProvider` is): a cached summary of each subscribed worktree (branch, detached, upstream, ahead/behind, dirty, and ahead-of-base from `getAheadOfBase`), kept current by the watch layer. An event re-reads only the fields it can affect (an edit runs only the dirty probe; an unrelated branch moving reads nothing), one read runs per worktree at a time, `onDidChange` / `onDidChangeSummary` fire only when a value changes, and a failed read keeps the last values marked `stale`; when only the base can't be read, the other fields still update. It watches only while subscribed (git)
- Adds `onDidChangeMergeTargets` (`GitService`, `GitProvider`, `Cache`): fires when an external `.git/gk/config` write changed a branch's merge-relevant keys (`gk-merge-base`, `gk-merge-target`, `gk-merge-target-user`, `gk-target-base`), naming those branches, once per repository (`repoPath` is its common path) and after the derived caches were cleared. It never fires for a rewrite that only touches activity timestamps, nor for core's own writes, including a branch delete's or rename's section rewrite; `refs` is `undefined` (any branch may have changed) for the coarse fallback (no reconciler, or a failed reconcile) or when there was no earlier snapshot to diff against (git, git-cli)

### Changed

- Changes the watch debounce to flush during continuous activity: repository changes flush at least every 2 s and working-tree changes at least every 10 s by default, where a steady stream of events (a long rebase, a build writing into the working tree) used to defer every flush until it stopped. Recording an event no longer re-arms a timer or allocates an event object (git)

- Changes the `worktrees` repository change to mean only that the worktree list, or what `git worktree list` reports per worktree (its HEAD, lock or location), changed. A linked worktree's own index, paused-operation and HEAD writes reach only that worktree's session, through its own gitdir watcher, instead of waking every worktree sharing the repository as `worktrees`; a sibling's HEAD change still reaches the others as `worktrees`. A main checkout no longer receives each shared `.git` change twice once a linked worktree is watched (git)

### Fixed

- Fixes the watch layer's gitignore filter answering differently from git, which let ignored output reach subscribers as working-tree changes or, worse, dropped real changes: it now honours nested `.gitignore` files (deeper ones overriding, nothing re-included beneath an ignored directory), reads `info/exclude` from the common git dir for a linked worktree, applies `core.excludesFile` < `info/exclude` < `.gitignore` in that order rather than in whichever order the reads finished, resolves `core.excludesFile` as git does (a `~/` path expanded, and `$XDG_CONFIG_HOME/git/ignore` or `~/.config/git/ignore` when unset), and matches case the way git does (`core.ignorecase`, else the platform default). An edited nested `.gitignore` reloads it, and a burst of edits costs one trailing reload rather than one per file. Where its matcher can't tell, it answers "not ignored", which costs a refresh rather than a missed change (git, git-cli)
- Fixes a standalone `createCliGitService` with a `watchingProvider` never re-reading the last-fetched time after a fetch: FETCH_HEAD reached only the per-watch `onFetchHeadChanged` hook. `RepositoryWatchService` now has a global `onDidChangeFetchHead` event, and the standalone service bridges it to the cache's `lastFetched` (git, git-cli)
- Fixes working-tree and repository change events advancing the wrong status clock when a host passed a path spelled differently from the cache's key (a Windows drive-letter case, backslashes or a trailing separator): `RepositoryWatchService.watch` and `getSession` key sessions by `getRepositoryKey`, so every session, event and hook carries the same key status reads fence on, and two spellings of one repository share a session (git)

## [0.10.7] - 2026-10-15

### Changed

- Changes `getCurrentAccount` to answer for Jira Cloud, Linear and Trello, and resolves it before an issue tracker read so a host's current-account cache knows the viewer while mapping that read's issues; only Jira Data Center still refuses (plus/integrations)

## [0.10.6] - 2026-10-13

### Added

- Adds optional `getSymbolicReferenceNameOrMissing` to the refs sub-provider: `getSymbolicReferenceName`'s answer plus `missing`, which is true only when git confirmed the ref doesn't exist (`rev-parse --verify` exit 1), never for a read that didn't complete (git, git-cli)

### Changed

- Changes `getStoredMergeTargetBranchName` to skip a stored merge target whose branch git confirms is gone: it checks the user's pick, then the detected target, returns the first that exists (resolved to its symbolic name), and keeps one it couldn't check. It takes optional `options` (`detectedOnly`, `priority`) and `cancellation`. `getStoredUserMergeTargetBranchName` and `getStoredDetectedMergeTargetBranchName` still return the raw stored values (git, git-cli)

### Fixed

- Fixes `getBranchContributionsOverview` measuring against a merge target whose branch no longer exists: a confirmed-gone stored target or pull request base now falls through to the base and default branch, and a gone base is never stored. `storeMergeTargetBranchName` also no longer rewrites an unchanged value (git-cli)

## [0.10.5] - 2026-10-08

### Added

- Adds optional `resourceName` and `resourceId` to configured integration connections, carrying the Linear workspace separately from `accountName`. Each connection resolves its workspace with its own token on every forced refresh, and on a routine sync while it has none stored, and keeps it by connection id ([#5956](https://github.com/gitkraken/vscode-gitlens/issues/5956)) (plus/integrations)

## [0.10.4] - 2026-10-08

### Changed

- Changes the Jira Cloud integration to request the `read:attachment:jira` scope, so a connection can download the images attached to an issue. A connection made before this change keeps its old scopes until it is reconnected (plus/integrations)

## [0.10.3] - 2026-10-06

### Fixed

- Fixes Azure DevOps Server current-user failures being swallowed as an absent account, which made an unreachable server read as `no-connection`. Provider transport failures (connection refusal, DNS, timeout and TLS errors) and server `5xx` responses now carry `cause.reason: 'unreachable'` on an `other` warning with `isAuth: false`, without changing `ProviderWarningKind`. Current-account reads preserve transport timeouts instead of treating them as an absent session; credential refusals still report `auth` ([#5949](https://github.com/gitkraken/vscode-gitlens/issues/5949)) (plus/integrations)

## [0.10.2] - 2026-10-05

### Fixed

- Fixes reads that resolve the integration's own session rather than a pinned connection (a self-managed host read by `domain` alone, for one) reporting `no-connection` when the session had expired and the GitKraken API could not hand back its replacement (a `429` or `5xx` from `v1/provider-tokens`): the read now fails with the refresh's error, a `rate-limit` warning for a `429` and an `other` warning otherwise (a refresh cancelled by the host's timeout included). A forced re-sync no longer clears the cached session while it fetches the replacement, so a transient failure leaves it as it was and the integration stays connected; the next read refreshes it once the cloud answers again. The session-based lookups (`getAccountForEmail`, `getDefaultBranch`, `getPullRequestForBranch` and the like) answer nothing rather than reading with the expired token, and a pull request lookup asked to `throwOnError` throws the failure. Jira and Linear autolinks are not rebuilt with an expired session. `syncCloudConnection` now resolves its token fetch's failure instead of `undefined` (plus/integrations)
- Fixes the integration's session racing with itself: a resolution, a forced re-sync, a disconnect, a reauthentication, a connection switch and a refused token now change the session one at a time instead of each publishing what it read over what another settled, so a disconnect during a re-sync stands (it waits for the re-sync), a switch is not undone by the former primary, and a refused token stays refused. Reads keep using the cached session meanwhile. Storing and deleting a provider's tokens are serialized too, and a token read or fetched before a sign-out (a disconnect, a reauthentication, a removed connection) is no longer stored after it, so it does not reconnect on the next resolution or restart (#5948). `switchConnection` now returns a promise (plus/integrations)
- Fixes `getSession()` handing a direct consumer (code suggestions, cloud patches) an expired session's token while the GitKraken API could not refresh it: an expired session is now refreshed before it is returned, and nothing is returned when the refresh fails. `isConnected()` still reports the integration as connected without a request ([#5943](https://github.com/gitkraken/vscode-gitlens/issues/5943)) (plus/integrations)

## [0.10.1] - 2026-10-05

### Fixed

- Fixes cloud integration operations throwing a JSON parse error when the GitKraken API returns an empty or non-JSON error body, preserving failure notifications, token refresh fallback, and retryable status classification ([#5932](https://github.com/gitkraken/vscode-gitlens/issues/5932)) (plus/integrations)
- Fixes per-connection reads reporting a connection whose token the GitKraken API could not hand back (a `429` or `5xx` from `v1/provider-tokens`) as a `no-connection` warning, the signal a consumer treats as an expired credential: the read now fails with the token fetch's error, a `rate-limit` warning for a `429` and an `other` warning otherwise. A repository or current-account lookup rejects with that error instead of resolving `undefined`. A terminal answer (`400`, `404`, `410`, `422`) still reads as `no-connection` (plus/integrations)
- Fixes a forced re-sync (`forceSync` on a read, or a forced `syncCloudConnection`) deleting the stored token before fetching its replacement, which left a connection with no token at all when that fetch failed transiently, so every read until the next good sync reported it gone. The stored token is now replaced only once a new one arrives, and dropped only when the cloud answers definitively that there is none (plus/integrations)

## [0.10.0] - 2026-10-04

### Added

- Adds `expectedExitCodes` to `Git.run`'s options: non-zero exit codes that are answers rather than failures, such as `1` from `git diff --quiet`, resolve as `exited` with that code in every `errors` mode, so a read can run with `errors: 'throw'` and still get its answer (git, git-cli)
- Adds `reason` (`'aborted'`, `'timeout'` or `'unknown'`) to `CancellationError` and `CancelledRunError`, read from how the process ended rather than estimated from its duration, so a consumer can tell a git timeout from a caller abort. A timeout is still a `CancellationError`, and the `reason` on a cancelled `completion` is now exact as well (utils, git, git-cli)
- Adds `getGitWarning` and `undefinedOnGitWarning` to the git errors module, for a caller that wants the old answer for a read that now rejects: `.catch(undefinedOnGitWarning)` resolves `undefined` when git reported a known warning (a folder that is no longer a repository, a bare repository) and rethrows any other failure, including a cancellation or timeout (git)

### Changed

- **Breaking (git, git-cli)** — `status.getStatus`, `getUntrackedFiles`, `getConflictingFiles`, `hasConflictingFiles`, `getWorkingChangesState` and `hasWorkingChanges` reject when git fails, with a `GitError` carrying git's `stderr`, where they used to answer empty or `false`; an empty or `false` answer now always means git ran and found nothing. Cancellation still rejects with `CancellationError`. `hasWorkingChanges`'s `throwOnError` option is removed (it could not surface a git failure anyway), so catch the rejection where a fallback is wanted. `getStatus` rejects where it used to resolve `undefined` (a folder that is no longer a repository, a bare repository), while `getStatusForFile` and `getStatusForPath` still resolve `undefined` there. `diff.getDiffStatus` and `getChangedFilesCount` with `includeUntracked` still leave untracked files out when the listing fails, unless called with `errors: 'throw'`, which now rejects for it too

### Fixed

- Fixes `hasWorkingChanges` reporting a repository with no commits as clean when it has staged or modified files: before the first commit it compares against the empty tree (git-cli)

## [0.9.9] - 2026-10-04

### Changed

- Changes a user-scoped `listIssueTrackerIssuesPage` read to search a tracker's projects together instead of draining each one ([#5902](https://github.com/gitkraken/vscode-gitlens/issues/5902)), so a page wide enough to order by recency across every project no longer costs a request per project, even one with none of the user's issues. Jira and Jira Data Center send one JQL per site (instance), user scope and relationship, up to 50 projects each; Linear sends one `getIssues` for every team, filtered to the viewer server-side. A search only serves its projects when it completes: an incomplete one, or one failing for a reason that may be one project's (e.g. a project deleted since discovery), is read project by project, so completeness, warnings and retry cursors stay per project as before. Reads of every assignee (`includeAllAssignees`) stay per project. The new `IssuesIntegration.getIssuesForProjectsWithTruncationResult` returns one result per project (plus/integrations)

### Fixed

- Fixes Linear issues closed as duplicates being listed as open work, and Bitbucket Data Center pull request reads that ask for several states being refused (`state=ALL`), by bumping `@gitkraken/provider-apis` to 0.63.0. A multi-state Bitbucket Data Center read now returns its rows grouped by state rather than newest-first across states. The bump also lets Azure DevOps Server 2020 read and merge pull requests (its PR routes now use api-version 6.0) (plus/integrations)

## [0.9.8] - 2026-10-03

### Changed

- Speeds up reading status for a worktree with tens of thousands of changed or untracked files, which could block the event loop for long stretches: parsing no longer builds a URI for every entry or splits every line into fields. `GitStatusFile.uri` is now built on first read, and the `uri` constructor argument and `parseGitStatus`'s `getUri` parameter are optional (git, git-cli)

## [0.9.7] - 2026-10-03

### Added

- Adds patch ID reads to the commits provider, so a consumer can tell whether a branch's commits already landed on a base after a rebase, cherry-pick or squash merge: `getCommitPatchIds` answers each non-merge commit's patch ID (git's hash of a change, the same wherever it was applied) and `getDiffPatchId` answers the change between two revisions, such as a branch's net change from its merge base (git, git-cli)

### Fixed

- Fixes an uncaught `write EPIPE` that took down the host process when a command exited, or was cancelled, before reading all of the input written to it. `run`, `runSpawn` and the streaming `Git.stream` now drop a write error on the child's stdin and report the command's exit status as before (utils, git-cli)

## [0.9.6] - 2026-10-02

### Changed

- **Breaking (git)** — `PullRequestRef.owner` and `repo` are typed `string | undefined`, which they already were at runtime for a pull request whose head repository was deleted: GitHub's rows leave both `undefined`, with `exists` `false`, so a consumer's type check now catches code that assumed a string. provider-apis' converters still fill `''` there, so test for a value rather than for `undefined`. Converting such a row to provider-apis' shape now gives no head repository instead of a blank one (git, plus/integrations)

## [0.9.5] - 2026-10-02

### Added

- Adds `viewer` (`{ id, username? }`) to `PullRequestShape`: the identity a row's `authoredByMe` was matched against, present exactly when that was. Match `reviewRequests` and `latestReviews` entries against it rather than against `getCurrentAccount`, which on Azure DevOps Server is a different id than any collection's. Rows are resolved per row through the new `GitHostIntegration.getPullRequestViewers` (#5916) (git, plus/integrations)
- Adds field presence, so a consumer can tell a field a read didn't fetch from one that is empty. Every pull request and issue row now carries a `projection` tag naming the read that produced it (`point`, `search`, `search-summary`, `text-search`, `account`, `account-summary`, `repos`, `repos-summary`, `batch`, and `project` for tracker project reads), and `getPullRequestFieldPresence(row)` / `getIssueFieldPresence(row)` answer, per field group (description, reviews, review requests, review decision, assignees, checks, mergeability, diff stats, commit count, comments, reactions, access, authored-by-me, stack), whether it was `fetched`, `not-requested` or `unavailable`. A group is `fetched` only when the read selects it and surfaces it faithfully: provider-apis' converters fill a few fields they never fetched (a Bitbucket `mergeableState` of Mergeable, a null GitLab count as 0, an empty Linear label list), and presence reports those as `not-requested`, so ignore such a value. Every provider has a table (GitHub and GitHub Enterprise, GitLab and self-managed, Azure DevOps and Server, Bitbucket Cloud and Data Center, Jira Cloud and Data Center, Linear, Trello), published in the integrations docs. A review decision outside GitHub is derived from reviewer states rather than read from the host, so it reads as `not-requested` there; derive it from `reviews` and `reviewRequests` when needed (plus/integrations)
- Adds change detection to `getPullRequestsBatch` and `getIssuesBatch`, so a periodic refresh re-reads only what moved. Every fully read row now carries an opaque `etag` — computed by core from the item's change state, not the provider's HTTP ETag; compare it for equality only. A target that sends its `etag` back is checked cheaply first and, when it still matches, comes back `{ key, unchanged: true, etag }` with nothing else fetched. GitHub/GHE (a minimal aliased document) and GitLab, including self-managed (one query per project, instead of one or two requests per merge request or issue), have the cheap check, as do Azure DevOps (work items batched 200 at a time; one request per pull request instead of two, and since Azure DevOps keeps no update time, a pull request etag also carries a 64-bit hash of the title, description, target branch and reviewers with their votes, so it sees those edits but still not a comment), Bitbucket Cloud (one list request per repository per 50 pull requests instead of one request per pull request; Bitbucket Cloud's own converter's rows, which the batch read returns, now carry `isDraft` and carry no mergeability or check rollup, so `'mergeable'` and `'checks'` add nothing there) and, on the tracker form of `getIssuesBatch`, Jira Cloud (one bulk fetch per site instead of one request per key) and Linear (one query per team per 50 issues instead of one request per issue; an issue the query doesn't return, such as one whose team was renamed, falls through to its own full read); every other host and tracker reads in full and etags the row. `getPullRequestsBatch` also takes `etagIncludes`, a list drawn from `'mergeable'`, `'reviewDecision'` and `'checks'` (the check rollup) that widens the etag to those inputs, since GitHub changes them without moving the update time. Each one costs its own fields in the cheap check, so a caller pays only for the ones it lists; on GitHub the review decision is the costliest. `getIssuesBatch` takes `etagIncludes` too: `'reactions'` widens the etag to the thumbs-up count, which GitHub/GHE and GitLab change without moving the update time, and widens nothing where rows carry no real count (Azure DevOps work items, Jira, Linear). Order and repeats don't matter, and an unknown value refuses the call. A call that sends etags makes up to three integration calls instead of one — the cheap check, a full read of the targets without an etag started alongside it, and a full read of the ones that changed — and a call that sends none makes the same single call as before. A target the cheap check fails falls through to the full read, except on an auth, rate-limit or connection failure, which drops it with that warning and `fetchFailed`. An etag from another scheme or another `etagIncludes` set compares unequal and costs a full read, never a false `unchanged`; only the Azure DevOps hash can collide, at about 2^-64 (plus/integrations)

### Changed

- Changes pull request and issue rows to leave a field their read didn't fetch `undefined` instead of filling a placeholder: `mergeableState` is no longer `Unknown` on GitHub rows whose read didn't select it, GitLab's point reads and free-text search, or Bitbucket Data Center's own converter's rows, nor `Mergeable` on Bitbucket Cloud's own converter's rows; `repository.accessLevel` is no longer Write on Azure DevOps, Bitbucket and GitLab rows or any other row converted from provider-apis' shape; `viewerCanUpdate` is no longer `true` on a GitLab row provider-apis sends no permissions for; a GitHub pull request's `thumbsUpCount` is no longer 0 and a review request's `isCodeOwner` no longer `false` where neither was read; an Azure DevOps work item from `getIssuesBatch` no longer reads 0 reactions; and a row's `repository.id` is `undefined`, not `''`, where provider-apis doesn't know it. Field presence reports each as `not-requested` or `unavailable`; a consumer that wants a default applies its own. GitHub's account-wide and batch reads (`account`, `account-summary`, `batch`) now return GitHub's own rows instead of converting them to provider-apis' shape and back, so they keep values they fetched and used to drop: `filesChanged`, `stack`, each review request's `isCodeOwner`, a `viewerCanUpdate` of `false`, `repository.accessLevel` from the viewer's permission, and the base ref's `isFork`, so their `diffStats`, `viewer` and `stack` groups now read `fetched` (`stack` on github.com only, and `account-summary` gains only `stack`). They also keep GitHub's own review decision: on a repository that requires no review, `reviewDecision` is now `undefined`, as on GitHub's other reads, instead of a `ReviewRequired` derived from a pending review request. A pull request whose head repository was deleted reads as GitHub's other reads have it, with `refs.head.exists` `false` and its owner, repository and URL `undefined`, instead of `exists: true` with blanks. GitHub's other reads now set `number` too, and a deleted (ghost) member's `username` is `ghost`. provider-apis' own placeholders remain, listed in the integrations docs (plus/integrations, plus/git-github)
- Changes the refusal for an unsupported capability to `kind: 'unsupported'` instead of `'other'`, so a consumer can tell a provider that can't serve a request (a surface such as issues on Bitbucket or pull requests on an issue tracker, a batch read, org or repository discovery, a current-account lookup, or a filter, sort, state, search criterion or option combination it can't express) from a transient or unclassified failure without matching `message`. The `ProviderWarningKind` union widened, so an exhaustive `switch` on it needs a new case. `message` wording is unchanged, and malformed or contradictory input (a duplicate batch key, an unusable scope) and incompleteness warnings stay `'other'` (plus/integrations)

### Fixed

- Fixes Azure DevOps and Azure DevOps Server reviewer reads missing every pull request whose reviewer is a group the user is a member of: a team (the usual shape when a branch policy requires one), a security group such as `[project]\Contributors`, a group reached through another, or a group of another project. Azure's `searchCriteria.reviewerId` only matches the identity it names, so the account-wide read (`listPullRequestsPage` and sweeps with `ReviewRequested` or `Assignee`), Azure DevOps Server's filtered search and count, and the legacy `getMyPullRequests` read (Launchpad, which now goes through the account-wide read and so drains every page) read the user's groups once per organization (`_apis/identities` with expanded membership, then `_apis/identitybatch`: two requests for up to 100 groups, kept for five minutes and dropped on re-sync) and read each project's open pull requests once without a reviewer filter, keeping those that name the user, or name one of the user's groups and weren't written by the user. Closed and merged pull requests are still read through Azure's filter for the user, so a group's request is only followed while a pull request is open. A request to one of those groups carries the new `PullRequestReviewer.isMyGroup` on `reviewRequests` (and `latestReviews`), so a consumer can tell a group review from one asked of the user by name. When the groups can't be read (e.g. a personal access token without the Identity scope), the reads keep what names the user and report the organization or collection as a scoped failure (warning, and the search and its count reported incomplete), and the legacy read keeps the user's own reviews ([#5917](https://github.com/gitkraken/vscode-gitlens/issues/5917)) (plus/integrations)
- Fixes Azure DevOps Server pull requests never being `authoredByMe`. Azure DevOps Server gives one person a different identity id in each collection than at the server level, and the rows were matched against the server-level account, so even the user's own pull requests came back `authoredByMe: false`. `sweepPullRequests`, `listPullRequestsPage` (account-wide and repo-scoped), `getPullRequestsBatch` and `getPullRequestsForBranches` now match each row against the user's id in that row's collection, reusing the lookup the creator/reviewer filters already cache. A collection whose id can't be read leaves its rows' `authoredByMe` (and `viewer`) unset instead of `false`, without failing the read (#5916) (plus/integrations)
- Fixes a Linear issue that doesn't exist failing `getIssuesBatch` and every other Linear issue read instead of reading as a proven absence. Linear answers an identifier it can't resolve with HTTP 200 and the single GraphQL error `Entity not found: Issue`, and only provider-apis' own `Linear issue not found` message was recognized, so a deleted issue's link could never settle (plus/integrations)
- Fixes `getPullRequestsForBranches` on GitHub and GitHub Enterprise reporting `truncated` for every branch whose name other forks share (`main`, `master`, `patch-1`, `develop` in a fork-heavy repository), even when every matching pull request was returned, so a consumer that waits for a proven answer never settled. The GraphQL query matches the branch name across every fork and filters by head repository afterwards, so it counted pull requests that could never match. A target it reports truncated now costs one more REST request (`GET /repos/{owner}/{repo}/pulls?head=owner:branch`, the new `GitHubApi.getPullRequestNumbersForBranch`), which filters by head owner on the server; any match the first request missed is resolved through `getPullRequestsBatch`'s own read, so its row and `projection` are the same as the others, and the target is `truncated` only when more than 10 truly match. A target whose REST request fails is dropped with `fetchFailed`, never answered from the first request alone, and a target that wasn't truncated costs nothing more. A pull request from a deleted fork still matches its old owner as `headOwner`, but the REST request can't see one, so on a truncated target such a pull request beyond the first request's page can be missing from an answer that isn't `truncated` (plus/integrations, plus/git-github)

## [0.9.4] - 2026-09-30

### Added

- Adds `state` (`'open' | 'closed' | 'all'`, omitted reads open) to the issue-tracker reads: `listIssueTrackerIssuesPage` and `IssuesIntegration.getIssuesForProject*`, reported as `getSupportedFilters().issueStates`. The trackers' account-wide read (`searchMyIssuesWithTruncationResult`'s `SearchMyIssuesOptions`) takes it too, though no facade read reaches that path yet. Linear, Jira and Jira Data Center narrow server-side on every page of their drains, so a project's done work no longer spends the page budget before its open issues. Trello can only read open cards, so it refuses `'closed'` and `'all'` with a warning and `fetchFailed` rather than serving the open ones. Every tracker also refuses a value outside the three (the integration reads too, before any request), and a cursor minted under one state when resumed under another (#5911) (plus/integrations)

### Fixed

- Fixes Linear issue reads listing completed and canceled issues. Both Linear list reads now default to open work, as every other tracker already did: pass `state: 'all'` to keep the old behavior, or `'closed'` for done work only. Bumps `@gitkraken/provider-apis` to 0.61.0, which carries the Linear state filter (#5911) (plus/integrations)
- Fixes a Bitbucket Cloud pull request with a review bot among its participants (an `app_user` account, e.g. CodeAnt AI) failing the whole read. Bitbucket returns those accounts without `links.html` (and without a `nickname`), and the direct REST mapper read the link unguarded, so `getPullRequest`, `getPullRequestForBranch`, `getPullRequestsForBranch` (the whole list), `getIssueOrPullRequest` and `getPullRequestForCommit` threw. Such an account, as a participant, reviewer, author, issue reporter or assignee, now maps with no `url` (and no `avatarUrl` if Bitbucket sends none) ([#5910](https://github.com/gitkraken/vscode-gitlens/issues/5910)) (plus/integrations)

## [0.9.3] - 2026-09-30

### Added

- Adds single pull request reads and URL identity parsing for Azure DevOps, Bitbucket Cloud and Bitbucket Data Center ([#5886](https://github.com/gitkraken/vscode-gitlens/issues/5886)). `Integration.getPullRequest(resource, id)` and `getPullRequestIdentityFromMaybeUrl(url)`, until now only implemented by GitHub and GitLab, resolve on these hosts too. Azure DevOps reads `{org}/{project}/_apis/git/pullrequests/{id}` — no repository required, since a pull request id is unique within the organization — with the project taken from the descriptor's `project` or else from a `{project}/_git/{repo}` or bare project name, and its URL parser decodes the path and anchors on `/_git/{repo}/pullrequest/{id}`, covering `dev.azure.com`, a Server address behind a virtual directory (dropped from the identity, so the connection's configured URL must include it), the legacy `{org}.visualstudio.com` host, and the short `{org}/_git/{repo}` form. Bitbucket Cloud and Data Center read through the strict by-id reads `getPullRequest` and `getServerPullRequest`, and their parsers accept `{workspace}/{repo}/pull-requests/{id}` and `projects/{KEY}/repos/{repo}/pull-requests/{id}` (a personal repository's `users/{slug}/repos/…` as project `~{slug}`), each rejecting the other's path shapes. Only a 404 resolves to `undefined`; every other failure reaches `getPullRequest`'s own error handling, so it is not cached as a miss (plus/integrations)

### Fixed

- Fixes a page-budgeted GitHub pull request sweep reporting its stop as an unrecoverable cap when the account has more than 1,000 matches — the search ceiling is now flagged only on the page where it ends the walk. This also changes an account-wide GitHub `listPullRequestsPage`: a page over the ceiling that can still continue no longer reports `page.truncated` or an `exhausted` warning, and only the page the ceiling ends on does (plus/git-github)
- Fixes a pull request sweep that stopped at its page budget reporting it cannot be continued once any page was capped. A read that folds several searches into one page (GitHub's per-state facets) caps them independently, so one facet reaching the 1,000-result ceiling no longer hides a sibling that a bigger budget still reaches. This reverses 0.5.102's rule that a cap outranks a budget stop: a stop with a usable cursor is now always `page-budget`, and one drain can report two warnings, the `page-budget` one and, for the part paging could not reach, one with `recovery: 'none'` (or the SDK's own `provider-limit`, when the cap came from its metadata). A consumer that treated `page-budget` as proof the provider capped nothing must now check the drain's other warnings too (plus/integrations)
- Fixes a tracker's project list (Jira and Jira Data Center projects and sites, Linear teams) being cached for the whole session, so a project created mid-session never appeared in `listIssueTrackerIssuesPage` or `listProjects` until a restart, and a deleted one kept being searched. The list is now dropped when the connection is re-synced (`refreshConnections()`, or `forceSync` on a read), including the copy Jira Cloud persisted for its next connect, and it expires after 5 minutes. A Jira search that fails because its project no longer exists or is no longer visible (`400` "does not exist for the field 'project'") now reads that project as empty and drops the stale list, instead of failing the whole provider on every read (#5907) (plus/integrations)

## [0.9.2] - 2026-09-30

### Added

- Adds `errors: 'throw'` to `diff.getDiff`, `getParsedDiff`, `getDiffStatus` and `getChangedFilesCount`, so a failed diff rejects instead of resolving `undefined`: with a `GitError` carrying git's `stderr` when git ran and failed (an unresolvable revision, a path that is no longer a repository, a permission denial), or with the error that kept it from starting (a deleted working directory, a missing git binary). Without it they resolve `undefined` as before (git, git-cli)

### Fixed

- Fixes a typed `ops.fetch`, `pull` or `push` that rejects announcing nothing, so reads kept serving what they cached before a run that had already stored some refs or stopped on a conflict, until a file watcher caught up. They announce their changes as a finished run does; a fetch that ran no git command still announces nothing (git-cli)
- Fixes `diff.getDiff` and `getParsedDiff` failing to diff from `HEAD` in a repository with no commits yet, where HEAD names nothing. It diffs against the empty tree, and `GitDiff.from` reports that tree's id (git-cli)

## [0.9.1] - 2026-09-29

### Added

- Adds GitHub and GitHub Enterprise to the refusals `resolveRepository` names. An organization with OAuth App access restrictions that has not approved the OAuth app a token belongs to hides its private repositories from every listing and search without an error, and GraphQL answers a lookup of one exactly as it answers a missing repository, so such a repository resolved as `not-found`, indistinguishable from a deleted one. A GitHub miss is now confirmed over REST (the new `GitHubApi.getRepositoryAccess`), which refuses such a repository with a `403` saying why; the resolution is then `unauthorized` with a warning scoped to the repository (`scope.repositoryId`) and, once the credential is confirmed with a profile read (the new GitHub `validateCredential`), `cause: { reason: 'oauth-app-not-allowed', remedyUrl }`, where `remedyUrl` is the app's page in the user's authorized OAuth apps, addressed by the client id GitHub reports in `X-OAuth-Client-Id`. A REST read that cannot confirm either way keeps the `not-found`, and any other `403` stays scoped with GitHub's own words and no cause. Neither the confirming read nor the credential check raises the reauthentication prompt (`GitHubApi.getCurrentAccount` takes `silent`). A refusal's facts now also read Octokit's `{ status, headers, data }` response, and carry the refused token's OAuth client id (plus/integrations, plus/git-github)

### Changed

- Changes `resolveRepository`'s `unauthorized` on Azure DevOps, Azure DevOps Server, Bitbucket and Bitbucket Data Center: a `401`/`403` for the repository now settles as a batch read's refused target does, so once the credential checks out, the warning is scoped to that repository (and, on Azure DevOps, named by its `cause`) instead of reported for the connection. GitLab, which has no credential check, is unchanged. Also, a GitHub batch read whose every target is refused now checks the credential once and, when it passes, publishes each refusal scoped to its repository, spending no strike and keeping the session, instead of failing as the connection's (plus/integrations)

## [0.9.0] - 2026-09-29

### Added

- Adds `excluding` to `commits.getLogShas`, the same `GitRefExclusions` `getCommitCount` takes, for listing what `rev` has that other refs don't; GitHub returns no SHAs when it's set (git, git-cli, plus/git-github)
- Adds `revision.getEmptyTreeSha(repoPath)`, the empty tree's id in the repository's own object format, SHA-1 or SHA-256, cached per repository. GitHub repositories are always SHA-1 (git, git-cli, plus/git-github)
- Adds `excluding` to `commits.getCommitCount`, counting what `rev` has that other refs don't, such as what deleting a branch would orphan. `branches`, `remotes` and `tags` exclude a whole namespace, and `except` takes full ref names back out of it, which core converts to the short form git's `--exclude` actually matches (a raw `--exclude=refs/heads/x --branches` excludes nothing). GitHub returns `undefined` when `excluding` is set (git, git-cli, plus/git-github)
- Adds `refs.getReflogEntries(repoPath, ref, { grep })`, a ref's reflog entries (sha and message, newest first) optionally filtered by git's `--grep-reflog` pattern. A failed read rejects rather than resolving `[]`, so "no match" is distinguishable from "never read" (git, git-cli)
- Adds `untracked` (`'no'`, `'normal'` or `'all'`) and `branch: false` to `status.getStatus`, for a caller that only needs the file list: `branch: false` skips `--branch`, so no upstream ahead/behind is computed, and leaves the result's branch fields unset. Defaults are unchanged (git, git-cli)
- Adds `folderName` and a trailing `runOptions` to `clone`. `folderName` is used exactly, with no auto-numbering, so git's own refusal of a non-empty folder surfaces; without it the folder is still derived from the URL and numbered past a taken one. `runOptions` carries the clone's `env`, `cancellation` and `timeout` (git, git-cli)
- Adds `preserveFetchHead` to `ops.fetch` (`--no-write-fetch-head`), for a fetch that must not disturb `FETCH_HEAD` before a user's own `git pull` reads it. Ignored on git older than 2.29, leaving `FETCH_HEAD` written as before (git, git-cli)
- Adds `refspecs` to `ops.fetch`, passed verbatim after `remote` (`git fetch <remote> <refspec>...`), for fetching one ref into a chosen destination. It never adds `-u`, so git still refuses to write into a checked-out branch. A refspec that writes a local branch or tag also announces `heads` or `tags` (git, git-cli)
- Adds `notify` to `git.run`'s options, so a raw command announces its own change through `provider.notifyChanged` once it settles, whether it succeeded or failed. `'infer'` classifies the argv: read-only and object-store-only commands announce nothing; a write announces its verb's change kinds for the repository it ran in, the `-C` target when given, and run under `-C` it also announces the kinds every worktree sharing that `.git` sees, such as a branch, tag or stash it wrote, to the caller's own tree, dropping a repository's in-flight runs once however many of its worktrees are named. An explicit list announces exactly those kinds. Left unset, nothing is classified (git, git-cli)
- Adds a trailing `runOptions` (`env`, `cancellation`, `timeout`) to `stash.applyStash`, `stash.saveStash` and `staging.clean`, as the other long-running operations already take, so a caller can lift the default timeout for a large stash or clean, or cancel one. Defaults are unchanged (git, git-cli)

### Changed

- **Breaking (git)** — `rootSha` is removed; use `revision.getEmptyTreeSha(repoPath)`
- **Breaking (git, git-cli, plus/git-github)** — `commits.getCommitCount` takes `options` before `cancellation`, `getCommitCount(repoPath, rev, options?, cancellation?)`. A caller passing a cancellation positionally must move it
- **Breaking (git)** — `GitRevisionSubProvider` requires `getEmptyTreeSha(repoPath)`, so a custom implementation must add it
- **Breaking (git, git-cli)** — `provider.notifyChanged` without `cache` now resets only what its `changes` can have made stale — the caches a file watcher's change of the same kinds clears, status clock included — instead of every cache, and fires `cache.onReset` with those types. An empty `changes`, or one naming `unknown`, still resets everything; a kind no cache depends on, such as `starred`, resets nothing and fires no `cache.onReset`. Pass `cache: 'all'` for the old behavior (git, git-cli)

### Fixed

- Fixes `remotes.removeRemote`, and `remotes.addRemote` with `fetch`, leaving branch lists and history reads cached without the remote-tracking branches they deleted or created, so a count excluding remote branches kept its old answer (git-cli)
- Fixes every typed write and `provider.notifyChanged` dropping the in-flight git runs of every repository, so identical reads running at once in other repositories each spawned their own process. Only the written repository's runs, its worktrees' included, are dropped now; `git.clearPendingCommands(repoPaths)` takes the paths to drop, and with none still drops all (git-cli)
- Fixes diffs against a root commit's missing parent, and against a stash's untracked files, failing in a SHA-256 repository, which the hardcoded SHA-1 empty tree doesn't exist in (git-cli)
- Fixes detecting a branch's base from its reflog failing for a branch named like a tracked file, or named `delete`, `expire` or `exists` (git-cli)
- Fixes every git command core runs targeting the wrong repository when the host itself was launched by git — from a hook, a `rebase -x` step, or as `GIT_EDITOR` (a VS Code window opened by `git rebase -i`). The inherited `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES` and `GIT_NAMESPACE` overrode each command's working directory, and `GIT_CONFIG_PARAMETERS`, `GIT_EXEC_PATH`, `GIT_PREFIX` and `GIT_REFLOG_ACTION` carried the launching command's own state into all of them. They are now dropped from the inherited environment, and so are `GIT_AUTHOR_*` / `GIT_COMMITTER_*` when git launched the host (it always exports `GIT_EXEC_PATH`), since an editor opened for `commit --amend` inherits that commit's author and date; an identity set deliberately still applies. A host's `env` option or a call's own `env` can still set any of them (git-cli)

## [0.8.0] - 2026-09-27

### Added

- Adds compare-and-swap reference updates and a reference delete, so a consumer can move a ref only if it still points where it last saw it. `refs.updateReference(repoPath, ref, sha, { expected })` passes git's own old-value check (`update-ref <ref> <new> <old>`) when `expected` is a sha, and the empty old value — git's spelling of "must not exist yet" — when it is `'absent'`; `refs.deleteReference(repoPath, ref, { expected })` is the `update-ref -d --no-deref` form — it deletes a symbolic ref itself, never the ref it points to, and refuses `HEAD` — and deletes a local branch the way `git branch -d` leaves things apart from its merged check: refused while checked out in any worktree, with its `branch.<name>` config section and GitLens's per-branch metadata removed alongside. Both throw a typed `ReferenceUpdateError` (`conflict`, `invalidRef`, `invalidObject`, `notFound`, `checkedOut`) and fire the cache and repository hooks a branch, remote-tracking, tag or `HEAD` move fires; a ref in another namespace announces nothing, since nothing core caches can observe it. A cancelled call rejects as `CancellationError`, never `ReferenceUpdateError`, so a host serving `@gitkraken/sync-tools`' compare-and-swap `updateRef` op can tell a refusal from a cancellation (git, git-cli)
- Adds `worktrees.pruneWorktrees(repoPath, { expire })` and `worktrees.lockWorktree(repoPath, path, { reason })`, the `git worktree prune` and `worktree lock --reason` forms beside the existing `unlockWorktree`, both firing the worktree hooks, and a prune unregistering the worktrees it removed from the cache as `deleteWorktree` does; and gives `createWorktree` and `deleteWorktree` a trailing `runOptions`, so a large worktree's checkout or removal can run without the default per-command timeout and can be cancelled. The thrown `WorktreeDeleteError` keeps git's raw output on `original` for a consumer that classifies a platform-specific failure itself (git, git-cli)
- Adds `staging.clean(repoPath, { paths, directories, force, ignored })` — `git clean` — the one way to discard untracked files, which `ops.restore` cannot do (git, git-cli)
- Adds `provider.notifyChanged(repoPath, changes, { cache })` for a consumer that ran a mutation through the raw `git.run` escape hatch. Core invalidates its caches inside its own typed mutators only, so a raw rebase, clean or ref write left every typed read serving the pre-mutation answer until a file watcher's debounce caught up — or forever with no watcher. This clears the named caches (all by default) and fires the same `cache.onReset` / `repository.onChanged` hooks a typed mutator would, so the host's listeners run too; a consumer no longer has to classify git verbs itself to know what to invalidate (git, git-cli)
- Adds `branch.<name>.remote`, `branch.<name>.merge` and `core.hooksPath` to the documented `GitConfigKeys`, so `config.getConfig` / `setConfig` read and write a branch's upstream pair (including one whose remote ref does not exist yet, which `--set-upstream-to` refuses) and the hooks directory. Writing either upstream key also resets the cached branch list, which reports the upstream (git, git-cli)
- Adds `fastForward: 'only'` to `ops.pull` (`--ff-only`), spelled as `ops.merge` spells it, with a refused fast-forward reported as `PullError` reason `noFastForward` (as `FetchError` names it) instead of falling through to `other`; a `branch` checked out nowhere is fast-forwarded by fetching `<upstream>:<branch>` rather than only fetching, without `--update-head-ok` so git still refuses a branch that turns out to be checked out. A pull of a branch with no upstream is now `PullError` reason `noUpstream` (git, git-cli)
- Adds `commits.createCommitFromTree(repoPath, tree, { parents, message, author, committer, sign, source })`, a `commit-tree` with any number of parents and an explicit identity, for a consumer assembling merge commits or replaying commits under their original author. It is now the one path that writes a commit object: the patch sub-provider's commits go through it, and with `sign` it reports a signing failure as `SigningError` and fires the signing hooks, as the patch path did (git, git-cli)
- Adds `provider.init(path, { defaultBranch, bare })` beside `clone` (git, git-cli)
- Adds `force` to `refs.validateReference`, `refs.getReference`, `branches.getBranch` and `revision.resolveRevision`, for a read that must reflect a change core was not told about, such as a ref another process moved. A forced read skips the cached answer, never joins a read that started before it, and stores its fresh answer for later reads; `getBranch({ force })` first evicts the branch cascade a branch move clears (git, git-cli, plus/git-github)
- Documents the decisions above, and what was deliberately left on the raw escape hatch, in `docs/kepler-git-write-api-parity.md`, the write-path sibling of the read-API parity record (core)
- Adds `getPullRequestsBatch`, which resolves pull requests by coordinate — `(owner, repo, number)`, plus `project` on Azure DevOps — in any state (open, closed or merged). It is the pull request counterpart of `getIssuesBatch`. Until now the manager had only list, search, count and sweep reads for pull requests, so finding one meant scanning its repository's most recently updated pull requests and matching the URL, and an older merged pull request could be neither found nor proven gone. `pullRequest: undefined` means proven absent and is safe to cache; a target whose read failed returns no item and sets `fetchFailed`, while the other targets still answer. On GitHub and GitHub Enterprise, a target GitHub refuses on its own — e.g. in an org enforcing SAML SSO the token isn't authorized for — fails only that target, with GitHub's own message. Rows carry the same fields as the list reads' rows, except on Bitbucket Cloud, where provider-apis has no single pull request read: those rows come from GitLens' own REST read instead and lack `commentsCount`, `isDraft` and the clone URLs. On GitLab, a miss the confirming read then contradicts fails the target rather than answering with the confirming read's own, differently-identified row. Every git host is supported: GitHub and GitHub Enterprise resolve up to 25 targets per request, while GitLab, Bitbucket, Bitbucket Data Center and Azure DevOps cost one request per target. A GitLab miss costs a second request, because provider-apis' GitLab read reports a reply carrying only GraphQL errors the same way as a missing merge request. An Azure DevOps miss is trusted only when Azure itself says the pull request, repository or project doesn't exist, so a 404 from a misconfigured server path is a failure rather than an absence. The read is uncached and does not go through `IntegrationCacheProvider.getPullRequest`, so the caller's cache is the only one holding the answer (plus/integrations, plus/git-github)
- Adds `getPullRequestsForBranches`, which finds, for each branch, every pull request whose head is that branch, in any state (open, closed or merged), most recently updated first, up to 10 per branch. A target names the repository the pull requests are opened against, the branch's short name and, for a branch in a fork, `headOwner`; a `headOwner` equal to the target's owner means the base repository, so a caller can pass the owner of whichever remote the branch was pushed to. Until now a consumer found a local branch's pull requests by matching the account-wide sweeps, which hold only pull requests the user authored, is assigned or reviews — so a teammate's pull request from the user's branch never correlated — and a cold consumer paid for a whole sweep before it could show one. This read carries no relationship to the user. It matches on the head branch name rather than looking the branch up, so a merged pull request whose branch was since deleted is still found. It also matches the head repository — the base repository itself, or the fork `headOwner` owns — so a `main` in the base repository never claims every fork's `main`. An empty list without `truncated` is a proven none, safe to cache, and a missing base repository reads as one; `truncated` means more may match than were returned; a target whose read failed returns no item and sets `fetchFailed`, while the other targets still answer. GitHub and GitHub Enterprise answer up to 25 branches per request, fetching up to 10 full pull requests each, through the new `GitHubApi.getPullRequestsForBranches`; GitLab, Bitbucket, Bitbucket Data Center and Azure DevOps cost one request per branch, since provider-apis has no source-branch filter on any host and each answers from GitLens' own branch query. On GitLab and Azure DevOps that query only finds the matching numbers, which are then resolved through `getPullRequestsBatch`'s own read, typically 0–1 per branch at that read's cost, so a pull request comes back identical — `url` and `authoredByMe` included — whichever of the two reads found it; one it can't check fails its whole branch rather than leaving a partial list. Rows carry the list reads' fields on GitHub, GitHub Enterprise and Bitbucket Data Center and the by-id read's fields on Bitbucket Cloud. Bitbucket asks for every state explicitly, since it answers only open pull requests otherwise. Bitbucket Data Center and Azure DevOps serve branches in the base repository only and refuse a `headOwner` naming another owner: Data Center finds a branch's pull requests only through the repository the branch lives in, and an Azure DevOps fork shares its organization, so neither can find a fork by its owner. Azure DevOps also requires `project`, and trusts a missing repository only on Azure's own not-found body. The read is uncached and does not go through `IntegrationCacheProvider.getPullRequestForBranch`, so the caller's cache is the only one holding the answer (plus/integrations, plus/git-github)
- Adds `getCurrentAccount`, answering who a git host connection is signed in as, on demand. Until now the account was knowable only as a side effect of some other read resolving it. It goes through the host-supplied `IntegrationManagerCacheProvider.getCurrentAccount` cache rather than adding a second one. `account` is never absent without a warning: no session, a failed request, or an issue tracker, which has only a per-resource account and refuses (plus/integrations)
- Adds GitLab (including self-managed) and Azure DevOps (including Server) to `getIssuesBatch`'s coordinate form, which served only GitHub and GitHub Enterprise, so a consumer no longer walks a scoped issue list for them, where a miss could never be proven. A coordinate target gains an optional `project`: Azure DevOps requires it, since work items belong to the project, and ignores `repo`; a call with a target missing it is refused. Each target costs one request, and rows are converted exactly as the repository-scoped `listIssuesPage` converts them, except that an Azure DevOps row has no `project`, which only the account-wide list fills from project discovery. A GitLab issue is proven absent only when GitLab answers a null project or issue, and a miss costs a second request to confirm it, because provider-apis reports a reply carrying only GraphQL errors the same way; any error, a 404 or an empty response fails the target. An Azure DevOps work item is proven absent only when Azure's own 404 body says so — `WorkItemUnauthorizedAccessException` (TF401232, which Azure uses both for a missing work item and for one this connection cannot read) or `ProjectDoesNotExistWithNameException`. An HTML 404, a 410, any other `typeKey`, or any other failure fails the target. Bitbucket and Bitbucket Data Center have no issues and still refuse (plus/integrations)

### Changed

- **Breaking (git, git-cli)** — `refs.updateReference` now THROWS on failure instead of logging and resolving. A ref writer whose failures are invisible by default is the bug, not a mode to opt out of; no caller in this repository relied on the old behavior. Its signature is now `(repoPath, ref, sha, options?, cancellation?)`
- Every staging mutation (`stageFile(s)`, `stageDirectory`, `stageAll`, `unstage*`, `removeFile(s)`) now fires `cache.onReset('status', 'diff', 'tracking')` and the `index` repository change, except when it targets a temporary index, which is not the repository's. Before this the sub-provider fired nothing, so a consumer that staged through the typed API and then read the status could be answered from the index as it stood before the stage (git-cli)
- Raises the git process queue's default `maxConcurrent` from 7 to 20, the default of GitLens' own `advanced.git.maxConcurrentProcesses`, so a consumer that configures nothing no longer runs with a third of the concurrency GitLens uses (git-cli)
- Core now clears its own caches and pending git commands whenever it announces a write through `cache.onReset`, rather than leaving that to each host's handler. A host with no handler kept serving pre-write reads after every typed write, and one that forwarded to `Cache.clearCaches` could still hand a caller that arrived after the write a read, or a git run, that started before it, because `clearCaches` keeps sharing an entry that is still in flight. A write now hard-evicts through the new `Cache.evictCaches`; clears from a file watcher keep sharing in-flight reads. A handler that forwards to `clearCaches` keeps working and is now redundant (git, git-cli)
- **Breaking (git, git-cli, plus/git-github)** — `refs.validateReference` takes an options object in place of its `relativePath` parameter, `validateReference(repoPath, ref, { relativePath, force }, cancellation)`, and `branches.getBranch` / `refs.getReference` take `options` before `cancellation`. A caller passing a relative path or a cancellation positionally must move it
- **Breaking (git, git-cli)** — `commits.createUnreachableCommitFromTree(repoPath, tree, parent, message)` is removed in favor of `createCommitFromTree(repoPath, tree, { parents: [parent], message })`, which writes the same commit object
- **Breaking (plus/integrations)** — Changes `getIssuesBatch` to resolve Jira Cloud, Jira Data Center and Linear issues too, and removes `getTrackerIssue` and `TrackerIssueResult`, which it replaces. A tracker call takes tracker targets, `{ key, resourceId, resourceUrl?, identifier }`, in place of `(owner, repo, number)` coordinates, with the guarantees `getTrackerIssue` gave: `issue: undefined` is a proven absence, a failed read returns no item and sets `fetchFailed`, `resourceId` is trusted and triggers no resource discovery, Jira Cloud requires `resourceUrl`, Trello refuses, and a Jira Data Center call is refused unless `domain` or a configured `connectionId` names its host. A call carrying the other target form is refused whole. Migrate `getTrackerIssue({ providerId, resourceId, resourceUrl, key, connectionId, domain })` to `getIssuesBatch({ providerId, connectionId, domain, targets: [{ key: '…', resourceId, resourceUrl, identifier: key }] })`, where `domain` is needed only for Jira Data Center. Issues now have one identity read, as pull requests do with `getPullRequestsBatch`; a key asked of several resources is answered in one call, one target per resource, rather than one call per resource; and failures are isolated per target within it, so a failing target drops only itself and a call costs the integration at most one strike toward its disconnect budget. Like the other batch reads it is uncached, where `getTrackerIssue` went through `IntegrationCacheProvider.getIssue`, so the caller's cache is the only one holding the answer. `IssueBatchTarget` and `IssueBatchResult` are now exported (plus/integrations)

### Fixed

- Fixes a git command that never started because its cancellation had already fired — the signal was aborted when the call was made, or while the command waited in the queue — rejecting as a `GitError` instead of a `CancellationError`. A typed mutator took that as git refusing the operation and reported a failure of its own, such as a `ReferenceUpdateError` with no reason, where its caller expected a cancellation. An `errors: 'ignore'` run still reports it as `failed`/`unstarted` (git-cli)
- Fixes a git command given an empty stdin waiting for input until the command timeout killed it. The spawn path only closed git's stdin for a non-empty value, so `patch.createEmptyInitialCommit`, which hashes the empty tree from an empty stdin, failed this way every time, and a commit given an empty message hung for the full timeout instead of being refused (utils, git-cli)
- Fixes concurrent git runs with the same arguments but a different per-call `env` sharing one result. The executor's in-flight dedup keyed on the command line and ignored the environment, so a run against a temporary index (`GIT_INDEX_FILE`) or with config injected through `GIT_CONFIG_*` could be handed another run's answer. A run with a per-call `env` is now never shared, as one with stdin already wasn't (git-cli)
- **Breaking (plus/integrations, plus/git-github)** — Fixes `getIssuesBatch` failing every target in its request when one target refuses on its own — e.g. an org enforcing SAML SSO the token isn't authorized for. GitHub answers that case with HTTP 200: the other aliases' data, plus a FORBIDDEN error scoped to the one alias that refused. The read classified the first error in the response and threw for the whole batch, which also ran the integration's auth handling — expiring a cloud session or adding a disconnect strike — for a token that had, in fact, worked. An error whose `path[0]` names one of the read's own generated aliases is now scoped to that alias's target: NOT_FOUND still reads as a PROVEN ABSENCE, anything else fails only that target with GitHub's own message, and the other targets in the request still answer. An error with no `path`, or naming something the read never asked for — rate limits, bad credentials, query-cost errors — still fails the whole request exactly as before. `getIssuesBatch` (on `GitHubApi`, published) now returns one `PromiseSettledResult` per coordinate instead of a plain array — `rejected` for a failed target, `fulfilled` with `undefined` for a proven absence — so a consumer reading the old plain-array return must switch to `.status`/`.value`/`.reason`. An issue that can't be mapped, or a response carrying no data at all, now fails instead of reading as absent, since a false absence would be cached. `getIssuesBatchResult` and the GitHub batch hook behind it change the same way in `plus/integrations`, but `GitHostIntegration` is reachable through neither `index.js` nor `lite.js`, so that side is not a published break (plus/integrations, plus/git-github)
- Fixes three ways `getIssuesBatch` on GitHub and GitHub Enterprise could misreport a target. A call with no session on the primary connection was reported as the host not supporting the read; it is now a connection warning. More than 25 targets were sent as one integration call per 25, so a batch that failed outright spent one strike toward disconnecting per 25 targets; the whole call is now one integration call and spends at most one. A target with a blank `owner` or `repo` went upstream and came back as a missing repository, a proven absence a caller would cache, and a `number` that isn't a positive integer failed every other target in its request; both now refuse the call, as `getPullRequestsBatch` does. A `number` above 2147483647 — GitHub's GraphQL `Int` is 32-bit — raised a variable-coercion error with no `path`, also failing every other target; it now refuses the call too, on GitHub and GitHub Enterprise only (plus/integrations)
- Fixes `PullRequestShape.authoredByMe` always being `false` for GitHub and GitHub Enterprise pull requests from the account-wide pull request reads and the sweeps. GitLens' own GitHub GraphQL reads key a pull request's people by their login, while the current account's `id` is GitHub's numeric database id, so an id-only comparison never matched on that path. Authorship now also matches when the two logins agree (plus/integrations)
- Fixes the batch reads — `getIssuesBatch`, `getPullRequestsBatch` and `getPullRequestsForBranches` — treating a batch whose every target was refused by its own scope as a dead token ([#5890](https://github.com/gitkraken/vscode-gitlens/issues/5890)), e.g. targets all in an Azure DevOps organization that blocks third-party OAuth apps or doesn't accept this PAT, which expired a cloud session or added a disconnect strike. The credential is now confirmed first, with the same cached check the account-wide reads use, and the session is left alone when it passes. A refused target's `auth` warning now carries the `scope` its target names — the Azure DevOps organization and project, the repository on other git hosts, or the tracker's resource — and a `cause` where the provider names one, including when other targets answered (plus/integrations)

## [0.7.2] - 2026-09-25

### Fixed

- Fixes a `ProviderWarning` from a scoped authentication failure being indistinguishable from an account-wide one ([#5890](https://github.com/gitkraken/vscode-gitlens/issues/5890)). A fan-out read that records a failure against one organization, project or repository (for example an Azure DevOps organization with third-party OAuth access disabled answering its project discovery with a 401) produced the same `{ kind: 'auth', isAuth: true }` warning as a dead token, with the scope only in the English `message`, so a consumer could only prompt to reconnect, which can never fix it. Warnings derived from a structured scope failure now carry an optional `scope` (the new `ProviderWarningScope`: `resourceId`, `projectId`, `repositoryId`) naming the part of the read that failed. `kind` and `isAuth` are unchanged, and an absent `scope` still means account-wide or unattributed, so existing consumers keep their behavior. Azure DevOps, Bitbucket and Jira Cloud serve discovery from a per-token cache, where a revoked token would reach only the scopes still requested and look like one scope's refusal. Bitbucket Data Center's repo-scoped pull request read, an SDK fan-out with no request to the connection first, has the same shape. When a read's only authentication failures are scoped, these providers now confirm the credential with one uncached check (at most once a minute for a credential that passed it), and a refused credential fails the read as a connection failure instead, so a scoped `auth` warning means the credential itself was accepted. A refusal the provider pins on the credential, like Bitbucket's or Jira Cloud's for a token missing required OAuth scopes, which a reconnect fixes, is published unscoped too, once for the connection, while the scopes that answered keep their results. Such a warning now also says why the scope refused, through an optional `cause` (the new `ProviderWarningCause` and `ProviderWarningCauseReason`): `reason` is `oauth-app-not-allowed` (the organization's "Third-party application access via OAuth" policy is off, which is the default for new Azure DevOps organizations), `access-denied` or `conditional-access` (`VS403463`), with the provider's `code` and, for the OAuth policy, a `remedyUrl` to the organization's policy page, so a consumer can recommend the fix rather than a reconnect that could never heal it. It is named only once the credential is confirmed, because Azure DevOps answers a disallowed OAuth app with the same bare `401` as an expired token, and only Azure DevOps names causes today. A scope failure's `message` now also carries the provider's own explanation, or the error its response raised (a page reduced to its status), instead of the generic "credentials are either invalid or expired", which said the opposite of a scope refusing a sound credential. Failures of two scopes also stay two warnings rather than relying on their messages differing (plus/integrations)

## [0.7.1] - 2026-09-24

### Added

- Adds Bitbucket Data Center to the filtered pull-request search and its count probe ([#5875](https://github.com/gitkraken/vscode-gitlens/issues/5875)). `getSupportedFilters(BitbucketServer).pullRequestSearch` now declares the relationships `Author`, `ReviewRequested` and `Reviewed`, the states `open`/`closed`/`merged`/`all`, `text`, `draft`, `includeArchived`, the repository scope and the sorts `updated:desc`/`updated:asc` — and nothing its REST API cannot express: no assignee or mention (its pull requests have neither), no date filters, no `created` order, and no organization scope, since there is no project-wide pull-request list. `searchPullRequestsPage` reads each requested repository × relationship as its own request, or the user's dashboard for a relationship without repositories (`Reviewed` as its reviewer and participant lists, since the dashboard only filters by review status together with a role), follows every facet's own `nextPageStart` so matches past the first page are found, and binds its cursor to the connection, the configured installation URL (context path included) and the query, refusing it under anything else. Every criterion is re-checked on the rows returned, so a server that ignores one (`draft` before 8.18) narrows the page instead of widening it, and a repository that fails is reported as a scoped warning with `fetchFailed` while the others still answer, and is retried once at the page it missed before being dropped. `countPullRequests` applies the same facets and predicates, so its count is exactly the number of rows the search returns — the union of the requested states, unlike GitHub's per-state maximum. Bitbucket Data Center has no count query, so it reads each facet's first page of up to 1,000 and reports a larger scope as a floor through the new optional `PullRequestCountResult.lowerBound`. Its pull requests now also report `isDraft` from the server's `draft` field rather than always `false` (plus/integrations)
- Adds Azure DevOps Server to the filtered searches and their counts ([#5876](https://github.com/gitkraken/vscode-gitlens/issues/5876)). `searchIssuesPage` and `countIssues` run one collection-scoped WIQL query, so every relationship is OR-ed in a single query and the count is the exact size of the match set the search pages through. `searchPullRequestsPage` and `countPullRequests` drain each repository or project facet, apply text, draft and dates the pull request API can't filter by, union by repository identity and page the ordered result from a keyset cursor. `getSupportedFilters()` declares only what each search implements, a search that would span collections is refused rather than widened, and past a result ceiling the read reports a `provider-limit` omission (with `limit` and `sort`, and no invented total) and the count `exceedsProviderLimit` instead of an understated number. `ProviderIssueSearchPage`/`ProviderPullRequestSearchPage` gain `limitReached` for such a ceiling, and a provider count slot may now refuse its own scope without failing the batch (an `Error` in `ProviderSearchCount` for issues and in `ProviderPullRequestCount | Error` for pull requests), or, for issues, report `'exceeds-limit'`. Every request stays on the selected connection's installation, with the collection applied once. Scope names are no longer refused for spaces or quotes on this provider, since it never puts them in a query string. `broadenIssues` now uses the collection search for Azure DevOps Server instead of draining repositories. Azure DevOps Services is unchanged (plus/integrations)

### Fixed

- Fixes domainless self-managed Git issue associations resolving through an arbitrary primary or cached host ([#5883](https://github.com/gitkraken/vscode-gitlens/issues/5883)). `getIssueFromGitConfigEntityIdentifier` accepts an optional `getConfiguredIntegrations` callback and resolves a legacy association only when those connections identify exactly one host. Missing configuration or multiple hosts leave it unresolved, including cache-only reads. New Bitbucket Server issue identifiers carry their domain; existing domainless identifiers retain the single-host read path, and pull request identifiers keep their persisted shape. Jira Server still requires an explicit domain (plus/integrations)
- Fixes `IntegrationService.getMyIssues` and `getMyPullRequests` reading only one host of a self-managed provider ([#5873](https://github.com/gitkraken/vscode-gitlens/issues/5873)). Both resolved each id with `get(id)` and no domain, which answers with a single instance (the first cached, else the primary configured host), so a user connected to two GitHub Enterprise servers, GitLab instances, Bitbucket Data Centers, Azure DevOps Servers or Jira Data Center instances got results from one of them and no sign the others were skipped. Every self-managed id is now read on each configured host, local and cloud connections alike, and both reads run within `providerFanOutConcurrency`. A failing host still leaves the others' results in place, and results are not deduplicated on key, since two hosts routinely share `owner/repo#number`. With `openRepositoriesOnly`, multiple hosts receive only repositories whose remotes match exactly one host: by host and port for web remotes, or by hostname for SSH remotes. Ambiguous SSH remotes are skipped. A single host retains all of its provider's open repositories, including SSH aliases. `getRemoteHostMatcher` and `isWebRemoteScheme` move to `utils/domain.utils` for that (plus/integrations)
- Fixes branch-associated GitHub Enterprise and GitLab self-hosted issues being read back from the wrong host. `getEntityIdentifierInput` only recorded a `domain` when it rewrote a `github`/`gitlab` provider id, so an issue read through the self-managed integration, which already carries the enterprise id, was encoded with no host. It now records the host for those issues. The resolver passed to `getIssueFromGitConfigEntityIdentifier` receives the identifier's `domain` as a second argument, which a self-managed provider must honor. A resolver that ignores it keeps compiling and keeps its old behavior. Pull request identifiers are unchanged, since they are also the Launchpad uuid that stored pins and snoozes key on, and legacy issue identifiers without a host use the single-host compatibility path described above (plus/integrations)
- Fixes Azure DevOps Server's relationship-filtered pull request and issue reads matching nothing or failing ([#5876](https://github.com/gitkraken/vscode-gitlens/issues/5876)). Verified against a live Azure DevOps Server 2020: a person has one identity id at the server level and another in each collection, and the creator/reviewer filters only match the collection's, so the account-wide "my pull requests" read returned an empty account. It now resolves the id from each collection's own connection data. The repo-scoped reads, and the identity lookup behind their filters, also sent a PAT as a bearer token, which Azure DevOps Server refuses with `401`; they now send it as the Basic credential every other Azure read uses. Azure DevOps Services keeps its single account id, and its PAT sessions now send the PAT the same way on those repo-scoped reads (plus/integrations)
- Fixes an Azure DevOps Server connection addressed at a collection (`https://server/tfs/DefaultCollection`) failing every account-wide read ([#5876](https://github.com/gitkraken/vscode-gitlens/issues/5876)). Azure DevOps Server only lists collections at the server level and answers the route below a collection with a 404 page, so discovery failed; it now reports the collection that address names, read from the collection's own connection data. Organization and project links, repository lists by organization, account-wide issue reads, single issue reads, merges and the legacy pull request search also applied the collection a second time on such an address, and now apply it once (plus/integrations)

## [0.7.0] - 2026-09-22

### Fixed

- Fixes self-managed integrations dropping the installation path from API requests, including Azure DevOps Server virtual directories, while keeping existing connections usable ([#5871](https://github.com/gitkraken/vscode-gitlens/issues/5871))
- Rejects a provider response that carries an HTML page under a success status instead of handing it on as data. Azure DevOps answers a rejected credential by redirecting to its sign-in page, which then returns `203 text/html` rather than `401`, and `response.ok` spans the whole 200-299 range — so the page was read as the body and passed to provider code typed as the JSON it is not. It surfaced as an opaque `TypeError` deep inside a provider, or as nothing at all on a route returning `void`, which made a bad credential look like a successful write. Such a response now raises `UnexpectedHtmlResponseError`. On Azure DevOps, the one provider known to answer a rejected credential this way, it is classified as an authentication failure so a fan-out reports what it actually was; on every other provider it stays a request failure, because a 2xx page there is far more likely a maintenance or WAF interstitial and calling that an auth failure would expire a valid cloud session and count against the budget that disconnects the integration. A page mislabelled as JSON is caught the same way, since `<` can never open valid JSON, and content types are matched case-insensitively as the spec requires. An empty body is exempt, since a write answering `204` can carry a stale `text/html` from its endpoint's usual responses and a sign-in page is never empty. The response attached to the error is stripped of its credential-bearing headers (the session cookie Azure sets, the challenges whose payload names the tenant) and its body cut to a diagnostic prefix, because an error is something a consumer may reasonably log or forward. Azure DevOps' own REST client takes the same guard on its direct reads, where the page previously reached `rsp.json()` and died as a bare `SyntaxError` that every caller reported as a missing work item. An `AuthenticationError` now propagates out of every one of those reads — the work-item and linked issue-or-PR lookups, the PR-for-branch and PR-for-commit reads, the current-user read, the repository-metadata and default-branch probes, which degrade quietly on a 404 by design but must not on a rejected credential, and the work-item state-list read, whose empty-list fallback was cached and so pinned every work item of that type to an unknown state long after the session recovery should have run. Everything else keeps its existing degrade-to-undefined behavior. A non-2xx keeps its own status error, which says more
- Stops pre-encoding the Azure DevOps credential now that `@gitkraken/provider-apis` 0.59.0 encodes it. That release made `isPAT` produce a real HTTP Basic header, `base64(':' + token)`, where it previously emitted the token verbatim after `Basic ` — so every caller had to encode the pair itself, as this package did via `convertTokentoPAT`. Left alone, the secret would have been encoded twice and refused by Azure DevOps on every SDK-backed read; the raw secret is now handed over and provider-apis encodes it. The one observable change is the Basic username, which goes from `PAT` to empty — the form Azure DevOps documents and the SDK verified live. Azure DevOps' own REST paths in this package build their header directly and are unaffected, as is `getCurrentUser`, which asks for a bearer token
- Fixes account-wide GitHub issue reads ignoring `itemsPerPage`. The facade dropped the requested size before `searchMyIssues`, so its three aliased searches defaulted to 100 full issue nodes and could exceed GitHub's GraphQL complexity limit. The page size now reaches every alias; omitted values keep the existing 100-item default. (plus/integrations, plus/git-github)

### Added

- Adds paginated discovery of Bitbucket Data Center projects and repositories, including project-scoped reads, with connection isolation and warnings for incomplete results ([#5874](https://github.com/gitkraken/vscode-gitlens/issues/5874))
- Adds Jira Server/Data Center as a self-hosted issue integration, `jira-server` ([#5864](https://github.com/gitkraken/vscode-gitlens/issues/5864)). It is the first id that is both an issue tracker and bound to a customer-run host, so the two properties are no longer fused: `IssuesSelfManagedHostIntegrationId` names the new family and the host-keyed machinery (integration and secret keys, the `connected:${id}:${domain}` flag, domain normalization, per-host primary selection, multi-account reconcile) moves to `isSelfManagedHostIntegrationId`, which spans both families, while `isGitSelfManagedHostIntegrationId` stays exactly where a read goes on to ask for repositories, pull requests or a git remote. `IntegrationKey`/`IntegrationConnectedKey` widen to match. A self-hosted instance is modelled as its own single synthetic resource, which keeps the resource → project contract of `IssuesIntegration` intact so `listOrgs`, `listProjects` and `listIssueTrackerIssuesPage` work unchanged; `listIssueTrackerIssuesPage` gains the `domain` its siblings already took. Every read is addressed to the connection's own base URL, and `ProviderAuthenticationSession` gains an optional `baseUrl` carrying the address exactly as configured: `domain` is the identity a self-managed connection is keyed by and is normalized to a bare host, so an instance mounted below a context path (`https://jira.example.com/jira`) was previously addressed at the root. The new field is populated from the wire domain on both cloud-session paths, mirrored onto `ConfiguredIntegrationDescriptor` so reconciliation can tell a re-pointed connection from an unchanged one without reading its secret (a routine check-in now re-fetches a connection whose address moved, which a normalized domain alone cannot see, refreshes the warm integration so it re-resolves rather than staying on the old path, and keys the Jira Server project cache by the address it read from rather than by host and token, which a same-token move cannot distinguish). A backend response that reports no domain keeps the address already configured rather than writing none, so a refresh cannot silently drop a context path the user never changed, and refused when it names a different host than the connection's key; `baseUrlFromDomain` (the path-preserving sibling of `hostFromDomain`) builds the URL and is now shared rather than private to `gitHostIntegration.ts`. The account-wide "my issues" read reports `truncated` when it stops at its page backstop or on a continuation the server never advances, instead of publishing the prefix as a complete account. The host guard on a self-managed cloud session now refuses only a session that NAMES a different host, and only when the fetch was scoped by a connection id WE have stored for that host (a caller-supplied or stale id is not evidence, and neither is the absence of one): the backend may return no domain at all (`toSession` defaults it to `''`), and treating that as a mismatch stranded the refresh and left the connection looking permanently disconnected — but an UNSCOPED fetch reaches the provider-global primary endpoint, whose token can belong to any configured host, so a domainless response is still refused there rather than being bound to whatever domain the caller asked for. `Integration.icon` now reports `providersMetadata.iconKey` rather than the integration id, which is what that field documents itself as and what every consumer rendering a `gl-provider-<key>` glicon needs: Jira Data Center draws with Jira's glyph, and the self-managed GitHub and GitLab ids now report the keys their metadata declares instead of ids the icon registry has no entry for. The Commit Graph's issue-integration check enumerates every configured host for a self-managed tracker rather than asking a single resolved instance, so one disconnected host no longer disables issue enrichment while another stays connected. Project issue reads address the project by its numeric id rather than its display name, since JQL resolves a `project = "<value>"` clause against key before name and a name colliding with another project's key would read that project's issues. A key that names no issue is reported as a lookup miss rather than a request failure, matching Jira Cloud's `getJiraIssueByKey` and the generic `getIssue`. Branch-association identifiers encode the host and project, since two self-hosted instances routinely issue the same issue keys, and decode back through the host they name (#5872, below)
- Threads the host through the two point reads that serve a Jira Data Center issue, so a branch association for one now round-trips and `getTrackerIssue` serves the tracker ([#5872](https://github.com/gitkraken/vscode-gitlens/issues/5872)). `getIssueFromGitConfigEntityIdentifier`'s resolver now takes `(id, domain?)`, fed from the identifier: a Jira Data Center identifier resolves the integration for the host it names, and one that names no host is dropped rather than answered from the primary connection, which would return a different instance's issue under the same key. Identifiers encoded for the other self-managed hosts (GitHub Enterprise, GitLab Self-Managed, Azure DevOps Server) likewise resolve the integration for the host they carry rather than the primary configured one. `getTrackerIssue` gains the `domain` its paged siblings already took; `resourceId` for Jira Data Center is the host, its single resource, and no `resourceUrl` is needed because the browser link is built from the connection's own base URL. Unlike the paged reads it never falls back to the primary connection for a self-managed tracker: it requires a `domain` or a `connectionId` with a configured host and refuses otherwise, because its `issue: undefined` is a proven absence a caller may cache and two self-hosted instances routinely issue the same keys. `JiraServerIntegration` implements the resource-id point read behind it, addressed to the session's base URL like every other read, so `supportsIssueLookupByResourceId` now reports true for it
- Adds `IssueShape.iterations` and `Issue.iterations` so consumers can access Jira sprints and Azure work-item iterations, preserving provider-reported activity and dates without inventing metadata for Azure. Coverage varies per read, and an absent value means the read couldn't report one rather than that the issue has no sprint — see "Sprints and iterations" in `docs/integrations.md`. Azure's iteration reaches both the direct work-item read, parsed here from `System.IterationPath`, and the SDK-backed reads, which requires `@gitkraken/provider-apis` 0.59.0 for the `iteration` field it normalizes; the direct read mirrors that normalization exactly — the path is the identity and is kept verbatim, so one work item cannot end up with two identities depending on which read surfaced it ([#5856](https://github.com/gitkraken/vscode-gitlens/issues/5856)).

## [0.6.0] - 2026-09-14

### Added

- **Breaking (plus/integrations)** — Adds `PullRequestRef.cloneHttps` to an Azure DevOps pull request, on both refs ([#5851](https://github.com/gitkraken/vscode-gitlens/issues/5851)). Azure filled neither clone field on the direct read, so a consumer that turns a ref into a git remote — or matches one against a configured remote — silently fell back for every Azure pull request: a cross-repository pull request never got its fork remote, and a fork head could not be correlated to a local repository. The URL was in hand all along: the pull request payload carries the base repository's `remoteUrl`, and the fork lookup the head ref already pays for returns one too, which was read but discarded whenever `webUrl` was present. Both are now reported, restricted to the integration's collection through the same trust boundary as every other Azure repository URL ([#5842](https://github.com/gitkraken/vscode-gitlens/issues/5842)) and stripped of the credentials Azure spells into a remote URL, so nothing new reaches a `git fetch`. The base ref's is additionally cross-checked against the repository the payload itself names — it is the one repository URL that is READ rather than built, and a URL under the right collection may still name a different repository in it, which would leave `cloneHttps` describing one repository while `url` describes another. Azure ends a clone URL with `_git/{repo}` on every host style, including the short form it uses when a repository carries its project's name and the legacy `{owner}.visualstudio.com` spelling, so the repository name is compared (decoded, case-insensitively, as Azure resolves it) and anything else is refused. No extra request is made on either path. Best-effort by contract, like `refs.*.url`: a payload that reports no `remoteUrl`, or one that names a host or organization the integration never asked for, leaves the field `undefined` rather than having a URL synthesized for it. `cloneSsh` stays unset on this path — Azure's SSH URL answers on a different host than the API base and is not an `http(s)` URL, so the collection check cannot vouch for it — which means `toProviderRemoteInfo`, which requires both fields, still reports no remote info for a pull request read this way; the SDK-backed reads, which carry both fields behind `includeRemoteInfo`, are unchanged. `fromAzurePullRequest`'s fifth parameter is now the resolved fork's `{ url, cloneHttps }` rather than its URL alone, and `sanitizeAzureRepositoryUrl` takes the value as these payloads carry it (`string | undefined`), so no call site spells the absent case itself (plus/integrations)
- Adds `IssueShape.bodyFormat`, saying which markup `body` is written in ([#5835](https://github.com/gitkraken/vscode-gitlens/issues/5835)). A Jira description arrives from REST v2 as wiki markup while GitHub, GitLab and Linear descriptions are Markdown, and nothing in the model told the two apart — so a consumer rendering `body` as Markdown rendered Jira's `h2.` and `{code}` verbatim. Jira issues now set `bodyFormat: 'jira-wiki'`; an omitted `bodyFormat` means Markdown, which is what every consumer already assumed, so nothing changes for a consumer that ignores the field. Rendering and conversion stay consumer concerns — the package neither converts the Jira body nor returns it as ADF (git, plus/integrations)
- Adds the provider's own workflow state to a tracker issue as `IssueShape.providerState` ([#5834](https://github.com/gitkraken/vscode-gitlens/issues/5834)). `state` stays the normalized `'opened' | 'closed'` value every existing consumer reads; the new optional field carries what the provider itself calls the state — Jira's status, Linear's workflow state, a Trello list, an Azure DevOps work-item state — with its `name` untranslated, its `color` when the provider sends one, and its `category` (`TO_DO` / `IN_PROGRESS` / `DONE`) only where the provider supplies one that can be trusted. It is display data, so it is NOT added to `IssueOrPullRequest`, whose normalized pull request states are already complete. Jira's legacy reads classify a localized status name and are therefore reported without a category; the direct issue-by-key read maps Jira's stable status-category key itself and keeps it. Per-provider behavior is documented in the consumer guide (git, plus/integrations)

### Changed

- Fixes repository-scoped Azure DevOps Server reads when the server is mounted below one or more virtual directories ([#5847](https://github.com/gitkraken/vscode-gitlens/issues/5847)). The Azure remote provider now finds the repository at the `_git` boundary, reports the collection as `owner`, keeps `project/_git/repository` as `name`, and carries the preceding virtual-directory path separately. The integration appends that path to the authenticated server base URL before reading pull requests, linked issues, commit authors, default branches or repository metadata, so `https://server/tfs/DefaultCollection/Project/_git/Repo` addresses `https://server/tfs/DefaultCollection/Project/_apis/...` rather than treating `tfs` as the collection and `_git` as the repository. Malformed descriptors now fail before any request is sent (git, plus/integrations)
- **Breaking (git, plus/integrations)** — Fixes `PullRequest.refs.base.url` and `refs.head.url` escaping as `undefined` for every Azure DevOps pull request ([#5839](https://github.com/gitkraken/vscode-gitlens/issues/5839)). Azure embeds an ABBREVIATED repository reference in a pull request — no `webUrl`, `size`, `sshUrl`, `isDisabled` or `isInMaintenance`, and `remoteUrl` only sometimes — but `AzurePullRequest.repository` and `AzureGitForkRef.repository` were typed as the full `GET .../_apis/git/repositories/{id}` response and `webUrl` was read unconditionally, so both ref URLs were `undefined` behind a required `string`. The nested references are now typed as what Azure actually sends (`AzureRepositoryReference`, `AzurePullRequestRepository`), and every repository URL the model reports is BUILT from the prefix the pull request was read through — the API base URL plus the organization, which is exactly what each request is addressed to (`{baseUrl}/{owner}/{project}/_apis/…`) — plus the project and repository names the payload carries, so the common path costs no extra request. `PullRequestRef.url` is now `string | undefined`: only a cross-repository (fork) pull request needs a lookup, because a fork reference carries no project to build from, and that lookup is best-effort — a fork the token cannot read or one that is gone leaves the head ref's `url` unset rather than dropping the pull request, and is retried after five minutes, while a throttled or failed request is retried on the next read. A consumer that turns the URL into a git remote or matches it against one must handle the absent case, which was ALREADY the runtime value on this provider. `fromAzurePullRequest` now takes the organization and the base URL it was read through, plus the resolved fork URL as a REQUIRED fifth parameter (pass `undefined` when there is none), so a new mapping site cannot quietly ship a head ref with no URL; `getAzurePullRequestWebUrl` takes the same base URL and organization. The unused `getAzureOwner` and the duplicate `parseAzureHttpsUrl` this file carried are gone — `packages/git`'s remains. Consumers that directly type these nested Azure payloads must stop reading the removed full-repository fields and handle the optional `remoteUrl` (git, plus/integrations)
- **Breaking (plus/integrations)** — Fixes an Azure DevOps Server URL behind a virtual directory losing the collection ([#5840](https://github.com/gitkraken/vscode-gitlens/issues/5840)). The organization was read as the FIRST path segment of the pull request's own URL, so `https://server/tfs/DefaultCollection/…` was read as organization `tfs` and every segment in between was dropped. Reading it out of that URL at all was the mistake: an API URL spells only names, so a collection that shares its project's name cannot be told from the project, and neither can an organization whose first project carries its name — which is Azure's default. The prefix is no longer recovered, it is TAKEN: `{baseUrl}/{owner}` is what every request for the pull request was built from, so it already spells the organization on the cloud host and the collection, behind any virtual directory, on Azure DevOps Server. `PullRequest.repository.owner` and `refs.*.owner` are that same organization, so the owner the model reports and the URL it points at cannot disagree. This CHANGES `PullRequest.url`, both `refs.*.url` and those owner fields for a pull request read from such a server — they were wrong before, so a consumer resolving by literal URL equality, or keying identity on owner, must migrate stored values (plus/integrations)
- **Breaking (plus/integrations)** — Fixes an Azure DevOps pull request's repository URLs being able to name a host or an organization the integration never agreed to talk to ([#5842](https://github.com/gitkraken/vscode-gitlens/issues/5842)). The base and head ref URLs were built from the `url` the payload itself carried, with no check that its host was the configured one, and `sanitizeAzureRepositoryUrl` compared only the ORIGIN — but an Azure DevOps organization is a path segment, so every organization on `dev.azure.com` shares one origin, and every collection on a self-hosted server shares one with all the others. These URLs are not merely rendered: `refs.head.url` reaches `setupPullRequestBranch`, which offers to add a git remote and FETCH from it. Repository URLs are now built from the configured base URL and organization rather than from the payload, so the payload cannot move them at all; the one URL that still comes from the provider — a fork's — must now sit under `{baseUrl}/{owner}`, with the legacy `{owner}.visualstudio.com` spelling of the same organization still accepted, and is refused otherwise. A fork in another organization was never resolvable anyway, because the lookup behind it is scoped to `{baseUrl}/{owner}/_apis/…`; `refs.head.owner` is therefore the same organization as `refs.base.owner` (plus/integrations)
- **Breaking (plus/integrations)** — Fixes `getAzurePullRequestWebUrl` emitting a malformed Azure DevOps pull request web URL ([#5836](https://github.com/gitkraken/vscode-gitlens/issues/5836)). It built the URL by concatenation, so `new URL(origin).toString()` — which already ends in a slash — produced a double slash after the host on BOTH host styles (`dev.azure.com` and `*.visualstudio.com`), and the project and repository names were interpolated verbatim, so a name containing a space (which Azure permits) put a literal space in the path. Neither spelling is one any two consumers normalize the same way, which is the point: the URL is the identity. It is now built from `origin` directly with each name percent-encoded as its own segment. This CHANGES the `url` of every Azure pull request the package returns — `PullRequest.url` via `fromAzurePullRequest`, and the point read behind `getProviderLinkedIssueOrPullRequest`. A consumer that persisted the old spelling and resolves by literal URL equality will stop matching its stored values at the upgrade and must migrate them; identity keyed on the repository and pull request ids is unaffected (plus/integrations)

## [0.5.116] - 2026-09-09

### Changed

- Documents which page-size number a consumer of the filtered pull-request search should size its list from ([#5822](https://github.com/gitkraken/vscode-gitlens/issues/5822)). `searchPullRequestsPage`'s `itemsPerPage` documented that it applies per relationship × state facet and that the deduplicated union can therefore contain more rows than were asked for, but not the half that tells a caller what to do with that: the returned `page.itemsPerPage` reports how many rows actually came back and is the number to size a list from, and a provider may cap it below what was asked for (GitHub clamps each facet's page to 100). Sizing off the value that was sent over-fills whenever several facets each return a full page — deduplication removes only the rows the facets share, so a non-overlapping union stays several times larger than the request — and under-fills near the end of a result set, where a facet has fewer matches left than the requested size. The filtered issue search already carried most of this guidance, and the same filter surface renders over both, so the two contracts now state the shared half identically — a hover cannot follow a cross-reference — while the internal reads defer to the contract and the consumer guide restates it in the pull-request section, crediting the issue search's (plus/integrations)
- **Breaking (plus/integrations)** — Changes the filtered searches and their count probes to REFUSE a repository or organization scope a provider query cannot carry as given, instead of quietly reading a different scope ([#5821](https://github.com/gitkraken/vscode-gitlens/issues/5821)). The boundary was checked against the value as supplied while the request was built from the value after sanitizing, so a scope carrying a quote, whitespace or a control character produced one of three reads that all looked like success: emptied left NO scope qualifier at all — and since a scope is also what makes a relationship-less read legal, every open item on the host matched; altered searched a real but DIFFERENT organization (`git"kraken` → `gitkraken`); and whitespace split the value into two tokens, narrowing to the first word with the remainder applied as free text (measured live, `org:gitkraken bar` returns 12 where `org:gitkraken` returns 379). Scope names are now refused rather than sanitized, because the sanitized value may name a real but different scope and only the caller knows which it meant; the refusal names the offending value, a repository descriptor is validated as its joined `namespace/name` path, which is what a `repo:` qualifier names — an edge character on a half is an interior character of the path, and both halves must be non-empty. The issue search already validated its `org` against what survived sanitizing, so its emptied case was covered; the altered and split cases, its repository descriptors, and the whole pull-request search and both count probes were not. `org: ''` still means "no org supplied", and leading/trailing whitespace and control characters are stripped and accepted, since removing them cannot change which scope the query names — the rule stays no stricter than the provider's own sanitizing, so it can only refuse a name the provider would have altered, never one it would have resolved correctly. A provider with no filtered search at all is now reported as such before the scope is judged, so an unusable name never masks it. `broadenIssues` refuses an unreadable org name outright instead of falling through to the repository drain, which passed the same name to the org repository read and reported the org as EMPTY with no warning after up to 100 requests. `countIssues` also refuses a provider with no filtered issue search ONCE for the provider rather than once per scope (matching `countPullRequests`), and both count probes now dedupe their scope refusals: a criteria rejection names no scope, so several scopes inexpressible in the same way reported one refusal several times. Not reachable from a picker filled with provider-supplied descriptors; reachable wherever the value is typed or pasted (plus/integrations)

### Fixed

- Fixes the filtered pull-request search's `summary` option documenting that it raises the default page size, which is only true up to three relationship × state facets. The lightweight projection replaces the flat per-facet default with a fixed budget split across the search's active facets, so from four facets on it LOWERS the page instead — measured against GitHub, a 100-row budget versus a flat 30 each, i.e. 25 at four facets and 16 at six. Documentation only; the page size itself is unchanged (plus/integrations)

## [0.5.115] - 2026-09-05

### Added

- Adds `getTrackerIssue`, which resolves one issue-tracker issue by its provider key within a resource in one request ([#5810](https://github.com/gitkraken/vscode-gitlens/issues/5810)). It is the tracker counterpart of `getIssuesBatch`: a tracker issue is addressed by `(resourceId, ABC-123)`, rather than `(owner, repo, number)`. `issue: undefined` means proven absent and is safe to cache; a failed read returns no item and sets `fetchFailed`. `resourceId` is required and trusted, and Jira additionally requires the resource's site URL so the result keeps its browser link without discovery. Jira and Linear only — Trello refuses because its numeric lookup can fall back to a capped board scan that cannot prove absence (plus/integrations)

### Changed

- **Breaking (plus/integrations)** — `GitHostIntegration.searchPullRequests` and `searchMyPullRequests` take every read knob on their `options` object, including `connectionId`, instead of as positional parameters ahead of it ([#5483](https://github.com/gitkraken/vscode-gitlens/issues/5483)). `searchPullRequests(query, repos, cancellation, { include, connectionId })` replaces four overloads plus a runtime string/object check that disambiguated the `connectionId` slot, and `searchMyPullRequests(repos, cancellation, { silent, state, includeReviewRequested, connectionId })` replaces three positional knobs a caller had to fill with `undefined` placeholders to reach the options object behind them. `IntegrationService.getMyPullRequests` folds its positional `silent` the same way. The provider hooks behind both reads take the matching option type, so `connectionId` is consumed by the wrapper to select the account and never forwarded to a provider. Multi-account behavior is unchanged. Neither method is reachable through this package's exports — `GitHostIntegration` is exported by neither `index.js` nor `lite.js` — so no consumer code changes (plus/integrations)
- Changes a broad Jira tracker-project read that reaches its internal page backstop to report `recovery: 'narrow-scope'`, giving consumers an actionable alternative to the terminal `hasMore: false` result ([#5811](https://github.com/gitkraken/vscode-gitlens/issues/5811)). The recovery is conservative: already user-scoped Jira reads, Linear's client-side assignee filtering, stalled cursors, failed pages, mixed windows, and Trello's provider cap never report `narrow-scope`. Consumers must switch on the exact value because `narrow-scope` is guidance, not a fetch-more action (plus/integrations)
- Bounds Azure DevOps repository-scoped pull-request drains to a fixed concurrency instead of fanning out one request per requested repository at once, so request pressure no longer scales with the size of the repo set ([#5484](https://github.com/gitkraken/vscode-gitlens/issues/5484)). Partial-success semantics are preserved: a rejected repository no longer stops the sliding window, and the read still throws only when every scope failed (plus/integrations, utils)

### Removed

- Removes the optional `searchProviderMyPullRequestsResult` provider hook, a metadata-aware counterpart to `searchProviderMyPullRequests` that no provider ever implemented, so the branch that preferred it never ran. `searchMyPullRequests` keeps the same contract on every path: `undefined` when the session cannot be resolved, `{ error }` when the read throws, `{ value }` otherwise (plus/integrations)

### Fixed

- Fixes a GitHub pull-request search for the opened-or-merged union losing results to its own capped search window. GitHub cannot express that union as a single state qualifier, so the read asked for a wider set and filtered afterwards — letting closed-unmerged results exhaust the cap before a merged one was reached. It now queries both exact facets (`is:open`, `is:merged`) as two aliased searches in ONE GraphQL request, then deduplicates and applies the existing result limit: same request count, no borrowed window (plus/git-github)
- Fixes an all-scope bulk read rejection counting once per failed scope against a connection's health rather than once as a single provider operation, which could push a healthy connection into token recovery over one bad read. Successful sibling scopes no longer penalize the connection, and health resets only after a successful operation ([#5485](https://github.com/gitkraken/vscode-gitlens/issues/5485)) (plus/integrations)
- Fixes tracker issue reads using the primary account for the issue request even when a secondary `connectionId` was requested, and sharing cached issues between those accounts. The result read now resolves the requested session end to end and partitions its cache by connection and token (plus/integrations)
- Fixes real Jira and Linear missing-issue responses being reported as failures instead of proven absences, and evicts every failed tracker issue load so it cannot be cached as an absence (plus/integrations)
- Fixes Jira point reads publishing the REST endpoint as the issue's browser URL and reporting every workflow status as open. The caller-supplied site URL and status category now preserve both without an additional request (plus/integrations)

## [0.5.114] - 2026-09-02

### Added

- Adds `getIssuesBatch`, which resolves N `(owner, repo, number)` coordinates in ONE request by aliasing the point read rather than a search ([#5802](https://github.com/gitkraken/vscode-gitlens/issues/5802)). The identity read behind "which issue does this branch name reference", which a search cannot answer: it resolves by exact number, no result ceiling applies, and an absent slot is a PROVEN absence rather than "not found within a page budget" — which is what lets a consumer cache a miss instead of re-walking a scope to prove one. Results echo the caller's own `key`; a target whose chunk failed is NOT returned at all, so it stays distinguishable from a proven absence, since caching a failure as an absence never re-resolves. Chunked at 25 (measured: 10 coordinates 875ms, 25 890ms, 50 1.3s). GitHub/GHE only — a provider without the capability refuses rather than degrading into N requests (plus/integrations, plus/git-github)

### Changed

- Changes `broadenIssues` to read each org through the org-scoped filtered search where the provider declares one, instead of draining the org's repositories and reading through the SDK's repo-scoped path ([#5804](https://github.com/gitkraken/vscode-gitlens/issues/5804)). Measured on an org of 217 repositories: 111s and 133 requests before, 40s and 10 after. Below the provider's result ceiling both engines return the IDENTICAL set; above it they differ, and the search is the more useful of the two despite returning fewer items — its 1,000 are exactly the 1,000 most recently updated, while the drain's 1,118 were an arbitrary subset omitting 356 issues inside that window. Azure DevOps and GitLab declare no filtered search and keep the drain. The public surface is unchanged: same options, per-org cursor bundle, provider attribution and return type (plus/integrations)
- Changes the filtered issue search to CONTINUE past the provider's per-query result ceiling rather than report it as terminal ([#5805](https://github.com/gitkraken/vscode-gitlens/issues/5805)). A walk that runs out of pages while capped re-issues its search bounded to the far side of the last item served, which is a fresh query with a fresh budget; the same org that served 1,000 of 1,474 now serves all of them, still one query per page and still in the requested order. Bounded PER ALIAS, since aliases exhaust independently. Only `created`/`updated` can be slid — both have a value on the issue and a range qualifier over it — so a sort key with neither still reports the quantified omission (plus/git-github)

### Fixed

- Fixes a filtered issue search accepting a scope name that sanitizes away to nothing. The provider query DROPS such a value rather than rejecting it, so an org of `'   '` or `'\"'` passed the guard, emitted no scope qualifier at all, and searched the entire host — measured at 52,715,163 issues, with results from unrelated accounts. Whitespace and quotes are what a name pasted from a config or a URL degrades to. Affects `searchIssuesPage`, `countIssues` and `broadenIssues` (plus/integrations)

## [0.5.113] - 2026-08-18

## [0.5.111] - 2026-08-16

### Added

- Adds stacked-pull-request support to the published surface: `PullRequestStackInfo` (`id`, `number`, `size`, `position`, `baseRef`), `PullRequest.stack` / `PullRequestShape.stack`, and `getStackedMergeCount(stack, { wholeStack })` — how many pull requests a stacked merge affects, this layer and everything below it by default. `baseRef` is the stack's trunk and is deliberately NOT `refs.base`, which above the bottom layer names the layer below: diff a layer with `refs.base`, ask where the work lands with `baseRef`. GitHub.com only — the `stack` / `stackEntry` selections are appended per query rather than baked into the shared fragment, because GitHub Enterprise Server's schema has no `stack` field and selecting it there fails the ENTIRE query, taking every pull-request read down with it. Present on this branch's history but absent from the 0.5.110 artifact; this is the first core release to publish it (git, plus/git-github)
- Adds `PullRequest.filesChanged`, the changed-file count, alongside the existing `commitCount` (git, plus/git-github)

### Fixed

- Fixes the filtered pull-request search reporting every stacked pull request as unstacked. It was the only one of six pull-request selection sites that never appended the stack fragment, so `stack` came back unselected and `fromGitHubPullRequestStack` returned `undefined` per row — degrading the Launchpad stack chip and the graph stack rows, and making `getStackedMergeCount` answer 1 for a stacked pull request, undercounting what a stacked merge affects. Nothing caught it: both fields are optional on the node type, so it type-checked (plus/git-github)
- Fixes `PullRequest.body` disagreeing with itself across reads. The direct lookups normalized it with `||` and the search path with `??`, so a pull request with an empty description came back as `body: ''` through one and `undefined` through the other, propagating to `description: '' | null`. Both now use `??`, matching the widened `string | null` (plus/git-github)
- Fixes a repeated warning where one condition should produce one. Three read accumulations appended without deduplicating, so a single failing token reported the same warning once per drained page, once per org in an issue-broadening fan-out, and once per project (and per resource) in an issue-tracker read. `ProviderWarning[]` contracts that no two entries are equal; genuinely distinct warnings are unaffected (plus/integrations)
- Fixes `page.currentPage` echoing a fractional page. It is a 1-based POSITION, and a consumer replaying it as its next-page request was handed a value no read can be asked for again; the internal page drains compared the same value against a whole-page counter and spent one upstream request past the intended stop. Three paged reads floored `page` without truncating it; they now normalize as the other reads already did (plus/integrations)

## [0.5.110] - 2026-08-14

### Added

- Adds `draft` to `PullRequestSearchCriteria`, a tri-state boolean that narrows the filtered PR search on draft state — `true` returns only drafts, `false` only ready-for-review, omitted places no constraint; `false` is a distinct request rather than the absence of one, so emission and validation both key on `!= null`. GitHub/GHE emit `draft:true` / `draft:false` on every relationship × state facet and declare the flag on `getSupportedFilters().pullRequestSearch`. Other providers report it false and the facade refuses the read all-or-nothing, the same contract the criteria already follow: dropping an unsupported criterion would widen the provider query while its page and cursor still describe the narrower set. Follow-up to [#5665](https://github.com/gitkraken/vscode-gitlens/issues/5665), which shipped the filtered PR search this extends ([#5708](https://github.com/gitkraken/vscode-gitlens/issues/5708)) (plus/integrations, git, plus/git-github)

- Adds `updatedAfter` / `createdAfter` (ISO `YYYY-MM-DD`) to `PullRequestSearchCriteria`, the recency window the filtered issue search already had — a date bound is the most effective narrowing on a large scope, and it is what lets a caller bound a broad closed-PR read instead of capping page iterations. GitHub/GHE emit `updated:>=` / `created:>=` on every relationship × state facet, sanitizing the value and dropping one emptied by sanitizing rather than sending a bare qualifier GitHub rejects, and declare the two flags on `getSupportedFilters().pullRequestSearch`. Other providers report them false and the facade refuses the read all-or-nothing, the same contract the criteria already follow: dropping an unsupported date would widen the provider query while its page and cursor still describe the narrower set. Follow-up to [#5665](https://github.com/gitkraken/vscode-gitlens/issues/5665), which shipped the filtered PR search this extends ([#5707](https://github.com/gitkraken/vscode-gitlens/issues/5707)) (plus/integrations, git, plus/git-github)

- Adds an optional `sort` (`field:direction`) to the filtered pull-request search, inside `criteria` on `searchPullRequestsPage`, defaulting to `updated:desc` — the order it hardcoded before, so an omitted `sort` is byte-identical to today's query (`sort:updated`, bare). The vocabulary is `created` and `updated` in both directions, deliberately narrower than the issue set: it is the intersection of what GitHub's PR search can express server-side and what a normalized pull request carries, because this read always merges its relationship × state facets in the facade and must re-order the union itself — so a field GitHub cannot order PRs by, or one a merged page cannot reproduce, is left out rather than advertised and then approximated. Relevance is refused (unstable, and it has no comparable value to re-sort a merge by), and priority is not a pull-request concept on any provider that has PRs. Two of the issue side's three contract parts hold verbatim. **The key is validated, never downgraded**: `getSupportedFilters().pullRequestSearch` gains `sorts`, and a key the provider can't express refuses the whole read with a warning + `fetchFailed`, because at a bounded result window another order is another subset and the cursor that comes with it describes that other subset. **A page assembled from several facets is ordered, not concatenated**: GitHub's per-relationship × per-state searches merged unordered before this, so the union was ordered only within each facet; it is now ordered as a whole. That re-sort runs client-side unconditionally — GitHub's server-side PR sort has been unreliable (the per-branch PR path re-sorts for the same reason) — so the order holds even when the provider ignores the qualifier. The third differs, and only because the read differs: the issue search is cursor-only and so must REFUSE a cursor threaded under a new key, while this read drains to the requested page, so `sort` joins text and scope in the cursor fingerprint and a changed key simply degrades to a re-drain from page 1 — the position it reports is always the position it actually reached. The result-ceiling omission now reflects the requested order, since which matches are reachable depends on it (plus/integrations, git, plus/git-github)

- Adds `IntegrationService.countPullRequests`, the pull-request twin of `countIssues`: how many PRs match each scope, fetching none of them — what a "this will fetch ~N pull requests" preview and a live count beside an unapplied filter both need. It closes the read-API asymmetry the [#5665](https://github.com/gitkraken/vscode-gitlens/issues/5665) audit flagged, where an explicit "search everywhere" on pull requests ran blind while the same action on issues showed a number. GitHub reports `issueCount` on a zero-node `search` selection, so this transfers no pull requests at all, and it takes the same `criteria` as `searchPullRequestsPage` validated against the same capability table, so a count never previews a fetch that cannot happen. Everything the issue count contracts, this contracts identically: `key` is caller-owned and echoed back so a batch needs no positional matching, a duplicate key refuses the whole call rather than being deduped, `count: undefined` means the provider did not report one and is NOT zero, and a refused or failed scope drops only itself and sets `fetchFailed` while every other count still comes back. One difference is inherent to pull requests: a scope's `states` are counted as independent searches, so the reported `count` is the LARGEST of them — the same total `searchPullRequestsPage` surfaces, and the value `exceedsProviderLimit` compares against the per-search ceiling — never their sum, which would claim a total the read never returns. Several states in one scope are therefore fine (they are disjoint); several relationships are refused (they are OR-ed, so overlapping matches would be double-counted), one scope per relationship. GitHub/GHE only, matching `searchPullRequestsPage` ([#5709](https://github.com/gitkraken/vscode-gitlens/issues/5709)) (plus/integrations, plus/git-github)

- Adds `PullRequestFilter.Reviewed`, the "pull requests I have already reviewed" relationship (GitHub `reviewed-by:@me`), so a "needs my review" surface can separate _waiting on the author after my review_ from _waiting for my review_ — until now only the latter (`ReviewRequested`) was expressible. It is the one relationship whose account-wide vocabulary is WIDER than the repo-scoped one: the repo-scoped read builds `GetPullRequestsOptions`, which no provider SDK gives a reviewed-by axis, so advertising it there would let the read accept the filter and then silently drop the constraint. `getSupportedFilters().pullRequestsAccountWide` and `.pullRequestSearch.relationships` declare it for GitHub/GHE; `.pullRequests` (repo-scoped) does not, and that read refuses it (plus/integrations, plus/git-github)
- Adds `PullRequestReviewer.commitOid`, the head commit a review was submitted against, so a consumer can tell "the PR moved past my review" (review oid !== the PR's current head) from a review still at the tip — without a per-review timestamp. GitHub-only, and populated only on the full projection (plus/git-github, plus/integrations)
- Reads GitHub's `viewerLatestReview` alongside `latestReviews`, and unions it in when the two disagree. `latestReviews` is capped at 25 nodes, so on a heavily-reviewed pull request the current user's own review — the one row a "needs my review" surface is actually asking about — could fall outside the window and arrive as no review at all. Deduplicated by review id, so the common case adds nothing (plus/git-github)
- Dismissed reviews now survive the provider round-trip instead of being dropped by the projection. This is the case the `commitOid` field exists for: GitHub's _dismiss stale reviews_ branch rule flips an approval to dismissed on the next push, and `reviewed-by:@me` still returns that pull request — so dropping it handed a consumer a PR from the reviewed set with NO review row for the current user, indistinguishable from never having reviewed it. provider-apis' `GitPullRequestReviewState` has no member for it, so the local `ProviderPullRequest` fork (which already widens `reviews` for `commitOid`) widens the state too, and `toProviderPullRequestWithUniqueId` narrows it back at the SDK boundary, where `getActionablePullRequests` only knows the upstream vocabulary. Unsubmitted (`Pending`) reviews are still dropped — they carry no verdict and are visible only to their author (plus/integrations)
- Adds `latestReviews` to `PullRequestShape` — already carried by the `PullRequest` class but absent from the shape the sweep and search surfaces declare, so a consumer holding the declared result type could not read submitted reviews (nor the `commitOid` on them) without downcasting to the concrete class (git)
- Adds `includeReviews` to the account-wide pull-request sweep options: fetch the full projection (review decision, review requests, latest reviews) rather than the default lite one. Opt-in because it selects a much heavier GraphQL fragment — the same one that forced the filtered search down to a 30-node default page, so the read pages at that size; budget `maxPages` accordingly. It affects projection only, never which pull requests come back, and the document's weight scales with the relationship × state facets in flight. GitHub/GHE only; other providers return their native shape, so this is a breadth request rather than a guarantee and does not refuse (plus/integrations)

### Changed

- Routes every GitHub/GHE account-wide pull-request read through one search, removing the SDK `getPullRequestsForUser` fallback that served the reads it happened to be able to express (no state set, no exact relationships, lite projection only). Two routes meant the same read answered differently depending on options that were supposed to select only a projection or a relationship: **only the search applies the Launchpad ignored-repository and included/ignored-organization qualifiers**, so `includeReviews: true` on an otherwise unfiltered sweep silently dropped pull requests from ignored repositories, and `sort:updated` applied on one path and relevance ranking on the other. An unfiltered account-wide read now emits a single facet with no relationship qualifier, which is the `involves:@me` + `is:open` question the fallback asked — with those qualifiers and that ordering applied consistently. A consumer that relied on ignored repositories appearing in an unfiltered sweep will see fewer rows; that was the inconsistency, not a feature (plus/integrations)
- Ties the account-wide search page size to the projection instead of to how a caller spelled the request. The full PR fragment is what GitHub rejects at 100 nodes with `Resource limits for this query exceeded`, so every read that selects it now pages at 30 — including one that omits `summary` — and only the lite shape asks for the 100-node maximum. `summary` therefore means one thing (which fragment) rather than three. To keep that from costing coverage, `GitHubApi.searchMyPullRequests` — whose `IntegrationResult<T[]>` return has no paging channel to hand a cursor back on — now drains up to four pages itself, deduplicated by pull-request URL, which covers more than the single 100-node page it served before (plus/git-github)
- Splits the pull-request review mapping out of `providers/models.ts` into `providers/pullRequestReviews.ts` (state tables, review/request projections, review-decision derivation) and the member mapping into `providers/accounts.ts`. Behavior-identical; `models.ts` drops from ~1880 to ~1750 lines. `fromProviderAccount`, `toProviderReviews` and `providerPullRequestReviewStateDismissed` now import from those modules rather than from `providers/models.js` (plus/integrations)

### Fixed

- Imports the `@gitkraken/provider-apis` subpath helpers (`/entity-identifiers`, `/provider-utils`) as named exports instead of default-import-then-destructure. Both subpaths are CJS bundles that set `__esModule: true` and export only named members, so no default exists: Node's ESM→CJS interop hands one out anyway (`default` = `module.exports`, which is why every test suite passed), but a bundler that honors `__esModule` — webpack here, esbuild or Rollup in a consumer — does not, and the module-scope destructure then evaluates `undefined` and throws before anything else runs. In this repo's own extension bundle that meant the extension did not activate at all (`Cannot destructure property 'EntityIdentifierUtils' of '..._entity_identifiers__WEBPACK_IMPORTED_MODULE_0___default(...)'`), and the published `dist` carried the same import, so a consumer bundling 0.5.107-0.5.109 could hit it too. Only the package's main entry ships a real default export; these two never did. Broken on this branch since `097a14a6d` (#5540); `main` has used the named form since the integrations package was extracted (plus/integrations)
- Drops a review whose provider-apis state has no local mapping instead of publishing it with `state: undefined`. provider-apis' GitHub normalizer maps only its four known review states, and its repo-scoped field set selects `latestReviews`, so a real dismissed review arrived carrying a state its own type says cannot occur — an unswitchable value on the newly-published `PullRequestShape.latestReviews`, which then round-tripped through the `ReviewRequested` fallback and reported a dismissed review as an outstanding review request (plus/integrations)
- Stops an unsubmitted review draft from appearing among reviews already submitted. `PENDING` is in GitHub's review-state enum on both the `latestReviews` and `viewerLatestReview` selections, and a draft is visible only to its own author — so it reached a "needs my review" consumer as evidence the review was done, and an author with both a submitted review and a newer draft produced two rows with conflicting states for the same reviewer (plus/git-github)

## [0.5.109] - 2026-08-12

### Added

- Adds an optional `sort` (`field:direction`, e.g. `updated:desc`) to every issue read: `searchIssuesPage` takes it inside `criteria`, and `listIssuesPage` / `listIssueTrackerIssuesPage` take it as an option. Ordering was previously fixed and undocumentedly inconsistent — the filtered GitHub search hardcoded `sort:updated`, Azure ordered by created date, GitLab's account-wide read by created date, Linear by created date, Jira per project by nothing at all, and GitHub's account-wide "my issues" read by relevance. Three parts of the contract are load-bearing. **The key is validated, never downgraded**: `getSupportedFilters()` gains `issueSorts` (repo-scoped, and the only surface an issue tracker has) and `issueSortsAccountWide` (a different vocabulary, not a subset — GitLab's two reads are GraphQL and REST), plus `issueSearch.sorts`, and a key the provider can't express refuses the whole read with a warning + `fetchFailed`, because at a bounded result window another order is another subset and the cursor that comes with it describes that other subset. **A page assembled from several provider queries is ordered, not concatenated**: GitHub's per-relationship searches, GitLab across repositories, Azure and the trackers across projects all merged their results unordered before this, so the union was ordered only within each part; it is now ordered as a whole, and a key no normalized issue carries (`priority`, `dueDate`, `resolved`) is refused for such a page rather than served as concatenated per-scope runs — the same key still works for a single repository or project, where the provider does the ordering. **A cursor is bound to the order that produced it**: threading an issue-search cursor under a different key is refused with a warning + `fetchFailed` rather than resumed into a differently-ordered set, and rather than silently restarted — this read is cursor-only, so its reported position comes from the `page` supplied alongside the cursor, and a restart would publish page 1's rows as page N. Drop the cursor to change the order. A cursor persisted before this change carries no key, still resumes, and is sealed with the current one. The result-ceiling omission now carries `sort` and its message names the order, since which matches are reachable depends on it. One key's meaning is narrower than its name: `reactions` orders by THUMBS-UP, not by the total across every reaction type, because thumbs-up is the only reaction count a normalized issue carries — ordering by the total would rank a page by a number the consumer cannot see, and would disagree with the comparator that re-sorts a merged page. Requires `@gitkraken/provider-apis` 0.56.0 for every provider except GitHub, whose translation table lives in this repo (plus/integrations, git, plus/git-github)

### Changed

- Changes what a page of six issue reads contains, now that ordering is expressible: `listIssuesPage` and `listIssueTrackerIssuesPage` pass `updated:desc` explicitly rather than leaving each provider's own default. Account-wide, **GitHub** was answering in relevance (best-match) order because that read never requested one, **GitLab** ordered by creation date (REST `created_at`) and **Azure DevOps** by creation date. Repository-scoped, **GitLab** pages arrive most-recently-updated first: the order requested of GitLab was already that, but each page used to be re-sorted oldest-first afterwards, which described no order across pages at all — that inversion is gone. On the trackers, **Jira** per project was emitting no `ORDER BY` whatsoever (an unspecified order, which over offset paging duplicated and dropped issues between pages) and **Linear** ordered by creation date. Unaffected: GitHub repository-scoped and the filtered search, which already requested `sort:updated`, and Trello, which already sent `sort:edited`. Pass an explicit `sort` to choose a different key; the default is applied only where the provider can express it, so a provider that cannot order at all is left exactly as it was. Note `GitHubApi.searchMyIssues` still emits no `sort:` qualifier when called directly with none — the default is the facade's, not that method's
- Stops asking Jira to expand issue transitions on every list read. `@gitkraken/provider-apis` 0.56.0 made that expansion optional (it defaults to on, as it always was), and Jira computes an issue's available transitions per issue from the workflow and the reader's permissions — so a page of 100 paid for 100 of them in server work and response payload, on a path that runs at startup. Nothing in this package reads `statusTransitions` off a list, so the cost bought nothing; the singular `getIssue` still expands them, which is where a status change is offered from. No consumer-visible change beyond the latency and payload: `statusTransitions` comes back empty on list rows, where it was never read (plus/integrations)
- Refuses an invalid issue read outright instead of reporting it as an incomplete one. `@gitkraken/provider-apis` 0.56.0 gained a second caller-contract error alongside `UnsupportedSortError` — `InvalidRequestError`, raised before any request goes out for a Jira project-key list that is empty or longer than one search can carry, a non-integer `pageSize`, an unknown current-user filter, or a Jira Server read with no `baseUrl` to address the API — and every provider fan-out here degraded it the way it degrades a per-scope failure. That produced N identical `CollectionScopeFailure`s and an empty `partial` page, which describes an invalid call as a read that was merely incomplete: a consumer would show a truncation warning and a retry for a call that cannot succeed until its arguments change. Both codes are now re-thrown from every fan-out (plus/integrations)
- Fixes issues moving between pages of a paged Azure DevOps or Jira read. Both re-run their whole query per page (Azure slices an id list client-side, Jira Data Center pages from a raw `startAt` offset), so two rows the provider considered tied could swap places between two page requests — serving one twice and skipping the other. Every clause those reads emit now carries a unique second column (`[System.Id]`, `key`) — the requested one and the default one alike, since the hazard never depended on the caller having asked for an order — which makes the order total. Only rows that compared equal are affected, and their relative order was previously arbitrary rather than defined. Inherited from `@gitkraken/provider-apis`; GitLab's account-wide REST read is the one this cannot fix, since that endpoint exposes no secondary sort column
- Changes what `ProviderSweepTargetEvent.domain` reports, and therefore how a consumer buckets `onTargetSettled` events shipped in [0.5.108]. It used to come out of the per-target slice, which meant the domain the read resolved on the targets that got that far and the domain the caller asked for on the ones rejected earlier — a field whose meaning depended on which guard rejected the target. It is now resolved by one rule for every target however far it got (configured connection, explicit domain, then the provider's primary configured host), normalized to a host so a target addressed as `https://ghe.example.com/api/v3` and one addressed by its configured domain stop reading as two hosts, and **`undefined` for every cloud provider**, which has a single host and nothing to disambiguate — where the previous field sometimes carried that host, splitting one provider across two buckets on the shape of the selector alone. Group by `providerId` and treat `domain` as a label, not part of the key (plus/integrations)
- Changes `broadenIssues` pages on GitLab, and documents why it takes no `sort`. It accepts no ordering — one of its pages spans several orgs at independent provider positions in a cursor bundle, so honoring an order across them needs a k-way merge with a buffer per org rather than a sort of what arrived, and `searchIssuesPage({ repos, criteria: { sort } })` is the ordered answer to the same question. But because it reads through the same repository-scoped read as `listIssuesPage`, it inherits that read's fix: its GitLab pages used to be re-sorted oldest-updated-first and now arrive most-recently-updated first. The set it drains is unchanged

## [0.5.108] - 2026-08-07

### Added

- Adds `onTargetSettled` to both pull-request sweeps (`sweepPullRequests`, `sweepClosedPullRequests`), reporting each target as it settles with its `providerId`, `domain`, `connectionId`, row `count`, `durationMs`, `queueWaitMs`, `truncated` and an `outcome` of `ok` / `fetch-failed` / `failed-provider` / `skipped`. A sweep makes one call and distributes its targets internally, so nothing per-target crossed the package boundary: a host could see that a sweep took eight seconds but not which provider spent them, and per-target counts were only derivable because a sweep accepts at most one target per provider. `outcome` is one value rather than the underlying booleans because "the whole target is unusable" and "the target returned a slice with a gap" are facts a consumer buckets differently, and `skipped` — a target that resolved to no reachable connection — is reported even though it is deliberately absent from the aggregate result, making the event the only place a consumer counting targets can see it. What is deliberately NOT in this: any ability to influence the sweep (the return value is ignored and a synchronous throw is swallowed rather than allowed to turn a fulfilled target into a rejected one), and any cost when omitted, where no reporting exists and no clock is read. One behaviour to know rather than infer: delivery does not stop when the sweep fails, because a rejection does not cancel the siblings already in flight, so their events arrive after the returned promise has rejected. See the `ProviderSweepTargetEvent` and `onTargetSettled` docs for the per-field contract (plus/integrations)

## [0.5.107] - 2026-08-07

### Changed

- Syncs cloud connections concurrently instead of one at a time, completing the pass that [0.5.105] started on reconciliation. `syncCloudIntegrations` awaited `syncCloudConnection` per provider in a serial loop, and a forced sync deletes each provider's stored session and refetches it from the cloud — so the loop cost the SUM of every provider's latency on a path that gates every provider read. Measured against a 7-connection account, the provider list settled in ~1.6 s versus ~2.3 s serial (medians of 8 interleaved cold starts), and the win grows with connection count and link latency. The fan-out needs no per-provider grouping because every shared mutable path was already serialized: `ensureProvider` is gated on `providerId`, so the two integrations a multi-host self-managed id yields share one in-flight construction; `ensureSession` is gated per integration instance; `addOrUpdateConfigured`/`removeConfigured` mutate the configured collection in a synchronous critical section behind a write queue; and secrets and `connected:` flags are keyed by integration id + domain (plus/integrations)

### Fixed

- `Integration.disconnect` now awaits the `deleteAllSessions` clear instead of leaving it floating, so a caller that awaits `disconnect()` can rely on the secrets and descriptors being gone when it resumes. Nothing but incidental scheduling slack ever made the clear land in time: the serial connection-sync loop happened to suspend on the next provider, which let the previous provider's delete finish. Syncing providers concurrently removed that slack and exposed a full-provider disconnect returning with a descriptor still stored (plus/integrations)
- `GitHubApi.searchMyPullRequestsPage` now orders by `sort:updated`, making ordering a contract the way `searchPullRequestsPage` already did. It sent no `sort:` qualifier at all, so GitHub answered in `best-match` (relevance) order — which meant any consumer that stopped short of draining every page kept an arbitrary sample rather than the N most recently updated, and the retained set could shift with GitHub's ranking with nothing changed upstream. This is the read behind both PR sweeps, so a sweep with a page budget now has a deterministic, time-bounded recency window: a consumer deriving a change signal from the sweep no longer sees phantom changes from re-ranking, and a terminal pull request cannot drop out of a bounded window and reappear later (plus/git-github)

## [0.5.106] - 2026-08-06

### Added

- Adds `IntegrationManager.searchPullRequestsPage`, a filtered pull-request search bounded by repository/organization or explicit current-user relationships. The structured criteria carry free text, an OR set of `PullRequestFilter` relationships, an OR set of states, and `includeArchived`; this expresses both `Author + Assignee + ReviewRequested` visibility and the complete `closed + merged` terminal set without relying on GitHub's mismatched `involves:@me`. `getSupportedFilters().pullRequestSearch` declares the exact relationship/state vocabularies plus text, archived, repository-scope, and organization-scope support. GitHub/GHE sanitize free text, alias every relationship × state facet into exactly one upstream request per cursor-threaded page, dedupe overlap, and order most recently updated first. The default page size is 30 because the full pull-request fragment can exceed GitHub's GraphQL resource budget at 100 on large repositories; callers can still request up to 100 explicitly. At GitHub's 1,000-result ceiling the read succeeds with a `provider-limit` omission carrying the provider's pre-ceiling `totalCount`, `limit`, and `recovery: 'none'`. Other providers declare empty/false capabilities and the facade refuses the read rather than silently ignoring criteria or scope ([#5665](https://github.com/gitkraken/vscode-gitlens/issues/5665)) (plus/integrations)

## [0.5.105] - 2026-08-04

### Changed

- Reconciles cloud connections concurrently instead of one at a time, so sign-in and every routine check-in cost roughly one connection's latency rather than the sum. Providers reconcile in parallel with each other, and within a provider each connection's token fetch and account-name lookup run together. What is deliberately NOT parallel is the writing: session persistence stays a sequential pass over the prepared results, because a storage implementation may update the shared configured-connections collection read-modify-write, and `ConfiguredIntegrationService` now serializes those writes through a queue for the same reason. Primary selection is unchanged — it is decided in that ordered pass, so which connection wins for a domain still follows the backend's order and does not depend on which request happened to resolve first (plus/integrations)

## [0.5.104] - 2026-08-04

### Added

- Adds `IntegrationService.searchIssuesPage`, a filtered issue search over a repository/org scope with no forced relationship to the current user. Until now every issue read was either bound to the user's own relationships (`searchMyIssues`, permanently `@me`) or routed through the SDK's repo-scoped read, whose over-limit recovery walk can spend up to 128 sequential requests and still return an incomplete set; this is one request per page and reads exactly what was asked for. Three parts of the contract are load-bearing: scope is mandatory (`repos`, `org`, or a user relationship — and repository IDs are refused, since a search names repositories by path and dropping them would silently search the whole org); ordering is always `sort:updated` rather than optional, because a consumer's "show the N most recent" policy at the result ceiling is only correct under a guaranteed order; and at that ceiling the read SUCCEEDS, reporting an omission with `recovery: 'none'` carrying `totalCount` and `limit`, so a consumer can say "19,240 matched, showing the 1,000 most recent" and knows not to offer a load-more that cannot deliver. Note `itemsPerPage` is per RELATIONSHIP — each is its own provider query, so an N-relationship search returns up to N × `itemsPerPage` before the url dedupe; `page.itemsPerPage` is what actually came back (plus/integrations)
- Adds `IntegrationService.countIssues`, a count-only probe reporting how many issues match each scope without fetching any of them — what a "this will fetch ~N issues" preview and a live count beside an unapplied filter chip both need. GitHub reports `issueCount` on a zero-node selection, so this transfers no issues at all (measured: 30 aliased counts are one rate-limit point). A separate method rather than a `countOnly` flag, since a flag would return a paged result whose `items`, `cursor` and `hasMore` are all meaningless. `key` is caller-owned and echoed back so a batch needs no positional matching; a duplicate key refuses the whole call rather than being deduped. `count: undefined` means the provider did not report one and is NOT zero — rendering unknown as 0 would tell the user a filter matches nothing when it may match thousands. Per-scope and per-batch isolation: a refused or failed scope drops only itself, sets `fetchFailed`, and every other count still comes back (plus/integrations)
- Adds the criteria model these two reads share — `IssueSearchCriteria`, `IssueSearchRelationship` and the `IssueSearchCapabilities` table now on `getSupportedFilters().issueSearch`. Structured rather than a provider query string, so a consumer can render filter chips and hide the ones a provider cannot express. `IssueSearchRelationship` is a superset of `IssueFilter`: it adds `any-assignee` (`assignee:*`) and `unassigned` (`no:assignee`), which are user-INDEPENDENT and so cannot be `IssueFilter` members; they partition the scope between them, so asking for both is refused rather than silently reduced to one, and "all visible issues" is the OMITTED case, not `any-assignee`. Criteria validate all-or-nothing: a dropped criterion would serve a wider result than was asked for. The capability table is always present — a provider with no filtered issue search reports empty relationships and all-false flags, so a consumer reads it uniformly and treats empty relationships as "hide the surface". Only GitHub and GitHub Enterprise declare one (plus/integrations)

### Fixed

- Fixes a control character in a search term fusing the words it separated. The sanitizer deleted control characters outright, which is right for a quote (it separates nothing) and wrong for a newline or tab: `graph\nperformance` collapsed to the single token `graphperformance`, and a search that had results silently returned none (measured against the live API: 2 results before the fusion, 0 after). Worse with the injection guard, where `crash\norg:evil` fused into `crashorg:evil` and the `:` filter then dropped it WHOLE, losing the user's real term along with the smuggled qualifier. Control characters now become a space and runs of whitespace collapse (a doubled space inside `label:"a  b"` would not match the label `a b`); quotes are still deleted outright (plus/git-github)
- Corrects the `assignee:*` scoping claim behind the GitHub issue search, which was the standing argument for refusing a multi-repo "assigned to anyone" read. GitHub does honor it across repositories — measured, the per-repo decomposition sums exactly. What actually needs a scope is the qualifier itself: unscoped, `assignee:*` matches millions. Both existing guards already refuse precisely that unscoped case, so their conditions are unchanged; only the reasoning they cite was wrong (plus/integrations)

### Changed

- Unifies the flat-page walk the account-wide `listIssuesPage` branch and `searchIssuesPage` had each implemented, including four separate correctness rules that had already drifted — a provider that stops advancing its cursor set `truncated` in one and not the other, so the same behavior was reported two ways depending on the read. Both now share `drainFlatPagesToRequestedPage`, with the one thing they genuinely differ on as a callback rather than a branch (plus/integrations)

## [0.5.103] - 2026-08-03

### Fixed

- Fixes `listOrgs`/`listProjects` reporting one truncation twice, with two verdicts that disagreed on the remedy. A hierarchy read cut short by an expired credential emitted a bare `kind: 'other'` "listing was truncated" warning AND the typed `auth` warning for the identical cause, so a consumer routing on classification lit a reconnect prompt from one and a "this provider failed to load" banner from the other — the second offering a remedy that does not exist. Nothing on the wire distinguished that generic warning from a network error, so the fix is at the producer: both reads now assess the SDK metadata first and state the truncation themselves only when the metadata reported nothing, which is the rule `assessCollectionMetadata` already applied to its own generic fallback one layer up. A truncation nothing else explained still warns, and still marks the read non-authoritative — a flattened hierarchy result has no page object to carry incompleteness, so `fetchFailed` remains the only signal that the list is short (plus/integrations)

## [0.5.102] - 2026-08-02

### Added

- Adds `ProviderWarning.omission`, present only when a read SUCCEEDED and withheld results — a provider cap, an exhausted recovery budget, a page budget, or a sub-scope left undrained. `kind` stays `'other'` for these (adding a member would silently change what `'other'` means for every existing build), so this is the field that separates "incomplete but valid" from a genuine failure without parsing `message`, which is English prose. It carries the SDK's `kind` plus `limit` / `totalCount` / `scope` where reported; `totalCount` is normalized to `number | undefined`, never `null`. Its absence proves nothing: it is never set on a failure, but also absent whenever incompleteness was reported without naming what was left out (plus/integrations)
- Adds `omission.recovery` (`'none' | 'page-budget'`), the question `kind` cannot answer: would anything actually fetch the rest? A sweep that spent its own `maxPages` with a usable cursor in hand and a provider that advertised another page without one are both `kind: 'pagination-incomplete'`, but only the first can be fetched — gate a "load more" affordance on `recovery`, never on `kind`. Required rather than optional, so an absent value can't be read as "not recoverable" when it means "this producer didn't say". Deliberately conservative: `none` means "not known to be recoverable", and every omission derived from SDK metadata reports it, because the SDK emits one shape both for a scope it merely sampled and for one whose cursor stalled (plus/integrations)

### Changed

- Every incompleteness warning the facade raises on its own terms now routes through one builder, so a read that FAILED can no longer emit a warning asserting it succeeded. A drain that was cut short leaves an unread tail like a capped one, but sets `fetchFailed` and carries no omission — a retry is the right move there, and an omission says the opposite. An omission raised while a read was still going is retracted if it later fails, in the drains and the paged reads alike (plus/integrations)

### Fixed

- Fixes a drain claiming its page budget was what stopped it when the provider had handed back no usable cursor — the budget was checked before the cursor was resolved, so raising it would have re-read the identical set. A provider that cycles its cursors (`A→B→A`) is likewise no longer walked until the budget runs out; followed cursors are now tracked as a set, matching the SDK's own `followCursors` (plus/integrations)
- Fixes a page the provider had capped being reported as merely out of page budget, which would invite a consumer to raise a budget that cannot un-cap it. A cap now outranks a budget stop whichever way it arrives — `paging.truncated` or an SDK omission — and one drain raises one incompleteness warning rather than two that disagree about the remedy (plus/integrations)

## [0.5.101] - 2026-08-02

### Added

- Adds structured detail to the warnings raised from provider collection metadata — requires `@gitkraken/provider-apis` 0.55.0. A GitHub search that hits the 1,000-result cap now warns with the figures it was given (`Search (repository acme/web) matched 1393 results, but the provider exposes at most 1000`) instead of the fixed `Some results were omitted; the read is incomplete`, and the SDK's other two omission kinds (`recovery-budget`, `pagination-incomplete`) each get their own message, scoped to the repository/project the SDK attributes them to. An omission never sets `fetchFailed`: the request succeeded, so retrying returns the same truncated set — only a structured failure means the read broke. Note 0.55.0 also RECOVERS past the cap (it partitions an over-limit multi-repo search by repository, then bisects `updated:` windows), so the common over-cap read now returns complete and raises no warning at all (plus/integrations)

### Changed

- Collapses repeated collection omissions per kind and scope, keeping the highest reported total, mirroring the SDK's own dedupe. GitHub recomputes its match total on every request, so a repository drained over several pages reports the same cap with a drifting count; without this the consumer got a near-identical warning per page that message-level dedupe could not collapse (plus/integrations)
- Truncation is now derived from one predicate, `isIncompleteCollection`, shared by the facade assessment and `getPagedResult`. Both computed it independently before, so a single metadata object could be reported as truncated by one and complete by the other (plus/integrations)

### Fixed

- Fixes a GitHub pull-request search dropping the pages it had already collected when a later page came back empty — the drain returned `[]` instead of the accumulated results (plus/git-github)
- Fixes `GitHubPullRequestLite.body` being typed as non-nullable when GitHub's schema returns `null` for it; the mapped `PullRequest.body` now degrades to `undefined` rather than carrying a `null` typed as `string` (plus/git-github)
- Fixes Trello's project-scoped issue read dropping the SDK collection metadata it had already computed, so a partial Trello search reached the facade with its truncation signal but no structured detail (plus/integrations)

## [0.5.100] - 2026-07-31

### Changed

- **Breaking (git)** — `GitGraphRowHead.worktreeId` is removed; `worktree` now carries `isDefault` instead. Consumers asking "is this branch checked out somewhere other than here?" must test `worktree != null && !worktree.isDefault` rather than reading `worktreeId`. `GitGraphRowType` is renamed to `GitGraphRowKind`, and the row field carrying it from `type` to `kind`, adopting the commit-graph engine's own vocabulary — `'commit' | 'merge' | 'stash' | 'workdir'`, replacing `'commit-node' | 'merge-node' | 'stash-node' | 'work-dir-changes'` — and drops the never-produced `merge-conflict-node` and `unsupported-rebase-warning-node` members; `GitGraphRowContexts` drops eight slots no producer wrote (`ref`, `graph`, `avatar`, `message`, `author`, `date`, `sha`, `stats`) (git)
- **Breaking (git)** — `graphSessionSnapshotVersion` is now `7`; snapshots written by earlier versions are discarded on restore, because the persisted row shape changed with `worktree.isDefault`, again with the row-kind rename, and again when the per-ref `context` slots were removed (git)
- **Breaking (git)** — `GitGraphRowHead`, `GitGraphRowRemoteHead` and `GitGraphRowTag` drop their `context?: string | object` slot. The graph no longer ships a serialized webview-item context per ref per row; consumers that read those strings must build their own from the structured fields. An `id` marks a ref as identifiable and actionable — it does NOT promise complete enrichment, since the CLI settles branch/remote/worktree lookups independently and still stamps ids (git)
- **Breaking (git)** — graph rows now OMIT `heads`/`remotes`/`tags` when empty instead of shipping empty arrays; consumers must treat all three as optional (git)

### Added

- Adds structured branch and stash state to graph rows — `GitGraphRowHead.starred` and `GitGraphRowRemoteHead.starred`, `upstream.missing` and `upstream.state { ahead, behind }` on a head's upstream, and `GitGraphRow.stashNumber` (the `{n}` of `stash@{n}`). All optional and populated only by the CLI provider; absent means the producer did not compute it, not a negative value (git)
- Adds an account-wide issue read for GitLab and exposes `includeAllAssignees` on the account-wide seam &amp;mdash; `GitHostIntegration.searchMyIssuesWithTruncationResult`/`IntegrationService.listIssuesPage` now serve GitLab (previously reported as unsupported, since GitLab's issue reads were repo-scoped only) via a new `getIssuesForCurrentUser` REST read (`GET /issues`, open issues only), and honor an `includeAllAssignees` toggle across GitHub (`assignee:@me` → `assignee:*`), GitLab (`scope=all`, no assignee), and Azure DevOps (a single unfiltered per-project drain); requires `@gitkraken/provider-apis` 0.53.0 ([#5535](https://github.com/gitkraken/vscode-gitlens/issues/5535)) (plus/integrations)
- Adds multiple simultaneous connections (multi-account) per provider integration — `ConfiguredIntegrationDescriptor` now carries a stable per-connection `id` (backend `tokenId`) plus `primary`, `type`, and `accountName`; `IntegrationService` gains `setPrimaryConnection`, `deleteConnection`, and `refreshConnections`; cloud sync fans out over every backend connection (primary + secondaries) and resolves account names with a backend → cache → provider-API precedence. Existing single-connection sessions keep working with zero secret migration ([#5430](https://github.com/gitkraken/vscode-gitlens/issues/5430)) (plus/integrations)
- Adds per-connection reads for multi-account integrations — issue/PR search and issue-tracker resource reads (`searchMyIssues`, `searchMyPullRequests`, `searchPullRequests`, `getIssuesForProject`, `getAccountForResource`, `getResourcesForUser`, `getProjectsForResources`) accept an optional `connectionId` that reads with that specific connection's token instead of the provider's primary (mirrors the `gk` CLI's `--connection`); omitting it preserves the existing primary behavior ([#5430](https://github.com/gitkraken/vscode-gitlens/issues/5430)) (plus/integrations)
- Adds a lightweight, token-scoped entry point `createTokenScopedGitHostIntegration` at `plus/integrations/lite.js` — fetches `RepositoryMetadata` and `DefaultBranch` for GitHub, GitLab, Bitbucket, and Azure DevOps from just an access token + a `fetch`, without constructing an `IntegrationServiceContext` or running any session/OAuth lifecycle (plus/integrations)
- Adds `getRepositoryMetadata` and `getDefaultBranch` to the Bitbucket and Azure DevOps API clients (plus/integrations)
- Adds a neutral pagination + warning result model to the public API — `ProviderResult`, `ProviderPagedResult`, `ProviderSweepResult`, `ProviderBroadenResult`, `ProviderPageInfo`, `ProviderWarning`, and the repository-resolution types (`RepositoryResolution`, `RepositoryIdentity`, `ResolveRepositoryResult`) — carrying no `@gitkraken/provider-apis` types so consumers depend only on `@gitkraken/core-gitlens`. Git-host read cores now recover thrown errors into a result wrapper (`getMyIssuesForReposResult`/`getMyPullRequestsForReposResult`/`getOrganizationsForUserResult`/`getRepositoriesForOrgResult`) so callers can surface per-provider warnings instead of silently getting `undefined` ([#5438](https://github.com/gitkraken/vscode-gitlens/issues/5438)) (plus/integrations)
- Adds generic discovery + page-oriented reads on `IntegrationService` — `listOrgs`, `listProjects`, `listRepos`, `listPullRequestsPage`, and `listIssuesPage` return the neutral paginated/warning wrapper, translate a 1-based `page` to the provider's opaque cursor (surfacing a raw `cursor` only for cursor-only hosts), and capture per-provider read failures as `ProviderWarning`s instead of throwing ([#5438](https://github.com/gitkraken/vscode-gitlens/issues/5438)) (plus/integrations)
- Adds `IntegrationService.sweepPullRequests` (all-pages drain across providers, with `truncated`/`fetchFailed` signals) plus a `sweepClosedPullRequests` convenience (closed + merged), and `broadenIssues` (per-org issue fan-out that isolates a failing org into a warning and reports `broadenedProviderIds` + `fanOutCount`); adds an `includeAllAssignees` option that broadens issue reads past assigned-to-me and a `forceSync` option that forces a session refresh before a primary-connection read ([#5438](https://github.com/gitkraken/vscode-gitlens/issues/5438)) (plus/integrations)
- Adds per-provider `targets` to pull-request sweeps so multi-provider reads can select each provider's `connectionId` independently and supply a fallback `domain` for self-managed hosts backed by external/manual authentication; paged pull-request reads accept the same self-managed domain fallback (plus/integrations)
- Adds `IntegrationService.resolveRepository`, which resolves a remote URL to its provider repository identity across every git host (`getRepoInfo` is now implemented for GitHub/GitHub Enterprise/GitLab self-hosted/Bitbucket Cloud, alongside the existing GitLab/Bitbucket Server/Azure); it returns a neutral resolution status (`resolved`/`not-found`/`unauthorized`/`unsupported-provider`/`invalid-remote-url`/`host-mismatch`/`undetermined`) and never throws ([#5438](https://github.com/gitkraken/vscode-gitlens/issues/5438)) (plus/integrations)
- Adds Trello as a real issue integration — a `TrelloIntegration` (boards as resources/projects, board issues mapped to the shared issue shape), the Trello provider-API client wiring, cloud auth via the shared provider (the app key from the token exchange is carried on the session), the `gl-provider-trello` glyph, and Trello in the supported cloud-integration descriptors/lists ([#5438](https://github.com/gitkraken/vscode-gitlens/issues/5438)) (plus/integrations)

### Fixed

- Fixes aggregate GitHub pull-request sweeps timing out on large closed histories by using the lightweight list
  shape (while retaining body and branch refs), and replaces upstream HTML error pages with bounded,
  status-bearing provider warnings (plus/integrations, plus/git-github)
- Adds `incompleteProviderIds` to provider sweep results so consumers can distinguish a wholly failed provider
  from a provider whose returned slice has a mid-read gap or truncation (plus/integrations)
- Fixes account-wide pull-request relationship filtering so every supported provider returns the exact requested
  OR union, with per-target sweep overrides and resumable composite cursors where needed; filtered Bitbucket Data
  Center reads now fail closed if the current account cannot be identified (plus/integrations)
- Fixes provider issue mapping violating its public string-id contract when an upstream issue number is numeric,
  which could crash consumers while broadening issue lists (plus/integrations)
- Fixes incomplete provider reads being reported inconsistently across hosts: GitLab relationship fan-out now
  preserves successful slices when another slice fails, Azure issue deduplication is scoped by organization and
  project, self-managed broaden cursors include the provider domain, page-only repository reads advance opaque
  cursors, and SDK truncation/error metadata survives normalization (plus/integrations)
- Fixes the provider fetch adapter discarding non-success response bodies, which prevented throttled `403`
  responses and partial collection failures from retaining their structured warning kind; issue mapping now also
  preserves repository identity and provider issue type consistently across both public mappers (plus/integrations)
- Fixes bundled source maps pointing at nonexistent `dist/src/*` paths when emitted files were nested more than
  one directory deep; the bundle now rewrites every source depth to the shipped `src/*` tree and fails if a target
  source is absent (core)
- Fixes `resolveRepository` reporting every Azure DevOps Server remote as unsupported even though
  `provider-apis` supports project-scoped repository lookup with a self-managed `baseUrl`; server resolution
  now uses the same Azure route as cloud and preserves the configured host/protocol (plus/integrations)
- Fixes public integration connection management hiding an authoritative refresh failure and accepting a
  `connectionId` owned by another provider for primary/delete mutations; foreground refresh now rejects while
  preserving the last known configuration, and mutations validate provider ownership before reaching the token
  backend (plus/integrations)
- Fixes provider model serialization dropping public fields across IPC/deep-link boundaries: pull requests now
  preserve `number` and `authoredByMe`, and issues preserve `issueType` (git)
- Fixes Bitbucket Data Center reporting issue reads differently from every other host without an issue tracker &mdash; it left `GitHostIntegration.supportsIssues` at its default `true` while registering no issue client, so `listIssuesPage` surfaced the SDK-internal `does not support function: getIssuesForReposFn` as an opaque `kind: 'other'` warning (instead of the `Issues are not supported by …` warning Bitbucket Cloud gives for the same missing capability) and `broadenIssues` drained every repository of an org before failing that way. Both now report the capability as unsupported up front, matching the provider metadata, which already declared no issue filters for it (plus/integrations)
- Fixes `ProviderBroadenOrg` being unreachable for consumers &mdash; `broadenIssues`' `orgs` argument had no nameable type on the public facade (`manager.js` is not a published subpath), forcing a consumer to re-declare the shape and drift from it; it is now re-exported from `plus/integrations/index.js` alongside the other option types (plus/integrations)
- Fixes the ProviderBackend abstraction dropping provider-native pull request/issue fields needed by Kepler (`number`, `authoredByMe`, issue type, repository, and labels), and fixes account-wide numbered-page reads so they advance opaque cursors without losing warnings or collection metadata from earlier pages (git, plus/integrations)
- Fixes `IntegrationService.resolveRepository` misclassifying a nonexistent GitHub/GitLab repository as a generic `error` instead of `not-found` &mdash; those providers' `getRepo` clients are GraphQL, so a missing repo returns HTTP 200 with a null node and the SDK throws an error with no `response.status` (a `GraphQLErrors` for GitHub, a bare `Error` for GitLab) that `ProvidersApi.handleProviderError`'s status-based mapping never recognized. `ProvidersApi.getRepo` now detects the SDK's not-found shapes (GitHub's `NOT_FOUND`-typed GraphQL error, GitLab's `Repository … not found` message) and rethrows them as `RequestNotFoundError` so the resolution reports `not-found` ([#5559](https://github.com/gitkraken/vscode-gitlens/issues/5559)) (plus/integrations)
- Fixes a single failed `ProvidersApi` load permanently disabling every provider-API read &mdash; `IntegrationService` cached the rejected promise, so one failure (a module-resolution error, a transient construction failure) turned all subsequent reads into instant empty results with warnings until the service was recreated; the failed attempt is now discarded so the next caller retries (plus/integrations)
- Fixes `providerOnConnect` rejections escaping as process-level unhandled rejections &mdash; the post-connect hook is fired detached in a microtask with no caller left to catch it, so any provider hiccup during a connection refresh surfaced as an unhandled rejection in the host; it is now caught and logged as a warning (plus/integrations)
- Fixes GitLab self-hosted repo-scoped reads (issues and pull requests) 404ing &mdash; `getSelfManagedApiBaseUrl` was producing a URL with a redundant `/api` segment, which then caused the provider SDK to double-append its own path; it now correctly strips these segments so the final request URL is correct ([#5526](https://github.com/gitkraken/vscode-gitlens/issues/5526)) (plus/integrations)

### Changed

- Adds a consumer-specific `IntegrationManagerContext` whose cache is optional, exports the shared domain
  normalizer from the integrations facade, and removes internal authentication/configuration services from
  the custom-auth hook contract; expands the consumer guide with the exact warning and self-managed Azure
  semantics (plus/integrations, core)
- Separates repo-scoped and account-wide pull-request filter capabilities: repo-scoped filters remain provider
  query constraints, while account-wide filters describe exact independently selectable relationship unions;
  Bitbucket's expensive reviewer expansion remains available through `includeReviewRequested`, and the
  integration consumer guide and parity record now ship in the package tarball under `docs/`
  (plus/integrations, core)
- Normalizes the pull-request and repository item types on the ProviderBackend surface so consumers no longer depend on `@gitkraken/provider-apis` types (matching how issues already surface `IssueShape`): `IntegrationService.listPullRequestsPage`/`sweepPullRequests`/`sweepClosedPullRequests` now return the GitLens-owned `PullRequestShape` and `listRepos` returns the new GitLens-owned `ProviderRepositoryShape`; the raw provider-apis PR/repo/account/issue types are no longer re-exported from the `@gitlens/integrations` facade ([#5533](https://github.com/gitkraken/vscode-gitlens/issues/5533)) (plus/integrations)
- Decouples the `GitLabApi`, `BitbucketApi`, and `AzureDevOpsApi` clients from `IntegrationServiceContext`, taking a narrow `ProviderApiConfig` instead (mirroring `GitHubApiConfig`); the manager wires them via new `createGitLabApi`/`createBitbucketApi`/`createAzureDevOpsApi` factories (plus/integrations)

## [0.4.0] - 2026-06-30

### Added

- Adds the `@gitlens/integrations` package to the bundle under `plus/integrations/*` — rich Git host & issue-tracker integration primitives (GitHub, GitLab, Bitbucket, Bitbucket Server, Azure) plus `authentication`, `models`, `providers`, and `utils` subpaths (plus/integrations)

## [0.3.1] - 2026-06-19

### Fixed

- Fixes `push`, `fetch`, `pull`, `reset`, `checkout`, and `restore` resolving as success when the git command actually failed with output matching a `GitWarnings` pattern (e.g. a non-fast-forward `tipBehind` push rejection, an unreachable remote, or an invalid ref/revision) — the rejection was swallowed by the default handler and the typed-error mapping was unreachable; these now reject with the correct error (`PushError`/`FetchError`/`PullError`/`ResetError`/`CheckoutError`) (git-cli)

## [0.3.0] - 2026-05-27

### Added

- Adds the `@gitlens/ipc` package to the bundle under `ipc/*` — shared IPC service consolidating CLI and agent IPC (ipc)
- Adds the `@gitlens/agents` package to the bundle under `plus/agents/*` (plus/agents)

## [0.2.0] - 2026-05-01

### Added

- Adds sub-provider methods: `commit`, `getParsedDiff`, `createStash`, `stageAll`, `unstageAll`, `validateRepo`; SHA + index-restore on `applyStash`; `untracked` option on existence and diff queries (git, plus/git-github)
- Adds a `'lastFetched'` change type, `onCurrentBranchAgentActivity`, `BranchMetadata.agentLastActivityAt`, and `branch.<name>.gk-agent-last-activity` config (git)
- Adds `LruMap`, `compareByVersion`/`compareByVersionDescending`, and a `quiet` option on `exec` (utils)
- Adds `AbortSignal` cancellation in the git-cli command queue and signing-error handling — `classifySigningError`, `SigningError`, `hooks.commits.onSigningFailed`, `source?` — on `commit`/`merge`/`pull`/`rebase`/`revert`/`cherryPick` (git, git-cli)

### Changed

- `merge`/`rebase`/`cherryPick`/`revert` return structured results with affected files; diff queries parse `--numstat` + `--summary` via `parseDiffNumStatAndSummary` (git)
- Improves caching: tiered TTLs (~5 min SHAs / ~60 s refs), lazy stash parent-timestamp cache, tiered branch-overview cache, parallel merge-base / contributor fetches, soft-invalidation + aggregate `AbortSignal` in `PromiseCache` (git, git-cli, utils, plus/git-github)
- Coalesces working-tree change events on `Repository`; expands graph reachability to local + remote branches + tags (git)
- Tightens filtering: stash reachability via git's branch metadata, untracked excluded from non-HEAD diffs, merge-base skipped when local matches upstream SHA (git-cli)

### Fixed

- Fixes corrupted output in async `Formatter` calls (utils)

## [0.1.0]

### Added

- Initial release. Bundles `@gitlens/utils`, `@gitlens/git`, `@gitlens/git-cli`, `@gitlens/ai`, and `@gitlens/git-github` into a single core npm package with subpath exports.

[unreleased]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.124.0...core
[0.124.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.123.0..releases/core/v0.124.0
[0.123.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.122.0..releases/core/v0.123.0
[0.122.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.121.0..releases/core/v0.122.0
[0.121.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.120.0..releases/core/v0.121.0
[0.120.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.119.0..releases/core/v0.120.0
[0.119.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.118.1..releases/core/v0.119.0
[0.118.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.118.0..releases/core/v0.118.1
[0.118.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.117.0..releases/core/v0.118.0
[0.117.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.116.0..releases/core/v0.117.0
[0.116.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.115.0..releases/core/v0.116.0
[0.115.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.114.0..releases/core/v0.115.0
[0.114.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.113.0..releases/core/v0.114.0
[0.113.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.112.0..releases/core/v0.113.0
[0.112.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.111.0..releases/core/v0.112.0
[0.111.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.110.0..releases/core/v0.111.0
[0.110.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.109.0..releases/core/v0.110.0
[0.109.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.108.0..releases/core/v0.109.0
[0.108.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.107.0..releases/core/v0.108.0
[0.107.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.106.0..releases/core/v0.107.0
[0.106.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.105.0..releases/core/v0.106.0
[0.105.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.104.1..releases/core/v0.105.0
[0.104.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.104.0..releases/core/v0.104.1
[0.104.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.103.0..releases/core/v0.104.0
[0.103.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.102.0..releases/core/v0.103.0
[0.102.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.101.0..releases/core/v0.102.0
[0.101.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.100.0..releases/core/v0.101.0
[0.100.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.99.0..releases/core/v0.100.0
[0.99.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.98.0..releases/core/v0.99.0
[0.98.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.97.0..releases/core/v0.98.0
[0.97.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.96.0..releases/core/v0.97.0
[0.96.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.95.0..releases/core/v0.96.0
[0.95.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.94.0..releases/core/v0.95.0
[0.94.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.93.0..releases/core/v0.94.0
[0.93.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.92.0..releases/core/v0.93.0
[0.92.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.91.0..releases/core/v0.92.0
[0.91.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.90.0..releases/core/v0.91.0
[0.90.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.89.0..releases/core/v0.90.0
[0.89.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.88.0..releases/core/v0.89.0
[0.88.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.87.0..releases/core/v0.88.0
[0.87.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.86.0..releases/core/v0.87.0
[0.86.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.85.0..releases/core/v0.86.0
[0.85.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.84.1..releases/core/v0.85.0
[0.84.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.84.0..releases/core/v0.84.1
[0.84.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.83.2..releases/core/v0.84.0
[0.83.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.83.1..releases/core/v0.83.2
[0.83.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.83.0..releases/core/v0.83.1
[0.83.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.82.0..releases/core/v0.83.0
[0.82.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.81.3..releases/core/v0.82.0
[0.81.3]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.81.2..releases/core/v0.81.3
[0.81.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.81.1..releases/core/v0.81.2
[0.81.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.81.0..releases/core/v0.81.1
[0.81.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.80.0..releases/core/v0.81.0
[0.80.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.79.0...releases/core/v0.80.0
[0.79.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.78.0...releases/core/v0.79.0
[0.78.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.77.0...releases/core/v0.78.0
[0.77.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.76.0...releases/core/v0.77.0
[0.76.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.75.0...releases/core/v0.76.0
[0.75.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.74.2...releases/core/v0.75.0
[0.74.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.74.1...releases/core/v0.74.2
[0.74.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.74.0...releases/core/v0.74.1
[0.74.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.73.0..releases/core/v0.74.0
[0.73.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.72.0..releases/core/v0.73.0
[0.72.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.71.0..releases/core/v0.72.0
[0.71.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.8..releases/core/v0.71.0
[0.70.8]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.7..releases/core/v0.70.8
[0.70.7]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.6..releases/core/v0.70.7
[0.70.6]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.5..releases/core/v0.70.6
[0.70.5]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.4..releases/core/v0.70.5
[0.70.4]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.3..releases/core/v0.70.4
[0.70.3]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.2..releases/core/v0.70.3
[0.70.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.1..releases/core/v0.70.2
[0.70.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.70.0..releases/core/v0.70.1
[0.70.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.69.0..releases/core/v0.70.0
[0.69.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.68.0..releases/core/v0.69.0
[0.68.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.67.0..releases/core/v0.68.0
[0.67.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.66.0..releases/core/v0.67.0
[0.66.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.65.0..releases/core/v0.66.0
[0.65.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.64.1..releases/core/v0.65.0
[0.64.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.64.0..releases/core/v0.64.1
[0.64.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.63.0..releases/core/v0.64.0
[0.63.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.62.0..releases/core/v0.63.0
[0.62.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.61.1..releases/core/v0.62.0
[0.61.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.61.0..releases/core/v0.61.1
[0.61.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.60.1..releases/core/v0.61.0
[0.60.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.60.0..releases/core/v0.60.1
[0.60.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.59.0..releases/core/v0.60.0
[0.59.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.58.0..releases/core/v0.59.0
[0.58.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.57.0...gitkraken:releases/core/v0.58.0
[0.57.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.56.1...gitkraken:releases/core/v0.57.0
[0.56.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.56.0...gitkraken:releases/core/v0.56.1
[0.56.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.55.0...gitkraken:releases/core/v0.56.0
[0.55.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.54.0...gitkraken:releases/core/v0.55.0
[0.54.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.53.0...gitkraken:releases/core/v0.54.0
[0.53.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.52.0...gitkraken:releases/core/v0.53.0
[0.52.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.51.1...gitkraken:releases/core/v0.52.0
[0.51.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.51.0...gitkraken:releases/core/v0.51.1
[0.51.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.50.0...gitkraken:releases/core/v0.51.0
[0.50.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.49.0...gitkraken:releases/core/v0.50.0
[0.49.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.48.0...gitkraken:releases/core/v0.49.0
[0.48.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.47.1...gitkraken:releases/core/v0.48.0
[0.47.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.47.0...gitkraken:releases/core/v0.47.1
[0.47.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.46.0...gitkraken:releases/core/v0.47.0
[0.46.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.45.0...gitkraken:releases/core/v0.46.0
[0.45.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.44.0...gitkraken:releases/core/v0.45.0
[0.44.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.43.0...gitkraken:releases/core/v0.44.0
[0.43.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.41.0...gitkraken:releases/core/v0.43.0
[0.41.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.40.0...gitkraken:releases/core/v0.41.0
[0.40.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.39.0...gitkraken:releases/core/v0.40.0
[0.39.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.38.4...gitkraken:releases/core/v0.39.0
[0.38.4]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.38.3...gitkraken:releases/core/v0.38.4
[0.38.3]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.38.2...gitkraken:releases/core/v0.38.3
[0.38.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.38.1...gitkraken:releases/core/v0.38.2
[0.38.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.38.0...gitkraken:releases/core/v0.38.1
[0.38.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.37.1...gitkraken:releases/core/v0.38.0
[0.37.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.37.0...gitkraken:releases/core/v0.37.1
[0.37.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.36.0...gitkraken:releases/core/v0.37.0
[0.36.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.35.0...gitkraken:releases/core/v0.36.0
[0.35.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.34.0...gitkraken:releases/core/v0.35.0
[0.34.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.33.0...gitkraken:releases/core/v0.34.0
[0.33.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.32.0...gitkraken:releases/core/v0.33.0
[0.32.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.31.0...gitkraken:releases/core/v0.32.0
[0.31.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.30.0...gitkraken:releases/core/v0.31.0
[0.30.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.29.0...gitkraken:releases/core/v0.30.0
[0.29.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.28.0...gitkraken:releases/core/v0.29.0
[0.28.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.27.0...gitkraken:releases/core/v0.28.0
[0.27.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.26.0...gitkraken:releases/core/v0.27.0
[0.26.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.25.0...gitkraken:releases/core/v0.26.0
[0.25.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.24.0...gitkraken:releases/core/v0.25.0
[0.24.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.23.0...gitkraken:releases/core/v0.24.0
[0.23.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.22.1...gitkraken:releases/core/v0.23.0
[0.22.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.22.0...gitkraken:releases/core/v0.22.1
[0.22.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.21.0...gitkraken:releases/core/v0.22.0
[0.21.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.20.2...gitkraken:releases/core/v0.21.0
[0.20.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.20.1...gitkraken:releases/core/v0.20.2
[0.20.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.20.0...gitkraken:releases/core/v0.20.1
[0.20.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.19.0...gitkraken:releases/core/v0.20.0
[0.19.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.18.0...gitkraken:releases/core/v0.19.0
[0.18.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.17.0...gitkraken:releases/core/v0.18.0
[0.17.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.16.5...gitkraken:releases/core/v0.17.0
[0.16.5]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.16.4...gitkraken:releases/core/v0.16.5
[0.16.4]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.16.3...gitkraken:releases/core/v0.16.4
[0.16.3]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.16.2...gitkraken:releases/core/v0.16.3
[0.16.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.16.1...gitkraken:releases/core/v0.16.2
[0.16.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.16.0...gitkraken:releases/core/v0.16.1
[0.16.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.15.7...gitkraken:releases/core/v0.16.0
[0.15.7]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.15.6...gitkraken:releases/core/v0.15.7
[0.15.6]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.15.5...gitkraken:releases/core/v0.15.6
[0.15.5]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.15.4...gitkraken:releases/core/v0.15.5
[0.15.4]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.15.3...gitkraken:releases/core/v0.15.4
[0.15.3]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.15.2...gitkraken:releases/core/v0.15.3
[0.15.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.15.1...gitkraken:releases/core/v0.15.2
[0.15.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.15.0...gitkraken:releases/core/v0.15.1
[0.15.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.14.0...gitkraken:releases/core/v0.15.0
[0.14.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.13.0...gitkraken:releases/core/v0.14.0
[0.13.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.12.0...gitkraken:releases/core/v0.13.0
[0.12.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.11.1...gitkraken:releases/core/v0.12.0
[0.11.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.11.0...gitkraken:releases/core/v0.11.1
[0.11.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.10.7...gitkraken:releases/core/v0.11.0
[0.10.7]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.10.6...gitkraken:releases/core/v0.10.7
[0.10.6]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.10.5...gitkraken:releases/core/v0.10.6
[0.10.5]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.10.4...gitkraken:releases/core/v0.10.5
[0.10.4]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.10.3...gitkraken:releases/core/v0.10.4
[0.10.3]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.10.2...gitkraken:releases/core/v0.10.3
[0.10.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.10.1...gitkraken:releases/core/v0.10.2
[0.10.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.10.0...gitkraken:releases/core/v0.10.1
[0.10.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.9...gitkraken:releases/core/v0.10.0
[0.9.9]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.8...gitkraken:releases/core/v0.9.9
[0.9.8]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.7...gitkraken:releases/core/v0.9.8
[0.9.7]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.6...gitkraken:releases/core/v0.9.7
[0.9.6]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.5...gitkraken:releases/core/v0.9.6
[0.9.5]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.4...gitkraken:releases/core/v0.9.5
[0.9.4]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.3...gitkraken:releases/core/v0.9.4
[0.9.3]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.2...gitkraken:releases/core/v0.9.3
[0.9.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.1...gitkraken:releases/core/v0.9.2
[0.9.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.9.0...gitkraken:releases/core/v0.9.1
[0.9.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.8.0...gitkraken:releases/core/v0.9.0
[0.8.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.7.2...gitkraken:releases/core/v0.8.0
[0.7.2]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.7.1...gitkraken:releases/core/v0.7.2
[0.7.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.7.0...gitkraken:releases/core/v0.7.1
[0.7.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.6.0...gitkraken:releases/core/v0.7.0
[0.6.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.116...gitkraken:releases/core/v0.6.0
[0.5.116]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.115...gitkraken:releases/core/v0.5.116
[0.5.115]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.114...gitkraken:releases/core/v0.5.115
[0.5.114]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.113...gitkraken:releases/core/v0.5.114
[0.5.113]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.111...gitkraken:releases/core/v0.5.113
[0.5.111]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.110...gitkraken:releases/core/v0.5.111
[0.5.110]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.109...gitkraken:releases/core/v0.5.110
[0.5.109]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.108...gitkraken:releases/core/v0.5.109
[0.5.108]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.107...gitkraken:releases/core/v0.5.108
[0.5.107]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.106...gitkraken:releases/core/v0.5.107
[0.5.106]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.105...gitkraken:releases/core/v0.5.106
[0.5.105]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.104...gitkraken:releases/core/v0.5.105
[0.5.104]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.103...gitkraken:releases/core/v0.5.104
[0.5.103]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.102...gitkraken:releases/core/v0.5.103
[0.5.102]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.101...gitkraken:releases/core/v0.5.102
[0.5.101]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.100...gitkraken:releases/core/v0.5.101
[0.5.100]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.5.0...gitkraken:releases/core/v0.5.100
[0.4.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.3.1...gitkraken:releases/core/v0.4.0
[0.3.1]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.3.0...gitkraken:releases/core/v0.3.1
[0.3.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.2.0...gitkraken:releases/core/v0.3.0
[0.2.0]: https://github.com/gitkraken/vscode-gitlens/compare/releases/core/v0.1.0...gitkraken:releases/core/v0.2.0
[0.1.0]: https://github.com/gitkraken/vscode-gitlens/releases/tag/releases/core/v0.1.0
