import * as assert from 'node:assert/strict';
import { mock } from 'node:test';
import { suite, teardown, test } from 'mocha';
import { RequestRateLimitError } from '@gitlens/git/errors.js';
import { Emitter } from '@gitlens/utils/event.js';
import { defer } from '@gitlens/utils/promise.js';
import { ConfiguredIntegrationService } from '../authentication/configuredIntegrationService.js';
import type { ConfiguredIntegrationDescriptor, ProviderAuthenticationSession } from '../authentication/models.js';
import { IssuesCloudHostIntegrationId } from '../constants.js';
import { createExtensionIntegrationManager } from '../extensionManager.js';
import type { TrelloCardDeleteOptions, TrelloCardWriteFailure } from '../index.js';
import { createIntegrationManager } from '../index.js';
import { createIntegrationService } from '../integrationService.js';
import { TrelloIntegration } from '../providers/trello.js';
import { createFakeRuntime } from './fakeRuntime.js';
import { assertRestWriteIntents, recordHttpRequests } from './recordingHttp.js';

const providerId = IssuesCloudHostIntegrationId.Trello;
const member = { id: '000000000000000000000001', username: 'viewer', fullName: 'Trello Viewer' };
const board = {
	id: '000000000000000000000002',
	name: 'Board',
	url: 'https://trello.com/b/BoardXYZ',
	closed: false,
	memberships: [{ idMember: member.id, memberType: 'normal' }],
};
const otherBoard = { ...board, id: '000000000000000000000003', name: 'Other board' };
const observerBoard = {
	...otherBoard,
	memberships: [{ idMember: member.id, memberType: 'observer' }],
};
const source = { id: '000000000000000000000004', name: 'To Do', idBoard: board.id, closed: false };
const destination = { ...source, id: '000000000000000000000005', name: 'Done' };
const archivedList = { ...source, id: '000000000000000000000006', name: 'Archived list', closed: true };
const card = {
	id: '000000000000000000000007',
	idShort: 12,
	shortLink: 'CardAB12',
	url: 'https://trello.com/c/CardAB12/12-card',
	name: 'Card',
	desc: 'Original description',
	idBoard: board.id,
	idList: source.id,
	closed: false,
	dateLastActivity: '2026-12-05T14:00:00.000Z',
};
const scope = { connectionId: 'selected', expectedAccountId: member.id };
const pin = { ...scope, boardId: board.id, listId: source.id, cardId: card.id };
const create = { ...pin, action: 'create', name: 'New card', description: '**Markdown**' } as const;
const edit = { ...pin, action: 'edit', name: 'Renamed' } as const;
const move = { ...pin, action: 'move', destinationBoardId: board.id, destinationListId: destination.id } as const;
const deletion = {
	...pin,
	shortLink: card.shortLink,
	closed: card.closed,
	confirmed: true,
} satisfies TrelloCardDeleteOptions;

type Call = { method: string; path: string; fields?: Record<string, unknown> };
type Respond = (call: Call) => Response | undefined | Promise<Response | undefined>;

