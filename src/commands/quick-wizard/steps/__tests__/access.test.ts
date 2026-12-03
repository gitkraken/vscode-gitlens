import * as assert from 'assert';
import { SubscriptionState } from '../../../../constants.subscription.js';
import type { Container } from '../../../../container.js';
import type { FeatureAccess } from '../../../../features.js';
import type { Subscription } from '../../../../plus/gk/models/subscription.js';
import { getAccessGateErrorMessage } from '../access.js';

suite('Access Step Test Suite', () => {
	suite('getAccessGateErrorMessage', () => {
		const container = {} as unknown as Container;

		function createSubscription(state: SubscriptionState, verified = true): Subscription {
			return {
				account: {
					id: 'account-id',
					name: 'Test Account',
					email: 'test@example.com',
					verified: verified,
					createdOn: '2026-01-01T00:00:00.000Z',
				},
				plan: {
					actual: { id: 'community-with-account' },
					effective: { id: 'community-with-account' },
				},
				state: state,
			} as unknown as Subscription;
		}

		function createDeniedAccess(subscription: Subscription): FeatureAccess {
			return {
				allowed: false,
				subscription: { current: subscription, required: 'pro' },
			};
		}

		function getMessage(
			state: SubscriptionState,
			action: 'start a review' | 'start work' | 'use Launchpad' = 'use Launchpad',
		): Promise<string> {
			return getAccessGateErrorMessage(
				container,
				'launchpad',
				undefined,
				action,
				createDeniedAccess(createSubscription(state)),
			);
		}

		test('TrialExpired points to upgrading', async () => {
			assert.strictEqual(
				await getMessage(SubscriptionState.TrialExpired, 'start work'),
				'Your GitLens Pro trial has ended. Upgrade to GitLens Pro to start work.',
			);
		});

		test('TrialReactivationEligible points to reactivation', async () => {
			assert.strictEqual(
				await getMessage(SubscriptionState.TrialReactivationEligible),
				'Your GitLens Pro trial has ended. Reactivate your Pro trial or upgrade to GitLens Pro to use Launchpad.',
			);
		});

		test('PaidExpired points to renewing', async () => {
			assert.strictEqual(
				await getMessage(SubscriptionState.PaidExpired, 'start a review'),
				'Your paid plan has expired. Renew your plan to start a review.',
			);
		});

		test('Community keeps the generic signed-in message', async () => {
			assert.strictEqual(
				await getMessage(SubscriptionState.Community),
				'GitLens Pro is required to use Launchpad.',
			);
		});

		test('verification required keeps the verification message', async () => {
			const access = createDeniedAccess(createSubscription(SubscriptionState.VerificationRequired, false));
			assert.strictEqual(
				await getAccessGateErrorMessage(container, 'launchpad', undefined, 'use Launchpad', access),
				'Verify your email address to use Launchpad.',
			);
		});

		test('signed out keeps the sign-in message', async () => {
			const subscription = createSubscription(SubscriptionState.Community);
			const access = createDeniedAccess({ ...subscription, account: undefined });
			assert.strictEqual(
				await getAccessGateErrorMessage(container, 'launchpad', undefined, 'use Launchpad', access),
				'Sign in to GitLens or start a Pro trial to use Launchpad.',
			);
		});
	});
});
