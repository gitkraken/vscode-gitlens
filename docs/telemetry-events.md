# GitLens Telemetry

> This is a generated file. Do not edit.

## Global Attributes

> Global attributes are sent (if available) with every telemetry event

```typescript
{
  'env': string,
  'extensionId': string,
  'extensionMode': string,
  'extensionVersion': string,
  'language': string,
  'machineId': string,
  'platform': string,
  'sessionId': string,
  'vscodeEdition': string,
  'vscodeHost': string,
  'vscodeRemoteName': string,
  'vscodeShell': string,
  'vscodeUIKind': string,
  'vscodeVersion': string

  'global.account.createdOn': string,
  'global.account.id': string,
  'global.account.verified': boolean,
  // Comma-joined, sorted, lowercased names of CLI agents the GitKraken CLI reports as detected (e.g. `claude-cli,codex`); empty when none, absent when unknown
  'global.agents.cli.ids': string,
  // Comma-joined, sorted, lowercased ids of installed agent extensions
  'global.agents.extensions.ids': string,
  // The host IDE's built-in chat, by host id (e.g. `code`, `cursor`); absent when the host has none GitLens supports
  'global.agents.ideChat': string,
  // JSON map of agent id to version (sorted keys), for agents whose version is known
  'global.agents.versions': string,
  'global.cloudIntegrations.connected.count': number,
  'global.cloudIntegrations.connected.ids': string,
  'global.debugging': boolean,
  // Cohort number between 1 and 100 to use for percentage-based rollouts
  'global.device.cohort': number,
  'global.enabled': boolean,
  // JSON map of feature flags as fetched — except the A/B keys (`glensGraphGateIntroVideo`, `glensWelcomeInEditor`), which report the arm the user was actually EXPOSED to
  'global.featureFlags': string,
  'global.folders.count': number,
  'global.folders.schemes': string,
  'global.gk.mcp.registrationCompleted': boolean,
  'global.install': boolean,
  'global.prerelease': boolean,
  'global.providers.count': number,
  'global.providers.ids': string,
  'global.repositories.count': number,
  'global.repositories.hasConnectedRemotes': boolean,
  'global.repositories.hasRemotes': boolean,
  'global.repositories.hasRichRemotes': boolean,
  'global.repositories.remoteProviders': string,
  'global.repositories.schemes': string,
  'global.repositories.visibility': 'local' | 'mixed' | 'private' | 'public',
  'global.repositories.withHostingIntegrations': number,
  'global.repositories.withHostingIntegrationsConnected': number,
  'global.repositories.withRemotes': number,
  'global.subscription.actual.bundle': boolean,
  'global.subscription.actual.cancelled': boolean,
  'global.subscription.actual.expiresOn': string,
  'global.subscription.actual.id': 'advanced' | 'community' | 'community-with-account' | 'enterprise' | 'pro' | 'student' | 'teams',
  'global.subscription.actual.nextTrialOptInDate': string,
  'global.subscription.actual.organizationId': string,
  'global.subscription.actual.startedOn': string,
  'global.subscription.actual.trialReactivationCount': number,
  'global.subscription.effective.bundle': boolean,
  'global.subscription.effective.cancelled': boolean,
  'global.subscription.effective.expiresOn': string,
  'global.subscription.effective.id': 'advanced' | 'community' | 'community-with-account' | 'enterprise' | 'pro' | 'student' | 'teams',
  'global.subscription.effective.nextTrialOptInDate': string,
  'global.subscription.effective.organizationId': string,
  'global.subscription.effective.startedOn': string,
  'global.subscription.effective.trialReactivationCount': number,
  'global.subscription.featurePreviews.graph.day': number,
  [`global.subscription.featurePreviews.graph.day.${number}.startedOn`]: string,
  'global.subscription.featurePreviews.graph.startedOn': string,
  'global.subscription.featurePreviews.graph.status': 'active' | 'eligible' | 'expired',
  // Promo discount code associated with the upgrade
  'global.subscription.promo.code': string,
  // Promo key (identifier) associated with the upgrade
  'global.subscription.promo.key': string,
  'global.subscription.state': -1 | 0 | 1 | 2 | 3 | 4 | 5 | 6,
  'global.subscription.stateString': 'free' | 'paid' | 'trial' | 'trial-expired' | 'trial-reactivation-eligible' | 'unknown' | 'verification',
  'global.upgrade': boolean,
  'global.upgradedFrom': string,
  'global.workspace.isTrusted': boolean
}
```

## Events

### account/validation/failed

> Sent when account validation fails

```typescript
{
  'account.id': string,
  'code': string,
  'exception': string,
  'statusCode': number
}
```

### activate

> Sent when GitLens is activated

```typescript
{
  'activation.elapsed': number,
  'activation.mode': string,
  [`config.${string}`]: string | number | boolean
}
```

### agents/hookInstalled

> Sent when an agent hook is installed

```typescript
{
  'agent.provider': string
}
```

### agents/hooks/setup/completed

> Sent when an install-all/uninstall-all hooks operation (`gitlens.agents.installHooks` /
> `uninstallHooks` / the per-agent variants) completes across its target agents

```typescript
{
  'agents.failed': string,
  'agents.succeeded': string,
  'operation': 'install' | 'uninstall',
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees'
}
```

### agents/hookUninstalled

> Sent when an agent hook is uninstalled

```typescript
{
  'agent.provider': string
}
```

### agents/permission/resolved

> Sent when a permission request is resolved

```typescript
{
  'agent.provider': string,
  'permission.decision': string,
  'permission.tool': string
}
```

### agents/session/archived

> Sent when an ended agent session is archived (dismissed) via the CLI

```typescript
{
  'agent.provider': string
}
```

### agents/session/ended

> Sent when an agent session ends

```typescript
{
  'agent.provider': string
}
```

### agents/session/started

> Sent when an agent session starts

```typescript
{
  'agent.provider': string
}
```

### agents/session/syncDiscrepancy

> Sent when a reconciliation poll (`list-sessions`) finds the polled session set differs from
> what the live IPC hook path had already tracked. In a single window this should be rare and
> usually means a hook event was dropped; a nonzero `sync.discovered` is expected in multi-window
> setups, where the machine-wide poll can surface a session owned by another window that never
> routed its hook events here — so don't treat every event as a dropped IPC signal

```typescript
{
  'agent.provider': string,
  // Sessions the poll reported alive that the live IPC path had not tracked.
  'sync.discovered': number,
  // Tracked sessions the poll no longer reports alive (teardown the live path missed).
  'sync.missing': number,
  // Total alive sessions reported by the poll.
  'sync.polled': number,
  // Total sessions tracked (from the live path) before the poll reconciled.
  'sync.tracked': number
}
```

### agents/sessionResumed

> Sent when a past agent session is resumed from its transcript

```typescript
{
  'agent.provider': string,
  // Where the resume was invoked from.
  'agent.resume.source': 'quickpick' | 'webview',
  // Where it landed — a terminal, or the agent's own editor extension.
  'agent.resume.target': 'extension' | 'terminal'
}
```

### ai/credits/addOnClicked

> Sent when the user takes the AI credit add-on purchase path — "Get More Credits" on the weekly AI
> usage-limit notification, or "Get more AI credits" on the Settings account panel's AI usage card

```typescript
{
  'organization.role': 'admin' | 'billing' | 'owner' | 'user'
}
```

### ai/credits/addOnDismissed

> Sent when the user dismisses the weekly AI usage-limit notification

```typescript
{
  'organization.role': 'admin' | 'billing' | 'owner' | 'user'
}
```

### ai/enabled

> Sent when AI is enabled

```typescript
void
```

### ai/explain

> Sent when explaining changes from wip, commits, stashes, patches, etc.

