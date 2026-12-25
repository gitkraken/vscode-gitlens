# Hand-off: ref-watch and graph-refresh prototypes

**Drop this folder (the last commit of the PR) before merging anything.** It exists so the evidence outlives the sessions and accounts that produced it. Its JSON and NDJSON files are the raw measurement output, committed byte-for-byte and unformatted.

Start with `review.md`: the adversarial review, the verdicts and the conditions for landing.

## Files

| Path                               | What it is                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review.md`                        | The review of all three prototypes, with verdicts, objections and what would change them                                                                                                                                                                                                                                          |
| `leading-ref-watch/v0.66.0.patch`  | Commit 1 as it was measured against, on core v0.66.0 (`53fe01289`, from before `core` was force-pushed; its twin on today's `core` is `d3b5a22a3`). The commit in this PR is the same change rebased onto v0.72.0                                                                                                                 |
| `leading-ref-watch/benchmark.json` | Kepler UI benchmark of commit 1. `variants.<arm>.<case>` holds `samples`, `medians` and per-trial `measurements`. Arms: `baseline` (core 0.66.0), `qualified` (the 120 ms prototype) and `immediate` (an earlier variant that published without a quiet period, rejected). The top-level keys of the same names describe each arm |
| `boundary-proof/v0.66.0.patch`     | Commit 2 as measured, on core v0.66.0                                                                                                                                                                                                                                                                                             |
| `boundary-proof/checks.json`       | Summary of the boundary-proof measurement: paired timings, git process counts, the 25 DTO pairs checked, test counts, and SHA-256 of the two NDJSON files                                                                                                                                                                         |
| `boundary-proof/timing.ndjson`     | One line per measured refresh: wall and CPU time, refresh path, whether the boundary proof ran, and every git process with its timing                                                                                                                                                                                             |
| `boundary-proof/dto.ndjson`        | The graph DTO each arm produced for each scenario, for the equality check                                                                                                                                                                                                                                                         |

## How the numbers were taken

**`leading-ref-watch/benchmark.json`.** Kepler's Linux Chromium build, with seven task panels open beside the worktree git graph. Each case applies a real git mutation from outside the app and stops the clock once the expected commit or ref is visible in the viewport. Durations are milliseconds. "Git requests" count the app's HTTP requests to its own backend, not git processes. Single commits are timed from `git commit` returning; bursts from the last write. Each trial records host CPU pressure, which is machine-wide. n=5 for isolated ref writes, n=3 otherwise. The measured core build was `012261a…`, before the polled-report exclusion was added to commit 1.

**`boundary-proof/`.** Kepler's backend graph read driving core's graph provider, timed without any UI. A fixture with 133 linked worktrees and 9,000 commits, 500 loaded rows, git 2.56.1 on Linux. Base `53fe01289` (v0.66.0) against candidate `6c5ba5ec2` (commit 2 on v0.66.0). Each "pair" times both arms on the same commit, alternating which arm runs first. Whichever runs first also pays two cache misses (`symbolic-ref`, `worktree`), so compare process kinds, not single-pair totals. The clean difference is `merge-base`, `log-new` and `log-decorate-affected` becoming one `log-boundary`.

## Not kept here

The host-side prototype (prototype 2 in `review.md`), Kepler's opt-in for commit 1, and the Kepler UI benchmark of prototype 2 are Kepler code and data. They are kept in GitKraken's internal Kepler repository, not in this public one.
