import type { IssueTrackerWriteFailure } from './issueTrackerWrites.js';

export type TrelloCardWriteScope = {
	connectionId: string;
	expectedAccountId?: string;
};

export type TrelloCardCreateOptions = TrelloCardWriteScope & { boardId?: string };

export type TrelloCardWriteTargetOptions = TrelloCardWriteScope & { boardId?: string; listId?: string; cardId: string };

type TrelloCardListTarget = Required<TrelloCardWriteScope> & { boardId: string; listId: string };
export type TrelloCardMutationTarget = TrelloCardListTarget & { cardId: string };

export type TrelloCardWriteOptions =
	| (TrelloCardListTarget & { action: 'create'; name: string; description?: string })
	| (TrelloCardMutationTarget & { action: 'edit'; name?: string; description?: string })
	| (TrelloCardMutationTarget & { action: 'move'; destinationBoardId: string; destinationListId: string })
	| (TrelloCardMutationTarget & { action: 'archive' | 'restore' });

export type TrelloCardDeleteOptions = TrelloCardMutationTarget & {
	confirmed: true;
	shortLink: string;
	closed: boolean;
};

type TrelloCardUnavailableReason = 'forbidden' | 'board-closed' | 'list-unavailable' | 'card-archived' | 'card-open';

export type TrelloCardWriteFailure = Pick<IssueTrackerWriteFailure, 'ok' | 'mutationDispatched' | 'applied'> & {
	reason:
		| Exclude<IssueTrackerWriteFailure['reason'], 'transition-unavailable'>
		| TrelloCardUnavailableReason
		| 'cross-board-move'
		| 'confirmation-required';
};

export type TrelloCardReceipt = {
	id: string;
	idShort: number;
	shortLink: string;
	url: string;
	name: string;
	desc: string;
	dateLastActivity: string;
	boardId: string;
	listId: string;
	closed: boolean;
};

export type TrelloCardWriteList = { id: string; name: string; closed: boolean };

export type TrelloCardWriteBoard = {
	id: string;
	name: string;
	closed: boolean;
	url: string;
	permission: 'allowed' | 'unknown' | 'forbidden';
	lists: readonly TrelloCardWriteList[];
};

export type TrelloCardWriteCapability =
	| { status: 'allowed' | 'unknown' }
	| { status: 'unavailable'; reason: TrelloCardUnavailableReason };

export type TrelloCardWriteAccount = { id: string; username: string; name: string };

type TrelloCardWriteContext = { ok: true; connectionId: string; accountId: string; account: TrelloCardWriteAccount };
type TrelloCardTargetReceipt = TrelloCardWriteContext & {
	card: TrelloCardReceipt;
	board: TrelloCardWriteBoard;
	list: TrelloCardWriteList;
};

export type TrelloCardCreateOptionsResult = (
	| (TrelloCardWriteContext & { boards: readonly TrelloCardWriteBoard[] })
	| TrelloCardWriteFailure
) & { boardFailures?: readonly { boardId: string; reason: TrelloCardWriteFailure['reason'] }[] };

export type TrelloCardWriteOptionsResult =
	| (TrelloCardTargetReceipt & {
			capabilities: Readonly<
				Record<'edit' | 'move' | 'archive' | 'restore' | 'delete', TrelloCardWriteCapability>
			>;
	  })
	| TrelloCardWriteFailure;

export type TrelloCardWriteResult =
	| (TrelloCardTargetReceipt & { action: Exclude<TrelloCardWriteOptions['action'], 'move'> })
	| (TrelloCardTargetReceipt & {
			action: 'move';
			sourceList: TrelloCardWriteList;
			destinationList: TrelloCardWriteList;
	  })
	| TrelloCardWriteFailure;

export type TrelloCardDeleteResult =
	| (TrelloCardTargetReceipt & { deletion: { permanent: true } })
	| TrelloCardWriteFailure;
