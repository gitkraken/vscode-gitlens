import { GraphqlResponseError } from '@octokit/graphql';
import type { GraphqlRequest } from './enterprisePullRequestMergePolicy.js';
import type { PullRequestReviewsSnapshot } from './pullRequestReviews.js';
import { pullRequestWriteFailure } from './pullRequestWrites.js';

type Members = { name: string }[];
type ObjectFields = { fields: Members } | null;
type InputFields = { inputFields: Members } | null;
type Actions = NonNullable<PullRequestReviewsSnapshot['supportedActions']>;

export type ReviewSchema = {
	origin: string;
	pr: Set<string>;
	actions: Actions;
	repository: Set<string>;
	comment: Set<string>;
	thread: Set<string>;
};

const optionalThreadFields = [
	'subjectType',
	'line',
	'originalLine',
	'startLine',
	'originalStartLine',
	'diffSide',
	'startDiffSide',
	'isOutdated',
	'viewerCanReply',
	'viewerCanResolve',
	'viewerCanUnresolve',
];

function names(fields: Members | undefined): Set<string> {
	return new Set(fields?.map(field => field.name));
}

function unavailableSchema(ex: unknown): undefined {
	if (!(ex instanceof GraphqlResponseError)) throw ex;

	const { reason } = pullRequestWriteFailure(ex);
	if (reason === 'rate-limit' || reason === 'no-connection' || reason === 'forbidden') throw ex;

	return undefined;
}

async function readSchema(graphql: GraphqlRequest, origin: string): Promise<ReviewSchema> {
	const [operations, objects, inputs] = await Promise.all([
		graphql<{
			mutation: ObjectFields;
			pr: ObjectFields;
			submit: InputFields;
			inline: InputFields;
			event: { enumValues: Members };
		}>(
			`
				query ReviewOperations {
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
					submit: __type(name: "AddPullRequestReviewInput") {
						inputFields {
							name
						}
					}
					inline: __type(name: "DraftPullRequestReviewThread") {
						inputFields {
							name
						}
					}
					event: __type(name: "PullRequestReviewEvent") {
						enumValues {
							name
						}
					}
				}
			`,
			{},
		).catch(unavailableSchema),
		graphql<{ repository: ObjectFields; comment: ObjectFields; resolve: InputFields; unresolve: InputFields }>(
			`
				query ReviewObjects {
					repository: __type(name: "Repository") {
						fields(includeDeprecated: true) {
							name
						}
					}
					comment: __type(name: "PullRequestReviewComment") {
						fields(includeDeprecated: true) {
							name
						}
					}
					resolve: __type(name: "ResolveReviewThreadInput") {
						inputFields {
							name
						}
					}
					unresolve: __type(name: "UnresolveReviewThreadInput") {
						inputFields {
							name
						}
					}
				}
			`,
			{},
		).catch(unavailableSchema),
		graphql<{ thread: ObjectFields; review: ObjectFields; dismiss: InputFields }>(
			`
				query ReviewEntities {
					thread: __type(name: "PullRequestReviewThread") {
						fields {
							name
						}
					}
					review: __type(name: "PullRequestReview") {
						fields {
							name
						}
					}
					dismiss: __type(name: "DismissPullRequestReviewInput") {
						inputFields {
							name
						}
					}
				}
			`,
			{},
		).catch(unavailableSchema),
	]);
	const mutations = names(operations?.mutation?.fields);
	const submit = names(operations?.submit?.inputFields);
	const events = names(operations?.event?.enumValues);
	const inline = names(operations?.inline?.inputFields);
	const thread = names(inputs?.thread?.fields);
	const review = names(inputs?.review?.fields);
	const repository = names(objects?.repository?.fields);
	const comment = names(objects?.comment?.fields);
	const dismiss = names(inputs?.dismiss?.inputFields);
	const canSubmit =
		mutations.has('addPullRequestReview') &&
		['commitOID', 'event', 'body', 'pullRequestId'].every(name => submit.has(name)) &&
		review.has('comments') &&
		review.has('pullRequest');
	const canThread = thread.has('pullRequest') && thread.has('comments');
	return {
		origin: origin,
		pr: names(operations?.pr?.fields),
		repository: repository,
		comment: comment,
		thread: thread,
		actions: {
			comment: canSubmit && events.has('COMMENT'),
			approve: canSubmit && events.has('APPROVE'),
			requestChanges: canSubmit && events.has('REQUEST_CHANGES'),
			inline:
				canSubmit &&
				submit.has('threads') &&
				['path', 'line', 'side', 'body', 'startLine', 'startSide'].every(name => inline.has(name)),
			reply: canThread && comment.has('replyTo'),
			resolve:
				canThread &&
				mutations.has('resolveReviewThread') &&
				names(objects?.resolve?.inputFields).has('threadId'),
			unresolve:
				canThread &&
				mutations.has('unresolveReviewThread') &&
				names(objects?.unresolve?.inputFields).has('threadId'),
			dismiss:
				mutations.has('dismissPullRequestReview') &&
				review.has('pullRequest') &&
				dismiss.has('pullRequestReviewId') &&
				dismiss.has('message') &&
				repository.has('viewerPermission'),
		},
	};
}

