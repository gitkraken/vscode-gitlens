import * as l10n from '@vscode/l10n';
import { isAIUnavailableError } from '@gitlens/ai/errors.js';
import { PausedOperationContinueError } from '@gitlens/git/errors.js';
import type { GitPausedOperation, GitPausedOperationStatus } from '@gitlens/git/models/pausedOperationStatus.js';
import { formatPlural } from '@gitlens/utils/plural.js';
import { getPresentableErrorMessage } from '../../../errors.js';
import type {
	AutoRebaseEscalation,
	AutoRebaseHandoff,
	AutoRebaseResumeContext,
	AutoRebaseSession,
	AutoRebaseStepRecord,
} from './autoRebase.types.js';
import type { ConsultedTool } from './consultation.js';
import { getConsultations, recordConsultation } from './consultation.js';
import { getResolutionRefs } from './resolutionRefs.js';
import type { ConflictProgressEvent, Resolution, ResolutionContext, StepResult, UnmergedEntry } from './types.js';

/**
 * Keep the most recent N resolutions (with content) as `previousResolutions` context for later
 * steps, so a region that conflicts repeatedly resolves consistently across the run. Bounded for
 * prompt-size safety — repeated conflicts are nearly always within adjacent steps.
 */
const previousResolutionsCap = 30;

/** Trims `resolutions` in place to the most recent {@link previousResolutionsCap} entries. */
function capRecent(resolutions: Resolution[]): void {
	if (resolutions.length > previousResolutionsCap) {
		resolutions.splice(0, resolutions.length - previousResolutionsCap);
	}
}

/** Extra iterations allowed beyond `steps.total * 2` before the runaway backstop trips. */
const iterationCapSlack = 10;

function describeOperationInsteadOfRebase(type: Exclude<GitPausedOperation, 'rebase'>): string {
	switch (type) {
		case 'cherry-pick':
			return l10n.t('A cherry-pick is in progress instead of the rebase.');
		case 'merge':
			return l10n.t('A merge is in progress instead of the rebase.');
		case 'revert':
			return l10n.t('A revert is in progress instead of the rebase.');
	}
}

/**
 * The git/AI surface the loop drives — injected so the loop is unit-testable without a repo.
 * All operations are scoped to the session's repository.
 */
export interface AutoRebaseLoopPorts {
	getPausedOperationStatus(force: boolean): Promise<GitPausedOperationStatus | undefined>;
	listUnmergedEntries(): Promise<UnmergedEntry[]>;
	listUnmergedPaths(): Promise<Set<string>>;
	readWorkingFiles(paths: readonly string[]): Promise<Map<string, string>>;
	resolveConflicts(args: {
		entries: readonly UnmergedEntry[];
		context: ResolutionContext;
		onProgress: (event: ConflictProgressEvent) => void;
	}): Promise<StepResult>;
	applyResolutions(resolutions: readonly Resolution[]): Promise<void>;
	stageFiles(paths: string[]): Promise<void>;
	/** Whether the index has staged changes — distinguishes a resolved-and-staged pause (continue)
	 *  from a genuine non-conflict stop like an interactive `edit`/`break` (escalate) */
	hasStagedChanges(): Promise<boolean>;
	/** Whether the index matches HEAD, so the step's commit would be empty and git will drop it */
	willCommitBeEmpty(): Promise<boolean>;
	/** Continue (or skip) the paused operation headlessly; throws {@link PausedOperationContinueError} */
	continueOperation(options?: { skip?: boolean }): Promise<void>;
	/** The todo action of the step the rebase is stopped at (the last line of `rebase-merge/done` —
	 *  git moves each todo line there before executing it), when knowable. Lets the loop honor an
	 *  `edit` the user marked on a conflicted step: git delivers the edit stop AS the conflict stop,
	 *  so continuing past it would silently consume the user's requested pause. */
	getStepTodoAction?(): Promise<string | undefined>;
	/** Minimum confidence required to auto-apply — read per step so it's live-tunable mid-run */
	getConfidenceThreshold(): number;
	/** The user's standing conflict-resolution instructions, if any — injected like the threshold above
	 *  so the loop stays free of configuration access */
	getCustomInstructions(): string | undefined;
	delay(ms: number): Promise<void>;
}

