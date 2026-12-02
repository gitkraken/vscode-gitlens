---
name: commit
description: Create well-formatted git commits following GitLens conventions
---

# /commit - Create Git Commit

Create a well-formatted git commit following GitLens conventions.

## Usage

```
/commit [message]
```

## Commit Message Format

- Use future-oriented manner, third-person singular present tense
- Verbs: **Adds**, **Fixes**, **Improves**, **Updates**, **Removes**, **Refactors**, **Changes**
- First line under 72 characters

Examples:

```
Adds support for custom autolinks for Jira - fixes #1234
Fixes graph not rendering when switching repositories
Improves performance of commit signature detection
Refactors git provider initialization
```

### Referencing issues

There are three styles. The first two close the issue when the commit reaches `main`; the third only links it.

- **Prefix:** start the first line with `Fixes #1234 - ` or `Closes #1234 - `, then the usual subject.

  ```
  Fixes #1234 - Adds support for custom autolinks for Jira
  ```

- **Suffix:** end the first line with ` - fixes #1234` or ` - closes #1234`.

  ```
  Adds support for custom autolinks for Jira - fixes #1234
  ```

- **Body:** keep the first line plain and reference the issue after it, e.g. `Refs #1234`. Use this when the commit relates to an issue but doesn't close it, and to reference related issues and pull requests liberally.

  ```
  Adds actions to show commits hidden by ref patterns

  Refs #1234
  ```

Either closing style must still keep the first line under 72 characters.

## Workflow

1. **Check status**: `git status` (never use `-uall`)
2. **Review changes**: `git diff --cached` and `git diff`
3. **Check added comments**: list the comment lines the change adds (`git diff HEAD -U0 | grep -E '^\+\s*(//|/\*|\*)'`) — the grep misses end-of-line comments, so scan the diff for those too — and delete each one that has no `HACK:`, `KEEP:`, `SEE:` or `TODO:` tag and isn't read by a tool, per `docs/coding-standards.md` § Comments
4. **Check CHANGELOG**: If changes are user-facing, ensure they have a CHANGELOG entry (use `/audit-commits` for CHANGELOG format)
5. **Stage files** — specific files, not `git add -A`
6. **Generate message** if none provided — analyze changes, determine type, draft message, confirm with user
7. **Commit** using HEREDOC format with Co-Authored-By trailer
8. **Verify**: `git status` and `git log -1`

## Pre-commit Hook Failures

1. Do NOT use `--amend` (the failed commit never happened — amend would modify the previous commit)
2. Fix the reported issues
3. Re-stage fixed files
4. Create a NEW commit

## Safety

- Never use `--force` or `--no-verify`
- Never amend unless explicitly requested
- Verify no sensitive files are staged (.env, credentials)