```typescript
{
  'changeType': 'branch' | 'commit' | 'compare' | 'draft-patch' | 'draft-stash' | 'draft-suggested_pr_change' | 'stash' | 'wip',
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'change',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

### ai/feedback

> Sent when a user provides feedback (rating and optional details) for an AI feature

```typescript
{
  'feature': string,
  'id': string,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'sentiment': 'helpful' | 'unhelpful',
  // The AI feature that feedback was submitted for
  'type': 'conflict-resolution' | 'explain-changes' | 'generate-changelog' | 'generate-commitMessage' | 'generate-commits' | 'generate-create-cloudPatch' | 'generate-create-pullRequest' | 'generate-searchQuery' | 'generate-stashMessage' | 'review-changes' | 'review-orient',
  // Custom feedback provided (if any)
  'unhelpful.custom': string,
  // Unhelpful reasons selected (if any) - comma-separated list of AIFeedbackUnhelpfulReasons values
  'unhelpful.reasons': string,
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number
}
```

### ai/generate

> Sent when generating summaries from commits, stashes, patches, etc.

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'changelog',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

or

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'commitMessage',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

or

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'commits',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

or

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'draftType': 'patch' | 'stash' | 'suggested_pr_change',
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'draftMessage',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

or

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'createPullRequest',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

or

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'resolveConflicts',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

or

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'searchQuery',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

or

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'type': 'stashMessage',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

### ai/review

> Sent when reviewing changes from wip, commits, or commit ranges

```typescript
{
  'config.largePromptThreshold': number,
  'config.usedCustomInstructions': boolean,
  // Groups every request of one AI session — the whole user-facing task. Set by conflict resolution (`type: 'resolveConflicts'`) and by Graph compose (`type: 'commits'`, and `'commitMessage'` for a message regenerated inside a compose); absent on every other feature, whose requests are one-per-task anyway. Counting distinct IDs (filtered by `type`) is how usage is measured for both — the event count itself can't be, since one session is many round-trips: an agentic loop for resolution, and the library's validation retries plus the user's refines and per-commit message regenerations for compose. Note a compose session's IDs therefore span two `type`s, so counting sessions means counting distinct IDs across both rather than per `type`. For per-operation counts use `autoRebase/step/resolved` (automatic resolution), `graphDetails/resolve/generateResolutions/completed` (the resolve panel), and `graphDetails/compose/applyPlan/completed` (compose). Two caveats. An escalated rebase's ID is deliberately adopted by the resolve panel that finishes it, so a single ID can carry requests from both paths and distinct-ID counts can't be split cleanly on `source.detail`. And a compose ID survives a generate that errored or was cancelled, so the user's retry continues it — a distinct ID counts one compose session, not one plan produced.
  'conversationId': string,
  'correlationId': string,
  'customInstructions.commitMessage.setting.length': number,
  'customInstructions.commitMessage.setting.used': boolean,
  'customInstructions.length': number,
  'customInstructions.setting.length': number,
  'customInstructions.setting.used': boolean,
  'customInstructions.used': boolean,
  'diff.files.count': number,
  'diff.hash': string,
  'diff.hunks.count': number,
  'diff.lines.count': number,
  'duration': number,
  'failed': boolean,
  'failed.cancelled.reason': 'large-prompt',
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'error' | 'user-cancelled',
  'id': string,
  'input.length': number,
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string,
  'output.length': number,
  'retry.count': number,
  'reviewMode': 'orient' | 'single-pass' | 'two-pass',
  'reviewType': 'commit' | 'compare' | 'wip',
  'type': 'review',
  'usage.completionTokens': number,
  'usage.limits.limit': number,
  'usage.limits.resetsOn': string,
  'usage.limits.used': number,
  'usage.promptTokens': number,
  'usage.totalTokens': number,
  'warning.exceededLargePromptThreshold': boolean,
  'warning.promptTruncated': boolean
}
```

### ai/switchModel

> Sent when switching ai models

```typescript
{
  'model.id': string,
  'model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'model.provider.name': string
}
```

or

```typescript
{
  'failed': true
}
```

### aiAllAccess/bannerDismissed

> Sent when user dismisses the AI All Access banner

```typescript
void
```

### aiAllAccess/opened

> Sent when user opens the AI All Access page

```typescript
void
```

### aiAllAccess/optedIn

> Sent when user opts in to AI All Access

```typescript
void
```

### allowedSigners/closed

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### allowedSigners/showAborted

```typescript
{
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### allowedSigners/shown

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### associateIssueWithBranch/action

> Sent when the user chooses to manage integrations

```typescript
{
  'instance': number,
  'action': 'connect' | 'manage',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### associateIssueWithBranch/issue/action

> Sent when the user takes an action on an issue

```typescript
{
  'instance': number,
  'action': 'soft-open',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  [`item.${string}`]: string | number | boolean,
  'items.count': number
}
```

### associateIssueWithBranch/issue/chosen

> Sent when the user chooses an issue to associate with the branch in the second step

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  [`item.${string}`]: string | number | boolean,
  'items.count': number
}
```

### associateIssueWithBranch/open

> Sent when the user opens Start Work; use `instance` to correlate an Associate Issue with Branch "session"

```typescript
{
  'instance': number,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual'
}
```

### associateIssueWithBranch/opened

> Sent when the launchpad is opened; use `instance` to correlate an Associate Issue with Branch "session"

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### associateIssueWithBranch/steps/connect

> Sent when the user reaches the "connect an integration" step of Associate Issue with Branch

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### associateIssueWithBranch/steps/issue

> Sent when the user reaches the "choose an issue" step of Associate Issue with Branch

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### associateIssueWithBranch/title/action

> Sent when the user chooses to connect an integration

```typescript
{
  'instance': number,
  'action': 'connect',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### autoRebase/cancelled

> Sent when the user cancels an automatic rebase (the rebase is aborted)

```typescript
{
  // Time from run start in milliseconds
  'duration': number,
  // Conflicted steps recorded so far
  'steps.count': number,
  // `true` when the run took over an already-paused rebase
  'takeover': boolean
}
```

### autoRebase/completed

> Sent when an automatic rebase runs to completion

```typescript
{
  // What happened to the autostash at the end of the run
  'autostash': 'left-in-stash' | 'none' | 'reapplied',
  // Time from run start in milliseconds
  'duration': number,
  // Total conflicted files resolved across the run
  'files.count': number,
  // Conflicted steps recorded so far
  'steps.count': number,
  // Steps whose commit git dropped for being empty — the resolution left nothing to commit
  'steps.emptied.count': number,
  // `true` when the run took over an already-paused rebase
  'takeover': boolean
}
```

### autoRebase/escalated

> Sent when automation stops and hands off to the Resolve panel (low confidence, non-conflict pause, etc.)

```typescript
{
  // The configured minimum confidence for auto-applying
  'confidence.threshold': number,
  // Time from run start in milliseconds
  'duration': number,
  'reason': 'ai-unavailable' | 'continue-error' | 'edit-step' | 'external-modification' | 'low-confidence' | 'message-edit' | 'non-conflict-pause' | 'resolve-errors' | 'skipped-files' | 'step-cap' | 'stopped' | 'unexpected-error',
  // The step automation stopped at, when known
  'step': number,
  // Conflicted steps recorded so far
  'steps.count': number,
  // `true` when the run took over an already-paused rebase
  'takeover': boolean
}
```

### autoRebase/failed

> Sent when an automatic rebase fails unexpectedly

```typescript
{
  // Time from run start in milliseconds
  'duration': number,
  // Conflicted steps recorded so far
  'steps.count': number,
  // `true` when the run took over an already-paused rebase
  'takeover': boolean
}
```

### autoRebase/resumed

> Sent when the user re-engages automation on an escalated run, resuming the same session

```typescript
{
  // The escalated step being resumed, when known
  'step': number
}
```

### autoRebase/started

> Sent when an automatic (AI conflict resolution) rebase run starts — fresh or as a takeover of a paused rebase

```typescript
{
  // How the run was engaged: fresh rebase, takeover of a paused one, or a pre-start handoff from the Interactive Rebase Editor
  'mode': 'handoff' | 'started' | 'takeover',
  'takeover': boolean
}
```

### autoRebase/step/resolved

> Sent each time the automatic rebase resolves, applies, and stages a conflicted step

```typescript
{
  // Lowest AI confidence among the step's resolutions
  'confidence.min': number,
  'files.count': number,
  // Resolutions using the AI-merged strategy
  'result.strategy.ai.count': number,
  // Resolutions resolved as a deletion
  'result.strategy.deleted.count': number,
  // Resolutions resolved by taking the current/ours side
  'result.strategy.takeOurs.count': number,
  // Resolutions resolved by taking the incoming/theirs side
  'result.strategy.takeTheirs.count': number,
  // The rebase step (msgnum) that was resolved
  'step': number,
  'steps.total': number,
  // Repo-inspection tool calls the AI made across the step's resolutions
  'tools.calls.count': number,
  // Model round-trips across the step's resolutions (tool calls plus validation re-prompts)
  'tools.steps.count': number
}
```

### autoRebase/summary/shown

> Sent when the end-of-run summary is fetched for display

```typescript
{
  // Time from run start in milliseconds
  'duration': number,
  // Conflicted steps recorded so far
  'steps.count': number,
  // `true` when the run took over an already-paused rebase
  'takeover': boolean
}
```

### autoRebase/undo/completed

> Sent when a completed automatic rebase is rolled back

```typescript
void
```

### autoRebase/undo/refused

> Sent when an undo is refused (branch moved, dirty working tree, etc.)

```typescript
{
  // Why the undo was refused
  'reason': 'branch-changed' | 'branch-moved' | 'dirty' | 'no-record' | 'operation-in-progress' | 'unavailable'
}
```

### cli/discoveryFile/failed

> Sent when the CLI integration discovery file fails to be created

```typescript
{
  'error.message': string
}
```

### cli/install/failed

> Sent when a CLI install attempt fails

```typescript
{
  'attempts': number,
  'autoInstall': boolean,
  'error.message': string,
  'insiders': boolean,
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees'
}
```

### cli/install/started

> Sent when a CLI install attempt is started

```typescript
{
  'attempts': number,
  'autoInstall': boolean,
  'insiders': boolean,
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees'
}
```

### cli/install/succeeded

> Sent when a CLI install attempt succeeds

```typescript
{
  'attempts': number,
  'autoInstall': boolean,
  'insiders': boolean,
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees',
  'version': string
}
```

### cli/ipc/failed

> Sent when the CLI integration IPC server fails to start

```typescript
{
  'error.message': string
}
```

### cli/updateCore/completed

> Sent when a CLI update succeeds

```typescript
{
  'current': string,
  'previous': string
}
```

### cli/updateCore/failed

> Sent when a CLI update fails

```typescript
{
  'error.message': string,
  'previous': string
}
```

### cloudIntegrations/connected

> Sent when connected to one or more cloud-based integrations from gkdev

```typescript
{
  'integration.connected.ids': string,
  'integration.ids': string
}
```

### cloudIntegrations/connecting

> Sent when connecting to one or more cloud-based integrations

```typescript
{
  'integration.ids': string
}
```

### cloudIntegrations/disconnect/failed

> Sent when disconnecting a provider from the api fails

```typescript
{
  'code': number,
  'integration.id': string
}
```

### cloudIntegrations/getConnection/failed

> Sent when getting a provider token from the api fails

```typescript
{
  'code': number,
  'integration.id': string
}
```

### cloudIntegrations/getConnections/failed

> Sent when getting connected providers from the api fails

```typescript
{
  'code': number
}
```

### cloudIntegrations/hosting/connected

> Sent when a cloud-based hosting provider is connected

```typescript
{
  'hostingProvider.key': string,
  'hostingProvider.provider': 'github' | 'gitlab' | 'bitbucket' | 'azureDevOps' | 'bitbucket-server' | 'cloud-github-enterprise' | 'cloud-gitlab-self-hosted' | 'azure-devops-server' | 'jira' | 'linear' | 'trello' | 'asana' | 'jira-server'
}
```

### cloudIntegrations/hosting/disconnected

> Sent when a cloud-based hosting provider is disconnected

```typescript
{
  'hostingProvider.key': string,
  'hostingProvider.provider': 'github' | 'gitlab' | 'bitbucket' | 'azureDevOps' | 'bitbucket-server' | 'cloud-github-enterprise' | 'cloud-gitlab-self-hosted' | 'azure-devops-server' | 'jira' | 'linear' | 'trello' | 'asana' | 'jira-server'
}
```

### cloudIntegrations/issue/connected

> Sent when a cloud-based issue provider is connected

```typescript
{
  'issueProvider.key': string,
  'issueProvider.provider': 'github' | 'gitlab' | 'bitbucket' | 'azureDevOps' | 'bitbucket-server' | 'cloud-github-enterprise' | 'cloud-gitlab-self-hosted' | 'azure-devops-server' | 'jira' | 'linear' | 'trello' | 'asana' | 'jira-server'
}
```

### cloudIntegrations/issue/disconnected

> Sent when a cloud-based issue provider is disconnected

```typescript
{
  'issueProvider.key': string,
  'issueProvider.provider': 'github' | 'gitlab' | 'bitbucket' | 'azureDevOps' | 'bitbucket-server' | 'cloud-github-enterprise' | 'cloud-gitlab-self-hosted' | 'azure-devops-server' | 'jira' | 'linear' | 'trello' | 'asana' | 'jira-server'
}
```

### cloudIntegrations/refreshConnection/failed

> Sent when refreshing a provider token from the api fails

```typescript
{
  'code': number,
  'integration.id': string
}
```

### cloudIntegrations/refreshConnection/skippedUnusualToken

> Sent when a connection session has a missing expiry date
> or when connection refresh is skipped due to being a non-cloud session

```typescript
{
  'cloud': boolean,
  'integration.id': string,
  'reason': 'missing-expiry' | 'skip-non-cloud'
}
```

### cloudIntegrations/settingsOpened

> Sent when a user chooses to manage the cloud integrations

```typescript
{
  'integration.id': 'github' | 'gitlab' | 'bitbucket' | 'azureDevOps' | 'bitbucket-server' | 'cloud-github-enterprise' | 'cloud-gitlab-self-hosted' | 'azure-devops-server' | 'jira' | 'linear' | 'trello' | 'asana' | 'jira-server'
}
```

### codeSuggestionArchived

> Sent when a code suggestion is archived

```typescript
{
  // Named for compatibility with other GK surfaces
  'draftId': string,
  'provider': string,
  // Named for compatibility with other GK surfaces
  'reason': 'accepted' | 'committed' | 'rejected',
  // Named for compatibility with other GK surfaces
  'repoPrivacy': 'local' | 'private' | 'public',
  'repository.visibility': 'local' | 'private' | 'public'
}
```

### codeSuggestionCreated

> Sent when a code suggestion is created

```typescript
{
  // Named for compatibility with other GK surfaces
  'draftId': string,
  // Named for compatibility with other GK surfaces
  'draftPrivacy': 'invite_only' | 'private' | 'provider_access' | 'public',
  // Named for compatibility with other GK surfaces
  'filesChanged': number,
  'provider': string,
  // Named for compatibility with other GK surfaces
  'repoPrivacy': 'local' | 'private' | 'public',
  'repository.visibility': 'local' | 'private' | 'public',
  // Named for compatibility with other GK surfaces
  'source': 'reviewMode'
}
```

### codeSuggestionViewed

> Sent when a code suggestion is opened

```typescript
{
  // Named for compatibility with other GK surfaces
  'draftId': string,
  // Named for compatibility with other GK surfaces
  'draftPrivacy': 'invite_only' | 'private' | 'provider_access' | 'public',
  'provider': string,
  // Named for compatibility with other GK surfaces
  'repoPrivacy': 'local' | 'private' | 'public',
  'repository.visibility': 'local' | 'private' | 'public',
  // Named for compatibility with other GK surfaces
  'source': string
}
```

### command

> Sent when a GitLens command is executed

```typescript
{
  'command': string,
  'webview': string
}
```

or

```typescript
{
  'command': 'gitlens.gitCommands',
  'context.mode': string,
  'context.submode': string,
  'webview': string
}
```

### command/core

> Sent when a VS Code command is executed by a GitLens provided action

```typescript
{
  'command': string
}
```

### commit/signed

> Sent when a commit is signed

```typescript
{
  'format': 'gpg' | 'openpgp' | 'ssh' | 'x509'
}
```

### commit/signing/failed

> Sent when commit signing fails

```typescript
{
  'format': 'gpg' | 'openpgp' | 'ssh' | 'x509',
  'reason': 'gpgNotFound' | 'noKey' | 'passphraseFailed' | 'sshNotFound' | 'unknown'
}
```

### commit/signing/setup

> Sent when commit signing setup is completed

```typescript
{
  'format': 'gpg' | 'openpgp' | 'ssh' | 'x509',
  'keyGenerated': boolean
}
```

### commit/signing/setupWizard/opened

> Sent when commit signing setup wizard is opened

```typescript
{
  'alreadyConfigured': boolean
}
```

### commitDetails/closed

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### commitDetails/reachability/failed

> Sent when commit reachability fails to load

```typescript
{
  'duration': number,
  'failed.error': string,
  'failed.reason': 'git-error' | 'timeout' | 'unknown'
}
```

### commitDetails/reachability/loaded

> Sent when commit reachability is successfully loaded

```typescript
{
  'duration': number,
  'refs.count': number
}
```

### commitDetails/showAborted

```typescript
{
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### commitDetails/shown

> Sent when the Inspect view is shown

```typescript
{
  'context.autolinks': number,
  'context.config.autolinks.enabled': boolean,
  'context.config.autolinks.enhanced': boolean,
  'context.config.avatars': boolean,
  'context.config.files.compact': boolean,
  'context.config.files.icon': 'status' | 'type',
  'context.config.files.layout': 'auto' | 'list' | 'tree',
  'context.config.files.threshold': number,
  'context.config.pullRequests.enabled': boolean,
  'context.mode': 'commit',
  'context.pinned': boolean,
  'context.type': 'commit' | 'stash',
  'context.uncommitted': boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### extension/chunkLoad/failed

> Sent when a lazily-loaded webpack chunk fails to load — typically because VS Code
> background-upgraded the extension while the host kept running the old build

```typescript
{
  'error.code': string,
  'error.message': string
}
```

### extension/resourceUsage

> Hourly sampled resource usage, only while the window is focused

```typescript
{
  [`${string}.bytes`]: number,
  [`${string}.count`]: number,
  'extensionHost.memory.heapUsed.bytes': number
}
```

### gitCommand/conflict

> Sent when a conflict occurs while running a conflict-prone git command

```typescript
{
  'command': 'cherry-pick' | 'merge' | 'rebase' | 'revert' | 'stash-apply' | 'stash-pop'
}
```

### gitCommand/run

> Sent when a conflict-prone git command (merge, rebase, cherry-pick, revert, stash apply/pop) is run

```typescript
{
  'command': 'cherry-pick' | 'merge' | 'rebase' | 'revert' | 'stash-apply' | 'stash-pop'
}
```

### gitHealth/probe

> Sent when the Git Health cheap shape probe runs for a repo

```typescript
{
  // Whether the repo is "clearly large" per the banner gate
  'clearlyLarge': boolean,
  // Whether a commit-graph is present
  'commitGraph.present': boolean,
  // Extrapolated loose-object count
  'estimate.looseObjects': number,
  // Tracked-file count — a full/sparse index-entry count when usable, else the index-bytes proxy
  'estimate.trackedFiles': number,
  // Whether `estimate.trackedFiles` is the exact repository-wide count from a normal index
  'estimate.trackedFilesExact': boolean,
  // Number of ask-tier findings
  'findings.ask': number,
  // Number of auto-tier findings
  'findings.auto': number,
  // Total number of findings the report produced
  'findings.total': number,
  // Whether the repo is registered for system-scheduled maintenance
  'maintenanceRegistered': boolean,
  // Whether a multi-pack-index is present
  'multiPackIndex': boolean,
  // Whether Git is configured to use the multi-pack-index
  'multiPackIndex.enabled': boolean,
  // Total bytes of all pack files
  'packs.bytes': number,
  // Number of `*.pack` files in the object store
  'packs.count': number,
  // Number of pack files not represented by the active multi-pack-index
  'packs.outsideMultiPackIndex': number,
  // Loose refs found by the bounded files-backend probe
  'refs.loose': number,
  // Whether `refs.loose` is the complete count rather than the probe cap
  'refs.looseExact': boolean,
  // Whether the repository uses a promisor remote; undefined when unreadable
  'repository.partial': boolean,
  // Repository reference-storage backend
  'repository.refFormat': 'files' | 'reftable' | 'unknown',
  // Whether the local repository has an intentional shallow-history boundary; undefined when unreadable
  'repository.shallow': boolean,
  // Whether sparse checkout is enabled; undefined when config was unreadable
  'repository.sparseCheckout': boolean,
  // Whether sparse-index writes are enabled; undefined when config was unreadable
  'repository.sparseIndex': boolean,
  // Whether this worktree uses a split index; undefined when detection failed
  'repository.splitIndex': boolean,
  // Slow paged commit logs carrying per-commit file details
  'slowness.commitFiles': number,
  // Count of slow git commands observed for this repo — persisted across sessions, pruned after 30 days idle
  'slowness.count': number,
  // Slow history commands observed
  'slowness.history': number,
  // Slow object-lookup commands observed
  'slowness.objects': number,
  // Slow reference-iteration commands observed
  'slowness.refs': number,
  // Slow working-tree commands observed
  'slowness.worktree': number
}
```

### gitOptimizations/commitGraph/toggled

> Sent when the per-repo commit-graph maintenance toggle is switched from the Repository Health view

```typescript
{
  // The toggle's new state — `false` means the user opted this repo out of automatic commit-graph maintenance
  'enabled': boolean
}
```

### gitOptimizations/maintenance/run

> Sent when the auto-tier runs a `git maintenance run --task=…` one-shot (or "Run Maintenance Now")

```typescript
{
  // Whether Git's native auto condition was allowed to skip the task
  'auto': boolean,
  // Duration of the run in ms
  'duration': number,
  // Coarse duration bucket
  'duration.bucket': '1-5s' | '15-60s' | '5-15s' | '<1s' | '>60s',
  // The maintenance task that was invoked
  'task': 'commit-graph' | 'incremental-repack' | 'loose-objects' | 'pack-refs'
}
```

### gitOptimizations/optimization/applied

> Sent when a config-lever optimization is actually applied to a repo (auto tier or user-initiated)

```typescript
{
  // Duration of the apply in ms
  'duration': number,
  // Coarse duration bucket
  'duration.bucket': '1-5s' | '15-60s' | '5-15s' | '<1s' | '>60s',
  // The config lever that was applied
  'optimization': 'backgroundMaintenance' | 'fsmonitor' | 'manyFiles' | 'sparseIndex' | 'untrackedCache',
  // Which tier applied it — `auto` is the silent daily pass, `ask` is user-initiated
  'tier': 'ask' | 'auto'
}
```

### graph/action/jumpTo

> Sent when the user clicks the Focus Branch header button on the Commit Graph (plain-click focuses the current branch; alt-click opens the branch picker)

```typescript
{
  'alt': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/action/openRepoOnRemote

> Sent when the user lands on a reference with the Commit Graph's type-ahead reference finder

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/action/refFind

> Sent when the user clicks on the "Jump to HEAD"/"Jump to Reference" (alt) header button on the Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Which kind of reference was landed on.
  'kind': 'head' | 'remote' | 'tag' | 'wip',
  // Whether the reference's commit had to be paged in first (the Enter-to-fetch path).
  'loaded': boolean,
  // Whether the query used `/` path segments (e.g. `d/f/foo`) rather than a plain substring.
  'segmented': boolean,
  // How the finder was opened — tells us whether the header button is carrying its own discovery.
  'source': 'button' | 'shortcut',
  // Terms in the query, as a proxy for how much typing it took to converge. NOT the query itself.
  'terms': number
}
```

### graph/action/sidebar

> Sent when the user clicks on the "Open Repository on Remote" header button on the Commit Graph

```typescript
{
  'action': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/agents/filtered

> Sent when the sidebar agents filter toggles between empty and non-empty (not on every keystroke)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'filter.length': number,
  'hasFilter': boolean,
  'sessions.count': number
}
```

### graph/agents/headerAction

> Sent when the user clicks a header action in the sidebar agents panel

```typescript
{
  'action': 'refresh' | 'startAgentSession' | 'startAgentSessionWith' | 'startReview' | 'startWork',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/agents/layoutToggled

> Sent when the user toggles the tree/list layout in the sidebar agents panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree',
  'sessions.count': number
}
```

### graph/agents/permissionResolved

> Sent when the user resolves a permission (Allow/Deny/Always Allow) from the sidebar agents panel

```typescript
{
  'alwaysAllow': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'decision': 'allow' | 'deny',
  'permission.kind': string
}
```

### graph/agents/sessionAction

> Sent when the user clicks Open/Resume Session or View Plan on a session, or Open Terminal on a worktree group, in the sidebar agents panel

```typescript
{
  'action': 'openInKepler' | 'openPlanFile' | 'openSession' | 'openTerminal' | 'resumeSession',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/agents/sessionSelected

> Sent when the user clicks an agent session leaf in the sidebar agents panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree',
  'session.category': 'ended' | 'idle' | 'needs-input' | 'working',
  'session.hasPendingPermission': boolean,
  'session.phase': string,
  'session.sameRepo': boolean
}
```

### graph/agents/showEndedToggled

> Sent when the user toggles ended (past) sessions on/off in the sidebar agents panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'enabled': boolean,
  // Ended session count BEFORE the toggle takes effect
  'sessions.ended.count': number
}
```

### graph/agents/shown

> Sent when the Agents sidebar panel becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // `undefined` when the connect empty state is not shown
  'emptyState.reason': 'agents-unconnected' | 'agents-undetected',
  'emptyState.shown': boolean,
  // `undefined` when the agents feature is unavailable
  'hooks.agentsCount': number,
  // `undefined` when the agents feature is unavailable
  'hooks.agentsInstalledCount': number,
  'layout': 'list' | 'tree',
  'sessions.count': number,
  'sessions.ended.count': number,
  'sessions.idle.count': number,
  'sessions.needsInput.count': number,
  'sessions.working.count': number
}
```

### graph/autoFetch

> Sent when GitLens auto-fetch fires a `git fetch` for the visible Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'intervalSeconds': number,
  'sinceLastFetchedMs': number
}
```

### graph/branches/branchAction

> Sent when the user invokes an action on a branch item, via inline hover-icon or right-click context menu (see `location`)

```typescript
{
  'action': 'changeUpstream' | 'compareWithHead' | 'compareWithWorking' | 'delete' | 'fetch' | 'merge' | 'openWorktree' | 'openWorktreeInNewWindow' | 'publish' | 'pull' | 'push' | 'rebaseOntoBranch' | 'rebaseOntoUpstream' | 'rename' | 'reset' | 'setUpstream' | 'switch',
  'alt': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Where the action was invoked from — hover-icon (inline) vs the right-click context menu
  'location': 'contextMenu' | 'inline'
}
```

### graph/branches/branchSelected

> Sent when the user clicks a branch leaf in the sidebar branches panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'hasUpstream': boolean,
  'hasWorktree': boolean,
  'isCurrent': boolean,
  'isStarred': boolean
}
```

### graph/branches/filtered

> Sent when the user types in the filter box in the sidebar branches panel

```typescript
{
  // Total branches in the panel (the filter corpus), NOT the number of matches — matching happens inside the tree component and the match count isn't surfaced.
  'branches.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'filter.length': number,
  'hasFilter': boolean
}
```

### graph/branches/headerAction

> Sent when the user clicks a header action (Switch to Branch, Create Branch, Refresh) in the sidebar branches panel

```typescript
{
  'action': 'createBranch' | 'refresh' | 'switchToBranch',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/branches/layoutToggled

> Sent when the user toggles the tree/list layout in the sidebar branches panel

```typescript
{
  'branches.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree'
}
```

### graph/branches/shown

> Sent when the Branches sidebar panel becomes visible

```typescript
{
  'branches.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree'
}
```

### graph/branches/showRemoteBranchesToggled

> Sent when the user toggles remote branches on/off in the sidebar branches panel

```typescript
{
  // Branch count BEFORE the toggle takes effect — the panel refetches asynchronously
  'branches.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'enabled': boolean
}
```

### graph/branchesVisibility/changed

> Sent when the user changes the "branches visibility" on the Commit Graph

```typescript
{
  'branchesVisibility.new': 'agents' | 'all' | 'current' | 'favorited' | 'smart',
  'branchesVisibility.old': 'agents' | 'all' | 'current' | 'favorited' | 'smart',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/closed

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/coachMark

> Sent when a contextual coach mark (feature how-to) is shown or dismissed on the Commit Graph

```typescript
{
  'action': 'actioned' | 'dismissed' | 'shown',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Which coach mark (`GraphCoachMarkType`)
  'key': string,
  // How the mark was shown — state-triggered (`auto`) or re-opened from its lightbulb (`lightbulb`)
  'trigger': 'auto' | 'lightbulb'
}
```

### graph/columns/changed

> Sent when the user changes the columns on the Commit Graph

```typescript
{
  [`column.${string}.grouped`]: string | boolean,
  [`column.${string}.isHidden`]: boolean,
  [`column.${string}.mode`]: 'bar' | 'bipolar' | 'compact' | 'numbers' | 'squares',
  [`column.${string}.order`]: number,
  [`column.${string}.width`]: number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/command

> Sent when a Commit Graph command is executed

```typescript
{
  'command': string,
  'webview': string
}
```

### graph/feedback/opened

> Sent when the Send Feedback dialog is opened from the Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Which entry point opened the dialog.
  'source': 'account' | 'toolbar'
}
```

### graph/feedback/submitted

> Sent when the Send Feedback dialog is submitted

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether a prefilled GitHub issue was opened (bug reports only — opened even on a failed send).
  'issueOpened': boolean,
  // Whether the feedback record reached the GitKraken events intake.
  'outcome': 'failed' | 'success',
  'type': 'bug_report' | 'feature_request' | 'general'
}
```

### graph/filters/changed

> Sent when the user changes the filters on the Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'key': string,
  'value': boolean
}
```

### graph/filters/cleared

> Sent when the user clears all filters on the Commit Graph

```typescript
{
  'cleared.branchesVisibility': boolean,
  'cleared.excludeRefs': boolean,
  'cleared.excludeTypes': boolean,
  'cleared.includeOnlyRefs': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/gitHealth/banner/dismissed

> Sent when the user dismisses the Git Health banner strip

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Count of suggested optimizations advertised
  'findings.suggested': number,
  // Which evidence family armed the banner
  'reason': 'large' | 'slowness'
}
```

### graph/gitHealth/banner/opened

> Sent when the user opens Repository Health from the banner strip

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Count of suggested optimizations advertised
  'findings.suggested': number,
  // Which evidence family armed the banner
  'reason': 'large' | 'slowness'
}
```

