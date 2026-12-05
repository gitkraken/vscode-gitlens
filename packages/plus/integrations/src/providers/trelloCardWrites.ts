import type {
	TrelloCardCreateOptions,
	TrelloCardCreateOptionsResult,
	TrelloCardDeleteOptions,
	TrelloCardDeleteResult,
	TrelloCardMutationTarget,
	TrelloCardReceipt,
	TrelloCardWriteAccount,
	TrelloCardWriteBoard,
	TrelloCardWriteCapability,
	TrelloCardWriteList,
	TrelloCardWriteOptions,
	TrelloCardWriteOptionsResult,
	TrelloCardWriteResult,
	TrelloCardWriteScope,
	TrelloCardWriteTargetOptions,
} from '../models/trelloCardWrites.js';
import { TrelloCardWriteError } from './trelloCardWriteTransport.js';
import type { TrelloCardWriteTransport } from './trelloCardWriteTransport.js';

const boardFields = 'id,name,closed,url,memberships';
const cardFields = 'id,idShort,shortLink,url,name,idBoard,idList,closed,desc,dateLastActivity';
const listFields = 'id,name,idBoard,closed';

type Board = Pick<TrelloCardWriteBoard, 'id' | 'name' | 'closed' | 'url'> & {
	memberships?: { idMember: string; memberType: string; deactivated?: boolean; unconfirmed?: boolean }[];
};
type List = TrelloCardWriteList & { idBoard: string };
type Card = Omit<TrelloCardReceipt, 'boardId' | 'listId'> & { idBoard: string; idList: string };
type ResolvedTarget = Extract<TrelloCardWriteOptionsResult, { ok: true }>;

function isTrelloId(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
}

function isTrelloShortLink(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z0-9]{8}$/.test(value);
}

export function isTrelloCardWriteScope(scope: TrelloCardWriteScope, mutation: boolean): boolean {
	return (
		typeof scope.connectionId === 'string' &&
		scope.connectionId.trim() !== '' &&
		((!mutation && scope.expectedAccountId === undefined) || isTrelloId(scope.expectedAccountId))
	);
}

function isBoard(board: Board | null | undefined): board is Board {
	return (
		isTrelloId(board?.id) &&
		typeof board.name === 'string' &&
		typeof board.closed === 'boolean' &&
		typeof board.url === 'string' &&
		board.url.length !== 0
	);
}

function isList(list: List | null | undefined, boardId: string): list is List {
	return (
		isTrelloId(list?.id) &&
		typeof list.name === 'string' &&
		list.idBoard === boardId &&
		typeof list.closed === 'boolean'
	);
}

function isCard(card: Card | null | undefined): card is Card {
	return (
		isTrelloId(card?.id) &&
		Number.isSafeInteger(card.idShort) &&
		card.idShort > 0 &&
		isTrelloShortLink(card.shortLink) &&
		typeof card.url === 'string' &&
		card.url.length !== 0 &&
		typeof card.name === 'string' &&
		typeof card.desc === 'string' &&
		typeof card.dateLastActivity === 'string' &&
		Number.isFinite(Date.parse(card.dateLastActivity)) &&
		isTrelloId(card.idBoard) &&
		isTrelloId(card.idList) &&
		typeof card.closed === 'boolean'
	);
}

function toReceipt(card: Card): TrelloCardReceipt {
	return {
		id: card.id,
		idShort: card.idShort,
		shortLink: card.shortLink,
		url: card.url,
		name: card.name,
		desc: card.desc,
		dateLastActivity: card.dateLastActivity,
		boardId: card.idBoard,
		listId: card.idList,
		closed: card.closed,
	};
}

function toList(list: List): TrelloCardWriteList {
	return { id: list.id, name: list.name, closed: list.closed };
}

function getOpenLists(entries: List[] | undefined, boardId: string): TrelloCardWriteList[] | undefined {
	if (!Array.isArray(entries) || !entries.every(list => isList(list, boardId))) return undefined;

	return entries.filter(list => !list.closed).map(toList);
}

function toBoardOptions(
	board: Board,
	permission: TrelloCardWriteBoard['permission'],
	lists: readonly TrelloCardWriteList[],
): TrelloCardWriteBoard {
	return {
		id: board.id,
		name: board.name,
		closed: board.closed,
		url: board.url,
		permission: permission,
		lists: lists,
	};
}

