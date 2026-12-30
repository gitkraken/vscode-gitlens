import type { IssueArtifactFailure, IssueArtifactPin, IssueArtifactType } from '../../models/issueRelationships.js';
import { hasText, isIssuePin, isObject } from './issueInput.js';

// SEE: https://docs.github.com/en/rest/issues/artifacts: GitHub.com answers 503 to out-of-range query values.
const maxPageSize = 100;
const maxNumber = 2_147_483_647;
const maxNameLength = 255;
const types: readonly IssueArtifactType[] = ['generic', 'link', 'plan', 'embedded_html'];
const namePattern = /^[\p{L}\p{N}](?:[\p{L}\p{N} ._-]*[\p{L}\p{N}])?$/u;
const linkPattern = /^https?:\/\/[^/\\?#\s]+(?:[/?#]\S*)?$/i;

function invalid(detail?: IssueArtifactFailure['detail']): IssueArtifactFailure {
	return detail == null
		? { ok: false, reason: 'invalid-input' }
		: { ok: false, reason: 'invalid-input', detail: detail };
}

function isType(value: unknown): value is IssueArtifactType {
	return typeof value === 'string' && types.includes(value as IssueArtifactType);
}

function isPositiveInteger(value: unknown, max = maxNumber): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

function isLink(body: string): boolean {
	if (!linkPattern.test(body)) return false;

	try {
		const { protocol } = new URL(body);
		return protocol === 'http:' || protocol === 'https:';
	} catch {
		return false;
	}
}

function isArtifactPage(input: Record<string, unknown>): boolean {
	const { page, perPage } = input;
	if (page !== undefined && !isPositiveInteger(page)) return false;
	if (perPage !== undefined && !isPositiveInteger(perPage, maxPageSize)) return false;

	return (
		page === undefined || page === 1 || (hasText(input.expectedConnectionProof) && isIssuePin(input.issue, true))
	);
}

function isArtifactPin(artifact: unknown): artifact is IssueArtifactPin {
	if (!isObject(artifact)) return false;

	const { id, number, type, name, body, updatedAt } = artifact;
	return (
		hasText(id) &&
		isPositiveInteger(number) &&
		isType(type) &&
		typeof name === 'string' &&
		typeof body === 'string' &&
		(updatedAt === null || hasText(updatedAt))
	);
}

function invalidName(value: unknown): IssueArtifactFailure | undefined {
	if (typeof value !== 'string') return invalid();
	if ([...value].length > maxNameLength || !namePattern.test(value)) return invalid('name-invalid');

	return undefined;
}

function invalidBody(value: unknown, type: IssueArtifactType | undefined): IssueArtifactFailure | undefined {
	if (typeof value !== 'string') return invalid();
	if (!value.trim()) return invalid('body-blank');
	if (type === 'link' && !isLink(value)) return invalid('link-invalid');

	return undefined;
}

function invalidCreate(input: Record<string, unknown>, requireType: boolean): IssueArtifactFailure | undefined {
	const { type = requireType ? undefined : 'generic' } = input;
	if (!isType(type)) return invalid('type-invalid');

	return invalidName(input.name) ?? invalidBody(input.body, type);
}

function invalidChange(
	input: Record<string, unknown>,
	type: IssueArtifactType | undefined,
): IssueArtifactFailure | undefined {
	const { name, body } = input;
	if (name === undefined && body === undefined) return invalid('nothing-to-change');
	if (name !== undefined) {
		const failure = invalidName(name);
		if (failure != null) return failure;
	}

	return body === undefined ? undefined : invalidBody(body, type);
}

export function invalidIssueArtifactsRead(input: unknown): IssueArtifactFailure | undefined {
	if (!isObject(input) || !isIssuePin(input.issue, false) || !isArtifactPage(input)) return invalid();

	return input.type === undefined || isType(input.type) ? undefined : invalid('type-invalid');
}

export function invalidIssueArtifactRead(input: unknown): IssueArtifactFailure | undefined {
	return isObject(input) &&
		isIssuePin(input.issue, false) &&
		isPositiveInteger(input.artifactNumber) &&
		isArtifactPage(input)
		? undefined
		: invalid();
}

export function invalidIssueArtifactPrepare(input: unknown): IssueArtifactFailure | undefined {
	if (!isObject(input) || typeof input.expectedLogin !== 'string' || !isIssuePin(input.issue, false)) {
		return invalid();
	}

	switch (input.action) {
		case 'create':
			return invalidCreate(input, false);
		case 'update':
			return isPositiveInteger(input.artifactNumber) ? invalidChange(input, undefined) : invalid();
		case 'delete':
			return isPositiveInteger(input.artifactNumber) ? undefined : invalid();
		default:
			return invalid();
	}
}

export function invalidIssueArtifactWrite(input: unknown): IssueArtifactFailure | undefined {
	if (
		!isObject(input) ||
		typeof input.expectedLogin !== 'string' ||
		!hasText(input.expectedConnectionProof) ||
		!isIssuePin(input.issue, true) ||
		!hasText(input.issueRepositoryId) ||
		!hasText(input.viewerId)
	) {
		return invalid();
	}

	switch (input.action) {
		case 'create':
			return invalidCreate(input, true);
		case 'update':
			return isArtifactPin(input.artifact) ? invalidChange(input, input.artifact.type) : invalid();
		case 'delete':
			return isArtifactPin(input.artifact) ? undefined : invalid();
		default:
			return invalid();
	}
}