### graph/gitHealth/banner/shown

> Sent when the Git Health banner strip is shown in the Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Count of suggested optimizations advertised
  'findings.suggested': number,
  // Which evidence family armed the banner
  'reason': 'large' | 'slowness'
}
```

### graph/gitHealth/branchCleanup/completed

> Sent when a branch and worktree cleanup run in Repository Health finishes (completed or cancelled)

```typescript
{
  'cancelled': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'items.deleted': number,
  'items.failed': number,
  'items.skipped': number,
  'remotes.deleted': number,
  'remotes.failed': number,
  'remotes.skipped': number
}
```

### graph/gitHealth/closed

> Sent when the Graph leaves Repository Health display mode (close button, sidebar rail, external search request, etc.)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'tab': 'branches' | 'optimizations' | 'overview'
}
```

### graph/gitHealth/shown

> Sent when the Repository Health display mode becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'tab': 'branches' | 'optimizations' | 'overview'
}
```

### graph/gitHealth/tabChanged

> Sent when the user switches tabs in Repository Health

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'tab.new': 'branches' | 'optimizations' | 'overview',
  'tab.old': 'branches' | 'optimizations' | 'overview'
}
```

### graph/intro/shown

> Sent when the one-time Graph intro (welcome + optional layout prompt) is shown on first entry

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // True when the layout sub-section (Side Bar vs. Bottom Panel) was shown alongside the welcome
  'withLayoutOptions': boolean
}
```

### graph/jump/failed

> Sent when a Commit Graph jump (a ref pill, sidebar/overview select, search step, host-initiated
> reveal, …) settles without landing on its row and shows the jump-feedback toast

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // The classified failure kind — a hidden row's sub-reason when applicable (`refPattern` when the `gitlens.hiddenRefPatterns` setting hides the commit), else the top-level kind (`not-found`, `invalid-ref`, `first-parent`, `timeout`, `error`).
  'reason': string,
  // Diagnostic origin of the navigation that failed (a `GraphNavigationSource`, or `'host'` for a host-initiated reveal that never resolved its ref).
  'source': string
}
```

### graph/kanban/closed

> Sent when the Graph leaves Kanban display mode (close button, sidebar rail, etc.)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/kanban/permissionResolved

> Sent when the user resolves a permission (Allow/Deny or Approve/Reject) from a kanban session card

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'decision': 'allow' | 'deny',
  'permission.kind': string
}
```

### graph/kanban/sessionAction

> Sent when the user clicks Open/Resume Session or View Plan on a kanban session card

```typescript
{
  'action': 'openInKepler' | 'openPlanFile' | 'openSession' | 'resumeSession',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/kanban/sessionSelected

> Sent when the user clicks a session card in the Agent Kanban to open its worktree WIP

```typescript
{
  'column': 'idle' | 'inactive' | 'needs-input' | 'working',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'session.category': 'ended' | 'idle' | 'needs-input' | 'working',
  'session.hasPendingPermission': boolean,
  'session.phase': string,
  'session.sameRepo': boolean
}
```

### graph/kanban/shown

> Sent when the Agent Kanban becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'sessions.count': number,
  'sessions.idle.count': number,
  'sessions.inactive.count': number,
  'sessions.needsInput.count': number,
  'sessions.working.count': number
}
```

### graph/layoutPrompt/choice

> Sent when the user answers (or closes) the one-time layout-choice prompt

```typescript
{
  // `dismissed` = closed the prompt without choosing (keeps the current layout, never re-asks)
  'choice': 'dismissed' | 'panel' | 'sidebar',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/minimap/day/selected

> Sent when the user selects (clicks on) a day on the minimap on the Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/overview/action

> Sent when the user invokes an action item on a Graph Overview branch card

```typescript
{
  // Whether the user held Alt/Shift to swap to the alt action
  'alt': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Where on the card the action was invoked
  'location': 'hover' | 'inline',
  'name': 'compareWithHead' | 'compareWithPr' | 'compareWithWorking' | 'fetch' | 'openChanges' | 'openPrChanges' | 'openWorktree' | 'other' | 'publishBranch' | 'publishRepository' | 'pull' | 'push' | 'switch',
  // Which surface the hover was anchored on (always `overview` for `location: 'inline'`)
  'surface': 'overview' | 'wip-bar'
}
```

### graph/overview/branchSelected

> Sent when the user clicks a branch card to scope the graph to that branch

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the branch has associated issues or autolinks
  'hasIssues': boolean,
  // Whether the branch has an associated pull request
  'hasPr': boolean,
  // Whether the branch has uncommitted working tree changes
  'hasWip': boolean,
  // Whether the branch is the currently opened (active) branch
  'isActive': boolean,
  // Whether the branch is checked out in a worktree
  'isWorktree': boolean
}
```

### graph/overview/hoverShown

> Sent when the rich hover popover opens for the first time on a branch card

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the branch has active agent sessions
  'hasAgents': boolean,
  // Whether the branch has associated issues or autolinks
  'hasIssues': boolean,
  // Whether the branch has an associated pull request
  'hasPr': boolean,
  // Whether the branch has uncommitted working tree changes
  'hasWip': boolean,
  // Whether the branch is the currently opened (active) branch
  'isActive': boolean,
  // Whether the branch is checked out in a worktree
  'isWorktree': boolean,
  // Which surface the hover was anchored on
  'surface': 'overview' | 'wip-bar'
}
```

### graph/overview/linkClicked

> Sent when the user clicks a PR or issue link in the Graph Overview hover popover

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Which surface the hover was anchored on
  'surface': 'overview' | 'wip-bar',
  // Type of external link clicked
  'type': 'autolink' | 'issue' | 'pullrequest'
}
```

### graph/overview/recentThresholdChanged

> Sent when the user changes the Recent timeframe threshold in the Graph Overview

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // New threshold value selected by the user
  'threshold': 'OneDay' | 'OneMonth' | 'OneWeek'
}
```

### graph/overview/shown

> Sent when the Graph Overview panel becomes visible

```typescript
{
  // Number of branches in the "active" section at the time of show
  'branches.active.count': number,
  // Number of branches in the "recent" section at the time of show
  'branches.recent.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Active Recent timeframe threshold at the time of show
  'recentThreshold': 'OneDay' | 'OneMonth' | 'OneWeek'
}
```

### graph/previewBanner/shown

> Sent when the signed-out private-repo preview banner strip is shown (once per Graph instance)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whole days remaining in the preview window (ceiling; 0 = under a day)
  'daysLeft': number
}
```

### graph/previewBanner/signIn

> Sent when the user clicks Sign In on the preview banner strip

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whole days remaining in the preview window (ceiling; 0 = under a day)
  'daysLeft': number
}
```

### graph/pullRequests/filtered

> Sent when the user types in the filter box in the sidebar pull requests panel

```typescript
{
  // Whether the query named a specific pull request (a pasted URL or `#123`) rather than free text
  'byIdentity': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'filter.length': number,
  'hasFilter': boolean,
  'pullRequests.count': number
}
```

### graph/pullRequests/headerAction

> Sent when the user clicks a header action (Create Pull Request, Refresh) in the sidebar pull requests panel

```typescript
{
  'action': 'createPullRequest' | 'refresh',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/pullRequests/pullRequestAction

> Sent when the user invokes an action on a pull request item, via inline hover-icon or right-click context menu (see `location`)

```typescript
{
  'action': 'copy' | 'copyUrl' | 'openChanges' | 'openComparison' | 'openInWorktree' | 'openOnRemote' | 'openPullRequest' | 'switch',
  // True when invoked via a chip's alt (Alt-click) variant — `openInWorktree` is `switch`'s alt and `copyUrl` is `openOnRemote`'s. `openInWorktree` also reports `alt: false`, as the primary chip when the head already has a worktree and as a context-menu entry.
  'alt': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Where the action was invoked from — hover-icon (inline) vs the right-click context menu
  'location': 'contextMenu' | 'inline'
}
```

### graph/pullRequests/pullRequestSelected

> Sent when the user clicks a pull request leaf in the sidebar pull requests panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'draft': boolean,
  // Whether the row's head resolved to a ref in this repository (false for a fork)
  'reachable': boolean
}
```

### graph/pullRequests/searched

> Sent when the user looks up a pull request the loaded list doesn't hold, from a pasted URL or number

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the provider had a pull request with that number
  'found': boolean
}
```

### graph/pullRequests/shown

> Sent when the Pull Requests sidebar panel becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Why the panel is empty, when the reason isn't "no open pull requests" — set only when the panel shows a connect pitch, a no-remotes notice, or a not-supported notice (`unsupported`, a connected remote whose URL doesn't name what the host's repo-scoped pull request query needs, such as an Azure DevOps project) instead of a list
  'emptyReason': 'integration-disconnected' | 'no-remotes' | 'no-supported-remote' | 'unsupported',
  'pullRequests.count': number,
  // Number of drafts, which are listed but rarely the reason the panel was opened
  'pullRequests.draft.count': number,
  // Number whose head lives in a fork — these carry no ref the graph can scope to, so they have no Focus action
  'pullRequests.fork.count': number
}
```

### graph/remotes/filtered

> Sent when the user types in the filter box in the sidebar remotes panel (debounced, not on every keystroke)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'filter.length': number,
  'hasFilter': boolean,
  // Total remotes in the panel (the filter corpus), NOT the number of matches — matching happens inside the tree component and the match count isn't surfaced.
  'remotes.count': number
}
```

### graph/remotes/headerAction

> Sent when the user clicks a header action (Add Remote, Refresh) in the sidebar remotes panel

```typescript
{
  'action': 'addRemote' | 'refresh',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/remotes/layoutToggled

> Sent when the user toggles the tree/list layout in the sidebar remotes panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree',
  'remotes.count': number
}
```

### graph/remotes/remoteAction

> Sent when the user invokes an action on a remote item, via inline hover-icon or right-click context menu (see `location`)

```typescript
{
  'action': 'connectIntegration' | 'copyBranchesUrl' | 'copyUrl' | 'disconnectIntegration' | 'fetch' | 'openBranchesOnRemote' | 'openOnRemote' | 'prune' | 'remove' | 'setDefault' | 'unsetDefault',
  'alt': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Where the action was invoked from — hover-icon (inline) vs the right-click context menu
  'location': 'contextMenu' | 'inline'
}
```

### graph/remotes/shown

> Sent when the Remotes sidebar panel becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'hasMultipleRemotes': boolean,
  'layout': 'list' | 'tree',
  // Remotes whose integration is connected
  'remotes.connected.count': number,
  'remotes.count': number
}
```

### graph/repository/changed

> Sent when the user changes the current repository on the Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'repository.closed': boolean,
  'repository.folder.scheme': string,
  'repository.id': string,
  'repository.provider.id': string,
  'repository.scheme': string
}
```

### graph/row/hovered

> Sent when the user hovers over a row on the Commit Graph (first time and every 100 times after)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'count': number
}
```

### graph/row/selected

> Sent when the user selects (clicks on) a row or rows on the Commit Graph (first time and every 100 times after)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'count': number,
  'rows': number
}
```

### graph/rows/loaded

> Sent when rows are loaded into the Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'rows': number
}
```

### graph/scope/changed

> Sent when the user scopes the Commit Graph to a specific branch (Focus Branch feature)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the scope's merge-target tip SHA is known at scope time (proxy for "merge-target resolved")
  'scope.hasMergeTarget': boolean,
  // Whether the scoped branch has a tracked upstream resolved at the time of the scope change
  'scope.hasUpstream': boolean,
  // Whether the scope was reached through a worktree gesture (Scope to Worktree), rather than a plain branch, pull request, or stack focus
  'scope.isWorktree': boolean,
  // Where the user initiated the scope change
  'source': 'overview-card' | 'popover' | 'sidebar' | 'wip-row'
}
```

### graph/scope/cleared

> Sent when the user clears the active Commit Graph scope

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/searched

> Sent when a search was performed on the Commit Graph

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'failed': boolean,
  'failed.error': string,
  'failed.error.detail': string,
  'failed.reason': 'cancelled' | 'error',
  // Whether the pattern failed to compile as a regex and was silently retried as a literal search
  'fallback.literal': boolean,
  'matches': number,
  // The AI-routed search intent for a natural-language search, when present
  'nl.mode': 'filter' | 'highlight' | 'select',
  // Count of counted relaxation offers shown for a zero-result NL search (0 = none survived probing)
  'nl.relaxations.offered': number,
  // Whether an NL-converted query git rejected went through the AI repair path
  'nl.repair.attempted': boolean,
  // Whether the AI repair path produced a query that git accepted
  'nl.repair.succeeded': boolean,
  'types': string
}
```

### graph/showAborted

```typescript
{
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### graph/shown

> Sent when the Commit Graph is shown

```typescript
{
  [`context.column.${string}.mode`]: string,
  [`context.column.${string}.visible`]: boolean,
  'context.config.allowMultiple': boolean,
  'context.config.autoFetch.enabled': boolean,
  'context.config.avatars': boolean,
  'context.config.branchesVisibility': 'agents' | 'all' | 'current' | 'favorited' | 'smart',
  'context.config.changesColumn.enabled': boolean,
  'context.config.changesColumn.mode': 'bar' | 'bipolar' | 'numbers' | 'squares',
  'context.config.commitOrdering': 'author-date' | 'date' | 'topo',
  'context.config.dateFormat': string,
  'context.config.dateStyle': 'absolute' | 'relative',
  'context.config.defaultItemLimit': number,
  'context.config.details.location': 'auto' | 'bottom' | 'right',
  'context.config.details.maximizeOnMode': boolean,
  'context.config.dimMergeCommits': boolean,
  'context.config.doubleClickWorktreeAction': 'focus' | 'scope',
  'context.config.editorOpeningBehavior': 'active' | 'auto',
  'context.config.experimental.visualizations.activityDecay': '10m' | '1m' | '2m' | '30m' | '30s' | '5m',
  'context.config.followTerminal.allowRepositorySwitching': boolean,
  'context.config.followTerminal.enabled': boolean,
  'context.config.initialRowSelection': 'head' | 'wip',
  'context.config.issues.enabled': boolean,
  'context.config.lanes.density': 'compact' | 'expanded',
  'context.config.lanes.folding.default': 'all' | 'auto' | 'none',
  'context.config.lanes.folding.enabled': boolean,
  'context.config.lanes.grouped.max': number,
  'context.config.lanes.grouped.min': number,
  'context.config.layout': 'editor' | 'panel',
  'context.config.minimap.additionalTypes': string,
  'context.config.minimap.dataType': 'commits' | 'lines',
  'context.config.minimap.defaultVisibility': 'always' | 'hidden' | 'onSearch',
  'context.config.minimap.enabled': boolean,
  'context.config.minimap.reversed': boolean,
  'context.config.multiselect': 'topological' | boolean,
  'context.config.onlyFollowFirstParent': boolean,
  'context.config.overviewBar.visibility': 'always' | 'dirtyWorktrees' | 'never' | 'worktrees',
  'context.config.pageItemLimit': number,
  'context.config.pullRequests.enabled': boolean,
  'context.config.refFindAutoHide': boolean,
  'context.config.refs.layout': 'inline' | 'stacked',
  'context.config.refs.maxInline': number | 'auto',
  'context.config.refs.maxStacked': number | 'auto',
  'context.config.scopeBehavior': 'scope' | 'scopeAndFocus',
  'context.config.scrollMarkers.additionalTypes': string,
  'context.config.scrollMarkers.enabled': boolean,
  'context.config.scrollRowPadding': number,
  'context.config.searchAutocompleteOnFocus': boolean,
  'context.config.searchItemLimit': number,
  'context.config.shortcuts.enabled': boolean,
  [`context.config.shortcuts.overrides.${string}`]: string,
  'context.config.showAgentAttribution': boolean,
  'context.config.showCommitMessageBody': boolean,
  'context.config.showGhostRefsOnRowHover': boolean,
  'context.config.showRemoteNames': boolean,
  'context.config.showUpstreamStatus': boolean,
  'context.config.showWorkingTreeBadge': boolean,
  'context.config.showWorktreeWipStats': boolean,
  'context.config.sidebar.enabled': boolean,
  'context.config.sidebar.pinned': boolean,
  'context.config.statusBar.enabled': boolean,
  'context.config.stickyTimeline': boolean,
  'context.config.style': 'auto' | 'list' | 'table',
  'context.config.timelineSeparators': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### graph/signin/introVideo/clicked

> Sent when the user clicks the intro-video thumbnail on the sign-in gate (intro-video A/B variant)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/signin/shown

> Sent when the sign-in gate is shown (once per Graph instance) — base of the intro-video A/B funnel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // The task that brought the user here (`commit`, `file-history`, `compose`, …), absent for an intentless arrival. Matches the suffix on the sign-in actions' `source.detail`, so impressions and conversions slice by the same key
  'intent': string,
  // Which sign-in gate variant rendered — `unassigned` = no cohort, rendered as the default gate but excluded from arm comparisons
  'variant': 'default' | 'intro-video' | 'unassigned'
}
```

### graph/stashes/filtered

> Sent when the user types in the filter box in the sidebar stashes panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'filter.length': number,
  'hasFilter': boolean,
  'stashes.count': number
}
```

### graph/stashes/headerAction

> Sent when the user clicks a header action (Stash All, Apply/Pop Stash, Refresh) in the sidebar stashes panel

```typescript
{
  'action': 'applyStash' | 'refresh' | 'stashAll',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/stashes/shown

> Sent when the Stashes sidebar panel becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'stashes.count': number
}
```

### graph/stashes/stashAction

> Sent when the user invokes an action on a stash item, via inline hover-icon or right-click context menu (see `location`)

```typescript
{
  'action': 'apply' | 'delete' | 'rename',
  // Reserved for parity with other panels' item actions — no stash inline action defines an alt variant yet, so always false today
  'alt': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Where the action was invoked from — hover-icon (inline) vs the right-click context menu
  'location': 'contextMenu' | 'inline'
}
```

### graph/stashes/stashSelected

> Sent when the user clicks a stash leaf in the sidebar stashes panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the stash carries the branch ref it was created on
  'hasStashOnRef': boolean
}
```

