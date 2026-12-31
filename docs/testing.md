# Testing Guide

How to run, debug, and interpret tests in the GitLens codebase. For test creation templates, use `/add-test`.

## Testing Structure

**Unit Tests**

- Tests co-located with source files in `__tests__/` directories
- Pattern: `src/path/to/__tests__/file.test.ts`
- VS Code extension tests use `@vscode/test-cli`
- Unit tests are built as part of the main build, but can be built directly: `pnpm run build:tests`

**End-to-End (E2E) Tests**

- E2E tests use Playwright in `tests/e2e/`
  - Fixture setup and utilities in `tests/e2e/fixtures/`
  - Page objects in `tests/e2e/pageObjects/`
  - Test specs in `tests/e2e/specs/`
- E2E tests are built as part of the main build, but can be built directly: `pnpm run bundle:e2e`

## Running Tests (for AI Assistants without VS Code API access)

If you don't have access to VS Code's built-in `runTests` tool (e.g., Claude Code, Augment, or terminal-based AI tools), use the following commands and patterns:

**Unit Tests**

```bash
# Run all unit tests
pnpm run test

# Build the `src/` tests first: the commands below run the compiled files from `out/tests`
pnpm run build:tests

# Run `src/` tests matching a pattern
pnpm exec vscode-test --grep "pattern"

# Run specific `src/` test file(s) - compiled paths, no glob patterns
pnpm exec vscode-test --run out/tests/agents/__tests__/agentService.test.js
```

**E2E Tests (Playwright)**

```bash
# Run all E2E tests
pnpm run test:e2e
```

To pass any Playwright **option** (`--grep`, `--headed`, `--project`, `--workers`, …), invoke Playwright
directly via `pnpm exec` rather than `pnpm run test:e2e -- <option>`: pnpm forwards the literal `--` to
Playwright, which then treats everything after it as positional (file) filters, so the option is silently
ignored (this is why CI calls `pnpm exec playwright` too).

```bash
# Run a specific test file
pnpm exec playwright test -c tests/e2e/playwright.config.ts tests/e2e/specs/quickWizard.test.ts

# Run tests matching a pattern
pnpm exec playwright test -c tests/e2e/playwright.config.ts --grep "wizard"

# Run in headed mode (useful for debugging)
pnpm exec playwright test -c tests/e2e/playwright.config.ts --headed

# Run against a specific editor (one Playwright project per editor; see tests/e2e/editors.ts).
# VS Code is the default; a fork project only registers when its binary path env var is set.
pnpm exec playwright test -c tests/e2e/playwright.config.ts --project=vscode
WINDSURF_E2E_PATH=/path/to/windsurf pnpm exec playwright test -c tests/e2e/playwright.config.ts --project=windsurf
```

Editors that lack the UI surface a given spec needs (e.g. some forks) can opt that spec out with the
`@no-fork` tag — fork projects run with `grepInvert: /@no-fork/`, while `vscode` runs everything:

```ts
// @no-fork: <editor> lacks a stable point to drive this flow
test('...', { tag: '@no-fork' }, async ({ vscode }) => {
	/* ... */
});
```

Only tag genuine editor incompatibilities (missing UI), never functional failures — those get fixed.

Browser performance specs use the `@performance` tag and are excluded from ordinary E2E runs. Run them
deliberately with `--grep @performance`; the graph benchmark script supplies that grep automatically.
Selecting `graphPerformance.test.ts` by file path instead (IDE runner, `--ui`, the HTML report) also
opts in, as does setting `GITLENS_E2E_PERFORMANCE=1` — otherwise `grepInvert: /@performance/` stays in
force and those paths silently report "No tests found".

```bash
# Capture and aggregate five browser repetitions into out/perf/commit-graph-browser-summary.json
pnpm run benchmark:graph:browser

# Capture an engine report, then compare two reports collected on the same machine/runtime
pnpm run benchmark commit-graph-engine -- --json out/perf/commit-graph-engine.candidate.json
pnpm run benchmark:graph:engine:compare \
    --baseline out/perf/commit-graph-engine.baseline.json \
    --candidate out/perf/commit-graph-engine.candidate.json
```

The browser summary is a comparison-ready CI artifact, not an absolute cross-machine budget. Its current
five-run open-to-visible measurement is too noisy for a defensible 3% gate, so compare candidate and baseline
runs from the same controlled runner; do not pin a local workstation result as a universal threshold.

### Shared VS Code instances and `serial` mode

Each Playwright worker (4 in CI, 8 locally) launches one editor in the worker-scoped `vscode` fixture
(`tests/e2e/baseTest.ts`) and keeps it for every test that worker runs; its profile and extensions folder are
created at launch and deleted at teardown, and the `setup` repository is created at launch. Which tests share an
instance follows from `fullyParallel: true` in the config and from the worker fixtures a test resolves:

- **Across files.** Tests with the same worker fixtures can run on the same worker, so one instance can serve
  several files. Plain `test` from `baseTest.ts` (default `vscodeOptions`, which open the GitLens checkout itself)
  is one such set, `mcpTest` from `fixtures/mcp.ts` is another. A spec that overrides `vscodeOptions` through
  `base.extend` gets its own worker, so its instance serves only that file (or that describe, when a file has
  several).
- **Within a file.** Without `test.describe.configure`, each test is scheduled on its own: it may run on another
  worker, launching another editor, and in any order. `mode: 'default'` or `mode: 'serial'` turns the file or
  describe into one group that runs in order on one worker.
- **After a failure** Playwright replaces the worker, so the next test and any retry get a fresh editor and a
  freshly created `setup` repository.

