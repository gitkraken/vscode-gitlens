import type { RequestParameters } from '@octokit/types';
import { sha256 } from '@gitlens/utils/crypto.js';
import type { IssueWriteResult } from './issueWrites.js';

type Markdown = { filename: string; name: string; about: string | null; title: string | null; body: string | null };
type Entry = { name: string; type: string; mode: number };
type Repository = {
	id: string;
	nameWithOwner: string;
	hasIssuesEnabled: boolean;
	isArchived: boolean;
	defaultBranchRef: { name: string } | null;
	issueTemplates: Markdown[] | null;
	directory: { __typename: string; entries?: Entry[] } | null;
};

export type GitHubIssueTemplate =
	| (Markdown & { kind: 'markdown'; id: string; url: string })
	| { kind: 'web-form'; filename: string; url: string };

export type GitHubIssueTemplatesResult =
	| {
			ok: true;
			viewerId: string;
			repositoryId: string;
			defaultBranch: string | null;
			hasChooserConfig: boolean;
			chooserUrl: string;
			templates: GitHubIssueTemplate[];
	  }
	| Extract<IssueWriteResult, { ok: false }>;

export type GitHubIssueTemplateSelection = {
	id: string;
	expectedViewerId?: string;
	reviewedTitle: string;
	reviewedBody: string;
};

const invalid = { ok: false, reason: 'unknown', mutationDispatched: false } as const;

export async function readGitHubIssueTemplates(
	graphql: <T>(query: string, variables: RequestParameters) => Promise<T | undefined>,
	{ owner, repo }: { owner: string; repo: string },
): Promise<GitHubIssueTemplatesResult> {
	const data = await graphql<{ viewer: { id: string }; repository: Repository | null }>(
		`
			query IssueTemplates($owner: String!, $repo: String!) {
				viewer {
					id
				}
				repository(owner: $owner, name: $repo, followRenames: false) {
					id
					nameWithOwner
					hasIssuesEnabled
					isArchived
					defaultBranchRef {
						name
					}
					issueTemplates {
						filename
						name
						about
						title
						body
					}
					directory: object(expression: "HEAD:.github/ISSUE_TEMPLATE") {
						__typename
						... on Tree {
							entries {
								name
								type
								mode
							}
						}
					}
				}
			}
		`,
		{ owner: owner, repo: repo },
	);
	const repository = data?.repository;
	if (repository === null) return { ok: false, reason: 'not-found' };
	if (
		typeof data?.viewer?.id !== 'string' ||
		!data.viewer.id.trim() ||
		typeof repository?.id !== 'string' ||
		!repository.id.trim() ||
		repository.nameWithOwner?.toLowerCase() !== `${owner}/${repo}`.toLowerCase()
	) {
		return invalid;
	}
	if (repository.isArchived) return { ok: false, reason: 'forbidden' };
	if (repository.hasIssuesEnabled === false) return { ok: false, reason: 'unsupported' };

	const { directory, defaultBranchRef, issueTemplates } = repository;
	if (
		repository.isArchived !== false ||
		repository.hasIssuesEnabled !== true ||
		!Array.isArray(issueTemplates) ||
		(defaultBranchRef !== null && !defaultBranchRef?.name) ||
		(directory !== null && (directory?.__typename !== 'Tree' || !Array.isArray(directory.entries)))
	) {
		return invalid;
	}

	const base = `https://github.com/${repository.nameWithOwner}/issues/new`;
	const url = (file: string) => `${base}?template=${encodeURIComponent(file)}`;
	const templates: GitHubIssueTemplate[] = [];
	const files = new Set<string>();
	for (const { filename, name, about, title, body } of issueTemplates) {
		if (
			typeof filename !== 'string' ||
			!filename ||
			/[/\\\0]/.test(filename) ||
			typeof name !== 'string' ||
			!name ||
			files.has(filename) ||
			![about, title, body].every(value => value === null || typeof value === 'string')
		) {
			return invalid;
		}

		files.add(filename);
		const id = await sha256(JSON.stringify([repository.id, filename]));
		templates.push({
			kind: 'markdown',
			id: id,
			filename: filename,
			name: name,
			about: about,
			title: title,
			body: body,
			url: url(filename),
		});
	}

	let hasChooserConfig = false;
	for (const entry of directory?.entries ?? []) {
		if (
			typeof entry.name !== 'string' ||
			!entry.name ||
			typeof entry.mode !== 'number' ||
			typeof entry.type !== 'string'
		) {
			return invalid;
		}
		if (entry.type !== 'blob' || (entry.mode !== 33188 && entry.mode !== 33261)) continue;

		if (entry.name === 'config.yml') {
			hasChooserConfig = true;
		} else if (/^[^/\\\0]+\.ya?ml$/i.test(entry.name) && !/^config\.ya?ml$/i.test(entry.name)) {
			templates.push({ kind: 'web-form', filename: entry.name, url: url(entry.name) });
		}
	}

	return {
		ok: true,
		viewerId: data.viewer.id,
		repositoryId: repository.id,
		defaultBranch: defaultBranchRef?.name ?? null,
		hasChooserConfig: hasChooserConfig,
		chooserUrl: `${base}/choose`,
		templates: templates,
	};
}