export function threadSelection(schema?: ReviewSchema): string {
	return optionalThreadFields.filter(name => !schema || schema.thread.has(name)).join(' ');
}

export function idSelection(fields?: Set<string>): string {
	if (!fields || fields.has('fullDatabaseId')) return 'fullDatabaseId';
	return fields.has('databaseId') ? 'databaseId' : '';
}

function optionalFields(
	schema: ReviewSchema,
	path: readonly (string | number)[],
	field: string,
): Set<string> | undefined {
	if (path.length === 2 && path[0] === 'node' && (field === 'viewerDidAuthor' || field === 'baseRefOid')) {
		return schema.pr;
	}
	if (optionalThreadFields.includes(field)) return schema.thread;
	if (field === 'replyTo') return schema.comment;
	if (field === 'viewerPermission') return schema.repository;
	if (field === 'fullDatabaseId' || field === 'databaseId') {
		return path[0] === 'repository' ? schema.repository : schema.comment;
	}
	return undefined;
}

export async function readWithReviewSchema<T>(
	graphql: GraphqlRequest,
	origin: string | undefined,
	read: (schema?: ReviewSchema) => Promise<T>,
): Promise<T> {
	if (!origin) return read();

	const schema = await readSchema(graphql, origin);
	for (;;) {
		const { actions, thread, comment, repository } = schema;
		actions.approve &&= schema.pr.has('viewerDidAuthor');
		actions.requestChanges &&= schema.pr.has('viewerDidAuthor');
		actions.inline &&= schema.pr.has('baseRefOid');
		actions.resolve &&= thread.has('viewerCanResolve');
		actions.unresolve &&= thread.has('viewerCanUnresolve');
		actions.reply &&= thread.has('viewerCanReply') && comment.has('replyTo') && Boolean(idSelection(comment));
		actions.dismiss &&= repository.has('viewerPermission');
		try {
			return await read(schema);
		} catch (ex) {
			if (
				!(ex instanceof GraphqlResponseError) ||
				!ex.errors?.length ||
				ex.errors.some(error => error.type === 'RATE_LIMIT' || error.type === 'RATE_LIMITED')
			) {
				throw ex;
			}

			const omissions: [Set<string>, string][] = [];
			for (const error of ex.errors) {
				const field = error.path?.at(-1);
				const fields =
					error.path && typeof field === 'string' ? optionalFields(schema, error.path, field) : undefined;
				if (typeof field !== 'string' || !fields?.has(field)) {
					throw new GraphqlResponseError(ex.request, ex.headers, { ...ex.response, errors: [error] });
				}

				omissions.push([fields, field]);
			}
			for (const [fields, field] of omissions) {
				fields.delete(field);
			}
		}
	}
}