async function setup(
	respond?: Respond,
	hostGetSession?: (session: ProviderAuthenticationSession) => Promise<ProviderAuthenticationSession>,
	sessionOverrides?: Partial<ProviderAuthenticationSession>,
) {
	const runtime = createFakeRuntime();
	const configured = new ConfiguredIntegrationService(runtime);
	const session = {
		id: scope.connectionId,
		accessToken: 'selected-token',
		appKey: 'selected-app-key',
		account: { id: 'backend-account', label: 'Selected' },
		scopes: [],
		cloud: true,
		type: 'oauth',
		domain: 'trello.com',
		...sessionOverrides,
	} as const;
	await configured.storeSession(providerId, session);
	await configured.storeSession(providerId, { ...session, id: 'primary', accessToken: 'primary-token' });
	await configured.setPrimaryConnection(providerId, 'primary');
	const hostChanges = new Emitter<void>();
	const getSecret = runtime.storage.getSecret;
	let storageFailed = false;
	runtime.storage.getSecret = async key => {
		if (storageFailed) throw new Error('Storage unavailable');

		return getSecret(key);
	};
	const manager = createIntegrationManager({
		...runtime,
		hooks: {
			...runtime.hooks,
			createAuthenticationProvider: async () =>
				hostGetSession == null
					? undefined
					: {
							onDidChange: hostChanges.event,
							getSession: () => hostGetSession(session),
							deleteSession: async () => {},
							deleteAllSessions: async () => {},
							dispose: () => hostChanges.dispose(),
						},
		},
	});
	const calls: Call[] = [];
	let current: typeof card | undefined = { ...card };
	runtime.http.fetch = async (input, init) => {
		const url = new URL(input);
		assert.equal(url.origin, 'https://api.trello.com');
		assert.equal(url.searchParams.has('token'), false);
		assert.equal(url.searchParams.has('key'), false);
		if (url.pathname === '/1/members/me/boards') {
			assert.equal(url.searchParams.get('filter'), 'open');
			assert.equal(url.searchParams.get('lists'), 'open');
		}
		assert.equal(init?.redirect, 'error');
		assert.equal(init?.credentials, 'omit');
		assert.equal(
			new Headers(init?.headers).get('authorization'),
			'OAuth oauth_consumer_key="selected-app-key", oauth_token="selected-token"',
		);
		const call = {
			method: init?.method ?? 'GET',
			path: url.pathname,
			fields: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
		};
		calls.push(call);
		const override = await respond?.(call);
		if (override != null) return override;

		if (call.method === 'POST' && call.path === '/1/cards') {
			return Response.json({ ...card, id: '000000000000000000000008', ...call.fields });
		}
		if (call.method === 'PUT' && call.path === `/1/cards/${card.id}`) {
			current = { ...card, ...current, ...call.fields };
			return Response.json(current);
		}
		if (call.method === 'DELETE' && call.path === `/1/cards/${card.id}`) {
			current = undefined;
			return Response.json({ _value: null });
		}

		switch (call.path) {
			case '/1/members/me':
				return Response.json(member);
			case '/1/members/me/boards':
				return Response.json([
					{ ...board, lists: [source, destination, archivedList] },
					observerBoard,
					{ ...board, closed: true },
				]);
			case `/1/boards/${board.id}`:
				return Response.json(board);
			case `/1/boards/${otherBoard.id}`:
				return Response.json(otherBoard);
			case `/1/boards/${board.id}/lists`:
				return Response.json([source, destination, archivedList]);
			case `/1/boards/${otherBoard.id}/lists`:
				return Response.json([]);
			case `/1/lists/${archivedList.id}`:
				return Response.json(archivedList);
			case `/1/lists/${source.id}`:
				return Response.json(source);
			case `/1/cards/${card.id}`:
			case `/1/cards/${card.shortLink}`:
				return current == null ? new Response('card not found', { status: 404 }) : Response.json(current);
			default:
				return new Response('not found', { status: 404 });
		}
	};

	return {
		requests: recordHttpRequests(runtime.http),
		manager: manager,
		calls: calls,
		mutations: () => calls.filter(call => call.method !== 'GET'),
		replaceAppKey: () => configured.storeSession(providerId, { ...session, appKey: 'replacement-key' }),
		expireSession: () => configured.storeSession(providerId, { ...session, expiresAt: new Date(0) }),
		failSecretReads: (failed = true) => {
			storageFailed = failed;
		},
		dispose: () => {
			manager.dispose();
			configured.dispose();
			hostChanges.dispose();
		},
	};
}

function refused(reason: TrelloCardWriteFailure['reason']): TrelloCardWriteFailure {
	return { ok: false, reason: reason, mutationDispatched: false };
}

function stubPinnedSession(
	integration: TrelloIntegration,
	resolve: (
		connection: ConfiguredIntegrationDescriptor,
		isSelectionCurrent: () => boolean,
		accept?: (session: ProviderAuthenticationSession) => boolean,
	) => Promise<
		| { session: ProviderAuthenticationSession; isCurrent: () => Promise<boolean>; isRetired: () => boolean }
		| undefined
	>,
): void {
	(integration as unknown as { getPinnedWriteSession: typeof resolve }).getPinnedWriteSession = resolve;
}

