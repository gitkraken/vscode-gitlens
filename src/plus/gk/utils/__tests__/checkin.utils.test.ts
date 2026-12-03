import * as assert from 'assert';
import { SubscriptionState } from '../../../../constants.subscription.js';
import type { GKCheckInResponse } from '../../models/checkin.js';
import { getSubscriptionFromCheckIn } from '../checkin.utils.js';
import { computeSubscriptionState } from '../subscription.utils.js';

suite('Check-in Utils Test Suite', () => {
	suite('getSubscriptionFromCheckIn', () => {
		test('keeps an expired paid license so its state computes to paid-expired', () => {
			const data: GKCheckInResponse = {
				user: {
					id: 'user-id',
					name: 'Test Account',
					email: 'test@example.com',
					status: 'activated',
					createdDate: '2024-01-01T00:00:00.000Z',
				},
				licenses: {
					paidLicenses: {
						'gitkraken_v1-pro': {
							latestStatus: 'expired',
							latestStartDate: '2024-01-01T00:00:00.000Z',
							latestEndDate: '2025-01-01T00:00:00.000Z',
							organizationId: undefined,
						},
					},
					effectiveLicenses: {},
				},
			};

			const subscription = getSubscriptionFromCheckIn(data, []);
			assert.strictEqual(subscription.plan.actual.id, 'pro');
			assert.strictEqual(computeSubscriptionState(subscription), SubscriptionState.PaidExpired);
		});
	});
});
