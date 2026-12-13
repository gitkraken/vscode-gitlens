import type { GraphqlRequest } from './enterprisePullRequestMergePolicy.js';

export type PullRequestDraftSchema = {
	reviewRequests?: boolean;
	create: boolean;
	markReady: boolean;
	convertToDraft: boolean;
	planFeatures: boolean;
	viewerDidAuthor: boolean;
	isInMergeQueue: boolean;
	mergeQueue: boolean;
};

export const gitHubDraftSchema: PullRequestDraftSchema = {
	reviewRequests: true,
	create: true,
	markReady: true,
	convertToDraft: true,
	planFeatures: true,
	viewerDidAuthor: true,
	isInMergeQueue: true,
	mergeQueue: true,
};

type Member = { name: string };
type Fields = { fields: Member[] | null } | null;
type InputFields = { inputFields: Member[] | null } | null;

export async function readEnterpriseDraftSchema(graphql: GraphqlRequest): Promise<PullRequestDraftSchema | undefined> {
	// SEE: GHES 3.16.1 answered INTROSPECTION_LIMIT_EXCEEDED to a third `__Type.fields`/`inputFields` in one query
	const [operations, repository] = await Promise.all([
		graphql<{ mutation: Fields; pr: Fields; create: InputFields; ready: InputFields }>(
			`
				query PullRequestDraftSchemaOperations {
					mutation: __type(name: "Mutation") {
						fields {
							name
						}
					}
					pr: __type(name: "PullRequest") {
						fields {
							name
						}
					}
					create: __type(name: "CreatePullRequestInput") {
						inputFields {
							name
						}
					}
					ready: __type(name: "MarkPullRequestReadyForReviewInput") {
						inputFields {
							name
						}
					}
				}
			`,
			{},
		),
		graphql<{ repository: Fields; plan: Fields; convert: InputFields }>(
			`
				query PullRequestDraftSchemaRepository {
					repository: __type(name: "Repository") {
						fields {
							name
						}
					}
					plan: __type(name: "RepositoryPlanFeatures") {
						fields {
							name
						}
					}
					convert: __type(name: "ConvertPullRequestToDraftInput") {
						inputFields {
							name
						}
					}
				}
			`,
			{},
		),
	]);
	const mutation = operations?.mutation?.fields;
	const pr = operations?.pr?.fields;
	const repositoryFields = repository?.repository?.fields;
	if (
		!Array.isArray(mutation) ||
		!Array.isArray(pr) ||
		!Array.isArray(repositoryFields) ||
		operations?.create === undefined ||
		operations.ready === undefined ||
		repository?.plan === undefined ||
		repository.convert === undefined
	) {
		return undefined;
	}

	const has = (members: Member[] | null | undefined, ...names: string[]) =>
		names.every(name => members?.some(member => member?.name === name) === true);
	return {
		reviewRequests:
			has(repositoryFields, 'fullDatabaseId') && has(mutation, 'rerequestReviews') && has(pr, 'reviewRequests'),
		create: has(operations.create?.inputFields, 'draft') && has(pr, 'isDraft'),
		markReady:
			has(mutation, 'markPullRequestReadyForReview') && has(operations.ready?.inputFields, 'pullRequestId'),
		convertToDraft:
			has(mutation, 'convertPullRequestToDraft') && has(repository.convert?.inputFields, 'pullRequestId'),
		planFeatures: has(repositoryFields, 'planFeatures') && has(repository.plan?.fields, 'draftPullRequests'),
		viewerDidAuthor: has(pr, 'viewerDidAuthor'),
		isInMergeQueue: has(pr, 'isInMergeQueue'),
		mergeQueue: has(mutation, 'enqueuePullRequest') || has(pr, 'isMergeQueueEnabled'),
	};
}