function boardPermission(board: Board, accountId: string): TrelloCardWriteBoard['permission'] {
	if (!Array.isArray(board.memberships)) return 'unknown';

	const membership = board.memberships.find(member => member?.idMember === accountId);
	if (membership == null) return 'unknown';
	if (membership.deactivated || membership.unconfirmed || membership.memberType === 'observer') {
		return 'forbidden';
	}

	return membership.memberType === 'admin' || membership.memberType === 'normal' ? 'allowed' : 'unknown';
}

function boardCapability(board: Board, permission: TrelloCardWriteBoard['permission']): TrelloCardWriteCapability {
	if (board.closed) return { status: 'unavailable', reason: 'board-closed' };
	if (permission === 'forbidden') return { status: 'unavailable', reason: 'forbidden' };

	return { status: permission };
}

function ensureAvailable(capability: TrelloCardWriteCapability): void {
	if (capability.status === 'unavailable') throw new TrelloCardWriteError(capability.reason);
}

function validateMutationTarget(options: TrelloCardMutationTarget): void {
	if (!isTrelloId(options.boardId) || !isTrelloId(options.listId) || !isTrelloId(options.cardId)) {
		throw new TrelloCardWriteError('invalid-input');
	}
}

function validateFields(name: string | undefined, description: string | undefined): void {
	if (
		(name === undefined && description === undefined) ||
		(name !== undefined && (typeof name !== 'string' || name.trim() === '')) ||
		(description !== undefined && typeof description !== 'string')
	) {
		throw new TrelloCardWriteError('invalid-input');
	}
}

function validateUpdate(options: Exclude<TrelloCardWriteOptions, { action: 'create' }>): void {
	validateMutationTarget(options);
	switch (options.action) {
		case 'edit':
			validateFields(options.name, options.description);
			break;
		case 'move':
			if (!isTrelloId(options.destinationBoardId) || !isTrelloId(options.destinationListId)) {
				throw new TrelloCardWriteError('invalid-input');
			}
			if (options.destinationBoardId !== options.boardId) throw new TrelloCardWriteError('cross-board-move');
			if (options.destinationListId === options.listId) throw new TrelloCardWriteError('invalid-input');

			break;
		case 'archive':
		case 'restore':
			break;
		default:
			throw new TrelloCardWriteError('invalid-input');
	}
}

function validateResult(
	card: Card,
	boardId: string,
	listId: string,
	closed: boolean,
	previous?: TrelloCardReceipt,
): TrelloCardReceipt {
	if (
		!isCard(card) ||
		card.idBoard !== boardId ||
		card.idList !== listId ||
		card.closed !== closed ||
		(previous != null &&
			(card.id !== previous.id || card.idShort !== previous.idShort || card.shortLink !== previous.shortLink))
	) {
		throw new TrelloCardWriteError('unknown', 'uncertain');
	}

	return toReceipt(card);
}

export class TrelloCardWriter {
	constructor(
		private readonly transport: TrelloCardWriteTransport,
		private readonly activeWrites: Set<string>,
	) {}

	verify(): Promise<void> {
		return this.transport.verify();
	}

	async getCreateOptions(options: TrelloCardCreateOptions): Promise<TrelloCardCreateOptionsResult> {
		if (options.boardId !== undefined && !isTrelloId(options.boardId)) {
			throw new TrelloCardWriteError('invalid-input');
		}

		const context = await this.getContext(options);
		if (options.boardId !== undefined) {
			const board = await this.getBoard(options.boardId);
			const permission = boardPermission(board, context.accountId);
			ensureAvailable(boardCapability(board, permission));

			return { ...context, boards: [await this.getBoardOptions(board, permission)] };
		}

		const candidates = await this.transport.read<(Board & { lists?: List[] })[]>(
			`members/me/boards?filter=open&fields=${boardFields}&lists=open`,
		);
		if (!Array.isArray(candidates) || !candidates.every(isBoard)) throw new TrelloCardWriteError('unknown');

		const boards: TrelloCardWriteBoard[] = [];
		const failures: NonNullable<TrelloCardCreateOptionsResult['boardFailures']>[number][] = [];
		for (const board of candidates) {
			const permission = boardPermission(board, context.accountId);
			if (board.closed || permission === 'forbidden') continue;

			const lists = getOpenLists(board.lists, board.id);
			if (lists == null) {
				failures.push({ boardId: board.id, reason: 'unknown' });
				continue;
			}

			boards.push(toBoardOptions(board, permission, lists));
		}

		if (boards.length === 0 && failures.length !== 0) {
			return { ok: false, reason: 'unknown', mutationDispatched: false, boardFailures: failures };
		}

		return { ...context, boards: boards, ...(failures.length !== 0 && { boardFailures: failures }) };
	}