export type AutoRebaseLoopResult =
	| { type: 'completed' }
	| { type: 'cancelled' }
	| { type: 'escalated'; escalation: AutoRebaseEscalation; handoff?: AutoRebaseHandoff };

/**
 * Drives a paused rebase to completion: at each conflicted step, resolves with AI, gates on
 * confidence, applies + stages, and continues — recording every paused step on the session.
 * Stops (escalates) rather than guesses on anything it can't handle confidently; never writes
 * anything for the step being escalated. On cancellation it returns without aborting — the
 * caller owns `git rebase --abort`.
 */
export async function runAutoRebaseLoop(
	session: AutoRebaseSession,
	ports: AutoRebaseLoopPorts,
	signal: AbortSignal,
	onDidChange: () => void,
	resume?: AutoRebaseResumeContext,
): Promise<AutoRebaseLoopResult> {
	// Seed from resolutions already recorded before a resume so a repeatedly-conflicting region stays
	// consistent across the escalation boundary (a fresh run passes none). Apply the same recency cap.
	const previousResolutions: Resolution[] = resume?.previousResolutions ? [...resume.previousResolutions] : [];
	capRecent(previousResolutions);
	let iterations = 0;
	let maxIterations: number | undefined;
	let previousIterationKey: string | undefined;
	let lastKnownTotalSteps: number | undefined;

	const escalate = (
		escalation: AutoRebaseEscalation,
		handoff?: Omit<AutoRebaseHandoff, 'sessionId'>,
	): AutoRebaseLoopResult => ({
		type: 'escalated',
		escalation: {
			totalSteps: escalation.stepNumber != null ? lastKnownTotalSteps : undefined,
			...escalation,
		},
		handoff: handoff != null ? { sessionId: session.id, ...handoff } : undefined,
	});

	/**
	 * Continues the paused operation, classifying failures. Returns an escalation result to
	 * propagate, or `undefined` to keep looping. `conflicts`/`unmergedFiles` failures keep looping:
	 * `git rebase --continue` continues the WHOLE rebase, so a LATER step's conflict makes the
	 * continue itself exit non-zero even though the current step committed fine — a continue that
	 * made no progress at all re-surfaces the same step + conflict set and trips the stall
	 * detector, which remains the escalation path for a genuinely raced continue.
	 */
	const continueStep = async (
		stepNumber: number | undefined,
		recordedStep?: AutoRebaseStepRecord,
	): Promise<AutoRebaseLoopResult | undefined> => {
		// A resolution that keeps the current side can leave the index matching HEAD. Git then drops the
		// commit and still reports success (`--continue` exits 0, "Successfully rebased"), so this is the
		// only moment the drop is observable. Probe rather than skip: `--continue` commits real content if
		// this is ever wrong, where a `--skip` would discard it.
		const willBeEmpty = recordedStep != null && (await ports.willCommitBeEmpty());
		// Only once the operation has actually moved past this step is the drop a fact rather than a
		// prediction. Idempotent, since the `emptyCommit` path below records the same thing itself.
		const recordEmptied = (): void => {
			if (!willBeEmpty || recordedStep == null || recordedStep.kind === 'empty-skipped') return;

			recordedStep.kind = 'empty-skipped';
			onDidChange();
		};

		try {
			await ports.continueOperation();
		} catch (ex) {
			if (!PausedOperationContinueError.is(ex)) {
				return escalate({
					reason: 'continue-error',
					message: getPresentableErrorMessage(ex),
					stepNumber: stepNumber,
				});
			}

			switch (ex.details?.reason) {
				case 'emptyCommit':
					// Deterministic: the change is already upstream, so the resolved commit is empty.
					// Skip it (the same action the manual flow recommends) and record it.
					try {
						await ports.continueOperation({ skip: true });
					} catch (skipEx) {
						return escalate({
							reason: 'continue-error',
							message: getPresentableErrorMessage(skipEx),
							stepNumber: stepNumber,
						});
					}
					if (recordedStep != null) {
						recordedStep.kind = 'empty-skipped';
						onDidChange();
					}
					return undefined;
				case 'conflicts':
				case 'unmergedFiles':
					// The operation advanced and stopped again further along, so this step is behind us.
					recordEmptied();
					return undefined;
				case 'messageEditFailed':
					// A `reword`/`squash` needed its message edited but the editor couldn't run (the
					// wrapper normally opens the message in the host window and blocks — see
					// `getAutoRebaseMessageEditor`). The step's commit exists with its original or
					// auto-generated message, so hand the rebase back for the user to amend and resume.
					return escalate({
						reason: 'message-edit',
						message: l10n.t(
							'The rebase stopped at a commit whose message needs to be edited — amend the commit message, then resume.',
						),
						stepNumber: stepNumber,
					});
				default:
					return escalate({
						reason: 'continue-error',
						message: ex.localizedMessage,
						stepNumber: stepNumber,
					});
			}
		}

		// The continue succeeded, so the step is behind us either way.
		recordEmptied();

		return undefined;
	};

	while (true) {
		let status = await ports.getPausedOperationStatus(true);
		// No paused operation left — the rebase ran to completion. Check this BEFORE the abort
		// signal so a cancel that lands during the final successful continue reports completion
		// (with its summary + undo record), not a spurious "branch unchanged" abort.
		if (status == null) return { type: 'completed' };
		if (signal.aborted) return { type: 'cancelled' };

		if (status.type !== 'rebase') {
			return escalate({
				reason: 'non-conflict-pause',
				message: describeOperationInsteadOfRebase(status.type),
			});
		}

		// Right after a continue there can be a transient window where the rebase directory exists
		// but REBASE_HEAD doesn't yet — retry once before concluding it needs attention.
		if (!status.isPaused) {
			await ports.delay(150);
			status = await ports.getPausedOperationStatus(true);
			if (status == null) return { type: 'completed' };
			if (status.type !== 'rebase' || !status.isPaused) {
				return escalate({
					reason: 'non-conflict-pause',
					message: l10n.t('The rebase stopped for a reason that can’t be handled automatically.'),
				});
			}
		}

		const stepNumber = status.steps.current.number;
		const totalSteps = status.steps.total;
		lastKnownTotalSteps = totalSteps;
		// Published for progress surfaces; the terminal transitions in the service clear it alongside
		// `progressMessage`.
		session.current = { stepNumber: stepNumber, totalSteps: totalSteps };
		maxIterations ??= totalSteps * 2 + iterationCapSlack;
		if (++iterations > maxIterations) {
			return escalate({
				reason: 'step-cap',
				message: l10n.t('The Auto-Rebase exceeded its step limit.'),
				stepNumber: stepNumber,
			});
		}

		const entries = await ports.listUnmergedEntries();

		// Stall detection: a continued step must either finish the rebase or change the paused
		// state — seeing the same step with the same conflict set (possibly empty) means no
		// progress. This is also the escalation path for a continue genuinely raced by external
		// changes, and the backstop for the staged-resume continue below.
		const iterationKey = `${stepNumber}|${entries
			.map(e => e.path)
			.sort()
			.join('\0')}`;
		if (iterationKey === previousIterationKey) {
			return escalate({
				reason: 'step-cap',
				message: l10n.t('The rebase is not advancing.'),
				stepNumber: stepNumber,
			});
		}

		previousIterationKey = iterationKey;

		if (entries.length === 0) {
			// Paused with nothing conflicted. Continue when the step's resolution is staged, OR when
			// we're resuming a step we escalated for conflicts: no unmerged entries left means the human
			// resolved it — even a resolution matching HEAD (e.g. "stage current" on a both-modified
			// binary) leaves nothing staged and continues as an empty, skipped commit. OR when this is
			// the step the user explicitly took over/resumed at: their click IS consent to continue
			// past a non-conflict pause here. Otherwise it's a genuine non-conflict stop (an interactive
			// `edit`/`break`) that needs a human, including any later one hit mid-run even after an
			// earlier step was consented to.
			const snap = resume?.escalatedStep;
			const resumingThisStep = snap?.stepNumber === stepNumber;
			if (resumingThisStep || stepNumber === resume?.consentStepNumber || (await ports.hasStagedChanges())) {
				// If this is the escalated step being resumed after a manual resolution, record it so
				// the summary spans the whole run (the AI couldn't finish it, but the user did).
				// Best-effort: a snapshot failure must never break the resume. Record at most once.
				if (snap != null && resumingThisStep) {
					try {
						const paths = [...snap.conflictedContents.keys()];
						const after = await ports.readWorkingFiles(paths);
						session.steps.push({
							stepNumber: stepNumber,
							totalSteps: totalSteps,
							commit: {
								sha: status.steps.current.commit?.ref,
								message: status.steps.current.commit?.message,
							},
							kind: 'manual',
							files: paths.map(p => {
								const attempted = snap.resolutions.find(r => r.filePath === p);
								return {
									path: p,
									strategy: attempted?.strategy ?? 'skipped',
									confidence: 1,
									description: attempted?.description ?? '',
									descriptionKind: attempted?.descriptionKind,
									note: l10n.t('Resolved manually'),
									conflictedContent: snap.conflictedContents.get(p),
									resolvedContent: after.get(p),
								};
							}),
						});
						onDidChange();
					} catch {
						// best-effort — never break the resume on a snapshot failure
					}
					// Record at most once (`resume` is defined here since `snap` came from it).
					resume!.escalatedStep = undefined;
				}

				session.phase = 'continuing';
				session.progressMessage = l10n.t('Step {current}/{total} · Continuing…', {
					current: stepNumber,
					total: totalSteps,
				});
				onDidChange();

				const escalated = await continueStep(stepNumber);
				if (escalated != null) return escalated;
				continue;
			}

			return escalate({
				reason: 'non-conflict-pause',
				message: l10n.t('The rebase paused without conflicts and needs your attention.'),
				stepNumber: stepNumber,
			});
		}

		session.phase = 'resolving';
		session.progressMessage = formatPlural(
			l10n.t(
				'{count, plural, one{Step {current}/{total} · Resolving {count} conflict with AI…} other{Step {current}/{total} · Resolving {count} conflicts with AI…}}',
			),
			{ current: String(stepNumber), total: String(totalSteps), count: entries.length },
		);
		onDidChange();

		// Snapshot the conflicted (marker) content BEFORE resolving — both for the summary's
		// before/after diff and for the external-modification guard below.
		const snapshot = await ports.readWorkingFiles(entries.map(e => e.path));

		// What the AI consulted, per file. Accumulated from the progress events because that's the only
		// place the resolver reports it — the resolution itself carries just a count.
		const consultations = new Map<string, ConsultedTool[]>();

		const stepCommit = status.steps.current.commit;
		// Both sides come from the shared helper — `status.HEAD` is the *incoming* ref during a rebase,
		// so deriving "ours" from it (as this did) diffed the incoming side against itself.
		const refs = getResolutionRefs(status);
		const customInstructions = ports.getCustomInstructions();
		const result = await ports.resolveConflicts({
			entries: entries,
			context: {
				...(refs != null ? { refs: refs } : {}),
				// A standing preference ("prefer the incoming side for lockfiles") should govern every
				// conflict AI resolves, not just the ones resolved by hand in the panel.
				...(customInstructions ? { userGuidance: customInstructions } : {}),
				...(stepCommit?.message ? { commitMessage: stepCommit.message } : {}),
				...(previousResolutions.length > 0 ? { previousResolutions: [...previousResolutions] } : {}),
			},
			onProgress: event => {
				switch (event.type) {
					case 'conflict:found':
						session.progressMessage = l10n.t('Step {current}/{total} · Analyzing {file}…', {
							current: stepNumber,
							total: totalSteps,
							file: event.filePath,
						});
						break;
					case 'resolution:applied':
						session.progressMessage = l10n.t('Step {current}/{total} · Resolved {file}', {
							current: stepNumber,
							total: totalSteps,
							file: event.filePath,
						});
						break;
					case 'resolution:failed':
						session.progressMessage = l10n.t('Step {current}/{total} · Couldn’t resolve {file}', {
							current: stepNumber,
							total: totalSteps,
							file: event.filePath,
						});
						break;
					case 'resolver:tool-call':
						// The AI is consulting the repository (reading a file at a ref, blaming, searching)
						// because the hunk alone was ambiguous — report it so a long step doesn't look stalled,
						// and keep it so the summary can cite the evidence after this line is overwritten.
						recordConsultation(consultations, event);
						session.progressMessage = l10n.t('Step {current}/{total} · Inspecting {tool} for {file}…', {
							current: stepNumber,
							total: totalSteps,
							tool: event.tool,
							file: event.filePath,
						});
						break;
					default:
						return;
				}
				onDidChange();
			},
		});

		if (signal.aborted) return { type: 'cancelled' };

		// ---- Gates — all evaluated before anything is written to disk ----

		const handoff = {
			resolutions: result.resolutions,
			conflictedContents: snapshot,
			errors: result.errors.map(e => ({ filePath: e.filePath, error: e.error })),
			skipped: (result.skipped ?? []).map(s => ({ filePath: s.filePath, reason: s.reason })),
			consultations: consultations,
		};

		if (result.errors.length > 0) {
			// An availability failure isn't a file that resisted resolution — it's the run losing AI, so
			// every remaining step would fail identically. Say that instead of naming the file, which
			// otherwise reads as "the AI examined this and gave up" and sends the user looking at the
			// wrong thing. The reason is only here to be read because the port throws the real `AIError`.
			const unavailable = result.errors.find(e => isAIUnavailableError(e.error));
			if (unavailable != null) {
				return escalate(
					{
						reason: 'ai-unavailable',
						// The reason goes last: not every error's text ends a sentence, so it can't run into another one
						message: l10n.t('Auto-Rebase stopped, so this step’s conflicts are still unresolved: {error}', {
							error: getPresentableErrorMessage(unavailable.error),
						}),
						stepNumber: stepNumber,
						files: result.errors.map(e => ({
							path: e.filePath,
							error: getPresentableErrorMessage(e.error),
						})),
					},
					handoff,
				);
			}

			return escalate(
				{
					reason: 'resolve-errors',
					message: formatPlural(
						l10n.t(
							'{count, plural, one{The AI couldn’t resolve {file}.} other{The AI couldn’t resolve {count} files.}}',
						),
						{ file: result.errors[0].filePath, count: result.errors.length },
					),
					stepNumber: stepNumber,
					files: result.errors.map(e => ({ path: e.filePath, error: getPresentableErrorMessage(e.error) })),
				},
				handoff,
			);
		}

		if (result.skipped != null && result.skipped.length > 0) {
			return escalate(
				{
					reason: 'skipped-files',
					message: formatPlural(
						l10n.t(
							'{count, plural, one{{file} can’t be resolved automatically (no conflict markers).} other{{count} files can’t be resolved automatically (no conflict markers).}}',
						),
						{ file: result.skipped[0].filePath, count: result.skipped.length },
					),
					stepNumber: stepNumber,
					files: result.skipped.map(s => ({ path: s.filePath })),
				},
				handoff,
			);
		}

		// A `skipped`-strategy resolution means the AI resolved zero markers (`content: ''`) — it
		// passes the confidence gate but would apply nothing, letting the loop stage the still-
		// marker-laden file and commit raw conflict markers into history. Escalate instead. Gate
		// before low-confidence so a high-confidence skip (the exact bug) is caught here.
		const skippedResolutions = result.resolutions.filter(r => r.strategy === 'skipped');
		if (skippedResolutions.length > 0) {
			return escalate(
				{
					reason: 'skipped-files',
					message: formatPlural(
						l10n.t(
							'{count, plural, one{{file} can’t be resolved automatically (no conflict markers were resolved).} other{{count} files can’t be resolved automatically (no conflict markers were resolved).}}',
						),
						{ file: skippedResolutions[0].filePath, count: skippedResolutions.length },
					),
					stepNumber: stepNumber,
					files: skippedResolutions.map(r => ({ path: r.filePath })),
				},
				handoff,
			);
		}

		// `deleted` resolutions are deterministic (both-deleted), not AI guesses — exempt.
		const threshold = ports.getConfidenceThreshold();
		const lowConfidence = result.resolutions.filter(r => r.strategy !== 'deleted' && r.confidence < threshold);
		if (lowConfidence.length > 0) {
			return escalate(
				{
					reason: 'low-confidence',
					message: formatPlural(
						l10n.t(
							'{count, plural, one{AI confidence was too low for {file}.} other{AI confidence was too low for {count} files.}}',
						),
						{ file: lowConfidence[0].filePath, count: lowConfidence.length },
					),
					stepNumber: stepNumber,
					files: lowConfidence.map(r => ({ path: r.filePath, confidence: r.confidence })),
				},
				handoff,
			);
		}

		// ---- External-modification guard: refuse to write over anything that changed while the
		// AI was working (edited file, externally continued/aborted rebase, …) ----

		const [stillUnmerged, recheck] = await Promise.all([
			ports.listUnmergedPaths(),
			ports.readWorkingFiles(result.resolutions.map(r => r.filePath)),
		]);
		const externallyModified =
			result.resolutions.some(r => !stillUnmerged.has(r.filePath)) ||
			result.resolutions.some(r => recheck.get(r.filePath) !== snapshot.get(r.filePath));
		let recheckedStatus: GitPausedOperationStatus | undefined;
		if (
			externallyModified ||
			(recheckedStatus = await ports.getPausedOperationStatus(true)) == null ||
			recheckedStatus.type !== 'rebase' ||
			recheckedStatus.steps.current.number !== stepNumber
		) {
			return escalate({
				reason: 'external-modification',
				message: l10n.t('The working tree or rebase state changed while resolving — nothing was applied.'),
				stepNumber: stepNumber,
			});
		}

		session.phase = 'applying';
		session.progressMessage = l10n.t('Step {current}/{total} · Applying resolutions…', {
			current: stepNumber,
			total: totalSteps,
		});
		onDidChange();

		await ports.applyResolutions(result.resolutions);
		// `applyResolutions` stages content but not deletions — stage every applied path once
		// (idempotent for the rest) so the step can be continued.
		await ports.stageFiles(result.resolutions.map(r => r.filePath));

		const step: AutoRebaseStepRecord = {
			stepNumber: stepNumber,
			totalSteps: totalSteps,
			commit: { sha: stepCommit?.ref, message: stepCommit?.message },
			kind: 'conflicts',
			files: result.resolutions.map(r => ({
				path: r.filePath,
				strategy: r.strategy,
				confidence: r.confidence,
				description: r.description,
				descriptionKind: r.descriptionKind,
				note: r.note,
				conflictedContent: snapshot.get(r.filePath),
				resolvedContent: r.strategy !== 'skipped' ? r.content : undefined,
				toolCallCount: r.metrics?.toolCallCount,
				stepCount: r.metrics?.stepCount,
				consulted: getConsultations(consultations, r.filePath),
			})),
		};
		session.steps.push(step);

		previousResolutions.push(...result.resolutions);
		capRecent(previousResolutions);

		// A conflicted step the user marked `edit` must NOT be auto-continued: git delivers the edit
		// stop AS the conflict stop (after `--continue` commits, the rebase proceeds — there is no
		// second stop), so continuing would silently consume the user's requested pause. Their
		// resolutions are applied and staged; hand the rebase back for the editing git promised them.
		if ((await ports.getStepTodoAction?.()) === 'edit') {
			// Surface the just-recorded step (summary + per-step telemetry) before stopping
			onDidChange();
			return escalate({
				reason: 'edit-step',
				message: l10n.t(
					'Conflicts at the commit you marked `edit` were resolved and staged — make your changes now, then continue the rebase.',
				),
				stepNumber: stepNumber,
			});
		}

		session.phase = 'continuing';
		session.progressMessage = l10n.t('Step {current}/{total} · Continuing…', {
			current: stepNumber,
			total: totalSteps,
		});
		onDidChange();

		const escalated = await continueStep(stepNumber, step);
		if (escalated != null) return escalated;
	}
}