A shared instance carries open editors and views, settings changed at runtime, the workspace repository's git
state, GitLens' host state (a graph's worktree scope survives `resetUI()`, see `graphScopingReload.test.ts`) and,
for `mcpTest`, the GK CLI install and IPC discovery. `resetUI()` only closes editors, notifications, the panel and
the sidebars; restore anything else a test changes in its own `afterEach`.

Pick the mode by what the tests need from each other:

- `mode: 'serial'` when a test depends on what an earlier one did or left: an ordered journey, or a premise the
  first test proves (`graphScopingReload.test.ts`, `mcpCliChannel.test.ts`). Signed-in specs are serial too, with
  `retries: 0` (see below). A failure skips the rest of the group (listed as not run in the CI summary) and a
  retry reruns the whole group.
- `mode: 'default'` for independent tests that should still run in order on one instance (`cloudPatches.test.ts`,
  `subscriptionGates.test.ts`). A failure skips nothing and each test retries on its own, so prefer it to `serial`
  whenever the tests don't depend on each other.
- No mode only for tests that need nothing from each other and can afford an editor launch each.
- Never set `serial` at file level over describes with different worker fixtures: a retry runs the whole group in
  one worker, which Playwright rejects with "inconsistent test.use() options", so retries never run (#6248).
  Configure each describe instead, as `graphPin.test.ts` does.

### Page objects and webview frames

Shared timeouts (`MaxTimeout`, `DefaultTimeout`, `ShortTimeout`) live in `tests/e2e/timeouts.ts`, and every file
imports them from there. Page objects, and any other module `baseTest.ts` imports, never import `baseTest.ts` and take
`expect` from `@playwright/test`: `baseTest.ts` constructs `GitLensPage`, so importing it back makes an import cycle.

A GitLens webview area (the Commit Graph first) gets a page object under `tests/e2e/pageObjects/gitlens/` that
extends `GitLensWebviewArea` and is held by `GitLensPage` (`vscode.gitlens.graph`). The area resolves its own frame
through `getGitLensWebview` on every call and never caches it: the returned frame is bound to its iframe's position
among the GitLens webviews, which shifts as GitLens webviews open and close. Area methods call `frame()`, which
throws when the webview is not found; `findFrame()` returns `null` instead, for checks that the webview is absent.

### Extension bundle load check

`pnpm run check:bundles` loads the built desktop and web bundles with a stand-in `vscode`, and fails if either throws
before `activate` is reached. The Playwright E2E tests only run on desktop, so this is the only check on every PR that
evaluates the web bundle. CI runs it after `bundle:stats`; run it yourself after `pnpm run bundle` when you change
`src/extension.ts`, `src/container.ts`, `src/env/` or what they import. It doesn't activate the extension — the web
smoke test below does.

### Web smoke test (VS Code for the Web)

`pnpm run test:web` (`tests/web/run.mjs`) serves VS Code for the Web (stable) through `@vscode/test-web` with the
built web bundle and opens it in headless Chromium. Inside the webworker extension host, `tests/web/smoke.web.cjs`
activates GitLens, checks that enough `gitlens.*` commands and a list of key ones are registered, and opens the
Settings and Welcome webviews. GitLens commands resolve before their handlers finish, so the test waits for each
webview tab. Then the runner checks from the page that both webview apps rendered. The workspace is the local
`tests/web/fixture` folder, which has no git provider, so repository features are out of reach; use `pnpm run web`
for those. Build first (`pnpm run bundle`, or at least the webworker extension plus the `settings` and `welcome`
webviews). The first run downloads VS Code for the Web into `.vscode-test-web`. Chromium comes from
`pnpm exec playwright install chromium-headless-shell`. Each run writes `out/web-smoke/`: `summary.txt`,
`summary.json`, `console.log` (extension host and browser console), plus `failure.png` when it fails. CI runs it only
with a dispatched or nightly E2E run (`e2e-web` job), not on PRs, and uploads that folder when the job fails. When a
change removes web commands, lower `minRegisteredCommands` in the test.

### Graph bundle budget

Production bundle bytes are independently enforced against `scripts/performance/graph-bundle-baseline.json`
(`pnpm run benchmark:graph:bundle:check`). **CI runs this after `bundle:stats`; `pnpm run build` and
`pnpm run check` do not**, so a branch that is locally clean can still fail CI here. Run
`pnpm run benchmark:graph:bundle` (bundles, then checks) before pushing any change under
`src/webviews/apps/` or `packages/components`. Four metrics carry a standing growth allowance above their
pinned baseline rather than a zero-growth ceiling: the `entrypoint` total gets 12 KiB for host-neutral
extension seams, `shared.js` gets 4 KiB so unrelated shared-code changes don't trip the graph check,
`shared.css` (the design tokens every webview links) gets 1 KiB, and `graph.css` carries a one-off
allowance documented in the baseline's `budgetRationale`. When a bundle byte budget rejects an
expected, reviewed growth, re-pin the baseline with
`pnpm run benchmark:graph:bundle:update`, which rebuilds the production webviews bundle, re-measures,
and rewrites `baselineBytes`, `maximumBytes` (deriving each metric's new maximum as baseline + its
current allowance, so all four survive the update), and `sourceCommit` (from the local `main` ref) in
place. It does not touch `budgetRationale`: rewrite that by hand to say what grew, by how much, and why it
is feature code rather than a new dependency or a chunk move. Local and CI byte counts differ by a few
bytes of platform noise, well inside the allowances. Commit the resulting baseline file alongside the
change that grew the bundle.

### Skips for a missing precondition (`requirePrecondition`)

A skip is for a test that cannot apply here: another platform (`process.platform`), a fork that lacks the UI (`editorId`), or an opt-in that is off. When a test needs something the editor or the environment should provide (an activity bar on VS Code, a network clone, a Git state that setup created, data GitLens should report), gate it with `requirePrecondition(met, reason)` from `baseTest.ts` rather than `test.skip`. Locally it skips with the reason; under `E2E_REQUIRE_PRECONDITIONS` it fails, naming the reason. CI sets the variable on the VS Code leg only, so a regression that removes the precondition turns that leg red instead of retiring the test silently, while the fork legs keep skipping. Set it locally with `--project=vscode` to check a run the way CI will (on a fork project it fails where CI skips). In a `test.fail` pin, call `requirePrecondition` before `test.fail`, or the failure counts as the known bug.

### Opt-in specs: the GK CLI insiders channel (`@cli-insiders`)

`mcpCliChannel.test.ts` skips unless `GL_E2E_CLI_INSIDERS=1`, because running it makes GitLens install
the GK CLI's **pre-release** proxy and core — and the core goes to the machine-wide CLI data directory
that no harness temp dir cleans up, on a channel that keeps moving. Skipping happens at describe scope,
so opting out launches no editor at all.

```bash
GL_E2E_CLI_INSIDERS=1 pnpm exec playwright test -c tests/e2e/playwright.config.ts \
    mcpCliChannel.test.ts --project=vscode

# keep the pre-release core out of the real CLI install (XDG_DATA_HOME is read first on every platform)
XDG_DATA_HOME=$(mktemp -d) GL_E2E_CLI_INSIDERS=1 pnpm exec playwright test \
    -c tests/e2e/playwright.config.ts --grep @cli-insiders --project=vscode
```

On CI, dispatch the workflow with the **`cli_insiders`** input checked; every editor leg then runs them,
each paying its own core download. The tag is for selecting (`--grep @cli-insiders`) — do not add it to a
project's `grepInvert`, which wins over `--grep` and would make these unselectable.

Note "insiders" is overloaded: this is the **CLI's** channel. VS Code's own insiders build is a separate
axis, driven by `VSCODE_VERSION` / `pnpm run test:e2e:insiders`.

### Opt-in specs: signed-in workers (`@signed-in`)

Some scenarios need a GitKraken account with cloud integrations connected (#5682, #5106). The normal sign-in
can't run under the test host — VS Code refuses the "open external website" dialog in tests — so a worker
signs itself in (`tests/e2e/fixtures/gkSignIn.ts`): it asks the GitKraken site for a sign-in code with the
test account's session cookie, hands GitLens the `vscode://eamodio.gitlens/login` deep link through the
evaluator, and waits for the account and its required integrations. The account's integrations come with it;
no provider OAuth runs.

A spec opts in with `signIn` on its worker options, the `@signed-in` tag, and a skip when no cookie is set:

```ts
const test = base.extend({
	vscodeOptions: [{ vscodeVersion: process.env.VSCODE_VERSION ?? 'stable', signIn: true }, { scope: 'worker' }],
});

test.skip(!canSignIn(), 'GK_E2E_ACCESS_TOKEN_COOKIE is not set');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

test.describe('…', { tag: '@signed-in' }, () => {
	test.describe.configure({ mode: 'serial', retries: 0 });
	// …
});
```

Without a cookie these specs skip, so the default suite is unaffected. To run them:

```bash
# Staging test account: the site's session cookie is `stagingAccessToken` (not `accessToken` — that one is
# production's, also visible on the staging site). The staging site is behind Cloudflare Access, so pass a
# service token (GK_E2E_CF_ACCESS_CLIENT_ID/_SECRET) or a browser's CF_Authorization. GitLens honours
# `gitkraken.env` only in a pre-release build, so patch the version before bundling.
pnpm run patch-pre && pnpm run bundle:e2e
# read the secrets without echoing them or leaving them in shell history
read -rsp 'Session cookie: ' GK_E2E_ACCESS_TOKEN_COOKIE && echo && export GK_E2E_ACCESS_TOKEN_COOKIE
read -rsp 'CF_Authorization: ' GK_E2E_CF_AUTHORIZATION && echo && export GK_E2E_CF_AUTHORIZATION
GK_E2E_ENV=staging pnpm exec playwright test -c tests/e2e/playwright.config.ts --grep @signed-in --project=vscode
# patch-pre rewrites the version in package.json (and README.md) — don't commit it
git checkout -- package.json README.md
```

| Variable                                                            | Meaning                                                                                                                                                |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GK_E2E_ACCESS_TOKEN_COOKIE`                                        | the backend site's session cookie value (secret)                                                                                                       |
| `GK_E2E_ENV`                                                        | required: `staging` or `dev` — or `production` together with `GK_E2E_ALLOW_PRODUCTION=1`; picks the site, the cookie name and GitLens' `gitkraken.env` |
| `GK_E2E_CF_ACCESS_CLIENT_ID` / `_SECRET`, `GK_E2E_CF_AUTHORIZATION` | Cloudflare Access credential, off production only (secret)                                                                                             |
| `E2E_REQUIRED_INTEGRATIONS`                                         | providers that must show as connected (default: GitHub, GitLab, Bitbucket, Azure DevOps; `none` checks the sign-in only)                               |
| `E2E_REQUIRE_SIGNIN`                                                | fail instead of skip when the cookie is missing — for CI jobs that must sign in                                                                        |
| `GK_E2E_ACCESS_TOKEN_COOKIE_NAME`                                   | overrides the session cookie's name (default: the backend's own, e.g. `stagingAccessToken`)                                                            |
| `GK_E2E_GITHUB_TOKEN`                                               | read-only token for a private GitHub test repository (secret; see below)                                                                               |
| `GK_E2E_GITLAB_TOKEN`                                               | read-only deploy token for the private GitLab test project (secret; see below)                                                                         |
| `GK_E2E_BITBUCKET_TOKEN`                                            | read-only repository access token for the private Bitbucket test repository (secret; see below)                                                        |
| `GK_E2E_AZURE_DEVOPS_TOKEN`                                         | PAT for the private Azure DevOps test repository: Code (Read), its organization only (secret; see below)                                               |

The MCP Start Work / Start Review spec (`mcpGitlensWritePathSignedIn.test.ts`) also needs `E2E_GITHUB_REPO_URL`,
`E2E_GITHUB_ISSUE_URL` and `E2E_GITHUB_PR_URL`: the GitHub test repository, an open issue that belongs to the GitHub
account bound to the test account (Start Work matches the account's own issues, it doesn't fetch the URL), and an open
PR whose branch lives in that repository rather than a fork. Give canonical URLs without a trailing slash. They are
public values — set them as repository variables; the spec skips without them, and fails under `E2E_REQUIRE_SIGNIN`.
A private test repository also needs `GK_E2E_GITHUB_TOKEN` (a secret): a fine-grained token that can only read that
repository (Contents: read-only). The spec clones with it through an `http.<repository>/.extraheader` passed in
`GIT_CONFIG_*` (git 2.31 or later) — never in the remote URL — and keeps it in the clone's own config for the editor's
fetches; teardown removes it from that config and deletes the clone, also when the worker failed to sign in. Issue and
PR titles and branch names from that repository can appear in the job log (the spec prints what the tools returned
and, on failure, GitLens log lines), so keep nothing sensitive in its test data.

Every MCP case that creates a worktree also checks that GitLens itself picks it up: the Worktrees view is open before
the call and has to add the new branch's row without a manual refresh. A view with a single worktree stays empty, so
the spec's clone starts with a second one on a local `linked-worktree` branch, and the view must list exactly git's
worktrees before the call. The same holds for the GitLab, Bitbucket and Azure DevOps specs below.

The GitLab counterpart (`mcpGitlensWritePathGitLabSignedIn.test.ts`) runs the same two cases on GitLab.com and needs
only `E2E_GITLAB_REPO_URL`, the canonical URL of the test project without a trailing slash or `.git`. The project
itself carries the rest by convention: open issue #1, and open merge request !1 from a branch of the project itself,
whose tip no other branch shares. With the project open, Start Work lists the project's own issues rather than the
account's, so the issue need not be assigned to anyone. The spec addresses the issue in its `/-/work_items/<iid>` form,
because Start Work matches the URL exactly and doesn't find the `/-/issues/<iid>` form (#6554), and checks the review
worktree against `refs/merge-requests/<iid>/head`. A private project also needs `GK_E2E_GITLAB_TOKEN` (a secret): a
project deploy token with `read_repository` only, created with the user name `gl-e2e-read`, which the clone carries
the way it carries the GitHub token. Only the GitLab integration has to be connected. Before Start Work the spec waits
until GitLens has recorded the clone's location (#6553), for up to 60 seconds. Like the other signed-in spec files, it
costs one more sign-in per run.

The test repository access spec (`testRepositoryAccessSignedIn.test.ts`) checks `GK_E2E_BITBUCKET_TOKEN` against
`E2E_BITBUCKET_REPO_URL` and `GK_E2E_AZURE_DEVOPS_TOKEN` against `E2E_AZURE_DEVOPS_REPO_URL` (canonical repository
URLs, without a trailing slash or a user name): each token has to clone and fetch its repository the way the signed-in
MCP specs do. It needs no issue or PR, starts no editor and signs in to nothing, so after replacing either secret it
is the first result to read. A failure names the variable or secret to check and the cause: not set, a credential in
the URL, not authenticated (401), refused (403), not found (404), host unreachable, an empty repository, or one that is
readable without a token. A 401 or 403 can also mean that the URL points to another or renamed repository.

The Bitbucket and Azure DevOps pull request spec (`mcpGitlensStartReviewSignedIn.test.ts`) checks `gitlens_start_review`
and `gitlens_launchpad` on each host, on a clone made with the same URL and token. It needs no other variable: the test
repository itself carries the rest by convention, an open pull request (#1 on Bitbucket, !136 on Azure DevOps, whose
numbers run across the organization) from its own branch `e2e/start-review-fixture`. If a pull request has to be
recreated, update its number in the spec. The review worktree is checked against the tip of that branch, because neither
host publishes a ref for a pull request's own head. For the Launchpad case, the host account connected to the test
account must be the pull request's author; on Azure DevOps it can be a reviewer instead. A host whose repository URL or
token is not set is skipped, or fails under `E2E_REQUIRE_SIGNIN` before the editor starts and signs in. A failed
Launchpad case prints no GitLens log lines: Launchpad reads the whole account, and they could name its other projects.
Each host needs only its own integration connected, and costs one more sign-in per run. The account needs no Pro plan:
the sign-in simulates one if Settings locks the integration.

The signed-in Start Work spec (`startWorkSignedIn.test.ts`) walks the wizard a person runs from the command palette on
the same clone and issue, so it needs `E2E_GITHUB_REPO_URL` and `E2E_GITHUB_ISSUE_URL` (and the token for a private
repository): it finds the issue in the picker, continues manually on the route step, creates and switches to the
suggested branch from the default branch, and checks the issue association GitLens writes to `.git/gk/config`. Nothing
is pushed. It derives the expected branch name from the issue's title as the picker shows it, so keep that title within
60 characters (the picker cuts longer ones). The clone, its credential and the diagnosis printed on failure are shared with the MCP spec
(`tests/e2e/fixtures/testRepository.ts`). The picker loads all of the account's issues, so a failure's snapshot and the
GitLens log lines it prints can show other issues' titles. Each signed-in spec file is its own worker, so it costs one
more sign-in per run.

The signed-in Launchpad spec (`launchpadSignedIn.test.ts`) needs only `E2E_GITHUB_PR_URL`: it follows that PR through
the Launchpad quick pick and view, and checks that the status bar item and the Commit Graph indicator show the loaded
summary and that the indicator's popover offers Open Launchpad in its connected form. It expects Launchpad to file the
PR under Ready to Merge: the test repository has no branch protection or rulesets, so GitHub reports no review decision
for it. Keep the PR open, non-draft, and without reviewers, failing checks or conflicts, and keep its base branch
unprotected — a reviewer added while trying something out by hand, or a protection rule on the base branch, moves the
PR out of Ready to Merge and fails the spec.

The signed-in MCP Launchpad spec (`mcpGitlensLaunchpadSignedIn.test.ts`) also needs only `E2E_GITHUB_PR_URL`: with a
simulated Pro plan `gitlens_launchpad` must return that PR among its items, and with a simulated expired trial it must
return GitLens' own Pro refusal even though the GitHub integration is connected. The PR only has to stay open and in
the account's Launchpad. Like the other signed-in spec files, it costs one more sign-in per run.

The signed-in integration enrichment spec (`integrationEnrichmentSignedIn.test.ts`) needs `E2E_GITHUB_REPO_URL`,
`E2E_GITHUB_PR_URL` and `E2E_GITHUB_ISSUE_URL` of one repository, and `GK_E2E_GITHUB_TOKEN` even when that repository is
public; it requires only the GitHub integration to be connected. It checks out the PR's branch in the shared clone,
adds one local commit whose message references the issue — never pushed — and checks what the integration adds: the
line hover names the PR that introduced the line, shows the author's GitHub avatar and enriches the issue autolink; the
Commit Graph branch pill carries the PR badge; commit details show the PR and the issue with their open state; and the
row hover names the PR, while neither the row hover nor commit details show one for the commit the PR branched from.
Setup fails on a fixture that breaks its contract, so keep the PR and the issue open, the PR's head on exactly one
branch of the repository with that branch ending at the head, the head adding at least one line under an author whose
e-mail is not a GitHub noreply address, and the commit the PR branched from referencing no issue or PR and belonging to
no PR. It runs GitLens at trace level and prints GitLens log lines on failure, which can show titles from the test
repository. Like the other signed-in spec files, it costs one more sign-in per run.

Mind what a sign-in costs: every worker sign-in mints a new GitLens token for the test account, and the backend
neither expires nor revokes those tokens. Sign in only where an account is needed, don't retry signed-in specs
(a retry starts a new worker), never sign out in a test (it is local-only), and never sign CI in to production.
The sign-in credentials stay in the Playwright process: the harness strips `GK_E2E_*` from the environment of the
editor and of the GK CLI the MCP specs spawn, so nothing they start sees the cookie or the Cloudflare credential. The
test-repository token is the exception: it is readable through the clone's config until teardown. Treat the cookie as a password: keep it out of shell history and logs, and never
print it — the fixture's diagnostics use fixed vocabularies, and the only account detail they log is its plan labels.

Two side effects to know about:

- After signing in, GitLens logs the GK CLI in with the account's token (`gk auth login`). The harness gives every
  signed-in worker its own `XDG_DATA_HOME`, so that login lands in the worker's temp dir instead of replacing your
  machine-wide CLI login — each signed-in worker therefore downloads the CLI core once. It also gets its own home
  directory (`HOME` / `USERPROFILE`): GitLens' shared GitKraken store prefers a legacy `~/.gk` over `XDG_DATA_HOME`,
  and a signed-in run also creates files under `~/.claude*` and `~/.copilot`, so without it a local run reads and
  adds to your real ones — stale repository locations there make MCP Start Work stop on a base-branch picker (#6122).
- On any test error Playwright writes `error-context.md` with an ARIA snapshot — of a failed `expect` matcher's
  target, else of the page — and no option turns it off; `trace` / `screenshot` don't affect it. The fixture waits
  with `locator.waitFor` instead of `expect` so a failed sign-in doesn't snapshot the Account page, but an assertion
  in a spec can still put the account's name or e-mail into test results, and a snapshot of account UI shows its
  other items: keep signed-in output out of shared artifacts — the secret scan clears credentials and e-mail
  addresses, not other account data.

In CI, `@signed-in` specs run only in the `e2e-signed-in` job of `ci.yml`; the regular e2e legs run with
`--grep-invert @signed-in` and hold no credentials. The job:

- starts only on `main`, on a manual dispatch or in the [nightly run](#nightly-e2e-run), and only once the repository
  variable `E2E_SIGNED_IN` is `true` (a repository variable, not an Environment one: the job's `if` is evaluated before
  the Environment is attached);
- takes its secrets from the `e2e-staging` Environment, whose deployments are limited to `main`:
  `GK_E2E_ACCESS_TOKEN_COOKIE` (the staging test account's `stagingAccessToken`), a Cloudflare Access service token
  (`GK_E2E_CF_ACCESS_CLIENT_ID` / `GK_E2E_CF_ACCESS_CLIENT_SECRET`), `GK_E2E_GITHUB_TOKEN`, read-only on the
  private test-data repository, `GK_E2E_GITLAB_TOKEN`, a deploy token read-only on the private GitLab test
  project, and `GK_E2E_BITBUCKET_TOKEN` and `GK_E2E_AZURE_DEVOPS_TOKEN`, read-only on the private Bitbucket and Azure
  DevOps test repositories. Repository secrets would reach any workflow run from a branch of this repository (forks
  and their pull requests get none) — a branch that edits `ci.yml` could read them whatever the job's `if` says — while
  an Environment's secrets reach only a job that deploys to it, from a run whose ref is `main`. That
  makes the guarantee "only workflow code reviewed into `main`": runs triggered by `schedule`, `issue_comment`,
  `workflow_run` or `pull_request_target` carry `main` as their ref too, so never reference `e2e-staging` from a job
  that runs pull-request code. Don't add the secrets back at repository level. Keep the values narrow and
  replaceable all the same — the session ends when the test account signs out of the staging site, the GitHub token,
  the GitLab deploy token and the Bitbucket access token are each scoped to one repository, the Azure DevOps PAT to one
  organization, and the service token can be reissued;
- reads `E2E_REQUIRED_INTEGRATIONS`, the `E2E_GITHUB_*` URLs and `E2E_GITLAB_REPO_URL` from repository variables, and
  `E2E_BITBUCKET_REPO_URL` and `E2E_AZURE_DEVOPS_REPO_URL` from the Environment's; a missing cookie, GitHub or GitLab
  URL, or Bitbucket or Azure DevOps URL or token fails the run instead of skipping it (`E2E_REQUIRE_SIGNIN`), while an
  unset `E2E_REQUIRED_INTEGRATIONS` falls back to its default list;
- runs with `--retries=0` whatever the config's CI default — a retry starts a new worker, and every worker sign-in
  mints a token the backend never expires;
- builds a pre-release bundle (so GitLens honors `gitkraken.env`) and signs in to staging;
- uploads no artifacts: a failed test's `error-context.md` snapshots account UI (other pull requests' titles and
  authors in Launchpad), which no scan can tell from fixture data. It still runs `scripts/e2eScanForSecrets.mjs` over
  its output, so a credential that reaches it fails the job: any output file holding a secret value (verbatim, base64,
  base64url or URL-encoded, inside trace zips too) or in its path, or one it can't read or mask, is deleted; e-mail
  addresses and JWT-shaped strings in text files are masked. Don't add an upload of the test results back; any other
  upload added to the job must also require the scan's complete pass. The scan is best-effort: it can't recognize
  values it wasn't given, such as the tokens a sign-in mints.

The repository is public, so the job's log is too. The log itself is not scanned: a failed assertion on account UI
prints the received text there, and so do the diagnostics a spec prints on failure (tool results, GitLens log lines).
Keep signed-in assertions and diagnostics off account data beyond the test repository's: the account's name and
e-mail, and other repositories' pull requests and issues.

The session cookie expires after a while without use. When the sign-in step reports the site's login page, sign in
to the staging site as the test account in a browser and replace the secret with the new `stagingAccessToken`
value in the `e2e-staging` Environment — `gh secret set --env e2e-staging GK_E2E_ACCESS_TOKEN_COOKIE` (admin access
needed), reading the value from the prompt or a file, never as an argument. Without `--env` it lands in a repository
secret instead: that puts the cookie back within reach of every branch, and the Environment's older copy still takes
precedence, so the job keeps failing.

### Login-walled forks (Cursor, Kiro)

Some forks hard-gate their entire workbench behind a sign-in wall on a fresh (unauthenticated) profile —
the state every CI run and every harness-created temp profile is in:

- **Cursor** shows a full-screen `.onboarding-v2-overlay` ("Sign Up / Log In", "Cursor's AI features
  require you to be logged in") with no "continue without an account" affordance, leaving the workbench in
  `nomaineditorarea nosidebar` so every pointer event is swallowed.
- **Kiro** shows a full-screen `kiro-sign-in-page` overlay — a "Sign in" page ("By signing in, you agree
  to the AWS Customer Agreement, Service Terms, and Privacy Notice") whose only action is AWS Builder ID
  sign-in. There is no skip / continue-without-account affordance (verified by dumping the overlay's DOM
  on a fresh profile — it reproduces both locally and in CI; a fresh profile is never authenticated, so
  specs fail everywhere, not just in CI).

Neither can be bypassed without a real auth token (which CI can't carry), and seeding the non-auth
onboarding flags into `state.vscdb` does not lift them.

The harness detects the wall in `baseTest.ts` (`assertWorkbenchReachable`) and fails the worker fixture
fast with a clear message, instead of letting each UI-driven spec burn its full click timeout. But
fail-fast alone does not bound the job: a failed worker fixture can't be reused, so Playwright relaunches
the editor for the _next_ test into the same wall, and `retries` multiplies that — the job still burns its
wall-clock and gets cancelled with zero useful signal. So login-walled forks are **excluded from the CI matrix** entirely via `editors.ts`
`runInCI: false` (the single source of truth the CI matrix derives from). They stay `experimental` and
registered for local `--project=<id>` runs on an authenticated machine — and only there does anything
exercise. Note the wall gates _every_ spec, not just the UI-driven ones: the `mcp*` specs depend on the
same worker-scoped `vscode` fixture (via `mcpClient`), so `assertWorkbenchReachable` throwing fails them
too. On a login-walled fork nothing runs — UI or `mcp*` — until the fork is authenticated.

## Interpreting Test Output

- PASS = test passed
- FAIL = test failed (look for error message and stack trace)
- Look for `Error:`, `AssertionError:`, or `expect(` lines for failure details
- E2E tests show screenshots on failure in `out/test-results/` (`out/test-results-performance/` for the `@performance` benchmark)

### E2E results in CI

With `CI` set, a functional run writes an HTML report, `results.json` and `junit.xml` to `out/e2e-report/` and rejects a committed `test.only` (`forbidOnly`); `CI` also turns on 2 retries and 4 workers. `GL_E2E_REPORT_DIR` moves the reports (a relative path resolves against `tests/e2e/`). The `@performance` benchmark reports to the console and writes to `out/test-results-performance/`, so it can't overwrite the functional run's report or traces; both folders are uploaded as `playwright-results-vscode`.

A CI run keeps the trace of every failed attempt (`trace: 'retain-on-failure'`), a flaky test's first failure included, and none for passing ones. Locally there are no retries, so `on-first-retry` keeps none — pass `--trace on` instead. Any failed test also gets a `gitlens-log` attachment: the GitLens log lines its worker wrote during the test — for a worker's first test, the log since launch — at most the last 512 KB per log file. A failure while the editor launches, or in a `beforeAll`, gets none: the worker's profile is gone or no test is running yet. Signed-in workers get none, since their log can carry account data.

`scripts/e2eSummary.mjs` then writes a summary to the run page and `summary.json` next to the report: totals, the failed tests, the **flaky** ones (failed, then passed on a retry — still green, so they show up only here), known bugs (a `test.fail`, with the issue number from its reason; one that passed on some attempts only is listed here too, not as flaky), a `test.fail` that passed (the bug no longer reproduces — remove the pin), tests that did not run (a serial group stopped, interrupted or max failures), and skips grouped by reason (paths and quoted values are masked so the same reason groups). Tests are keyed as `file > describe > title` — keep titles stable, with no line numbers or editor names in them (the JUnit report names the same test `describe › title` in its file's `classname`). The summary never includes error text.

Each regular E2E job uploads the reports as `playwright-report-<editor>` and the summary as `e2e-summary-<editor>`, for 14 days. The signed-in job uploads only `e2e-summary-signed-in`, after the secret scan.

To summarize a local run the same way, set `CI=1` (`$env:CI = '1'` in PowerShell), run `pnpm run test:e2e …`, then `node scripts/e2eSummary.mjs out/e2e-report/results.json`.

### Nightly E2E run

`ci.yml` also starts every day at 01:37 UTC on the latest `main` commit, and GitHub can start it late. The run is named "Nightly E2E" in the Actions list. It runs three of the E2E jobs of a manual dispatch from `main`: VS Code, the web smoke test and, while `E2E_SIGNED_IN` is `true`, the signed-in job. Windsurf and Positron run only on a manual dispatch. Every job runs on Linux (`ubuntu-latest`), so neither the nightly nor a dispatch covers Windows or macOS. The `@cli-insiders` specs stay off, and the build, unit and integration jobs are skipped, because the push to `main` already ran them on that commit. A commit that was tested the night before is tested again: a result that changes on the same commit points to a flaky test, a new editor build or an outside service.

- **Turn it on or off**: the repository variable `E2E_NIGHTLY`. Only `true` (any letter case) turns the nightly on; with any other value, or none, every job is skipped (the run still shows in the list, as skipped). To keep the nightly but stop its sign-ins, unset `E2E_SIGNED_IN`, which also turns the signed-in job off for manual dispatches.
- **Who reads it**: QA, every working morning: the failed and flaky tests in the run's summaries. GitHub itself notifies only the user who last changed the cron line or, once a disabled workflow is enabled again, the user who enabled it.
- **Overlap**: a manual dispatch and the nightly can run side by side; only their signed-in jobs wait for each other. GitHub keeps one waiting job per group, so a third signed-in job cancels the one that waits.
- **If it stops**: GitHub disables scheduled workflows in a public repository after 60 days without repository activity. Enable the CI workflow again from the Actions tab.

### Editor downloads and the bundle under test in CI

Every E2E leg downloads its editor from the vendor's update server, so each leg caches the build it downloaded (`actions/cache`, key `e2e-editor-<editor>-<runner OS>-<runner arch>-<build>`: the version for VS Code, a hash of the archive URL for a fork). The leg first asks the update server for the latest build; when that fails, or the download does, it falls back to the newest cached build of that editor and says so in a warning and in the step summary ("… from the CI cache: …"). The leg fails only when it can neither resolve and download the latest build nor find a cached one. A dispatch on a branch reads its own cache and `main`'s, and writes only its own.

- **VS Code**: `scripts/e2eProvisionVSCode.mjs` downloads the build into `.vscode-test` and sets `VSCODE_VERSION` to the exact version for the rest of the job, so the harness, every worker and the graph benchmark run that one build and never ask the update server again.
- **Forks**: the archive is kept in `~/.cache/gl-e2e-editors/<editor>/` with the URL it came from. A new download replaces it only after it extracts and holds the editor's executable; otherwise the leg falls back to the cached archive. A stalled archive download gives up within minutes (`curl` connect, low-speed and total time limits), so the fallback still runs. A fork-only run (`--project=<fork>`) does not download VS Code in the global setup.
- **Signed-in job**: it holds secrets, so it trusts the cache only as a fallback. It always downloads VS Code first (`@vscode/test-electron` checks the download against the server's SHA-256) and restores the cache only when that download fails. It then runs the newest cached build without downloading again (`--from-cache`), with the same warning and summary note as the other legs, and it never saves to the cache.

The editor loads GitLens from the checkout (`--extensionDevelopmentPath`), which runs `dist/` as built by `pnpm run bundle:e2e`; no VSIX is involved. Right after that build, CI writes `out/e2e-build.json` with `node scripts/e2eBuildStamp.mjs write`: the commit, the `package.json` version, the run, and a SHA-256 digest of every file in `dist/`. The step summary on the run page shows it as one line ("Bundle under test: GitLens <version> @ <commit>, dist/ <n> files, sha256 <digest>"). With `GL_E2E_BUILD_STAMP` set to that file, the global setup checks it before any test and fails the run, naming each difference, if the stamp comes from another run, `HEAD` or the version moved since the build, or `dist/` changed. Separately, every worker checks that the GitLens the editor activated is the one in this checkout, so an installed or built-in GitLens can't stand in for the build under test. A local run without `GL_E2E_BUILD_STAMP` skips the stamp check; to use it, run `node scripts/e2eBuildStamp.mjs write` after `pnpm run bundle:e2e` and set `GL_E2E_BUILD_STAMP` to `out/e2e-build.json`.

### E2E results in TestQuality

On `main`, a run of `ci.yml` started by hand or by the nightly schedule also sends its results to TestQuality: the `e2e-testquality` job starts after the regular E2E jobs, whether they passed or not, and creates one TestQuality run per editor. It never runs for pull requests, other branches or forks, and it cannot fail the workflow run. An editor whose E2E job broke before writing a report gets a warning and no TestQuality run. The signed-in and web jobs are not sent.

- **Test identity**: the spec file, without `.test.ts`, and the title (`describe › title`). Each spec file is a folder inside the E2E folder. They are the same for every editor and OS, so the editor and OS are only in the run name: `E2E vscode linux dispatch #<run>.<attempt> main@<commit>` (`nightly` instead of `dispatch` for a scheduled run). Renaming or moving a test starts a new history for it. Two tests with one key in a report are an error, and that editor's results are not sent.
- **What is sent**: test names as written, durations, outcomes and skip reasons (paths, e-mail addresses and credentials masked, but only in the forms `cleanReason` recognizes — keep them out of skip reasons). Error text, output and attachments never leave the workflow run; a failed test carries a fixed phrase and a link to the run.
- **Flaky tests and known bugs** count as passed there, because JUnit has no outcome for them. The report marks them with a `flaky` or `known-bug` property, but TestQuality does not keep it: the run's summary page is the source for both.
- **Settings** (repository level): the secret `TESTQUALITY_API_KEY` and the variables `TESTQUALITY_API_BASE_URL`, `TESTQUALITY_PROJECT_ID`, `TESTQUALITY_PLAN_ID_E2E`, `TESTQUALITY_FOLDER_ID_E2E` (the folder that holds the E2E tests, apart from the manual ones) and, for the link to the run, `TESTQUALITY_WEB_BASE_URL`. Without a required one the job warns and sends nothing. The job's condition does not protect the secret: a workflow changed on a branch can read any repository secret.
- **When sending fails**: the job stays green, with a warning on the run page and a line in its summary. TestQuality can take a minute to answer; the script waits up to 4 minutes per editor. After a timeout, a dropped connection or a 5xx answer the TestQuality run may still exist, so the script never retries. Look for the run name in TestQuality first. If it is not there, you can re-run only this job, but it sends every editor again under the next attempt number: the runs TestQuality had already accepted appear twice, so delete the extra ones there by hand. If the reports can't be downloaded, nothing is sent and the job itself fails, but the workflow run does not. "Re-run failed jobs" sends only the editors that were tested again; the summary lists the others. If the E2E jobs ran again but left no report at all, nothing is sent: the `e2e-attempt` job records which attempt tested, so earlier results are not sent as new.

To see what would be sent, without a key or the network, put `junit.xml` and `summary.json` into `out/e2e-testquality/<editor>-<OS>-<attempt>/` (for example `vscode-Linux-1`) and run `node scripts/e2eTestQuality.mjs out/e2e-testquality --dry-run`.

## Before Running Tests

1. Ensure the extension is built: `pnpm run build` or have `pnpm run watch` running
2. For E2E tests, ensure `pnpm run bundle:e2e` has been run (or use watch mode)

## Debugging Test Failures

```bash
# Get verbose output
pnpm exec playwright test -c tests/e2e/playwright.config.ts --reporter=list

# Run single test with full trace
pnpm exec playwright test -c tests/e2e/playwright.config.ts --trace on --grep "test name"

# Check for TypeScript errors first
pnpm run check
```

## AI Assistant Testing Guidelines

- **GitHub Copilot (VS Code)**: Has access to `runTests` and `testFailures` tools - use these for integrated test running and debugging
- **Claude Code / Augment / Terminal-based tools**: Use the terminal commands above
- Run the tests related to your change before calling it done — `AGENTS.md` § Working Style Expectations (Branch ownership) defines done
- For E2E test failures, check `out/test-results/` for screenshots and traces
- Parse test output looking for `FAIL`, `Error:`, `AssertionError:`, or failed `expect()` calls
- When a test fails, find and fix the cause; don't simplify the test or change its intent to make it pass — a weakened test hides the bug it was written to catch. If you can't resolve it, tell the user what you found.