	async resolveTarget(options: TrelloCardWriteTargetOptions): Promise<ResolvedTarget> {
		const { boardId, listId, cardId } = options;
		if (
			(!isTrelloId(cardId) && !isTrelloShortLink(cardId)) ||
			(boardId !== undefined && !isTrelloId(boardId)) ||
			(listId !== undefined && !isTrelloId(listId))
		) {
			throw new TrelloCardWriteError('invalid-input');
		}

		const context = await this.getContext(options);
		let resolved: Card | undefined;
		let pinnedBoardId = boardId;
		if (pinnedBoardId === undefined) {
			resolved = await this.getCard(options);
			pinnedBoardId = resolved.idBoard;
		}

		const board = await this.getBoard(pinnedBoardId);
		const permission = boardPermission(board, context.accountId);
		const boardOptions = await this.getBoardOptions(board, permission);
		const card = resolved ?? (await this.getCard(options));

		const source = boardOptions.lists.find(list => list.id === card.idList);
		const list = source ?? (await this.getList(card.idList, card.idBoard));
		const destination = boardOptions.lists.some(list => list.id !== card.idList);
		let base = boardCapability(board, permission);
		if (base.status !== 'unavailable' && !source) {
			base = { status: 'unavailable', reason: 'list-unavailable' };
		}
		const active =
			base.status !== 'unavailable' && card.closed
				? ({ status: 'unavailable', reason: 'card-archived' } as const)
				: base;
		return {
			...context,
			board: boardOptions,
			list: list,
			card: toReceipt(card),
			capabilities: {
				edit: active,
				move:
					active.status !== 'unavailable' && !destination
						? { status: 'unavailable', reason: 'list-unavailable' }
						: active,
				archive: active,
				restore:
					base.status !== 'unavailable' && !card.closed
						? { status: 'unavailable', reason: 'card-open' }
						: base,
				delete: base,
			},
		};
	}

	async write(options: TrelloCardWriteOptions): Promise<TrelloCardWriteResult> {
		if (options.action === 'create') return this.create(options);

		validateUpdate(options);
		return this.withCardMutation(options.cardId, async () => {
			const target = await this.resolveTarget(options);
			const { card, board, list, capabilities, connectionId, accountId, account } = target;
			const { action } = options;
			ensureAvailable(capabilities[action]);
			let destination = list;
			let closed = card.closed;
			let fields: Record<string, string | boolean | undefined>;
			switch (action) {
				case 'edit':
					fields = { name: options.name, desc: options.description };
					break;
				case 'move': {
					const selected = board.lists.find(list => list.id === options.destinationListId);
					if (selected == null) throw new TrelloCardWriteError('list-unavailable');

					destination = selected;
					fields = { idList: destination.id };
					break;
				}
				case 'archive':
				case 'restore':
					closed = action === 'archive';
					fields = { closed: closed };
					break;
			}
			const result = await this.transport.mutate<Card>('PUT', `cards/${card.id}`, fields);
			const receipt = {
				ok: true as const,
				connectionId: connectionId,
				accountId: accountId,
				account: account,
				card: validateResult(result, card.boardId, destination.id, closed, card),
				board: board,
				list: destination,
			};
			return action === 'move'
				? { ...receipt, action: action, sourceList: list, destinationList: destination }
				: { ...receipt, action: action };
		});
	}