suite('Trello card writes', () => {
	let fixture: Awaited<ReturnType<typeof setup>> | undefined;
	teardown(() => {
		fixture?.dispose();
		fixture = undefined;
	});

	for (const [label, appKey] of [
		['missing', undefined],
		['empty', ''],
		['valid', 'key'],
	] as const) {
		test(`applies the pinned session acceptance policy before tracking (${label} app key)`, async () => {
			const service = createIntegrationService(createFakeRuntime());
			try {
				const session: ProviderAuthenticationSession = {
					id: scope.connectionId,
					accessToken: 'token',
					account: { id: member.id, label: 'Selected' },
					scopes: [],
					cloud: true,
					type: 'oauth',
					domain: 'trello.com',
					...(appKey !== undefined ? { appKey: appKey } : {}),
				};
				await service['configuredIntegrationService'].storeSession(providerId, session);
				const integration = await service.get(providerId);
				assert.ok(integration instanceof TrelloIntegration);
				const trackWriteSession = mock.method(
					integration as unknown as { trackWriteSession: TrelloIntegration['trackWriteSession'] },
					'trackWriteSession',
				);
				const trackStoredSession = mock.method(service['authenticationService'], 'trackStoredSession');
				const connection = await integration.getCardWriteConnection(
					{ id: session.id, cloud: true, integrationId: providerId, scopes: '' },
					() => true,
				);

				if (appKey) {
					assert.equal(connection?.appKey, appKey);
					assert.equal(connection.accessToken, session.accessToken);
					assert.equal(trackWriteSession.mock.callCount(), 1);
					assert.ok(trackStoredSession.mock.callCount() > 0);
				} else {
					assert.equal(connection, undefined);
					assert.deepEqual(
						{ write: trackWriteSession.mock.callCount(), stored: trackStoredSession.mock.callCount() },
						{ write: 0, stored: 0 },
					);
				}
			} finally {
				mock.restoreAll();
				service.dispose();
			}
		});
	}

	test('refuses a pinned session without an app key and preserves a valid connection', async () => {
		const service = createIntegrationService(createFakeRuntime());
		try {
			const integration = await service.get(providerId);
			assert.ok(integration instanceof TrelloIntegration);
			const session: ProviderAuthenticationSession = {
				id: 'selected',
				accessToken: 'token',
				account: { id: member.id, label: 'Selected' },
				scopes: [],
				cloud: true,
				type: 'oauth',
				domain: 'trello.com',
			};
			const isCurrent = async () => true;
			const isRetired = () => false;
			stubPinnedSession(integration, async () => ({
				session: session,
				isCurrent: isCurrent,
				isRetired: isRetired,
			}));
			assert.equal(
				await integration.getCardWriteConnection(
					{ id: 'selected', cloud: true, integrationId: providerId, scopes: '' },
					() => true,
				),
				undefined,
			);
			stubPinnedSession(integration, async () => ({
				session: { ...session, appKey: 'key' },
				isCurrent: isCurrent,
				isRetired: isRetired,
			}));
			assert.deepEqual(
				await integration.getCardWriteConnection(
					{ id: 'selected', cloud: true, integrationId: providerId, scopes: '' },
					() => true,
				),
				{
					appKey: 'key',
					accessToken: 'token',
					isCurrent: isCurrent,
					isRetired: isRetired,
				},
			);
		} finally {
			service.dispose();
		}
	});

	test('refuses a session without an app key before provider requests', async () => {
		fixture = await setup(undefined, undefined, { appKey: undefined });
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), refused('no-connection'));
		assert.deepEqual(fixture.requests, []);
	});

	test('refuses a read with a malformed expected account before provider requests', async () => {
		fixture = await setup();
		assert.deepEqual(
			await fixture.manager.getTrelloCardWriteOptions({ ...pin, expectedAccountId: 'malformed' }),
			refused('invalid-input'),
		);
		assert.deepEqual(fixture.calls, []);
	});

	(['deactivated', 'unconfirmed'] as const).forEach(flag => {
		test(`refuses writes for a ${flag} normal board member`, async () => {
			fixture = await setup(call =>
				call.path === `/1/boards/${board.id}`
					? Response.json({ ...board, memberships: [{ ...board.memberships[0], [flag]: true }] })
					: undefined,
			);
			assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), refused('forbidden'));
			assert.deepEqual(fixture.mutations(), []);
		});
	});

	(['archive', 'restore'] as const).forEach(action => {
		test(`reports an uncertain ${action} when only the receipt archived state disagrees`, async () => {
			fixture = await setup(call =>
				call.path === `/1/cards/${card.id}`
					? Response.json({ ...card, closed: action === 'restore' })
					: undefined,
			);
			assert.deepEqual(await fixture.manager.writeTrelloCard({ ...pin, action: action }), {
				ok: false,
				reason: 'unknown',
				applied: 'maybe',
			});
			assert.deepEqual(fixture.mutations(), [
				{ method: 'PUT', path: `/1/cards/${card.id}`, fields: { closed: action === 'archive' } },
			]);
		});
	});

	([401, 403] as const).forEach(status => {
		test(`classifies a Trello ${status} insufficient_scope challenge without body evidence`, async () => {
			fixture = await setup(call =>
				call.method === 'DELETE'
					? new Response(null, {
							status: status,
							headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' },
						})
					: undefined,
			);
			assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), {
				ok: false,
				reason: 'insufficient-scope',
			});
			assert.equal(fixture.mutations().length, 1);
		});
	});

	test('refuses to restore an open card before dispatch', async () => {
		fixture = await setup();
		assert.deepEqual(await fixture.manager.writeTrelloCard({ ...pin, action: 'restore' }), refused('card-open'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('accepts a 204 delete receipt without a response body', async () => {
		fixture = await setup(call => (call.method === 'DELETE' ? new Response(null, { status: 204 }) : undefined));
		const result = await fixture.manager.deleteTrelloCard(deletion);
		assert.ok(result.ok);
		assert.deepEqual(result.deletion, { permanent: true });
		assert.equal(result.card.id, card.id);
		assert.equal(fixture.mutations().length, 1);
	});

	test('reports an uncertain delete on an unexpected successful transport status', async () => {
		fixture = await setup(call => (call.method === 'DELETE' ? new Response(null, { status: 202 }) : undefined));
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('discovers the Trello member, writable open boards and their open lists', async () => {
		fixture = await setup();
		const { manager } = fixture;
		const options = await manager.getTrelloCardCreateOptions({ connectionId: scope.connectionId });
		assert.ok(options.ok);
		assert.deepEqual(options.account, { id: member.id, username: member.username, name: member.fullName });
		assert.deepEqual(
			options.boards.map(item => item.id),
			[board.id],
		);
		assert.deepEqual(
			options.boards[0]?.lists.map(list => list.id),
			[source.id, destination.id],
		);
		assert.deepEqual(await manager.getTrelloCardCreateOptions({ ...scope, boardId: board.id }), options);
		assert.equal((await manager.getTrelloCardCreateOptions({ ...scope, boardId: archivedList.id })).ok, false);
		assert.deepEqual(fixture.mutations(), []);
	});

	test('creates with the pinned member, board and list and returns the provider receipt', async () => {
		fixture = await setup();
		const result = await fixture.manager.writeTrelloCard(create);
		assert.ok(result.ok);
		assert.equal(result.action, 'create');
		assertRestWriteIntents(fixture.requests, ['POST']);
		assert.equal(result.card.id, '000000000000000000000008');
		assert.equal(result.card.desc, '**Markdown**');
		assert.equal(result.card.dateLastActivity, card.dateLastActivity);
		assert.equal(result.board.url, board.url);
		assert.equal(result.list.id, source.id);
		assert.deepEqual(fixture.mutations(), [
			{
				method: 'POST',
				path: '/1/cards',
				fields: { idList: source.id, name: create.name, desc: create.description },
			},
		]);
	});

	test('discovers open lists for 120 boards in one board request', async () => {
		const candidates = Array.from({ length: 120 }, (_, index) => {
			const id = (index + 100).toString(16).padStart(24, '0');
			const listId = (index + 1_000).toString(16).padStart(24, '0');
			return { ...board, id: id, lists: [{ ...source, id: listId, idBoard: id }] };
		});
		fixture = await setup(call => (call.path === '/1/members/me/boards' ? Response.json(candidates) : undefined));
		const result = await fixture.manager.getTrelloCardCreateOptions(scope);
		assert.ok(result.ok);
		assert.equal(result.boards.length, candidates.length);
		assert.ok(result.boards.every(candidate => candidate.lists.length === 1));
		assert.deepEqual(
			fixture.calls.map(call => call.path),
			['/1/members/me', '/1/members/me/boards'],
		);
	});

	test('preserves a board when an embedded sibling list points at the wrong board', async () => {
		fixture = await setup(call => {
			if (call.path === '/1/members/me/boards') {
				return Response.json([
					{ ...board, lists: [source] },
					{ ...otherBoard, lists: [source] },
				]);
			}
			if (call.path === `/1/boards/${otherBoard.id}/lists`) {
				return new Response('Not found', { status: 404 });
			}

			return undefined;
		});
		const result = await fixture.manager.getTrelloCardCreateOptions(scope);
		assert.ok(result.ok);
		assert.deepEqual(
			result.boards.map(item => item.id),
			[board.id],
		);
		assert.deepEqual(result.boardFailures, [{ boardId: otherBoard.id, reason: 'unknown' }]);
		assert.deepEqual(
			await fixture.manager.getTrelloCardCreateOptions({ ...scope, boardId: otherBoard.id }),
			refused('not-found'),
		);
	});

	test('attributes all invalid embedded lists to their boards', async () => {
		fixture = await setup(call =>
			call.path === '/1/members/me/boards' ? Response.json([board, otherBoard]) : undefined,
		);
		assert.deepEqual(await fixture.manager.getTrelloCardCreateOptions(scope), {
			...refused('unknown'),
			boardFailures: [
				{ boardId: board.id, reason: 'unknown' },
				{ boardId: otherBoard.id, reason: 'unknown' },
			],
		});
	});

	test('preserves description on omission and clears it when passed an empty string', async () => {
		fixture = await setup();
		const renamed = await fixture.manager.writeTrelloCard(edit);
		assert.ok(renamed.ok);
		assert.equal(renamed.card.name, edit.name);
		assert.equal(renamed.card.desc, card.desc);
		const cleared = await fixture.manager.writeTrelloCard({ ...pin, action: 'edit', description: '' });
		assert.ok(cleared.ok);
		assert.equal(cleared.card.desc, '');
		assert.deepEqual(
			fixture.mutations().map(call => call.fields),
			[{ name: edit.name }, { desc: '' }],
		);
	});

	test('returns the move source and destination and preserves the card identity', async () => {
		fixture = await setup();
		const receipt = await fixture.manager.writeTrelloCard(move);
		assert.ok(receipt.ok && receipt.action === 'move');
		assert.equal(receipt.card.id, card.id);
		assert.equal(receipt.card.shortLink, card.shortLink);
		assert.equal(receipt.card.idShort, card.idShort);
		assert.equal(receipt.card.boardId, board.id);
		assert.equal(receipt.card.listId, destination.id);
		assert.equal(receipt.sourceList.id, source.id);
		assert.equal(receipt.destinationList.id, destination.id);
		assert.deepEqual(
			fixture.mutations().map(call => call.fields),
			[{ idList: destination.id }],
		);
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), refused('conflict'));
	});

	test('archives, resolves by short link, restores and permanently deletes an open card', async () => {
		fixture = await setup();
		const { manager } = fixture;
		const archived = await manager.writeTrelloCard({ ...pin, action: 'archive' });
		assert.ok(archived.ok);
		assert.equal(archived.card.closed, true);
		const resolved = await manager.resolveTrelloCardWriteTarget({
			connectionId: scope.connectionId,
			cardId: card.shortLink,
		});
		assert.ok(resolved.ok);
		assert.equal(resolved.card.closed, true);
		assert.deepEqual(resolved.capabilities.restore, { status: 'allowed' });
		assert.deepEqual(resolved.capabilities.edit, { status: 'unavailable', reason: 'card-archived' });
		const restored = await manager.writeTrelloCard({ ...pin, action: 'restore' });
		assert.ok(restored.ok);
		assert.equal(restored.card.closed, false);
		const deleted = await manager.deleteTrelloCard(deletion);
		assert.ok(deleted.ok);
		assert.deepEqual(deleted.deletion, { permanent: true });
		assertRestWriteIntents(fixture.requests, ['PUT', 'PUT', 'DELETE']);
		assert.deepEqual(deleted.card, restored.card);
		assert.deepEqual(await manager.getTrelloCardWriteOptions(pin), refused('not-found'));
		assert.deepEqual(
			fixture.mutations().map(call => [call.method, call.fields]),
			[
				['PUT', { closed: true }],
				['PUT', { closed: false }],
				['DELETE', undefined],
			],
		);
	});

	test('revalidates the confirmed lifecycle and short link before permanently deleting an archived card', async () => {
		fixture = await setup();
		const { manager } = fixture;
		const initial = await manager.resolveTrelloCardWriteTarget(pin);
		assert.ok(initial.ok);
		assert.equal(initial.card.closed, false);
		assert.ok((await manager.writeTrelloCard({ ...pin, action: 'archive' })).ok);
		assert.deepEqual(await manager.deleteTrelloCard(deletion), refused('conflict'));
		assert.deepEqual(
			await manager.deleteTrelloCard({ ...deletion, closed: true, shortLink: 'cardAB12' }),
			refused('conflict'),
		);
		assert.deepEqual(
			fixture.mutations().map(call => call.method),
			['PUT'],
		);
		const result = await manager.deleteTrelloCard({ ...deletion, closed: true });
		assert.ok(result.ok);
		assert.equal(result.card.closed, true);
		assert.equal(result.deletion.permanent, true);
	});

	test('reads an observer-visible card and refuses mutations without write membership', async () => {
		fixture = await setup(call =>
			call.path === `/1/boards/${board.id}` ? Response.json({ ...observerBoard, id: board.id }) : undefined,
		);
		const { manager } = fixture;
		const options = await manager.getTrelloCardWriteOptions(pin);
		assert.ok(options.ok);
		assert.deepEqual(options.capabilities.delete, { status: 'unavailable', reason: 'forbidden' });
		assert.deepEqual(
			await manager.getTrelloCardCreateOptions({ ...scope, boardId: board.id }),
			refused('forbidden'),
		);
		assert.deepEqual(await manager.deleteTrelloCard(deletion), refused('forbidden'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('offers a board without direct membership and lets Trello authorize creation', async () => {
		const workspaceBoard = { ...board, memberships: [] };
		fixture = await setup(call => {
			if (call.path === '/1/members/me/boards') {
				return Response.json([{ ...workspaceBoard, lists: [source] }]);
			}
			if (call.path === `/1/boards/${board.id}`) return Response.json(workspaceBoard);

			return undefined;
		});
		const { manager } = fixture;
		const options = await manager.getTrelloCardCreateOptions(scope);
		assert.ok(options.ok);
		assert.equal(options.boards[0]?.permission, 'unknown');
		const pinned = await manager.getTrelloCardCreateOptions({ ...scope, boardId: board.id });
		assert.ok(pinned.ok);
		assert.equal(pinned.boards[0]?.permission, 'unknown');
		assert.ok((await manager.writeTrelloCard(create)).ok);
		assert.equal(fixture.mutations().length, 1);
	});

	test('rejects invalid edits and same-list or invalid moves before Trello preflight', async () => {
		fixture = await setup();
		const { manager } = fixture;
		assert.deepEqual(await manager.writeTrelloCard({ ...edit, name: ' ' }), refused('invalid-input'));
		assert.deepEqual(await manager.writeTrelloCard({ ...pin, action: 'edit' }), refused('invalid-input'));
		assert.deepEqual(
			await manager.writeTrelloCard({ ...move, destinationListId: source.id }),
			refused('invalid-input'),
		);
		assert.deepEqual(
			await manager.writeTrelloCard({ ...move, destinationListId: 'invalid' }),
			refused('invalid-input'),
		);
		assert.deepEqual(
			await manager.writeTrelloCard({ ...move, destinationBoardId: otherBoard.id }),
			refused('cross-board-move'),
		);
		assert.deepEqual(fixture.calls, []);
	});

	test('refuses edits and moves on a closed board', async () => {
		fixture = await setup(call =>
			call.path === `/1/boards/${board.id}` ? Response.json({ ...board, closed: true }) : undefined,
		);
		assert.deepEqual(await fixture.manager.writeTrelloCard(edit), refused('board-closed'));
		assert.deepEqual(await fixture.manager.writeTrelloCard(move), refused('board-closed'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses incorrect pins, noncanonical write IDs, cross-board moves and unconfirmed deletion', async () => {
		fixture = await setup();
		const { manager } = fixture;
		assert.deepEqual(await manager.writeTrelloCard({ ...edit, connectionId: 'missing' }), refused('no-connection'));
		assert.deepEqual(await manager.writeTrelloCard({ ...edit, expectedAccountId: board.id }), refused('forbidden'));
		assert.deepEqual(await manager.writeTrelloCard({ ...edit, boardId: otherBoard.id }), refused('conflict'));
		assert.deepEqual(await manager.writeTrelloCard({ ...edit, listId: destination.id }), refused('conflict'));
		assert.deepEqual(await manager.writeTrelloCard({ ...edit, cardId: card.shortLink }), refused('invalid-input'));
		assert.deepEqual(await manager.getTrelloCardWriteOptions({ ...pin, cardId: '12' }), refused('invalid-input'));
		assert.deepEqual(
			await manager.writeTrelloCard({ ...move, destinationBoardId: otherBoard.id }),
			refused('cross-board-move'),
		);
		assert.deepEqual(
			await manager.writeTrelloCard({ ...move, destinationListId: otherBoard.id }),
			refused('list-unavailable'),
		);
		assert.deepEqual(
			await manager.writeTrelloCard({ ...move, destinationListId: archivedList.id }),
			refused('list-unavailable'),
		);
		assert.deepEqual(
			await manager.deleteTrelloCard(pin as TrelloCardDeleteOptions),
			refused('confirmation-required'),
		);
		assert.deepEqual(fixture.mutations(), []);
	});

	(['board', 'list'] as const).forEach(closedScope => {
		test(`refuses to restore from a closed ${closedScope}`, async () => {
			const listId = closedScope === 'list' ? archivedList.id : source.id;
			fixture = await setup(call => {
				if (closedScope === 'board' && call.path === `/1/boards/${board.id}`) {
					return Response.json({ ...board, closed: true });
				}
				if (call.path === `/1/cards/${card.id}`) {
					return Response.json({ ...card, idList: listId, closed: true });
				}

				return undefined;
			});
			const reason = closedScope === 'board' ? 'board-closed' : 'list-unavailable';
			assert.deepEqual(
				await fixture.manager.writeTrelloCard({ ...pin, listId: listId, action: 'restore' }),
				refused(reason),
			);
			assert.deepEqual(fixture.mutations(), []);
		});
	});

	(
		[
			[401, 'no-connection'],
			[403, 'forbidden'],
			[404, 'not-found'],
			[413, 'invalid-input'],
			[429, 'rate-limit'],
		] as const
	).forEach(([status, reason]) => {
		test(`classifies a definitive Trello ${status} without retrying`, async () => {
			fixture = await setup(call => {
				if (call.method === 'DELETE') return new Response('Refused', { status: status });

				return undefined;
			});
			assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), { ok: false, reason: reason });
			assert.equal(fixture.mutations().length, 1);
		});
	});

	test('classifies a Trello 401 card permission denial without treating the token as invalid', async () => {
		fixture = await setup(call =>
			call.method === 'DELETE'
				? new Response('unauthorized card permission requested', { status: 401 })
				: undefined,
		);
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), { ok: false, reason: 'forbidden' });
		assert.equal(fixture.mutations().length, 1);
	});

	test('refuses a second write on the same card while a move is in flight', async () => {
		const entered = defer<void>();
		const release = defer<void>();
		fixture = await setup(async call => {
			if (call.method === 'PUT') {
				entered.fulfill();
				await release.promise;
			}

			return undefined;
		});
		const moving = fixture.manager.writeTrelloCard(move);
		await entered.promise;
		try {
			assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), refused('conflict'));
			assert.equal(fixture.mutations().length, 1);
		} finally {
			release.fulfill();
			await moving;
		}

		assert.ok((await fixture.manager.deleteTrelloCard({ ...deletion, listId: destination.id })).ok);
	});

	test('reports an uncertain delete when the response is lost', async () => {
		fixture = await setup(call => {
			if (call.method === 'DELETE') throw new DOMException('Timed out', 'TimeoutError');

			return undefined;
		});
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('reports an uncertain create on timeout without posting a second time', async () => {
		fixture = await setup(call => {
			if (call.method === 'POST') throw new DOMException('Timed out', 'TimeoutError');

			return undefined;
		});
		assert.deepEqual(await fixture.manager.writeTrelloCard(create), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.deepEqual(
			fixture.mutations().map(call => call.method),
			['POST'],
		);
	});

	test('reports an uncertain edit on a 503 without retrying', async () => {
		fixture = await setup(call =>
			call.method === 'PUT' ? new Response('Unavailable', { status: 503 }) : undefined,
		);
		assert.deepEqual(await fixture.manager.writeTrelloCard(edit), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.deepEqual(
			fixture.mutations().map(call => call.method),
			['PUT'],
		);
	});

	test('reports an uncertain move when the response identifies another board', async () => {
		fixture = await setup(call =>
			call.method === 'PUT'
				? Response.json({ ...card, idBoard: otherBoard.id, idList: destination.id })
				: undefined,
		);
		assert.deepEqual(await fixture.manager.writeTrelloCard(move), {
			ok: false,
			reason: 'unknown',
			applied: 'maybe',
		});
		assert.equal(fixture.mutations().length, 1);
	});

	test('rejects a replaced app key before dispatch', async () => {
		fixture = await setup(async call => {
			if (call.path === `/1/cards/${card.id}`) {
				await fixture?.replaceAppKey();
			}

			return undefined;
		});
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), refused('no-connection'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('refuses when the stored credential expires while reading the card', async () => {
		fixture = await setup(async call => {
			if (call.path === `/1/cards/${card.id}`) {
				await fixture?.expireSession();
			}

			return undefined;
		});
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), refused('no-connection'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('distinguishes a stored session lookup failure from a missing connection', async () => {
		fixture = await setup(call => {
			if (call.path === `/1/cards/${card.id}`) {
				fixture?.failSecretReads();
			}

			return undefined;
		});
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), refused('unknown'));
		assert.deepEqual(fixture.mutations(), []);
	});

	test('preserves the selected credential when its initial storage lookup fails', async () => {
		fixture = await setup();
		fixture.failSecretReads();
		assert.deepEqual(await fixture.manager.deleteTrelloCard(deletion), refused('unknown'));
		assert.deepEqual(fixture.mutations(), []);
		fixture.failSecretReads(false);
		assert.ok((await fixture.manager.resolveTrelloCardWriteTarget(pin)).ok);
	});

	test('rejects a stale unexpired host lookup after observing a newer expired session', async () => {
		const entered = defer<void>();
		const release = defer<void>();
		let holdNextLookup = false;
		fixture = await setup(
			call => {
				if (call.path === `/1/cards/${card.id}`) {
					holdNextLookup = true;
				}

				return undefined;
			},
			async session => {
				if (entered.pending && holdNextLookup) {
					entered.fulfill();
					await release.promise;
					return session;
				}

				return entered.pending ? session : { ...session, expiresAt: new Date(0) };
			},
		);
		const deleting = fixture.manager.deleteTrelloCard(deletion);
		await entered.promise;
		try {
			assert.deepEqual(await fixture.manager.getTrelloCardCreateOptions(scope), refused('no-connection'));
		} finally {
			release.fulfill();
		}

		assert.deepEqual(await deleting, refused('no-connection'));
		assert.deepEqual(fixture.mutations(), []);
	});

	(['GET', 'DELETE'] as const).forEach(failureAfter => {
		test(`preserves a host session lookup failure after ${failureAfter} with its dispatch state`, async () => {
			let rateLimited = false;
			const currentFixture = await setup(
				call => {
					if (call.method === failureAfter && call.path === `/1/cards/${card.id}`) {
						rateLimited = true;
					}

					return undefined;
				},
				async session => {
					if (rateLimited) {
						throw new RequestRateLimitError(new Error('Host lookup throttled'), undefined, undefined);
					}

					return session;
				},
			);
			try {
				const result = await currentFixture.manager.deleteTrelloCard(deletion);
				if (failureAfter === 'GET') {
					assert.deepEqual(result, refused('rate-limit'));
					assert.deepEqual(currentFixture.mutations(), []);
				} else {
					assert.deepEqual(result, { ok: false, reason: 'rate-limit', applied: 'maybe' });
					assert.equal(currentFixture.mutations().length, 1);
				}
			} finally {
				currentFixture.dispose();
			}
		});
	});

	test('keeps the writer out of the extension integration manager', async () => {
		const manager = createExtensionIntegrationManager(createFakeRuntime());
		try {
			assert.deepEqual(await manager.deleteTrelloCard(deletion), refused('unsupported'));
		} finally {
			manager.dispose();
		}
	});
});
