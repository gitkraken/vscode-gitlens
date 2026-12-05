import type {
	LinearIssueCreateOptions,
	LinearIssueCreateOptionsResult,
	LinearIssueDeleteOptions,
	LinearIssueDeleteResult,
	LinearIssueReceipt,
	LinearIssueWorkflowState,
	LinearIssueWriteOptions,
	LinearIssueWriteOptionsResult,
	LinearIssueWriteResult,
	LinearIssueWriteScope,
	LinearIssueWriteSuccess,
	LinearIssueWriteTargetOptions,
} from '../models/linearIssueWrites.js';
import { LinearIssueWriteError } from './linearIssueWriteTransport.js';
import type { LinearIssueWriteTransport } from './linearIssueWriteTransport.js';

const identityQuery = `
	query GetLinearIssueWriteIdentity {
		viewer { id }
		organization { id urlKey name }
	}
`;

const teamByKeyQuery = `
	query GetLinearIssueWriteTeam($key: String!) {
		teams(first: 2, filter: { key: { eq: $key } }) {
			nodes { id key }
			pageInfo { hasNextPage }
		}
	}
`;

const teamStatesQuery = `
	query GetLinearIssueWriteStates($id: String!, $after: String, $includeStates: Boolean!) {
		team(id: $id) {
			id key name
			states(first: 100, after: $after) @include(if: $includeStates) {
				nodes { id name type }
				pageInfo { hasNextPage endCursor }
			}
		}
	}
`;

const issueFields = `
	id identifier url title updatedAt archivedAt trashed
	team { id key name }
	state { id name type }
`;

const issueQuery = `
	query ResolveLinearIssueWriteTarget($id: String!) {
		issue(id: $id) { ${issueFields} }
	}
`;

const createMutation = `
	mutation CreateLinearIssue($input: IssueCreateInput!) {
		issueCreate(input: $input) { success issue { ${issueFields} } }
	}
`;

const updateMutation = `
	mutation UpdateLinearIssue($id: String!, $input: IssueUpdateInput!) {
		issueUpdate(id: $id, input: $input) { success issue { ${issueFields} } }
	}
`;

const deleteMutation = `
	mutation DeleteLinearIssue($id: String!) {
		issueDelete(id: $id) { success entity { archivedAt } }
	}
`;

