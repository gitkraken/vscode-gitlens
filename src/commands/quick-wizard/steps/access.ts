import { l10n, ThemeIcon } from 'vscode';
import { SubscriptionState } from '../../../constants.subscription.js';
import { Container } from '../../../container.js';
import type { FeatureAccess, PlusFeatures, RepoFeatureAccess } from '../../../features.js';
import type { GlRepository } from '../../../git/models/repository.js';
import { getSubscriptionNextPaidPlanId, isSubscriptionPaidPlan } from '../../../plus/gk/utils/subscription.utils.js';
import { createQuickPickSeparator } from '../../../quickpicks/items/common.js';
import type { DirectiveQuickPickItem } from '../../../quickpicks/items/directive.js';
import { createDirectiveQuickPickItem, Directive } from '../../../quickpicks/items/directive.js';
import { executeCommand } from '../../../system/-webview/command.js';
import { getIconPathUris } from '../../../system/-webview/vscode.js';
import type { AsyncStepResultGenerator, PartialStepState, StepSelection } from '../models/steps.js';
import { StepResultBreak } from '../models/steps.js';
import type { StepController } from '../stepsController.js';
import { canPickStepContinue, createPickStep } from '../utils/steps.utils.js';

export async function getAccessGateErrorMessage(
	container: Container,
	feature: PlusFeatures,
	repoPath: string | undefined,
	action: 'start a review' | 'start work' | 'use Launchpad',
	deniedAccess?: FeatureAccess | RepoFeatureAccess,
): Promise<string> {
	const access = deniedAccess ?? (await container.git.access(feature, repoPath));
	if (access.subscription.current.account?.verified === false) {
		switch (action) {
			case 'start work':
				return l10n.t('Verify your email address to start work.');
			case 'use Launchpad':
				return l10n.t('Verify your email address to use Launchpad.');
			case 'start a review':
				return l10n.t('Verify your email address to start a review.');
		}
	}

	if (access.subscription.current.state === SubscriptionState.TrialExpired) {
		switch (action) {
			case 'start work':
				return l10n.t('Your GitLens Pro trial has ended. Upgrade to GitLens Pro to start work.');
			case 'use Launchpad':
				return l10n.t('Your GitLens Pro trial has ended. Upgrade to GitLens Pro to use Launchpad.');
			case 'start a review':
				return l10n.t('Your GitLens Pro trial has ended. Upgrade to GitLens Pro to start a review.');
		}
	}

	if (access.subscription.current.state === SubscriptionState.TrialReactivationEligible) {
		switch (action) {
			case 'start work':
				return l10n.t(
					'Your GitLens Pro trial has ended. Reactivate your Pro trial or upgrade to GitLens Pro to start work.',
				);
			case 'use Launchpad':
				return l10n.t(
					'Your GitLens Pro trial has ended. Reactivate your Pro trial or upgrade to GitLens Pro to use Launchpad.',
				);
			case 'start a review':
				return l10n.t(
					'Your GitLens Pro trial has ended. Reactivate your Pro trial or upgrade to GitLens Pro to start a review.',
				);
		}
	}

	if (access.subscription.current.state === SubscriptionState.PaidExpired) {
		switch (action) {
			case 'start work':
				return l10n.t('Your paid plan has expired. Renew your plan to start work.');
			case 'use Launchpad':
				return l10n.t('Your paid plan has expired. Renew your plan to use Launchpad.');
			case 'start a review':
				return l10n.t('Your paid plan has expired. Renew your plan to start a review.');
		}
	}

	if (
		access.subscription.required != null &&
		isSubscriptionPaidPlan(access.subscription.required) &&
		access.subscription.current.account != null
	) {
		switch (action) {
			case 'start work':
				return l10n.t('GitLens Pro is required to start work.');
			case 'use Launchpad':
				return l10n.t('GitLens Pro is required to use Launchpad.');
			case 'start a review':
				return l10n.t('GitLens Pro is required to start a review.');
		}
	}

	switch (action) {
		case 'start work':
			return l10n.t('Sign in to GitLens or start a Pro trial to start work.');
		case 'use Launchpad':
			return l10n.t('Sign in to GitLens or start a Pro trial to use Launchpad.');
		case 'start a review':
			return l10n.t('Sign in to GitLens or start a Pro trial to start a review.');
	}
}

export async function* ensureAccessStep<
	State extends PartialStepState & { repo?: GlRepository },
	Context extends { title: string },
