# Skeptic review: noticing branch and HEAD moves sooner

Written 2026-12-04 to 2026-12-11 as an adversarial review of three prototypes, on core v0.66.0. The prototypes came out of investigating UI hangs in Kepler (GitKraken's agent workspace app, a consumer of `@gitkraken/core-gitlens`). Kepler-side source and pointers are left out because this repository is public.

Nothing in this review was built or run by the reviewer. Findings come from reading the code each prototype touches and the measurement files in this folder. "By reading" marks a conclusion from code that no test exercised. Line numbers refer to core v0.66.0 plus the prototype, so they have drifted after the rebase onto v0.72.0.

## Yardstick

Set during the review. Total work per git update comes first: reads, git processes, CPU and bytes, renderer work, and input latency in neighbouring panels. How soon a change appears on screen comes second.

## Verdicts

| Prototype                                                   | Verdict                    | Work per update                                                                                                                        | Time to visible                                  |
| ----------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 1. Core early ref notification (commit 1 of this PR)        | **Reject (park)**          | Never lower. Same on isolated writes and 75 ms bursts. On the 165 ms burst: 2 graph reads in 3 of 3 runs, against 2/1/1                | 128 ms sooner, only when the whole repo is quiet |
| 2. Host-side graph early read (Kepler only, not in this PR) | **Reject**                 | Higher every time: 1 → 2 graph reads per commit, graph bytes about +70%. On 75 ms bursts the final refresh becomes a full walk, 6 of 6 | About 300 ms sooner, graph only                  |
| 3. Core boundary proof (commit 2 of this PR)                | **Accept with conditions** | Lower: 3 git processes → 1 on an eligible refresh                                                                                      | No claim                                         |

No path to a stale or wrong _final_ state was found in any of the three. The objections are cost, value and evidence.

Only prototype 1's verdict depends on the yardstick. If time-to-visible came first it would be "rework", not "reject": its correctness holds, and the open questions would be how often it fires with busy sibling worktrees and on Windows.

## Is the problem real?

Not shown. Baseline commit-to-visible in Kepler is about 470 ms:

- about 87 ms for the host's file watcher to deliver (it batches for 50 ms, then IPC);
- 250 ms core debounce (`defaultRepoDelay` in `packages/git/src/watching/watchSession.ts`);
- about 135 ms to read and paint.

Prototype 1 removes 128 ms of that. Prototype 2 removes about 300 ms, for the graph only.

Nothing shows anyone waiting on those milliseconds. The commits in question are made outside the app (an agent in a terminal). The UI-hangs investigation found no typing stall on quiet git and ranked the per-event fan-out first. The work is in the fan-out: one commit on the primary checkout costs Kepler 21–22 git requests to its backend, a bare ref label 8, and the graph is one of them. Neither latency prototype touches that.

## Prototype 1: core early ref notification

Opt-in `leadingRefChanges` on `createCliGitService`. An isolated external named-ref change (a loose `refs/heads|remotes|tags` file, or such a ref plus `index`) that arrives in one native watcher batch, after at least 250 ms of no named-ref events, is flushed after 120 ms of quiet instead of the 250 ms debounce. Everything else keeps the trailing debounce. The GitLens extension does not opt in, so it is inert there.

**Correctness: holds, by reading.**

- An early flush is the normal flush run sooner. It cancels the clock and clears pending state (`flushLeadingRefChanges` in `watchSession.ts`). The next raw event starts a fresh window (`DebounceClock.note`). So a later write always gets its own trailing event.
- Anything ambiguous stays on the 250 ms path: `HEAD`, `ORIG_HEAD`, `packed-refs`, `shallow`, a worktree's HEAD, polled reports, core's own announced writes, suspended sessions (`leadingRefOrdinal` in `watchSession.ts`, the hook in `watchService.ts`, classification in `classifyChange.ts`).
- The ungated edits (`run`/`runTrusted` arguments, the `getChangesForCommand` default parameter, the extra `polled` hook argument) are behaviour-neutral.

**What it leaves fragile (none is a wrong final state):**

- **All-or-nothing per repo.** `flushLeadingRefChanges` in `watchService.ts` gives up for every worktree if any one session is not ready: suspended, without a repo subscriber, or holding a pending event from another batch. An index write in a sibling worktree within the last 250 ms is enough. The benchmark's siblings were idle. With agents active in sibling worktrees, which is the case this work came from, the gain likely shrinks or disappears. Unmeasured.
- **Process-wide write gate.** Any non-read-only git run through core closes the gate for its whole duration plus 250 ms (`Git.hasRecentRefWrites` in `packages/git-cli/src/exec/git.ts`), in every repo. A background fetch turns the feature off everywhere while it runs. How often is unmeasured.
- **Silent off switch.** The stream path decrements only on the child's `close`. A custom spawner that never emits it leaves the gate closed for good. Fail-safe, but invisible.
- **Unwritten contract.** "One native batch" means "delivered within one microtask" (`leadingObservationBatch` in `watchService.ts`). `FileWatchingProvider` does not say that. A host that delivers asynchronously silently loses the feature.
- **Wider window for a mixed frame.** If one git operation's events reach core more than 120 ms apart (was 250), the early event names only the ref, so HEAD or worktree caches stay until the trailing event. Example: `checkout -b` with the HEAD report delayed by a loaded watch host. Self-correcting.

**Cost.**

- No case reads less.
- Only one in-between spacing was measured: 165 ms, n=3. The prototype read twice in all three (24 backend git requests each). Baseline read 2/1/1 (35/12/12). So the measured penalty is one extra refresh fan-out in 2 of 3 runs.
- By reading, the same applies to any burst whose writes are 120–250 ms apart (quiet period 120, idle check 250). `git pull` (fetch, then merge) and stacked-branch restacks plausibly sit there. Not measured.
- About 150 lines of new state in the most delicate file in core, plus a command parse on every git run when enabled.

**Evidence** (`leading-ref-watch/benchmark.json`).

- Notification timing is convincing: n=5, 334–339 → 208–210 ms.
- Commit and burst cases are n=3.
- The measured build (`012261a…`) is not the committed one; the poll exclusion was added after.
- Final paint on bursts was 26–38 ms _later_ in all three burst cases (528 vs 490, 496 vs 470, 485 vs 457), unexplained.
- CPU pressure was higher in the prototype's isolated arms (1.5–3.2% against 0.3–0.6%). It is machine-wide, so it cannot be pinned on the change, but it was not chased either.
- Renderer work is covered only by a long-frame count (median 0 everywhere).
- Not measured: git process counts, CPU, input latency, Windows, busy siblings, commits made from the app itself, a running fetch.

**Strongest objection.** It cannot lower work on any workload, raises it on at least one, and its benefit depends on the whole repo being idle, for 128 ms nobody has been shown to wait on.

**Would change the verdict.** A user-facing wait tied to this delay; plus process counts and CPU showing no increase on pull, restack and amend sequences with agents active in sibling worktrees, on Windows; plus a hit rate (how often the early path actually fires in a real session).

## Prototype 2: host-side graph early read (not in this PR)

The host noticed a loose branch-ref change itself and force-read visible graphs early, before core's debounced event. Rejected; its author withdrew it too. Its code is Kepler's and is kept internally.

What matters for core: the early read lets the row walk see a commit the ref-tip read did not. Core's graph refresh catches that, by reading:

- `getCurrentRefTips` is read forced-fresh in the prelude, and the row stream is a lazy generator first iterated after the prelude settles (`packages/git-cli/src/providers/graph.ts`). So a write between the two can only leave rows _newer_ than tips.
- The next incremental refresh re-enumerates those commits and rejects them on the date-boundary check (`fallback('date-boundary')`; row date is the committer date in date order), or falls back on a deleted or non-fast-forward ref.

That date-boundary fallback fired in 6 of 6 75 ms bursts. **It is the only thing between that pattern and a duplicated row. Do not relax it** without a proof and a DTO comparison.

## Prototype 3: core boundary proof

**What it does.** When exactly one ref moved, it is the view's own HEAD branch, and it advanced by one commit, one `git log --boundary --decorate=full` replaces three processes: the ancestor check (`merge-base`), the new-commit enumeration and the re-read of the old tip's row.

**Correctness: holds, by reading.**

- Fast-forward is proven by the new commit's single parent being the old tip, not assumed.
- It checks the decorations it read (new tip is `HEAD -> <branch>`, old tip no longer is), so a move between the tip read and this walk drops to the old path.
- The date-boundary check still runs on the result.
- The parser uses the same full-refname decoration as the existing graph parser (`logParser.ts`).

**Evidence** (`boundary-proof/`, checked in the raw files).

- 10 paired updates, arm order alternating, all 10 eligible and proven. Wall time 47.4 → 38.7 ms median; candidate faster in all 10.
- Process counts were recorded per run. The clean saving is 2 per update: `merge-base`, `log-new` and `log-decorate-affected` become one `log-boundary`.
- The 70 → 50 total is right, but single pairs are confounded: whichever arm runs first after a commit pays two cache-miss processes (`symbolic-ref`, `worktree`), so pairs read 8 vs 4 or 6 vs 6. The same skews single-pair timings; the direction holds in both orders.
- 25 scenario pairs gave identical graph DTOs (except generation ids), including a backdated commit, a merge, a forced rewind and a sibling worktree's commit.
- Linux only, git 2.56.1, 133 linked worktrees, 9,000 commits. Process spawn costs far more on Windows, so the saving should be larger there. Unmeasured.

**Limits.**

- **Narrow eligibility.** Any stash entry in the repo disables it (stashes are shared across worktrees). So does any hidden-ref pattern, a shallow clone, a replace ref, a second moved or new ref, more than one new commit, or a commit on a branch other than the view's own HEAD (the sibling-worktree run confirms: 6 processes in both arms). Real-world hit rate is unknown and may be low.
- **One case costs more.** If the boundary walk is discarded outright (decoration mismatch, non-zero exit), the old three processes still run: 4 against 3. When the proof merely fails, the walk stands in for the enumeration and the count is equal.
- Does nothing for bursts.
- It removed comments that state outside constraints (exclusions go over stdin because Windows caps argv at about 32K; the bounded fan-out for mass ref moves). Those should come back, tagged `KEEP:`.
- Ships to the GitLens extension's graph too.

**Strongest objection.** Eligibility is so narrow that the saving may round to zero for anyone with a stash, while adding a second route through the most intricate check in the graph.

**Conditions to land.**

- Measure the hit rate over a real session.
- Test whether the stash exclusion is needed (stash tips are already excluded from the walk); drop it if not.
- Restore the two constraint comments as `KEEP:`.
- Time it on Windows.
- Run the GitLens graph suite.
- Land it into `core` as its own PR.

**Would change the verdict.** A hit rate under roughly 20% of refreshes in a normal day.

## Simpler alternatives

- **Do nothing about latency.** Recommended until someone shows a wait.
- **Cut reads per update instead (leads, not verified).** In Kepler, one consumer endpoint accounted for 12 of the 22 backend git requests per primary commit. Core's repository event already names the refs that moved, so panels that show none of them need not refetch.
- **If latency is wanted later, no core change is needed to try it.** A host can pass a shorter `delayMs` to `RepositoryWatchSession.subscribe`; the session uses the shortest subscriber delay. The catch: own-write echo recognition (`isOwnReport` in `watchSession.ts`) uses the same effective delay, so separating the two is a few lines in core. It has the same extra-reads-on-bursts cost as prototype 1, so it also loses on the yardstick today.