type LinearState = Omit<LinearIssueWorkflowState, 'category'>;
type LinearIssue = Omit<LinearIssueReceipt, 'archivedAt' | 'trashed' | 'state'> & {
	archivedAt: string | null;
	trashed: boolean | null;
	state: LinearState;
};
type LinearTeam = LinearIssueReceipt['team'];
type LinearTeamWithStates = LinearTeam & {
	states?: { nodes: LinearState[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
};
type Identity = {
	viewer: { id: string };
	organization: { id: string; urlKey: string; name: string };
};
type MutationPayload = { success: boolean; issue?: LinearIssue | null };

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const issueIdentifier = /^[A-Z0-9]+-[0-9]+$/i;
const teamKey = /^[A-Z0-9]+$/;

function isUuid(value: unknown): value is string {
	return typeof value === 'string' && uuid.test(value);
}

export function isLinearIssueWriteScope(
	scope: Omit<LinearIssueWriteScope, 'teamId'> & { teamId?: string },
	requireTeam: boolean,
): boolean {
	return (
		typeof scope.connectionId === 'string' &&
		scope.connectionId.length !== 0 &&
		scope.connectionId.trim() === scope.connectionId &&
		isUuid(scope.organizationId) &&
		((!requireTeam && scope.teamId === undefined) || isUuid(scope.teamId)) &&
		(scope.expectedAccountId === undefined || isUuid(scope.expectedAccountId)) &&
		(scope.expectedOrganizationUrlKey === undefined ||
			(typeof scope.expectedOrganizationUrlKey === 'string' &&
				scope.expectedOrganizationUrlKey.length !== 0 &&
				scope.expectedOrganizationUrlKey.trim() === scope.expectedOrganizationUrlKey))
	);
}

function isLinearIssueCreateOptions(options: LinearIssueCreateOptions): boolean {
	return options.teamKey !== undefined
		? options.teamId === undefined && typeof options.teamKey === 'string' && teamKey.test(options.teamKey)
		: isUuid(options.teamId);
}

function validateTarget(options: LinearIssueWriteTargetOptions, mutation = false): void {
	if (
		((mutation || options.teamId !== undefined) && !isUuid(options.teamId)) ||
		typeof options.issue !== 'string' ||
		(!isUuid(options.issue) && !issueIdentifier.test(options.issue)) ||
		((mutation || options.expectedIssueId !== undefined) && !isUuid(options.expectedIssueId))
	) {
		throw new LinearIssueWriteError('invalid-input');
	}
}

function isTitle(title: unknown): title is string {
	return typeof title === 'string' && title.trim().length !== 0;
}

function isTeam(team: LinearTeam | null | undefined): team is LinearTeam {
	return isUuid(team?.id) && typeof team.key === 'string' && typeof team.name === 'string';
}

function isState(state: LinearState | null | undefined): state is LinearState {
	return isUuid(state?.id) && typeof state.name === 'string' && typeof state.type === 'string';
}

function isIssue(issue: LinearIssue | null | undefined): issue is LinearIssue {
	return (
		isUuid(issue?.id) &&
		typeof issue.identifier === 'string' &&
		issueIdentifier.test(issue.identifier) &&
		typeof issue.url === 'string' &&
		typeof issue.updatedAt === 'string' &&
		(issue.archivedAt === null || typeof issue.archivedAt === 'string') &&
		(issue.trashed === null || typeof issue.trashed === 'boolean') &&
		isTitle(issue.title) &&
		isTeam(issue.team) &&
		isState(issue.state)
	);
}

function workflowState(state: LinearState): LinearIssueWorkflowState {
	let category: LinearIssueWorkflowState['category'] = 'TO_DO';
	switch (state.type) {
		case 'started':
			category = 'IN_PROGRESS';
			break;
		case 'completed':
			category = 'DONE';
			break;
		case 'canceled':
		case 'duplicate':
			category = 'CANCELED';
			break;
	}

	return { id: state.id, name: state.name, type: state.type, category: category };
}

function teamReceipt(team: LinearTeam): LinearTeam {
	return { id: team.id, key: team.key, name: team.name };
}

function issueReceipt(issue: LinearIssue): LinearIssueReceipt {
	return {
		id: issue.id,
		identifier: issue.identifier,
		url: issue.url,
		title: issue.title,
		updatedAt: issue.updatedAt,
		...(issue.archivedAt !== null && { archivedAt: issue.archivedAt }),
		...(issue.trashed === true && { trashed: true }),
		team: teamReceipt(issue.team),
		state: workflowState(issue.state),
	};
}

function checkSuccess(payload: MutationPayload | null | undefined): void {
	if (payload?.success === false) throw new LinearIssueWriteError('unknown', 'rejected');
	if (payload?.success !== true) throw new LinearIssueWriteError('unknown', 'uncertain');
}

export class LinearIssueWriter {
	constructor(private readonly transport: LinearIssueWriteTransport) {}

	verify(): Promise<void> {
		return this.transport.verify();
	}

	async getCreateOptions(options: LinearIssueCreateOptions): Promise<LinearIssueCreateOptionsResult> {
		if (!isLinearIssueCreateOptions(options)) throw new LinearIssueWriteError('invalid-input');

		const identity = await this.getIdentity(options);
		const team = await this.getTeamStates(options.teamId ?? (await this.getTeamId(options.teamKey)));
		return { ...identity, ...team };
	}

	async getIssueOptions(options: LinearIssueWriteTargetOptions): Promise<LinearIssueWriteOptionsResult> {
		const target = await this.resolveTarget(options);
		const { states } = await this.getTeamStates(target.issue.team.id);
		return { ...target, states: states, permissions: { edit: 'unknown', delete: 'unknown' } };
	}

	async resolveTarget(options: LinearIssueWriteTargetOptions): Promise<LinearIssueWriteSuccess> {
		validateTarget(options);
		const identity = await this.getIdentity(options);
		const issue = await this.getIssue(options);
		return { ...identity, issue: issueReceipt(issue) };
	}

	async write(options: LinearIssueWriteOptions): Promise<LinearIssueWriteResult> {
		switch (options.action) {
			case 'create':
				return this.create(options);
			case 'edit':
			case 'transition':
				return this.update(options);
			default:
				throw new LinearIssueWriteError('invalid-input');
		}
	}

	async delete(options: LinearIssueDeleteOptions): Promise<LinearIssueDeleteResult> {
		validateTarget(options, true);
		if (!isUuid(options.expectedAccountId) || options.expectedOrganizationUrlKey === undefined) {
			throw new LinearIssueWriteError('invalid-input');
		}

		const identity = await this.getIdentity(options);
		const issue = await this.getIssue(options);
		const data = await this.transport.mutate<{
			issueDelete?: MutationPayload & { entity?: { archivedAt?: string | null } | null };
		}>(deleteMutation, { id: issue.id });
		checkSuccess(data.issueDelete);
		const archivedAt = data.issueDelete?.entity?.archivedAt;
		return {
			...identity,
			issue: issueReceipt(issue),
			deletion: { trashed: true, ...(typeof archivedAt === 'string' && { archivedAt: archivedAt }) },
		};
	}

	private async create(
		options: Extract<LinearIssueWriteOptions, { action: 'create' }>,
	): Promise<LinearIssueWriteResult> {
		const { title, description, teamId, stateId } = options;
		if (
			!isUuid(teamId) ||
			!isTitle(title) ||
			(description !== undefined && typeof description !== 'string') ||
			(stateId !== undefined && !isUuid(stateId))
		) {
			throw new LinearIssueWriteError('invalid-input');
		}

		const identity = await this.getIdentity(options);
		if (stateId === undefined) {
			await this.getTeam(teamId, undefined, false);
		} else {
			await this.validateTeamState(teamId, stateId);
		}

		const data = await this.transport.mutate<{ issueCreate?: MutationPayload }>(createMutation, {
			input: { teamId: teamId, title: title, description: description, stateId: stateId },
		});
		return { ...identity, issue: this.mutationReceipt(data.issueCreate, teamId) };
	}

	private async update(
		options: Exclude<LinearIssueWriteOptions, { action: 'create' }>,
	): Promise<LinearIssueWriteResult> {
		validateTarget(options, true);
		let input: { title?: string; description?: string; stateId?: string };
		if (options.action === 'edit') {
			const { title, description } = options;
			if (
				(title === undefined && description === undefined) ||
				(title !== undefined && !isTitle(title)) ||
				(description !== undefined && typeof description !== 'string')
			) {
				throw new LinearIssueWriteError('invalid-input');
			}

			input = { title: title, description: description };
		} else {
			if (!isUuid(options.stateId)) throw new LinearIssueWriteError('invalid-input');

			input = { stateId: options.stateId };
		}

		const identity = await this.getIdentity(options);
		if (input.stateId !== undefined) {
			await this.validateTeamState(options.teamId, input.stateId);
		}

		const issue = await this.getIssue(options);
		const data = await this.transport.mutate<{ issueUpdate?: MutationPayload }>(updateMutation, {
			id: issue.id,
			input: input,
		});
		return { ...identity, issue: this.mutationReceipt(data.issueUpdate, options.teamId, issue.id) };
	}

	private async getIdentity(options: Omit<LinearIssueWriteScope, 'teamId'>) {
		const { viewer, organization } = await this.transport.query<Identity>(identityQuery);
		if (
			!isUuid(viewer?.id) ||
			!isUuid(organization?.id) ||
			typeof organization.urlKey !== 'string' ||
			typeof organization.name !== 'string'
		) {
			throw new LinearIssueWriteError('unknown');
		}
		if (organization.id !== options.organizationId) throw new LinearIssueWriteError('no-connection');
		if (options.expectedAccountId !== undefined && viewer.id !== options.expectedAccountId) {
			throw new LinearIssueWriteError('forbidden');
		}
		if (
			options.expectedOrganizationUrlKey !== undefined &&
			organization.urlKey.toLowerCase() !== options.expectedOrganizationUrlKey.toLowerCase()
		) {
			throw new LinearIssueWriteError('conflict');
		}

		return {
			ok: true as const,
			accountId: viewer.id,
			organization: {
				id: organization.id,
				urlKey: organization.urlKey,
				url: `https://linear.app/${encodeURIComponent(organization.urlKey)}`,
				name: organization.name,
			},
		};
	}

	private async getIssue(options: LinearIssueWriteTargetOptions): Promise<LinearIssue> {
		const uuidAddress = isUuid(options.issue);
		const address = uuidAddress ? options.issue : options.issue.toUpperCase();
		const { issue } = await this.transport.query<{ issue: LinearIssue | null }>(issueQuery, { id: address });
		if (issue === null || issue?.trashed === true) throw new LinearIssueWriteError('not-found');
		if (!isIssue(issue)) throw new LinearIssueWriteError('unknown');
		if (
			(options.teamId !== undefined && issue.team.id !== options.teamId) ||
			(options.expectedIssueId !== undefined && issue.id !== options.expectedIssueId) ||
			(uuidAddress ? issue.id !== address : issue.identifier.toUpperCase() !== address)
		) {
			throw new LinearIssueWriteError('conflict');
		}

		return issue;
	}

	private async getTeamId(key: string): Promise<string> {
		const { teams } = await this.transport.query<{
			teams: { nodes: { id: string; key: string }[]; pageInfo: { hasNextPage: boolean } };
		}>(teamByKeyQuery, { key: key });
		if (!Array.isArray(teams?.nodes) || teams.pageInfo?.hasNextPage !== false) {
			throw new LinearIssueWriteError('unknown');
		}
		if (teams.nodes.length === 0) throw new LinearIssueWriteError('not-found');

		const [team] = teams.nodes;
		if (teams.nodes.length !== 1 || team?.key !== key || !isUuid(team.id)) {
			throw new LinearIssueWriteError('conflict');
		}

		return team.id;
	}

	private async getTeamStates(teamId: string): Promise<{ team: LinearTeam; states: LinearIssueWorkflowState[] }> {
		const states: LinearIssueWorkflowState[] = [];
		const seen = new Set<string>();
		let after: string | undefined;
		for (let page = 0; page < 10; page++) {
			const team = await this.getTeam(teamId, after);
			if (!Array.isArray(team.states?.nodes)) throw new LinearIssueWriteError('unknown');

			for (const state of team.states.nodes) {
				if (!isState(state)) throw new LinearIssueWriteError('unknown');

				if (state.type !== 'duplicate') {
					states.push(workflowState(state));
				}
			}

			const { hasNextPage, endCursor } = team.states.pageInfo ?? {};
			if (hasNextPage === false) return { team: teamReceipt(team), states: states };
			if (hasNextPage !== true || !endCursor || seen.has(endCursor)) throw new LinearIssueWriteError('unknown');

			seen.add(endCursor);
			after = endCursor;
		}

		throw new LinearIssueWriteError('unknown');
	}

	private async getTeam(teamId: string, after?: string, includeStates = true): Promise<LinearTeamWithStates> {
		const { team } = await this.transport.query<{ team: LinearTeamWithStates | null }>(teamStatesQuery, {
			id: teamId,
			after: after,
			includeStates: includeStates,
		});
		if (team === null) throw new LinearIssueWriteError('not-found');
		if (!isTeam(team)) throw new LinearIssueWriteError('unknown');
		if (team.id !== teamId) throw new LinearIssueWriteError('conflict');

		return team;
	}

	private async validateTeamState(teamId: string, stateId: string): Promise<void> {
		const { states } = await this.getTeamStates(teamId);
		if (!states.some(state => state.id === stateId)) {
			throw new LinearIssueWriteError('transition-unavailable');
		}
	}

	private mutationReceipt(
		payload: MutationPayload | undefined,
		teamId: string,
		issueId?: string,
	): LinearIssueReceipt {
		checkSuccess(payload);
		const issue = payload?.issue;
		if (!isIssue(issue) || issue.team.id !== teamId || (issueId !== undefined && issue.id !== issueId)) {
			throw new LinearIssueWriteError('unknown', 'uncertain');
		}

		return issueReceipt(issue);
	}
}