>(
	container: Container,
	feature: PlusFeatures,
	state: State,
	context: Context,
	parentStep: StepController<any>,
	interactive: boolean = true,
): AsyncStepResultGenerator<FeatureAccess | RepoFeatureAccess> {
	const access = await container.git.access(feature, state.repo?.path);
	if (access.allowed) {
		parentStep.skip();
		return access;
	}

	const directives: DirectiveQuickPickItem[] = [];
	let placeholder: string;
	if (access.subscription.current.account?.verified === false) {
		directives.push(
			createDirectiveQuickPickItem(Directive.RequiresVerification, true),
			createQuickPickSeparator(),
			createDirectiveQuickPickItem(Directive.Cancel),
		);
		placeholder = l10n.t('You must verify your email before you can continue');
	} else {
		if (access.subscription.required == null) {
			parentStep.skip();
			return access;
		}

		const promo = await container.productConfig.getApplicablePromo(
			access.subscription.current.state,
			getSubscriptionNextPaidPlanId(access.subscription.current),
			'gate',
		);
		const detail = promo?.content?.quickpick.detail;

		switch (access.subscription.current.state) {
			case SubscriptionState.TrialExpired:
				placeholder = l10n.t('Your GitLens Pro trial has ended — upgrade to unlock this feature');
				break;
			case SubscriptionState.TrialReactivationEligible:
				placeholder = l10n.t(
					'Your GitLens Pro trial has ended — reactivate your Pro trial or upgrade to unlock this feature',
				);
				break;
			case SubscriptionState.PaidExpired:
				placeholder = l10n.t('Your paid plan has expired — renew your plan to unlock this feature');
				break;
			default:
				switch (feature) {
					case 'graph':
					case 'timeline':
					case 'worktrees':
						placeholder =
							isSubscriptionPaidPlan(access.subscription.required) &&
							access.subscription.current.account != null
								? l10n.t('Unlock this feature for privately hosted repos with GitLens Pro')
								: l10n.t('Try GitLens Pro to unlock this feature for privately hosted repos');
						break;
					default:
						placeholder =
							isSubscriptionPaidPlan(access.subscription.required) &&
							access.subscription.current.account != null
								? l10n.t('Unlock this feature with GitLens Pro')
								: l10n.t('Try GitLens Pro to unlock this feature');
						break;
				}
				break;
		}

		if (isSubscriptionPaidPlan(access.subscription.required) && access.subscription.current.account != null) {
			if (access.subscription.current.state === SubscriptionState.TrialReactivationEligible) {
				directives.push(
					createDirectiveQuickPickItem(Directive.ReactivateProTrial, true),
					createDirectiveQuickPickItem(Directive.RequiresPaidSubscription, false, { detail: detail }),
					createQuickPickSeparator(),
					createDirectiveQuickPickItem(Directive.Cancel),
				);
			} else if (access.subscription.current.state === SubscriptionState.PaidExpired) {
				directives.push(
					createDirectiveQuickPickItem(Directive.RequiresPaidSubscription, true, {
						label: l10n.t('Renew Plan'),
						detail: detail,
					}),
					createQuickPickSeparator(),
					createDirectiveQuickPickItem(Directive.Cancel),
				);
			} else {
				directives.push(
					createDirectiveQuickPickItem(Directive.RequiresPaidSubscription, true, { detail: detail }),
					createQuickPickSeparator(),
					createDirectiveQuickPickItem(Directive.Cancel),
				);
			}
		} else {
			directives.push(
				createDirectiveQuickPickItem(Directive.StartProTrial, true),
				createDirectiveQuickPickItem(Directive.SignIn),
				createQuickPickSeparator(),
				createDirectiveQuickPickItem(Directive.Cancel),
			);
		}
	}

	switch (feature) {
		case 'launchpad':
			directives.splice(
				0,
				0,
				createDirectiveQuickPickItem(Directive.Cancel, undefined, {
					label: l10n.t(
						'Launchpad prioritizes your pull requests to keep you focused and your team unblocked',
					),
					detail: l10n.t('Click to learn more about Launchpad'),
					iconPath: new ThemeIcon('rocket'),
					onDidSelect: () => void executeCommand('gitlens.showWelcomeView'),
				}),
				createQuickPickSeparator(),
			);
			break;
		case 'startReview':
			directives.splice(
				0,
				0,
				createDirectiveQuickPickItem(Directive.Noop, undefined, {
					label: l10n.t('Start reviewing a pull request from your connected integrations'),
					iconPath: new ThemeIcon('git-pull-request'),
				}),
				createQuickPickSeparator(),
			);
			break;
		case 'startWork':
			directives.splice(
				0,
				0,
				createDirectiveQuickPickItem(Directive.Noop, undefined, {
					label: l10n.t('Start work on an issue from your connected integrations'),
					iconPath: new ThemeIcon('issues'),
				}),
				createQuickPickSeparator(),
			);
			break;
		case 'associateIssueWithBranch':
			directives.splice(
				0,
				0,
				createDirectiveQuickPickItem(Directive.Noop, undefined, {
					label: l10n.t('Connect your branches to their associated issues'),
					iconPath: new ThemeIcon('issues'),
				}),
				createQuickPickSeparator(),
			);
			break;
		case 'worktrees':
			directives.splice(
				0,
				0,
				createDirectiveQuickPickItem(Directive.Noop, undefined, {
					label: l10n.t(
						'Worktrees minimize context switching by allowing simultaneous work on multiple branches',
					),
					iconPath: getIconPathUris(Container.instance, 'icon-repo.svg'),
				}),
			);
			break;
	}

	// A non-interactive (e.g. programmatic/MCP) caller can't answer the gate; signal a break so the
	// wizard can settle its result instead of yielding a quick pick no one will pick (see #5679).
	if (!interactive) return StepResultBreak;

	const step = createPickStep<DirectiveQuickPickItem>({
		title: context.title,
		placeholder: placeholder,
		items: directives,
		buttons: [],
		isConfirmationStep: true,
	});

	const selection: StepSelection<typeof step> = yield step;
	return canPickStepContinue(step, state, selection) ? access : StepResultBreak;
}