### graph/tags/filtered

> Sent when the user types in the filter box in the sidebar tags panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'filter.length': number,
  'hasFilter': boolean,
  'tags.count': number
}
```

### graph/tags/headerAction

> Sent when the user clicks a header action (Create Tag, Refresh) in the sidebar tags panel

```typescript
{
  'action': 'createTag' | 'refresh',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/tags/layoutToggled

> Sent when the user toggles the tree/list layout in the sidebar tags panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree',
  'tags.count': number
}
```

### graph/tags/shown

> Sent when the Tags sidebar panel becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree',
  // Number of annotated tags (tag objects with their own metadata) vs lightweight refs
  'tags.annotated.count': number,
  'tags.count': number
}
```

### graph/tags/tagAction

> Sent when the user invokes an action on a tag item, via inline hover-icon or right-click context menu (see `location`)

```typescript
{
  'action': 'createBranch' | 'delete' | 'push' | 'reset' | 'switchTo',
  // Reserved for parity with other panels' item actions — no tag inline action defines an alt variant yet, so always false today
  'alt': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Where the action was invoked from — hover-icon (inline) vs the right-click context menu
  'location': 'contextMenu' | 'inline'
}
```

### graph/tags/tagSelected

> Sent when the user clicks a tag leaf in the sidebar tags panel

```typescript
{
  // Whether the selected tag is annotated (a tag object) vs a lightweight ref
  'annotated': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/timeline/commitSelected

> Sent when the user selects a commit in the embedded Visual History chart (first-paint auto-selections excluded)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'shift': boolean
}
```

### graph/timeline/periodChanged

> Sent when the user changes the period in the embedded Visual History header

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'period.new': string,
  'period.old': string
}
```

### graph/timeline/scopeChanged

> Sent when the user changes the file/folder scope of the embedded Visual History (path picker, clear, or breadcrumb)

```typescript
{
  'action': 'breadcrumb' | 'choose' | 'clear',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'scope.type': 'file' | 'folder',
  // Whether a file/folder scope is active AFTER this change
  'scoped': boolean
}
```

### graph/timeline/shown

> Sent when the embedded Visual History (timeline) visualization becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'period': string,
  'scoped': boolean,
  'sliceBy': 'author' | 'branch'
}
```

### graph/timeline/sliceByChanged

> Sent when the user changes the slice-by axis in the embedded Visual History header

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'sliceBy.new': 'author' | 'branch',
  'sliceBy.old': 'author' | 'branch'
}
```

### graph/treemap/decayChanged

> Sent when the user changes the activity decay window in the Agent Activity Treemap

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'decay.new': string,
  'decay.old': string
}
```

### graph/treemap/fileClicked

> Sent when the user clicks a file leaf in the treemap

```typescript
{
  'action': 'history' | 'open',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'mode': 'activity' | 'commits' | 'files',
  // Only set in `activity` mode — whether the click also focused an agent session that touched the file
  'session.focused': boolean
}
```

### graph/treemap/periodChanged

> Sent when the user changes the period in the Commits Treemap

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'period.new': string,
  'period.old': string
}
```

### graph/treemap/shown

> Sent when a treemap visualization becomes visible for a repo + mode and its data has loaded

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'files.count': number,
  'mode': 'activity' | 'commits' | 'files',
  // Only set in `commits` mode — the other modes have no period axis
  'period': string
}
```

### graph/treemap/zoomed

> Sent when the user zooms the treemap in or out (folder drill-down or breadcrumb)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Folder depth of the zoom target; 0 = back at the root
  'depth': number,
  'direction': 'in' | 'out',
  'mode': 'activity' | 'commits' | 'files'
}
```

### graph/virtualFile/failed

> Sent when opening a virtual-FS-backed file fails (e.g. the compose session is no longer registered)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'error.message': string,
  'files.count': number,
  'mode': 'comparePrevious' | 'diff' | 'multiDiff',
  // Best-effort categorization of the failure
  'reason': 'parent-missing' | 'provider-missing' | 'unknown'
}
```

### graph/virtualFile/opened

> Sent when a virtual-FS-backed file (e.g. a Graph Compose proposed commit) is opened

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of files being opened (1 for single-file modes, N for multiDiff)
  'files.count': number,
  // Which open operation the user triggered
  'mode': 'comparePrevious' | 'diff' | 'multiDiff'
}
```

### graph/visualizations/closed

> Sent when the Graph leaves Visualizations display mode (close button, sidebar rail, external search request, etc.)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'mode': 'timeline' | 'treemap-activity' | 'treemap-commits' | 'treemap-files'
}
```

### graph/visualizations/modeChanged

> Sent when the user switches the active visualization via the switcher, or when a virtual repo forces a fallback from the Commits Treemap to the Files Treemap

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'mode.new': 'timeline' | 'treemap-activity' | 'treemap-commits' | 'treemap-files',
  'mode.old': 'timeline' | 'treemap-activity' | 'treemap-commits' | 'treemap-files',
  // `fallback` when a virtual repo forced Commits → Files on mount (not a user action)
  'reason': 'fallback' | 'user'
}
```

### graph/wip/action

> Sent when the user triggers a branch action from the WIP panel header or next-steps

```typescript
{
  // Which action was triggered
  'action': 'addRemote' | 'applyStash' | 'copyPatch' | 'createBranch' | 'createPullRequest' | 'createPullRequestWithAI' | 'createWorktree' | 'fetch' | 'forcePush' | 'mergeMergeTarget' | 'publishBranch' | 'publishRepository' | 'pull' | 'push' | 'rebaseOntoMergeTarget' | 'shareAsCloudPatch' | 'startReview' | 'startWork' | 'stashSave' | 'stashSaveFiles' | 'stashSaveStaged' | 'switchBranch',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/wip/commit/amendToggled

> Sent when the user toggles the "Amend Previous Commit" checkbox in the WIP panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // New state of the amend toggle (true = amend on)
  'enabled': boolean,
  // Whether the commit box had text when toggled
  'hasMessage': boolean
}
```

### graph/wip/commit/coauthorsAdded

> Sent when the user completes the co-author picker and trailers are appended to the commit message

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of co-authors selected
  'count': number
}
```

### graph/wip/commit/failed

> Sent when a commit from the Graph's WIP panel fails (e.g. a hook rejection or signing failure)

```typescript
{
  // Whether smart-commit committed everything (`-a`) because nothing was explicitly staged
  'all': boolean,
  // Whether the commit was an amend
  'amend': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of staged files
  'files.staged.count': number,
  // Total number of changed files in the working tree
  'files.total.count': number,
  // Whether raw output (hook/git stderr) was captured and surfaced via "View Full Output"
  'hasOutput': boolean,
  // Whether any files were staged at commit time
  'hasStagedFiles': boolean,
  // Length of the commit message (characters, not content)
  'message.length': number,
  'reason': 'conflicts' | 'hookRejected' | 'identityMissing' | 'nothingToCommit' | 'signingFailed' | 'unknown',
  // Whether the `git.enableSmartCommit` preference was on at commit time
  'smartCommit': boolean
}
```

### graph/wip/commit/succeeded

> Sent when a commit from the Graph's WIP panel succeeds (commit or amend)

```typescript
{
  // Whether smart-commit committed everything (`-a`) because nothing was explicitly staged
  'all': boolean,
  // Whether the commit was an amend
  'amend': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of staged files
  'files.staged.count': number,
  // Total number of changed files in the working tree
  'files.total.count': number,
  // Whether any files were staged at commit time
  'hasStagedFiles': boolean,
  // Length of the commit message (characters, not content)
  'message.length': number,
  // Whether the `git.enableSmartCommit` preference was on at commit time
  'smartCommit': boolean
}
```

### graph/wip/generateMessage/cancelled

> Sent when the user cancels an in-flight AI commit message generation

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Milliseconds from start to cancellation; undefined if startedAt was missing
  'duration': number
}
```

### graph/wip/generateMessage/failed

> Sent when AI commit message generation fails or returns an empty message

```typescript
{
  // Whether amend mode was on
  'amend': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Milliseconds until failure; undefined if startedAt was missing
  'duration': number,
  // Error message text describing why the generation failed; undefined for the 'empty' case
  'failure.error.message': string,
  // Whether there was prior text
  'hasExistingMessage': boolean,
  // Why the generation failed: 'error' = RPC/AI threw, 'empty' = AI returned an empty message
  'reason': 'empty' | 'error'
}
```

### graph/wip/generateMessage/started

> Sent when the user clicks the sparkle button to generate an AI commit message

```typescript
{
  // Whether amend mode was on at generation time
  'amend': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Count of staged files
  'files.staged.count': number,
  // Total changed files in the working tree
  'files.total.count': number,
  // Whether the commit box already had text (AI refine vs. blank-slate)
  'hasExistingMessage': boolean,
  // Whether files were staged
  'hasStagedFiles': boolean,
  // Length of existing message (0 if blank)
  'message.length': number
}
```

### graph/wip/generateMessage/succeeded

> Sent when AI commit message generation completes with a non-empty message

```typescript
{
  // Whether amend mode was on
  'amend': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Wall-clock milliseconds from start to settlement; undefined if startedAt was missing
  'duration': number,
  // Whether there was prior text (refine flow)
  'hasExistingMessage': boolean,
  // Character length of the generated message
  'result.length': number
}
```

### graph/wip/staging/discard

> Sent when the user discards file changes from the Graph's WIP panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of files affected (available for file/files scope)
  'files.count': number,
  // Whether a single file, multi-select, discard-all-staged, or discard-all-unstaged
  'scope': 'file' | 'files' | 'staged' | 'unstaged'
}
```

### graph/wip/staging/failed

> Sent when any staging operation fails in the Graph's WIP panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Which staging operation failed
  'operation': 'discard' | 'resolveConflict' | 'stage' | 'stash' | 'unstage',
  // Scope of the failed operation
  'scope': string
}
```

### graph/wip/staging/resolveConflict

> Sent when the user resolves conflict(s) by taking a side in the Graph's WIP panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether a single-file side pick or resolve-all-conflicts
  'scope': 'all' | 'file',
  // Which side was chosen
  'side': 'current' | 'incoming'
}
```

### graph/wip/staging/stage

> Sent when the user stages file(s) in the Graph's WIP panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of files being staged
  'files.count': number,
  // Whether the repo has conflicts at the time (stage-all prompts about conflict markers)
  'hasConflicts': boolean,
  // Whether a single file, multi-select batch, or stage-all
  'scope': 'all' | 'file' | 'files'
}
```

### graph/wip/staging/stash

> Sent when the user stashes specific file(s) from the Graph's WIP panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of files being stashed
  'files.count': number,
  // Whether a single file or multi-select batch
  'scope': 'file' | 'files'
}
```

### graph/wip/staging/unstage

> Sent when the user unstages file(s) in the Graph's WIP panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of files being unstaged
  'files.count': number,
  // Whether a single file, multi-select batch, or unstage-all
  'scope': 'all' | 'file' | 'files'
}
```

### graph/worktrees/filtered

> Sent when the user types in the filter box in the sidebar worktrees panel (debounced, not on every keystroke)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'filter.length': number,
  'hasFilter': boolean,
  'worktrees.count': number
}
```

### graph/worktrees/headerAction

> Sent when the user clicks a header action (Create Worktree, Refresh) in the sidebar worktrees panel

```typescript
{
  'action': 'createWorktree' | 'refresh',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graph/worktrees/layoutToggled

> Sent when the user toggles the tree/list layout in the sidebar worktrees panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree',
  'worktrees.count': number
}
```

### graph/worktrees/shown

> Sent when the Worktrees sidebar panel becomes visible

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'layout': 'list' | 'tree',
  'worktrees.count': number
}
```

### graph/worktrees/worktreeAction

> Sent when the user invokes an action on a worktree item, via inline hover-icon or right-click context menu (see `location`)

```typescript
{
  'action': 'changeUpstream' | 'copyWorkingChanges' | 'delete' | 'fetch' | 'openInTerminal' | 'openWorktree' | 'openWorktreeInNewWindow' | 'publish' | 'pull' | 'push' | 'rebaseOntoUpstream' | 'rename' | 'reset' | 'revealInExplorer' | 'scopeToWorktree' | 'setUpstream',
  'alt': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Where the action was invoked from — hover-icon (inline) vs the right-click context menu
  'location': 'contextMenu' | 'inline'
}
```

### graph/worktrees/worktreeSelected

> Sent when the user clicks a worktree leaf in the sidebar worktrees panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'hasChanges': boolean,
  'hasUpstream': boolean,
  'isActive': boolean,
  'isDefault': boolean
}
```

### graphDetails/closed

> Sent when the integrated graph details panel is collapsed

```typescript
{
  // How long the panel was open in milliseconds
  'duration': number,
  // Active panel mode at time of close
  'mode': 'commit' | 'compare' | 'compose' | 'multicommit' | 'none' | 'resolve' | 'review' | 'wip'
}
```

### graphDetails/commit/explain

> Sent when the user runs AI explain on a single commit in Graph Details

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the user supplied custom guidance
  'hasCustomPrompt': boolean,
  // Whether the target is a stash entry rather than a regular commit
  'isStash': boolean
}
```

### graphDetails/commit/explain/completed

> Sent when a single-commit AI explain completes successfully in Graph Details

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the user supplied custom guidance
  'hasCustomPrompt': boolean,
  // Whether the target is a stash entry rather than a regular commit
  'isStash': boolean
}
```

### graphDetails/commit/explain/failed

> Sent when a single-commit AI explain fails in Graph Details

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the user supplied custom guidance
  'hasCustomPrompt': boolean,
  // Whether the target is a stash entry rather than a regular commit
  'isStash': boolean
}
```

### graphDetails/compare/explain

> Sent when the user runs AI explain on a comparison in Graph Details

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the user supplied custom guidance
  'hasCustomPrompt': boolean,
  'includeWorkingTree': boolean,
  // Active tab driving the diff direction (branch-compare only; undefined otherwise)
  'tab': 'ahead' | 'all' | 'behind',
  // Single-commit/range compare vs branch-compare tabs
  'variant': 'branchCompare' | 'compare'
}
```

### graphDetails/compare/explain/completed

> Sent when a comparison AI explain completes successfully in Graph Details

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the user supplied custom guidance
  'hasCustomPrompt': boolean,
  'includeWorkingTree': boolean,
  // Active tab driving the diff direction (branch-compare only; undefined otherwise)
  'tab': 'ahead' | 'all' | 'behind',
  // Single-commit/range compare vs branch-compare tabs
  'variant': 'branchCompare' | 'compare'
}
```

### graphDetails/compare/explain/failed

> Sent when a comparison AI explain fails in Graph Details

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the user supplied custom guidance
  'hasCustomPrompt': boolean,
  'includeWorkingTree': boolean,
  // Active tab driving the diff direction (branch-compare only; undefined otherwise)
  'tab': 'ahead' | 'all' | 'behind',
  // Single-commit/range compare vs branch-compare tabs
  'variant': 'branchCompare' | 'compare'
}
```

### graphDetails/compare/generateChangelog

> Sent when the user generates an AI changelog for a comparison in Graph Details

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'includeWorkingTree': boolean,
  'tab': 'ahead' | 'all' | 'behind',
  'variant': 'branchCompare' | 'compare'
}
```

### graphDetails/compare/opened

> Sent when a comparison opens as a sheet, including explicit retargets; excludes no-op opens

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/compare/openedInSearchAndCompare

> Sent when the user opens the current comparison in the Search & Compare view

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'includeWorkingTree': boolean,
  'tab': 'ahead' | 'all' | 'behind'
}
```