	async delete(options: TrelloCardDeleteOptions): Promise<TrelloCardDeleteResult> {
		if (options.confirmed !== true) throw new TrelloCardWriteError('confirmation-required');
		if (!isTrelloShortLink(options.shortLink) || typeof options.closed !== 'boolean') {
			throw new TrelloCardWriteError('invalid-input');
		}

		validateMutationTarget(options);
		return this.withCardMutation(options.cardId, async () => {
			const { capabilities, ...target } = await this.resolveTarget(options);
			if (target.card.shortLink !== options.shortLink || target.card.closed !== options.closed) {
				throw new TrelloCardWriteError('conflict');
			}

			ensureAvailable(capabilities.delete);
			await this.transport.mutate('DELETE', `cards/${target.card.id}`);
			return { ...target, deletion: { permanent: true } };
		});
	}

	private async create(
		options: Extract<TrelloCardWriteOptions, { action: 'create' }>,
	): Promise<TrelloCardWriteResult> {
		const { boardId, listId, name, description } = options;
		if (!isTrelloId(boardId) || !isTrelloId(listId) || typeof name !== 'string') {
			throw new TrelloCardWriteError('invalid-input');
		}

		validateFields(name, description);
		const context = await this.getContext(options);
		const board = await this.getBoard(boardId);
		const permission = boardPermission(board, context.accountId);
		ensureAvailable(boardCapability(board, permission));
		const boardOptions = await this.getBoardOptions(board, permission);
		const list = boardOptions.lists.find(list => list.id === listId);
		if (list == null) throw new TrelloCardWriteError('list-unavailable');

		const result = await this.transport.mutate<Card>('POST', 'cards', {
			idList: listId,
			name: name,
			desc: description,
		});
		return {
			...context,
			action: 'create',
			card: validateResult(result, boardId, listId, false),
			board: boardOptions,
			list: list,
		};
	}

	private async getContext(options: TrelloCardWriteScope) {
		const member = await this.transport.read<Omit<TrelloCardWriteAccount, 'name'> & { fullName: string }>(
			'members/me?fields=id,username,fullName',
		);
		if (!isTrelloId(member?.id) || typeof member.username !== 'string' || typeof member.fullName !== 'string') {
			throw new TrelloCardWriteError('unknown');
		}
		if (options.expectedAccountId !== undefined && member.id !== options.expectedAccountId) {
			throw new TrelloCardWriteError('forbidden');
		}

		return {
			ok: true as const,
			connectionId: options.connectionId,
			accountId: member.id,
			account: { id: member.id, username: member.username, name: member.fullName },
		};
	}

	private async getCard({ cardId, boardId, listId }: TrelloCardWriteTargetOptions): Promise<Card> {
		const card = await this.transport.read<Card>(`cards/${cardId}?fields=${cardFields}`);
		if (!isCard(card)) throw new TrelloCardWriteError('unknown');

		const identity = isTrelloId(cardId) ? card.id : card.shortLink;
		if (
			identity !== cardId ||
			(boardId !== undefined && card.idBoard !== boardId) ||
			(listId !== undefined && card.idList !== listId)
		) {
			throw new TrelloCardWriteError('conflict');
		}

		return card;
	}

	private async getList(listId: string, boardId: string): Promise<TrelloCardWriteList> {
		const list = await this.transport.read<List>(`lists/${listId}?fields=id,name,idBoard,closed`);
		if (!isList(list, boardId) || list.id !== listId) throw new TrelloCardWriteError('conflict');

		return toList(list);
	}

	private async getBoard(boardId: string): Promise<Board> {
		const board = await this.transport.read<Board>(`boards/${boardId}?fields=${boardFields}`);
		if (!isBoard(board)) throw new TrelloCardWriteError('unknown');
		if (board.id !== boardId) throw new TrelloCardWriteError('conflict');

		return board;
	}

	private async getBoardOptions(
		board: Board,
		permission: TrelloCardWriteBoard['permission'],
	): Promise<TrelloCardWriteBoard> {
		if (board.closed) return toBoardOptions(board, permission, []);

		const entries = await this.transport.read<List[]>(`boards/${board.id}/lists?filter=open&fields=${listFields}`);
		const lists = getOpenLists(entries, board.id);
		if (lists == null) throw new TrelloCardWriteError('unknown');

		return toBoardOptions(board, permission, lists);
	}

	private async withCardMutation<T>(cardId: string, run: () => Promise<T>): Promise<T> {
		if (this.activeWrites.has(cardId)) throw new TrelloCardWriteError('conflict');

		this.activeWrites.add(cardId);
		try {
			return await run();
		} finally {
			this.activeWrites.delete(cardId);
		}
	}
}
