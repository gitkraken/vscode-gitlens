import { GraphqlResponseError } from '@octokit/graphql';

export function handleEnterpriseDraftFieldError(ex: unknown, fields: readonly string[]): void {
	if (!(ex instanceof GraphqlResponseError) || !ex.errors?.length) throw ex;
	if (ex.errors.some(error => error.type === 'RATE_LIMIT' || error.type === 'RATE_LIMITED')) throw ex;

	const required = ex.errors.find(error => !fields.includes(error.path?.join('.') ?? ''));
	if (required === ex.errors[0]) throw ex;
	if (required != null) {
		throw new GraphqlResponseError(ex.request, ex.headers, { ...ex.response, errors: [required] });
	}
}