### graphDetails/compare/promoted

> Sent when the user promotes a Compare sheet into the pinned split-panel presentation

```typescript
{
  // Whether Alt-click chose an explicit orientation instead of following the panel shape
  'altKey': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Resulting split orientation at promotion time
  'orientation': 'horizontal' | 'vertical'
}
```

### graphDetails/compare/refChanged

> Sent when the user changes the base/compare ref in Graph Details compare mode

```typescript
{
  // Whether a new ref was picked (false = picker cancelled)
  'changed': boolean,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Type of the newly picked ref (e.g. branch/tag/revision); undefined when cancelled
  'refType': string,
  // Which side's ref the user changed (left = Base, right = Compare)
  'side': 'left' | 'right'
}
```

### graphDetails/compare/tabChanged

> Sent when the user switches the Ahead/Behind/All tab in Graph Details compare mode

```typescript
{
  // Commits ahead at switch time
  'ahead.count': number,
  // Commits behind at switch time
  'behind.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'tab.new': 'ahead' | 'all' | 'behind',
  'tab.old': 'ahead' | 'all' | 'behind'
}
```

### graphDetails/compose/applyPlan/completed

> Sent when a compose plan is applied (commits created) successfully

```typescript
{
  // Number of commits actually committed (post-exclusion)
  'commits.count': number,
  // Number of commits excluded by the user before apply
  'commits.excluded.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from apply click to settlement in milliseconds
  'duration': number,
  // Total commits in the proposed plan
  'plan.commits.count': number,
  // Whether the plan was stale (working changes diverged since it was generated) at apply time
  'stale': boolean
}
```

### graphDetails/compose/applyPlan/failed

> Sent when applying a compose plan fails

```typescript
{
  // Number of commits actually committed (post-exclusion)
  'commits.count': number,
  // Number of commits excluded by the user before apply
  'commits.excluded.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from apply click to settlement in milliseconds
  'duration': number,
  // Error message text describing why the apply failed
  'failure.error.message': string,
  // Total commits in the proposed plan
  'plan.commits.count': number,
  // Whether the plan was stale (working changes diverged since it was generated) at apply time
  'stale': boolean
}
```

### graphDetails/compose/changeAiModel

> Sent when the user switches the AI model from the compose-mode chip in the Graph Details panel

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  // Previously-selected model id (undefined when no model was set)
  'ai.model.previous.id': string,
  // Previously-selected model name
  'ai.model.previous.name': string,
  // Previously-selected model provider id
  'ai.model.previous.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  // Previously-selected model provider name
  'ai.model.previous.provider.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/compose/closed

> Sent when the user exits compose mode in the Graph Details panel (toggled off or destroyed)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/compose/generatePlan/cancelled

> Sent when a compose plan generation is cancelled (user-clicked Cancel or host-side abort)

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // True when this generation refined a prior plan; false on the initial compose
  'refine': boolean,
  // Number of commits included in the scope
  'scope.commits.count': number,
  // Effective number of files in the scope (post AI-ignore, pre user-exclusion)
  'scope.files.count': number,
  // Number of files the user has excluded from the scope
  'scope.files.excluded.count': number,
  // Whether staged changes were included (wip scope only)
  'scope.includeStaged': boolean,
  // Whether unstaged changes were included (wip scope only)
  'scope.includeUnstaged': boolean,
  // Compose/review scope shape: working-changes only, mixed, or existing-commits only (wip scope).
  'scope.kind': 'commits-only' | 'wip+commits' | 'wip-only',
  // Scope type at the time of the event
  'scope.type': 'commit' | 'compare' | 'wip'
}
```

### graphDetails/compose/generatePlan/completed

> Sent when a compose plan generation completes successfully (initial or refine/recompose)

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // True when this generation refined a prior plan; false on the initial compose
  'refine': boolean,
  // Sum of additions across all proposed commits
  'result.additions.count': number,
  // Number of proposed commits in the resulting plan
  'result.commits.count': number,
  // Sum of deletions across all proposed commits
  'result.deletions.count': number,
  // Sum of file changes across all proposed commits
  'result.files.count': number,
  // Number of commits included in the scope
  'scope.commits.count': number,
  // Effective number of files in the scope (post AI-ignore, pre user-exclusion)
  'scope.files.count': number,
  // Number of files the user has excluded from the scope
  'scope.files.excluded.count': number,
  // Whether staged changes were included (wip scope only)
  'scope.includeStaged': boolean,
  // Whether unstaged changes were included (wip scope only)
  'scope.includeUnstaged': boolean,
  // Compose/review scope shape: working-changes only, mixed, or existing-commits only (wip scope).
  'scope.kind': 'commits-only' | 'wip+commits' | 'wip-only',
  // Scope type at the time of the event
  'scope.type': 'commit' | 'compare' | 'wip'
}
```

### graphDetails/compose/generatePlan/failed

> Sent when a compose plan generation fails

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Error message text describing why the generation failed
  'failure.error.message': string,
  // Why the run failed. `invalid-scope` = the selected scope cannot be rewritten, so an identical retry fails too — distinguishing user-scope errors from host/AI errors. Cancellation has its own `/cancelled` event and never lands here.
  'failure.reason': 'error' | 'invalid-scope',
  // True when this generation refined a prior plan; false on the initial compose
  'refine': boolean,
  // Number of commits included in the scope
  'scope.commits.count': number,
  // Effective number of files in the scope (post AI-ignore, pre user-exclusion)
  'scope.files.count': number,
  // Number of files the user has excluded from the scope
  'scope.files.excluded.count': number,
  // Whether staged changes were included (wip scope only)
  'scope.includeStaged': boolean,
  // Whether unstaged changes were included (wip scope only)
  'scope.includeUnstaged': boolean,
  // Compose/review scope shape: working-changes only, mixed, or existing-commits only (wip scope).
  'scope.kind': 'commits-only' | 'wip+commits' | 'wip-only',
  // Scope type at the time of the event
  'scope.type': 'commit' | 'compare' | 'wip'
}
```

### graphDetails/compose/moveFile/completed

> Sent when the user drags a file from one draft commit to another and the host re-derive completes

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from the drop to host-re-derive settlement in milliseconds
  'duration': number,
  // Number of proposed commits in the plan after the move (an emptied source commit is dropped)
  'plan.commits.count': number
}
```

### graphDetails/compose/moveFile/failed

> Sent when moving a file between draft commits fails (e.g. stale plan)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from the drop to failure in milliseconds
  'duration': number,
  // Error message text describing why the move failed
  'failure.error.message': string
}
```

### graphDetails/compose/opened

> Sent when the user enters compose mode in the Graph Details panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/compose/regenerateMessage/completed

> Sent when a per-commit message regeneration completes successfully (icon button next to a draft commit)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from icon click to settlement in milliseconds
  'duration': number
}
```

### graphDetails/compose/regenerateMessage/failed

> Sent when a per-commit message regeneration fails or is cancelled

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from icon click to settlement in milliseconds
  'duration': number,
  // Error message text — present only when `failure.reason` is `'error'`
  'failure.error.message': string,
  // Why the run did not complete successfully
  'failure.reason': 'cancelled' | 'error'
}
```

### graphDetails/compose/reorder/completed

> Sent when the user reorders draft commits in the plan (drag-and-drop or keyboard) and the host sync completes

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from reorder gesture to host-sync settlement in milliseconds
  'duration': number,
  // Number of proposed commits in the plan being reordered
  'plan.commits.count': number
}
```

### graphDetails/compose/reorder/failed

> Sent when reordering draft commits fails to sync to the host (e.g. stale plan)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from reorder gesture to host-sync settlement in milliseconds
  'duration': number,
  // Error message text describing why the host sync failed
  'failure.error.message': string,
  // Number of proposed commits in the plan being reordered
  'plan.commits.count': number
}
```

### graphDetails/compose/restarted

> Sent when the user restarts a completed compose run (Back from result)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/file/opened

> Sent when the user opens or diffs a file from a real (non-virtual) commit/compare in Graph Details

```typescript
{
  // Which file open/diff operation was triggered
  'action': 'compareBetween' | 'comparePrevious' | 'compareWip' | 'compareWorking' | 'defaultAction' | 'multiDiff' | 'open' | 'openOnRemote',
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of files opened (1 for single-file actions, N for multiDiff)
  'files.count': number
}
```

### graphDetails/mode/changed

> Sent when the active mode of the integrated graph details panel changes while open

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'mode.new': 'commit' | 'compare' | 'compose' | 'multicommit' | 'none' | 'resolve' | 'review' | 'wip',
  'mode.old': 'commit' | 'compare' | 'compose' | 'multicommit' | 'none' | 'resolve' | 'review' | 'wip'
}
```

### graphDetails/reachability/failed

> Sent when commit reachability fails to load in Graph Details

```typescript
{
  'duration': number,
  'failed.error': string,
  'failed.reason': 'git-error' | 'timeout' | 'unknown'
}
```

### graphDetails/reachability/loaded

> Sent when commit reachability is successfully loaded in Graph Details

```typescript
{
  'duration': number,
  'refs.count': number
}
```

### graphDetails/resolve/applyResolutions/completed

> Sent when AI conflict resolutions are applied to the working tree successfully

```typescript
{
  // Number of resolutions actually applied (post user file-exclusion)
  'applied.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from apply click to settlement in milliseconds
  'duration': number,
  // Number of resolutions excluded by the user before apply
  'excluded.count': number,
  'refine.count': number,
  // Total resolutions in the pending set
  'resolutions.count': number,
  'retryFile.count': number,
  'retryFromError.count': number
}
```

### graphDetails/resolve/applyResolutions/failed

> Sent when applying AI conflict resolutions fails

```typescript
{
  // Number of resolutions actually applied (post user file-exclusion)
  'applied.count': number,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Time from apply click to settlement in milliseconds
  'duration': number,
  // Number of resolutions excluded by the user before apply
  'excluded.count': number,
  // Error message text describing why the apply failed
  'failure.error.message': string,
  'refine.count': number,
  // Total resolutions in the pending set
  'resolutions.count': number,
  'retryFile.count': number,
  'retryFromError.count': number
}
```

### graphDetails/resolve/changeAiModel

> Sent when the user switches the AI model from the resolve-mode chip in the Graph Details panel

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  // Previously-selected model id (undefined when no model was set)
  'ai.model.previous.id': string,
  // Previously-selected model name
  'ai.model.previous.name': string,
  // Previously-selected model provider id
  'ai.model.previous.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  // Previously-selected model provider name
  'ai.model.previous.provider.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/resolve/closed

> Sent when the user exits resolve mode in the Graph Details panel (toggled off or destroyed)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/resolve/discarded

> Sent when the user discards pending AI conflict resolutions without applying them

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'refine.count': number,
  // Number of pending resolutions that were discarded
  'resolutions.count': number,
  'retryFile.count': number,
  'retryFromError.count': number
}
```

### graphDetails/resolve/generateResolutions/cancelled

> Sent when an AI conflict-resolution run is cancelled (user-clicked Cancel or host-side abort)

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Number of conflicted files the run was focused on (0 when resolving all)
  'files.focused.count': number,
  // Whether the run was scoped to a focused subset of conflicted files rather than all
  'focused': boolean,
  // True when this run refined/retried a prior result; false on the initial resolve
  'refine': boolean,
  'refine.count': number,
  'retryFile.count': number,
  'retryFromError.count': number,
  // How the run was dispatched. `refine` above is `run.kind !== 'start'`; this splits the two non-cold cases, so a retry-after-error is no longer indistinguishable from a fresh resolve.
  'run.kind': 'refine' | 'retry' | 'start'
}
```

### graphDetails/resolve/generateResolutions/completed

> Sent when an AI conflict-resolution run completes successfully (initial or refine/retry)

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Number of conflicted files the run was focused on (0 when resolving all)
  'files.focused.count': number,
  // Whether the run was scoped to a focused subset of conflicted files rather than all
  'focused': boolean,
  // True when this run refined/retried a prior result; false on the initial resolve
  'refine': boolean,
  'refine.count': number,
  // Number of files the resolver errored on
  'result.errors.count': number,
  // Number of files the AI produced a resolution for
  'result.resolutions.count': number,
  // Number of files skipped (couldn't be auto-resolved, e.g. binary/marker-less)
  'result.skipped.count': number,
  // Resolutions using the AI-merged strategy
  'result.strategy.ai.count': number,
  // Resolutions resolved as a deletion
  'result.strategy.deleted.count': number,
  // Resolutions left as skipped
  'result.strategy.skipped.count': number,
  // Resolutions resolved by taking the current/ours side
  'result.strategy.takeOurs.count': number,
  // Resolutions resolved by taking the incoming/theirs side
  'result.strategy.takeTheirs.count': number,
  'retryFile.count': number,
  'retryFromError.count': number,
  // How the run was dispatched. `refine` above is `run.kind !== 'start'`; this splits the two non-cold cases, so a retry-after-error is no longer indistinguishable from a fresh resolve.
  'run.kind': 'refine' | 'retry' | 'start',
  // Repo-consultation tool calls summed over the run
  'tools.calls.count': number,
  // Resolver steps summed over the run — one model round-trip each, mirroring `autoRebase/step/resolved` so both paths are comparable
  'tools.steps.count': number
}
```

### graphDetails/resolve/generateResolutions/failed

> Sent when an AI conflict-resolution run fails

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Error message text describing why the run failed. Cancellation has its own `/cancelled` event and never lands here.
  'failure.error.message': string,
  // Number of conflicted files the run was focused on (0 when resolving all)
  'files.focused.count': number,
  // Whether the run was scoped to a focused subset of conflicted files rather than all
  'focused': boolean,
  // True when this run refined/retried a prior result; false on the initial resolve
  'refine': boolean,
  'refine.count': number,
  'retryFile.count': number,
  'retryFromError.count': number,
  // How the run was dispatched. `refine` above is `run.kind !== 'start'`; this splits the two non-cold cases, so a retry-after-error is no longer indistinguishable from a fresh resolve.
  'run.kind': 'refine' | 'retry' | 'start'
}
```

### graphDetails/resolve/opened

> Sent when the user enters resolve (AI conflict-resolution) mode in the Graph Details panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/resolve/retryFile/completed

> Sent when a per-file "retry with feedback" re-resolution succeeds

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Only on `/failed` — `cancelled` is the host reporting the session went away mid-flight
  'failed.reason': 'cancelled' | 'error',
  // Only on `/failed` when `failed.reason` is `'error'` — undefined when cancelled
  'failure.error.message': string,
  'refine.count': number,
  'retryFile.count': number,
  'retryFromError.count': number
}
```

### graphDetails/resolve/retryFile/failed

> Sent when a per-file "retry with feedback" re-resolution fails or is cancelled

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Only on `/failed` — `cancelled` is the host reporting the session went away mid-flight
  'failed.reason': 'cancelled' | 'error',
  // Only on `/failed` when `failed.reason` is `'error'` — undefined when cancelled
  'failure.error.message': string,
  'refine.count': number,
  'retryFile.count': number,
  'retryFromError.count': number
}
```

### graphDetails/review/changeAiModel

> Sent when the user switches the AI model from the review-mode chip in the Graph Details panel

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  // Previously-selected model id (undefined when no model was set)
  'ai.model.previous.id': string,
  // Previously-selected model name
  'ai.model.previous.name': string,
  // Previously-selected model provider id
  'ai.model.previous.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  // Previously-selected model provider name
  'ai.model.previous.provider.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/review/closed

> Sent when the user exits review mode in the Graph Details panel (toggled off or destroyed)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/review/copied

> Sent when the user copies all or part of a review to clipboard

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the action targeted the whole review, a focus area, or a single finding
  'granularity': 'finding' | 'focusArea' | 'review'
}
```

### graphDetails/review/deepReview/failed

> Sent when a deep review could not be handed to an agent

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'reason': 'cancelled' | 'error' | 'no-agents' | 'no-channel'
}
```

### graphDetails/review/deepReview/finished

> Sent when the agent reports the deep review done

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Findings the agent reported over the whole review
  'findings.count': number
}
```

### graphDetails/review/deepReview/started

> Sent when the user hands the review to an agent (deep review)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/review/discarded

> Sent when the user discards a completed review from the ready-state footer

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/review/generateFocusArea/completed

> Sent when a per-focus-area review (two-pass) generation completes successfully

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  // Findings produced for this focus area
  'findings.count': number,
  'findings.severity.critical.count': number,
  'findings.severity.suggestion.count': number,
  'findings.severity.warning.count': number
}
```

### graphDetails/review/generateFocusArea/failed

> Sent when a per-focus-area review (two-pass) generation fails

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  // Error message text describing why the focus-area generation failed
  'failure.error.message': string
}
```

### graphDetails/review/generateOrient/completed

> Sent when an orient pass (reading plan for the review's files) completes successfully

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  // Files the plan placed
  'result.files.count': number,
  // Reading groups the plan produced
  'result.groups.count': number
}
```

### graphDetails/review/generateOrient/failed

> Sent when an orient pass fails

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  // Error message text describing why the focus-area generation failed
  'failure.error.message': string
}
```

### graphDetails/review/generateReview/cancelled

> Sent when a review generation is cancelled (user-clicked Cancel or host-side abort)

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Number of commits included in the scope
  'scope.commits.count': number,
  // Effective number of files in the scope (post AI-ignore, pre user-exclusion)
  'scope.files.count': number,
  // Number of files the user has excluded from the scope
  'scope.files.excluded.count': number,
  // Whether staged changes were included (wip scope only)
  'scope.includeStaged': boolean,
  // Whether unstaged changes were included (wip scope only)
  'scope.includeUnstaged': boolean,
  // Compose/review scope shape: working-changes only, mixed, or existing-commits only (wip scope).
  'scope.kind': 'commits-only' | 'wip+commits' | 'wip-only',
  // Scope type at the time of the event
  'scope.type': 'commit' | 'compare' | 'wip'
}
```

### graphDetails/review/generateReview/completed

