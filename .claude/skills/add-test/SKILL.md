---
name: add-test
description: Write unit or E2E (Playwright) tests for GitLens code. Use when asked to add, write or extend a test or spec, cover a feature or fix with tests, add a regression test for a bug, or raise coverage — also before adding a test to an existing spec, and when rewriting a flaky one. Not for reviewing tests, or for only running them or reading their results (see docs/testing.md).
---

# /add-test - Generate Tests

## Usage

```
/add-test [type] [target]
```

- `type` — `unit` (default) or `e2e`
- `target` — File path or feature name to test

Pick the lowest level that can catch the bug: `e2e` only when the behavior needs a real editor, or an integration that runs end to end (the UI, or the GK CLI calling the extension host over IPC).

Then read the reference for the type — it has the template, the rules and the commands:

- `unit` → [references/unit.md](references/unit.md)
- `e2e` → [references/e2e.md](references/e2e.md)

## Workflow

1. **Read the target** and the nearest existing tests. Extend a test file that already covers the area before creating a new one.
2. **Name the behavior** each test protects, and what would break it. Assert the result a user or caller sees, not that a call returned.
3. **Write the test** from the reference's template.
4. **Run it and see it pass.** Check that the output lists your test: a filter that matches nothing can exit cleanly, and `0 passing` is not a pass.
5. **Break the behavior and see it fail.** Temporarily change the product code the test protects (for a bug fix, undo the fix), rebuild what the test runs against, and run it again. It has to fail on your assertion, not on a timeout in setup. A test that still passes checks nothing: fix the test. When it covers several behaviors, break each one separately. Then restore the code, rebuild, and see it pass again.
6. **Check the code:** `pnpm exec oxfmt <file>`, then `pnpm run check`.
7. **Report** what you ran, and the failure message from step 5. If you couldn't run a step, say so.

Running, debugging and CI behavior: [docs/testing.md](../../../docs/testing.md).