> Sent when a review generation completes successfully

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Total findings across all focus areas (single-pass only; two-pass enriches later)
  'result.findings.count': number,
  // Number of focus areas produced by the run
  'result.focusAreas.count': number,
  // Whether the review used the single-pass or two-pass mode
  'result.mode': 'single-pass' | 'two-pass',
  'result.severity.critical.count': number,
  'result.severity.suggestion.count': number,
  'result.severity.warning.count': number,
  // Number of commits included in the scope
  'scope.commits.count': number,
  // Effective number of files in the scope (post AI-ignore, pre user-exclusion)
  'scope.files.count': number,
  // Number of files the user has excluded from the scope
  'scope.files.excluded.count': number,
  // Whether staged changes were included (wip scope only)
  'scope.includeStaged': boolean,
  // Whether unstaged changes were included (wip scope only)
  'scope.includeUnstaged': boolean,
  // Compose/review scope shape: working-changes only, mixed, or existing-commits only (wip scope).
  'scope.kind': 'commits-only' | 'wip+commits' | 'wip-only',
  // Scope type at the time of the event
  'scope.type': 'commit' | 'compare' | 'wip'
}
```

### graphDetails/review/generateReview/failed

> Sent when a review generation fails

```typescript
{
  'ai.model.id': string,
  'ai.model.name': string,
  'ai.model.provider.id': 'anthropic' | 'azure' | 'deepseek' | 'gemini' | 'gitkraken' | 'huggingface' | 'mistral' | 'ollama' | 'openai' | 'openaicompatible' | 'openrouter' | 'simulator' | 'vscode' | 'xai',
  'ai.model.provider.name': string,
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'customInstructions.length': number,
  'customInstructions.used': boolean,
  // Time from dispatch to settlement in milliseconds
  'duration': number,
  // Error message text describing why the generation failed. Unlike compose/resolve, `ReviewResult` has no `cancelled` sentinel, so only a user-clicked Cancel (aborted signal) reaches `/cancelled` — everything else, including host-side cancellation-like outcomes (no model selected, an escaped model picker, no feature access), lands here instead. Those residual cases still read `Review was cancelled.`, so treat that exact text as a cancel, not a failure. Any other text is a genuine AI failure (e.g. `Rate limit exceeded or your account is out of funds`) with its real cause — analyze it as such.
  'failure.error.message': string,
  // Number of commits included in the scope
  'scope.commits.count': number,
  // Effective number of files in the scope (post AI-ignore, pre user-exclusion)
  'scope.files.count': number,
  // Number of files the user has excluded from the scope
  'scope.files.excluded.count': number,
  // Whether staged changes were included (wip scope only)
  'scope.includeStaged': boolean,
  // Whether unstaged changes were included (wip scope only)
  'scope.includeUnstaged': boolean,
  // Compose/review scope shape: working-changes only, mixed, or existing-commits only (wip scope).
  'scope.kind': 'commits-only' | 'wip+commits' | 'wip-only',
  // Scope type at the time of the event
  'scope.type': 'commit' | 'compare' | 'wip'
}
```

### graphDetails/review/opened

> Sent when the user enters review mode in the Graph Details panel

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/review/restarted

> Sent when the user restarts a completed review (Back from result)

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### graphDetails/review/sentToAgent

> Sent when the user sends all or part of a review to an AI agent

```typescript
{
  'context.repository.closed': boolean,
  'context.repository.folder.scheme': string,
  'context.repository.id': string,
  'context.repository.provider.id': string,
  'context.repository.scheme': string,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Whether the action targeted the whole review, a focus area, or a single finding
  'granularity': 'finding' | 'focusArea' | 'review'
}
```

### graphDetails/shown

> Sent when the integrated graph details panel is expanded

```typescript
{
  // Which graph host the panel is in: an editor tab, or the side bar or bottom panel view
  'host': 'editor' | 'view',
  // Where the details panel is anchored relative to the graph
  'location': 'bottom' | 'right',
  // Active panel mode at time of show
  'mode': 'commit' | 'compare' | 'compose' | 'multicommit' | 'none' | 'resolve' | 'review' | 'wip',
  // Split-pane position percentage from the closed edge (0–100)
  'position': number,
  // Number of rows currently selected in the graph (0, 1, or N)
  'selection.count': number,
  // Whether the active selection is the WIP / uncommitted row
  'selection.uncommitted': boolean,
  // What caused the panel to be shown
  'trigger': 'auto-restore' | 'placement' | 'request-agents' | 'request-compare' | 'request-graph-wip-bar' | 'request-mode' | 'toggle'
}
```

### kepler/cta/shown

> Sent when a Kepler call to action — the "Try Kepler" banner or the Welcome card — scrolls into view, once per load of its webview

```typescript
{
  // Whether the call to action offers Install Kepler; otherwise only Learn More
  'installable': boolean,
  // Why Install Kepler isn't offered; absent when it is, or when the reason isn't known yet. `unavailable` = no desktop to install on (the web); `remote` = a remote window, Kepler belongs on the local machine; `channel` = not the production channel; `unsupported` = no installer for this platform or CPU; `installed` = Kepler is already installed (Welcome card only)
  'reason': 'channel' | 'installed' | 'remote' | 'unavailable' | 'unsupported'
}
```

### kepler/install/abandoned

> Sent when an install of Kepler that never reported an outcome has stopped — its window was closed or reloaded, or VS Code quit, while it ran. Sent by the next local window to start once the install has shown no sign of life for 2 minutes, which can be much later than it stopped

```typescript
{
  // How long the install was known to be running, in milliseconds — from its start to its last sign of life, at most 30 seconds before it stopped
  'duration': number,
  // The id of the abandoned install, as in its `kepler/install/started`; absent when it was started by an earlier GitLens
  'install.id': string,
  // The kind of installer file used, which follows the platform
  'kind': 'linux-appimage' | 'mac-zip' | 'windows-setup',
  // The step the install was last known to be in; absent when it had not started downloading
  'step': 'download' | 'install' | 'register' | 'verify'
}
```

### kepler/install/action

> Sent when the user picks a button in, or dismisses, the notification that ends Install Kepler

```typescript
{
  // What the user picked. `open` = Open Kepler; `download` = Download Kepler; `output` = Open Output Channel; `copy-path` = Copy Path, in the warning shown when kepler:// links may not open; `dismiss` = closed the notification
  'action': 'copy-path' | 'dismiss' | 'download' | 'open' | 'output',
  // How Install Kepler ended. `skipped` = Kepler was already installed
  'after': 'completed' | 'failed' | 'skipped',
  // The id of the install the notification ended, as in its `kepler/install/started`; absent when no install started (Kepler was already installed)
  'install.id': string
}
```

### kepler/install/completed

> Sent when GitLens finishes installing Kepler

```typescript
{
  // Set when the user cancelled too late to stop the install: Kepler is installed, but what the install was for is not carried out
  'cancelled.late': true,
  // How many times the download started over after the connection dropped or stalled — the server sent the whole file again; absent when it never did
  'download.restarts': number,
  // How many times the download continued from where the connection dropped or stalled; absent when it never did
  'download.resumes': number,
  // How many bytes were downloaded; absent when the download never started
  'download.size': number,
  // How long the whole install took, in milliseconds
  'duration': number,
  // How long the download took, in milliseconds; absent when it never started
  'duration.download': number,
  // How long installing the file took, in milliseconds; absent when it never started
  'duration.install': number,
  // Linux only: how long setting the `kepler://` handler took, in milliseconds; absent when it never started
  'duration.register': number,
  // How long checking the download took, in milliseconds; absent when it never started
  'duration.verify': number,
  // A random id for this install, the same in all of its events; not tied to the device or user
  'install.id': string,
  // The kind of installer file used, which follows the platform
  'kind': 'linux-appimage' | 'mac-zip' | 'windows-setup',
  // On Linux, what failed when setting Kepler as the `kepler://` handler — the install was kept: a process exit code (`exit:1`), a Node error code (`ENOENT` when `xdg-mime` is missing) or `timeout`. Never message text or a path
  'register.code': string,
  // The Kepler version; absent when unknown — on Windows it is only known once installed
  'version': string
}
```

### kepler/install/failed

> Sent when installing Kepler fails or is cancelled

```typescript
{
  // How many times the download started over after the connection dropped or stalled — the server sent the whole file again; absent when it never did
  'download.restarts': number,
  // How many times the download continued from where the connection dropped or stalled; absent when it never did
  'download.resumes': number,
  // How many bytes were downloaded; absent when the download never started
  'download.size': number,
  // How long the whole install took, in milliseconds
  'duration': number,
  // How long the download took, in milliseconds; absent when it never started
  'duration.download': number,
  // How long installing the file took, in milliseconds; absent when it never started
  'duration.install': number,
  // Linux only: how long setting the `kepler://` handler took, in milliseconds; absent when it never started
  'duration.register': number,
  // How long checking the download took, in milliseconds; absent when it never started
  'duration.verify': number,
  // What failed, when known: an HTTP status (`404`), a process exit code (`exit:2`) or signal, a Node error code (`ENOTFOUND`, `EACCES`), `timeout`, or one of `file-not-listed`, `incomplete`, `stalled`, `range-mismatch`, `sha512-missing`, `sha512-mismatch`, `signature:<status>`, `no-app`, `not-found`. For the Windows signature check, a PowerShell exit code carries the kind of error PowerShell reported (`exit:1:ObjectNotFound`, or `exit:1:other` when unknown), and a Node error code the call that failed, when PowerShell can't be started (`UNKNOWN:spawn`). Never message text or a path
  'failure.code': string,
  // Which step failed. `cancelled` = the user cancelled; `manifest` = the update manifest could not be read; `download` = the download failed; `verify` = the file failed its integrity check; `install` = the file could not be installed; `register` = Linux only, the desktop entry could not be written; `unsupported` = nothing installable for this machine
  'failure.reason': 'cancelled' | 'download' | 'install' | 'manifest' | 'register' | 'unsupported' | 'verify',
  // A random id for this install, the same in all of its events; not tied to the device or user
  'install.id': string,
  // The kind of installer file used, which follows the platform
  'kind': 'linux-appimage' | 'mac-zip' | 'windows-setup',
  // The Kepler version; absent when unknown — on Windows it is only known once installed
  'version': string
}
```

### kepler/install/skipped

> Sent when Install Kepler installs nothing: GitLens can't install it here and opens the download page instead, or Kepler is already installed. No `kepler/install/started` precedes it, except when the existing Kepler is only found once the install has started (Windows)

```typescript
{
  // The id of the install, as in its `kepler/install/started`; present only when Kepler is found already installed after the install started (Windows)
  'install.id': string,
  // Why nothing was installed. `unavailable` = no desktop to install on (the web); `remote` = a remote window, Kepler belongs on the local machine; `channel` = not the production channel; `unsupported` = no installer for this platform or CPU; `already-installed` = Kepler is already installed
  'reason': 'already-installed' | 'channel' | 'remote' | 'unavailable' | 'unsupported'
}
```

### kepler/install/started

> Sent when GitLens starts installing Kepler

```typescript
{
  // Set when an install started from another window was still running; best-effort, since windows learn of each other's installs with a delay
  'concurrent': true,
  // A random id for this install, the same in all of its events; not tied to the device or user
  'install.id': string,
  // The kind of installer file used, which follows the platform
  'kind': 'linux-appimage' | 'mac-zip' | 'windows-setup'
}
```

### kepler/notInstalled/action

> Sent when the user picks an action in the "Kepler isn't installed" quick pick, or dismisses it

```typescript
{
  // What the user picked. `review` / `review-agent` = continued without Kepler; `back` = went back a wizard step; `dismiss` = closed the prompt
  'action': 'back' | 'dismiss' | 'install' | 'learn-more' | 'review' | 'review-agent',
  // Whether Install Kepler installs it; otherwise it opens the download page
  'installable': boolean,
  // What the user was doing when Kepler turned out not to be installed. `open-session` = opening an agent session in Kepler
  'intent': 'new-task' | 'open-session' | 'start-review' | 'start-work',
  // Why Install Kepler opens the download page instead; absent when `installable`. `unavailable` = no desktop to install on (the web); `remote` = a remote window, Kepler belongs on the local machine; `channel` = not the production channel; `unsupported` = no installer for this platform or CPU
  'reason': 'channel' | 'remote' | 'unavailable' | 'unsupported',
  // Whether the prompt was a step of the Start Work or Start Review wizard
  'wizard': boolean
}
```

### kepler/productPage/opened

> Sent when the user opens Kepler's product page from the "Try Kepler" CTA (Settings or Graph sidebar banner)

```typescript
void
```

### kepler/session/open

> Sent when the user opens an agent session in Kepler — a deep link into an installed Kepler was handed off. Records what was sent, not whether Kepler handled it

```typescript
{
  // The Kepler adapter id of the session's agent
  'agent': 'claude-code' | 'codex' | 'copilot' | 'opencode',
  // The Kepler channel the deep link targets
  'channel': 'dev' | 'production' | 'source' | 'staging',
  // Whether the session's working directory was sent as the `cwd=` hint
  'cwd.resolved': boolean
}
```

### kepler/session/open/failed

> Sent when opening an agent session in Kepler fails — Kepler is not installed, or the deep link could not be handed off

```typescript
{
  // The Kepler adapter id of the session's agent
  'agent': 'claude-code' | 'codex' | 'copilot' | 'opencode',
  // The Kepler channel the deep link targets
  'channel': 'dev' | 'production' | 'source' | 'staging',
  // Whether the session's working directory was sent as the `cwd=` hint
  'cwd.resolved': boolean,
  // Why the session was not opened. `not-installed` = Kepler is not installed, so no link was sent; `open-failed` = the deep link could not be handed off
  'failure.reason': 'not-installed' | 'open-failed'
}
```

### kepler/task/start

> Sent when the user starts a Kepler task — a deep link into an installed Kepler's Task Composer was handed off. Records what was sent, not whether Kepler handled it

```typescript
{
  // The Kepler action pinned by the deep link
  'action': 'default-plan' | 'default-review',
  // The Kepler channel the deep link targets
  'channel': 'dev' | 'production' | 'source' | 'staging',
  // Which entry point started the task
  'intent': 'new-task' | 'start-review' | 'start-work',
  // The kind of item the task starts from; absent for a task started from a repository
  'kind': 'issue' | 'pr',
  // The Kepler provider id the item's provider mapped to
  'provider': 'azure' | 'bitbucket' | 'github' | 'githubEnterprise' | 'gitlab' | 'gitlabSelfHosted' | 'jira' | 'linear' | 'trello',
  // Whether the item's provider mapped to a Kepler provider id; absent when there is no item. A necessary precondition for Kepler to classify the item, never proof it did
  'provider.mapped': boolean,
  // Whether a local clone resolved silently and was sent as an exact `repo=` match
  'repo.resolved': boolean
}
```

### kepler/task/start/failed

> Sent when starting a Kepler task fails — the item's provider is one Kepler cannot serve, or the deep link could not be handed off

```typescript
{
  // The Kepler action pinned by the deep link
  'action': 'default-plan' | 'default-review',
  // The Kepler channel the deep link targets
  'channel': 'dev' | 'production' | 'source' | 'staging',
  // Why the task was not started. `not-installed` = Kepler is not installed, so no link was sent; `unsupported-provider` = Kepler cannot serve the item's provider for its kind, so no link was sent; `open-failed` = the deep link could not be handed off
  'failure.reason': 'not-installed' | 'open-failed' | 'unsupported-provider',
  // Which entry point started the task
  'intent': 'new-task' | 'start-review' | 'start-work',
  // The kind of item the task starts from; absent for a task started from a repository
  'kind': 'issue' | 'pr',
  // The Kepler provider id the item's provider mapped to
  'provider': 'azure' | 'bitbucket' | 'github' | 'githubEnterprise' | 'gitlab' | 'gitlabSelfHosted' | 'jira' | 'linear' | 'trello',
  // Whether the item's provider mapped to a Kepler provider id; absent when there is no item. A necessary precondition for Kepler to classify the item, never proof it did
  'provider.mapped': boolean,
  // Whether a local clone resolved silently and was sent as an exact `repo=` match
  'repo.resolved': boolean
}
```

### launchpad/action

> Sent when the user takes an action on a launchpad item

```typescript
{
  'instance': number,
  'items.error': string,
  'action': 'dequeue' | 'merge' | 'open' | 'open-changes' | 'open-in-graph' | 'open-worktree' | 'pin' | 'rebase-stack' | 'show-overview' | 'snooze' | 'soft-open' | 'start-review' | 'switch' | 'unpin' | 'unsnooze',
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  [`item.${string}`]: string | number | boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

### launchpad/agent/resolved

> Sent when the manual-vs-agent flow resolves for a launchpad _Start Review with an Agent_ action

```typescript
{
  'instance': number,
  'items.error': string,
  'agent.resolution': 'cancel' | 'kepler' | 'manual',
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

or

```typescript
{
  'instance': number,
  'items.error': string,
  'agent.id': string,
  'agent.kind': 'claude-extension' | 'cli' | 'ide-chat',
  'agent.resolution': 'agent',
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

### launchpad/configurationChanged

> Sent when the user changes launchpad configuration settings

```typescript
{
  'config.launchpad.ignoredOrganizations': number,
  'config.launchpad.ignoredRepositories': number,
  'config.launchpad.includedOrganizations': number,
  'config.launchpad.indicator.enabled': boolean,
  'config.launchpad.indicator.groups': string,
  'config.launchpad.indicator.icon': 'default' | 'group',
  'config.launchpad.indicator.label': 'counts' | 'item' | false,
  'config.launchpad.indicator.polling.enabled': boolean,
  'config.launchpad.indicator.polling.interval': number,
  'config.launchpad.indicator.useColors': boolean,
  'config.launchpad.staleThreshold': number
}
```

### launchpad/groupToggled

> Sent when the user expands/collapses a launchpad group

```typescript
{
  'instance': number,
  'items.error': string,
  'collapsed': boolean,
  'group': 'blocked' | 'current-branch' | 'draft' | 'follow-up' | 'merge-queue' | 'mergeable' | 'needs-review' | 'other' | 'pinned' | 'snoozed' | 'waiting-for-review',
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

### launchpad/indicator/firstLoad

> Sent when the launchpad indicator loads (with data) for the first time ever for this device

```typescript
void
```

### launchpad/indicator/hidden

> Sent when the user hides the launchpad indicator

```typescript
void
```

### launchpad/open

> Sent when the user opens launchpad; use `instance` to correlate a launchpad "session"

```typescript
{
  'instance': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean
}
```

### launchpad/opened

> Sent when the launchpad is opened; use `instance` to correlate a launchpad "session"

```typescript
{
  'instance': number,
  'items.error': string,
  'connected': boolean,
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

### launchpad/operation/slow

> Sent when a launchpad operation is taking longer than a set timeout to complete

```typescript
{
  'duration': number,
  'operation': 'getEnrichedItems' | 'getMyPullRequests' | 'getPullRequest' | 'searchPullRequests',
  'timeout': number
}
```

### launchpad/steps/connect

> Sent when the launchpad has "reloaded" (while open, e.g. user refreshed or back button) and is disconnected; use `instance` to correlate a launchpad "session"

```typescript
{
  'instance': number,
  'items.error': string,
  'connected': boolean,
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

### launchpad/steps/details

> Sent when the user opens the details of a launchpad item (e.g. click on an item); use `instance` to correlate a launchpad "session"

```typescript
{
  'instance': number,
  'items.error': string,
  'action': 'select',
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  [`item.${string}`]: string | number | boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

### launchpad/steps/main

> Sent when the launchpad has "reloaded" (while open, e.g. user refreshed or back button) and is connected; use `instance` to correlate a launchpad "session"

```typescript
{
  'instance': number,
  'items.error': string,
  'connected': boolean,
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

### launchpad/title/action

> Sent when the user takes an action on the Launchpad title bar

```typescript
{
  'instance': number,
  'items.error': string,
  'action': 'connect' | 'feedback' | 'open-on-gkdev' | 'refresh' | 'settings',
  'groups.blocked.collapsed': boolean,
  'groups.blocked.count': number,
  'groups.count': number,
  'groups.current-branch.collapsed': boolean,
  'groups.current-branch.count': number,
  'groups.draft.collapsed': boolean,
  'groups.draft.count': number,
  'groups.follow-up.collapsed': boolean,
  'groups.follow-up.count': number,
  'groups.merge-queue.collapsed': boolean,
  'groups.merge-queue.count': number,
  'groups.mergeable.collapsed': boolean,
  'groups.mergeable.count': number,
  'groups.needs-review.collapsed': boolean,
  'groups.needs-review.count': number,
  'groups.other.collapsed': boolean,
  'groups.other.count': number,
  'groups.pinned.collapsed': boolean,
  'groups.pinned.count': number,
  'groups.snoozed.collapsed': boolean,
  'groups.snoozed.count': number,
  'groups.waiting-for-review.collapsed': boolean,
  'groups.waiting-for-review.count': number,
  'initialState.group': string,
  'initialState.selectTopItem': boolean,
  'items.count': number,
  'items.timings.enrichedItems': number,
  'items.timings.prs': number
}
```

### mcp/agent/uninstalled

> Sent when the user uninstalls GitKraken MCP for a single agent

```typescript
{
  'agent.id': string,
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees'
}
```

### mcp/registration/failed

> Sent when GitKraken MCP registration fails

```typescript
{
  'agents.failed': string,
  'cli.version': string,
  'error.message': string,
  'reason': string,
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees'
}
```

### mcp/setup/completed

> Sent when GitKraken MCP setup is completed

```typescript
{
  'agents.failed': string,
  'agents.succeeded': string,
  'agents.userAction': string,
  'cli.version': string,
  'requiresUserCompletion': boolean,
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees'
}
```

### mcp/setup/failed

> Sent when GitKraken MCP setup fails

```typescript
{
  'agents.failed': string,
  'cli.version': string,
  'error.message': string,
  'reason': string,
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees'
}
```

### mcp/setup/started

> Sent when GitKraken MCP setup is started

```typescript
{
  'source': 'account' | 'agents' | 'ai' | 'ai:markdown-editor' | 'ai:markdown-preview' | 'ai:picker' | 'associateIssueWithBranch' | 'auto-rebase' | 'cloud-patches' | 'code-suggest' | 'commandPalette' | 'deeplink' | 'editor:hover' | 'feature-badge' | 'feature-gate' | 'gk-cli-integration' | 'gk-mcp-provider' | 'graph' | 'graph-details' | 'graph-header' | 'graph-kanban' | 'graph-sidebar' | 'graph-treemap' | 'inspect' | 'inspect-overview' | 'integrations' | 'launchpad' | 'launchpad-indicator' | 'launchpad-view' | 'mcp' | 'mcp-welcome-message' | 'merge-target' | 'notification' | 'patchDetails' | 'prompt' | 'quick-wizard' | 'rebaseEditor' | 'remoteProvider' | 'scm' | 'scm-input' | 'settings' | 'startReview' | 'startWork' | 'statusbar:hover' | 'subscription' | 'terminal' | 'timeline' | 'trial-indicator' | 'view' | 'view:hover' | 'walkthrough' | 'welcome' | 'whatsnew' | 'worktrees'
}
```

### op/gate/deadlock

```typescript
{
  'key': string,
  'prop': string,
  // Whether this is just a warning or the gate was forcibly cleared
  'status': 'aborted' | 'warning',
  'timeout': number
}
```

### op/git/aborted

```typescript
{
  'duration': number,
  'operation': string,
  'reason': 'cancellation' | 'timeout' | 'unknown',
  'timeout': number
}
```

### op/git/gitDirResolve/failed

> Sent when getGitDir resolves to a non-existent .git directory or rev-parse fails

```typescript
{
  'error.message': string,
  'git.dir': string,
  'repository.path': string
}
```

### op/git/queueWait

> Sent when a background git command waited in the queue

```typescript
{
  // Number of active git processes when this command started
  'active': number,
  // Configured max concurrent processes
  'maxConcurrent': number,
  // Priority level of the command that waited
  'priority': 'background' | 'interactive' | 'normal',
  // Number of background commands queued
  'queued.background': number,
  // Number of interactive commands queued
  'queued.interactive': number,
  // Number of normal commands queued
  'queued.normal': number,
  // Time in ms the command waited in the queue before executing
  'waitTime': number
}
```

### patchDetails/closed

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### patchDetails/showAborted

```typescript
{
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### patchDetails/shown

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### productConfig/failed

> Sent when fetching the product config fails

```typescript
{
  'exception': string,
  'json': string,
  'reason': 'fetch' | 'validation',
  'statusCode': number
}
```

### providers/context

> Sent when the "context" of the workspace changes (e.g. repo added, integration connected, etc)

```typescript
void
```

### providers/registrationComplete

> Sent when we've loaded all the git providers and their repositories

```typescript
{
  'config.git.autoRepositoryDetection': 'openEditors' | 'subFolders' | boolean
}
```

### rebase/closed

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebase/showAborted

```typescript
{
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### rebase/shown

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### rebaseEditor/action/abort

> Sent when the user aborts a rebase

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.duration': number,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/continue

> Sent when the user continues a paused rebase

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/continueWithAi

> Sent when the user hands a paused rebase over to automatic (AI) conflict resolution

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/openConflictChanges

> Sent when the user opens current or incoming changes for a conflict file

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Which side of the conflict was opened
  'side': 'current' | 'incoming'
}
```

### rebaseEditor/action/openConflictFile

> Sent when the user opens a conflict file from the inline conflict panel

```typescript
{
  // File extension of the opened conflict file (e.g. '.ts', '.json')
  'conflict.fileExtension': string,
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/recompose

> Sent when the user aborts the rebase to recompose its commits inline in the Commit Graph

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.duration': number,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/resolveAllConflicts

> Sent when the user resolves all conflict files by taking one side

```typescript
{
  // Total number of conflicted files at the time of confirmation
  'conflict.fileCount': number,
  // Number of files whose resolution failed (checkout or staging error)
  'conflict.fileCount.failed': number,
  // Number of files successfully resolved (checked out or deleted, and then staged)
  'conflict.fileCount.resolved': number,
  // Number of files skipped because the requested side is unsupported for their status
  'conflict.fileCount.skipped': number,
  // Which side of the conflict was taken for all files
  'conflict.resolution': 'current' | 'incoming',
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/resolveConflict

> Sent when the user resolves a single conflict file by taking one side

```typescript
{
  // File extension of the resolved conflict file (e.g. '.ts', '.json')
  'conflict.fileExtension': string,
  // Which side of the conflict was taken
  'conflict.resolution': 'current' | 'incoming',
  // Two-character conflict status (e.g. 'UU', 'AU')
  'conflict.status': string,
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/resolveConflictsInGraph

> Sent when the user opens the Commit Graph resolve mode from the conflict panel

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/revealRef

> Sent when the user reveals a ref (commit/branch) in graph or commit details

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Where the ref is being revealed
  'location': 'commitDetails' | 'graph',
  // Type of ref being revealed
  'ref.type': 'branch' | 'commit'
}
```

### rebaseEditor/action/showConflicts

> Sent when the user clicks to show conflicts

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/skip

> Sent when the user skips a commit during a paused rebase

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/stageConflict

> Sent when the user stages a single conflict file (marks as resolved)

```typescript
{
  // File extension of the staged conflict file (e.g. '.ts', '.json')
  'conflict.fileExtension': string,
  // Two-character conflict status (e.g. 'UU', 'AU')
  'conflict.status': string,
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/start

> Sent when the user starts a rebase (clicks "Start Rebase")

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.duration': number,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/startWithAi

> Sent when the user hands a pending rebase off to automatic (AI) conflict resolution

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.duration': number,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/switchToText

> Sent when the user switches to the text editor

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.duration': number,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/action/toggleOrdering

> Sent when the user toggles the commit ordering (ascending/descending)

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'ordering.new': 'asc' | 'desc',
  'ordering.old': 'asc' | 'desc'
}
```

### rebaseEditor/conflicts/detected

> Sent when conflict detection completes (check status for result)

```typescript
{
  // Number of conflicting commits (only when status is 'conflicts')
  'commits.conflicting': number,
  // Number of commits checked
  'commits.count': number,
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Which detection mode produced this event
  'detection': 'potential' | 'todo',
  // Duration of conflict detection in milliseconds
  'duration': number,
  // Result status
  'status': 'clean' | 'conflicts'
}
```

### rebaseEditor/conflicts/detecting

> Sent when conflict detection starts

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### rebaseEditor/conflicts/failed

> Sent when conflict detection fails

```typescript
{
  // Number of commits that were being checked
  'commits.count': number,
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Duration before failure in milliseconds
  'duration': number,
  // Error message
  'error': string
}
```

### rebaseEditor/entries/changed

> Sent when the user changes rebase entry action(s) (pick, squash, drop, etc.)

```typescript
{
  // The new action applied
  'action': string,
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of entries changed
  'count': number
}
```

### rebaseEditor/entries/moved

> Sent when the user moves/reorders entries

```typescript
{
  'context.ascending': boolean,
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  // Number of entries moved
  'count': number,
  // Method used to move entries
  'method': 'drag' | 'keyboard'
}
```

### rebaseEditor/shown

> Sent when the Rebase Editor is shown

```typescript
{
  'context.ascending': boolean,
  'context.config.density': 'comfortable' | 'compact',
  'context.config.openBehavior': 'auto' | 'beside',
  'context.config.openOnPausedRebase': 'auto' | 'interactive' | boolean,
  'context.config.ordering': 'asc' | 'desc',
  'context.config.revealBehavior': 'onDoubleClick' | 'onSelection',
  'context.config.revealLocation': 'graph' | 'inspect',
  'context.done.count': number,
  'context.hasConflicts': boolean,
  'context.isPaused': boolean,
  'context.isRebasing': boolean,
  'context.preservesMerges': boolean,
  'context.session.start': string,
  'context.todo.count': number,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### remoteProviders/connected

> Sent when a local (Git remote-based) hosting provider is connected

```typescript
{
  'hostingProvider.key': string,
  'hostingProvider.provider': 'github' | 'gitlab' | 'bitbucket' | 'azureDevOps' | 'bitbucket-server' | 'cloud-github-enterprise' | 'cloud-gitlab-self-hosted' | 'azure-devops-server' | 'jira' | 'linear' | 'trello' | 'asana' | 'jira-server',
  // @deprecated: true
  'remoteProviders.key': string
}
```

### remoteProviders/disconnected

> Sent when a local (Git remote-based) hosting provider is disconnected

```typescript
{
  'hostingProvider.key': string,
  'hostingProvider.provider': 'github' | 'gitlab' | 'bitbucket' | 'azureDevOps' | 'bitbucket-server' | 'cloud-github-enterprise' | 'cloud-gitlab-self-hosted' | 'azure-devops-server' | 'jira' | 'linear' | 'trello' | 'asana' | 'jira-server',
  // @deprecated: true
  'remoteProviders.key': string
}
```

### remoteProviders/setup/action

> Sent when the user chooses what runs on an unrecognized remote's host, or cancels the remote setup flow

```typescript
{
  'action': 'agent' | 'cancelled' | 'custom' | 'hostType' | 'noWebInterface',
  'type': 'AzureDevOps' | 'BitbucketServer' | 'Gerrit' | 'GitHub' | 'GitLab' | 'Gitea'
}
```

### remoteProviders/setup/agent

> Sent when the remote setup flow hands a remote to an agent, and when the agent's answer is handled

```typescript
{
  // Whether the rule's links open on another origin than the remote's web origin (another host, for an SSH remote)
  'crossOrigin': boolean,
  // `rejected` is a save that wasn't written; `discarded` is a cross-origin rule the user didn't confirm; `expired` is a channel closed by the 30-minute limit without a save (previews may have happened)
  'outcome': 'cancelled' | 'discarded' | 'dispatched' | 'expired' | 'failed' | 'rejected' | 'saved' | 'unresolved',
  // Why a save was rejected, when `outcome` is `rejected`; `stale` means the remote changed, went away or was set up another way
  'reason': 'invalid' | 'shadowed' | 'stale' | 'unverified',
  'type': 'AzureDevOps' | 'BitbucketServer' | 'Custom' | 'Gerrit' | 'GitHub' | 'GitLab' | 'Gitea'
}
```

### remoteProviders/setup/completed

> Sent when the remote setup flow finishes handling a chosen host type

```typescript
{
  // Why the rule couldn't be verified, when `result` is `unverified`
  'reason': 'no-provider' | 'no-repo' | 'wrong-type',
  // `unverified` means the rule couldn't be verified offline and the user was sent to Custom Remotes; `notPickedUp` means the rule was saved but the remote didn't resolve in time
  'result': 'linked' | 'notPickedUp' | 'shadowed' | 'unverified',
  // The settings scope the rule was written to
  'target': 'user' | 'workspace' | 'workspaceFolder',
  'type': 'AzureDevOps' | 'BitbucketServer' | 'Custom' | 'Gerrit' | 'GitHub' | 'GitLab' | 'Gitea'
}
```

### remoteProviders/setup/started

> Sent when the remote setup flow starts for a remote GitLens doesn't recognize

```typescript
{
  // Whether the remote's host looks like an SSH config alias
  'alias': boolean,
  // Whether the remote's URL reordered the suggested host types
  'hinted': boolean,
  'unrecognizedCount': number
}
```

### remoteProviders/setup/undone

> Sent when the user undoes a remote rule or a "no web interface" mark

```typescript
{
  'kind': 'noWebInterface' | 'rule'
}
```

### repositories/changed

> Sent when the workspace's repositories change

```typescript
{
  'repositories.added': number,
  'repositories.removed': number
}
```

### repositories/visibility

> Sent when the workspace's repository visibility is first requested

```typescript
{
  'repositories.visibility': 'local' | 'mixed' | 'private' | 'public'
}
```

### repository/opened

> Sent when a repository is opened

```typescript
{
  'repository.closed': boolean,
  'repository.contributors.commits.avgPerContributor': number,
  'repository.contributors.commits.count': number,
  'repository.contributors.count': number,
  'repository.contributors.distribution.[1]': number,
  'repository.contributors.distribution.[101+]': number,
  'repository.contributors.distribution.[11-50]': number,
  'repository.contributors.distribution.[2-5]': number,
  'repository.contributors.distribution.[51-100]': number,
  'repository.contributors.distribution.[6-10]': number,
  'repository.contributors.since': '1.year.ago',
  'repository.folder.scheme': string,
  'repository.id': string,
  'repository.provider.id': string,
  'repository.remoteProviders': string,
  'repository.scheme': string,
  'repository.submodules.openedCount': number,
  'repository.worktrees.openedCount': number
}
```

### repository/visibility

> Sent when a repository's visibility is first requested

```typescript
{
  'repository.closed': boolean,
  'repository.folder.scheme': string,
  'repository.id': string,
  'repository.provider.id': string,
  'repository.scheme': string,
  'repository.visibility': 'local' | 'private' | 'public'
}
```

### settings/closed

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### settings/showAborted

```typescript
{
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### settings/shown

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### stackRebase/branch/completed

> Sent each time the cascade finishes rebasing one branch in the stack and advances to the next

```typescript
{
  'branches.count': number,
  // 1-based position of this branch in the cascade
  'index': number,
  'mode': 'ai' | 'manual'
}
```

### stackRebase/completed

> Sent when every branch in the stack has been rebased and the cascade runs to completion

```typescript
{
  // Branches successfully rebased so far
  'branches.completed.count': number,
  // Branches in the stack the cascade is rebasing
  'branches.count': number,
  // Time from run start in milliseconds
  'duration': number,
  'mode': 'ai' | 'manual'
}
```

### stackRebase/failed

> Sent when the cascade fails unexpectedly partway up the stack

```typescript
{
  // Branches successfully rebased so far
  'branches.completed.count': number,
  // Branches in the stack the cascade is rebasing
  'branches.count': number,
  // Time from run start in milliseconds
  'duration': number,
  'mode': 'ai' | 'manual',
  // Why the cascade failed
  'reason': 'missing-branch' | 'rebase-error' | 'unexpected-error'
}
```

### stackRebase/paused

> Sent when the cascade pauses partway up the stack — a conflict needs manual resolution, or
> automation escalates the current branch

```typescript
{
  // Branches successfully rebased so far
  'branches.completed.count': number,
  // Branches in the stack the cascade is rebasing
  'branches.count': number,
  // Time from run start in milliseconds
  'duration': number,
  'mode': 'ai' | 'manual',
  // Why the cascade paused
  'reason': 'conflicts' | 'escalated'
}
```

### stackRebase/push/completed

> Sent when the rewritten branches from a completed stack rebase are force-pushed

```typescript
{
  // Branches the push was attempted for — those the user left checked in the picker
  'branches.count': number,
  // Branches whose push attempt failed — a subset of `branches.count`
  'branches.failed.count': number,
  // Branches the user unchecked in the push picker, leaving them un-pushed
  'branches.held.count': number
}
```

### stackRebase/resumed

> Sent when the user resumes a paused stack rebase, continuing the cascade from the branch it stopped at

```typescript
{
  'branches.count': number,
  // 1-based position of this branch in the cascade
  'index': number,
  'mode': 'ai' | 'manual'
}
```

### stackRebase/started

> Sent when a stack rebase run starts — rebasing every branch of a stacked pull request chain,
> bottom to top, optionally with AI conflict resolution at each step

```typescript
{
  'branches.count': number,
  // Layers that had no local branch yet, so the cascade created one from its remote-tracking ref
  'branches.missing.count': number,
  'mode': 'ai' | 'manual'
}
```

### stackRebase/stopped

> Sent when the user aborts the cascade, abandoning the remaining branches in the stack

```typescript
{
  // Branches successfully rebased so far
  'branches.completed.count': number,
  // Branches in the stack the cascade is rebasing
  'branches.count': number,
  // Time from run start in milliseconds
  'duration': number,
  'mode': 'ai' | 'manual'
}
```

### startReview/action

> Sent when the user chooses to manage integrations

```typescript
{
  'instance': number,
  'action': 'connect' | 'manage',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startReview/agent/resolved

> Sent when the manual-vs-agent flow resolves (manual, cancel, or a specific agent)

```typescript
{
  'instance': number,
  'agent.resolution': 'cancel' | 'kepler' | 'manual',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

or

```typescript
{
  'instance': number,
  'agent.id': string,
  'agent.kind': 'claude-extension' | 'cli' | 'ide-chat',
  'agent.resolution': 'agent',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startReview/open

> Sent when the user opens Start Review; use `instance` to correlate a StartReview "session"

```typescript
{
  'instance': number,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual'
}
```

### startReview/opened

> Sent when the launchpad is opened; use `instance` to correlate a StartReview "session"

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startReview/pr/action

> Sent when the user takes an action on a Start Review PR

```typescript
{
  'instance': number,
  'action': 'soft-open',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  [`item.${string}`]: string | number | boolean,
  'items.count': number
}
```

### startReview/pr/chosen

> Sent when the user chooses a PR to review in the second step

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  [`item.${string}`]: string | number | boolean,
  'items.count': number
}
```

### startReview/steps/connect

> Sent when the user reaches the "connect an integration" step of Start Review

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startReview/steps/pr

> Sent when the user reaches the "choose a PR" step of Start Review

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startReview/title/action

> Sent when the user chooses to connect an integration

```typescript
{
  'instance': number,
  'action': 'connect',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startWork/action

> Sent when the user chooses to manage integrations

```typescript
{
  'instance': number,
  'action': 'connect' | 'manage',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startWork/agent/resolved

> Sent when the manual-vs-agent flow resolves (manual, cancel, or a specific agent)

```typescript
{
  'instance': number,
  'agent.resolution': 'cancel' | 'kepler' | 'manual',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

or

```typescript
{
  'instance': number,
  'agent.id': string,
  'agent.kind': 'claude-extension' | 'cli' | 'ide-chat',
  'agent.resolution': 'agent',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startWork/issue/action

> Sent when the user takes an action on a StartWork issue

```typescript
{
  'instance': number,
  'action': 'soft-open',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  [`item.${string}`]: string | number | boolean,
  'items.count': number
}
```

### startWork/issue/chosen

> Sent when the user chooses an issue to start work in the second step

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  [`item.${string}`]: string | number | boolean,
  'items.count': number
}
```

### startWork/open

> Sent when the user opens Start Work; use `instance` to correlate a StartWork "session"

```typescript
{
  'instance': number,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual'
}
```

### startWork/opened

> Sent when the launchpad is opened; use `instance` to correlate a StartWork "session"

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startWork/steps/connect

> Sent when the user reaches the "connect an integration" step of Start Work

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startWork/steps/issue

> Sent when the user reaches the "choose an issue" step of Start Work

```typescript
{
  'instance': number,
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### startWork/title/action

> Sent when the user chooses to connect an integration

```typescript
{
  'instance': number,
  'action': 'connect',
  'connected': boolean,
  // Route requested by the caller for the manual-vs-agent flow; `undefined` when the caller didn't opt in.
  'context.showOpenInAgent': 'agent' | 'ask' | 'kepler' | 'manual',
  'items.count': number
}
```

### subscription

> Sent when the subscription is loaded

```typescript
{
  'account.createdOn': string,
  'account.id': string,
  'account.verified': boolean,
  'subscription.actual.bundle': boolean,
  'subscription.actual.cancelled': boolean,
  'subscription.actual.expiresOn': string,
  'subscription.actual.id': 'advanced' | 'community' | 'community-with-account' | 'enterprise' | 'pro' | 'student' | 'teams',
  'subscription.actual.nextTrialOptInDate': string,
  'subscription.actual.organizationId': string,
  'subscription.actual.startedOn': string,
  'subscription.actual.trialReactivationCount': number,
  'subscription.effective.bundle': boolean,
  'subscription.effective.cancelled': boolean,
  'subscription.effective.expiresOn': string,
  'subscription.effective.id': 'advanced' | 'community' | 'community-with-account' | 'enterprise' | 'pro' | 'student' | 'teams',
  'subscription.effective.nextTrialOptInDate': string,
  'subscription.effective.organizationId': string,
  'subscription.effective.startedOn': string,
  'subscription.effective.trialReactivationCount': number,
  'subscription.featurePreviews.graph.day': number,
  [`subscription.featurePreviews.graph.day.${number}.startedOn`]: string,
  'subscription.featurePreviews.graph.startedOn': string,
  'subscription.featurePreviews.graph.status': 'active' | 'eligible' | 'expired',
  // Promo discount code associated with the upgrade
  'subscription.promo.code': string,
  // Promo key (identifier) associated with the upgrade
  'subscription.promo.key': string,
  'subscription.state': -1 | 0 | 1 | 2 | 3 | 4 | 5 | 6,
  'subscription.stateString': 'free' | 'paid' | 'trial' | 'trial-expired' | 'trial-reactivation-eligible' | 'unknown' | 'verification'
}
```

### subscription/action

> Sent when the user takes an action on the subscription

```typescript
{
  'action': 'manage' | 'manage-subscription' | 'pricing' | 'reactivate' | 'refer-friend' | 'resend-verification' | 'sign-in' | 'sign-out' | 'sign-up' | 'start-preview-trial'
}
```

or

```typescript
{
  // `true` if the user cancels the VS Code prompt to open the browser
  'aborted': boolean,
  'action': 'upgrade',
  // Promo discount code associated with the upgrade
  'promo.code': string,
  // Promo key (identifier) associated with the upgrade
  'promo.key': string
}
```

or

```typescript
{
  'action': 'visibility',
  'visible': boolean
}
```

or

```typescript
{
  // One-time out-of-window trial reset, attempted from Graph state builds; `failed` may repeat within a session (retries), paid accounts emit no event
  'action': 'auto-reset-trial',
  // `refused` = the reset 409'd an account the eligibility check approved (e.g. paid-org members); `failed-shape` = the eligibility payload no longer matches what the client reads
  'outcome': 'failed' | 'failed-shape' | 'not-eligible' | 'refused' | 'reset'
}
```

or

```typescript
{
  'action': 'start-preview-trial:graph',
  'day': number,
  [`day.${number}.startedOn`]: string,
  'feature': 'graph',
  'startedOn': string,
  'status': 'active' | 'eligible' | 'expired'
}
```

### subscription/changed

> Sent when the subscription changes

```typescript
{
  'account.createdOn': string,
  'account.id': string,
  'account.verified': boolean,
  'previous.account.createdOn': string,
  'previous.account.id': string,
  'previous.account.verified': boolean,
  'previous.subscription.actual.bundle': boolean,
  'previous.subscription.actual.cancelled': boolean,
  'previous.subscription.actual.expiresOn': string,
  'previous.subscription.actual.id': 'advanced' | 'community' | 'community-with-account' | 'enterprise' | 'pro' | 'student' | 'teams',
  'previous.subscription.actual.nextTrialOptInDate': string,
  'previous.subscription.actual.organizationId': string,
  'previous.subscription.actual.startedOn': string,
  'previous.subscription.actual.trialReactivationCount': number,
  'previous.subscription.effective.bundle': boolean,
  'previous.subscription.effective.cancelled': boolean,
  'previous.subscription.effective.expiresOn': string,
  'previous.subscription.effective.id': 'advanced' | 'community' | 'community-with-account' | 'enterprise' | 'pro' | 'student' | 'teams',
  'previous.subscription.effective.nextTrialOptInDate': string,
  'previous.subscription.effective.organizationId': string,
  'previous.subscription.effective.startedOn': string,
  'previous.subscription.effective.trialReactivationCount': number,
  'subscription.actual.bundle': boolean,
  'subscription.actual.cancelled': boolean,
  'subscription.actual.expiresOn': string,
  'subscription.actual.id': 'advanced' | 'community' | 'community-with-account' | 'enterprise' | 'pro' | 'student' | 'teams',
  'subscription.actual.nextTrialOptInDate': string,
  'subscription.actual.organizationId': string,
  'subscription.actual.startedOn': string,
  'subscription.actual.trialReactivationCount': number,
  'subscription.effective.bundle': boolean,
  'subscription.effective.cancelled': boolean,
  'subscription.effective.expiresOn': string,
  'subscription.effective.id': 'advanced' | 'community' | 'community-with-account' | 'enterprise' | 'pro' | 'student' | 'teams',
  'subscription.effective.nextTrialOptInDate': string,
  'subscription.effective.organizationId': string,
  'subscription.effective.startedOn': string,
  'subscription.effective.trialReactivationCount': number,
  'subscription.featurePreviews.graph.day': number,
  [`subscription.featurePreviews.graph.day.${number}.startedOn`]: string,
  'subscription.featurePreviews.graph.startedOn': string,
  'subscription.featurePreviews.graph.status': 'active' | 'eligible' | 'expired',
  // Promo discount code associated with the upgrade
  'subscription.promo.code': string,
  // Promo key (identifier) associated with the upgrade
  'subscription.promo.key': string,
  'subscription.state': -1 | 0 | 1 | 2 | 3 | 4 | 5 | 6,
  'subscription.stateString': 'free' | 'paid' | 'trial' | 'trial-expired' | 'trial-reactivation-eligible' | 'unknown' | 'verification'
}
```

### timeline/action/openInEditor

> Sent when the user clicks on the "Open in Editor" button on the Visual History

```typescript
{
  'context.period': 'all' | `${number}|D` | `${number}|M` | `${number}|Y`,
  'context.scope.hasBase': boolean,
  'context.scope.hasHead': boolean,
  'context.scope.type': 'file' | 'folder' | 'repo',
  'context.showAllBranches': boolean,
  'context.sliceBy': 'author' | 'branch',
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'scope.hasBase': boolean,
  'scope.hasHead': boolean,
  'scope.type': 'file' | 'folder' | 'repo'
}
```

### timeline/closed

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### timeline/commit/selected

> Sent when the user selects (clicks on) a commit on the Visual History

```typescript
{
  'context.period': 'all' | `${number}|D` | `${number}|M` | `${number}|Y`,
  'context.scope.hasBase': boolean,
  'context.scope.hasHead': boolean,
  'context.scope.type': 'file' | 'folder' | 'repo',
  'context.showAllBranches': boolean,
  'context.sliceBy': 'author' | 'branch',
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### timeline/config/changed

> Sent when the user changes the configuration of the Visual History (e.g. period, show all branches, etc)

```typescript
{
  'context.period': 'all' | `${number}|D` | `${number}|M` | `${number}|Y`,
  'context.scope.hasBase': boolean,
  'context.scope.hasHead': boolean,
  'context.scope.type': 'file' | 'folder' | 'repo',
  'context.showAllBranches': boolean,
  'context.sliceBy': 'author' | 'branch',
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'period': 'all' | `${number}|D` | `${number}|M` | `${number}|Y`,
  'showAllBranches': boolean,
  'sliceBy': 'author' | 'branch'
}
```

### timeline/editor/changed

> Sent when the editor changes on the Visual History

```typescript
{
  'context.period': 'all' | `${number}|D` | `${number}|M` | `${number}|Y`,
  'context.scope.hasBase': boolean,
  'context.scope.hasHead': boolean,
  'context.scope.type': 'file' | 'folder' | 'repo',
  'context.showAllBranches': boolean,
  'context.sliceBy': 'author' | 'branch',
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### timeline/scope/changed

> Sent when the scope (file/folder/repo) changes on the Visual History

```typescript
{
  'context.period': 'all' | `${number}|D` | `${number}|M` | `${number}|Y`,
  'context.scope.hasBase': boolean,
  'context.scope.hasHead': boolean,
  'context.scope.type': 'file' | 'folder' | 'repo',
  'context.showAllBranches': boolean,
  'context.sliceBy': 'author' | 'branch',
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### timeline/showAborted

```typescript
{
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### timeline/shown

> Sent when the Visual History is shown

```typescript
{
  'context.config.allowMultiple': boolean,
  'context.config.editorOpeningBehavior': 'active' | 'auto',
  'context.config.queryLimit': number,
  'context.period': 'all' | `${number}|D` | `${number}|M` | `${number}|Y`,
  'context.scope.hasBase': boolean,
  'context.scope.hasHead': boolean,
  'context.scope.type': 'file' | 'folder' | 'repo',
  'context.showAllBranches': boolean,
  'context.sliceBy': 'author' | 'branch',
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### usage/track

> Sent when a "tracked feature" is interacted with, today that is only when webview/webviewView/custom editor is shown

```typescript
{
  'usage.count': number,
  'usage.key': string /* TrackedUsageKeys */
}
```

### walkthrough

> Sent when the walkthrough is opened

```typescript
{
  'step': 'get-started',
  'usingFallbackUrl': boolean
}
```

### walkthrough/action

> Sent when the walkthrough is opened

```typescript
{
  'command': string,
  'detail': string,
  'name': 'connect/integrations' | 'create/worktree' | 'open/ai-custom-instructions-settings' | 'open/ai-enable-setting' | 'open/ai-settings' | 'open/composer' | 'open/devex-platform' | 'open/drafts' | 'open/graph' | 'open/help-center' | 'open/help-center/accelerate-pr-reviews' | 'open/help-center/ai-features' | 'open/help-center/community-vs-pro' | 'open/help-center/interactive-code-history' | 'open/inspect' | 'open/launchpad' | 'open/walkthrough' | 'open/welcome' | 'plus/login' | 'plus/reactivate' | 'plus/sign-up' | 'plus/upgrade' | 'switch/ai-model',
  'type': 'command'
}
```

or

```typescript
{
  'detail': string,
  'name': 'connect/integrations' | 'create/worktree' | 'open/ai-custom-instructions-settings' | 'open/ai-enable-setting' | 'open/ai-settings' | 'open/composer' | 'open/devex-platform' | 'open/drafts' | 'open/graph' | 'open/help-center' | 'open/help-center/accelerate-pr-reviews' | 'open/help-center/ai-features' | 'open/help-center/community-vs-pro' | 'open/help-center/interactive-code-history' | 'open/inspect' | 'open/launchpad' | 'open/walkthrough' | 'open/welcome' | 'plus/login' | 'plus/reactivate' | 'plus/sign-up' | 'plus/upgrade' | 'switch/ai-model',
  'type': 'url',
  'url': string
}
```

### walkthrough/completion

```typescript
{
  'context.key': 'aiFeatures' | 'gettingStarted' | 'gitBlame' | 'graphAgentMonitoring' | 'graphAiReview' | 'graphCompare' | 'graphCompose' | 'graphNextSteps' | 'graphParallelWork' | 'kepler' | 'mcpFeatures' | 'prReviews' | 'visualizeCodeHistory'
}
```

### welcome/action

> Sent when an action is taken in the welcome webview

```typescript
{
  'name': 'dismiss' | 'shown',
  'proButtonClicked': boolean,
  'viewedCarouselPages': number
}
```

or

```typescript
{
  'command': string,
  'name': 'dismiss' | 'install/kepler' | 'open/composer' | 'open/graph' | 'open/help-center' | 'open/help-center/community-vs-pro' | 'open/kepler' | 'open/launchpad' | 'plus/login' | 'plus/reactivate' | 'plus/sign-up' | 'plus/upgrade' | 'shown',
  'type': 'command'
}
```

or

```typescript
{
  'name': 'dismiss' | 'install/kepler' | 'open/composer' | 'open/graph' | 'open/help-center' | 'open/help-center/community-vs-pro' | 'open/kepler' | 'open/launchpad' | 'plus/login' | 'plus/reactivate' | 'plus/sign-up' | 'plus/upgrade' | 'shown',
  'type': 'url',
  'url': string
}
```

### welcome/closed

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string
}
```

### welcome/showAborted

```typescript
{
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

### welcome/shown

```typescript
{
  [`context.${string}`]: string | number | boolean,
  'context.webview.host': 'editor' | 'panel' | 'view',
  'context.webview.id': string,
  'context.webview.instanceId': string,
  'context.webview.type': string,
  'duration': number,
  'loading': boolean
}
```

